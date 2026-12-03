// Pure geometry builders for FiveM mode (no DOM / app access; testable in node).
// All inputs and outputs here are GTA coordinates (Z-up, metres) unless stated otherwise.
import { EditMesh } from '../core/EditMesh.js';
import { toApp } from './coords.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-15 ? a.map((x) => x / l) : [0, 0, 0]; };

/** Newell normal of a polygon given as points. */
export function polygonNormal(pts) {
  const n = [0, 0, 0];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    n[0] += (p[1] - q[1]) * (p[2] + q[2]);
    n[1] += (p[2] - q[2]) * (p[0] + q[0]);
    n[2] += (p[0] - q[0]) * (p[1] + q[1]);
  }
  return norm(n);
}

/**
 * Wall solid with rectangular openings (GTA coords). All quads, conforming grid (no T-junctions), closed.
 * @param {Object} p
 * @param {'x'|'y'} p.axis   direction the wall runs along
 * @param {number} p.c       wall centre-line coordinate on the other horizontal axis (y for axis 'x', x for axis 'y')
 * @param {number} p.a0      start along axis
 * @param {number} p.a1      end along axis
 * @param {number} p.z0      bottom
 * @param {number} p.z1      top
 * @param {number} p.thick   thickness (centred on c)
 * @param {{a0:number,a1:number,z0:number,z1:number}[]} [p.openings]
 * @param {number} [p.uv_scale=1]  UV units per metre
 * @returns {{positions:number[][], faces:number[][], uvs:number[][][], stats:Object}}  GTA positions
 */
export function buildWallWithOpenings(p) {
  const axis = p.axis === 'y' ? 'y' : 'x';
  let a0 = +p.a0, a1 = +p.a1, z0 = +p.z0, z1 = +p.z1;
  if (a1 < a0) [a0, a1] = [a1, a0];
  if (z1 < z0) [z0, z1] = [z1, z0];
  const t = Math.abs(+p.thick || 0.2), c = +p.c || 0, s = p.uv_scale ?? 1;
  if (!(a1 - a0 > 1e-6) || !(z1 - z0 > 1e-6)) throw new Error('wall: a1 > a0 and z1 > z0 required');
  const eps = 1e-7;
  const ops = (p.openings || []).map((o) => {
    let [oa0, oa1] = [+o.a0, +o.a1].sort((x, y) => x - y);
    let [oz0, oz1] = [+o.z0, +o.z1].sort((x, y) => x - y);
    oa0 = Math.max(oa0, a0); oa1 = Math.min(oa1, a1); oz0 = Math.max(oz0, z0); oz1 = Math.min(oz1, z1);
    return { a0: oa0, a1: oa1, z0: oz0, z1: oz1 };
  }).filter((o) => o.a1 - o.a0 > 1e-6 && o.z1 - o.z0 > 1e-6);
  const uniq = (arr) => { arr.sort((x, y) => x - y); const out = []; for (const v of arr) if (!out.length || v - out[out.length - 1] > 1e-6) out.push(v); return out; };
  const A = uniq([a0, a1, ...ops.flatMap((o) => [o.a0, o.a1])]);
  const Z = uniq([z0, z1, ...ops.flatMap((o) => [o.z0, o.z1])]);
  const nA = A.length - 1, nZ = Z.length - 1;
  // solid cells
  const solid = (i, j) => {
    if (i < 0 || j < 0 || i >= nA || j >= nZ) return false;
    const am = (A[i] + A[i + 1]) / 2, zm = (Z[j] + Z[j + 1]) / 2;
    return !ops.some((o) => am > o.a0 + eps && am < o.a1 - eps && zm > o.z0 + eps && zm < o.z1 - eps);
  };
  // side: -1 = front (lower coordinate), +1 = back
  const P = (a, z, side) => {
    const w = c + side * t / 2;
    return axis === 'x' ? [a, w, z] : [w, a, z];
  };
  const positions = [], faces = [], uvs = [];
  const vmap = new Map();
  const vid = (i, j, side) => {
    const k = i + ',' + j + ',' + side;
    let id = vmap.get(k);
    if (id === undefined) { id = positions.length; positions.push(P(A[i], Z[j], side)); vmap.set(k, id); }
    return id;
  };
  // outward direction for the "thickness" axis: side*-1 for front... front normal points to -thickness axis
  const thickDir = (side) => (axis === 'x' ? [0, side, 0] : [side, 0, 0]);
  const alongDir = (sgn) => (axis === 'x' ? [sgn, 0, 0] : [0, sgn, 0]);
  const addQuad = (ids, want, uvOf) => {
    const pts = ids.map((i) => positions[i]);
    let f = ids;
    if (dot(polygonNormal(pts), want) < 0) f = ids.slice().reverse();
    faces.push(f);
    uvs.push(f.map((i) => uvOf(positions[i])));
  };
  const aOf = (q) => (axis === 'x' ? q[0] : q[1]);
  const wOf = (q) => (axis === 'x' ? q[1] : q[0]) - c;
  let caps = 0;
  for (let i = 0; i < nA; i++) for (let j = 0; j < nZ; j++) {
    if (!solid(i, j)) continue;
    for (const side of [-1, 1]) {
      // front face (side -1) seen from -thickness: u runs along a reversed so textures aren't mirrored
      addQuad([vid(i, j, side), vid(i + 1, j, side), vid(i + 1, j + 1, side), vid(i, j + 1, side)], thickDir(side),
        (q) => [(side < 0 ? aOf(q) : -aOf(q)) * s, q[2] * s]);
    }
    // caps toward non-solid neighbours
    if (!solid(i - 1, j)) { addQuad([vid(i, j, -1), vid(i, j + 1, -1), vid(i, j + 1, 1), vid(i, j, 1)], alongDir(-1), (q) => [wOf(q) * s, q[2] * s]); caps++; }
    if (!solid(i + 1, j)) { addQuad([vid(i + 1, j, -1), vid(i + 1, j + 1, -1), vid(i + 1, j + 1, 1), vid(i + 1, j, 1)], alongDir(1), (q) => [-wOf(q) * s, q[2] * s]); caps++; }
    if (!solid(i, j - 1)) { addQuad([vid(i, j, -1), vid(i + 1, j, -1), vid(i + 1, j, 1), vid(i, j, 1)], [0, 0, -1], (q) => [aOf(q) * s, wOf(q) * s]); caps++; }
    if (!solid(i, j + 1)) { addQuad([vid(i, j + 1, -1), vid(i + 1, j + 1, -1), vid(i + 1, j + 1, 1), vid(i, j + 1, 1)], [0, 0, 1], (q) => [aOf(q) * s, wOf(q) * s]); caps++; }
  }
  return { positions, faces, uvs, stats: { openings: ops.length, quads: faces.length, caps, grid: [nA, nZ] } };
}

/**
 * Convert a GTA-space mesh to an app EditMesh centred on its bbox centre.
 * Returns { editMesh, positionApp } — create the object at positionApp.
 */
export function gtaMeshToApp(positions, faces, uvs = null, centre = null) {
  let cg = centre;
  if (!cg) {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const q of positions) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], q[k]); mx[k] = Math.max(mx[k], q[k]); }
    cg = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
  }
  const ca = toApp(cg);
  const local = positions.map((q) => { const a = toApp(q); return [a[0] - ca[0], a[1] - ca[1], a[2] - ca[2]]; });
  return { editMesh: new EditMesh(local, faces.map((f) => f.slice()), uvs), positionApp: ca, centreGta: cg };
}

/** Axis-aligned box mesh (GTA min/max) as GTA positions + outward CCW quads. */
export function boxGta(min, max) {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const positions = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7]];
  return { positions, faces };
}

/** Four points in order around their middle, whatever order they were picked in. */
function around(pts) {
  const c = [0, 1, 2].map((k) => pts.reduce((m, p) => m + p[k] / pts.length, 0));
  let n = [0, 0, 0], best = -1;
  for (const p of pts) for (const q of pts) { const x = cross(sub(p, c), sub(q, c)), l = Math.hypot(...x); if (l > best) { best = l; n = norm(x); } }
  const u = norm(sub(pts[0], c)), w = cross(n, u);
  return pts.map((p) => ({ p, a: Math.atan2(dot(sub(p, c), w), dot(sub(p, c), u)) })).sort((x, y) => x.a - y.a).map((o) => o.p);
}

/**
 * Four portal corners from picked points (GTA). 2 points = opposite corners of an upright opening; level points (on a
 * line or a floor) need height, or flat = a hole in a floor; 4 = those corners; more = the rectangle around them.
 * @returns {{ corners:number[][], kind:'upright'|'flat' } | { level:true, line:boolean } | { error:string }}
 */
export function portalCorners(pts, { height = null, flat = false } = {}) {
  const MIN = 0.05;
  if (pts.length < 2) return { error: 'Select at least two corners of the opening' };
  const lo = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k]))), hi = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])));
  // furthest-apart points across the floor
  let a = pts[0], b = pts[1], far = -1;
  for (const p of pts) for (const q of pts) { const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d > far) { far = d; a = p; b = q; } }
  if (far < MIN) return { error: 'The corners are straight above each other. Pick corners on both sides of the opening.' };
  const u = [(b[0] - a[0]) / far, (b[1] - a[1]) / far];
  const off = Math.max(...pts.map((p) => Math.abs((p[0] - a[0]) * -u[1] + (p[1] - a[1]) * u[0]))); // how far from one upright plane
  const level = hi[2] - lo[2] < MIN;
  if (level && !flat) {
    if (!(height > 0)) return { level: true, line: pts.length === 2 ? Math.min(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) < MIN : off < MIN };
    return { corners: [[a[0], a[1], lo[2]], [b[0], b[1], lo[2]], [b[0], b[1], lo[2] + height], [a[0], a[1], lo[2] + height]], kind: 'upright' };
  }
  if (level || off >= Math.max(MIN, (hi[2] - lo[2]))) { // a hole in a floor or ceiling
    if (pts.length === 4) return { corners: around(pts), kind: 'flat' };
    const z = (lo[2] + hi[2]) / 2;
    if (hi[0] - lo[0] < MIN || hi[1] - lo[1] < MIN) return { error: 'Those corners are in a line. Pick diagonally opposite corners.' };
    return { corners: [[lo[0], lo[1], z], [hi[0], lo[1], z], [hi[0], hi[1], z], [lo[0], hi[1], z]], kind: 'flat' };
  }
  if (off > 0.25 && pts.length > 4) return { error: 'Those points are not on one flat surface' };
  if (pts.length === 4) return { corners: around(pts), kind: 'upright' };
  if (pts.length === 2) return { corners: [[a[0], a[1], lo[2]], [b[0], b[1], lo[2]], [b[0], b[1], hi[2]], [a[0], a[1], hi[2]]], kind: 'upright' };
  // more: rectangle in the upright plane through the middle of the points
  const c = [0, 1].map((k) => pts.reduce((m, p) => m + p[k], 0) / pts.length), s = pts.map((p) => (p[0] - c[0]) * u[0] + (p[1] - c[1]) * u[1]);
  const at = (t, z) => [c[0] + u[0] * t, c[1] + u[1] * t, z], s0 = Math.min(...s), s1 = Math.max(...s);
  return { corners: [at(s0, lo[2]), at(s1, lo[2]), at(s1, hi[2]), at(s0, hi[2])], kind: 'upright' };
}

/**
 * Check / fix portal winding. The portal normal (CCW corners, right-hand rule) must point from the from-room
 * toward the to-room (for an exit portal: away from the interior).
 * @param {number[][]} corners   4 GTA points
 * @param {number[]} fromCentre  GTA centre of the from-room
 * @param {number[]|null} toCentre  GTA centre of the to-room (null = exterior)
 * @returns {{corners:number[][], flipped:boolean, normal:number[], planar:boolean, warning:string|null}}
 */
export function checkPortalWinding(corners, fromCentre, toCentre = null) {
  if (!Array.isArray(corners) || corners.length !== 4) throw new Error('portal needs exactly 4 corners');
  let cs = corners.map((q) => q.slice(0, 3).map(Number));
  const centre = cs.reduce((s, q) => [s[0] + q[0] / 4, s[1] + q[1] / 4, s[2] + q[2] / 4], [0, 0, 0]);
  // order corners around the centroid (protects against bow-tie input)
  let n = polygonNormal(cs);
  const warnings = [];
  const bow = isBowTie(cs, n);
  if (bow) {
    // plane normal from the largest corner triangle (the Newell normal of a bow-tie can vanish)
    let pn = [0, 0, 0], best = -1;
    for (const [i, j, k] of [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]]) {
      const cr = cross(sub(cs[j], cs[i]), sub(cs[k], cs[i])); const l = Math.hypot(...cr);
      if (l > best) { best = l; pn = norm(cr); }
    }
    const u = norm(sub(cs[0], centre)), w = cross(pn, u);
    cs = cs.map((q) => ({ q, ang: Math.atan2(dot(sub(q, centre), w), dot(sub(q, centre), u)) })).sort((a, b) => a.ang - b.ang).map((o) => o.q);
    n = polygonNormal(cs);
    warnings.push('corners were self-intersecting (bow-tie); reordered around the centre');
  }
  // planarity
  let maxDev = 0;
  for (const q of cs) maxDev = Math.max(maxDev, Math.abs(dot(sub(q, centre), n)));
  const planar = maxDev < 0.01;
  if (!planar) warnings.push(`corners are not planar (max deviation ${maxDev.toFixed(3)} m)`);
  // desired direction: from-room -> to-room; if no to-room, from-room centre -> portal centre
  let want = toCentre ? sub(toCentre, fromCentre) : sub(centre, fromCentre);
  if (Math.hypot(...want) < 1e-9) want = sub(centre, fromCentre);
  let flipped = false;
  if (dot(n, want) < 0) { cs = [cs[0], cs[3], cs[2], cs[1]]; n = n.map((x) => -x); flipped = true; warnings.push('winding pointed into the from-room; corners reversed so the normal points from → to'); }
  if (Math.abs(dot(n, norm(want))) < 0.2) warnings.push('portal plane is nearly parallel to the from→to direction; check from/to rooms');
  return { corners: cs, flipped, normal: n, centre, planar, warning: warnings.length ? warnings.join('; ') : null };
}

function isBowTie(cs, n) {
  // a simple quad has all consecutive cross products pointing the same way as n
  if (n.every((x) => x === 0)) return true;
  for (let i = 0; i < 4; i++) {
    const a = cs[i], b = cs[(i + 1) % 4], c = cs[(i + 2) % 4];
    if (dot(cross(sub(b, a), sub(c, b)), n) < -1e-9) return true;
  }
  return false;
}

/** Entity proxy marker: box of `size` with its origin at the bottom centre (app local coords, Y-up). Front (+Y GTA) marked by a nose. */
export function entityProxyMesh(size = 0.5) {
  const h = size / 2;
  // app local: x, y up, z (GTA forward +Y == app -Z)
  const positions = [[-h, 0, -h], [h, 0, -h], [h, 0, h], [-h, 0, h], [-h, size, -h], [h, size, -h], [h, size, h], [-h, size, h],
    // nose pyramid pointing app -Z (GTA +Y, the entity's forward)
    [0, h, -h - size * 0.4]];
  // bottom, top, back (+z), right, left, and the front (-z) replaced by a pyramid to the nose
  const F = [[0, 1, 2, 3], [4, 7, 6, 5], [3, 2, 6, 7], [2, 1, 5, 6], [0, 3, 7, 4], [1, 0, 8], [0, 4, 8], [4, 5, 8], [5, 1, 8]];
  const em = new EditMesh(positions, F);
  em.recalcNormalsOutside();
  return em;
}
