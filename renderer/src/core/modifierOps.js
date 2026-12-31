// Geometry of the modifiers. Each takes an EditMesh (already a copy, may be changed) and its settings, and returns the result.
// faceMat carries the number of the face everything came from, so operations must keep it on the faces they make.
import * as THREE from 'three';
import { EditMesh } from './EditMesh.js';
import { booleanMesh } from './boolean.js';
import { keepRest } from './modifierOps2.js';

export const MAX_FACES = 300000;
const AX = { x: 0, y: 1, z: 2 };
const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = len(a); return l > 1e-12 ? mul(a, 1 / l) : [0, 0, 0]; };
const lerp = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
const rad = THREE.MathUtils.degToRad;
const ek = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
const axisVec = (k) => new THREE.Vector3(k === 'x' ? 1 : 0, k === 'y' ? 1 : 0, k === 'z' ? 1 : 0);
const normals = (m) => m.faces.map((_, i) => m.faceNormal(i, new THREE.Vector3()).toArray());
const guard = (n) => { if (n > MAX_FACES) throw new Error(`This would make ${Math.round(n).toLocaleString()} faces (limit ${MAX_FACES.toLocaleString()})`); };

/** Append a copy of b to a (fast: no per-face bookkeeping). */
function appendMesh(a, b, m4) {
  a._sync(); b._sync();
  const off = a.positions.length, v = new THREE.Vector3(), first = a.faces.length;
  for (const p of b.positions) a.positions.push(m4 ? v.fromArray(p).applyMatrix4(m4).toArray() : p.slice());
  b.faces.forEach((f, i) => { a.faces.push(f.map((x) => x + off)); a.uvs.push(b.uvs[i] ? b.uvs[i].map((u) => u.slice()) : null); a.faceMat.push(b.faceMat[i]); });
  for (const ch of new Set([...Object.keys(a.colors), ...Object.keys(b.colors)])) {
    if (!a.colors[ch]) a.colors[ch] = Array(first).fill(null);
    for (let i = 0; i < b.faces.length; i++) { const c = b.colors[ch]?.[i]; a.colors[ch].push(c ? c.map((x) => x.slice()) : null); }
  }
  if (m4 && m4.determinant() < 0) for (let i = first; i < a.faces.length; i++) a._flipFace(i);
  return a;
}

export function mirror(m, p) {
  for (const ax of ['x', 'y', 'z']) {
    if (!p[ax]) continue;
    const k = AX[ax], keep = p.flip ? -1 : 1;
    if (p.bisect && m.faces.every((f) => f.length > 2)) {
      m.slicePlane([0, 1, 2].map((i) => (i === k ? 1 : 0)), 0);
      const gone = new Set();
      m.faces.forEach((f, i) => { const c = f.reduce((s, v) => s + m.positions[v][k], 0) / f.length; if (c * keep < -1e-6) gone.add(i); });
      m.deleteFaces(gone);
    }
    const tol = p.merge ? p.mergeDistance : -1, lines = m.faces.every((f) => f.length === 2);
    const on = (v) => Math.abs(m.positions[v][k]) <= tol;
    if (p.merge) {
      m.positions.forEach((q) => { if (Math.abs(q[k]) <= tol) q[k] = 0; });
      // faces lying in the mirror plane would end up inside
      const flat = new Set(m.faces.flatMap((f, i) => (f.every(on) ? [i] : [])));
      if (!lines && flat.size && flat.size < m.faces.length) m.deleteFaces(flat);
    }
    guard(m.faces.length * 2);
    const s = [1, 1, 1]; s[k] = -1;
    appendMesh(m, m.clone(), new THREE.Matrix4().makeScale(...s));
    if (p.merge) m.mergeByDistance(Math.max(1e-6, p.mergeDistance), new Set([...m.positions.keys()].filter(on)));
  }
  return m;
}

function copies(m, mats, merge, dist) {
  guard(m.faces.length * mats.length);
  const out = new EditMesh();
  out.smooth = m.smooth; out.autoSmoothAngle = m.autoSmoothAngle; out.weighted = m.weighted;
  for (const x of mats) appendMesh(out, m, x);
  if (merge) out.mergeByDistance(Math.max(1e-6, dist));
  return out;
}

export function array(m, p) {
  const size = m.boundingBox().getSize(new THREE.Vector3());
  const t = new THREE.Vector3(...p.relative).multiply(size).add(new THREE.Vector3(...p.offset));
  const step = new THREE.Matrix4().compose(t, new THREE.Quaternion().setFromEuler(new THREE.Euler(...p.rotate.map(rad))), new THREE.Vector3(p.scale, p.scale, p.scale));
  const mats = [new THREE.Matrix4()];
  for (let i = 1; i < p.count; i++) mats.push(mats[i - 1].clone().multiply(step));
  return copies(m, mats, p.merge, p.mergeDistance);
}

export function radial(m, p) {
  const full = Math.abs(Math.abs(p.angle) - 360) < 1e-6, n = p.count, stepA = rad(p.angle) / (full ? n : Math.max(1, n - 1));
  const ax = axisVec(p.axis), out = axisVec(p.axis === 'x' ? 'y' : 'x').multiplyScalar(p.radius);
  const mats = Array.from({ length: n }, (_, i) => new THREE.Matrix4().makeTranslation(...ax.clone().multiplyScalar(p.rise * i).toArray())
    .multiply(new THREE.Matrix4().makeRotationAxis(ax, stepA * i)).multiply(new THREE.Matrix4().makeTranslation(...out.toArray())));
  return copies(m, mats, p.merge, p.mergeDistance);
}

function vertexNormals(m) {
  const fn = normals(m), out = m.positions.map(() => [0, 0, 0]), faces = m.positions.map(() => []);
  m.faces.forEach((f, fi) => f.forEach((v, i) => {
    const a = unit(sub(m.positions[f[(i + f.length - 1) % f.length]], m.positions[v])), b = unit(sub(m.positions[f[(i + 1) % f.length]], m.positions[v]));
    out[v] = add(out[v], fn[fi], Math.acos(Math.max(-1, Math.min(1, dot(a, b)))));
    faces[v].push(fi);
  }));
  return { n: out.map(unit), fn, faces };
}

export function solidify(m, p) {
  m._sync();
  guard(m.faces.length * 2);
  const { n, fn, faces } = vertexNormals(m), P = m.positions, off = P.length;
  const hi = p.thickness * (p.offset + 1) / 2, lo = p.thickness * (p.offset - 1) / 2;
  const dir = n.map((x, v) => {
    if (!p.even || !faces[v].length) return x;
    // the same thickness across each face, not along the corner
    const seen = [];
    for (const fi of faces[v]) if (!seen.some((s) => dot(s, fn[fi]) > 0.999)) seen.push(fn[fi]);
    const d = seen.reduce((s, q) => s + dot(q, x), 0) / seen.length;
    return mul(x, 1 / Math.max(0.2, d));
  });
  const use = new Map();
  m.faces.forEach((f, fi) => f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = ek(a, b); use.set(k, use.has(k) ? null : [a, b, fi, i, (i + 1) % f.length]); }));
  const inner = m.clone();
  m.positions = [...P.map((q, v) => add(q, dir[v], hi)), ...P.map((q, v) => add(q, dir[v], lo))];
  inner.faces.forEach((_, i) => inner._flipFace(i));
  inner.faces.forEach((f, i) => { const r = inner._rec(i); r.f = f.map((v) => v + off); m._pushRec(r); });
  if (p.rim) for (const e of use.values()) {
    if (!e) continue;
    const [a, b, fi, i, j] = e, uv = m.uvs[fi], r = m._newRec([b, a, a + off, b + off], m.faceMat[fi]);
    if (uv) {
      const L = len(sub(P[b], P[a])) || 1, k = Math.hypot(uv[j][0] - uv[i][0], uv[j][1] - uv[i][1]) / L, d = unit([uv[j][0] - uv[i][0], uv[j][1] - uv[i][1], 0]), s = [-d[1] * k * p.thickness, d[0] * k * p.thickness];
      r.uv = [uv[j].slice(), uv[i].slice(), [uv[i][0] - s[0], uv[i][1] - s[1]], [uv[j][0] - s[0], uv[j][1] - s[1]]];
    }
    for (const ch in m.colors) { const c = m.colors[ch][fi]; if (c) r.col[ch] = [c[j], c[i], c[i], c[j]].map((x) => x.slice()); }
    m._pushRec(r);
  }
  return m;
}

function subdivOnce(m, p) {
  m._sync();
  guard(m.faces.reduce((s, f) => s + f.length, 0));
  const P = m.positions, fn = normals(m), E = new Map();
  m.faces.forEach((f, fi) => f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = ek(a, b); if (!E.has(k)) E.set(k, { a, b, faces: [] }); E.get(k).faces.push(fi); }));
  const fp = m.faces.map((f) => mul(f.reduce((s, v) => add(s, P[v]), [0, 0, 0]), 1 / f.length));
  const cosT = Math.cos(rad(p.sharpAngle));
  const out = P.map((x) => x.slice());
  const vE = P.map(() => []), vF = P.map(() => []);
  m.faces.forEach((f, fi) => f.forEach((v) => vF[v].push(fi)));
  for (const e of E.values()) {
    e.sharp = e.faces.length !== 2 || (p.keepSharp && dot(fn[e.faces[0]], fn[e.faces[1]]) < cosT);
    const mid = lerp(P[e.a], P[e.b], 0.5);
    e.v = out.length;
    out.push(e.sharp || p.simple ? mid : mul(add(add(mul(mid, 2), fp[e.faces[0]]), fp[e.faces[1]]), 0.25));
    vE[e.a].push(e); vE[e.b].push(e);
  }
  if (!p.simple) P.forEach((q, v) => {
    const sh = vE[v].filter((e) => e.sharp), n = vF[v].length;
    if (!n || sh.length > 2) return;
    if (sh.length === 2) { const o = sh.map((e) => P[e.a === v ? e.b : e.a]); out[v] = add(add(mul(q, 0.75), o[0], 0.125), o[1], 0.125); return; }
    const F = mul(vF[v].reduce((s, f) => add(s, fp[f]), [0, 0, 0]), 1 / n);
    const R = mul(vE[v].reduce((s, e) => add(s, lerp(P[e.a], P[e.b], 0.5)), [0, 0, 0]), 1 / vE[v].length);
    out[v] = mul(add(add(F, R, 2), q, n - 3), 1 / n);
  });
  const recs = [];
  const avg = (c) => c[0].map((_, j) => c.reduce((s, x) => s + x[j], 0) / c.length);
  m.faces.forEach((f, fi) => {
    const c = out.length, r = m._rec(fi), L = f.length;
    out.push(fp[fi]);
    const split = (arr, i, round) => { const q = [arr[i], lerp(arr[i], arr[(i + 1) % L], 0.5), avg(arr), lerp(arr[(i + L - 1) % L], arr[i], 0.5)]; return round ? q.map((x) => x.map(Math.round)) : q.map((x) => x.slice()); };
    f.forEach((v, i) => {
      const q = { f: [v, E.get(ek(v, f[(i + 1) % L])).v, c, E.get(ek(f[(i + L - 1) % L], v)).v], mat: r.mat, uv: r.uv ? split(r.uv, i) : null, col: {} };
      for (const ch in r.col) q.col[ch] = r.col[ch] ? split(r.col[ch], i, true) : null;
      recs.push(q);
    });
  });
  m.positions = out;
  m._setRecs(recs);
  return m;
}
export function subsurf(m, p) { for (let i = 0; i < p.levels; i++) m = subdivOnce(m, p); return m; }

// ---------------------------------------------------------------- bevel
/** Sphere through points: { o, r } or null. */
function fitSphere(pts) {
  const c = mul(pts.reduce((s, q) => add(s, q), [0, 0, 0]), 1 / pts.length), sc = Math.max(...pts.map((q) => len(sub(q, c)))) || 1;
  const A = Array.from({ length: 4 }, () => [0, 0, 0, 0, 0]);
  for (const q of pts) { const u = mul(sub(q, c), 1 / sc), row = [2 * u[0], 2 * u[1], 2 * u[2], 1], b = dot(u, u); for (let i = 0; i < 4; i++) { for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j]; A[i][4] += row[i] * b; } }
  for (let i = 0; i < 4; i++) {
    let k = i;
    for (let j = i + 1; j < 4; j++) if (Math.abs(A[j][i]) > Math.abs(A[k][i])) k = j;
    if (Math.abs(A[k][i]) < 1e-9) return null;
    [A[i], A[k]] = [A[k], A[i]];
    for (let j = 0; j < 4; j++) if (j !== i) { const f = A[j][i] / A[i][i]; for (let l = i; l < 5; l++) A[j][l] -= f * A[i][l]; }
  }
  const x = A.map((r, i) => r[4] / r[i]), o = add(c, mul(x.slice(0, 3), sc)), r = Math.sqrt(Math.max(0, x[3] + dot(x.slice(0, 3), x.slice(0, 3)))) * sc;
  return r < 50 * sc && pts.every((q) => Math.abs(len(sub(q, o)) - r) < 0.05 * r) ? { o, r } : null;
}

/** Faces lying flat against each other become one, so that cuts left by booleans don't limit the bevel. Returns m unchanged if unsure. */
export function joinFlat(m, keyOf) {
  const P = m.positions, fn = normals(m), E = new Map();
  m.faces.forEach((f, fi) => f.forEach((a, i) => { const k = ek(a, f[(i + 1) % f.length]); if (!E.has(k)) E.set(k, []); E.get(k).push({ fi, a }); }));
  const root = m.faces.map((_, i) => i), find = (i) => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
  for (const u of E.values()) if (u.length === 2 && u[0].a !== u[1].a && dot(fn[u[0].fi], fn[u[1].fi]) > 0.99999 && keyOf(m.faceMat[u[0].fi]) === keyOf(m.faceMat[u[1].fi])) root[find(u[0].fi)] = find(u[1].fi);
  const groups = new Map();
  m.faces.forEach((_, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); });
  const regions = []; // { loops, fi, at: vertex -> corner record }
  for (const g of groups.values()) {
    const single = () => g.forEach((i) => regions.push({ loops: [m.faces[i].slice()], rec: m._rec(i), keep: true }));
    if (g.length === 1) { single(); continue; }
    const at = new Map(), inside = new Set(g), next = new Map();
    let ok = true;
    const n = fn[g[0]], d0 = dot(n, P[m.faces[g[0]][0]]);
    for (const i of g) {
      const r = m._rec(i);
      r.f.forEach((v, c) => {
        const uv = r.uv?.[c] || null, o = at.get(v), one = { uv, col: Object.fromEntries(Object.entries(r.col).map(([ch, x]) => [ch, x ? x[c] : null])) };
        if (Math.abs(dot(n, P[v]) - d0) > 1e-4) ok = false;
        if (o && (!o.uv !== !uv || (uv && Math.hypot(uv[0] - o.uv[0], uv[1] - o.uv[1]) > 1e-3) || JSON.stringify(o.col) !== JSON.stringify(one.col))) ok = false;
        at.set(v, one);
        const b = r.f[(c + 1) % r.f.length];
        if (!E.get(ek(v, b)).some((x) => x.fi !== i && inside.has(x.fi))) { if (next.has(v)) ok = false; next.set(v, b); }
      });
    }
    // one even texture mapping over all of it
    if (ok && at.values().next().value.uv) {
      const vs = [...at.keys()], a = vs[0], b = vs.reduce((x, y) => (len(sub(P[y], P[a])) > len(sub(P[x], P[a])) ? y : x)), e1 = sub(P[b], P[a]);
      const h = (v) => len(cross(e1, sub(P[v], P[a]))), c = vs.reduce((x, y) => (h(y) > h(x) ? y : x)), e2 = sub(P[c], P[a]), A = dot(e1, e1), B = dot(e1, e2), C = dot(e2, e2), D = A * C - B * B;
      const ua = at.get(a).uv, ub = at.get(b).uv, uc = at.get(c).uv;
      if (D < 1e-14) ok = false;
      else for (const v of vs) { const r = sub(P[v], P[a]), x = dot(r, e1), y = dot(r, e2), s = (C * x - B * y) / D, t = (A * y - B * x) / D, uv = at.get(v).uv; if ([0, 1].some((k) => Math.abs(ua[k] + (ub[k] - ua[k]) * s + (uc[k] - ua[k]) * t - uv[k]) > 2e-3)) { ok = false; break; } }
    }
    const loops = [];
    if (ok) while (next.size) {
      const l = [], first = next.keys().next().value;
      let v = first;
      while (next.has(v)) { l.push(v); const w = next.get(v); next.delete(v); v = w; }
      if (v !== first || l.length < 3) { ok = false; break; }
      loops.push(l);
    }
    if (!ok || !loops.length) { single(); continue; }
    regions.push({ loops, at, mat: m.faceMat[g[0]], n });
  }
  if (!regions.some((r) => !r.keep)) return m;
  // points in the middle of a straight edge
  // ... unless the texture of an untouched face bends there
  const even = new Map();
  for (const r of regions) if (r.keep && r.rec.uv) r.rec.f.forEach((v, i) => {
    const L = r.rec.f.length, a = (i + L - 1) % L, b = (i + 1) % L, la = len(sub(P[v], P[r.rec.f[a]])), lb = len(sub(P[v], P[r.rec.f[b]])), q = lerp(r.rec.uv[a], r.rec.uv[b], la / (la + lb || 1));
    if (Math.hypot(q[0] - r.rec.uv[i][0], q[1] - r.rec.uv[i][1]) > 2e-3) even.set(v, false);
  });
  const drop = new Set();
  for (let more = true; more;) {
    more = false;
    const nb = new Map();
    const loops = regions.flatMap((r) => r.loops.map((l) => l.filter((v) => !drop.has(v))));
    for (const l of loops) l.forEach((v, i) => { if (!nb.has(v)) nb.set(v, []); nb.get(v).push(ek(l[(i + l.length - 1) % l.length], l[(i + 1) % l.length])); });
    const now = new Set(), small = new Set(loops.filter((l) => l.length < 4).flat());
    for (const l of loops) l.forEach((v, i) => {
      const k = nb.get(v), a = l[(i + l.length - 1) % l.length], b = l[(i + 1) % l.length];
      if (k.length !== 2 || k[0] !== k[1] || small.has(v) || now.has(v) || now.has(a) || now.has(b) || even.get(v) === false) return;
      if (dot(unit(sub(P[v], P[a])), unit(sub(P[b], P[v]))) > 0.999999) { now.add(v); more = true; }
    });
    for (const v of now) drop.add(v);
  }
  const recs = [];
  for (const r of regions) {
    if (r.keep) { recs.push(m._pick(r.rec, r.rec.f.map((_, i) => i).filter((i) => !drop.has(r.rec.f[i])))); continue; }
    const make = (f) => { const q = m._newRec(f, r.mat), c = f.map((v) => r.at.get(v)); if (c[0].uv) q.uv = c.map((x) => x.uv.slice()); for (const ch in c[0].col) q.col[ch] = c[0].col[ch] ? c.map((x) => x.col[ch].slice()) : null; recs.push(q); };
    const loops = r.loops.map((l) => l.filter((v) => !drop.has(v)));
    if (loops.some((l) => l.length < 3)) return m;
    if (loops.length === 1) { make(loops[0]); continue; }
    const ux = unit(cross(Math.abs(r.n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], r.n)), uy = cross(r.n, ux), flat = (l) => l.map((v) => new THREE.Vector2(dot(P[v], ux), dot(P[v], uy)));
    loops.sort((a, b) => THREE.ShapeUtils.area(flat(b)) - THREE.ShapeUtils.area(flat(a)));
    const all = loops.flat(), tris = THREE.ShapeUtils.triangulateShape(flat(loops[0]), loops.slice(1).map(flat));
    if (tris.length !== all.length + 2 * (loops.length - 1) - 2) return m;
    for (const t of tris) {
      const f = t.map((i) => all[i]), q = cross(sub(P[f[1]], P[f[0]]), sub(P[f[2]], P[f[0]]));
      if (len(q) < 1e-9) return m;
      make(dot(q, r.n) < 0 ? f.reverse() : f);
    }
  }
  const out = m.clone();
  out._setRecs(recs);
  out.removeUnusedVerts();
  return out;
}

export function bevel(m, p) {
  m._sync();
  if (p.clean) { m = joinFlat(m, p.keyOf || ((x) => x)); m._sync(); }
  const P = m.positions, fn = normals(m), S = p.segments, cosT = Math.cos(rad(p.angle));
  if (p.width <= 0) return m;
  // edge -> its two corners (corner = the edge's start in that face)
  const E = new Map();
  m.faces.forEach((f, fi) => f.forEach((a, i) => { const k = ek(a, f[(i + 1) % f.length]); if (!E.has(k)) E.set(k, []); E.get(k).push({ fi, i, a }); }));
  const two = (k) => { const u = E.get(k); return u.length === 2 && u[0].a !== u[1].a && u[0].fi !== u[1].fi ? u : null; };
  const bev = new Set();
  for (const [k] of E) { const u = two(k); if (u && dot(fn[u[0].fi], fn[u[1].fi]) < cosT - 1e-6) bev.add(k); }
  if (!bev.size) return m;
  const F = m.faces, nx = (c) => F[c.fi][(c.ci + 1) % F[c.fi].length], pv = (c) => F[c.fi][(c.ci + F[c.fi].length - 1) % F[c.fi].length];
  const at = P.map(() => []);
  F.forEach((f, fi) => f.forEach((v, ci) => at[v].push({ fi, ci })));
  const dirTo = (v, w) => unit(sub(P[w], P[v]));
  const slide = (v, along, off) => { const a = dirTo(v, along), b = dirTo(v, off); return mul(a, Math.min(5, 1 / Math.max(0.05, len(cross(a, b))))); };
  const pts = [];                  // new points: { v, d: offset per unit width }
  const point = (v, d) => pts.push({ v, d }) - 1;
  const list = new Map();          // 'fi_ci' -> corner replacement: numbers (points), 'v' (the old vertex), or { arc }
  const ends = new Map();          // 'edge|v' -> { from, to, flat }
  const fans = [];                 // vertex patches
  const ck = (c) => c.fi + '_' + c.ci;
  for (let v = 0; v < P.length; v++) {
    const left = new Set(at[v].map(ck));
    const byKey = new Map(at[v].map((c) => [ck(c), c]));
    const across = (c, w) => { // the corner at v in the other face on edge (v,w)
      const u = two(ek(v, w));
      const o = u && u.find((x) => x.fi !== c.fi);
      if (!o) return null;
      const f = F[o.fi], ci = f[o.i] === v ? o.i : (o.i + 1) % f.length;
      return byKey.get(o.fi + '_' + ci) || null;
    };
    while (left.size) {
      let c = byKey.get(left.values().next().value), closed = false;
      const first = c;
      for (let g = 0; g < 500; g++) { const q = across(c, nx(c)); if (!q) break; c = q; if (c === first) { closed = true; break; } }
      let fan = [];
      for (let q = c; q && !fan.includes(q); q = across(q, pv(q))) fan.push(q);
      fan.forEach((q) => left.delete(ck(q)));
      const isB = (w) => bev.has(ek(v, w));
      if (!fan.some((q) => isB(nx(q)) || isB(pv(q)))) continue;
      if (closed) { const s = fan.findIndex((q) => isB(nx(q))); fan = [...fan.slice(s), ...fan.slice(0, s)]; }
      // groups of faces between bevelled edges
      const groups = [];
      let cur = [];
      fan.forEach((q, i) => { cur.push(q); if (isB(pv(q)) || i === fan.length - 1) { groups.push(cur); cur = []; } });
      let keepV = false, cap = null;
      const nB = closed ? groups.length : groups.length - (isB(pv(fan.at(-1))) ? 0 : 1);
      const G = groups.map((g) => {
        const a = g[0], b = g.at(-1), sB = isB(nx(a)), tB = isB(pv(b)), k = g.length;
        const set = (q, l) => list.set(ck(q), l);
        const keep = (from, to) => { for (let i = from; i < to; i++) if (!list.has(ck(g[i]))) set(g[i], ['v']); };
        if (closed && groups.length === 1) { // one bevelled edge ends here
          if (k < 2) { set(a, ['v']); return { s: point(v, [0, 0, 0]), t: null }; }
          const s = point(v, slide(v, pv(a), nx(a))), t = k === 2 ? s : point(v, slide(v, nx(b), pv(b)));
          set(a, [s]); set(b, [t]);
          if (k === 3) set(g[1], [{ arc: true }]);
          else if (k > 3) { set(g[1], ['v', s]); set(g[k - 2], [t, 'v']); keep(2, k - 2); cap = { s, t }; }
          return { s, t };
        }
        if (sB && tB) {
          let d;
          if (g.every((x) => dot(fn[x.fi], fn[a.fi]) > 0.9999)) {
            const d1 = dirTo(v, pv(b)), d2 = dirTo(v, nx(a)), sn = dot(cross(d2, d1), fn[a.fi]);
            d = Math.abs(sn) < 0.05 ? cross(fn[a.fi], d2) : mul(add(d1, d2), 1 / sn);
            if (len(d) > 8) d = mul(unit(d), 8);
          } else d = mul(add(slide(v, pv(a), nx(a)), slide(v, nx(b), pv(b))), 0.5);
          const q = point(v, d);
          g.forEach((x) => set(x, [q]));
          return { s: q, t: q };
        }
        if (tB) { // starts at an open edge
          const q = point(v, slide(v, nx(b), pv(b)));
          set(b, [q]);
          if (k > 1) { set(g[k - 2], [q, 'v']); keep(0, k - 2); keepV = true; }
          return { s: q, t: q };
        }
        const q = point(v, slide(v, pv(a), nx(a)));
        set(a, [q]);
        if (k > 1) { set(g[1], ['v', q]); keep(2, k); keepV = true; }
        return { s: q, t: q };
      });
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i], w = pv(g.at(-1));
        if (!isB(w)) continue;
        const nextG = groups[(i + 1) % groups.length];
        if (!closed && i === groups.length - 1) continue;
        const from = G[i].t ?? G[i].s, to = G[(i + 1) % groups.length].s;
        ends.set(ek(v, w) + '|' + v, { from, to, w, flat: closed && groups.length === 2, pair: closed && groups.length === 2 ? Math.min(from, to) + '-' + Math.max(from, to) : null, fiA: g.at(-1).fi, fiB: nextG[0].fi });
      }
      fans.push({ v, closed, groups, G, cap, keepV, nB, fi: fan[0].fi, isB });
    }
  }
  // width that still fits on every edge
  let width = p.width;
  const cornerPt = (fi, ci, outSide) => { const l = list.get(fi + '_' + ci); if (!l) return null; const x = outSide ? l.at(-1) : l[0]; return typeof x === 'number' ? pts[x].d : [0, 0, 0]; };
  if (p.clamp) F.forEach((f, fi) => f.forEach((a, i) => {
    const j = (i + 1) % f.length, d = sub(P[f[j]], P[a]), L = len(d), u = unit(d);
    const use = dot(cornerPt(fi, i, true) || [0, 0, 0], u) - dot(cornerPt(fi, j, false) || [0, 0, 0], u);
    if (use > 1e-6) width = Math.min(width, 0.999 * L / use);
    // ... and where a corner would cross a bevelled edge of its face
    if (f.length > 200 || L < 1e-9 || !bev.has(ek(a, f[j]))) return;
    const inw = cross(fn[fi], u), A = cornerPt(fi, i, true) || [0, 0, 0], B = cornerPt(fi, j, false) || [0, 0, 0];
    for (let c = 0; c < f.length; c++) {
      if (c === i || c === j) continue;
      const r = sub(P[f[c]], P[a]), s = dot(r, u) / L, h = dot(r, inw);
      if (s < -1e-6 || s > 1 + 1e-6 || h < 1e-6) continue;
      const near = dot(lerp(A, B, s), inw) - Math.min(dot(cornerPt(fi, c, true) || [0, 0, 0], inw), dot(cornerPt(fi, c, false) || [0, 0, 0], inw));
      if (near > 1e-6) width = Math.min(width, 0.99 * h / near);
    }
  }));
  const out = P.map((q) => q.slice());
  pts.forEach((q) => { q.id = out.length; out.push(add(P[q.v], q.d, width)); });
  // rounded profiles
  const shared = new Map();
  const profile = (e, v) => {
    if (e.ids) return e.ids;
    const A = pts[e.from].id, B = pts[e.to].id;
    if (e.pair && shared.has(e.pair)) { const s = shared.get(e.pair); return (e.ids = s[0] === A ? s : [...s].reverse()); }
    const ids = [A];
    if (A !== B) {
      const a = out[A], b = out[B], u = dirTo(v, e.w), t = (dot(sub(a, P[v]), u) + dot(sub(b, P[v]), u)) / 2;
      const C = e.flat ? P[v] : add(P[v], u, t), w = Math.min(1, len(sub(a, b)) / Math.max(1e-9, len(sub(C, a)) + len(sub(C, b))));
      for (let j = 1; j < S; j++) {
        const s = j / S, k0 = (1 - s) ** 2, k1 = 2 * s * (1 - s) * w, k2 = s * s, sum = k0 + k1 + k2;
        ids.push(out.push(mul(add(add(mul(a, k0), C, k1), b, k2), 1 / sum)) - 1);
      }
      ids.push(B);
    }
    if (e.pair) shared.set(e.pair, ids);
    return (e.ids = ids);
  };
  // UVs carry on from a face across its plane
  const uvMap = new Map();
  const uvAt = (fi) => {
    if (uvMap.has(fi)) return uvMap.get(fi);
    let fnc = null;
    const uv = m.uvs[fi], f = F[fi];
    if (uv) for (const [i, j, k] of m.triangulateCorners(fi)) {
      const o = P[f[i]], e1 = sub(P[f[j]], o), e2 = sub(P[f[k]], o), a = dot(e1, e1), b = dot(e1, e2), c = dot(e2, e2), D = a * c - b * b;
      if (D < 1e-14) continue;
      fnc = (q) => { const r = sub(q, o), x = dot(r, e1), y = dot(r, e2), s = (c * x - b * y) / D, t = (a * y - b * x) / D; return [0, 1].map((n) => uv[i][n] + (uv[j][n] - uv[i][n]) * s + (uv[k][n] - uv[i][n]) * t); };
      break;
    }
    uvMap.set(fi, fnc);
    return fnc;
  };
  const recs = [];
  const colOf = (fi, v) => { const o = {}, ci = F[fi].indexOf(v); for (const ch in m.colors) { const c = m.colors[ch][fi]; o[ch] = c ? c[Math.max(0, ci)] : null; } return o; };
  const face = (ids, fi, vs) => { // new face in the style of face fi; vs: old vertex of each corner
    const keep = ids.map((x, i) => i).filter((i) => ids[i] !== ids[(i + ids.length - 1) % ids.length]);
    if (new Set(keep.map((i) => ids[i])).size < 3) return;
    const f = keep.map((i) => ids[i]), uv = uvAt(fi), col = {};
    for (const ch in m.colors) col[ch] = m.colors[ch][fi] ? keep.map((i) => colOf(fi, vs[i])[ch].slice()) : null;
    recs.push({ f, mat: m.faceMat[fi], uv: uv ? f.map((x) => uv(out[x])) : null, col });
  };
  const arcOf = new Map(); // corner -> profile of the bevel ending there
  for (const fan of fans) if (fan.closed && fan.groups.length === 1 && fan.groups[0].length >= 3) {
    const g = fan.groups[0], e = ends.get(ek(fan.v, pv(g.at(-1))) + '|' + fan.v);
    if (e && g.length === 3) arcOf.set(ck(g[1]), profile(e, fan.v));
  }
  F.forEach((f, fi) => {
    const r = m._rec(fi);
    if (!f.some((_, ci) => list.has(fi + '_' + ci))) { recs.push(r); return; }
    const q = { f: [], mat: r.mat, uv: r.uv ? [] : null, col: {} }, uv = uvAt(fi);
    for (const ch in r.col) q.col[ch] = r.col[ch] ? [] : null;
    f.forEach((v, ci) => {
      const l = list.get(fi + '_' + ci) || ['v'];
      const ids = l.flatMap((x) => (x === 'v' ? [v] : typeof x === 'number' ? [pts[x].id] : arcOf.get(fi + '_' + ci) || [v]));
      for (const id of ids) {
        if (q.f.at(-1) === id) continue;
        q.f.push(id);
        q.uv?.push(id === v || !uv ? r.uv[ci].slice() : uv(out[id]));
        for (const ch in q.col) q.col[ch]?.push(r.col[ch][ci].slice());
      }
    });
    if (q.f.length >= 3) recs.push(q);
  });
  for (const k of bev) {
    const [x, y] = k.split('_').map(Number), ev = ends.get(k + '|' + x), ew = ends.get(k + '|' + y);
    if (!ev || !ew) continue;
    const V = profile(ev, x), W = [...profile(ew, y)].reverse();
    const n = Math.max(V.length, W.length) - 1;
    for (let j = 0; j < n; j++) face([V[Math.min(j, V.length - 1)], W[Math.min(j, W.length - 1)], W[Math.min(j + 1, W.length - 1)], V[Math.min(j + 1, V.length - 1)]], ev.fiA, [x, y, y, x]);
  }
  for (const { v, closed, groups, cap, keepV, nB, fi } of fans) {
    const arcs = groups.map((g) => ends.get(ek(v, pv(g.at(-1))) + '|' + v)).filter(Boolean).map((e) => profile(e, v));
    if (!arcs.length) continue;
    if (cap) { face([pts[cap.s].id, v, ...arcs[0].slice(0, -1)], fi, Array(arcs[0].length + 1).fill(v)); continue; }
    let ring = arcs.flatMap((a, i) => (i ? a.slice(1) : a));
    if (closed) { if (arcs.length < 3) continue; ring = ring.slice(0, -1); }
    else if (nB < 2 && !keepV) continue;
    else if (keepV) ring.push(v);
    ring = ring.filter((x, i) => x !== ring[(i + ring.length - 1) % ring.length]);
    if (S < 2 || keepV || ring.length < 5) { face(ring, fi, ring.map(() => v)); continue; }
    const sp = fitSphere(ring.map((x) => out[x])), mid = mul(ring.reduce((s, x) => add(s, out[x]), [0, 0, 0]), 1 / ring.length), R = Math.ceil(S / 2);
    const put = (q) => out.push(sp ? add(sp.o, unit(sub(q, sp.o)), sp.r) : q) - 1;
    let prev = ring;
    for (let r = 1; r < R; r++) {
      const next = ring.map((x) => put(lerp(out[x], mid, r / R)));
      prev.forEach((x, i) => { const j = (i + 1) % prev.length; face([x, prev[j], next[j], next[i]], fi, [v, v, v, v]); });
      prev = next;
    }
    const c = put(mid);
    prev.forEach((x, i) => face([x, prev[(i + 1) % prev.length], c], fi, [v, v, v]));
  }
  guard(recs.length);
  m.positions = out;
  m._setRecs(recs);
  m.removeUnusedVerts();
  m._collapseWithMap(new Map());
  return m;
}

// ---------------------------------------------------------------- shapes
export function screw(m, p) {
  m._sync();
  const fn = normals(m), P = m.positions, dirE = new Map();
  const lines = m.faces.every((f) => f.length === 2);
  if (lines) m.faces.forEach(([a, b], fi) => dirE.set(ek(a, b), { a, b, fi }));
  else m.faces.forEach((f, fi) => f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = ek(a, b); dirE.set(k, dirE.has(k) ? null : { a, b, fi }); }));
  const edges = [...dirE.values()].filter(Boolean);
  if (!edges.length) throw new Error('Needs an open outline to turn, such as a Plane (a closed shape has no outline)');
  const N = p.steps, A = rad(p.angle), full = Math.abs(Math.abs(p.angle) - 360) < 1e-6 && Math.abs(p.rise) < 1e-9;
  guard(edges.length * N);
  const ax = axisVec(p.axis), rows = full ? N : N + 1, nV = P.length, v = new THREE.Vector3(), out = [];
  for (let k = 0; k < rows; k++) {
    const M = new THREE.Matrix4().makeRotationAxis(ax, A * k / N).setPosition(...ax.clone().multiplyScalar(p.rise * k / N).toArray());
    for (const q of P) out.push(v.fromArray(q).applyMatrix4(M).toArray());
  }
  // which way the outline moves at the start
  let s = 0;
  m.faces.forEach((_, fi) => { const c = m.faceCenter(fi, new THREE.Vector3()); s += dot(fn[fi], add(mul(cross(ax.toArray(), c.toArray()), A), ax.toArray(), p.rise)) * m.faceArea(fi); });
  if (lines) for (const { a, b } of edges) { // a drawn profile: away from the axis
    const c = mul(add(P[a], P[b]), 0.5), out = c.slice();
    out[AX[p.axis]] = 0;
    s += dot(cross(mul(cross(ax.toArray(), c), A), sub(P[b], P[a])), out);
  }
  const flip = lines ? s < 0 : s > 0, r0 = m.clone();
  // distance along the outline, for UVs
  const next = new Map(edges.map((e) => [e.a, e])), dist = new Map();
  for (const e of edges) { if (dist.has(e)) continue; let d = 0; for (let x = e, g = 0; x && !dist.has(x) && g < edges.length + 1; x = next.get(x.b), g++) { dist.set(x, d); d += len(sub(P[x.b], P[x.a])); } }
  const R = (q) => { const c = P[q].slice(); c[AX[p.axis]] = 0; return len(c); };
  const rad0 = edges.reduce((t, e) => t + R(e.a), 0) / edges.length, uStep = Math.hypot(rad0 * A, p.rise) / N;
  m.positions = out;
  m._setRecs([]);
  const id = (q, k) => (full ? k % N : k) * nV + q;
  for (let k = 0; k < N; k++) for (const e of edges) {
    const d = dist.get(e), l = len(sub(P[e.b], P[e.a])), r = m._newRec([id(e.b, k), id(e.a, k), id(e.a, k + 1), id(e.b, k + 1)], r0.faceMat[e.fi]);
    r.uv = [[k * uStep, d + l], [k * uStep, d], [(k + 1) * uStep, d], [(k + 1) * uStep, d + l]];
    m._pushRec(r);
  }
  if (!full && p.caps && !lines) for (const end of [0, 1]) r0.faces.forEach((f, i) => {
    const c = r0._pick(r0._rec(i), end ? f.map((_, j) => f.length - 1 - j) : f.map((_, j) => j));
    c.f = c.f.map((q) => q + (end ? N * nV : 0));
    m._pushRec(c);
  });
  if (flip) m.faces.forEach((_, i) => m._flipFace(i));
  m.mergeByDistance(1e-5);
  m.removeUnusedVerts();
  return m;
}

export function deform(m, p) {
  const k = AX[p.axis], o1 = (k + 1) % 3, o2 = (k + 2) % 3;
  const bb = m.boundingBox(), lo = bb.min.toArray()[k], L = bb.max.toArray()[k] - lo;
  if (L < 1e-9) return m;
  const n = [0, 0, 0]; n[k] = 1;
  const lines = m.faces.every((f) => f.length === 2);
  for (let i = 1; i < p.cuts && !lines; i++) { m.slicePlane(n, lo + L * i / p.cuts); guard(m.faces.length); }
  const A = rad(p.angle);
  // faces that stay flat enough bend as they are; others would fold
  if (p.mode === 'twist') m.triangulateFaces(new Set(m.faces.flatMap((f, i) => (f.length > 4 ? [i] : []))));
  keepRest(m);
  const to = p.axis === p.toward ? ['x', 'y', 'z'][o1] : p.toward, b = AX[to];
  m.positions = m.positions.map((q) => {
    const t = (q[k] - lo) / L, r = q.slice();
    if (p.mode === 'twist') { const c = Math.cos(A * t), s = Math.sin(A * t); r[o1] = q[o1] * c - q[o2] * s; r[o2] = q[o1] * s + q[o2] * c; }
    else if (p.mode === 'bend') { if (Math.abs(A) > 1e-6) { const R = L / A, f = t * A; r[k] = lo + (R - q[b]) * Math.sin(f); r[b] = R - (R - q[b]) * Math.cos(f); } }
    else if (p.mode === 'taper') { const s = 1 + p.factor * t; r[o1] *= s; r[o2] *= s; }
    else { const s = 1 + p.factor * 4 * t * (1 - t); r[o1] *= s; r[o2] *= s; } // bulge
    return r;
  });
  return m;
}

export function wireframe(m, p) {
  m._sync();
  const { n } = vertexNormals(m), P = m.positions, t = p.thickness / 2, out = [], recs = [], E = new Map();
  m.faces.forEach((f, fi) => f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = ek(a, b); if (!E.has(k)) E.set(k, [a, b, fi]); }));
  guard(E.size * 6);
  for (const [a, b, fi] of E.values()) {
    const d = unit(sub(P[b], P[a]));
    let up = add(n[a], n[b]);
    up = sub(up, mul(d, dot(up, d)));
    if (len(up) < 1e-6) up = cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
    up = unit(up);
    const side = cross(d, up), o = out.length;
    for (const [q, e] of [[P[a], -t], [P[b], t]]) for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) out.push(add(add(add(q, d, e), side, x * t), up, y * t));
    for (const f of [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]) recs.push(m._newRec(f.map((x) => x + o), m.faceMat[fi]));
  }
  // side × up = d, so the box corners above wind outwards only for one handedness
  m.positions = out;
  m._setRecs(recs);
  const c = new THREE.Vector3().fromArray(out[0]).add(new THREE.Vector3().fromArray(out[6])).multiplyScalar(0.5);
  if (m.faceNormal(0, new THREE.Vector3()).dot(m.faceCenter(0, new THREE.Vector3()).sub(c)) < 0) m.faces.forEach((_, i) => m._flipFace(i));
  return m;
}

export function cast(m, p) {
  keepRest(m);
  const c = m.boundingBox().getCenter(new THREE.Vector3()).toArray(), use = p.shape === 'cylinder' ? [1, 0, 1] : [1, 1, 1];
  const rel = m.positions.map((q) => sub(q, c)), rr = rel.map((q) => Math.hypot(q[0] * use[0], q[1] * use[1], q[2] * use[2]));
  const R = p.radius > 0 ? p.radius : rr.reduce((s, x) => s + x, 0) / (rr.length || 1);
  m.positions = rel.map((q, i) => { const k = rr[i] > 1e-9 ? 1 + (R / rr[i] - 1) * p.factor : 1; return [0, 1, 2].map((j) => c[j] + q[j] * (use[j] ? k : 1)); });
  return m;
}

export function smooth(m, p) {
  keepRest(m);
  const nb = m.positions.map(() => new Set());
  for (const [a, b] of m.edges()) { nb[a].add(b); nb[b].add(a); }
  for (let i = 0; i < p.repeat; i++) {
    const P = m.positions;
    m.positions = P.map((q, v) => (nb[v].size ? lerp(q, mul([...nb[v]].reduce((s, w) => add(s, P[w]), [0, 0, 0]), 1 / nb[v].size), p.factor) : q));
  }
  return m;
}

export function displace(m, p) {
  keepRest(m);
  const h = (x, y, z) => { let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1440662683) ^ Math.imul(p.seed | 0, 1274126177); n = Math.imul(n ^ (n >>> 13), 1103515245); return ((n ^ (n >>> 16)) >>> 0) / 4294967295; };
  const s3 = (t) => t * t * (3 - 2 * t);
  const noise = (q) => {
    const i = q.map(Math.floor), f = q.map((x, k) => s3(x - i[k]));
    let r = 0;
    for (let a = 0; a < 8; a++) { const o = [a & 1, (a >> 1) & 1, a >> 2]; r += h(i[0] + o[0], i[1] + o[1], i[2] + o[2]) * o.reduce((w, b, k) => w * (b ? f[k] : 1 - f[k]), 1); }
    return r * 2 - 1;
  };
  const { n } = vertexNormals(m), sz = Math.max(1e-4, p.size);
  m.positions = m.positions.map((q, v) => { const u = mul(q, 1 / sz); return add(q, n[v], p.strength * (noise(u) * 0.65 + noise(mul(u, 2.03)) * 0.35)); });
  return m;
}

export function weld(m, p) { m.mergeByDistance(Math.max(1e-6, p.distance)); return m; }
export function triangulate(m) { m.triangulateFaces(); return m; }

/** B: the other object's mesh in m's space; its faces get `tag`. */
export function boolean(m, p, B, tag) {
  B.faceMat = B.faces.map(() => tag);
  const r = booleanMesh(m, B, p.op, [], [], { lining: true }).mesh;
  if (!r.faces.length) throw new Error(p.op === 'intersect' ? 'The objects do not overlap' : 'Nothing would be left');
  r.smooth = m.smooth; r.autoSmoothAngle = m.autoSmoothAngle; r.weighted = m.weighted;
  return r;
}
