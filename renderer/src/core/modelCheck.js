// check_model: every fault of a whole model in one report. Per object: inside-out pieces, holes, badly joined edges,
// thin and folded faces. Between objects: parts that poke through each other, and gaps between named parts. Only looks.
import * as THREE from 'three';
import { TriTree, triCross, sub, dot, along } from './bvh.js';
import { finalMesh } from './modifiers.js';
import { layerOf } from './analysis.js';

const r5 = (x) => Math.round(x * 1e5) / 1e5;
const pt = (p) => p.map(r5);
const CHECKS = ['inside_out', 'flipped', 'holes', 'bad_edges', 'slivers', 'folded', 'poking', 'gaps'];

/** World points, with points in the same place counted as one (a seam between unjoined vertices is not a hole). */
function weldedMesh(o) {
  o.updateMatrixWorld();
  const m = finalMesh(o), v = new THREE.Vector3(), ids = new Map(), P = [], W = [];
  const flip = o.matrixWorld.determinant() < 0;
  m.positions.forEach((q) => {
    v.fromArray(q).applyMatrix4(o.matrixWorld);
    const k = `${Math.round(v.x * 2e4)},${Math.round(v.y * 2e4)},${Math.round(v.z * 2e4)}`;
    if (!ids.has(k)) { ids.set(k, P.length); P.push([v.x, v.y, v.z]); }
    W.push(ids.get(k));
  });
  const F = m.faces.map((f) => { const g = f.map((i) => W[i]).filter((x, i, a) => x !== a[(i + 1) % a.length]); return flip ? g.reverse() : g; });
  const N = [], A = [], C = [];
  F.forEach((f) => {
    let n = [0, 0, 0]; const c = [0, 0, 0];
    f.forEach((a, i) => { const p = P[a], q = P[f[(i + 1) % f.length]]; n[0] += (p[1] - q[1]) * (p[2] + q[2]); n[1] += (p[2] - q[2]) * (p[0] + q[0]); n[2] += (p[0] - q[0]) * (p[1] + q[1]); for (let k = 0; k < 3; k++) c[k] += p[k] / f.length; });
    // Newell far from the origin loses digits on tiny faces: triangles come straight from their corners
    if (f.length === 3) { const [a, b, d] = f.map((i) => P[i]), x = sub(b, a), y = sub(d, a); n = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]]; }
    const l = Math.hypot(...n);
    N.push(l > 0 ? n.map((x) => x / l) : [0, 0, 0]); A.push(l / 2); C.push(c);
  });
  const E = new Map(); // edge → { a, b, uses: [[face, forward]] }
  F.forEach((f, fi) => { if (f.length > 2) f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = a < b ? a * 1e7 + b : b * 1e7 + a; if (!E.has(k)) E.set(k, { a: Math.min(a, b), b: Math.max(a, b), uses: [] }); E.get(k).uses.push([fi, a < b]); }); });
  return { o, P, F, N, A, C, E, src: (fi) => (m.src ? m.src[fi] : fi) };
}

function groups(n, pairs) {
  const up = Array.from({ length: n }, (_, i) => i), root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  for (const [a, b] of pairs) up[root(a)] = root(b);
  return (i) => root(i);
}
const boxOf = (pts) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const p of pts) for (let k = 0; k < 3; k++) { if (p[k] < lo[k]) lo[k] = p[k]; if (p[k] > hi[k]) hi[k] = p[k]; } return { center: pt(lo.map((x, k) => (x + hi[k]) / 2)), size: pt(hi.map((x, k) => x - lo[k])) }; };

/** Flagged faces that touch each other become one place to look at. */
function places(w, faces, extra = () => ({})) {
  const list = [...faces], byVert = new Map(), pairs = [];
  list.forEach((fi, i) => { for (const v of w.F[fi]) { if (byVert.has(v)) pairs.push([i, byVert.get(v)]); else byVert.set(v, i); } });
  const g = groups(list.length, pairs), out = new Map();
  list.forEach((fi, i) => { const r = g(i); if (!out.has(r)) out.set(r, []); out.get(r).push(fi); });
  return [...out.values()].sort((a, b) => b.length - a.length).map((fs) => ({ count: fs.length, ...boxOf(fs.flatMap((fi) => w.F[fi].map((v) => w.P[v]))), faces: [...new Set(fs.map(w.src))].slice(0, 30), ...extra(fs) }));
}

function checkObject(o, want, p, add, scene) {
  const w = weldedMesh(o), { P, F, N, A, C, E } = w;
  const open = [], bad = [], flips = [], joins = [], agree = [];
  for (const e of E.values()) {
    if (e.uses.length === 1) open.push(e);
    else if (e.uses.length > 2) bad.push(e);
    else if (e.uses[0][1] === e.uses[1][1]) flips.push(e);
    else agree.push([e.uses[0][0], e.uses[1][0]]);
    for (let i = 1; i < e.uses.length; i++) joins.push([e.uses[0][0], e.uses[i][0]]);
  }
  if (want.has('flipped') && flips.length) { // the smaller side of a flipped border is the one to turn
    const solid = groups(F.length, agree), area = new Map();
    F.forEach((_, fi) => area.set(solid(fi), (area.get(solid(fi)) || 0) + A[fi]));
    const turn = new Set();
    for (const e of flips) { const [a, b] = e.uses.map((u) => solid(u[0])); if (a !== b) turn.add(area.get(a) <= area.get(b) ? a : b); else turn.add(-1 - e.uses[0][0]); }
    const faces = F.map((_, i) => i).filter((fi) => F[fi].length > 2 && (turn.has(solid(fi)) || turn.has(-1 - fi)));
    places(w, faces).forEach((x) => add('flipped', x));
  }
  if (want.has('holes') && open.length) {
    const g = groups(P.length, open.map((e) => [e.a, e.b])), loops = new Map();
    for (const e of open) { const r = g(e.a); if (!loops.has(r)) loops.set(r, []); loops.get(r).push(e); }
    [...loops.values()].map((es) => ({ edges: es.length, length: r5(es.reduce((s, e) => s + Math.hypot(...sub(P[e.a], P[e.b])), 0)), ...boxOf(es.flatMap((e) => [P[e.a], P[e.b]])), faces: [...new Set(es.map((e) => w.src(e.uses[0][0])))].slice(0, 10) }))
      .sort((a, b) => b.length - a.length).forEach((x) => add('holes', x));
  }
  if (want.has('bad_edges')) for (const e of bad) add('bad_edges', { faces_on_edge: e.uses.length, a: pt(P[e.a]), b: pt(P[e.b]), faces: e.uses.map((u) => w.src(u[0])) });

  if (want.has('slivers')) {
    const ratio = p.sliver_ratio ?? 50, thin = [];
    F.forEach((f, fi) => {
      if (f.length < 3 || A[fi] < 1e-12) { thin.push(fi); return; }
      if (f.length > 3) return;
      const L = f.map((a, i) => Math.hypot(...sub(P[a], P[f[(i + 1) % 3]]))), k = L.indexOf(Math.max(...L));
      if (L[k] * L[k] < 2 * A[fi] * ratio) return;
      const a = f[k], b = f[(k + 1) % 3], nb = E.get(a < b ? a * 1e7 + b : b * 1e7 + a)?.uses.find((u) => u[0] !== fi);
      if (nb && dot(N[nb[0]], N[fi]) > 0.9998) return; // half of a clean flat strip
      thin.push(fi);
    });
    places(w, thin).forEach((x) => add('slivers', x));
  }
  if (want.has('folded')) {
    const cos = -Math.cos(THREE.MathUtils.degToRad(180 - (p.fold_angle ?? 150))), fold = new Set();
    for (const e of E.values()) if (e.uses.length === 2 && e.uses[0][1] !== e.uses[1][1]) { const [a, b] = e.uses.map((u) => u[0]); if (A[a] > 1e-12 && A[b] > 1e-12 && dot(N[a], N[b]) < cos) { fold.add(a); fold.add(b); } }
    places(w, fold).forEach((x) => add('folded', x));
  }
  if (want.has('inside_out')) {
    const g = groups(F.length, joins), shells = new Map(), tree = new TriTree([o]), box = boxOf(P), reach = Math.hypot(...box.size) || 1;
    F.forEach((f, fi) => { if (f.length > 2) { const r = g(fi); if (!shells.has(r)) shells.set(r, []); shells.get(r).push(fi); } });
    const openIn = new Set([...open, ...bad].flatMap((e) => e.uses.map((u) => g(u[0]))));
    for (const [r, fs] of shells) {
      const area = fs.reduce((s, fi) => s + A[fi], 0), extra = { shell_faces: fs.length };
      let inverted = false;
      if (!openIn.has(r)) { // closed: its volume comes out negative
        const c = P[F[fs[0]][0]];
        let vol = 0;
        for (const fi of fs) vol += dot(sub(C[fi], c), N[fi]) * A[fi];
        inverted = vol < -1e-12; extra.closed = true;
      } else if (fs.length > 3) { // open: which side of the faces looks into the piece itself?
        let good = 0, wrong = 0, out = 0, inn = 0;
        const step = Math.max(1, Math.floor(fs.length / 150)), mine = (t) => g(tree.fin[t]) === r, eps = reach * 1e-5;
        for (let i = 0; i < fs.length; i += step) {
          const fi = fs[i], n = N[fi], f = F[fi], c = [0, 1, 2].map((k) => (P[f[0]][k] + P[f[1]][k] + P[f[2]][k]) / 3); // on the face, also when it is not flat
          const front = !!tree.ray(along(c, n, eps), n, { accept: mine }), back = !!tree.ray(along(c, n, -eps), n.map((x) => -x), { accept: mine });
          if (front && !back) wrong += A[fi]; else if (back && !front) good += A[fi];
        }
        // A panel can curve around its own front (a wheel arch). Then the rest of the model decides: the front looks into the open.
        if (wrong > good) for (let i = 0; i < fs.length; i += step) {
          const fi = fs[i], n = N[fi], f = F[fi], c = [0, 1, 2].map((k) => (P[f[0]][k] + P[f[1]][k] + P[f[2]][k]) / 3), t = scene();
          const front = !!t.ray(along(c, n, eps), n), back = !!t.ray(along(c, n, -eps), n.map((x) => -x));
          if (front && !back) inn += A[fi]; else if (back && !front) out += A[fi];
        }
        const seen = good + wrong, all = fs.reduce((s, fi, i) => s + (i % step ? 0 : A[fi]), 0);
        inverted = seen > all * 0.25 && wrong > seen * 0.65 && out <= inn;
        if (inverted) { extra.closed = false; extra.certainty = r5(wrong / seen); }
      }
      if (inverted) add('inside_out', { ...extra, area: r5(area), ...boxOf(fs.flatMap((fi) => F[fi].map((v) => P[v]))), faces: [...new Set(fs.map(w.src))].slice(0, 30) });
    }
  }
  return w;
}

/** How far points of A stick out on the thinner side of B's surface. */
function through(w, tree) {
  const b = tree.root.b, m0 = Math.max(0.02, Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 4), inside = w.P.filter((q) => q.every((x, k) => x >= b[k] - m0 && x <= b[3 + k] + m0)), step = Math.max(1, Math.floor(inside.length / 3000));
  let pos = [0, null], neg = [0, null];
  for (let i = 0; i < inside.length; i += step) {
    const q = inside[i], h = tree.nearest(q);
    if (!h || h.d < 1e-6) continue;
    const d = sub(q, h.p), s = dot(d, tree.normal(h.tri));
    if (Math.abs(s) < h.d * 0.7) continue; // beside the surface, not in front of or behind it
    if (s > pos[0]) pos = [s, q]; if (-s > neg[0]) neg = [-s, q];
  }
  const m = pos[0] < neg[0] ? pos : neg;
  return m[1] ? { depth: r5(m[0]), at: pt(m[1]) } : null;
}

function poke(a, b) {
  const [A, B] = [a, b], hits = [], tris = new Set(), RA = A.tree.root?.b, RB = B.tree.root?.b;
  if (!RA || !RB || [0, 1, 2].some((k) => RA[k] > RB[k + 3] || RB[k] > RA[k + 3])) return null;
  A.tree.inBox(RB, (t) => {
    const T = A.tree.tri(t), q = [0, 1, 2].map((k) => Math.min(T[0][k], T[1][k], T[2][k])).concat([0, 1, 2].map((k) => Math.max(T[0][k], T[1][k], T[2][k])));
    B.tree.inBox(q, (u) => { const x = triCross(T, B.tree.tri(u)); if (x.length) { hits.push(...x); tris.add(A.tree.face[t]); } return hits.length > 20000; });
    return hits.length > 20000;
  });
  if (!hits.length) return null;
  const ab = through(A.w, B.tree), ba = through(B.w, A.tree);
  return { a: A.o.name, b: B.o.name, crossing_faces: tris.size, ...boxOf(hits), ...(ab && { a_through_b: ab }), ...(ba && { b_through_a: ba }) };
}

function gap(A, B, q) {
  const look = q.look ?? 0.03, tol = q.tolerance ?? 0.002, { P, N, E } = A.w, rims = [];
  for (const e of E.values()) if (e.uses.length === 1 || (e.uses.length === 2 && dot(N[e.uses[0][0]], N[e.uses[1][0]]) < 0.87)) rims.push(e);
  const total = rims.reduce((s, e) => s + Math.hypot(...sub(P[e.a], P[e.b])), 0), step = Math.max(0.005, total / 4000), got = [];
  for (const e of rims) {
    const d = sub(P[e.b], P[e.a]), l = Math.hypot(...d);
    if (!(l > 1e-6)) continue;
    const n = Math.max(1, Math.round(l / step));
    for (let i = 0; i < n; i++) {
      const s = along(P[e.a], d, (i + 0.5) / n), h = B.tree.nearest(s, look);
      // only where the edge runs along the other part, not where it leads away from its end
      if (h && (h.d < 1e-5 || Math.abs(dot(sub(h.p, s), d)) < 0.3 * h.d * l)) got.push([h.d, s]);
    }
  }
  const head = { a: A.o.name, b: B.o.name };
  if (!got.length) return { ...head, result: `no edge of ${A.o.name} runs within ${look} m of ${B.o.name}` };
  got.sort((x, y) => x[0] - y[0]);
  const lo = got[0], hi = got[got.length - 1], uneven = hi[0] - lo[0] > tol;
  return { ...head, narrowest: r5(lo[0]), narrowest_at: pt(lo[1]), widest: r5(hi[0]), widest_at: pt(hi[1]), typical: r5(got[got.length >> 1][0]), uneven, ...(q.min != null && lo[0] < q.min && { too_narrow: true }), ...(q.max != null && hi[0] > q.max && { too_wide: true }), measured_points: got.length };
}

export function checkModel(app, p) {
  const t0 = performance.now(), need = (r) => { const o = app.sm.resolve(r); if (!o) throw new Error('Object not found: ' + r); return o; };
  const unknown = (p.checks || []).filter((c) => !CHECKS.includes(c));
  if (unknown.length) throw new Error(`Unknown check ${unknown.join(', ')}. There are: ${CHECKS.join(', ')}`);
  const want = new Set(p.checks || CHECKS), max = p.summary ? 0 : p.max_results ?? 10;
  const objs = p.objects?.length ? p.objects.map(need) : app.sm.objects.filter((o) => o.visible && o.userData.vf.kind !== 'light' && layerOf(o) === 'render' && o.userData.vf.editMesh?.faces.length);
  const cache = new Map(), part = (o) => { if (!cache.has(o)) cache.set(o, { o, w: weldedMesh(o), tree: new TriTree([o]) }); return cache.get(o); };
  const totals = {}, objects = [];
  let whole = null;
  const scene = () => (whole ||= new TriTree(app.sm.objects.filter((o) => (o.visible || objs.includes(o)) && layerOf(o) === 'render' && o.userData.vf.editMesh?.faces.length)));
  let ignored = 0;
  const marks = (o) => o.userData.vf.props.intended || [];
  /** Marked as meant to be like that with mark_intended? */
  const meant = (o, cat, x, other) => marks(o).some((k) => (k.check === cat || k.check === 'all') && (!k.other || k.other === other) && (!k.near || o.localToWorld(new THREE.Vector3(...k.near)).distanceTo(new THREE.Vector3(...x.center)) <= k.radius));
  for (const o of objs) {
    const counts = {}, found = {};
    checkObject(o, want, p, (cat, x) => { if (x.center && meant(o, cat, x)) { ignored++; return; } counts[cat] = (counts[cat] || 0) + 1; totals[cat] = (totals[cat] || 0) + 1; if ((found[cat] ||= []).length < max) found[cat].push(x); }, scene);
    if (Object.keys(counts).length) objects.push({ object: o.name, counts, ...(max > 0 && found) });
  }
  const out = { ok: false, checked: objs.length, totals, objects };
  if (want.has('poking')) {
    const pairs = p.pairs ? p.pairs.map(([a, b]) => [need(a), need(b)]) : objs.flatMap((a, i) => objs.slice(i + 1).map((b) => [a, b]));
    const box = new Map(), bb = (o) => { if (!box.has(o)) box.set(o, new THREE.Box3().setFromObject(o)); return box.get(o); };
    const list = pairs.filter(([a, b]) => bb(a).intersectsBox(bb(b))).map(([a, b]) => poke(part(a), part(b))).filter((x) => x && !((meant(app.sm.resolve(x.a), 'poking', x, x.b) || meant(app.sm.resolve(x.b), 'poking', x, x.a)) && ++ignored));
    const deep = (x) => Math.max(x.a_through_b?.depth || 0, x.b_through_a?.depth || 0);
    if (list.length) { totals.poking = list.length; if (max > 0) out.poking = list.sort((a, b) => deep(b) - deep(a)).slice(0, Math.max(max, p.pairs ? list.length : 0)); }
  }
  if (want.has('gaps') && p.gaps?.length) {
    out.gaps = p.gaps.map((q) => gap(part(need(q.a)), part(need(q.b)), q));
    const n = out.gaps.filter((g) => g.uneven || g.too_narrow || g.too_wide).length;
    if (n) totals.gaps = n;
  }
  out.ok = !Object.keys(totals).length;
  if (ignored) out.ignored = ignored; // marked with mark_intended
  out.time_ms = Math.round(performance.now() - t0);
  return out;
}

export function registerModelCheckCommand(app) {
  app.commands.register({
    name: 'mark_intended',
    description: 'Tell check_model that something it reports is meant to be like that (the inner wall of a hose end, a port facing inwards, a bolt through a plate), so it leaves it out from now on and only counts it as ignored. The mark is saved with the object. near + radius (world) limits it to one place; without near it covers the whole object. For poking, other names the second object. remove: true takes the marks of that check off again.',
    params: { object: 'string', check: `string ${CHECKS.filter((c) => c !== 'gaps').join('|')}|all`, near: '[x,y,z]? the center from the report', radius: 'number? metres (default 0.05)', other: 'string? poking: the other object', remove: 'bool?' },
    run: (a, p) => {
      const o = a.sm.resolve(p.object), props = o?.userData.vf.props;
      if (!o) throw new Error('Object not found: ' + p.object);
      if (p.check !== 'all' && (!CHECKS.includes(p.check) || p.check === 'gaps')) throw new Error(`check: ${CHECKS.filter((c) => c !== 'gaps').join(' | ')} | all`);
      if (p.near && !(Array.isArray(p.near) && p.near.length === 3 && p.near.every(Number.isFinite))) throw new Error('near must be [x,y,z]');
      if (p.radius != null && !(p.radius > 0)) throw new Error('radius must be more than 0');
      const other = p.other != null ? a.sm.resolve(p.other)?.name : null;
      if (p.other != null && !other) throw new Error('Object not found: ' + p.other);
      o.updateMatrixWorld();
      let list = (props.intended || []).slice();
      if (p.remove) list = list.filter((k) => p.check !== 'all' && k.check !== p.check);
      else list.push({ check: p.check, ...(p.near && { near: o.worldToLocal(new THREE.Vector3(...p.near)).toArray(), radius: p.radius ?? 0.05 }), ...(other && { other }) });
      if (list.length) props.intended = list; else delete props.intended;
      a.commit(p.remove ? 'Remove intended marks' : 'Mark as intended');
      return { object: o.name, marks: list.length };
    },
  });
  app.commands.register({
    name: 'check_model',
    description: 'Every fault of the model in one report, with world positions (only looks). Per object: inside_out (whole pieces facing inwards, also closed pieces inside another object; open pieces are judged by which side looks into the piece, with a certainty), flipped (faces turned against their neighbours), holes, bad_edges (more than two faces on an edge), slivers (needle triangles), folded (faces folded back on each other). Between objects: poking (parts going through each other, with how far each sticks out; overlaps can be meant, so judge them), gaps [{a, b}] (narrowest, widest and typical distance along the edges of a to b, and whether it is uneven). Faces that touch are one entry. summary true: counts only. check_mesh has more detail for one object (T-junctions, z-fighting, duplicate vertices).',
    params: { objects: 'string[]? (default: all visible)', checks: `string[]? ${CHECKS.join('|')}`, pairs: 'array? [[a, b], …] poking: only these pairs of objects', gaps: 'object[]? [{a, b, look? m to search (0.03), tolerance? (0.002), min?, max?}]', summary: 'bool? counts only', max_results: 'number? per kind and object (default 10)', sliver_ratio: 'number? length : height (default 50)', fold_angle: 'number? degrees (default 150)' },
    run: (a, p) => checkModel(a, p),
  });
}
