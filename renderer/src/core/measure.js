// measure: many surface points in one call (rays, a line, a grid), with left and right compared. Only looks.
import { TriTree, along } from './bvh.js';

const MAX_RAYS = 5000;
const AXES = { x: 0, y: 1, z: 2 };
const r5 = (x) => Math.round(x * 1e5) / 1e5;
const pt = (p) => p.map(r5);
const vec = (v, what) => { if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new Error(`${what} must be [x,y,z]`); return v; };
/** [x,y,z] or "-y", "x" … → unit vector */
function dirOf(d, what) {
  if (typeof d === 'string') {
    const m = d.match(/^([+-]?)([xyz])$/i);
    if (!m) throw new Error(`${what} must be [x,y,z] or one of x, -x, y, -y, z, -z`);
    return [0, 1, 2].map((k) => (k === AXES[m[2].toLowerCase()] ? (m[1] === '-' ? -1 : 1) : 0));
  }
  const l = Math.hypot(...vec(d, what));
  if (!l) throw new Error(`${what} has no length`);
  return d.map((x) => x / l);
}
const steps = (len, { spacing, count }, what) => {
  if (count != null && !(count >= 1)) throw new Error(`${what}: count must be 1 or more`);
  if (spacing != null && !(spacing > 0)) throw new Error(`${what}: spacing must be more than 0`);
  const n = Math.max(1, Math.round(count ?? (len / (spacing ?? len / 20) + 1)));
  if (n > MAX_RAYS) throw new Error(`${what}: more than ${MAX_RAYS} points; use a larger spacing`);
  return Array.from({ length: n }, (_, i) => (n === 1 ? 0 : i / (n - 1)));
};
const stats = (v) => (v.length ? { min: r5(Math.min(...v)), max: r5(Math.max(...v)), mean: r5(v.reduce((a, b) => a + b, 0) / v.length) } : null);

export function measure(app, p) {
  const need = (r) => { const o = app.sm.resolve(r); if (!o) throw new Error('Object not found: ' + r); return o; };
  const ignore = new Set((p.ignore || []).map(need));
  const objs = (p.objects?.length ? p.objects.map(need) : app.sm.objects.filter((o) => o.visible)).filter((o) => !ignore.has(o) && o.userData.vf.editMesh);
  if (!p.rays && !p.line && !p.grid) throw new Error('Give rays, line or grid');
  const tree = new TriTree(objs), max = p.max_distance ?? Infinity;
  let total = 0;
  const cast = (o, d) => {
    if (++total > MAX_RAYS * 2) throw new Error(`More than ${MAX_RAYS} points in one call`);
    const h = tree.ray(o, d, { max });
    if (!h) return null;
    return { object: tree.items[tree.owner[h.tri]].name, face: tree.face[h.tri], point: along(o, d, h.t), normal: tree.normal(h.tri), distance: h.t, back: h.back };
  };
  const full = (h) => (h ? { object: h.object, point: pt(h.point), normal: h.normal.map((x) => Math.round(x * 1e4) / 1e4), distance: r5(h.distance), face: h.face, ...(h.back && { inside_of_face: true }) } : null);
  const ax = p.mirror == null ? null : AXES[p.mirror];
  if (p.mirror != null && ax === undefined) throw new Error('mirror: x | y | z');
  const at = p.mirror_at ?? 0, tol = p.tolerance ?? 0.001;
  const flipP = (q) => q.map((x, k) => (k === ax ? 2 * at - x : x)), flipD = (q) => q.map((x, k) => (k === ax ? -x : x));
  /** The same ray on the other side of the mirror plane: how much further (+) or nearer (-) the surface is there. */
  const other = (o, d, h) => { const m = cast(flipP(o), flipD(d)); return !h && !m ? { diff: 0 } : !h || !m ? { diff: null, only: h ? 'this side' : 'mirrored side' } : { diff: m.distance - h.distance }; };
  const compare = (list) => { // list of { at, diff, only }
    const v = list.filter((x) => x.diff != null), worst = v.reduce((a, b) => (!a || Math.abs(b.diff) > Math.abs(a.diff) ? b : a), null), off = v.filter((x) => Math.abs(x.diff) > tol);
    return { compared: list.length, same: v.length - off.length, tolerance: tol, max_difference: worst ? r5(Math.abs(worst.diff)) : null, ...(worst && Math.abs(worst.diff) > tol && { worst_at: pt(worst.at) }), only_one_side: list.length - v.length };
  };
  const out = {};

  if (p.rays) {
    const cmp = [];
    out.rays = p.rays.map((r, i) => {
      const o = vec(Array.isArray(r) ? r[0] : r.origin, `rays[${i}] origin`), d = dirOf(Array.isArray(r) ? r[1] : r.direction, `rays[${i}] direction`), h = cast(o, d);
      if (ax === null) return full(h);
      const m = other(o, d, h);
      cmp.push({ at: h?.point || o, ...m });
      return { ...(full(h) || { hit: false }), mirror_difference: m.diff == null ? m.only : r5(m.diff) };
    });
    if (ax !== null) out.rays_mirror = compare(cmp);
  }
  if (p.line) {
    const a = vec(p.line.from, 'line.from'), b = vec(p.line.to, 'line.to'), d = dirOf(p.line.direction ?? '-y', 'line.direction');
    const e = b.map((x, k) => x - a[k]), len = Math.hypot(...e), cmp = [], ds = [];
    let prev = null;
    const points = steps(len, p.line, 'line').map((t) => {
      const o = along(a, e, t), h = cast(o, d), m = ax === null ? null : other(o, d, h);
      if (h) ds.push(h.distance);
      if (m) cmp.push({ at: h?.point || o, ...m });
      // object only where it changes, to keep long profiles short
      const row = { at: r5(t * len), ...(h ? { point: pt(h.point), distance: r5(h.distance), ...(h.object !== prev && { object: h.object }), ...(h.back && { inside_of_face: true }) } : { hit: false }), ...(m && { mirror_difference: m.diff == null ? m.only : r5(m.diff) }) };
      prev = h?.object ?? null;
      return row;
    });
    out.line = { length: r5(len), direction: d.map(r5), distance: stats(ds), ...(m1(points)), ...(ax !== null && { mirror: compare(cmp) }), points };
  }
  if (p.grid) {
    const d = dirOf(p.grid.direction ?? '-y', 'grid.direction'), k = d.findIndex((x) => Math.abs(x) === 1);
    if (k < 0) throw new Error('grid.direction must be along x, y or z');
    const lo = vec(p.grid.min, 'grid.min'), hi = vec(p.grid.max, 'grid.max'), [u, v] = [0, 1, 2].filter((x) => x !== k), n = p.grid.count;
    const mk = (q, i) => steps(Math.abs(hi[q] - lo[q]), { spacing: p.grid.spacing, count: Array.isArray(n) ? n[i] : n }, 'grid').map((t) => lo[q] + (hi[q] - lo[q]) * t);
    const U = mk(u, 0), V = mk(v, 1), start = d[k] > 0 ? Math.min(lo[k], hi[k]) : Math.max(lo[k], hi[k]), names = 'xyz', cmp = [], all = [], hit = new Set();
    if (U.length * V.length > MAX_RAYS) throw new Error(`The grid has ${U.length * V.length} points, at most ${MAX_RAYS}: use a larger spacing`);
    // rows of surface coordinates along the ray axis (null = nothing there)
    const rows = V.map((vv) => U.map((uu) => {
      const o = [0, 0, 0]; o[k] = start; o[u] = uu; o[v] = vv;
      const h = cast(o, d);
      if (ax !== null) cmp.push({ at: h?.point || o, ...other(o, d, h) });
      if (!h) return null;
      hit.add(h.object); all.push(h.point[k]);
      return r5(h.point[k]);
    }));
    out.grid = { values: names[k], columns: { axis: names[u], at: U.map(r5) }, rows: { axis: names[v], at: V.map(r5) }, range: stats(all), objects: [...hit], ...(ax !== null && { mirror: compare(cmp) }), surface: rows };
  }
  return out;
}

/** Biggest jump off the straight line between the two neighbours: shows ridges and waves in a profile. */
function m1(points) {
  let best = 0, where = null;
  for (let i = 1; i + 1 < points.length; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]].map((q) => q.distance);
    if (a == null || b == null || c == null) continue;
    const j = Math.abs(b - (a + c) / 2);
    if (j > best) { best = j; where = points[i].point; }
  }
  return where ? { roughest: { bump: r5(best), point: where } } : {};
}

export function registerMeasureCommand(app) {
  app.commands.register({
    name: 'measure',
    description: 'Many surface measurements in one call (world space, metres, Y up; only looks). rays: [{origin, direction}] → one hit each. line: {from, to, direction, spacing|count} → the surface profile: rays start on the line from→to and go in direction (default down), with the distance to the surface at each point and the roughest spot. grid: {min, max, direction, spacing|count [cols, rows]} → surface coordinates over an area, looking along an axis from the box side. direction: [x,y,z] or "-y", "x" … mirror "x" (plane x = mirror_at, default 0) measures the same rays on the other side too and reports the left/right difference. Hits both sides of faces; inside_of_face = the back of a face was hit (inside-out or open). At most 5000 points.',
    params: { rays: 'object[]? [{origin, direction}]', line: 'object? {from, to, direction?, spacing?, count?}', grid: 'object? {min, max, direction?, spacing?, count?}', objects: 'string[]? only these (default: all visible)', ignore: 'string[]?', mirror: 'string? x|y|z', mirror_at: 'number? (default 0)', tolerance: 'number? left/right difference that counts (default 0.001)', max_distance: 'number?' },
    run: (a, p) => measure(a, p),
  });
}
