// Edited vanilla GTA V files (imported .ydr.xml / .ybn.xml) exported as replacements under their original names.
// The original XML is patched rather than rewritten: shaders, textures, parameters, collision shapes and flags that were
// not edited stay exactly as they are; only geometry that changed is replaced. Unedited files are not exported at all.
import { finalMesh } from '../core/modifiers.js';
import { parseDrawable, drawablesOf } from '../io/gtaXmlImport.js';
import { boundPolys, parseYbnXml } from '../io/ybnImport.js';
import { COLLISION_MATERIAL_LIST, collisionMaterialIndex } from './xml/ybn.js';
import { baseOf, dirOf, sepOf } from '../io/texturePull.js';
import { getFivem } from './model.js';

const kids = (el, tag) => (el ? [...el.children].filter((c) => c.tagName === tag) : []);
const kid = (el, tag) => kids(el, tag)[0] || null;
const text = (el) => (el?.textContent || '').trim();
const nums = (s) => (s || '').split(/[\s,]+/).filter(Boolean).map(Number);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(...a);
const unit = (a) => { const l = len(a); return l > 1e-12 ? a.map((x) => x / l) : [0, 0, 1]; };
const fmt = (x) => { const v = Math.fround(x); return Number.isFinite(v) ? String(+v.toPrecision(9)) : '0'; };
const toGtaP = (p) => [p[0], -p[2], p[1]];
const stem = (n) => n.replace(/\.\d{3}$/, '');
const TOL = 5e-5; // the import welds within 1e-5

/** Points → ids, merging within TOL. */
class PointIds {
  constructor() { this.cells = new Map(); this.pts = []; }
  find(p) {
    const c = p.map((x) => Math.floor(x / TOL));
    let best = -1, bd = TOL;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      for (const id of this.cells.get(`${c[0] + i},${c[1] + j},${c[2] + k}`) || []) { const d = len(sub(this.pts[id], p)); if (d < bd) { bd = d; best = id; } }
    }
    return best;
  }
  add(p) {
    const f = this.find(p);
    if (f >= 0) return f;
    const k = p.map((x) => Math.floor(x / TOL)).join();
    if (!this.cells.has(k)) this.cells.set(k, []);
    this.cells.get(k).push(this.pts.length);
    this.pts.push(p);
    return this.pts.length - 1;
  }
}
/** Same triangle / polygon whatever corner it starts at (the turning direction counts). */
const loopKey = (ids) => { let m = 0; ids.forEach((v, i) => { if (v < ids[m]) m = i; }); return [...ids.slice(m), ...ids.slice(0, m)].join('_'); };

// ------------------------------------------------------------------------------------------ models
/** Nearest point on triangle abc to p: { d, w:[wa,wb,wc] }. */
function onTriangle(p, a, b, c) {
  const n = cross(sub(b, a), sub(c, a)), nn = dot(n, n);
  if (nn < 1e-16) return { d: Math.min(len(sub(p, a)), len(sub(p, b)), len(sub(p, c))), w: [1, 0, 0] };
  const w = [dot(cross(sub(c, b), sub(p, b)), n) / nn, dot(cross(sub(a, c), sub(p, c)), n) / nn, 0];
  w[2] = 1 - w[0] - w[1];
  if (w.every((x) => x >= -1e-6)) return { d: Math.abs(dot(sub(p, a), n)) / Math.sqrt(nn), w };
  let best = null;
  for (const [i, j, P, Q] of [[0, 1, a, b], [1, 2, b, c], [2, 0, c, a]]) {
    const e = sub(Q, P), t = Math.max(0, Math.min(1, dot(sub(p, P), e) / (dot(e, e) || 1))), q = P.map((x, k) => x + e[k] * t), d = len(sub(p, q));
    if (!best || d < best.d) { const ww = [0, 0, 0]; ww[i] = 1 - t; ww[j] = t; best = { d, w: ww }; }
  }
  return best;
}

/**
 * @returns {{ xml:string|null, changed:boolean, kept:number, added:number, removed:number, warnings:string[], textures:string[] }}
 * textures: .dds file names the drawable embeds (to copy beside the XML)
 */
export function patchYdrXml(xml, obj, base) {
  const warnings = [], vf = obj.userData.vf, em = finalMesh(obj);
  const root = drawablesOf(xml, base)[0], doc = root.ownerDocument;
  const orig = parseDrawable(root, base);
  const nShaders = orig.shaders.length;
  const high = kid(root, 'DrawableModelsHigh') || kid(root, 'DrawableModelsMedium') || kid(root, 'DrawableModels');
  const geoms = [];
  for (const m of kids(high, 'Item')) for (const g of kids(kid(m, 'Geometries'), 'Item')) {
    const vb = kid(g, 'VertexBuffer'), dataEl = [...(vb?.children || [])].find((c) => /^Data\d?$/.test(c.tagName)), idxEl = kid(kid(g, 'IndexBuffer'), 'Data');
    const layout = [...(kid(vb, 'Layout')?.children || [])].map((c) => c.tagName);
    if (!dataEl || !idxEl || !layout.includes('Position')) continue;
    const rows = text(dataEl).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const comps = rows.map((l) => l.split(/\s{2,}/).map(nums));
    if (comps.some((c) => c.length !== layout.length)) { warnings.push(`${base}: a vertex buffer could not be read; the file is left unchanged`); return { xml: null, changed: false, warnings, textures: [] }; }
    geoms.push({ el: g, dataEl, idxEl, layout, rows, comps, idx: nums(text(idxEl)), shader: +kid(g, 'ShaderIndex')?.getAttribute('value') || 0, pi: layout.indexOf('Position'), ti: layout.indexOf('TexCoord0') });
  }

  // ---- original triangles
  const ids = new PointIds(), tris = new Map();
  const uvOf = (g, v) => (g.ti >= 0 ? [g.comps[v][g.ti][0], g.comps[v][g.ti][1]] : [0, 0]);
  for (const g of geoms) {
    g.app = g.comps.map((c) => { const p = c[g.pi]; return [p[0], p[2], -p[1]]; });
    g.ids = g.app.map((p) => ids.add(p));
    g.keep = [];
    for (let i = 0; i + 2 < g.idx.length; i += 3) {
      const t = g.idx.slice(i, i + 3), k = t.map((v) => g.ids[v]);
      if (new Set(k).size < 3) { g.keep.push(t); continue; } // zero-size in the original too
      const key = g.shader + '|' + loopKey(k);
      if (!tris.has(key)) tris.set(key, []);
      tris.get(key).push({ g, t, used: false });
    }
  }

  // ---- current triangles: match unedited ones
  const added = [];
  const extraSlots = new Set();
  const nearestShader = (p) => { let best = 0, bd = Infinity; for (const g of geoms) for (let i = 0; i < g.app.length; i++) { const d = len(sub(g.app[i], p)); if (d < bd) { bd = d; best = g.shader; } } return best; };
  em._sync();
  em.faces.forEach((f, fi) => {
    let slot = em.faceMat[fi] | 0;
    const uvs = em.faceUVs(fi, vf.mats[slot]?.uv, obj.matrixWorld);
    if (slot >= nShaders) {
      extraSlots.add(vf.mats[slot]?.name || slot);
      const want = String(vf.mats[slot]?.gta?.name || vf.mats[slot]?.name || '').toLowerCase();
      const i = orig.shaders.findIndex((s) => Object.values(s.params).some((p) => p.texture?.toLowerCase() === want));
      slot = i >= 0 ? i : nearestShader(em.faceCenter(fi).toArray());
    }
    const fn = em.faceNormal(fi).toArray();
    for (const c of em.triangulateCorners(fi)) {
      const P = c.map((i) => em.positions[f[i]]), U = c.map((i) => [uvs[i][0], 1 - uvs[i][1]]), k = P.map((p) => ids.find(p));
      if (k.every((x) => x >= 0) && new Set(k).size === 3) {
        const hit = (tris.get(slot + '|' + loopKey(k)) || []).find((o) => !o.used && k.every((id, i) => o.t.some((v) => o.g.ids[v] === id && Math.abs(uvOf(o.g, v)[0] - U[i][0]) < 2e-3 && Math.abs(uvOf(o.g, v)[1] - U[i][1]) < 2e-3)));
        if (hit) { hit.used = true; continue; }
      }
      added.push({ slot, P, U, fn, cols: c.map((i) => [em.colors[0]?.[fi]?.[i] || null, (em.colors[2]?.[fi] || em.colors[1]?.[fi])?.[i] || null]) });
    }
  });
  let kept = 0, removed = 0;
  for (const list of tris.values()) for (const o of list) { if (o.used) { o.g.keep.push(o.t); kept++; } else { removed++; o.g.changed = true; } }

  // textures swapped for another game texture
  let texChanged = false;
  const shaderEls = kids(kid(kid(root, 'ShaderGroup'), 'Shaders'), 'Item');
  vf.mats.slice(0, nShaders).forEach((m, i) => {
    const was = m.tex?.map, now = m.gta?.name;
    if (!was || !now || m.gta.embed || was.toLowerCase() === now.toLowerCase()) return;
    const el = kids(kid(shaderEls[i], 'Parameters'), 'Item').find((p) => p.getAttribute('type') === 'Texture' && text(kid(p, 'Name')).toLowerCase() === was.toLowerCase());
    if (el) { kid(el, 'Name').textContent = now; texChanged = true; }
  });
  if (!added.length && !removed && !texChanged) return { xml: null, changed: false, kept, added: 0, removed: 0, warnings, textures: [] };
  if (extraSlots.size) warnings.push(`${base}: new material slot(s) ${[...extraSlots].join(', ')} can't be added to a GTA file; those faces use the nearest original material`);

  // ---- new triangles: copy or interpolate every vertex attribute from the original surface
  const byShader = new Map();
  for (const g of geoms) { if (!byShader.has(g.shader)) byShader.set(g.shader, []); byShader.get(g.shader).push(g); }
  for (const t of added) {
    const list = byShader.get(t.slot) || geoms.slice(0, 1);
    let g = list.find((x) => x.rows.length + 3 <= 65000);
    if (!g) { // full: a fresh geometry with the same shader and layout
      const src = list[0], el = src.el.cloneNode(true);
      src.el.parentNode.appendChild(el);
      const vb = kid(el, 'VertexBuffer');
      g = { ...src, el, dataEl: [...vb.children].find((c) => /^Data\d?$/.test(c.tagName)), idxEl: kid(kid(el, 'IndexBuffer'), 'Data'), rows: [], comps: [], app: [], ids: [], keep: [], fresh: new Map(), src };
      geoms.push(g); list.push(g);
    }
    g.changed = true;
    g.fresh ||= new Map();
    const ref = g.src || g;
    const gn = toGtaP(t.fn);
    // tangent from the UVs (for corners away from the original surface)
    const e1 = sub(t.P[1], t.P[0]), e2 = sub(t.P[2], t.P[0]), u1 = [t.U[1][0] - t.U[0][0], t.U[1][1] - t.U[0][1]], u2 = [t.U[2][0] - t.U[0][0], t.U[2][1] - t.U[0][1]], det = u1[0] * u2[1] - u1[1] * u2[0];
    const tan = Math.abs(det) > 1e-12 ? unit(toGtaP(e1.map((x, k) => (x * u2[1] - e2[k] * u1[1]) / det))) : unit(cross(gn, Math.abs(gn[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    const corner = t.P.map((p, ci) => {
      const uv = t.U[ci], id = ids.find(p), ni = ref.layout.indexOf('Normal');
      const fk = `${p.map((x) => Math.round(x * 1e5)).join()}|${uv.map((x) => Math.round(x * 1e5)).join()}|${gn.map((x) => Math.round(x * 50)).join()}`;
      if (g.fresh.has(fk)) return g.fresh.get(fk);
      let row = null;
      if (id >= 0) { // an original corner of this material
        let bd = 0.3;
        ref.ids.forEach((x, v) => {
          if (x !== id) return;
          const o = uvOf(ref, v), du = Math.hypot(o[0] - uv[0], o[1] - uv[1]), nd = ni >= 0 ? 1 - dot(unit(ref.comps[v][ni].slice(0, 3)), gn) : 0;
          if (du < 2e-3 && nd < bd) { bd = nd; row = v; }
        });
        if (row != null && !g.src) { g.fresh.set(fk, row); return row; }
        if (row != null) row = ref.comps[row].map((c) => c.slice());
      }
      if (!row) {
        let best = null;
        for (const h of byShader.get(t.slot) || []) {
          if (h.src || h.layout.join() !== ref.layout.join()) continue;
          for (let i = 0; i + 2 < h.idx.length; i += 3) {
            const [a, b, c] = [h.idx[i], h.idx[i + 1], h.idx[i + 2]], A = h.app[a], B = h.app[b], C = h.app[c];
            const lim = best ? best.s : 0.05;
            if (p[0] < Math.min(A[0], B[0], C[0]) - lim || p[0] > Math.max(A[0], B[0], C[0]) + lim || p[1] < Math.min(A[1], B[1], C[1]) - lim || p[1] > Math.max(A[1], B[1], C[1]) + lim || p[2] < Math.min(A[2], B[2], C[2]) - lim || p[2] > Math.max(A[2], B[2], C[2]) + lim) continue;
            const nn = unit(cross(sub(B, A), sub(C, A))), turn = 1 - dot(nn, t.fn);
            if (turn > 0.3) continue;
            const r = onTriangle(p, A, B, C), s = r.d + turn * 0.01;
            if (r.d < 0.02 && (!best || s < best.s)) best = { s, h, v: [a, b, c], w: r.w };
          }
        }
        if (best) {
          row = ref.layout.map((n, li) => {
            const c = best.v.map((v) => best.h.comps[v][li]);
            const mix = c[0].map((_, k) => c[0][k] * best.w[0] + c[1][k] * best.w[1] + c[2][k] * best.w[2]);
            if (/^Colour/.test(n)) return mix.map(Math.round);
            if (n === 'Normal') return unit(mix.slice(0, 3));
            if (n === 'Tangent' || n === 'Binormal') return [...unit(mix.slice(0, 3)), ...c[best.w.indexOf(Math.max(...best.w))].slice(3)];
            return mix;
          });
        } else { // new surface
          let near = 0, nd = Infinity;
          ref.app.forEach((q, v) => { const d = len(sub(q, p)); if (d < nd) { nd = d; near = v; } });
          row = ref.layout.map((n, li) => {
            if (n === 'Normal') return gn;
            if (n === 'Tangent') return [...tan, 1];
            if (n === 'Colour0') return t.cols[ci][0] || ref.comps[near][li].slice();
            if (n === 'Colour1') return t.cols[ci][1] || ref.comps[near][li].slice();
            if (/^TexCoord/.test(n)) return [...uv];
            return ref.comps[near][li].slice();
          });
        }
        if (ref.ti >= 0) row[ref.ti] = [...uv];
      }
      row[ref.pi] = toGtaP(p);
      const v = g.rows.length;
      g.rows.push(row.map((c) => c.map(fmt).join(' ')).join('   '));
      g.comps.push(row); g.app.push(p); g.ids.push(-1);
      g.fresh.set(fk, v);
      return v;
    });
    g.keep.push(corner);
  }

  // ---- write back
  const box = (pts) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const p of pts) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } return { lo, hi }; };
  const setV = (el, p, w) => { if (!el) return; ['x', 'y', 'z'].forEach((k, i) => el.setAttribute(k, fmt(p[i]))); if (w && el.hasAttribute('w')) el.setAttribute('w', fmt(p[0])); };
  const all = [];
  for (const g of geoms) {
    if (!g.changed) { for (const c of g.comps) all.push(c[g.pi]); continue; }
    if (!g.keep.length) { g.el.remove(); continue; }
    // drop vertices nothing uses any more
    const map = new Map(), rows = [], comps = [];
    const out = g.keep.map((t) => t.map((v) => { if (!map.has(v)) { map.set(v, rows.length); rows.push(g.rows[v]); comps.push(g.comps[v]); } return map.get(v); }));
    g.dataEl.textContent = '\n       ' + rows.join('\n       ') + '\n      ';
    const flat = out.flat(), lines = [];
    for (let i = 0; i < flat.length; i += 24) lines.push(flat.slice(i, i + 24).join(' '));
    g.idxEl.textContent = '\n       ' + lines.join('\n       ') + '\n      ';
    const pts = comps.map((c) => c[g.pi]), b = box(pts);
    setV(kid(g.el, 'BoundingBoxMin'), b.lo, true); setV(kid(g.el, 'BoundingBoxMax'), b.hi, true);
    for (const p of pts) all.push(p);
  }
  const b = box(all), val = (el, k) => +el?.getAttribute(k) || 0;
  const bmin = kid(root, 'BoundingBoxMin'), bmax = kid(root, 'BoundingBoxMax'), sc = kid(root, 'BoundingSphereCenter'), sr = kid(root, 'BoundingSphereRadius');
  const ob = { lo: ['x', 'y', 'z'].map((k) => val(bmin, k)), hi: ['x', 'y', 'z'].map((k) => val(bmax, k)) };
  if (b.lo.some((x, k) => x < ob.lo[k] - 1e-3) || b.hi.some((x, k) => x > ob.hi[k] + 1e-3)) { // only ever grow
    const lo = b.lo.map((x, k) => Math.min(x, ob.lo[k])), hi = b.hi.map((x, k) => Math.max(x, ob.hi[k])), c = lo.map((x, k) => (x + hi[k]) / 2);
    setV(bmin, lo); setV(bmax, hi); setV(sc, c); sr?.setAttribute('value', fmt(len(sub(hi, c))));
  }
  const textures = kids(kid(kid(root, 'ShaderGroup'), 'TextureDictionary'), 'Item').map((i) => text(kid(i, 'FileName')) || text(kid(i, 'Name')) + '.dds');
  const ser = new XMLSerializer().serializeToString(doc);
  return { xml: ser.startsWith('<?xml') ? ser : '<?xml version="1.0" encoding="UTF-8"?>\n' + ser, changed: true, kept, added: added.length, removed, warnings, textures };
}

// ------------------------------------------------------------------------------------------ collision
/** objs: Map child index -> scene object. */
export function patchYbnXml(xml, objs, base) {
  const warnings = [];
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error(base + ': not valid XML');
  const root = doc.documentElement, b = root.tagName === 'Bounds' ? root : kid(root, 'Bounds');
  const list = b.getAttribute('type') === 'Composite' ? kids(kid(b, 'Children'), 'Item') : [b];
  const origins = new Map();
  { // the origin each imported object was given
    let k = 0;
    const items = parseYbnXml(xml, base).items;
    list.forEach((c, i) => { const it = items.find((x) => x.name === (list.length > 1 ? `${base}_${i}` : base)); if (it) { origins.set(i, it.origin); k++; } });
  }
  let added = 0, removed = 0;
  list.forEach((c, i) => {
    const o = objs.get(i);
    if (!o) return;
    const origin = origins.get(i) || [0, 0, 0];
    const f = getFivem(o) || {}, em = finalMesh(o);
    // materials numbered for faces that no longer exist (deleted in an older version): trust the original's instead
    const stale = Math.max(-1, ...Object.keys(f.faceCollisionMaterials || {}).map(Number)) >= o.userData.vf.editMesh.faces.length;
    if (len(sub(o.position.toArray(), origin)) > 1e-3 || Math.abs(o.quaternion.w) < 0.999999) warnings.push(`${o.name}: it was moved in the scene; the replacement keeps the game's position`);
    const M = nums(kid(c, 'CompositeTransform')?.textContent);
    const T = M.length >= 16 ? M : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const fwd = (p) => [0, 1, 2].map((k) => p[0] * T[k] + p[1] * T[4 + k] + p[2] * T[8 + k] + T[12 + k]);
    const inv = (p) => { const q = [p[0] - T[12], p[1] - T[13], p[2] - T[14]]; return [0, 1, 2].map((k) => q[0] * T[4 * k] + q[1] * T[4 * k + 1] + q[2] * T[4 * k + 2]); }; // rotation: transpose
    const polys = boundPolys(c, { shapes: {}, skipped: 0 });
    const ids = new PointIds();
    const idOf = (g) => { const p = fwd(g); return ids.add([p[0] - origin[0], p[2] - origin[1], -p[1] - origin[2]]); };
    const byEl = new Map();
    for (const { points, mat, el } of polys) {
      const k = points.map(idOf).filter((v, j, a) => v !== a[(j + 1) % a.length]);
      if (!byEl.has(el)) byEl.set(el, []);
      if (new Set(k).size >= 3 && new Set(k).size === k.length) byEl.get(el).push((stale ? '' : mat) + '|' + loopKey(k));
    }
    // what is in the scene now
    const now = new Map();
    em.faces.forEach((face, fi) => {
      const k = face.map((v) => ids.find(em.positions[v])), mat = f.faceCollisionMaterials?.[em.src ? em.src[fi] : fi] ?? f.collisionMaterial ?? 'DEFAULT';
      const key = k.every((x) => x >= 0) ? (stale ? '' : mat) + '|' + loopKey(k) : 'new' + fi;
      if (!now.has(key)) now.set(key, []);
      now.get(key).push({ fi, mat });
    });
    const gone = [];
    for (const [el, keys] of byEl) {
      const need = new Map();
      for (const k of keys) need.set(k, (need.get(k) || 0) + 1);
      if ([...need].every(([k, n]) => (now.get(k)?.length || 0) >= n)) { for (const k of keys) now.get(k).pop(); } else gone.push(el);
    }
    const left = [...now.values()].flat();
    if (!gone.length && !left.length) return;
    const isGeom = /^Geometry/.test(c.getAttribute('type') || 'GeometryBVH');
    if (!isGeom) { warnings.push(`${o.name}: this is a simple ${c.getAttribute('type')} shape; edits to it can't be written`); return; }
    removed += gone.length;
    for (const el of gone) el.remove();
    if (left.length) {
      const gc = ['x', 'y', 'z'].map((k) => parseFloat(kid(c, 'GeometryCenter')?.getAttribute(k)) || 0);
      const vEl = kid(c, 'Vertices'), pEl = kid(c, 'Polygons'), mEl = kid(c, 'Materials');
      const rows = text(vEl).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const vmap = new Map();
      const vert = (v) => {
        if (vmap.has(v)) return vmap.get(v);
        const p = em.positions[v], w = [p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]], g = sub(inv(toGtaP(w)), gc);
        rows.push(g.map(fmt).join(', '));
        vmap.set(v, rows.length - 1);
        return rows.length - 1;
      };
      const mats = kids(mEl, 'Item').map((m) => COLLISION_MATERIAL_LIST[+kid(m, 'Type')?.getAttribute('value') || 0] || 'DEFAULT');
      const matIndex = (name) => {
        let k = mats.indexOf(name);
        if (k < 0) {
          const item = kids(mEl, 'Item')[0].cloneNode(true);
          kid(item, 'Type').setAttribute('value', String(collisionMaterialIndex(name) ?? 0));
          mEl.appendChild(item);
          k = mats.push(name) - 1;
        }
        return k;
      };
      for (const { fi, mat } of left) for (const t of em.triangulateCorners(fi)) {
        const el = doc.createElement('Triangle');
        el.setAttribute('m', matIndex(mat));
        t.forEach((ci, k) => el.setAttribute('v' + (k + 1), vert(em.faces[fi][ci])));
        for (const k of ['f1', 'f2', 'f3']) el.setAttribute(k, '0');
        pEl.appendChild(el);
        added++;
      }
      if (rows.length > 32767) throw new Error(`${o.name}: too many collision vertices (${rows.length})`);
      vEl.textContent = '\n     ' + rows.join('\n     ') + '\n    ';
    }
    if (!kid(c, 'Polygons').children.length) { c.remove(); warnings.push(`${o.name}: all of its collision was deleted`); }
  });
  if (!added && !removed) return { xml: null, changed: false, added, removed, warnings };
  const ser = new XMLSerializer().serializeToString(doc);
  return { xml: ser.startsWith('<?xml') ? ser : '<?xml version="1.0" encoding="UTF-8"?>\n' + ser, changed: true, added, removed, warnings };
}

// ------------------------------------------------------------------------------------------ scene
/**
 * GTA files the scene's imported objects come from.
 * @returns {Promise<Array<{ kind:'ydr'|'ybn', base, path, objects:Map<number,object> }>>}
 * Objects with props.gtaReplace === false export as their own assets.
 */
/** A source path stored in a project is only followed when it is a plain local file: a network (\\host\share) or
 *  ssh:// path from someone else's project would make Windows / SSH sign in to that computer. */
const localPath = (p) => typeof p === 'string' && /^[a-z]:[\\/]/i.test(p) && !/[\x00-\x1f]/.test(p);
/** A texture file name from the XML: one name, nothing that leaves its folder. */
const plainName = (t) => typeof t === 'string' && t && !/[\\/:\x00-\x1f]/.test(t) && t !== '.' && t !== '..';

export async function findReplacements(app, objs) {
  const out = new Map();
  const add = (kind, base, path, index, o) => { const k = kind + '|' + base.toLowerCase(); if (!out.has(k)) out.set(k, { kind, base, path, objects: new Map() }); const r = out.get(k); if (!r.objects.has(index)) r.objects.set(index, o); };
  const dirs = [...new Set([app.settings.get('importDir'), app.filePath ? dirOf(app.filePath) : null].filter(Boolean))];
  for (const o of objs) {
    const p = o.userData.vf.props, type = getFivem(o)?.type || 'drawable';
    if (p.gtaReplace === false) continue;
    const name = stem(o.name);
    if (type === 'drawable' && localPath(p.gtaXml?.path) && /\.ydr\.xml$/i.test(p.gtaXml.path) && baseOf(p.gtaXml.path).toLowerCase() === name.toLowerCase()) add('ydr', baseOf(p.gtaXml.path), p.gtaXml.path, 0, o);
    else if (type === 'collision' && localPath(p.gtaYbn?.path)) add('ybn', baseOf(p.gtaYbn.path), p.gtaYbn.path, p.gtaYbn.index, o);
    else if (type === 'collision') { // imported before the source was recorded: the file beside the project or last import
      for (const [b, i] of [[name, 0], [name.replace(/_\d+$/, ''), +(name.match(/_(\d+)$/)?.[1] ?? 0)]]) for (const d of dirs) {
        const path = `${d}${sepOf(d)}${b}.ybn.xml`;
        if (![...out.values()].some((r) => r.objects.get(i) === o) && await app.native.exists(path)) { add('ybn', b, path, i, o); p.gtaYbn = { path, index: i }; }
      }
    }
  }
  return [...out.values()];
}

/** Build the replacement files. @returns {{ files, used:Set<object>, report:Array, warnings }} used = objects handled here */
export async function buildReplacements(app, objs, { only = null } = {}) {
  const files = [], used = new Set(), report = [], warnings = [];
  for (const r of await findReplacements(app, objs)) {
    const what = `${r.base}.${r.kind}`;
    let xml;
    try { xml = await app.native.readFile(r.path, 'utf8'); } catch { warnings.push(`${what}: the original ${r.path} can't be read, so it is not exported`); for (const o of r.objects.values()) used.add(o); report.push({ file: what, status: 'missing original' }); continue; }
    for (const o of r.objects.values()) { used.add(o); o.updateMatrixWorld(true); }
    if (only && !only.includes(what)) { report.push({ file: what, status: 'left out' }); continue; }
    try {
      const res = r.kind === 'ydr' ? patchYdrXml(xml, r.objects.get(0), r.base) : patchYbnXml(xml, r.objects, r.base);
      warnings.push(...res.warnings);
      report.push({ file: what, status: res.changed ? 'edited' : 'unchanged', added: res.added, removed: res.removed, objects: [...r.objects.values()].map((o) => o.name) });
      if (!res.changed) continue;
      files.push({ path: `stream/${r.base}.${r.kind}.xml`, data: res.xml });
      const dir = dirOf(r.path) + sepOf(r.path) + r.base;
      for (const t of res.textures || []) {
        if (!plainName(t)) { warnings.push(`${what}: texture file name "${t}" is not a plain file name; left out`); continue; }
        const src = dir + sepOf(dir) + t;
        if (await app.native.exists(src)) files.push({ path: `stream/${r.base}/${t}`, data: await app.native.readFile(src, 'base64'), encoding: 'base64' });
        else warnings.push(`${what}: its texture ${t} was not found beside the original XML`);
      }
    } catch (e) { warnings.push(`${what}: ${e.message || e}`); report.push({ file: what, status: 'failed' }); }
  }
  return { files, used, report, warnings };
}
