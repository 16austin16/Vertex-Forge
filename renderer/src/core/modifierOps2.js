// More modifiers: lines (curve, skin), surfaces (scatter, shrinkwrap), lattice, wave, corrective smooth, decimate, weighted normals.
// A line is a "face" with two corners. Line objects (props.lines) consist of nothing else.
import * as THREE from 'three';
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';
import { EditMesh } from './EditMesh.js';
import { MAX_FACES, joinFlat } from './modifierOps.js';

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
const guard = (n) => { if (n > MAX_FACES) throw new Error(`This would make ${Math.round(n).toLocaleString()} faces (limit ${MAX_FACES.toLocaleString()})`); };
const perp = (t) => unit(cross(Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], t));
const rotate = (v, k, a) => { const c = Math.cos(a), s = Math.sin(a); return add(add(mul(v, c), cross(k, v), s), k, dot(k, v) * (1 - c)); };
const rng = (seed) => { let s = (seed | 0) ^ 0x9e3779b9; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
/** Corrective Smooth compares with the shape before the first deformation. */
export const keepRest = (m) => { if (!m.rest || m.rest.length !== m.positions.length) m.rest = m.positions.map((p) => p.slice()); };
export const isLines = (m) => m.faces.length > 0 && m.faces.every((f) => f.length === 2);

// ---------------------------------------------------------------- lines
/** Runs of edges between ends and forks: [{ verts, closed, tags }]. */
export function chains(m) {
  const nb = m.positions.map(() => []), edges = m.edges(), tag = new Map();
  m.faces.forEach((f, fi) => f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = Math.min(a, b) + '_' + Math.max(a, b); if (!tag.has(k)) tag.set(k, m.faceMat[fi]); }));
  edges.forEach(([a, b]) => { if (a !== b) { nb[a].push(b); nb[b].push(a); } });
  const used = new Set(), key = (a, b) => Math.min(a, b) + '_' + Math.max(a, b), out = [];
  const walk = (a, b) => {
    const verts = [a, b], tags = [tag.get(key(a, b))];
    used.add(key(a, b));
    while (nb[b].length === 2 && b !== a) {
      const c = nb[b].find((x) => !used.has(key(b, x)));
      if (c === undefined) break;
      used.add(key(b, c)); tags.push(tag.get(key(b, c))); verts.push(c); b = c;
    }
    const closed = verts.length > 3 && verts[0] === verts.at(-1) && nb[verts[0]].length === 2;
    if (closed) verts.pop();
    out.push({ verts, closed, tags });
  };
  nb.forEach((l, v) => { if (l.length !== 2) for (const w of l) if (!used.has(key(v, w))) walk(v, w); });
  nb.forEach((l, v) => { for (const w of l) if (!used.has(key(v, w))) walk(v, w); });
  return { list: out, nb };
}

/** Rounds lines: a smooth curve through their points. */
export function smoothLines(m, steps) {
  const { list } = chains(m), P = m.positions, out = new EditMesh(P.map((p) => p.slice()), []);
  for (const { verts, closed, tags } of list) {
    const n = verts.length, at = (i) => (closed ? P[verts[(i + n) % n]] : i < 0 ? add(P[verts[0]], sub(P[verts[0]], P[verts[1]])) : i >= n ? add(P[verts[n - 1]], sub(P[verts[n - 1]], P[verts[n - 2]])) : P[verts[i]]);
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const p = [at(i - 1), at(i), at(i + 1), at(i + 2)], k = [0];
      for (let j = 0; j < 3; j++) k.push(k[j] + Math.max(1e-6, Math.sqrt(len(sub(p[j + 1], p[j])))));
      let prev = verts[i];
      for (let s = 1; s <= steps; s++) {
        let id = verts[(i + 1) % n];
        if (s < steps) {
          const t = k[1] + (k[2] - k[1]) * s / steps, L = (a, b, ta, tb) => add(mul(a, (tb - t) / (tb - ta)), b, (t - ta) / (tb - ta));
          const a1 = L(p[0], p[1], k[0], k[1]), a2 = L(p[1], p[2], k[1], k[2]), a3 = L(p[2], p[3], k[2], k[3]);
          id = out.positions.push(L(L(a1, a2, k[0], k[2]), L(a2, a3, k[1], k[3]), k[1], k[2])) - 1;
        }
        out.faces.push([prev, id]); out.uvs.push(null); out.faceMat.push(tags[i]);
        prev = id;
      }
    }
  }
  out.smooth = m.smooth; out.autoSmoothAngle = m.autoSmoothAngle; out.weighted = m.weighted;
  return out;
}

const clean = (pts, closed) => { const o = pts.filter((p, i) => i === 0 || len(sub(p, pts[i - 1])) > 1e-6); if (closed && o.length > 1 && len(sub(o[0], o.at(-1))) < 1e-6) o.pop(); return o; };

/** Tubes along every edge of a mesh or line. */
export function skin(m, p) {
  const { list, nb } = chains(m), P = m.positions, N = p.sides, r = p.radius;
  if (!list.length) throw new Error('There are no edges');
  guard(list.reduce((s, c) => s + c.verts.length * N, 0));
  const out = new EditMesh();
  out.smooth = p.smooth; out.autoSmoothAngle = 50;
  const face = (f, tag, uv = null) => { out.faces.push(f); out.faceMat.push(tag); out.uvs.push(uv); };
  // how far tubes stop before a fork
  const ends = new Map(); // fork vertex -> [{ chain, atEnd }]
  list.forEach((c) => { if (c.closed) return; c.trim = [0, 0]; [c.verts[0], c.verts.at(-1)].forEach((v, e) => { if (nb[v].length > 2) { if (!ends.has(v)) ends.set(v, []); ends.get(v).push({ c, e }); } }); });
  for (const [v, es] of ends) {
    const dir = es.map(({ c, e }) => unit(sub(P[e ? c.verts.at(-2) : c.verts[1]], P[v])));
    let d = 0;
    for (let i = 0; i < dir.length; i++) for (let j = 0; j < i; j++) { const t = Math.acos(Math.max(-1, Math.min(1, dot(dir[i], dir[j])))); d = Math.max(d, r / Math.tan(Math.max(0.05, t / 2))); }
    d = Math.max(d, r * 0.5) * 1.08;
    for (const { c, e } of es) c.trim[e] = d;
  }
  for (const c of list) {
    c.pts = clean(c.verts.map((v) => P[v]), c.closed);
    if (c.closed || (!c.trim[0] && !c.trim[1])) continue;
    const L = c.pts.reduce((s, q, i) => s + (i ? len(sub(q, c.pts[i - 1])) : 0), 0);
    if (c.trim[0] + c.trim[1] > L * 0.95) { const k = L * 0.95 / (c.trim[0] + c.trim[1]); c.trim = c.trim.map((x) => x * k); }
    for (const e of [0, 1]) {
      let left = c.trim[e];
      if (!left) continue;
      if (e) c.pts.reverse();
      while (c.pts.length > 1) { const s = len(sub(c.pts[1], c.pts[0])); if (s > left) { c.pts[0] = lerp(c.pts[0], c.pts[1], left / s); break; } left -= s; c.pts.shift(); }
      if (e) c.pts.reverse();
    }
  }
  for (const c of list) {
    const pts = c.pts, n = pts.length;
    if (n < 2) continue;
    const segs = c.closed ? n : n - 1, T = Array.from({ length: segs }, (_, i) => unit(sub(pts[(i + 1) % n], pts[i])));
    let total = 0;
    const dist = [0];
    for (let i = 0; i < segs; i++) dist.push(total += len(sub(pts[(i + 1) % n], pts[i])));
    // frame of every segment, turned as little as possible
    let a = perp(T[0]);
    const A = [a];
    for (let i = 1; i < segs; i++) { const k = cross(T[i - 1], T[i]), s = len(k); if (s > 1e-9) a = rotate(a, unit(k), Math.atan2(s, dot(T[i - 1], T[i]))); A.push(a); }
    let twist = 0;
    if (c.closed) { const k = cross(T[segs - 1], T[0]), s = len(k); let e = s > 1e-9 ? rotate(a, unit(k), Math.atan2(s, dot(T[segs - 1], T[0]))) : a; twist = Math.atan2(dot(cross(e, A[0]), T[0]), dot(e, A[0])); }
    const tip0 = !c.closed && nb[c.verts[0]].length === 1, tip1 = !c.closed && nb[c.verts.at(-1)].length === 1;
    const rings = [];
    for (let i = 0; i < n; i++) {
      const before = c.closed ? (i + segs - 1) % segs : Math.max(0, i - 1), after = c.closed ? i : Math.min(segs - 1, i);
      const tw = twist * (c.closed && i === 0 ? 1 : before) / segs, t = T[before], bis = unit(add(t, T[after])), g = Math.max(0.3, dot(t, bis) || 1);
      const u = total ? dist[i] / total : 0, scale = p.tip === 1 ? 1 : tip0 && tip1 ? 1 + (p.tip - 1) * Math.abs(u * 2 - 1) : tip1 ? 1 + (p.tip - 1) * u : tip0 ? 1 + (p.tip - 1) * (1 - u) : 1;
      const x = rotate(c.closed && i === 0 ? a : A[before], t, c.closed && i === 0 ? twist * segs / segs : tw), y = cross(t, x), ring = [];
      for (let j = 0; j < N; j++) {
        const q = (j + 0.5) / N * Math.PI * 2, o = mul(add(mul(x, Math.cos(q)), y, Math.sin(q)), r * Math.max(0.001, scale));
        ring.push(out.positions.push(add(add(pts[i], o), t, -dot(o, bis) / g)) - 1);
      }
      rings.push(ring);
    }
    const per = 2 * r * Math.sin(Math.PI / N);
    for (let i = 0; i < segs; i++) {
      const R = rings[i], Q = rings[(i + 1) % n], tag = c.tags[Math.min(i, c.tags.length - 1)];
      for (let j = 0; j < N; j++) { const k = (j + 1) % N; face([R[j], R[k], Q[k], Q[j]], tag, [[dist[i], j * per], [dist[i], (j + 1) * per], [dist[i + 1], (j + 1) * per], [dist[i + 1], j * per]]); }
    }
    c.rings = rings;
    const cap = (ring, tag, back) => { const f = back ? [...ring].reverse() : [...ring]; face(f, tag, f.map((v) => { const j = ring.indexOf(v), q = (j + 0.5) / N * Math.PI * 2; return [r * Math.cos(q), r * Math.sin(q)]; })); };
    c.cap = (e) => (e ? cap(rings.at(-1), c.tags.at(-1), false) : cap(rings[0], c.tags[0], true));
    if (!c.closed && p.caps) { if (nb[c.verts[0]].length === 1) c.cap(0); if (nb[c.verts.at(-1)].length === 1) c.cap(1); }
  }
  // forks: the hull around the ends of the tubes
  for (const es of ends.values()) {
    const joined = es.filter(({ c }) => c.rings), of = new Map(), verts = [];
    joined.forEach(({ c, e }, i) => (e ? c.rings.at(-1) : c.rings[0]).forEach((v) => { of.set(v, i); verts.push(v); }));
    const pt = new Map(), faces = [];
    try {
      const points = verts.map((v) => { const q = new THREE.Vector3(...out.positions[v]); pt.set(q, v); return q; });
      for (const f of new ConvexHull().setFromPoints(points).faces) { const ids = []; let h = f.edge; do { ids.push(pt.get(h.head().point)); h = h.next; } while (h !== f.edge); faces.push(ids); }
    } catch { faces.length = 0; }
    const keep = faces.filter((f) => !f.every((v) => of.get(v) === of.get(f[0]))), open = new Map();
    for (const f of keep) f.forEach((v, i) => { const w = f[(i + 1) % f.length]; if (!open.delete(w + '>' + v)) open.set(v + '>' + w, 1); });
    // closed only if the hull meets every tube exactly
    const want = new Set();
    joined.forEach(({ c, e }) => { const ring = e ? c.rings.at(-1) : c.rings[0]; ring.forEach((v, i) => { const w = ring[(i + 1) % N]; want.add(e ? v + '>' + w : w + '>' + v); }); });
    if (keep.length && open.size === want.size && [...open.keys()].every((k) => want.has(k))) keep.forEach((f) => face(f, joined[0].c.tags[0]));
    else joined.forEach(({ c, e }) => c.cap(e)); // too tight: the tubes overlap instead
  }
  out._sync();
  return out;
}

/** Thin tubes that show a line object on screen. */
export function showLines(m, radius) {
  const out = skin(m, { radius, sides: 4, caps: true, tip: 1, smooth: false });
  out.uvs = out.faces.map(() => null);
  return out;
}

/** Bend a mesh along a line. path: { pts, closed } in the mesh's space, up: world up there. */
export function curve(m, p, path, up) {
  const k = AX[p.axis], i1 = (k + 1) % 3, i2 = (k + 2) % 3;
  const pts = clean(path.pts, path.closed), n = pts.length;
  if (n < 2) throw new Error('The line needs at least 2 points');
  if (path.closed) pts.push(pts[0]);
  if (p.reverse) pts.reverse();
  const segs = pts.length - 1, T = Array.from({ length: segs }, (_, i) => unit(sub(pts[i + 1], pts[i]))), D = [0];
  for (let i = 0; i < segs; i++) D.push(D[i] + len(sub(pts[i + 1], pts[i])));
  const total = D[segs];
  // side / up of every segment
  const frames = [];
  let side = null, u = null;
  for (let i = 0; i < segs; i++) {
    const t = T[i];
    if (p.upright) { const s = cross(t, up); if (len(s) > 0.02) side = unit(s); else if (!side) side = perp(up); u = up; }
    else if (!i) { const s = cross(t, up); side = len(s) > 0.02 ? unit(s) : perp(t); u = cross(side, t); }
    else { const ax = cross(T[i - 1], t), s = len(ax); if (s > 1e-9) { side = rotate(side, unit(ax), Math.atan2(s, dot(T[i - 1], t))); u = rotate(u, unit(ax), Math.atan2(s, dot(T[i - 1], t))); } }
    frames.push({ side, u });
  }
  // stations: mitred where segments meet
  const st = pts.map((q, i) => {
    const a = i ? i - 1 : path.closed ? segs - 1 : 0, b = i < segs ? i : path.closed ? 0 : segs - 1;
    const bis = unit(add(T[a], T[b])), g = Math.max(0.3, dot(T[a], bis));
    const miter = (v) => add(v, T[a], -dot(v, bis) / g);
    let { side: s, u: w } = frames[a];
    if (p.roll) { s = rotate(frames[a].side, T[a], rad(p.roll)); w = rotate(frames[a].u, T[a], rad(p.roll)); }
    if (!p.upright || p.roll) return { q, s: miter(s), u: miter(w) };
    // upright: things stay vertical, only the sides are mitred
    const h = (v) => sub(v, mul(up, dot(v, up))), ta = unit(h(T[a])), tb = unit(h(T[b])), hb = unit(add(ta, tb));
    return { q, s: len(hb) > 0.1 ? add(s, ta, -dot(s, hb) / Math.max(0.3, dot(ta, hb))) : s, u: w };
  });
  const place = (d, side_, up_) => {
    let i = 0;
    if (d >= total) i = segs - 1; else if (d > 0) { let lo = 0, hi = segs - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (D[mid] <= d) lo = mid; else hi = mid - 1; } i = lo; }
    const f = (d - D[i]) / (D[i + 1] - D[i]), A = st[i], B = st[i + 1], c = Math.max(0, Math.min(1, f));
    return add(add(lerp(A.q, B.q, f), lerp(A.s, B.s, c), side_), lerp(A.u, B.u, c), up_);
  };
  // the mesh's two other axes: which one is up
  const [sAxis, uAxis, sSign] = k === 0 ? [2, 1, 1] : k === 2 ? [0, 1, -1] : [0, 2, 1];
  const bb = m.boundingBox(), lo = bb.min.toArray()[k], L = bb.max.toArray()[k] - lo, lines = isLines(m);
  if (L < 1e-6 && p.fit !== 'keep') throw new Error('The object has no length along this axis');
  let count = 1, step = L, stretch = 1;
  if (p.fit === 'stretch') stretch = total / L;
  if (p.fit === 'fill') { step = Math.max(1e-4, L + p.gap); count = Math.max(1, Math.round((total + (path.closed ? 0 : p.gap)) / step)); guard(count * m.faces.length); stretch = total / (count * step - (path.closed ? 0 : p.gap)); }
  const out = new EditMesh(), rest = [], normal = [0, 0, 0];
  normal[k] = 1;
  for (let c = 0; c < count; c++) {
    const piece = m.clone(), from = (p.fit === 'fill' ? c * step : 0) * stretch + (p.fit === 'fill' ? 0 : p.start);
    if (!lines) for (const d of D) { const x = lo + (d - from) / stretch; if (x > lo + 1e-5 && x < lo + L - 1e-5) { piece.slicePlane(normal, x); guard(piece.faces.length + out.faces.length); } }
    rest.push(...piece.positions.map((q) => add(q, normal, c * step)));
    piece.positions = piece.positions.map((q) => place((q[k] - lo) * stretch + from, q[sAxis] * sSign, q[uAxis]));
    const off = out.positions.length;
    out.positions.push(...piece.positions);
    piece.faces.forEach((f, i) => out._pushRec({ ...piece._rec(i), f: f.map((v) => v + off) }));
  }
  out.smooth = m.smooth; out.autoSmoothAngle = m.autoSmoothAngle; out.weighted = m.weighted;
  out.rest = rest;
  if (p.merge && p.fit === 'fill') out.mergeByDistance(1e-4);
  return out;
}

// ---------------------------------------------------------------- surfaces
/** Search tree over the triangles of a mesh. */
export class TriTree {
  constructor(m) {
    this.T = [];
    m._sync();
    m.faces.forEach((f, fi) => { for (const t of m.triangulateCorners(fi)) { const [a, b, c] = t.map((i) => m.positions[f[i]]), n = cross(sub(b, a), sub(c, a)); if (len(n) > 1e-12) this.T.push({ a, b, c, n: unit(n), area: len(n) / 2, fi }); } });
    const build = (l) => {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const t of l) for (const q of [t.a, t.b, t.c]) for (let k = 0; k < 3; k++) { if (q[k] < lo[k]) lo[k] = q[k]; if (q[k] > hi[k]) hi[k] = q[k]; }
      if (l.length <= 6) return { lo, hi, l };
      const k = [0, 1, 2].reduce((x, y) => (hi[y] - lo[y] > hi[x] - lo[x] ? y : x));
      l.sort((x, y) => x.a[k] + x.b[k] + x.c[k] - y.a[k] - y.b[k] - y.c[k]);
      const h = l.length >> 1;
      return { lo, hi, A: build(l.slice(0, h)), B: build(l.slice(h)) };
    };
    this.root = this.T.length ? build([...this.T]) : null;
  }
  nearest(q) {
    let best = null, bd = Infinity;
    const box = (n) => { let d = 0; for (let k = 0; k < 3; k++) { const x = Math.max(n.lo[k] - q[k], 0, q[k] - n.hi[k]); d += x * x; } return d; };
    const v = new THREE.Vector3(), Q = new THREE.Vector3(...q), tri = new THREE.Triangle();
    const go = (n) => {
      if (n.l) { for (const t of n.l) { tri.a.fromArray(t.a); tri.b.fromArray(t.b); tri.c.fromArray(t.c); tri.closestPointToPoint(Q, v); const d = v.distanceToSquared(Q); if (d < bd) { bd = d; best = { p: v.toArray(), t }; } } return; }
      const a = box(n.A), b = box(n.B);
      for (const [x, d] of a < b ? [[n.A, a], [n.B, b]] : [[n.B, b], [n.A, a]]) if (d < bd) go(x);
    };
    if (this.root) go(this.root);
    return best && { ...best, d: Math.sqrt(bd) };
  }
  /** Along d (unit): { p, t, d } or null. */
  ray(o, d) {
    let best = null, bd = Infinity;
    const hits = (n) => { let t0 = 0, t1 = bd; for (let k = 0; k < 3; k++) { if (Math.abs(d[k]) < 1e-12) { if (o[k] < n.lo[k] - 1e-6 || o[k] > n.hi[k] + 1e-6) return false; continue; } let a = (n.lo[k] - 1e-6 - o[k]) / d[k], b = (n.hi[k] + 1e-6 - o[k]) / d[k]; if (a > b) [a, b] = [b, a]; if (a > t0) t0 = a; if (b < t1) t1 = b; if (t0 > t1) return false; } return true; };
    const go = (n) => {
      if (!hits(n)) return;
      if (!n.l) { go(n.A); go(n.B); return; }
      for (const t of n.l) {
        const e1 = sub(t.b, t.a), e2 = sub(t.c, t.a), h = cross(d, e2), det = dot(e1, h);
        if (Math.abs(det) < 1e-14) continue;
        const s = sub(o, t.a), u = dot(s, h) / det, q = cross(s, e1), v = dot(d, q) / det, x = dot(e2, q) / det;
        if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6 && x >= -1e-6 && x < bd) { bd = x; best = { p: add(o, d, x), t, d: x }; }
      }
    };
    if (this.root) go(this.root);
    return best;
  }
}

export function shrinkwrap(m, p, B) {
  const tree = new TriTree(B);
  if (!tree.root) throw new Error('The other object has no surface');
  keepRest(m);
  const dir = [0, 0, 0];
  dir[AX[p.axis]] = 1;
  m.positions = m.positions.map((q) => {
    let hit = null, off = null;
    if (p.mode === 'nearest') { hit = tree.nearest(q); if (hit) off = hit.t.n; }
    else for (const s of p.direction === 'both' ? [-1, 1] : p.direction === 'minus' ? [-1] : [1]) { const d = mul(dir, s), h = tree.ray(q, d); if (h && (!hit || h.d < hit.d)) { hit = h; off = p.direction === 'both' ? (h.t.n[AX[p.axis]] < 0 ? mul(dir, -1) : dir) : mul(d, -1); } }
    if (!hit || (p.limit > 0 && hit.d > p.limit)) return q;
    return lerp(q, add(hit.p, off, p.offset), p.factor);
  });
  return m;
}

/** B: the mesh to scatter, already turned and scaled into m's space around its own origin. up: world up. tags: faceMat of B's slots. */
export function scatter(m, p, B, up) {
  const tree = new TriTree(m), T = tree.T, out = p.keep ? m : new EditMesh(), cosS = Math.cos(rad(p.slope));
  const ok = T.filter((t) => dot(t.n, up) >= cosS - 1e-9), sum = [];
  let total = 0;
  for (const t of ok) sum.push(total += t.area);
  if (!total) throw new Error(T.length ? 'No face is flat enough: raise Max slope' : 'The object has no surface');
  const want = Math.min(p.max, Math.round(total * p.density)), R = rng(p.seed), placed = [];
  guard(want * B.faces.length + m.faces.length);
  const grid = new Map(), cell = (q) => q.map((x) => Math.floor(x / p.spacing)), bbLow = p.sink;
  B._sync();
  for (let tries = 0; placed.length < want && tries < want * 12; tries++) {
    const x = R() * total;
    let lo = 0, hi = sum.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sum[mid] < x) lo = mid + 1; else hi = mid; }
    const t = ok[lo];
    let a = R(), b = R();
    if (a + b > 1) { a = 1 - a; b = 1 - b; }
    const q = add(add(t.a, sub(t.b, t.a), a), sub(t.c, t.a), b);
    if (p.spacing > 0) {
      const c = cell(q);
      let near = false;
      for (let i = -1; i < 2 && !near; i++) for (let j = -1; j < 2 && !near; j++) for (let l = -1; l < 2; l++) if ((grid.get([c[0] + i, c[1] + j, c[2] + l].join()) || []).some((w) => len(sub(w, q)) < p.spacing)) { near = true; break; }
      if (near) continue;
      const key = c.join();
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(q);
    }
    placed.push(q);
    const upTo = p.align ? t.n : up, quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(...up), new THREE.Vector3(...upTo));
    quat.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...up), rad(p.turn) * (R() - 0.5) * 2));
    if (p.tilt) quat.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(R() - 0.5, R() - 0.5, R() - 0.5).normalize(), rad(p.tilt) * (R() - 0.5) * 2));
    const s = p.minScale + (p.maxScale - p.minScale) * R(), M = new THREE.Matrix4().compose(new THREE.Vector3(...add(q, upTo, -bbLow)), quat, new THREE.Vector3(s, s, s));
    const v = new THREE.Vector3(), off = out.positions.length;
    for (const w of B.positions) out.positions.push(v.fromArray(w).applyMatrix4(M).toArray());
    B.faces.forEach((f, i) => { const r = B._rec(i); out._pushRec({ f: f.map((w) => w + off), mat: r.mat, uv: r.uv && r.uv.map((w) => w.slice()), col: r.col }); });
  }
  out.smooth = m.smooth || B.smooth; out.autoSmoothAngle = m.smooth ? m.autoSmoothAngle : B.smooth ? Math.min(60, B.autoSmoothAngle) : m.autoSmoothAngle;
  return out;
}

// ---------------------------------------------------------------- deform
/** cage: { n, min, max, P }; to/from: mesh space to cage space and back. */
export function lattice(m, p, cage, to) {
  keepRest(m);
  const [nx, ny, nz] = cage.n, size = sub(cage.max, cage.min), v = new THREE.Vector3(), back = to.clone().invert(), rotBack = new THREE.Matrix3().setFromMatrix4(back);
  const at = (i, j, k) => { const id = i + nx * (j + ny * k), r = [cage.min[0] + size[0] * i / (nx - 1), cage.min[1] + size[1] * j / (ny - 1), cage.min[2] + size[2] * k / (nz - 1)]; return sub(cage.P[id], r); };
  const delta = [];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) delta.push(at(i, j, k));
  const bern = (n) => { const c = [1]; for (let i = 1; i < n; i++) c.push(c[i - 1] * (n - i) / i); return (t) => c.map((b, i) => b * t ** i * (1 - t) ** (n - 1 - i)); };
  const lin = (n) => (t) => { const w = Array(n).fill(0), x = t * (n - 1), i = Math.min(n - 2, Math.floor(x)); w[i] = 1 - (x - i); w[i + 1] = x - i; return w; };
  const W = cage.n.map(p.smooth ? bern : lin);
  m.positions = m.positions.map((q) => {
    v.fromArray(q).applyMatrix4(to);
    const t = v.toArray().map((x, k) => Math.max(0, Math.min(1, size[k] > 1e-9 ? (x - cage.min[k]) / size[k] : 0.5))), w = t.map((x, k) => W[k](x));
    let d = [0, 0, 0];
    for (let k = 0; k < nz; k++) if (w[2][k]) for (let j = 0; j < ny; j++) if (w[1][j]) for (let i = 0; i < nx; i++) if (w[0][i]) d = add(d, delta[i + nx * (j + ny * k)], w[0][i] * w[1][j] * w[2][k]);
    return add(q, v.fromArray(d).applyMatrix3(rotBack).toArray(), p.factor);
  });
  return m;
}

export function wave(m, p) {
  const u = AX[p.up], [a, b] = [0, 1, 2].filter((k) => k !== u), along = p.ring ? null : p.along === p.up ? a : AX[p.along];
  const bb = m.boundingBox();
  if (!isLines(m) && !p.ring) { const n = [0, 0, 0], lo = bb.min.toArray()[along], L = bb.max.toArray()[along] - lo; n[along] = 1; if (L > 1e-9) for (let i = 1; i < p.cuts; i++) { m.slicePlane(n, lo + L * i / p.cuts); guard(m.faces.length); } }
  // flat faces with many corners would fold
  if (!isLines(m)) m.triangulateFaces(new Set(m.faces.flatMap((f, i) => (f.length > 4 ? [i] : []))));
  keepRest(m);
  const c = bb.getCenter(new THREE.Vector3()).toArray(), k = Math.PI * 2 / Math.max(1e-4, p.length);
  m.positions = m.positions.map((q) => {
    const d = p.ring ? Math.hypot(q[a] - c[a], q[b] - c[b]) : q[along] - bb.min.toArray()[along], r = q.slice();
    const fade = p.fade > 0 ? Math.exp(-d / p.fade) : 1;
    r[u] += p.height * fade * Math.sin(d * k + rad(p.phase));
    return r;
  });
  return m;
}

function neighbours(m) {
  const nb = m.positions.map(() => []), edge = new Map();
  m.faces.forEach((f) => f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = Math.min(a, b) + '_' + Math.max(a, b); edge.set(k, (edge.get(k) || 0) + 1); }));
  const border = new Set();
  for (const [k, n] of edge) { const [a, b] = k.split('_').map(Number); nb[a].push(b); nb[b].push(a); if (n === 1) { border.add(a); border.add(b); } }
  return { nb, border };
}
function frames(m, P, nb) {
  const n = P.map(() => [0, 0, 0]);
  for (const f of m.faces) f.forEach((v, i) => { const a = sub(P[f[(i + 1) % f.length]], P[v]), b = sub(P[f[(i + f.length - 1) % f.length]], P[v]); n[v] = add(n[v], cross(a, b)); });
  return n.map((x, v) => { const N = unit(x), e = nb[v].length ? sub(P[nb[v][0]], P[v]) : [1, 0, 0]; let t = sub(e, mul(N, dot(e, N))); t = len(t) > 1e-9 ? unit(t) : perp(N); return [N, t, cross(N, t)]; });
}
export function corrective(m, p) {
  const { nb, border } = neighbours(m), still = (v) => !nb[v].length || (p.pin && border.has(v));
  const relax = (P, f) => P.map((q, v) => (still(v) ? q : lerp(q, mul(nb[v].reduce((s, w) => add(s, P[w]), [0, 0, 0]), 1 / nb[v].length), f)));
  if (!p.detail) { // keeps the volume: smooth, then push back out
    let P = m.positions;
    for (let i = 0; i < p.repeat; i++) P = relax(relax(P, p.factor), -p.factor * 1.04);
    m.positions = P;
    return m;
  }
  if (!m.rest || m.rest.length !== m.positions.length) throw new Error('Put it below a modifier that bends the shape (Twist / Bend, Curve, Lattice, Wave…), or switch off Keep detail');
  const soft = (P) => { for (let i = 0; i < p.repeat; i++) P = relax(P, p.factor); return P; };
  const a = soft(m.rest), b = soft(m.positions), A = frames(m, a, nb), B = frames(m, b, nb);
  m.positions = b.map((q, v) => { const d = sub(m.rest[v], a[v]); return A[v].reduce((s, ax, i) => add(s, B[v][i], dot(d, ax)), q); });
  return m;
}

// ---------------------------------------------------------------- clean up
let ready = false;
MeshoptSimplifier.ready.then(() => { ready = true; });

/** Edges to keep: marked sharp, or bent more than `angle` degrees. → [[a, b], …] */
function creaseEdges(m, angle) {
  const n = m.positions.length, E = new Map(), N = m.faces.map((_, i) => m.faceNormal(i)), cos = Math.cos(angle * Math.PI / 180);
  m.faces.forEach((f, fi) => f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = a < b ? a * n + b : b * n + a; if (!E.has(k)) E.set(k, [a, b]); E.get(k).push(fi); }));
  const marked = new Set((m.sharp || []).map(([a, b]) => (a < b ? a * n + b : b * n + a)));
  return [...E].filter(([k, e]) => marked.has(k) || (e.length === 4 && N[e[2]].dot(N[e[3]]) < cos)).map(([, e]) => [e[0], e[1]]);
}
/** Which side of the creases each corner is on: vertex → Map(face → group). */
function creaseSides(m, edges) {
  const nv = m.positions.length, start = new Int32Array(nv + 1);
  for (const f of m.faces) for (const v of f) start[v + 1]++;
  for (let v = 0; v < nv; v++) start[v + 1] += start[v];
  const adj = new Int32Array(start[nv]), at = start.slice(0, nv);
  m.faces.forEach((f, fi) => { for (const v of f) adj[at[v]++] = fi; });
  return EditMesh.prototype._sharpFans.call({ sharp: edges, faces: m.faces }, start, adj, nv);
}

/**
 * Fewer triangles. ratio, or target (a number of triangles); border: open edges stay; crease: degrees, edges bent more than
 * this may only get fewer points along themselves; hold: Set of faces that stay as they are; maxError: metres, stop before
 * the surface moves further than this.
 */
export function decimate(m, p) {
  if (p.mode === 'flat') return joinFlat(m, p.keyOf);
  if (!ready) throw new Error('Still loading: try again in a moment');
  m._sync();
  const ids = new Map(), pos = [], info = [], idx = [], edges = p.crease > 0 ? creaseEdges(m, p.crease) : m.sharp || [];
  const sides = edges.length ? creaseSides(m, edges) : null, heldV = new Set(p.hold ? [...p.hold].flatMap((f) => m.faces[f] || []) : []);
  m.faces.forEach((f, fi) => {
    const mat = p.keyOf(m.faceMat[fi]);
    for (const t of m.triangulateCorners(fi)) for (const c of t) {
      const uv = m.uvs[fi]?.[c], col = {};
      let k = f[c] + '|' + mat + '|' + (uv ? uv.map((x) => x.toFixed(5)) : '') + '|' + (sides?.get(f[c])?.get(fi) ?? '');
      for (const ch in m.colors) { col[ch] = m.colors[ch][fi]?.[c] || null; k += '|' + (col[ch] || ''); }
      let id = ids.get(k);
      if (id === undefined) { id = info.length; ids.set(k, id); info.push({ v: f[c], uv, col, tag: m.faceMat[fi], fi }); pos.push(...m.positions[f[c]]); }
      idx.push(id);
    }
  });
  const target = Math.min(idx.length, Math.max(3, p.target > 0 ? Math.floor(p.target) * 3 : Math.floor(idx.length / 3 * p.ratio) * 3));
  // near the middle of the mesh, so 32-bit numbers keep their digits
  const c0 = [0, 1, 2].map((k) => { let lo = Infinity, hi = -Infinity; for (let i = k; i < pos.length; i += 3) { if (pos[i] < lo) lo = pos[i]; if (pos[i] > hi) hi = pos[i]; } return (lo + hi) / 2; });
  const flags = [...(p.border ? ['LockBorder'] : []), ...(p.maxError > 0 ? ['ErrorAbsolute'] : [])];
  const [res] = MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(idx), Float32Array.from(pos, (x, i) => x - c0[i % 3]), 3, new Float32Array(0), 0, [],
    heldV.size ? Uint8Array.from(info, (x) => (heldV.has(x.v) ? 1 : 0)) : null, target, p.maxError > 0 ? p.maxError : 1, flags);
  const recs = [], meet = new Map(); // meet: edge of the result → the wedges on it; two different ones on a crease
  for (let i = 0; i < res.length; i += 3) {
    const c = [info[res[i]], info[res[i + 1]], info[res[i + 2]]], f = c.map((x) => x.v);
    if (new Set(f).size < 3) continue;
    if (m.sharp) c.forEach((x, k) => { const y = c[(k + 1) % 3], key = x.v < y.v ? x.v + '_' + y.v : y.v + '_' + x.v, s = (q) => sides?.get(q.v)?.get(q.fi); if (!meet.has(key)) meet.set(key, { e: [x.v, y.v], s: new Set() }); meet.get(key).s.add(`${x.v < y.v ? s(x) + ',' + s(y) : s(y) + ',' + s(x)}`); });
    const col = {};
    for (const ch in m.colors) col[ch] = c.every((x) => x.col[ch]) ? c.map((x) => x.col[ch].slice()) : null;
    recs.push({ f, mat: c[0].tag, uv: c.every((x) => x.uv) ? c.map((x) => x.uv.slice()) : null, col });
  }
  m._setRecs(recs);
  if (m.sharp) m.sharp = [...meet.values()].filter((x) => x.s.size > 1).map((x) => x.e);
  m.removeUnusedVerts();
  return m;
}

export function weighted(m, p) {
  m.smooth = true;
  m.autoSmoothAngle = p.angle;
  m.weighted = p.strength;
  return m;
}
