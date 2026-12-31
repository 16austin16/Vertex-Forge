// Fast lookups in the triangles of some objects (world space, modifiers included): rays, nearest point, crossing triangles.
import * as THREE from 'three';
import { finalMesh } from './modifiers.js';

const LEAF = 6;

export class TriTree {
  /** items: scene objects. Every triangle remembers its object (index into items) and its face there. */
  constructor(items) {
    this.items = items;
    const T = [], owner = [], face = [], fin = [], v = new THREE.Vector3();
    items.forEach((o, oi) => {
      o.updateMatrixWorld();
      const m = finalMesh(o), P = m.positions.map((p) => { v.fromArray(p).applyMatrix4(o.matrixWorld); return [v.x, v.y, v.z]; });
      const mirrored = o.matrixWorld.determinant() < 0;
      m.faces.forEach((f, fi) => {
        if (f.length < 3) return;
        const tris = f.length === 3 ? [[0, 1, 2]] : m.triangulateCorners(fi);
        for (const [a, b, c] of tris) { const q = mirrored ? [a, c, b] : [a, b, c]; for (const k of q) T.push(...P[f[k]]); owner.push(oi); face.push(m.src ? m.src[fi] : fi); fin.push(fi); }
      });
    });
    const n = owner.length;
    this.T = new Float64Array(T); this.owner = owner; this.face = face; this.fin = fin; // fin: face of the final mesh, modifiers applied
    this.count = n;
    this.order = new Uint32Array(n).map((_, i) => i);
    this.C = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) this.C[3 * i + k] = (this.T[9 * i + k] + this.T[9 * i + 3 + k] + this.T[9 * i + 6 + k]) / 3;
    this.root = n ? this._build(0, n) : null;
  }
  _build(s, e) {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], c = b.slice(), { T, C, order } = this;
    for (let i = s; i < e; i++) {
      const t = order[i];
      for (let k = 0; k < 3; k++) {
        for (let j = 0; j < 9; j += 3) { const x = T[9 * t + j + k]; if (x < b[k]) b[k] = x; if (x > b[3 + k]) b[3 + k] = x; }
        const x = C[3 * t + k]; if (x < c[k]) c[k] = x; if (x > c[3 + k]) c[3 + k] = x;
      }
    }
    const node = { b, s, e, l: null, r: null };
    if (e - s <= LEAF) return node;
    let ax = 0; for (let k = 1; k < 3; k++) if (c[3 + k] - c[k] > c[3 + ax] - c[ax]) ax = k;
    if (c[3 + ax] - c[ax] < 1e-12) return node;
    order.subarray(s, e).sort((p, q) => C[3 * p + ax] - C[3 * q + ax]);
    const m = (s + e) >> 1;
    node.l = this._build(s, m); node.r = this._build(m, e);
    return node;
  }
  tri(t) { const o = 9 * t, T = this.T; return [[T[o], T[o + 1], T[o + 2]], [T[o + 3], T[o + 4], T[o + 5]], [T[o + 6], T[o + 7], T[o + 8]]]; }
  normal(t) {
    const [a, b, c] = this.tri(t), n = cross(sub(b, a), sub(c, a)), l = Math.hypot(...n);
    return l > 0 ? n.map((x) => x / l) : [0, 0, 0];
  }
  /** First hit from o along d (unit). accept(tri) may skip triangles. → { t, tri, back } or null; back: the inside of the face was hit. */
  ray(o, d, { min = 0, max = Infinity, accept = null } = {}) {
    let best = null, limit = max;
    const inv = d.map((x) => 1 / x), stack = this.root ? [this.root] : [];
    while (stack.length) {
      const nd = stack.pop(), b = nd.b;
      let lo = min, hi = limit, miss = false;
      for (let k = 0; k < 3; k++) {
        if (d[k] === 0) { if (o[k] < b[k] || o[k] > b[3 + k]) { miss = true; break; } continue; }
        let p = (b[k] - o[k]) * inv[k], q = (b[3 + k] - o[k]) * inv[k];
        if (p > q) [p, q] = [q, p];
        if (p > lo) lo = p; if (q < hi) hi = q;
        if (lo > hi + 1e-12) { miss = true; break; }
      }
      if (miss) continue;
      if (nd.l) { stack.push(nd.l, nd.r); continue; }
      for (let i = nd.s; i < nd.e; i++) {
        const t = this.order[i];
        if (accept && !accept(t)) continue;
        const h = this._rayTri(o, d, t);
        if (h && h.t >= min && h.t < limit) { limit = h.t; best = { t: h.t, tri: t, back: h.det < 0 }; }
      }
    }
    return best;
  }
  _rayTri(o, d, t) {
    const T = this.T, i = 9 * t, ax = T[i], ay = T[i + 1], az = T[i + 2];
    const e1x = T[i + 3] - ax, e1y = T[i + 4] - ay, e1z = T[i + 5] - az, e2x = T[i + 6] - ax, e2y = T[i + 7] - ay, e2z = T[i + 8] - az;
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-16) return null;
    const sx = o[0] - ax, sy = o[1] - ay, sz = o[2] - az, u = (sx * px + sy * py + sz * pz) / det;
    if (u < -1e-9 || u > 1 + 1e-9) return null;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x, w = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
    if (w < -1e-9 || u + w > 1 + 1e-9) return null;
    return { t: (e2x * qx + e2y * qy + e2z * qz) / det, det };
  }
  /** Nearest point on the triangles within max; accept(tri) may skip triangles. → { d, p, tri } or null. */
  nearest(q, max = Infinity, accept = null) {
    let best = null, d2 = max * max;
    const box = (b) => { let s = 0; for (let k = 0; k < 3; k++) { const x = q[k] < b[k] ? b[k] - q[k] : q[k] > b[3 + k] ? q[k] - b[3 + k] : 0; s += x * x; } return s; };
    const visit = (nd) => {
      if (nd.l) {
        const a = box(nd.l.b), b = box(nd.r.b), [n1, d1, n2, dd2] = a < b ? [nd.l, a, nd.r, b] : [nd.r, b, nd.l, a];
        if (d1 <= d2) visit(n1);
        if (dd2 <= d2) visit(n2);
        return;
      }
      for (let i = nd.s; i < nd.e; i++) {
        const t = this.order[i];
        if (accept && !accept(t)) continue;
        const p = closestOnTri(q, ...this.tri(t)), s = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
        if (s < d2 || (!best && s <= d2)) { d2 = s; best = { p, tri: t }; }
      }
    };
    if (this.root && box(this.root.b) <= d2) visit(this.root);
    return best && { d: Math.sqrt(d2), ...best };
  }
  /** fn(tri) for each triangle whose box touches box [x0,y0,z0,x1,y1,z1]. fn returns true to stop. */
  inBox(q, fn) {
    const stack = this.root ? [this.root] : [];
    while (stack.length) {
      const nd = stack.pop(), b = nd.b;
      if (b[0] > q[3] || b[1] > q[4] || b[2] > q[5] || b[3] < q[0] || b[4] < q[1] || b[5] < q[2]) continue;
      if (nd.l) { stack.push(nd.l, nd.r); continue; }
      for (let i = nd.s; i < nd.e; i++) if (fn(this.order[i])) return;
    }
  }
}

export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const along = (a, d, t) => [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];

function closestOnTri(p, a, b, c) { // Ericson, Real-Time Collision Detection 5.1.5
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a), d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return along(a, ab, d1 / (d1 - d3));
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return along(a, ac, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return along(b, sub(c, b), (d4 - d3) / (d4 - d3 + d5 - d6));
  const k = va + vb + vc;
  if (!(k > 0)) return a;
  return along(along(a, ab, vb / k), ac, vc / k);
}

/** Points where the edges of one triangle go through the inside of the other (touching and lying flat on each other don't count). */
export function triCross(A, B) {
  const out = [];
  const go = (P, Q) => {
    const n = cross(sub(Q[1], Q[0]), sub(Q[2], Q[0])), l = Math.hypot(...n);
    if (!(l > 0)) return;
    const s = P.map((p) => dot(sub(p, Q[0]), n) / l);
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      if (!(s[i] * s[j] < 0) || Math.min(Math.abs(s[i]), Math.abs(s[j])) < 1e-6) continue;
      const x = along(P[i], sub(P[j], P[i]), s[i] / (s[i] - s[j]));
      if ([0, 1, 2].every((k) => dot(cross(sub(Q[(k + 1) % 3], Q[k]), sub(x, Q[k])), n) > 1e-9 * l * l)) out.push(x);
    }
  };
  go(A, B); go(B, A);
  return out;
}
