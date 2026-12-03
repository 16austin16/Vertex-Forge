// Import GTA V collision XML (CodeWalker / Sollumz .ybn.xml) as FiveM collision objects with per-face materials.
import { EditMesh } from '../core/EditMesh.js';
import { COLLISION_MATERIAL_LIST } from '../fivem/xml/ybn.js';

export const isYbnXml = (p) => /\.ybn\.xml$/i.test(p || '');

const kids = (el, tag) => (el ? [...el.children].filter((c) => c.tagName === tag) : []);
const kid = (el, tag) => kids(el, tag)[0] || null;
const val = (el, tag, d = 0) => { const v = parseFloat(kid(el, tag)?.getAttribute('value')); return Number.isFinite(v) ? v : d; };
const vec = (el, tag) => { const k = kid(el, tag); return ['x', 'y', 'z'].map((a) => parseFloat(k?.getAttribute(a)) || 0); };
const nums = (s) => (s || '').split(/[\s,]+/).filter(Boolean).map(Number);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const add = (a, b) => a.map((x, i) => x + b[i]);
const mul = (a, s) => a.map((x) => x * s);
const len = (a) => Math.hypot(...a);
const norm = (a) => mul(a, 1 / (len(a) || 1));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// ---- primitive shapes: lists of polygons (GTA-space points), outward winding ----
function boxPolys(c) { // c[x + 2y + 4z] corners of a parallelepiped
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].map((q) => q.map((i) => c[i]));
  return fixOutward(quads);
}
/** Flip polygons that face the shape's centre (all shapes here are convex). */
function fixOutward(polys) {
  let n = 0, mid = [0, 0, 0];
  for (const p of polys) for (const v of p) { mid = add(mid, v); n++; }
  mid = mul(mid, 1 / n);
  return polys.map((p) => {
    const nn = cross(sub(p[1], p[0]), sub(p[2], p[0]));
    return dot(nn, sub(mul(p.reduce(add), 1 / p.length), mid)) < 0 ? [...p].reverse() : p;
  });
}
function basis(axis) {
  const w = norm(axis);
  const u = norm(cross(Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], w));
  return [u, cross(w, u), w];
}
/** Surface of revolution around a->b: profile = [[radius, distanceAlongAxisFromA]...]. */
function lathe(a, axis, profile, seg) {
  const [u, v, w] = basis(axis);
  const ring = ([r, h]) => Array.from({ length: r > 1e-6 ? seg : 1 }, (_, i) => { const t = (i / seg) * Math.PI * 2; return add(add(a, mul(w, h)), add(mul(u, r * Math.cos(t)), mul(v, r * Math.sin(t)))); });
  const rings = profile.map(ring);
  const polys = [];
  if (rings[0].length > 1) polys.push(rings[0]);
  for (let k = 0; k + 1 < rings.length; k++) {
    const A = rings[k], B = rings[k + 1];
    for (let i = 0; i < seg; i++) {
      const j = (i + 1) % seg;
      if (A.length === 1 && B.length === 1) continue;
      if (A.length === 1) polys.push([A[0], B[i], B[j]]);
      else if (B.length === 1) polys.push([A[i], A[j], B[0]]);
      else polys.push([A[i], A[j], B[j], B[i]]);
    }
  }
  if (rings.at(-1).length > 1) polys.push(rings.at(-1));
  return fixOutward(polys);
}
const SEG = 10;
const capsulePolys = (a, b, r) => {
  const L = len(sub(b, a)), p = [];
  for (let i = 0; i <= 3; i++) { const t = (i / 3) * Math.PI / 2; p.push([i ? r * Math.sin(t) : 0, -r * Math.cos(t)]); }
  for (let i = L > 1e-6 ? 0 : 1; i <= 3; i++) { const t = (i / 3) * Math.PI / 2; p.push([i < 3 ? r * Math.cos(t) : 0, L + r * Math.sin(t)]); }
  return lathe(a, L > 1e-6 ? sub(b, a) : [0, 0, 1], p, SEG);
};
const spherePolys = (c, r) => capsulePolys(c, c, r);
const cylinderPolys = (a, b, r) => lathe(a, sub(b, a), [[r, 0], [r, len(sub(b, a))]], SEG + 2);

/** One bound (not composite) -> [{ points (GTA), mat (name) }] polygons in the bound's own space. */
export function boundPolys(b, stats) {
  const type = b.getAttribute('type') || 'GeometryBVH';
  const matName = (i) => COLLISION_MATERIAL_LIST[i] || 'DEFAULT';
  const out = [];
  if (type === 'Geometry' || type === 'GeometryBVH') {
    const gc = vec(b, 'GeometryCenter');
    const mats = kids(kid(b, 'Materials'), 'Item').map((m) => matName(val(m, 'Type')));
    const V = (kid(b, 'Vertices')?.textContent || '').split(/\r?\n/).map(nums).filter((v) => v.length >= 3).map((v) => add(v.slice(0, 3), gc));
    for (const p of kid(b, 'Polygons')?.children || []) {
      const n = (k) => parseFloat(p.getAttribute(k));
      const v = (k) => V[n(k)];
      const mat = mats[n('m')] || 'DEFAULT';
      let polys = [];
      try {
        switch (p.tagName) {
          case 'Triangle': polys = [[v('v1'), v('v2'), v('v3')]]; break;
          case 'Sphere': polys = spherePolys(v('v'), n('radius')); break;
          case 'Capsule': polys = capsulePolys(v('v1'), v('v2'), n('radius')); break;
          case 'Cylinder': polys = cylinderPolys(v('v1'), v('v2'), n('radius')); break;
          case 'Box': { // four alternating corners; the opposite corners mirror through the centre
            const [p1, p2, p3, p4] = [v('v1'), v('v2'), v('v3'), v('v4')];
            const c = mul(add(add(p1, p2), add(p3, p4)), 0.5);
            // cube bits: p1=000 p2=011 p3=101 p4=110; opposite = 2*centre - p
            const o = (x) => sub(c, x);
            polys = boxPolys([p1, o(p4), o(p3), p2, o(p2), p3, p4, o(p1)]);
            break;
          }
          default: stats.skipped++;
        }
      } catch { stats.skipped++; continue; }
      if (polys.some((q) => q.some((x) => !x || x.some((c) => !Number.isFinite(c))))) { stats.skipped++; continue; }
      if (polys.length) stats.shapes[p.tagName] = (stats.shapes[p.tagName] || 0) + 1;
      for (const q of polys) out.push({ points: q, mat, el: p });
    }
    return out;
  }
  const lo = vec(b, 'BoxMin'), hi = vec(b, 'BoxMax'), c = mul(add(lo, hi), 0.5), margin = val(b, 'Margin');
  const mat = matName(val(b, 'MaterialIndex'));
  let polys = [];
  if (type === 'Box') polys = boxPolys(Array.from({ length: 8 }, (_, i) => [0, 1, 2].map((a) => ((i >> a) & 1 ? hi : lo)[a])));
  else if (type === 'Sphere') polys = spherePolys(vec(b, 'SphereCenter'), val(b, 'SphereRadius'));
  else if (type === 'Capsule') { const r = margin || (hi[0] - lo[0]) / 2, h = Math.max(0, (hi[1] - lo[1]) / 2 - r); polys = capsulePolys([c[0], c[1] - h, c[2]], [c[0], c[1] + h, c[2]], r); }
  else if (type === 'Cylinder') polys = cylinderPolys([c[0], lo[1], c[2]], [c[0], hi[1], c[2]], (hi[0] - lo[0]) / 2);
  else if (type === 'Disc') polys = cylinderPolys([lo[0], c[1], c[2]], [hi[0] > lo[0] ? hi[0] : lo[0] + 0.02, c[1], c[2]], (hi[1] - lo[1]) / 2);
  else { stats.skipped++; return out; }
  stats.shapes[type] = (stats.shapes[type] || 0) + 1;
  return polys.map((points) => ({ points, mat, el: b }));
}

/** Parse .ybn.xml text -> { items:[{name, editMesh, origin, fivem}], stats }. Positions are app space (Y-up). */
export function parseYbnXml(xml, base) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const err = doc.querySelector('parsererror');
  if (err) throw new Error('Not valid XML: ' + err.textContent.slice(0, 200));
  const root = doc.documentElement;
  const b = root.tagName === 'Bounds' ? root : kid(root, 'Bounds') || root.querySelector('Bounds');
  if (!b) throw new Error(`No collision bounds found in ${base} (root <${root.tagName}>)`);
  const list = b.getAttribute('type') === 'Composite' ? kids(kid(b, 'Children'), 'Item') : [b];
  const stats = { shapes: {}, skipped: 0, faces: 0 };
  const items = [];
  list.forEach((c, i) => {
    const polys = boundPolys(c, stats);
    if (!polys.length) return;
    // row vectors: p' = p * M, translation in the 4th row
    const M = nums(kid(c, 'CompositeTransform')?.textContent);
    const tf = M.length >= 16 ? (p) => [0, 1, 2].map((k) => p[0] * M[k] + p[1] * M[4 + k] + p[2] * M[8 + k] + M[12 + k]) : (p) => p;
    const positions = [], faces = [], faceMats = [], index = new Map();
    const id = (g) => {
      const p = tf(g), a = [p[0], p[2], -p[1]]; // GTA Z-up -> app Y-up
      const k = a.map((x) => Math.round(x * 1e4)).join(',');
      let n = index.get(k);
      if (n === undefined) { n = positions.length; index.set(k, n); positions.push(a); }
      return n;
    };
    for (const { points, mat } of polys) {
      const f = points.map(id).filter((v, j, arr) => v !== arr[(j + 1) % arr.length]);
      if (new Set(f).size < 3 || new Set(f).size !== f.length) continue; // degenerate
      faces.push(f); faceMats.push(mat);
    }
    if (!faces.length) return;
    stats.faces += faces.length;
    // the commonest material is the object's, the rest are per-face overrides
    const count = {};
    for (const m of faceMats) count[m] = (count[m] || 0) + 1;
    const main = Object.keys(count).sort((x, y) => count[y] - count[x])[0];
    const over = {};
    faceMats.forEach((m, fi) => { if (m !== main) over[fi] = m; });
    const fivem = { type: 'collision', collisionMaterial: main };
    if (Object.keys(over).length) fivem.faceCollisionMaterials = over;
    // map collision is stored in world coordinates: put the object's origin at its middle so it can be handled
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of positions) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
    let origin = lo.map((x, k) => Math.round((x + hi[k]) / 2));
    if (len(origin) < 200) origin = [0, 0, 0];
    items.push({ index: i, name: list.length > 1 ? `${base}_${i}` : base, editMesh: new EditMesh(positions.map((p) => sub(p, origin)), faces), origin, fivem });
  });
  if (!items.length) throw new Error(`${base} has no collision shapes`);
  return { items, stats };
}
