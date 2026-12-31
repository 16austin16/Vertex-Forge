// Shaping a chosen area without edit mode: edit_vertices (move, scale, set or snap the vertices that match a rule),
// smooth_area (even out waves, borders and sharp edges kept) and mirror_half (make both sides exactly the same).
import * as THREE from 'three';
import { EditMesh } from './EditMesh.js';
import { TriTree } from './bvh.js';
import { cloneShared } from './snapshot.js';
import { modsOf } from './modifiers.js';
import { decimate } from './modifierOps2.js';

const AX = { x: 0, y: 1, z: 2 };
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const v3 = (v, what) => { if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new Error(`${what} must be [x,y,z]`); return v; };

/** Vertices and faces of o that match every given condition (world space). */
function choose(app, o, where = {}) {
  const known = ['faces', 'verts', 'x', 'y', 'z', 'near', 'radius', 'normal', 'within_deg', 'slot', 'open_edges'];
  const bad = Object.keys(where).filter((k) => !known.includes(k));
  if (bad.length) throw new Error(`where: unknown condition ${bad.join(', ')}. There are: ${known.join(', ')}`);
  o.updateMatrixWorld();
  const m = o.userData.vf.editMesh, W = m.positions.map((p) => new THREE.Vector3().fromArray(p).applyMatrix4(o.matrixWorld));
  let faces = null;
  const only = (test) => { faces = new Set((faces ? [...faces] : m.faces.map((_, i) => i)).filter(test)); };
  if (where.faces) { const s = new Set(where.faces); const miss = where.faces.find((f) => !m.faces[f]); if (miss !== undefined) throw new Error(`${o.name} has no face ${miss}`); only((f) => s.has(f)); }
  if (where.slot != null) only((f) => m.faceMat[f] === where.slot);
  if (where.normal) {
    const nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld), want = new THREE.Vector3().fromArray(v3(where.normal, 'where.normal')).normalize(), cos = Math.cos(THREE.MathUtils.degToRad(where.within_deg ?? 30));
    only((f) => m.faceNormal(f).applyMatrix3(nm).normalize().dot(want) >= cos);
  }
  let verts = new Set(faces ? [...faces].flatMap((f) => m.faces[f]) : m.positions.keys());
  const keep = (test) => { verts = new Set([...verts].filter(test)); };
  if (where.verts) { const s = new Set(where.verts); const miss = where.verts.find((x) => !m.positions[x]); if (miss !== undefined) throw new Error(`${o.name} has no vertex ${miss}`); keep((x) => s.has(x)); }
  for (const k of ['x', 'y', 'z']) if (where[k]) {
    const [lo, hi] = where[k];
    if (!Array.isArray(where[k]) || where[k].length !== 2) throw new Error(`where.${k} must be [from, to] (null = no limit)`);
    keep((x) => (lo == null || W[x][k] >= lo - 1e-6) && (hi == null || W[x][k] <= hi + 1e-6));
  }
  if (where.near) { const c = new THREE.Vector3().fromArray(v3(where.near, 'where.near')); if (!(where.radius > 0)) throw new Error('where.near needs radius'); keep((x) => W[x].distanceTo(c) <= where.radius); }
  if (where.open_edges) { const s = new Set(openEdges(m).flat()); keep((x) => s.has(x)); }
  return { m, W, verts };
}
function edgeUses(m) {
  const E = new Map(), n = m.positions.length;
  m.faces.forEach((f, fi) => f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = a < b ? a * n + b : b * n + a; if (!E.has(k)) E.set(k, { a, b, faces: [] }); E.get(k).faces.push(fi); }));
  return E;
}
const openEdges = (m) => [...edgeUses(m).values()].filter((e) => e.faces.length === 1).map((e) => [e.a, e.b]);
function put(o, m, moved) { // Map vertex → world point
  const inv = o.matrixWorld.clone().invert(), t = new THREE.Vector3();
  for (const [i, p] of moved) m.positions[i] = t.copy(p).applyMatrix4(inv).toArray();
}

const spot = (q) => q.toArray().map(r6);
/** Why nothing matched: the nearest vertex to the asked place, and where the object is. */
function noMatch(o, W, where) {
  const box = new THREE.Box3().setFromPoints(W), near = where.near && new THREE.Vector3().fromArray(where.near);
  let best = -1, d = Infinity;
  if (near || where.x || where.y || where.z) W.forEach((q, i) => {
    let s = 0;
    for (const k of ['x', 'y', 'z']) if (where[k]) { const [lo, hi] = where[k]; s += Math.max(0, lo == null ? 0 : lo - q[k], hi == null ? 0 : q[k] - hi) ** 2; }
    s = Math.sqrt(s); if (near) s = Math.max(s, q.distanceTo(near) - where.radius);
    if (s < d) { d = s; best = i; }
  });
  return { ...(best >= 0 && { nearest: { vertex: best, position: spot(W[best]), outside_by: r6(Math.max(0, d)) } }), ...(W.length && { object_bounds: { min: spot(box.min), max: spot(box.max) } }) };
}
function noMatchError(o, W, where) {
  const r = noMatch(o, W, where), n = r.nearest, b = r.object_bounds, t = (v) => `[${v.join(', ')}]`;
  return new Error(`No vertex of ${o.name} matches where.${n ? (n.outside_by > 1e-6 ? ` The nearest is vertex ${n.vertex} at ${t(n.position)}, ${n.outside_by} m outside the asked place.` : ` Vertex ${n.vertex} at ${t(n.position)} is in the asked place, but does not meet the other conditions.`) : ''}${b ? ` The object reaches from ${t(b.min)} to ${t(b.max)}.` : ' It has no vertices.'}`);
}

export function editVertices(app, o, p) {
  if (!p.where || !Object.keys(p.where).length) throw new Error('Give where: which vertices ({} would be all of them; use set_transform for a whole object)');
  const { m, W, verts } = choose(app, o, p.where);
  if (p.move) v3(p.move, 'move');
  // nothing to change (no action, or move [0,0,0]): only tells which vertices match
  const still = (!p.move || p.move.every((x) => x === 0)) && (p.scale == null || [p.scale].flat().every((x) => x === 1)) && !Object.keys(p.set || {}).length && !p.snap;
  if (still) {
    const box = new THREE.Box3().setFromPoints([...verts].map((i) => W[i]));
    return { matched: verts.size, moved: 0, ...(verts.size ? { verts: [...verts].slice(0, 200), bounds: { min: spot(box.min), max: spot(box.max) } } : noMatch(o, W, p.where)) };
  }
  if (!verts.size) throw noMatchError(o, W, p.where);
  const about = p.about ? new THREE.Vector3().fromArray(v3(p.about, 'about')) : [...verts].reduce((s, i) => s.add(W[i]), new THREE.Vector3()).divideScalar(verts.size);
  const s = p.scale == null ? null : Array.isArray(p.scale) ? v3(p.scale, 'scale') : [p.scale, p.scale, p.scale];
  let tree = null;
  const sn = p.snap || {};
  if (p.snap && [sn.grid, sn.plane, sn.surface].filter((x) => x != null).length !== 1) throw new Error('snap: give one of grid, plane, surface');
  if (sn.surface) { const t = app.sm.resolve(sn.surface); if (!t) throw new Error('Object not found: ' + sn.surface); if (t === o) throw new Error('snap.surface must be another object'); tree = new TriTree([t]); }
  if (sn.grid != null && !(sn.grid > 0)) throw new Error('snap.grid must be more than 0');
  const plane = sn.plane && { n: new THREE.Vector3().fromArray(v3(sn.plane.normal, 'snap.plane.normal')).normalize(), p: new THREE.Vector3().fromArray(v3(sn.plane.point, 'snap.plane.point')) };
  const moved = new Map();
  let most = 0, missed = 0;
  // falloff: vertices around the chosen ones come along, less the further away they are
  const soft = p.falloff == null ? null : p.falloff > 0 ? around(m, W, verts, p.falloff, p.falloff_shape || 'smooth', p.falloff_connected !== false) : (() => { throw new Error('falloff must be more than 0 (metres)'); })();
  if (soft && (p.set || p.snap)) throw new Error('falloff works with move and scale, not with set or snap');
  for (const [i, k] of soft || []) {
    const q = W[i].clone();
    if (s) q.sub(about).multiply(new THREE.Vector3(...s)).add(about);
    if (p.move) q.add(new THREE.Vector3(...p.move));
    q.lerpVectors(W[i], q, k);
    if (!Number.isFinite(q.x + q.y + q.z)) throw new Error('scale and move need plain numbers');
    if (q.distanceTo(W[i]) > 0) moved.set(i, q);
  }
  for (const i of verts) {
    const q = W[i].clone();
    if (s) q.sub(about).multiply(new THREE.Vector3(...s)).add(about);
    if (p.move) q.add(new THREE.Vector3(...p.move));
    if (p.set) for (const k of Object.keys(p.set)) { if (!(k in AX)) throw new Error('set: x, y or z'); q[k] = p.set[k]; }
    if (sn.grid) for (const k of sn.axes || ['x', 'y', 'z']) q[k] = Math.round(q[k] / sn.grid) * sn.grid;
    if (plane) q.addScaledVector(plane.n, -plane.n.dot(q.clone().sub(plane.p)));
    if (tree) { const h = tree.nearest(q.toArray(), sn.max ?? 0.05); if (h) q.fromArray(h.p).addScaledVector(new THREE.Vector3(...tree.normal(h.tri)), sn.offset || 0); else { missed++; continue; } }
    const d = q.distanceTo(W[i]);
    if (!Number.isFinite(d)) throw new Error('scale, move, set and snap need plain numbers');
    if (d > most) most = d;
    if (d > 0) moved.set(i, q);
  }
  put(o, m, moved);
  return { matched: verts.size, moved: moved.size, largest_move: r6(most), ...(soft && { came_along: soft.size }), ...(missed && { too_far_to_snap: missed }) };
}

const FALLOFF = { smooth: (t) => 1 - t * t * (3 - 2 * t), linear: (t) => 1 - t, round: (t) => Math.sqrt(1 - t * t), sharp: (t) => (1 - t) ** 2 };
/** Vertices within `radius` of the chosen ones → how much they come along (0-1). connected: only what hangs together with them, so nothing jumps over a gap. */
function around(m, W, verts, radius, shape, connected) {
  const f = FALLOFF[shape];
  if (!f) throw new Error(`falloff_shape: ${Object.keys(FALLOFF).join(' | ')}`);
  const D = new Map(), out = new Map(), cells = new Map(), key = (x, y, z) => x + ',' + y + ',' + z, c = (x) => Math.floor(x / radius);
  // straight distance to the nearest chosen vertex
  for (const i of verts) { const q = W[i], k = key(c(q.x), c(q.y), c(q.z)); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(i); }
  W.forEach((q, i) => {
    if (verts.has(i)) return;
    let d = Infinity;
    for (let x = -1; x < 2; x++) for (let y = -1; y < 2; y++) for (let z = -1; z < 2; z++) for (const j of cells.get(key(c(q.x) + x, c(q.y) + y, c(q.z) + z)) || []) d = Math.min(d, q.distanceTo(W[j]));
    if (d < radius) D.set(i, d);
  });
  if (connected) { // and reached over the surface without a long way round
    const way = new Map(), far = radius * 1.6;
    const nb = W.map(() => new Set());
    for (const g of m.faces) g.forEach((a, i) => { const b = g[(i + 1) % g.length]; nb[a].add(b); nb[b].add(a); });
    // vertices in the same place belong together (seams)
    const same = new Map(); W.forEach((q, i) => { const k = q.toArray().map((x) => Math.round(x * 1e5)).join(); if (same.has(k)) { nb[i].add(same.get(k)); nb[same.get(k)].add(i); } else same.set(k, i); });
    // shortest way from the area, nearest first, in steps of 1/256 of the longest
    const steps = Array.from({ length: 258 }, () => []), slot = (d) => Math.min(257, Math.floor(d / far * 256));
    for (const i of verts) { way.set(i, 0); steps[0].push(i); }
    for (let s = 0; s < 257; s++) for (let k = 0; k < steps[s].length; k++) {
      const i = steps[s][k], d = way.get(i);
      if (slot(d) !== s) continue; // a shorter way was found since
      for (const j of nb[i]) { const e = d + W[i].distanceTo(W[j]); if (e < far && e < (way.get(j) ?? Infinity)) { way.set(j, e); steps[slot(e)].push(j); } }
    }
    for (const i of [...D.keys()]) if (!way.has(i)) D.delete(i);
  }
  for (const [i, d] of D) out.set(i, f(d / radius));
  return out;
}

/** Fewer triangles for good (the Decimate modifier does it for show): creases, open edges and chosen faces stay. */
export function reduceMesh(app, o, p) {
  if (modsOf(o).length) throw new Error(`${o.name} has modifiers: apply them first`);
  const before = o.userData.vf.editMesh.triangleCount(), given = [p.target, p.ratio, p.max_error].filter((x) => x != null);
  if (!given.length) throw new Error('Give target (number of triangles), ratio (0-1) or max_error (metres)');
  if (given.some((x) => !(x > 0))) throw new Error('target, ratio and max_error must be more than 0');
  let hold = null;
  if (p.protect) {
    const { m, verts } = choose(app, o, p.protect);
    hold = new Set(m.faces.map((_, i) => i).filter((i) => m.faces[i].every((v) => verts.has(v))));
    if (!hold.size) throw new Error('protect: no whole face matches');
  }
  const scale = o.getWorldScale(new THREE.Vector3()), k = (Math.abs(scale.x) + Math.abs(scale.y) + Math.abs(scale.z)) / 3 || 1;
  const m = decimate(o.userData.vf.editMesh.clone(), { mode: 'ratio', keyOf: (s) => s, target: p.target || 0, ratio: p.ratio ?? (p.target ? 1 : 0.0001), crease: p.keep_angle ?? 30, border: p.keep_borders !== false, hold, maxError: p.max_error ? p.max_error / k : 0 });
  const after = m.triangleCount();
  if (!after) throw new Error('Nothing would be left');
  o.userData.vf.editMesh = m;
  const fcm = o.userData.vf.props.fivem?.faceCollisionMaterials;
  if (fcm) delete o.userData.vf.props.fivem.faceCollisionMaterials; // they belonged to the old face numbers
  const goal = p.target || (p.ratio ? Math.floor(before * p.ratio) : 0);
  return { triangles_before: before, triangles: after, ...(hold && { protected_faces: hold.size }), ...(goal && after > goal * 1.02 + 2 && { note: `Stopped above ${goal}: the rest is creases, open edges, texture seams or protected faces${p.max_error ? ', or would move the surface more than max_error' : ''}. Raise keep_angle, or set keep_borders false, to go further.` }) };
}

/** Taubin smoothing: evens out bumps with hardly any shrinking. Vertices around the area, open edges and sharp edges hold it in place. */
export function smoothArea(app, o, p) {
  const { m, W, verts } = choose(app, o, p.where || {});
  if (!verts.size) throw noMatchError(o, W, p.where || {});
  const E = edgeUses(m), nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld), N = m.faces.map((_, f) => m.faceNormal(f).applyMatrix3(nm).normalize());
  const n = m.positions.length, marked = new Set((m.sharp || []).map(([a, b]) => (a < b ? a * n + b : b * n + a))), cos = Math.cos(THREE.MathUtils.degToRad(p.sharp_angle ?? 40));
  const nb = Array.from({ length: n }, () => []), hard = Array.from({ length: n }, () => []);
  for (const [k, e] of E) {
    nb[e.a].push(e.b); nb[e.b].push(e.a);
    const border = e.faces.length !== 2, sharp = !border && (marked.has(k) || N[e.faces[0]].dot(N[e.faces[1]]) < cos);
    if (border || (sharp && p.keep_sharp !== false)) { hard[e.a].push([e.b, border]); hard[e.b].push([e.a, border]); }
  }
  // what each vertex may follow: all neighbours; along its edge when it lies on one line of a sharp edge; nothing at corners and borders
  const follow = new Map();
  let held = 0;
  for (const i of verts) {
    const h = hard[i];
    if (h.some((x) => x[1])) { if (!p.smooth_borders || h.length !== 2) { held++; continue; } }
    if (h.length) { if (h.length !== 2) { held++; continue; } follow.set(i, h.map((x) => x[0])); } else if (nb[i].length) follow.set(i, nb[i]);
  }
  // the outermost ring of the area stays, so it joins the rest without a step
  const inner = [...follow.keys()].filter((i) => (nb[i].every((j) => verts.has(j)) ? true : (held++, false)));
  if (!inner.length) throw new Error('Nothing can move: the area is only borders, corners or a single ring. Choose a larger area.');
  const rounds = Math.max(1, Math.min(500, Math.round(p.iterations ?? 20))), lam = Math.max(0.01, Math.min(1, p.strength ?? 0.5)), C = new Float64Array(n * 3), next = new Float64Array(inner.length * 3);
  W.forEach((q, i) => q.toArray(C, 3 * i));
  // neighbours as one flat list, nearer ones count more
  const start = new Uint32Array(inner.length + 1), flat = [];
  inner.forEach((i, x) => { flat.push(...follow.get(i)); start[x + 1] = flat.length; });
  const pass = (k) => {
    for (let x = 0; x < inner.length; x++) {
      const a = 3 * inner[x], ax = C[a], ay = C[a + 1], az = C[a + 2];
      let sx = 0, sy = 0, sz = 0, w = 0;
      for (let q = start[x]; q < start[x + 1]; q++) { const b = 3 * flat[q], dx = C[b] - ax, dy = C[b + 1] - ay, dz = C[b + 2] - az, g = 1 / Math.max(1e-9, Math.sqrt(dx * dx + dy * dy + dz * dz)); sx += dx * g; sy += dy * g; sz += dz * g; w += g; }
      next[3 * x] = ax + sx / w * k; next[3 * x + 1] = ay + sy / w * k; next[3 * x + 2] = az + sz / w * k;
    }
    for (let x = 0; x < inner.length; x++) for (let q = 0; q < 3; q++) C[3 * inner[x] + q] = next[3 * x + q];
  };
  for (let r = 0; r < rounds; r++) { pass(lam); if (p.keep_volume !== false) pass(-lam / (1 - 0.1 * lam)); }
  if (!C.every(Number.isFinite)) throw new Error('Smoothing became unstable: use a lower strength');
  const moved = new Map();
  let most = 0, at = null;
  for (const i of inner) { const q = new THREE.Vector3().fromArray(C, 3 * i), d = q.distanceTo(W[i]); if (d > 1e-9) moved.set(i, q); if (d > most) { most = d; at = W[i]; } }
  put(o, m, moved);
  return { matched: verts.size, moved: moved.size, held, largest_move: r6(most), ...(at && { largest_move_at: at.toArray().map(r6) }) };
}

/** Keep one side and replace the other with its exact mirror image, or make another object the mirror image of this one. */
export function mirrorHalf(app, o, p) {
  const k = AX[p.axis ?? 'x'];
  if (k === undefined) throw new Error('axis: x | y | z');
  const keep = p.keep ?? '+';
  if (!['+', '-'].includes(keep)) throw new Error('keep: "+" or "-" (which side stays)');
  const at = p.at ?? 0, s = keep === '+' ? 1 : -1, need = (ob) => { if (modsOf(ob).length) throw new Error(`${ob.name} has modifiers: apply them first`); };
  need(o); o.updateMatrixWorld();
  const n = new THREE.Vector3().setComponent(k, 1), R = new THREE.Matrix4().makeScale(k === 0 ? -1 : 1, k === 1 ? -1 : 1, k === 2 ? -1 : 1).setPosition(new THREE.Vector3().setComponent(k, 2 * at));
  const src = o.userData.vf.editMesh;
  if (p.into != null) {
    let t = app.sm.resolve(p.into);
    if (t === o) throw new Error('into must be another object');
    if (t) need(t);
    const pos = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).applyMatrix4(R), made = !t;
    // the copy gets the mirrored origin, no rotation and no scale, so its vertices hold the exact shape
    if (!t) t = app.sm.addMesh(new EditMesh([], []), { name: p.into, mats: cloneShared(o.userData.vf.mats), collection: o.userData.vf.collection });
    else t.userData.vf.mats = cloneShared(o.userData.vf.mats);
    t.position.copy(made ? pos : t.position.copy(pos)); t.quaternion.identity(); t.scale.set(1, 1, 1); t.updateMatrixWorld();
    const m = new EditMesh([], []);
    m.append(src, t.matrixWorld.clone().invert().multiply(R).multiply(o.matrixWorld));
    m.smooth = src.smooth; m.autoSmoothAngle = src.autoSmoothAngle; m.weighted = src.weighted; if (src.sharp) m.sharp = src.sharp.map((e) => e.slice());
    t.userData.vf.editMesh = m;
    app.sm._rebuildMaterials(t); app.sm.updateGeometry(t);
    return { object: t, created: made, faces: m.faceCount };
  }
  // the mirror plane in the object's own space
  const L = o.matrixWorld.clone().transpose(), ln4 = new THREE.Vector4(n.x, n.y, n.z, -at).applyMatrix4(L), ln = new THREE.Vector3(ln4.x, ln4.y, ln4.z), len = ln.length();
  ln.divideScalar(len);
  const d = -ln4.w / len, tol = (p.weld ?? 0.0005) * len, side = (q) => ln.dot(new THREE.Vector3().fromArray(q)) - d; // len: metres → own units
  const m = src.clone(), before = m.faceCount;
  m._sync();
  const flat = (q) => { const x = side(q); return q.map((c, i) => c - ln.getComponent(i) * x); };
  m.positions = m.positions.map((q) => (Math.abs(side(q)) <= tol ? flat(q) : q)); // the middle line lies exactly on the plane
  if (!m.positions.some((q) => side(q) * s > tol)) throw new Error(`${o.name} has nothing on the ${keep}${'xyz'[k]} side of ${at}`);
  m.slicePlane(ln.toArray(), d, null, 1e-7);
  const drop = new Set(m.faces.map((_, i) => i).filter((i) => { const c = m.faceCenter(i); return side(c.toArray()) * s < 1e-7 || m.faces[i].every((v) => Math.abs(side(m.positions[v])) < 1e-6); }));
  // hard edges are kept as positions while vertices are renumbered
  const key = (q) => q.map((x) => Math.round(x * 1e5)).join(), mark = (m.sharp || []).map(([a, b]) => [m.positions[a], m.positions[b]]);
  m.sharp = null;
  m.deleteFaces(drop); m.removeUnusedVerts();
  const ref = o.matrixWorld.clone().invert().multiply(R).multiply(o.matrixWorld), half = m.clone(), kept = m.faceCount, nv = m.positions.length;
  m.append(half, ref);
  // join the two halves on the plane only: nothing else may be welded
  const mid = new Set(m.positions.map((_, i) => i).filter((i) => Math.abs(side(m.positions[i])) < 1e-6));
  for (const i of mid) if (i >= nv) m.positions[i] = flat(m.positions[i]);
  m.mergeByDistance(1e-6, mid);
  if (mark.length) {
    const id = new Map(m.positions.map((q, i) => [key(q), i])), t = new THREE.Vector3(), out = new Map();
    for (const e of mark) for (const f of [e, e.map((q) => t.fromArray(q).applyMatrix4(ref).toArray())]) { const [a, b] = f.map((q) => id.get(key(q))); if (a !== undefined && b !== undefined && a !== b) out.set(a < b ? a + '_' + b : b + '_' + a, [a, b]); }
    m.sharp = [...out.values()];
  }
  m.smooth = src.smooth; m.autoSmoothAngle = src.autoSmoothAngle; m.weighted = src.weighted;
  o.userData.vf.editMesh = m;
  app.sm.updateGeometry(o);
  return { object: o, faces_before: before, faces: m.faceCount, kept_side_faces: kept, joined_on_plane: openEdges(m).filter(([a, b]) => Math.abs(side(m.positions[a])) < 1e-6 && Math.abs(side(m.positions[b])) < 1e-6).length === 0 };
}

export function registerShapeCommands(app) {
  const R = (c) => app.commands.register(c);
  const need = (a, r) => { const o = a.sm.resolve(r); if (!o) throw new Error('Object not found: ' + r); if (a.mode === 'edit' && a.edit.obj === o) a.setMode('object'); if (!o.userData.vf.editMesh) throw new Error(`${o.name} is not a mesh`); return o; };
  const WHERE = 'where picks vertices, all conditions together, world space: {x: [from, to], y: […], z: […] (null = no limit), near: [x,y,z] with radius, faces: [...], verts: [...], slot: n, normal: [x,y,z] with within_deg (30), open_edges: true}';
  const done = (a, o, label, r) => { if (r.moved !== 0) { a.sm.updateGeometry(o); a.commit(label); } return { object: o.name, ...r }; };
  R({ name: 'edit_vertices', description: `Move, scale, set or snap the vertices that match a rule (world space, metres). ${WHERE}. Then, in this order: scale (number or [x,y,z], about a point, default their middle), move [x,y,z] (with falloff: metres, the surface around the chosen vertices comes along, less the further away it is, for large soft shapes), set {x|y|z: value}, snap: {grid: step, axes?: ["y"]} | {plane: {point, normal}} | {surface: "object", max? (0.05), offset?}. Returns how many matched and moved. Without an action (or move [0,0,0]) nothing changes and it only looks: matched (0 when none), the vertex numbers (first 200) and their bounds. With an action, no match is an error that names the nearest vertex.`,
    params: { object: 'string', where: 'object', move: '[x,y,z]?', scale: 'number|[x,y,z]?', about: '[x,y,z]?', set: 'object? {x?, y?, z?}', snap: 'object? {grid, axes?} | {plane: {point, normal}} | {surface, max?, offset?}', falloff: 'number? metres around the chosen vertices that come along', falloff_shape: 'string? smooth|linear|round|sharp', falloff_connected: 'bool? only surface that hangs together with them (default true); false: loose parts nearby come along too' },
    run: (a, p) => { const o = need(a, p.object); return done(a, o, 'Edit vertices', editVertices(a, o, p)); } });
  R({ name: 'smooth_area', description: `Even out waves and bumps in a chosen area (or the whole mesh). ${WHERE}. Open edges, corners and the outer ring of the area stay where they are; sharp edges (marked, or bent more than sharp_angle) stay sharp and are only evened out along themselves. keep_volume (default true) avoids shrinking; off is stronger. Check with measure (roughest) or a picture.`,
    params: { object: 'string', where: 'object?', iterations: 'number? 1-500 (default 20)', strength: 'number? 0-1 (default 0.5)', keep_volume: 'bool? (default true)', keep_sharp: 'bool? (default true)', sharp_angle: 'number? degrees (default 40)', smooth_borders: 'bool? also even out open edges along themselves' },
    run: (a, p) => { const o = need(a, p.object); return done(a, o, 'Smooth area', smoothArea(a, o, p)); } });
  R({ name: 'reduce_mesh', description: 'Fewer triangles, to a number you choose, with the shape kept as well as possible. Creases (edges bent more than keep_angle, or marked sharp) keep their line, open edges stay as they are, material borders and texture seams stay whole. protect picks faces that must not change, with the same rules as where in edit_vertices, e.g. {faces: [...]}, {slot: "Grille"} or {near, radius}. Give target (triangles), ratio (part to keep) or max_error (metres the surface may move), or max_error together with one of the others. Says so when it could not get that low.',
    params: { object: 'string', target: 'number? triangles', ratio: 'number? 0-1', max_error: 'number? metres', keep_angle: 'number? degrees (default 30, 0 = off)', keep_borders: 'bool? (default true)', protect: 'object? faces to leave alone, like where' },
    run: (a, p) => { const o = need(a, p.object); const r = reduceMesh(a, o, p); a.sm.updateGeometry(o); a.commit('Reduce triangles'); return { object: o.name, ...r }; } });
  R({ name: 'mirror_half', description: 'Exact left/right symmetry: keep one side of an object and replace the other with its mirror image, joined on the middle line (materials, texture placement and hard edges included). axis x (default), plane at = 0, keep "+" (default) or "-": the side that stays. Or into: name → that object becomes the exact mirror image of this one (made when it does not exist), e.g. fender_L from fender_R. measure with mirror checks the result.',
    params: { object: 'string', axis: 'string? x|y|z', at: 'number? (default 0)', keep: 'string? "+"|"-"', into: 'string? other object', weld: 'number? m: vertices this near the plane are put on it (default 0.0005)' },
    run: (a, p) => { const o = need(a, p.object); if (p.into != null && a.mode === 'edit') a.setMode('object'); const { object, ...r } = mirrorHalf(a, o, p); a.commit('Mirror half'); return { object: object.name, ...r }; } });
}
