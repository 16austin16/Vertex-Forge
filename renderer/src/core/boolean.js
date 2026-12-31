// Solid modelling on EditMeshes: union / subtract / intersect.
// Every face is split only where the other mesh's triangles really cross it, each piece is kept or dropped by whether
// it lies inside the other solid (generalised winding number, so small cracks don't matter), and splits that turned
// out to be unnecessary are undone. UVs, vertex colours and material slots are kept.
import { finalMesh } from './modifiers.js';
import { cloneShared } from './snapshot.js';
import * as THREE from 'three';
import { EditMesh } from './EditMesh.js';

const EPS = 1e-5;   // m: "on the plane"
const WELD = 5e-5;  // m: the two meshes' cut points are welded
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (p, q, t) => p.map((x, i) => x + (q[i] - x) * t);

function boxOf(points) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of points) for (let k = 0; k < 3; k++) { if (p[k] < lo[k]) lo[k] = p[k]; if (p[k] > hi[k]) hi[k] = p[k]; }
  return { lo, hi };
}
const overlaps = (a, b, e = EPS) => [0, 1, 2].every((k) => a.lo[k] <= b.hi[k] + e && b.lo[k] <= a.hi[k] + e);
const inBox = (p, b, e = EPS) => [0, 1, 2].every((k) => p[k] >= b.lo[k] - e && p[k] <= b.hi[k] + e);

/** A mesh as triangles for classification. */
function solidOf(m) {
  const tris = [];
  m.faces.forEach((f, fi) => {
    for (const t of m.triangulateCorners(fi)) {
      const [a, b, c] = t.map((i) => m.positions[f[i]]);
      const n = cross(sub(b, a), sub(c, a));
      if (len(n) < 1e-12) continue;
      const nn = unit(n);
      tris.push({ a, b, c, n: nn, d: dot(nn, a), box: boxOf([a, b, c]) });
    }
  });
  return { tris, box: boxOf(m.positions) };
}

/** Edges used by one face only (after ignoring vertex index, by position): 0 for a closed solid. */
export function openEdgeCount(m) {
  const id = new Map();
  const vid = m.positions.map((p) => { const k = p.map((x) => Math.round(x * 1e4)).join(); if (!id.has(k)) id.set(k, id.size); return id.get(k); });
  const c = new Map();
  for (const f of m.faces) f.forEach((v, i) => { const a = vid[v], b = vid[f[(i + 1) % f.length]]; if (a !== b) { const k = a < b ? a + '_' + b : b + '_' + a; c.set(k, (c.get(k) || 0) + 1); } });
  let n = 0;
  for (const x of c.values()) if (x % 2) n++;
  return n;
}

function inside(p, solid) {
  if (!inBox(p, solid.box)) return false;
  let w = 0;
  for (const t of solid.tris) {
    const a = sub(t.a, p), b = sub(t.b, p), c = sub(t.c, p);
    const la = len(a), lb = len(b), lc = len(c);
    w += Math.atan2(dot(a, cross(b, c)), la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb);
  }
  return Math.abs(w / (2 * Math.PI)) > 0.5;
}

// ---- polygons: { p:[points], uv:[..]|null, col:{ch:[..]|null} }
function cut(poly, n, d) {
  const s = poly.p.map((x) => { const v = dot(x, n) - d; return Math.abs(v) < EPS ? 0 : v; });
  if (!s.some((x) => x > 0) || !s.some((x) => x < 0)) return null;
  const mk = () => { const o = { p: [], uv: poly.uv ? [] : null, col: {} }; for (const ch in poly.col) o.col[ch] = poly.col[ch] ? [] : null; return o; };
  const F = mk(), B = mk();
  const push = (o, i) => { o.p.push(poly.p[i]); if (o.uv) o.uv.push(poly.uv[i]); for (const ch in o.col) if (o.col[ch]) o.col[ch].push(poly.col[ch][i]); };
  const L = poly.p.length;
  for (let i = 0; i < L; i++) {
    const j = (i + 1) % L;
    if (s[i] >= 0) push(F, i);
    if (s[i] <= 0) push(B, i);
    if (s[i] * s[j] < 0) {
      const t = s[i] / (s[i] - s[j]);
      const pt = lerp(poly.p[i], poly.p[j], t);
      for (const o of [F, B]) {
        o.p.push(pt);
        if (o.uv) o.uv.push(lerp(poly.uv[i], poly.uv[j], t));
        for (const ch in o.col) if (o.col[ch]) o.col[ch].push(lerp(poly.col[ch][i], poly.col[ch][j], t).map(Math.round));
      }
    }
  }
  return F.p.length >= 3 && B.p.length >= 3 && areaVec(F.p) > 1e-9 && areaVec(B.p) > 1e-9 ? [F, B] : null;
}
function areaVec(p) {
  let n = [0, 0, 0];
  for (let i = 1; i + 1 < p.length; i++) { const c = cross(sub(p[i], p[0]), sub(p[i + 1], p[0])); n = [n[0] + c[0], n[1] + c[1], n[2] + c[2]]; }
  return len(n) / 2;
}

/** Range along direction u where a polygon meets the plane (n, d); null if it doesn't. */
function span(p, n, d, u) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    const sa = dot(a, n) - d, sb = dot(b, n) - d;
    const add = (x) => { const t = dot(x, u); if (t < lo) lo = t; if (t > hi) hi = t; };
    if (Math.abs(sa) < EPS) add(a);
    else if (Math.abs(sb) >= EPS && sa * sb < 0) add(lerp(a, b, sa / (sa - sb)));
  }
  return hi >= lo ? [lo, hi] : null;
}

/** Planes of triangle t that must split polygon poly (normal pn, offset pd). */
function splitPlanes(poly, pn, pd, t) {
  if (!overlaps(poly.box || (poly.box = boxOf(poly.p)), t.box)) return [];
  const s = poly.p.map((x) => dot(x, t.n) - t.d);
  if (s.every((x) => Math.abs(x) < EPS)) { // coplanar: the triangle's outline
    return [[t.a, t.b], [t.b, t.c], [t.c, t.a]].map(([a, b]) => { const n = unit(cross(sub(b, a), t.n)); return [n, dot(n, a)]; });
  }
  if (!s.some((x) => x > EPS) || !s.some((x) => x < -EPS)) return [];
  const u0 = cross(pn, t.n);
  if (len(u0) < 1e-9) return [];
  const u = unit(u0);
  const A = span(poly.p, t.n, t.d, u), B = span([t.a, t.b, t.c], pn, pd, u);
  if (!A || !B || Math.min(A[1], B[1]) - Math.max(A[0], B[0]) < EPS) return [];
  return [[t.n, t.d]];
}

/** Coplanar contact: 'same' / 'opp' when the point lies on the other surface, else null. */
function onSurface(p, n, cands) {
  for (const t of cands) {
    if (!inBox(p, t.box, 1e-4) || Math.abs(dot(p, t.n) - t.d) > 4 * EPS) continue;
    const c = dot(n, t.n);
    if (Math.abs(c) < 0.9999) continue;
    const e = [[t.a, t.b], [t.b, t.c], [t.c, t.a]].every(([a, b]) => dot(cross(sub(b, a), sub(p, a)), t.n) >= -1e-9);
    if (e) return c > 0 ? 'same' : 'opp';
  }
  return null;
}

const KEEP = {
  union: { A: ['out', 'same'], B: ['out'] },
  subtract: { A: ['out', 'opp'], B: ['in'], flipB: true },
  intersect: { A: ['in', 'same'], B: ['in'] },
};

/**
 * Combine two meshes given in the same space. tagsA/tagsB: one value per face, carried to the result.
 * @returns {{ mesh: EditMesh, tags: any[] }}
 */
export function booleanMesh(A, B, op, tagsA = [], tagsB = [], { lining = true } = {}) {
  const rule = KEEP[op];
  if (!rule) throw new Error(`Unknown boolean "${op}" (union, subtract or intersect)`);
  A._sync(); B._sync();
  const SA = solidOf(A), SB = solidOf(B);
  const zone = { lo: [0, 1, 2].map((k) => Math.max(SA.box.lo[k], SB.box.lo[k])), hi: [0, 1, 2].map((k) => Math.min(SA.box.hi[k], SB.box.hi[k])) };
  const apart = !overlaps(SA.box, SB.box);

  // ---- vertex pool: original vertices keep their identity, cut points are welded
  const positions = [], grid = new Map();
  const cell = (p) => p.map((x) => Math.floor(x / WELD));
  const find = (p) => {
    const [x, y, z] = cell(p);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      for (const v of grid.get(`${x + i},${y + j},${z + k}`) || []) if (len(sub(positions[v], p)) <= WELD) return v;
    }
    return -1;
  };
  const addVert = (p, weld) => {
    if (weld) { const v = find(p); if (v >= 0) return v; }
    positions.push(p);
    const k = cell(p).join();
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(positions.length - 1);
    return positions.length - 1;
  };
  const fresh = new Set();
  const freshVert = (p) => { const v = addVert(p, true); fresh.add(v); return v; };
  const recs = [], tags = [];

  const run = (M, other, keep, flip, tagList, weld) => {
    const vmap = new Map();
    const vert = (v) => { if (!vmap.has(v)) vmap.set(v, addVert(M.positions[v], weld)); return vmap.get(v); };
    const emit = (r, tag) => {
      const idx = r.f.map((_, i) => i).filter((i) => r.f[i] !== r.f[(i + 1) % r.f.length]);
      if (new Set(idx.map((i) => r.f[i])).size < 3) return;
      const o = M._pick(r, idx);
      if (flip) { o.f.reverse(); o.uv?.reverse(); for (const ch in o.col) o.col[ch]?.reverse(); }
      recs.push(o); tags.push(tag);
    };
    const cands = apart ? [] : other.tris.filter((t) => overlaps(t.box, boxPad(zone)));
    M.faces.forEach((f, fi) => {
      const r = M._rec(fi);
      const whole = () => emit({ ...r, f: f.map(vert) }, tagList[fi]);
      const fbox = boxOf(f.map((v) => M.positions[v]));
      if (apart || !overlaps(fbox, other.box)) { if (keep.includes('out')) whole(); return; }
      // work on convex, flat pieces
      const nv = M.faceNormal(fi), N = [nv.x, nv.y, nv.z];
      const P0 = M.positions[f[0]];
      const simple = f.length === 3 || f.every((v, i) => {
        const a = M.positions[v], b = M.positions[f[(i + 1) % f.length]], c = M.positions[f[(i + 2) % f.length]];
        return Math.abs(dot(sub(a, P0), N)) < EPS && dot(cross(sub(b, a), sub(c, b)), N) > -1e-10;
      });
      const parts = simple ? [r] : M.triangulateCorners(fi).map((t) => M._pick(r, t));
      const near = cands.filter((t) => overlaps(t.box, fbox));
      const results = parts.map((part) => {
        const poly = { p: part.f.map((v) => M.positions[v]), uv: part.uv, col: part.col };
        const ab = newell(poly.p);
        if (len(ab) < 1e-12) return { poly, kept: [], all: true, none: true };
        const pn = unit(ab), pd = dot(pn, poly.p[0]);
        const classify = (q) => {
          const c = centroid(q.p);
          const on = onSurface(c, pn, near);
          return keep.includes(on || (inside(c, other) ? 'in' : 'out'));
        };
        const rec = (q, i, k) => {
          for (; i < near.length; i++, k = 0) {
            const planes = splitPlanes(q, pn, pd, near[i]);
            for (; k < planes.length; k++) {
              // a coplanar outline only matters where the triangle really overlaps the piece
              if (planes.length === 3 && !coplanarOverlap(q.p, near[i])) break;
              const h = cut(q, planes[k][0], planes[k][1]);
              if (!h) continue;
              const a = rec(h[0], i, k + 1), b = rec(h[1], i, k + 1);
              if (a.all && b.all) return { kept: [q], all: true }; // the split was not needed
              return { kept: [...a.kept, ...b.kept], all: false };
            }
          }
          const ok = classify(q);
          return { kept: ok ? [q] : [], all: ok };
        };
        return { part, ...rec(poly, 0, 0) };
      });
      if (results.every((x) => x.all && !x.none)) { whole(); return; }
      for (const x of results) {
        if (!x.kept.length) continue;
        if (x.all) { emit({ ...x.part, f: x.part.f.map(vert) }, tagList[fi]); continue; }
        for (const q of x.kept) {
          const src = new Map(x.part.f.map((v) => [M.positions[v], v])); // untouched corners keep their vertex
          emit({ f: q.p.map((p) => (src.has(p) ? vert(src.get(p)) : freshVert(p))), mat: r.mat, uv: q.uv, col: q.col }, tagList[fi]);
        }
      }
    });
  };
  run(A, SB, rule.A, false, tagsA, false);
  if (op !== 'subtract' || lining) run(B, SA, rule.B, !!rule.flipB, tagsB, true); // without lining a subtract only opens a hole

  // ---- close T-junctions: a vertex lying on another face's edge becomes part of that edge
  const used = new Set(recs.flatMap((r) => r.f));
  // cut points can lie anywhere on a face that reaches out of the overlap, so they all take part
  const V = apart ? [] : [...used].filter((v) => fresh.has(v) || inBox(positions[v], boxPad(zone)));
  V.sort((a, b) => positions[a][0] - positions[b][0]);
  const xs = V.map((v) => positions[v][0]);
  const first = (x) => { let a = 0, b = xs.length; while (a < b) { const m = (a + b) >> 1; if (xs[m] < x) a = m + 1; else b = m; } return a; };
  const cache = new Map();
  const onEdge = (a, b) => { // vertices strictly between a and b, ordered from the lower index
    if (a > b) return [...onEdge(b, a)].reverse().map(([v, t]) => [v, 1 - t]);
    const k = a + '_' + b;
    if (cache.has(k)) return cache.get(k);
    const p = positions[a], q = positions[b], out = [], bx = boxOf([p, q]);
    const e = sub(q, p), L = len(e);
    if (L > 2 * WELD) {
      for (let i = first(bx.lo[0] - WELD); i < V.length && xs[i] <= bx.hi[0] + WELD; i++) {
        const v = V[i];
        if (v === a || v === b || !inBox(positions[v], bx, WELD)) continue;
        const w = sub(positions[v], p), t = dot(w, e) / (L * L);
        if (t * L <= WELD || (1 - t) * L <= WELD || len(sub(w, e.map((x) => x * t))) > WELD) continue;
        out.push([v, t]);
      }
      out.sort((x, y) => x[1] - y[1]);
    }
    cache.set(k, out);
    return out;
  };
  for (const r of recs) {
    const f = [], uv = r.uv ? [] : null, col = {};
    for (const ch in r.col) col[ch] = r.col[ch] ? [] : null;
    let added = false;
    r.f.forEach((a, i) => {
      const j = (i + 1) % r.f.length;
      f.push(a); uv?.push(r.uv[i]);
      for (const ch in col) col[ch]?.push(r.col[ch][i]);
      for (const [v, t] of onEdge(a, r.f[j])) {
        if (r.f.includes(v)) continue;
        added = true;
        f.push(v); uv?.push(lerp(r.uv[i], r.uv[j], t));
        for (const ch in col) col[ch]?.push(lerp(r.col[ch][i], r.col[ch][j], t).map(Math.round));
      }
    });
    if (added) { r.f = f; r.uv = uv; r.col = col; }
  }

  const mesh = new EditMesh(positions, []);
  mesh._setRecs(recs);
  mesh.smooth = A.smooth;
  mesh.autoSmoothAngle = A.autoSmoothAngle;
  mesh.weighted = A.weighted;
  mesh.removeUnusedVerts();
  markSharp(mesh, [A, B]);
  return { mesh, tags };
}

/** Edges marked sharp in the source meshes, also where the cut left only a part of them. */
function markSharp(mesh, sources) {
  const segs = sources.flatMap((s) => (s.sharp || []).map(([a, b]) => [s.positions[a], s.positions[b]])).filter(([a, b]) => a && b);
  if (!segs.length) return;
  const P = mesh.positions, order = P.map((_, i) => i).sort((i, j) => P[i][0] - P[j][0]), near = new Map(); // vertex → sharp edges it lies on
  const first = (x) => { let lo = 0, hi = order.length; while (lo < hi) { const m = (lo + hi) >> 1; if (P[order[m]][0] < x) lo = m + 1; else hi = m; } return lo; };
  segs.forEach(([a, b], si) => {
    const d = sub(b, a), l2 = dot(d, d), hi = Math.max(a[0], b[0]) + 1e-5;
    if (!(l2 > 0)) return;
    for (let k = first(Math.min(a[0], b[0]) - 1e-5); k < order.length && P[order[k]][0] <= hi; k++) {
      const v = order[k], q = sub(P[v], a), t = Math.max(0, Math.min(1, dot(q, d) / l2));
      if (len(sub(q, d.map((x) => x * t))) < 1e-5) { if (!near.has(v)) near.set(v, new Set()); near.get(v).add(si); }
    }
  });
  const out = new Map();
  for (const f of mesh.faces) f.forEach((v, i) => {
    const w = f[(i + 1) % f.length], x = near.get(v), y = near.get(w);
    if (x && y && [...x].some((s) => y.has(s))) out.set(v < w ? v + '_' + w : w + '_' + v, [v, w]);
  });
  mesh.sharp = out.size ? [...out.values()] : null;
}

const boxPad = (b) => ({ lo: b.lo.map((x) => x - 1e-3), hi: b.hi.map((x) => x + 1e-3) });
const centroid = (p) => {
  // area-weighted, so it is safely inside a convex piece
  let c = [0, 0, 0], w = 0;
  for (let i = 1; i + 1 < p.length; i++) {
    const a = len(cross(sub(p[i], p[0]), sub(p[i + 1], p[0])));
    for (let k = 0; k < 3; k++) c[k] += a * (p[0][k] + p[i][k] + p[i + 1][k]) / 3;
    w += a;
  }
  return w > 0 ? c.map((x) => x / w) : p[0];
};
const newell = (p) => { let n = [0, 0, 0]; for (let i = 1; i + 1 < p.length; i++) { const c = cross(sub(p[i], p[0]), sub(p[i + 1], p[0])); n = n.map((x, k) => x + c[k]); } return n; };

/** Do a convex polygon and a triangle in the same plane overlap (more than touching)? */
function coplanarOverlap(p, t) {
  const T = [t.a, t.b, t.c];
  for (const poly of [p, T]) {
    for (let i = 0; i < poly.length; i++) {
      const ax = cross(sub(poly[(i + 1) % poly.length], poly[i]), t.n);
      if (len(ax) < 1e-12) continue;
      const u = unit(ax);
      const A = p.map((x) => dot(x, u)), B = T.map((x) => dot(x, u));
      if (Math.min(Math.max(...A), Math.max(...B)) - Math.max(Math.min(...A), Math.min(...B)) < EPS) return false;
    }
  }
  return true;
}

/**
 * Combine scene objects into `target`; the others are removed. subtract = cut the others out of target.
 * @returns {{ object, faces, open:string[] }} open = names of objects that are not closed solids
 */
export function booleanObjects(app, target, others, op, { lining = null } = {}) {
  const sm = app.sm, vf = target.userData.vf;
  app.modifiers.bake(target);
  // a sheet (terrain, a floor, a one-sided shell) has no inside to line: cut a plain hole
  const line = lining ?? !(op === 'subtract' && openEdgeCount(vf.editMesh) > 0);
  const open = [target, ...others].filter((o) => openEdgeCount(finalMesh(o)) > 0).map((o) => o.name);
  target.updateMatrixWorld();
  // world axes, centred on the target: real metres, full precision far from the origin
  const c = target.getWorldPosition(new THREE.Vector3());
  const toWork = new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z);
  const mats = cloneShared(vf.mats), own = mats.length;
  const isCol = /^(collision|exterior_col)$/.test(vf.props.fivem?.type || '');
  const prep = (o, slots) => {
    o.updateMatrixWorld();
    const s = o.userData.vf, fin = finalMesh(o), m = fin.clone();
    m._sync();
    // projected UVs would jump when the mesh changes: keep what is on screen now
    m.faces.forEach((_, fi) => { const u = s.mats[m.faceMat[fi]]?.uv; if (u?.mode !== 'world') m.uvs[fi] = m.faceUVs(fi, u, o.matrixWorld).map((x) => x.slice()); });
    m.faceMat = m.faceMat.map((x) => slots[x] ?? 0);
    m.applyMatrix(new THREE.Matrix4().multiplyMatrices(toWork, o.matrixWorld));
    const f = s.props.fivem || {};
    return { m, tags: m.faces.map((_, fi) => f.faceCollisionMaterials?.[fin.src ? fin.src[fi] : fi] ?? f.collisionMaterial ?? null) };
  };
  const bake = (m) => { const n = { ...m, uv: { ...(m.uv || {}) } }; if (n.uv.mode !== 'world') n.uv = { mode: 'stored', scale: 1 }; return n; };
  let { m, tags } = prep(target, mats.map((_, i) => i));
  for (let i = 0; i < mats.length; i++) mats[i] = bake(mats[i]);
  for (const o of others) {
    const slots = o.userData.vf.mats.map((x) => {
      const b = bake(cloneShared(x)), k = JSON.stringify(b);
      const same = mats.findIndex((y) => JSON.stringify(y) === k);
      return same >= 0 ? same : mats.push(b) - 1;
    });
    const B = prep(o, slots);
    ({ mesh: m, tags } = booleanMesh(m, B.m, op, tags, B.tags, { lining: line }));
    if (!m.faces.length) throw new Error(op === 'intersect' ? 'The objects do not overlap' : 'Nothing would be left');
  }
  m.applyMatrix(new THREE.Matrix4().multiplyMatrices(toWork, target.matrixWorld).invert());
  // the object keeps its own slots and their numbers, also when the cut leaves one empty; of the others only what is used
  const usedSlots = [...new Set([...mats.keys()].slice(0, own).concat(m.faceMat))].sort((x, y) => x - y);
  vf.mats.splice(0, vf.mats.length, ...usedSlots.map((i) => mats[i]));
  m.faceMat = m.faceMat.map((x) => usedSlots.indexOf(x));
  vf.editMesh = m;
  if (isCol) {
    const f = vf.props.fivem, over = {};
    tags.forEach((t, i) => { if (t && t !== f.collisionMaterial) over[i] = t; });
    if (Object.keys(over).length) f.faceCollisionMaterials = over; else delete f.faceCollisionMaterials;
  }
  for (const o of others) sm.remove(o);
  sm._rebuildMaterials(target);
  sm.updateGeometry(target);
  sm.select([target]);
  return { object: target, faces: m.faces.length, open, holeOnly: op === 'subtract' && !line };
}
