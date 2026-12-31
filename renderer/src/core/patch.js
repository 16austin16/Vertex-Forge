// Laying thin patches (rust, dirt, cracks, stickers) on a surface. A patch is cut out of the surface itself, so it follows
// every curve, ends at edges and steps, and nothing can poke through it. check_patch measures any patch against what is below.
import * as THREE from 'three';
import { EditMesh } from './EditMesh.js';
import { TriTree, triCross, sub, dot, cross, along } from './bvh.js';
import { decimate } from './modifierOps2.js';
import { finalMesh, modsOf } from './modifiers.js';
import { layerOf } from './analysis.js';

const r5 = (x) => Math.round(x * 1e5) / 1e5, pt = (p) => p.map(r5);
const unit = (a) => { const l = Math.hypot(...a); return l > 0 ? a.map((x) => x / l) : [0, 0, 0]; };
const v3 = (v, what) => { if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new Error(`${what} must be [x,y,z]`); return v; };
const MAX_CLIPS = 60000;
const MATERIAL = ['name', 'color', 'roughness', 'metalness', 'opacity', 'emissive', 'doubleSided', 'shader']; // no textures: those name files or links, which have tools of their own

/** Part of polygon P (rows [x, y, …]) inside the convex, counter-clockwise outline C. Every number of a row is cut along. */
function clip(P, C) {
  for (let i = 0; i < C.length && P.length; i++) {
    const a = C[i], b = C[(i + 1) % C.length], nx = a[1] - b[1], ny = b[0] - a[0], l = Math.hypot(nx, ny);
    if (!(l > 0)) continue;
    const s = (q) => ((q[0] - a[0]) * nx + (q[1] - a[1]) * ny) / l, out = [];
    P.forEach((q, k) => {
      const r = P[(k + 1) % P.length], u = s(q), w = s(r);
      if (u >= 0) out.push(q);
      if ((u > 0 && w < 0) || (u < 0 && w > 0)) out.push(q.map((x, j) => x + (r[j] - x) * (u / (u - w))));
    });
    P = out;
  }
  return P.length > 2 ? P : [];
}
const area2 = (P) => P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
const isConvex = (P) => P.every((a, i) => { const b = P[(i + 1) % P.length], c = P[(i + 2) % P.length]; return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) >= -1e-12; });
/** Texture place of a flat point, from three corners that have one. */
function uvMap(P, U) {
  const [a, b, c] = P, d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
  if (!d) return () => U[0];
  return (q) => { const s = ((q[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (q[1] - a[1])) / d, t = ((b[0] - a[0]) * (q[1] - a[1]) - (q[0] - a[0]) * (b[1] - a[1])) / d; return [0, 1].map((k) => U[0][k] + s * (U[1][k] - U[0][k]) + t * (U[2][k] - U[0][k])); };
}

export function layPatch(app, p) {
  const need = (r) => { const o = app.sm.resolve(r); if (!o) throw new Error('Object not found: ' + r); return o; };
  if (!p.on) throw new Error('Give on: the object to lay the patch on');
  const on = need(p.on), old = p.patch != null ? need(p.patch) : null;
  if (old === on) throw new Error('patch and on must be different objects');
  if (old && modsOf(old).length) throw new Error(`${old.name} has modifiers: apply them first`);
  if ([old, p.outline, p.center].filter((x) => x != null).length !== 1) throw new Error('Give one of: center (with size), outline (world points), or patch (an existing patch to lay again)');
  const odd = Object.keys(p.material || {}).filter((k) => !MATERIAL.includes(k));
  if (odd.length) throw new Error(`material: unknown setting ${odd.join(', ')}. There are: ${MATERIAL.join(', ')}. Add textures afterwards with material_set or a library material`);
  const offset = p.offset ?? 0.001, tree = new TriTree([on]);
  if (!tree.count) throw new Error(`${on.name} has no surface`);
  if (!Number.isFinite(offset)) throw new Error('offset must be a number (metres)');

  // ---- the shape to lay, as world points
  let world, center;
  const src = old?.userData.vf.editMesh;
  if (old) {
    old.updateMatrixWorld();
    const v = new THREE.Vector3();
    world = src.positions.map((q) => v.fromArray(q).applyMatrix4(old.matrixWorld).toArray());
    if (!src.faces.length) throw new Error(`${old.name} is empty`);
  } else if (p.outline) {
    if (!Array.isArray(p.outline) || p.outline.length < 3) throw new Error('outline needs at least 3 points [x,y,z]');
    world = p.outline.map((q, i) => v3(q, `outline point ${i + 1}`));
  } else world = [v3(p.center, 'center')];
  center = [0, 1, 2].map((k) => world.reduce((s, q) => s + q[k], 0) / world.length);

  // ---- which way to look at it
  const below = tree.nearest(center);
  let out = p.direction ? unit(v3(p.direction, 'direction')).map((x) => -x) : null;
  if (!out && world.length > 1) { // across the patch itself, on the side the surface faces
    let n = [0, 0, 0];
    for (const f of old ? src.faces : [world.map((_, i) => i)]) for (let i = 1; i + 1 < f.length; i++) { const c = cross(sub(world[f[i]], world[f[0]]), sub(world[f[i + 1]], world[f[0]])); n = n.map((x, k) => x + c[k]); }
    n = unit(n);
    if (dot(n, n) > 0.5) out = dot(n, tree.normal(below.tri)) < 0 ? n.map((x) => -x) : n;
  }
  out ||= tree.normal(below.tri);
  if (!(dot(out, out) > 0.5)) throw new Error('direction must not be [0,0,0]');
  let up = Math.abs(out[1]) > 0.95 ? [0, 0, -1] : [0, 1, 0];
  let X = unit(cross(up, out)), Y = cross(out, X);
  if (p.rotation) { const a = p.rotation * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); [X, Y] = [X.map((x, k) => x * c + Y[k] * s), Y.map((y, k) => y * c - X[k] * s)]; }
  const flat = (q) => { const d = sub(q, center); return [dot(d, X), dot(d, Y)]; };

  // ---- flat convex pieces with their texture
  const pieces = [];
  if (old) {
    src._sync();
    src.faces.forEach((f, fi) => {
      for (const t of src.triangulateCorners(fi)) {
        const P = t.map((c) => flat(world[f[c]])), a = area2(P);
        if (Math.abs(a) < 1e-12) continue;
        pieces.push({ P: a < 0 ? [...P].reverse() : P, uv: src.uvs[fi] ? uvMap(P, t.map((c) => src.uvs[fi][c])) : null, mat: src.faceMat[fi] | 0 });
      }
    });
    if (!pieces.length) throw new Error(`${old.name} is edge-on from this direction: give direction`);
  } else {
    let P;
    if (p.outline) P = world.map(flat);
    else {
      const [w, h] = Array.isArray(p.size) ? p.size : [p.size ?? 0.1, p.size ?? 0.1], shape = p.shape || 'rect';
      if (!(w > 0 && h > 0)) throw new Error('size must be [width, height] in metres');
      if (shape === 'round') P = Array.from({ length: 32 }, (_, i) => [w / 2 * Math.cos(i * Math.PI / 16), h / 2 * Math.sin(i * Math.PI / 16)]);
      else if (shape === 'rect') P = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
      else throw new Error('shape: rect | round');
    }
    if (Math.abs(area2(P)) < 1e-12) throw new Error('The outline has no area from this direction: give direction');
    if (area2(P) < 0) P.reverse();
    const lo = [0, 1].map((k) => Math.min(...P.map((q) => q[k]))), hi = [0, 1].map((k) => Math.max(...P.map((q) => q[k])));
    if (p.uv_size != null && !(p.uv_size > 0)) throw new Error('uv_size must be more than 0');
    const uv = (q) => (p.uv_size ? [(q[0] - lo[0]) / p.uv_size, (q[1] - lo[1]) / p.uv_size] : [(q[0] - lo[0]) / (hi[0] - lo[0]), (q[1] - lo[1]) / (hi[1] - lo[1])]);
    const parts = isConvex(P) ? [P] : THREE.ShapeUtils.triangulateShape(P.map((q) => new THREE.Vector2(...q)), []).map((t) => t.map((i) => P[i])).map((t) => (area2(t) < 0 ? t.reverse() : t));
    for (const part of parts) pieces.push({ P: part, uv, mat: 0 });
  }
  const boxed = (P) => [Math.min(...P.map((q) => q[0])), Math.min(...P.map((q) => q[1])), Math.max(...P.map((q) => q[0])), Math.max(...P.map((q) => q[1]))];
  let all = [Infinity, Infinity, -Infinity, -Infinity], asked = 0;
  for (const c of pieces) { c.box = boxed(c.P); asked += area2(c.P); all = [Math.min(all[0], c.box[0]), Math.min(all[1], c.box[1]), Math.max(all[2], c.box[2]), Math.max(all[3], c.box[3])]; }
  const size = Math.hypot(all[2] - all[0], all[3] - all[1]);

  // ---- surface triangles in front of us, cut to the shape
  const steep = Math.cos((p.max_slope ?? 80) * Math.PI / 180), hits = new Map(); // tri → polygons [x, y, wx, wy, wz]
  let clips = 0;
  for (let t = 0; t < tree.count; t++) {
    const T = tree.tri(t), F = T.map(flat), b = boxed(F);
    if (b[0] > all[2] || b[1] > all[3] || b[2] < all[0] || b[3] < all[1]) continue;
    if (dot(tree.normal(t), out) < steep) continue;
    for (const c of pieces) {
      if (b[0] > c.box[2] || b[1] > c.box[3] || b[2] < c.box[0] || b[3] < c.box[1]) continue;
      const g = clip(F.map((q, i) => [...q, ...T[i]]), c.P);
      if (!g.length || area2(g) < 1e-12) continue;
      if (++clips > MAX_CLIPS) throw new Error(`The patch would have more than ${MAX_CLIPS} faces: make it smaller, or lay it on a simpler surface`);
      if (!hits.has(t)) hits.set(t, []);
      hits.get(t).push({ g, c });
    }
  }
  // ---- pieces of surface that hang together without a sharp edge between them
  const bend = Math.cos((p.max_angle ?? 40) * Math.PI / 180), E = new Map(), up2 = new Map(), root = (t) => { while (up2.get(t) !== t) { up2.set(t, up2.get(up2.get(t))); t = up2.get(t); } return t; };
  const id = (q) => q.map((x) => Math.round(x * 2e4)).join();
  for (const t of hits.keys()) {
    up2.set(t, t);
    const k = tree.tri(t).map(id);
    k.forEach((a, i) => { const b = k[(i + 1) % 3], e = a < b ? a + '|' + b : b + '|' + a; if (!E.has(e)) E.set(e, []); E.get(e).push(t); });
  }
  for (const ts of E.values()) for (let i = 1; i < ts.length; i++) for (let j = 0; j < i; j++) if (dot(tree.normal(ts[i]), tree.normal(ts[j])) >= bend) up2.set(root(ts[i]), root(ts[j]));
  // where the shape lies: the first surface under it, not one on the far side of the object
  const reach = p.reach ?? Math.max(0.03, size / 3), seeds = new Map();
  const probe = (xy, z) => { const o = [0, 1, 2].map((k) => center[k] + X[k] * xy[0] + Y[k] * xy[1] + out[k] * (z + reach)), h = tree.ray(o, out.map((x) => -x), { max: 2 * reach, accept: (t) => hits.has(t) }); if (h) seeds.set(root(h.tri), (seeds.get(root(h.tri)) || 0) + 1); };
  const lift = old || p.outline ? (xy) => { let best = 0, d = Infinity; for (const q of world) { const f = flat(q), e = (f[0] - xy[0]) ** 2 + (f[1] - xy[1]) ** 2; if (e < d) { d = e; best = dot(sub(q, center), out); } } return best; } : () => dot(sub(below.p, center), out);
  const step = Math.max(1, Math.floor(pieces.length / 200));
  for (let i = 0; i < pieces.length; i += step) { const P = pieces[i].P, m = [0, 1].map((k) => P.reduce((s, q) => s + q[k], 0) / P.length); probe(m, lift(m)); for (const q of P) { const h = q.map((x, k) => (x + m[k]) / 2); probe(h, lift(h)); } }
  if (!seeds.size) throw new Error(`Nothing of ${on.name} is under the patch within ${r5(reach)} m. Give a point nearer the surface, another direction, or a larger reach.`);
  const areas = new Map();
  for (const [t, l] of hits) if (seeds.has(root(t))) areas.set(root(t), (areas.get(root(t)) || 0) + l.reduce((s, x) => s + area2(x.g), 0));
  const biggest = [...areas].sort((a, b) => b[1] - a[1]), keep = new Set((p.all_areas ? biggest : biggest.slice(0, 1)).map((x) => x[0]));

  // ---- the patch: the cut surface, moved out by offset
  const m = new EditMesh([], []);
  let laid = 0;
  for (const [t, l] of hits) if (keep.has(root(t))) for (const { g, c } of l) {
    laid += area2(g);
    const o = m.positions.length;
    for (const q of g) m.positions.push([q[2] - center[0], q[3] - center[1], q[4] - center[2]]);
    m._pushRec({ f: g.map((_, i) => o + i), mat: c.mat, uv: c.uv ? g.map((q) => [...c.uv(q)]) : null, col: {} });
  }
  m.mergeByDistance(2e-6);
  if (!m.faces.length) throw new Error('Only slivers of the surface are under the patch');
  const acc = m.positions.map(() => [0, 0, 0]), N = m.faces.map((_, i) => m.faceNormal(i).toArray()), at = m.positions.map(() => []);
  m.faces.forEach((f, fi) => f.forEach((v, i) => {
    const a = unit(sub(m.positions[f[(i + 1) % f.length]], m.positions[v])), b = unit(sub(m.positions[f[(i + f.length - 1) % f.length]], m.positions[v])), w = Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
    for (let k = 0; k < 3; k++) acc[v][k] += N[fi][k] * w;
    at[v].push(fi);
  }));
  m.positions = m.positions.map((q, v) => { const n = unit(acc[v]), c = Math.min(...at[v].map((f) => dot(n, N[f]))); return along(q, n, offset / Math.max(0.4, c)); }); // on a bend: far enough from every face
  const base = finalMesh(on);
  m.smooth = base.smooth; m.autoSmoothAngle = base.autoSmoothAngle; m.weighted = base.weighted;
  let whole = m;
  if (p.max_triangles > 0 && m.triangleCount() > p.max_triangles) whole = decimate(m, { mode: 'ratio', keyOf: (s) => s, target: p.max_triangles, border: false, crease: 0 });

  // ---- into the scene
  let o = old;
  if (old) {
    const M = old.matrixWorld.clone().invert().multiply(new THREE.Matrix4().makeTranslation(...center));
    whole.applyMatrix(M);
    old.userData.vf.editMesh = whole;
    app.sm.updateGeometry(old);
  } else {
    const mat = { name: 'Patch', uv: { mode: 'stored', scale: 1 }, ...(p.material || {}) };
    o = app.sm.addMesh(whole, { name: p.name || `${on.name}_patch`, mat, position: center, collection: on.userData.vf.collection });
  }
  const covers = laid / asked;
  return { o, info: { object: o.name, on: on.name, triangles: whole.triangleCount(), covers: r5(covers), direction: pt(out.map((x) => -x)),
    ...(covers < 0.98 && { note: `${Math.round(covers * 100)}% of the shape was laid: it stops at edges bent more than ${p.max_angle ?? 40}°, at steps and where the surface ends.${biggest.length > keep.size ? ` ${biggest.length - keep.size} more area${biggest.length - keep.size === 1 ? '' : 's'} beyond an edge: all_areas true covers them too.` : ''}` }) } };
}

export function checkPatch(app, p) {
  const need = (r) => { const o = app.sm.resolve(r); if (!o) throw new Error('Object not found: ' + r); return o; };
  const patch = need(p.patch), max = p.max_gap ?? 0.005, min = p.min_gap ?? 0.0002, list = p.max_results ?? 20;
  const on = p.on != null ? [p.on].flat().map(need) : app.sm.objects.filter((o) => o !== patch && o.visible && o.userData.vf.kind !== 'light' && layerOf(o) === layerOf(patch) && o.userData.vf.editMesh?.faces.length);
  if (on.includes(patch)) throw new Error('on must be another object');
  if (!(max > 0)) throw new Error('max_gap must be more than 0');
  const tree = new TriTree(on), P = new TriTree([patch]), look = Math.max(0.1, max * 10);
  if (!P.count) throw new Error(`${patch.name} has no surface`);
  if (!tree.count) throw new Error('There is nothing to compare with: give on');
  // points all over the patch, at most `spacing` apart
  let total = 0;
  const sizes = Array.from({ length: P.count }, (_, t) => { const [a, b, c] = P.tri(t); total += Math.hypot(...cross(sub(b, a), sub(c, a))) / 2; return Math.max(Math.hypot(...sub(a, b)), Math.hypot(...sub(b, c)), Math.hypot(...sub(c, a))); });
  const spacing = Math.max(p.spacing ?? 0.005, Math.sqrt(total / 60000)), worst = { off: new Map(), inside: new Map(), touching: new Map(), reversed: new Map() }, heights = [];
  const count = { off: 0, inside: 0, touching: 0, reversed: 0 };
  const note = (kind, face, h, q) => { count[kind]++; const w = worst[kind].get(face); if (!w || Math.abs(h) > Math.abs(w.height)) worst[kind].set(face, { face, height: h, at: q }); };
  for (let t = 0; t < P.count; t++) {
    const [a, b, c] = P.tri(t), n = Math.min(400, Math.max(1, Math.ceil(sizes[t] / spacing))), face = P.face[t], N = P.normal(t), same = (u) => dot(tree.normal(u), N) > 0.1; // not the back of a thin panel
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
      const q = [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * i / n + (c[k] - a[k]) * j / n), h = tree.nearest(q, look, same);
      const any = !h || h.d > max ? tree.nearest(q, max) : null; // right on a surface, but facing into it
      if (any && (!h || h.d > any.d + max)) { note('reversed', face, 0, q); continue; }
      if (!h) { heights.push(look); note('off', face, look, q); continue; }
      const s = dot(sub(q, h.p), tree.normal(h.tri)), d = s < -1e-7 ? -h.d : h.d;
      heights.push(d);
      if (d < -1e-6) note('inside', face, d, q); else if (d < min) note('touching', face, d, q); else if (d > max) note('off', face, d, q);
    }
  }
  // parts that go through the patch: bolts, vents and ribs standing on the surface
  const through = [], tb = tree.root.b;
  let crossed = 0;
  for (let t = 0; t < P.count && crossed < 20000; t++) {
    const T = P.tri(t), lo = [0, 1, 2].map((k) => Math.min(T[0][k], T[1][k], T[2][k])), hi = [0, 1, 2].map((k) => Math.max(T[0][k], T[1][k], T[2][k]));
    if ([0, 1, 2].some((k) => lo[k] > tb[k + 3] || hi[k] < tb[k])) continue;
    tree.inBox([...lo, ...hi], (u) => {
      for (const q of triCross(T, tree.tri(u))) {
        crossed++;
        const near = through.find((x) => x.owner === tree.owner[u] && Math.hypot(...sub(x.at, q)) < 0.03);
        if (near) near.n++; else through.push({ owner: tree.owner[u], at: q, n: 1 });
      }
    });
  }
  heights.sort((a, b) => a - b);
  const show = (m) => [...m.values()].sort((a, b) => Math.abs(b.height) - Math.abs(a.height)).slice(0, list).map((x) => ({ face: x.face, height: r5(x.height), at: pt(x.at) }));
  const n = heights.length, out = { ok: !Object.values(count).some(Boolean), patch: patch.name, points: n, ...(n && { lowest: r5(heights[0]), typical: r5(heights[n >> 1]), highest: heights[n - 1] >= look ? `more than ${look}` : r5(heights[n - 1]) }) };
  for (const k of Object.keys(count)) if (count[k]) out[k] = { part: r5(count[k] / (n + count.reversed)), faces: worst[k].size, worst: show(worst[k]) };
  if (through.length) out.goes_through = { places: through.length, at: through.sort((x, y) => y.n - x.n).slice(0, list).map((x) => ({ object: on[x.owner].name, at: pt(x.at) })) };
  return out;
}

export function registerPatchCommands(app) {
  const R = (c) => app.commands.register(c);
  R({ name: 'lay_patch', description: 'Lay a thin patch (rust, dirt, a crack, a sticker) on one object. The patch is cut out of the surface itself and moved out by offset (default 0.001 m), so it follows every curve, ends at sharp edges and steps, and nothing of that object pokes through. The shape: center [x,y,z] near the surface with size [width, height] and shape rect|round; or outline, a list of world points around it; or patch, an existing object that lies badly: it is laid again and keeps its outline, texture placement and materials. direction = the way it is pressed on (default: straight onto the surface). It covers the one piece of surface under it: all_areas true also takes pieces beyond an edge. The texture fits the shape once, or repeats every uv_size metres. Returns covers (part of the shape that found surface) and a check of the result.',
    params: { on: 'string object to lay it on', center: '[x,y,z]?', size: 'number|[w,h]? metres (default 0.1)', shape: 'string? rect|round', rotation: 'number? degrees around direction', outline: 'array? [[x,y,z], …]', patch: 'string? existing patch to lay again', direction: '[x,y,z]?', offset: 'number? metres (default 0.001)', max_angle: 'number? stop at edges bent more than this (default 40)', max_slope: 'number? skip surface tilted away more than this (default 80)', all_areas: 'bool?', reach: 'number? metres to search for the surface', max_triangles: 'number? simplify a patch on a dense surface', uv_size: 'number? metres per repeat', name: 'string?', material: 'object? {name, color, roughness, metalness, opacity, emissive, doubleSided, shader}' },
    run: (a, p) => {
      if (a.mode === 'edit') a.setMode('object');
      const { o, info } = layPatch(a, p);
      a.commit('Lay patch');
      const c = checkPatch(a, { patch: o.name, on: p.on, max_gap: Math.max(0.0005, (p.offset ?? 0.001) * 3), min_gap: 0, max_results: 3 }), { ok, patch, points, ...rest } = c;
      return { ...info, check: { ok, ...rest } };
    } });
  R({ name: 'check_patch', description: 'How well a thin patch lies on the surface below it (only looks). Measures points all over the patch and reports, with positions and face numbers: off (more than max_gap above the surface, default 0.005 m), inside (below the surface), touching (closer than min_gap, default 0.0002 m, so it may flicker) and reversed (the patch faces into the surface: flip it). goes_through lists where parts of the surface pass through the patch: normal for bolts, vents and ribs standing on it, so ok ignores it. on: the object(s) below, default everything visible.',
    params: { patch: 'string', on: 'string|string[]?', max_gap: 'number? metres', min_gap: 'number? metres', spacing: 'number? metres between points (default 0.005)', max_results: 'number? per kind (default 20)' },
    run: (a, p) => checkPatch(a, p) });
}
