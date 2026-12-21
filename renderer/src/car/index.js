// Car Body tools: blueprints → silhouette curves → lofted low-poly body → character lines → panels → fit check.
// Always on (no setting): the Car menu, the Car tab in Properties (shown while the scene has a car, or after Car → Car
// Panel) and the car_* commands (MCP tools; each also takes instance_id for a tab).
// Car space: metres, Y up, front = −Z, +X = the car's right, ground y = 0, z = 0 at half the length (see blueprint.js).
import { EditMesh } from '../core/EditMesh.js';
import { cylinder } from '../core/primitives.js';
import { el, section, row, btn } from '../ui/dom.js';
import { VIEWS, loadImage, imageFrom, cropCanvas, pixels, carMask, detectViews, fitView, readOutline, despike, simplify, at, toPx } from './blueprint.js';
import { CURVES, DEFAULT_DIMS, carOf, carObjects, findRole, carNames, carName, rigOf, planes, viewPoint, readCurves, readCurve, writeCurve, collectionFor, rigMesh, normDims } from './model.js';
import { loftBody, openEdges } from './loft.js';
import { carKeys, standardPanels, panelNeeds, splitPanels, shrinkBoundary, pivotFor } from './panels.js';
import { worldTriangles, silhouette, outlineOf, closedOutline, compareOutlines, overlayImage, sheetOf } from './fit.js';

const r4 = (x) => Math.round(x * 10000) / 10000;
const COLORS = { body: '#2f6fd6', glass: '#1d2833', shell: '#121212', wheel: '#1b1b1b', trim: '#2a2a2a' };
const AXIS = { side: [1, 0, 0], top: [0, 1, 0], front: [0, 0, 1], rear: [0, 0, 1] };

// ---------------------------------------------------------------- state helpers
function spec(app, car) { return carOf(rigOf(app, car)).spec; }
function dimsOf(app, car) { return spec(app, car).dims; }
const imgCache = new Map(); // data URL → decoded <img> (blueprint crops and sheets)
async function imageOfUrl(url) {
  if (imgCache.has(url)) return imgCache.get(url);
  const im = await imageFrom(url);
  if (imgCache.size > 24) imgCache.clear();
  imgCache.set(url, im);
  return im;
}

function ensureRig(app, car, dims) {
  let rig = rigOf(app, car, false);
  if (!rig) {
    rig = app.sm.addMesh(rigMesh(dims), { name: `${car}_rig`, mat: { color: '#9aa0a6' }, props: { lines: { smooth: false, steps: 8 }, noExport: true, car: { car, role: 'rig', spec: { version: 1, dims, views: {}, lines: [], loft: {}, panels: null } } }, locked: true, collection: collectionFor(app, car) });
  } else {
    carOf(rig).spec.dims = dims;
    rig.userData.vf.editMesh = rigMesh(dims);
    app.sm.updateGeometry(rig);
  }
  return rig;
}

/** Quad for a view's blueprint: its picture corners mapped into car space on the view's plane. */
function planeMesh(view, v, w, h, d) {
  const corner = (u, vv) => { const a = v.a0 + u * v.ka, b = v.b0 + vv * v.kb; return viewPoint(view, a, b, d, 0); };
  const P = [corner(0, h), corner(w, h), corner(w, 0), corner(0, 0)];
  const m = new EditMesh(P, [[0, 1, 2, 3]], [[[0, 0], [1, 0], [1, 1], [0, 1]]]);
  return m;
}

function placeBlueprint(app, car, view, url, w, h, v, o = {}) {
  const d = dimsOf(app, car);
  let bp = findRole(app, car, 'blueprint', 'view', view);
  const mesh = planeMesh(view, v, w, h, d);
  if (bp) {
    bp.position.set(0, 0, 0); bp.rotation.set(0, 0, 0); bp.scale.set(1, 1, 1);
    bp.userData.vf.editMesh = mesh;
    app.sm.setMaterial(bp, { map: url });
    app.sm.updateGeometry(bp);
  } else {
    bp = app.sm.addMesh(mesh, { name: `${car}_bp_${view}`, mat: { name: `blueprint_${view}`, color: '#ffffff', map: url, opacity: o.opacity ?? 0.8, doubleSided: true, roughness: 1, metalness: 0 }, props: { noExport: true, car: { car, role: 'blueprint', view, fade: true } }, locked: true, collection: collectionFor(app, car) });
  }
  if (o.opacity != null) app.sm.setMaterial(bp, { opacity: Math.max(0.05, Math.min(1, +o.opacity)) });
  app.car.dirty = true;
  return bp;
}

async function viewImage(app, car, view) {
  const bp = findRole(app, car, 'blueprint', 'view', view);
  if (!bp?.userData.vf.mats[0]?.map) return null;
  return imageOfUrl(bp.userData.vf.mats[0].map);
}

/** Crop (if from a sheet), find the drawing, fit the mapping and (re)place the plane. */
async function setView(app, car, view, src, o = {}) {
  const S = spec(app, car), d = S.dims, prev = S.views[view] || {};
  const th = o.threshold ?? prev.threshold ?? 140;
  let canvas = src.canvas, rect = src.rect || null;
  const cm = carMask(pixels(canvas), { threshold: th });
  const box = cm?.box || null;
  const v = fitView(view, box, d, { fit: o.fit ?? prev.fit, nose: o.nose ?? prev.nose, axle_px: o.axle_px, scale: o.scale, origin_px: o.origin_px, offset: o.offset ?? prev.offset });
  const url = src.url || canvas.toDataURL('image/png');
  placeBlueprint(app, car, view, url, canvas.width, canvas.height, v, { opacity: o.opacity });
  S.views[view] = { rect, w: canvas.width, h: canvas.height, a0: v.a0, ka: v.ka, b0: v.b0, kb: v.kb, fit: v.fit, nose: v.nose, threshold: th, ...(o.offset ?? prev.offset ? { offset: o.offset ?? prev.offset } : {}), source: src.source || prev.source || 'file' };
  const scale = [1 / Math.abs(v.ka), 1 / Math.abs(v.kb)];
  const box3 = box && { box_px: box, box_m: [r4(Math.abs((box[2] - box[0] + 1) * v.ka)), r4(Math.abs((box[3] - box[1] + 1) * v.kb))] };
  return { view, rect, size_px: [canvas.width, canvas.height], px_per_m: scale.map((x) => +x.toFixed(2)), fit: v.fit, nose: v.nose, ...(box3 || { warning: 'no drawing found: lower threshold or check the crop' }) };
}

async function sheetImage(app, car) {
  const sh = findRole(app, car, 'sheet');
  return sh ? imageOfUrl(sh.userData.vf.mats[0].map) : null;
}

function storeSheet(app, car, url, w, h) {
  let sh = findRole(app, car, 'sheet');
  if (sh) app.sm.setMaterial(sh, { map: url });
  else {
    sh = app.sm.addMesh(new EditMesh([[0, 0, 0], [0.01, 0, 0], [0, 0, 0.01]], [[0, 1, 2]]), { name: `${car}_bp_sheet`, mat: { name: 'blueprint_sheet', map: url, color: '#ffffff' }, props: { noExport: true, car: { car, role: 'sheet', size: [w, h] } }, locked: true, visible: false, collection: collectionFor(app, car) });
  }
  carOf(sh).size = [w, h];
  return sh;
}

// ---------------------------------------------------------------- curves
async function extractCurves(app, car, o = {}) {
  const S = spec(app, car), d = S.dims, out = {}, tol = o.tolerance ?? 0.006;
  const views = o.views?.length ? o.views : VIEWS;
  for (const view of views) {
    const V = S.views[view];
    if (!V) continue;
    const img = await viewImage(app, car, view);
    if (!img) continue;
    const cm = carMask(pixels(img), { threshold: o.threshold ?? V.threshold ?? 140 });
    if (!cm) { out[view] = { error: 'no drawing found' }; continue; }
    const ol = readOutline(view, cm, V, d);
    const ds = o.despike ?? true, win = o.despike_window ?? 0.3;
    const put = (id, pts, spike) => { const p = simplify(spike && ds ? despike(pts, win) : pts, tol); writeCurve(app, car, id, p, d); out[id] = { points: p.length, from: view, range: [r4(p[0][0]), r4(p.at(-1)[0])] }; };
    if (view === 'side') { put('side_top', ol.top, false); if (ol.bottom.length >= 2) put('side_bottom', ol.bottom, false); }
    else if (view === 'top') put('plan_half', ol.half, true);
    else {
      // only where the body is: below the side bottom line it is tyres
      const sb = readCurves(app, car).side_bottom, yb = sb ? Math.min(...sb.map((q) => q[1])) : 0;
      put(view + '_half', ol.half.filter((q) => q[0] >= yb), true);
    }
  }
  return out;
}

/** Generic curves for a body style, scaled to the dimensions (a start when there is no blueprint). */
export function templateCurves(d, style = 'coupe') {
  const L = d.length, H = d.height, W2 = d.width / 2, z = (u) => -L / 2 + u * L;
  const S = {
    coupe: { top: [[0, .44], [.02, .52], [.1, .58], [.3, .66], [.36, .69], [.5, 1], [.66, 1], [.84, .72], [.97, .7], [1, .56]], fr: [[0, .86], [.15, .97], [.45, 1], [.62, .98], [.7, .86], [.88, .74], [1, .58]] },
    sedan: { top: [[0, .44], [.02, .52], [.1, .58], [.29, .66], [.35, .69], [.48, 1], [.7, 1], [.83, .73], [.97, .71], [1, .56]], fr: [[0, .86], [.15, .97], [.45, 1], [.6, .98], [.68, .86], [.88, .76], [1, .6]] },
    hatchback: { top: [[0, .45], [.02, .54], [.1, .6], [.3, .68], [.36, .71], [.5, 1], [.8, .98], [.93, .78], [.99, .66], [1, .55]], fr: [[0, .86], [.15, .97], [.45, 1], [.62, .98], [.7, .87], [.88, .76], [1, .62]] },
    suv: { top: [[0, .48], [.02, .6], [.1, .66], [.27, .73], [.33, .76], [.43, 1], [.92, 1], [.98, .9], [1, .62]], fr: [[0, .88], [.15, .97], [.45, 1], [.66, .98], [.72, .9], [.9, .82], [1, .7]] },
  }[style];
  if (!S) throw new Error('style: coupe | sedan | hatchback | suv');
  const gc = style === 'suv' ? 0.2 : 0.12;
  return {
    side_top: S.top.map(([u, h]) => [z(u), h * H]),
    side_bottom: [[z(0), gc + 0.14], [z(0.05), gc + 0.03], [z(0.18), gc], [z(0.82), gc], [z(0.95), gc + 0.04], [z(1), gc + 0.16]],
    plan_half: [[0, .8], [.03, .92], [.1, .98], [.5, 1], [.9, .98], [.97, .93], [1, .83]].map(([u, w]) => [z(u), w * W2]),
    front_half: S.fr.map(([h, w]) => [h * H, w * W2]),
    rear_half: S.fr.map(([h, w]) => [h * H, w * W2 * 0.99]),
  };
}

// ---------------------------------------------------------------- loft, panels
function removeParts(app, car, roles = ['body', 'panel', 'shell', 'wheel']) {
  for (const o of carObjects(app, car)) if (roles.includes(carOf(o).role)) app.sm.remove(o);
}

function addPart(app, car, name, mesh, role, mat, pivot = [0, 0, 0], extra = {}) {
  if (pivot.some((x) => x)) mesh.positions = mesh.positions.map((p) => [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]]);
  return app.sm.addMesh(mesh, { name: `${car}_${name}`, mat, position: pivot, props: { car: { car, role, ...extra } }, collection: collectionFor(app, car) });
}

const bodyMat = (S) => ({ name: 'car_paint', color: S.loft.color || COLORS.body, roughness: 0.35, metalness: 0.1 });

function doLoft(app, car, p = {}) {
  const S = spec(app, car), d = S.dims;
  const C = readCurves(app, car);
  const L = { ...S.loft };
  for (const k of ['stations', 'ring', 'spacing', 'arches', 'arch_clearance', 'arch_depth', 'arch_segments', 'shading', 'smooth_angle', 'color', 'wheels']) if (p[k] !== undefined) L[k] = p[k];
  S.loft = L;
  let lines = S.lines.slice(), extraZ = [];
  let pan = null;
  if (S.panels && p.panels !== false) {
    pan = panelSet(C, d, S.panels);
    lines = [...lines, ...pan.lines.filter((l) => !lines.some((x) => x.name === l.name))];
    const need = panelNeeds(pan.panels);
    extraZ = [...pan.stations, ...need.z];
    for (const l of need.lines) if (!lines.some((x) => x.view === 'side' && x.points.length === 2 && Math.abs(x.points[0][1] - l.points[0][1]) < 0.002 && x.points[0][1] === x.points[1][1])) lines.push(l);
  }
  const { mesh, info } = loftBody(C, d, { ...L, lines, extraZ });
  removeParts(app, car);
  const out = { body: null, panels: [], info: { ...info, open_edges: openEdges(mesh) } };
  if (pan) {
    const parts = splitPanels(mesh, pan.panels, lines);
    const gap = S.panels.gap ?? 0.006;
    const mats = { body: bodyMat(S), glass: { name: 'car_glass', color: S.panels.glass_color || COLORS.glass, opacity: 0.55, roughness: 0.05, metalness: 0.3 }, trim: { name: 'car_trim', color: COLORS.trim, roughness: 0.6 } };
    for (const part of parts) {
      shrinkBoundary(part.mesh, gap / 2);
      const def = part.def || {};
      const matKey = def.material && mats[def.material] ? def.material : 'body';
      const m = def.material && /^#/.test(def.material) ? { name: 'car_' + part.name, color: def.material } : mats[matKey];
      const pivot = def.hinge ? pivotFor(part.mesh, def.hinge) : [0, 0, 0];
      const o = addPart(app, car, part.name === 'body' ? 'body' : part.name, part.mesh, part.name === 'body' ? 'body' : 'panel', m, pivot.map(r4), { panel: part.name, ...(def.hinge ? { hinge: def.hinge } : {}) });
      out.panels.push({ name: o.name, faces: part.mesh.faceCount, pivot: pivot.map(r4), hinge: def.hinge || null });
    }
    if (S.panels.shell !== false) {
      // a dark inner copy so the panel gaps look into a dark body, not into nothing
      const sh = mesh.clone(); sh.sharp = null;
      insetAlongNormals(sh, Math.max(gap * 1.5, 0.008));
      addPart(app, car, 'shell', sh, 'shell', { name: 'car_shell', color: COLORS.shell, roughness: 0.9 });
    }
  } else {
    const o = addPart(app, car, 'body', mesh, 'body', bodyMat(S));
    out.body = o.name;
  }
  if (L.wheels) out.wheels = addWheels(app, car, d);
  app.car.dirty = true;
  return out;
}

function insetAlongNormals(m, dist) {
  const n = m.positions.map(() => [0, 0, 0]);
  const v = new (m.faceNormal(0).constructor)();
  m.faces.forEach((f, fi) => { m.faceNormal(fi, v); const a = m.faceArea(fi); for (const i of f) { n[i][0] += v.x * a; n[i][1] += v.y * a; n[i][2] += v.z * a; } });
  m.positions = m.positions.map((p, i) => { const l = Math.hypot(...n[i]) || 1; return [p[0] - (n[i][0] / l) * dist, p[1] - (n[i][1] / l) * dist, p[2] - (n[i][2] / l) * dist]; });
}

function addWheels(app, car, d) {
  const names = [];
  const xw = d.width / 2 - d.wheel_width / 2 - 0.04;
  for (const [tag, z] of [['F', d.front_axle_z], ['R', d.rear_axle_z]]) for (const [side, s] of [['L', -1], ['R', 1]]) {
    const m = cylinder(d.wheel_radius, d.wheel_width, 14);
    m.positions = m.positions.map(([x, y, zz]) => [y, -x, zz]); // axis Y → X
    m.smooth = false;
    const o = app.sm.addMesh(m, { name: `${car}_wheel_${tag}${side}`, mat: { name: 'car_tyre', color: COLORS.wheel, roughness: 0.9 }, position: [s * xw, d.wheel_radius, z], props: { car: { car, role: 'wheel' } }, collection: collectionFor(app, car) });
    names.push(o.name);
  }
  return names;
}

function panelSet(C, d, P) {
  const keys = carKeys(C, d, { ...(P.keys || {}), doors: P.doors });
  if (P.preset === 'custom') return { keys, lines: [], panels: P.custom || [], stations: [] };
  const std = standardPanels(C, d, keys);
  return { keys, lines: std.lines, panels: [...(P.custom || []), ...std.panels], stations: std.stations };
}

// ---------------------------------------------------------------- fit check
async function checkFit(app, car, p = {}) {
  const S = spec(app, car), d = S.dims, C = readCurves(app, car);
  const objs = carObjects(app, car).filter((o) => ['body', 'panel', 'shell'].includes(carOf(o).role) && o.visible);
  if (!objs.length) throw new Error('No body yet: run car_loft first.');
  const tris = worldTriangles(objs);
  const L = d.length, report = {}, pics = [];
  const skipZ = [d.front_axle_z, d.rear_axle_z].map((z) => [z - (d.wheel_radius + (S.loft.arch_clearance ?? 0.04)) * 1.1, z + (d.wheel_radius + (S.loft.arch_clearance ?? 0.04)) * 1.1]);
  for (const view of p.views?.length ? p.views : VIEWS) {
    const sil = silhouette(tris, view);
    if (!sil) continue;
    const meshOut = outlineOf(sil, view);
    let refOut = null, source = 'curves', bp = null;
    const V = S.views[view];
    if (V && p.against !== 'curves') {
      const img = await viewImage(app, car, view);
      const cm = img && carMask(pixels(img), { threshold: V.threshold ?? 140 });
      if (cm) {
        refOut = readOutline(view, cm, V, d); source = 'blueprint'; bp = { img, map: V };
        // the same clean-up as the curve extraction: no mirrors, and front/rear only where the body is (not the tyres)
        if (refOut.half && p.despike !== false) refOut.half = despike(refOut.half, p.despike_window ?? 0.3);
        if ((view === 'front' || view === 'rear') && C.side_bottom) { const yb = Math.min(...C.side_bottom.map((q) => q[1])); refOut.half = refOut.half.filter((q) => q[0] >= yb); }
      }
    }
    if (!refOut) {
      if (view === 'side' && C.side_top) refOut = { top: C.side_top, bottom: C.side_bottom };
      else if (view === 'top' && C.plan_half) refOut = { half: C.plan_half };
      else if (C[view + '_half']) refOut = { half: C[view + '_half'] };
    }
    if (!refOut) continue;
    const r = { against: source };
    let worst = null;
    const track = (res, name, pt) => { if (res && (!worst || res.max > worst.max)) worst = { max: res.max, name, pt }; };
    const archTop = d.wheel_radius * 2 + (S.loft.arch_clearance ?? 0.04) + 0.03;
    const skip = view === 'side' ? (q) => q[1] < archTop && skipZ.some(([u, w]) => q[0] > u && q[0] < w) : null;
    if (view === 'side') {
      const ref = closedOutline(refOut, 'side'), mesh = closedOutline(meshOut, 'side');
      r.top = compareOutlines(ref, mesh, { part: 'top', skip });
      r.bottom = compareOutlines(ref, mesh, { part: 'bottom', skip });
      track(r.top, 'top', r.top?.at);
      track(r.bottom, 'bottom', r.bottom?.at);
    } else {
      r.half = compareOutlines(closedOutline(refOut, 'half'), closedOutline(meshOut, 'half'), {});
      if (r.half && view !== 'top' && r.half.at) r.half.at = [r.half.at[1], r.half.at[0]]; // report as [half width, y]
      if (r.half) track(r.half, 'half', r.half.at);
    }
    const parts = Object.values(r).filter((x) => x && typeof x === 'object');
    r.max_m = r4(Math.max(0, ...parts.map((x) => x.max)));
    r.mean_m = r4(parts.reduce((s, x) => s + x.mean, 0) / (parts.length || 1));
    r.max_pct = +((r.max_m / L) * 100).toFixed(2);
    r.mean_pct = +((r.mean_m / L) * 100).toFixed(2);
    if (worst) r.worst = { line: worst.name, at: worst.pt?.map(r4) };
    report[view] = r;
    if (p.images !== 'none' && p.images !== false) {
      const pad = 0.15, amin = sil.a0 - pad, amax = sil.a0 + sil.na * sil.res + pad, bmin = sil.b0 - pad, bmax = sil.b0 + sil.nb * sil.res + pad;
      const bounds = view === 'top' ? [amin, amax, -(d.width / 2 + 0.25), d.width / 2 + 0.25] : view === 'side' ? [amin, amax, Math.min(-0.05, bmin), bmax] : [Math.min(amin, -(d.width / 2 + 0.25)), Math.max(amax, d.width / 2 + 0.25), Math.min(-0.05, bmin), bmax];
      const ppm = (p.width || 900) / (view === 'side' || view === 'top' ? d.length + 0.5 : (d.width + 0.5) * 2.1);
      const canvas = overlayImage(view, { tris, sil, meshOut, refOut, bp, bounds, worst: worst?.pt, ppm, label: `${view}: max ${(r.max_m * 1000).toFixed(0)} mm (${r.max_pct}% of L), mean ${(r.mean_m * 1000).toFixed(0)} mm · cyan = ${source}, red = mesh` });
      pics.push({ view, canvas, wide: view === 'side' || view === 'top' });
    }
  }
  const views = Object.values(report);
  const overall = { max_m: r4(Math.max(0, ...views.map((v) => v.max_m))), mean_m: r4(views.reduce((s, v) => s + v.mean_m, 0) / (views.length || 1)) };
  overall.max_pct = +((overall.max_m / L) * 100).toFixed(2);
  overall.mean_pct = +((overall.mean_m / L) * 100).toFixed(2);
  overall.verdict = overall.max_pct <= 1 && overall.mean_pct <= 0.3 ? 'good' : overall.max_pct <= 2.5 ? 'fair: look at the worst spots' : 'poor: fix curves or blueprint scale';
  S.lastFit = { at: Date.now(), overall };
  const res = { car, length_m: L, overall, views: report, note: 'Errors are distances between the mesh outline and the reference outline in the view, in metres (both ways: the worst of reference→mesh and mesh→reference); worst_signed > 0 = mesh sticks out, < 0 = mesh falls short. The side bottom line skips the wheel arches. worst.at is the [a, b] spot in the view (side: z, y · top: z, half width · front/rear: half width, y).' };
  if (pics.length && p.images !== 'none' && p.images !== false) {
    const files = [];
    if (p.save_dir && app.native?.writeFile) {
      for (const pc of pics) { const f = `${p.save_dir.replace(/[\\/]+$/, '')}/${car}_fit_${pc.view}.png`; await app.native.writeFile(f, pc.canvas.toDataURL('image/png').split(',')[1], 'base64'); files.push(f); }
      res.files = files;
    }
    const sheet = sheetOf(pics);
    const url = sheet.toDataURL('image/png');
    res.mimeType = 'image/png';
    res.base64 = url.split(',')[1];
  }
  return res;
}

// ---------------------------------------------------------------- the module
const CURVE_IDS = Object.keys(CURVES).join(' | ');

export default {
  id: 'car',
  name: 'Car Body',
  menuLabel: 'Car',

  init(app) {
    app.car = { dirty: true, list: [], panelOpen: false };
    const R = (c) => app.commands.register(c);
    const need = (p) => carName(app, p.car);

    R({
      name: 'car_setup',
      description: 'Start (or resize) a car for the car-body tools. Car space: metres, Y up, front = -Z, +X = the car\'s right, ground at y=0, z=0 halfway along the length. Give the real dimensions: length, width (body, no mirrors), height, wheelbase, front_overhang (nose to front axle; or rear_overhang, or front_axle_z), wheel_radius (tyre radius), wheel_width. Creates <car>_rig (wire guide box with axles/wheels, not exported) in collection "Car: <car>". Changing dimensions later moves the blueprint planes and curves with them; re-run car_blueprint_set_view to refit pictures.',
      params: { car: 'string? (default "Car")', length: 'number m', width: 'number m', height: 'number m', wheelbase: 'number m', front_overhang: 'number? m', rear_overhang: 'number? m', front_axle_z: 'number?', wheel_radius: 'number? m (default 0.32)', wheel_width: 'number? m (default 0.22)' },
      run: (a, p) => {
        const car = p.car || (carNames(a).length === 1 ? carNames(a)[0] : 'Car');
        const old = rigOf(a, car, false);
        const oldDims = old ? carOf(old).spec.dims : null;
        const d = normDims(p, oldDims || DEFAULT_DIMS);
        const C = old ? readCurves(a, car) : null;
        ensureRig(a, car, d);
        if (C) for (const [id, pts] of Object.entries(C)) writeCurve(a, car, id, pts, d);
        const S = spec(a, car);
        for (const [view, V] of Object.entries(S.views)) { const bp = findRole(a, car, 'blueprint', 'view', view); if (bp) { bp.userData.vf.editMesh = planeMesh(view, V, V.w, V.h, d); a.sm.updateGeometry(bp); } }
        a.commit('Car setup');
        a.car.dirty = true; a.events.emit('extensions');
        return { car, dims: d, axes: 'Y up, front -Z, +X right, ground y=0, z=0 mid-length', planes: planes(d) };
      },
    });

    R({
      name: 'car_blueprint_load',
      description: 'Load blueprint pictures (line art, dark lines on light background) as reference planes for a car (run car_setup first, or pass the dimensions here). Either one sheet with several views (view "sheet", default): the drawings are found automatically and guessed as side/top/front/rear by shape, or give views {side:[x,y,w,h], top:[…], front:[…], rear:[…]} crop rects in sheet pixels (omit a view to skip it); or one picture per call with view side|top|front|rear. Each view is scaled from the real dimensions (fit bbox: the drawing\'s bounding box = length × height for side, length for top, height for front/rear; labels and dimension lines apart from the drawing are ignored). nose: "left"|"right" = which way the car points in the side/top pictures (default left). Planes are locked, not exported, saved with the project, and fade out unless you look along their view (side from +X, top from above, front from -Z, rear from +Z). Returns per view crop, pixels per metre, drawing box (check box_m against the real size) and the blobs found on the sheet.',
      params: { car: 'string?', path: 'string? image file', data_url: 'string? data:image/… instead of path', view: '"sheet"|"side"|"top"|"front"|"rear"? (default sheet)', views: '{side?: [x,y,w,h], top?, front?, rear?}? crop rects on the sheet (default: detected)', nose: '"left"|"right"? side/top (default left)', threshold: 'number? 0-255 darkness of lines (default 140)', opacity: 'number? 0-1 (default 0.8)', dimensions: '{length,width,height,wheelbase,front_overhang,wheel_radius,wheel_width}? same as car_setup' },
      run: async (a, p) => {
        let car = p.car || (carNames(a).length === 1 ? carNames(a)[0] : 'Car');
        if (p.dimensions || !rigOf(a, car, false)) {
          if (!p.dimensions && !rigOf(a, car, false)) throw new Error('Give the car\'s dimensions first: car_setup {length, width, height, wheelbase, front_overhang, wheel_radius} (or dimensions here).');
          ensureRig(a, car, normDims(p.dimensions, rigOf(a, car, false) ? dimsOf(a, car) : DEFAULT_DIMS));
        }
        const src = p.data_url || p.path;
        if (!src) throw new Error('path or data_url is required');
        const img = await loadImage(a, src);
        const view = p.view || 'sheet', out = { car, views: {} };
        const opts = { nose: p.nose, threshold: p.threshold, opacity: p.opacity };
        if (view !== 'sheet') {
          if (!VIEWS.includes(view)) throw new Error('view: sheet | ' + VIEWS.join(' | '));
          const W = img.naturalWidth, H = img.naturalHeight, c = cropCanvas(img, [0, 0, W, H]);
          out.views[view] = await setView(a, car, view, { canvas: c, source: 'file' }, opts);
        } else {
          const W = img.naturalWidth, H = img.naturalHeight;
          const det = detectViews(img, dimsOf(a, car), { threshold: p.threshold ?? 140 });
          out.sheet = { size: [W, H], blobs: det.blobs, guess: det.guess };
          const sheetUrl = img.src.startsWith('data:') ? img.src : cropCanvas(img, [0, 0, W, H]).toDataURL('image/png');
          storeSheet(a, car, sheetUrl, W, H);
          const rects = p.views && typeof p.views === 'object' ? p.views : det.guess;
          for (const v of VIEWS) {
            const r = rects[v];
            if (!r) continue;
            const rect = Array.isArray(r) ? r : r.rect;
            out.views[v] = await setView(a, car, v, { canvas: cropCanvas(img, rect), rect: rect.map(Math.round), source: 'sheet' }, { ...opts, ...(Array.isArray(r) ? {} : r) });
          }
          if (!Object.keys(out.views).length) out.warning = 'No views found: pass views {side:[x,y,w,h], …}.';
        }
        a.commit('Load blueprint');
        a.car.panelOpen = true; a.events.emit('extensions');
        return out;
      },
    });

    R({
      name: 'car_blueprint_set_view',
      description: 'Adjust one blueprint view: rect [x,y,w,h] re-crops it from the loaded sheet, path loads a new picture for it, nose "left"|"right" flips which way the car points (side/top), fit "bbox" (default) | "axles" (side only: axle_px [[u,v] front wheel centre, [u,v] rear wheel centre] in the cropped view\'s pixels: scale from the wheelbase) | "manual" (scale px per metre + origin_px [u,v] = pixel of car a=0,b=0, i.e. side: z=0 on the ground; front/rear: centre line on the ground; top: z=0 on the centre line). offset [da, db] metres shifts it (side: [dz, dy], top: [dz, dx], front/rear: [dx, dy]). Also opacity 0-1, visible, locked, fade (fade out when not looking along the view), threshold, remove.',
      params: { car: 'string?', view: '"side"|"top"|"front"|"rear"', rect: '[x,y,w,h]?', path: 'string?', nose: '"left"|"right"?', fit: '"bbox"|"axles"|"manual"?', axle_px: '[[u,v],[u,v]]?', scale: 'number? px per metre', origin_px: '[u,v]?', offset: '[da,db]? metres', threshold: 'number?', opacity: 'number?', visible: 'bool?', locked: 'bool?', fade: 'bool?', remove: 'bool?' },
      run: async (a, p) => {
        const car = need(p), S = spec(a, car), view = p.view;
        if (!VIEWS.includes(view)) throw new Error('view: ' + VIEWS.join(' | '));
        let bp = findRole(a, car, 'blueprint', 'view', view);
        if (p.remove) { if (bp) a.sm.remove(bp); delete S.views[view]; a.commit('Remove blueprint view'); a.car.dirty = true; return { removed: view }; }
        let res = null;
        const refit = ['rect', 'path', 'nose', 'fit', 'axle_px', 'scale', 'origin_px', 'offset', 'threshold'].some((k) => p[k] !== undefined);
        if (refit) {
          let src;
          if (p.path) { const img = await loadImage(a, p.path); src = { canvas: cropCanvas(img, [0, 0, img.naturalWidth, img.naturalHeight]), source: 'file' }; }
          else if (p.rect) { const sh = await sheetImage(a, car); if (!sh) throw new Error('No sheet loaded for this car: load one with car_blueprint_load view "sheet", or give path.'); src = { canvas: cropCanvas(sh, p.rect), rect: p.rect.map(Math.round), source: 'sheet' }; }
          else { const img = await viewImage(a, car, view); if (!img) throw new Error(`No ${view} blueprint yet.`); src = { canvas: cropCanvas(img, [0, 0, img.naturalWidth, img.naturalHeight]), rect: S.views[view]?.rect, url: bp.userData.vf.mats[0].map }; }
          res = await setView(a, car, view, src, p);
          bp = findRole(a, car, 'blueprint', 'view', view);
        }
        if (!bp) throw new Error(`No ${view} blueprint yet.`);
        if (p.opacity != null) a.sm.setMaterial(bp, { opacity: Math.max(0.05, Math.min(1, +p.opacity)) });
        if (p.visible != null) bp.visible = !!p.visible;
        if (p.locked != null) bp.userData.vf.locked = !!p.locked;
        if (p.fade != null) carOf(bp).fade = !!p.fade;
        a.commit('Blueprint view');
        a.car.dirty = true; a.viewport.requestRender(); a.events.emit('extensions');
        return res || { view, opacity: bp.userData.vf.mats[0].opacity, visible: bp.visible, locked: bp.userData.vf.locked, fade: carOf(bp).fade };
      },
    });

    R({
      name: 'car_curves_extract',
      description: `Make the silhouette curves from the blueprints: threshold → the car's own drawing → outermost pixel per column/row → simplified to control points (tolerance metres, default 0.006). Curves: side_top and side_bottom (side view, [z, y]; the bottom line skips the wheels), plan_half (top view, [z, half width]), front_half / rear_half (front/rear view, [y, half width]). despike (default true) bridges narrow outward bumps such as mirrors in the widths (bumps shorter than despike_window, default 0.3 m). Or template "coupe"|"sedan"|"hatchback"|"suv" makes generic curves from the dimensions alone (no blueprint needed). Replaces the curves of the views done. Curves are line objects named <car>_curve_<id> lying on the blueprint planes: drag their points in Edit mode or use car_curve_set to correct them.`,
      params: { car: 'string?', views: 'string[]? (default all loaded)', tolerance: 'number? m', threshold: 'number?', despike: 'bool?', despike_window: 'number? m: bumps shorter than this are removed (default 0.3)', template: '"coupe"|"sedan"|"hatchback"|"suv"?' },
      run: async (a, p) => {
        const car = need(p);
        let out;
        if (p.template) {
          const d = dimsOf(a, car), T = templateCurves(d, p.template);
          out = {};
          for (const [id, pts] of Object.entries(T)) { writeCurve(a, car, id, pts, d); out[id] = { points: pts.length, from: 'template ' + p.template }; }
        } else {
          if (!Object.keys(spec(a, car).views).length) throw new Error('No blueprints for this car: car_blueprint_load first, or use template.');
          out = await extractCurves(a, car, p);
        }
        a.commit('Car curves');
        a.car.dirty = true; a.events.emit('extensions');
        return { car, curves: out };
      },
    });

    R({
      name: 'car_curve_get',
      description: `The car's silhouette curves as point lists (car space metres): ${CURVE_IDS}. side_*: [z, y]; plan_half: [z, half width]; front_half / rear_half: [y, half width].`,
      params: { car: 'string?', curve: 'string? (default all)' },
      run: (a, p) => {
        const car = need(p), C = readCurves(a, car);
        if (p.curve) { if (!C[p.curve]) throw new Error(`No ${p.curve} curve (curves: ${Object.keys(C).join(', ') || 'none'})`); return { car, [p.curve]: C[p.curve].map((q) => q.map(r4)) }; }
        return { car, curves: Object.fromEntries(Object.entries(C).map(([k, v]) => [k, v.map((q) => q.map(r4))])) };
      },
    });

    R({
      name: 'car_curve_set',
      description: `Set or correct one silhouette curve (${CURVE_IDS}). points [[a, b], …] replaces it (side_*: [z, y]; plan_half: [z, half width]; front_half/rear_half: [y, half width]; any order, sorted by a). adjust [{at, value, radius?}] moves the curve locally to pass through (at, value) with a smooth falloff over radius metres (default 0.15; a point is added at 'at' if needed), e.g. lower the roof at z=0.4 to 1.36. scale multiplies every value, offset adds to every value, shift adds to every a. remove_range [a0, a1] deletes points in that range. Re-run car_loft afterwards.`,
      params: { car: 'string?', curve: 'string', points: '[[a,b],…]?', adjust: '[{at, value, radius?}]?', scale: 'number?', offset: 'number?', shift: 'number?', remove_range: '[a0,a1]?' },
      run: (a, p) => {
        const car = need(p), d = dimsOf(a, car);
        if (!CURVES[p.curve]) throw new Error('curve: ' + CURVE_IDS);
        let pts = p.points ? p.points.map((q) => [+q[0], +q[1]]) : (readCurves(a, car)[p.curve] || []);
        if (!pts.length) throw new Error(`No ${p.curve} curve yet: give points.`);
        if (p.remove_range) pts = pts.filter(([x]) => x < p.remove_range[0] || x > p.remove_range[1]);
        if (p.shift) pts = pts.map(([x, y]) => [x + +p.shift, y]);
        if (p.scale != null) pts = pts.map(([x, y]) => [x, y * +p.scale]);
        if (p.offset) pts = pts.map(([x, y]) => [x, y + +p.offset]);
        for (const ad of p.adjust || []) {
          const r = ad.radius ?? 0.15, A = +ad.at, delta = +ad.value - at(pts, A);
          pts = pts.map(([x, y]) => { const t = Math.abs(x - A) / r; return t >= 1 ? [x, y] : [x, y + delta * 0.5 * (1 + Math.cos(Math.PI * t))]; });
          if (!pts.some(([x]) => Math.abs(x - A) < 0.005)) pts.push([A, +ad.value]);
          pts.sort((u, v) => u[0] - v[0]);
        }
        writeCurve(a, car, p.curve, pts, d);
        a.commit('Car curve');
        a.car.dirty = true;
        return { car, curve: p.curve, points: readCurves(a, car)[p.curve].map((q) => q.map(r4)) };
      },
    });

    R({
      name: 'car_loft',
      description: 'Build the car body from the curves: one closed, watertight, mirror-symmetric low-poly mesh <car>_body (flat-shaded quads). stations = cross sections along the length (default 22; 14-18 very low poly, 30+ smoother), ring = points on each half section including the two centre points (default 12; a full ring has 2·ring-2 vertices), spacing "adaptive" (default: stations and rows go where they cut the outline error most) | "uniform". arches (default true) cuts wheel arches: radius = wheel_radius + arch_clearance (default 0.04), depth arch_depth (default wheel_width + 0.06) in from the side, arch_segments (default 14). wheels true adds 4 simple tyres <car>_wheel_FL/FR/RL/RR (pivot at the hub). shading "flat" (default) | "smooth" (smooth with character lines kept sharp). color = paint. Character lines (car_character_line) become rows of edges; if panels were cut (car_cut_panels) they are cut again. Settings are remembered for the next loft. Replaces the previous body, panels and wheels.',
      params: { car: 'string?', stations: 'number?', ring: 'number?', spacing: '"adaptive"|"uniform"?', arches: 'bool?', arch_clearance: 'number? m', arch_depth: 'number? m', arch_segments: 'number?', wheels: 'bool?', shading: '"flat"|"smooth"?', smooth_angle: 'number? degrees', color: '#hex?', panels: 'bool? false = loft without cutting panels this time' },
      run: (a, p) => {
        const car = need(p);
        const r = doLoft(a, car, p);
        a.commit('Car loft');
        a.events.emit('extensions');
        return { car, ...r };
      },
    });

    R({
      name: 'car_character_line',
      description: 'Add, replace or remove a character line (crease) that the loft keeps as a hard edge: one row of vertices is pulled onto the line on every station it spans, both sides, and its edges are marked sharp. view "side": points [[z, y]] = a height along the length (shoulder line, belt line, sill); view "top": points [[z, half width]] = the edge of the hood/trunk lid seen from above. The line only affects stations between its first and last z. sharp false = just a row of edges (for a cut). Re-lofts the body if there is one (reloft false to skip). remove true deletes it by name.',
      params: { car: 'string?', name: 'string', view: '"side"|"top"?', points: '[[z, value],…]?', sharp: 'bool? (default true)', remove: 'bool?', reloft: 'bool?' },
      run: (a, p) => {
        const car = need(p), S = spec(a, car);
        if (!p.name) throw new Error('name is required');
        S.lines = S.lines.filter((l) => l.name !== p.name);
        if (!p.remove) {
          if (!(p.points?.length >= 2)) throw new Error('points [[z, value], …] (at least 2) are required');
          if (p.view && !['side', 'top'].includes(p.view)) throw new Error('view: side | top');
          S.lines.push({ name: p.name, view: p.view || 'side', points: p.points.map((q) => [+q[0], +q[1]]).sort((u, v) => u[0] - v[0]), sharp: p.sharp !== false });
        }
        let loft = null;
        if (p.reloft !== false && findRole(a, car, 'body')) loft = doLoft(a, car, {});
        a.commit(p.remove ? 'Remove character line' : 'Character line');
        a.events.emit('extensions');
        return { car, lines: S.lines.map((l) => ({ name: l.name, view: l.view, points: l.points.length, sharp: l.sharp })), ...(loft ? { loft: loft.info.lines } : {}) };
      },
    });

    R({
      name: 'car_cut_panels',
      description: 'Cut the body into named panels with a small gap (separate objects, car-space coordinates): preset "standard" (default) makes windshield, rear_window, side_window_L/R (glass), roof, hood, trunk, bumper_front, bumper_rear, door_L/R (doors 2) or door_front_L/R + door_rear_L/R (doors 4), fender_front_L/R, quarter_rear_L/R and body (sills, floor, arch linings). The cut lines come from the curves (keys returned: belt_y, hood_end_z = windscreen base, roof_start_z, roof_end_z, trunk_start_z, bumper_front_z/bumper_rear_z, bumper_front_y/bumper_rear_y, sill_y, door_front_z, door_rear_z, b_pillar_z, hood_edge = hood edge as fraction of half width, rail_angle = the roof rail where the greenhouse gets steeper than this many degrees, default 40); override any of them in keys. The loft is redone with stations and rows on every cut so cuts follow edges. Pivots: doors at the front (hinge) edge, hood at its rear edge, trunk at its front edge, others centred. custom: extra panels tried before the standard ones (or the only ones with preset "custom"): [{name, z:[z0,z1], y:[y0,y1], x:[|x|0,|x|1], facing:["side"|"top"|"bottom"|"front"|"rear"], mirror (makes _L/_R), side "L"|"R", inside: character line name (top view), material "body"|"glass"|"trim"|#hex, hinge "front"|"rear"|"front_top"|"center"|[x,y,z]}]. gap metres (default 0.006). shell (default true) adds <car>_shell, a dark inner body seen through the gaps. preset "none" removes the panels again (one body).',
      params: { car: 'string?', preset: '"standard"|"custom"|"none"?', doors: '2|4?', keys: 'object? overrides', custom: 'object[]?', gap: 'number? m', shell: 'bool?', glass_color: '#hex?' },
      run: (a, p) => {
        const car = need(p), S = spec(a, car);
        if (p.preset === 'none') S.panels = null;
        else {
          const prev = S.panels || {};
          S.panels = { preset: p.preset || prev.preset || 'standard', doors: p.doors ?? prev.doors ?? 2, keys: p.keys ?? prev.keys ?? {}, custom: p.custom ?? prev.custom ?? [], gap: p.gap ?? prev.gap ?? 0.006, shell: p.shell ?? prev.shell ?? true, ...(p.glass_color || prev.glass_color ? { glass_color: p.glass_color || prev.glass_color } : {}) };
        }
        const r = doLoft(a, car, {});
        a.commit(S.panels ? 'Cut panels' : 'Remove panels');
        a.events.emit('extensions');
        const keys = S.panels ? panelSet(readCurves(a, car), S.dims, S.panels).keys : null;
        return { car, keys, ...r };
      },
    });

    R({
      name: 'car_check_fit',
      description: 'Measure how well the body (and panels) matches the blueprints: each orthographic view of the mesh is compared with the blueprint\'s outline (or with the curves where there is no blueprint, or always with against "curves"). Returns per view the max and mean outline error in metres and as % of the length (side: top and bottom lines, the bottom skipping the wheel arches; top: half width; front/rear: half width per height), where the worst spot is, the overall max/mean and a verdict (good ≤1 % max and ≤0.3 % mean). Also returns one picture: every view overlaid on its blueprint (cyan = reference outline, red = mesh outline, yellow ring = worst spot) unless images "none"; save_dir also writes one PNG per view there. Use it after every loft and fix the curves at the worst spots (car_curve_set adjust).',
      params: { car: 'string?', views: 'string[]?', against: '"blueprint"|"curves"?', images: '"sheet"|"none"?', width: 'number? picture width px (default 900)', save_dir: 'string? folder for PNGs' },
      run: async (a, p) => checkFit(a, need(p), p),
    });

    R({
      name: 'car_info',
      description: 'Everything about a car: dimensions, axle positions, loaded blueprint views (crop, fit, pixels per metre), curves (point counts and ranges), character lines, loft settings, panels and the parts made, and the last fit result. No car given: lists the cars in the scene.',
      params: { car: 'string?' },
      run: (a, p) => {
        const names = carNames(a);
        if (!p.car && names.length !== 1) return { cars: names };
        const car = need(p), S = spec(a, car), C = readCurves(a, car);
        return {
          car, dims: S.dims, axes: 'metres, Y up, front -Z, +X = right, ground y=0, z=0 mid-length',
          views: Object.fromEntries(Object.entries(S.views).map(([k, v]) => [k, { rect: v.rect, size_px: [v.w, v.h], px_per_m: [+(1 / Math.abs(v.ka)).toFixed(2), +(1 / Math.abs(v.kb)).toFixed(2)], fit: v.fit, nose: v.nose, source: v.source }])),
          curves: Object.fromEntries(Object.entries(C).map(([k, v]) => [k, { points: v.length, range: [r4(v[0][0]), r4(v.at(-1)[0])] }])),
          lines: S.lines, loft: S.loft, panels: S.panels, last_fit: S.lastFit || null,
          objects: carObjects(a, car).map((o) => ({ name: o.name, role: carOf(o).role, ...(carOf(o).panel ? { panel: carOf(o).panel } : {}) })),
        };
      },
    });

    // blueprint planes fade out unless the camera looks along their view
    app.sm.on('objects', () => { app.car.dirty = true; });
    app.events.on('beforeRender', () => fadePlanes(app));
  },

  menu(app) {
    const run = async (name, params = {}, ok) => { try { const r = await app.commands.run(name, params); if (ok) ok(r); app.events.emit('extensions'); app.ui.renderProperties?.(); return r; } catch (e) { app.toast(e.message, 'error', 7000); } };
    const pick = async (title) => (await app.native.openDialog({ title, filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] }))?.[0];
    const cur = () => { try { return carName(app, null); } catch { return null; } };
    return [
      { label: 'New Car…', tip: 'Start a car: enter its real length, width, height, wheelbase, front overhang and wheel size.', action: () => newCarDialog(app) },
      { label: 'Load Blueprint Sheet…', tip: 'Load one picture with several views of the car (side, top, front, rear). The views are found and scaled automatically.', action: async () => { if (!cur()) return newCarDialog(app); const f = await pick('Blueprint sheet'); if (f) run('car_blueprint_load', { car: cur(), path: f, view: 'sheet' }, (r) => app.toast(`Blueprint views: ${Object.keys(r.views).join(', ') || 'none found'}`, 'ok')); } },
      { label: 'Load View Image', tip: 'Load a separate picture for one view.', submenu: VIEWS.map((v) => ({ label: v[0].toUpperCase() + v.slice(1), action: async () => { if (!cur()) return newCarDialog(app); const f = await pick(v + ' view'); if (f) run('car_blueprint_load', { car: cur(), path: f, view: v }); } })) },
      { separator: true },
      { label: 'Extract Curves', tip: 'Trace the silhouette curves from the blueprints (top and bottom line, half widths).', action: () => run('car_curves_extract', { car: cur() }, (r) => app.toast('Curves: ' + Object.keys(r.curves).join(', '), 'ok')) },
      { label: 'Curve Template', tip: 'Generic curves for a body style, from the dimensions alone.', submenu: ['coupe', 'sedan', 'hatchback', 'suv'].map((s) => ({ label: s[0].toUpperCase() + s.slice(1), action: () => run('car_curves_extract', { car: cur(), template: s }) })) },
      { label: 'Loft Body', tip: 'Build the low-poly body from the curves (closed, symmetric, with wheel arches).', action: () => run('car_loft', { car: cur() }, (r) => app.toast(`Body: ${r.info.tris} triangles, ${r.info.stations} stations`, 'ok')) },
      { label: 'Cut Panels', tip: 'Cut the body into hood, doors, fenders, bumpers, trunk, roof and glass with a small gap.', action: () => run('car_cut_panels', { car: cur() }, (r) => app.toast(`${r.panels.length} panels`, 'ok')) },
      { label: 'Check Fit…', tip: 'Compare the body with the blueprints: error per view and an overlay picture.', action: () => fitDialog(app, cur()) },
      { separator: true },
      { label: 'Car Panel', tip: 'Show the Car tab in Properties: views, dimensions, curves, loft and panel settings.', action: () => { app.car.panelOpen = true; app.ui.propTab = 'ext:car'; app.events.emit('extensions'); app.ui.renderProperties?.(); } },
    ];
  },

  panel: {
    title: 'Car',
    show: (app) => app.car?.panelOpen || carNames(app).length > 0,
    render: (app, body) => renderPanel(app, body),
  },
};

function fadePlanes(app) {
  if (app.car.dirty) { app.car.list = app.sm.objects.filter((o) => carOf(o)?.role === 'blueprint'); app.car.dirty = false; }
  if (!app.car.list.length) return;
  const f = app.viewport.fly.forward();
  for (const o of app.car.list) {
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const base = o.userData.vf.mats[0]?.opacity ?? 0.8, info = carOf(o);
    if (!info) continue;
    const ax = AXIS[info.view], dot = Math.abs(f.x * ax[0] + f.y * ax[1] + f.z * ax[2]);
    const k = info.fade === false ? 1 : Math.min(1, Math.max(0, (dot - 0.55) / 0.3));
    for (const m of mats) { if (!m) continue; m.transparent = true; m.depthWrite = false; m.opacity = base * k; m.visible = k > 0.02; }
  }
}

// ---------------------------------------------------------------- UI
function numIn(v, step = 0.01) { return el('input', { type: 'number', step: String(step), value: String(v ?? ''), style: 'width:70px' }); }

function newCarDialog(app) {
  const d = DEFAULT_DIMS, ins = {};
  const name = el('input', { type: 'text', value: carNames(app).includes('Car') ? 'Car' + (carNames(app).length + 1) : 'Car', style: 'width:140px' });
  const rows = [['length', 'Length (m)'], ['width', 'Width (m, no mirrors)'], ['height', 'Height (m)'], ['wheelbase', 'Wheelbase (m)'], ['front_overhang', 'Front overhang (m)'], ['wheel_radius', 'Wheel radius (m)'], ['wheel_width', 'Wheel width (m)']]
    .map(([k, l]) => { ins[k] = numIn(d[k]); return row(l, ins[k]); });
  app.ui.dialog({
    title: 'New car', body: el('div', {}, row('Car name', name), ...rows, el('div', { class: 'vf-hint', style: 'max-width:360px' }, 'Real dimensions in metres. Front overhang = nose to the front axle. Next: Car → Load Blueprint Sheet… (or Curve Template).')),
    buttons: [{ label: 'Cancel' }, { label: 'Create', primary: true, value: true }],
  }).then?.((v) => { if (!v) return; app.commands.run('car_setup', { car: name.value.trim() || 'Car', ...Object.fromEntries(Object.entries(ins).map(([k, i]) => [k, +i.value])) }).then(() => { app.car.panelOpen = true; app.ui.propTab = 'ext:car'; app.ui.renderProperties?.(); }).catch((e) => app.toast(e.message, 'error')); });
}

async function fitDialog(app, car) {
  if (!car) return app.toast('No car yet: Car → New Car…', 'error');
  try {
    const r = await app.commands.run('car_check_fit', { car });
    const tbl = el('table', { class: 'vf-table', style: 'border-collapse:collapse;margin:6px 0' },
      el('tr', {}, ...['View', 'Against', 'Max mm', 'Max %', 'Mean mm', 'Worst'].map((h) => el('th', { style: 'text-align:left;padding:2px 8px' }, h))),
      ...Object.entries(r.views).map(([v, x]) => el('tr', {}, ...[v, x.against, (x.max_m * 1000).toFixed(0), x.max_pct + '%', (x.mean_m * 1000).toFixed(0), x.worst ? `${x.worst.line} @ ${x.worst.at?.join(', ')}` : ''].map((c) => el('td', { style: 'padding:2px 8px' }, String(c))))));
    const img = r.base64 ? el('img', { src: 'data:image/png;base64,' + r.base64, style: 'max-width:min(900px,80vw);max-height:60vh;display:block;margin-top:6px' }) : null;
    app.ui.dialog({ title: `Fit: ${r.overall.verdict}`, body: el('div', {}, el('div', {}, `Overall max ${(r.overall.max_m * 1000).toFixed(0)} mm (${r.overall.max_pct}% of length), mean ${(r.overall.mean_m * 1000).toFixed(0)} mm (${r.overall.mean_pct}%).`), tbl, img, el('div', { class: 'vf-hint' }, 'Cyan = blueprint outline, red = mesh outline, yellow ring = worst spot. Fix curves there (drag points in Edit mode), then Loft Body again.')) });
  } catch (e) { app.toast(e.message, 'error', 7000); }
}

function renderPanel(app, body) {
  const names = carNames(app);
  if (!names.length) {
    body.append(section('Car', el('div', { class: 'vf-hint' }, 'Build a low-poly car body from blueprints: set the real dimensions, load the blueprint, extract the curves, loft, cut panels and check the fit.'), btn('New Car…', () => newCarDialog(app), 'primary')));
    return;
  }
  if (!names.includes(app.car.current)) app.car.current = names[0];
  const car = app.car.current, S = spec(app, car), d = S.dims, C = readCurves(app, car);
  const run = async (name, params = {}) => { try { const r = await app.commands.run(name, { car, ...params }); app.ui.renderProperties?.(); return r; } catch (e) { app.toast(e.message, 'error', 7000); } };
  // car
  const carSel = el('select', {}, ...names.map((n) => el('option', { value: n, selected: n === car }, n)));
  carSel.addEventListener('change', () => { app.car.current = carSel.value; app.ui.renderProperties(); });
  body.append(section('Car', row('Car', carSel), el('div', { class: 'vf-hint' }, 'Car space: metres, Y up, front −Z, +X = right side, ground y = 0.'), btn('New Car…', () => newCarDialog(app))));
  // dimensions
  const ins = {};
  const dimRows = [['length', 'Length'], ['width', 'Width'], ['height', 'Height'], ['wheelbase', 'Wheelbase'], ['front_overhang', 'Front overhang'], ['wheel_radius', 'Wheel radius'], ['wheel_width', 'Wheel width']].map(([k, l]) => { ins[k] = numIn(d[k]); return row(l, ins[k]); });
  body.append(section('Dimensions', ...dimRows, btn('Apply Dimensions', () => run('car_setup', Object.fromEntries(Object.entries(ins).map(([k, i]) => [k, +i.value]))))));
  // blueprints
  const bpRows = VIEWS.map((v) => {
    const bp = findRole(app, car, 'blueprint', 'view', v);
    if (!bp) return row(v[0].toUpperCase() + v.slice(1), el('span', { class: 'vf-hint' }, 'not loaded'));
    const op = el('input', { type: 'range', min: '0.05', max: '1', step: '0.05', value: String(bp.userData.vf.mats[0].opacity ?? 0.8), style: 'width:80px', 'data-tip': 'Opacity of this blueprint plane.' });
    op.addEventListener('change', () => run('car_blueprint_set_view', { view: v, opacity: +op.value }));
    const vis = el('input', { type: 'checkbox', checked: bp.visible, 'data-tip': 'Show this blueprint plane.' });
    vis.addEventListener('change', () => run('car_blueprint_set_view', { view: v, visible: vis.checked }));
    const lock = el('input', { type: 'checkbox', checked: bp.userData.vf.locked, 'data-tip': 'Lock the plane so it cannot be moved by accident.' });
    lock.addEventListener('change', () => run('car_blueprint_set_view', { view: v, locked: lock.checked }));
    const fade = el('input', { type: 'checkbox', checked: carOf(bp).fade !== false, 'data-tip': 'Fade the plane out unless you look along its view (it would block the other views).' });
    fade.addEventListener('change', () => run('car_blueprint_set_view', { view: v, fade: fade.checked }));
    const flip = (v === 'side' || v === 'top') ? btn('Flip', () => run('car_blueprint_set_view', { view: v, nose: (S.views[v]?.nose || 'left') === 'left' ? 'right' : 'left' })) : null;
    if (flip) flip.dataset.tip = 'The car points the other way in this picture (nose left ↔ right): re-fit it.';
    return row(v[0].toUpperCase() + v.slice(1), op, vis, el('span', { class: 'vf-hint' }, 'show'), lock, el('span', { class: 'vf-hint' }, 'lock'), fade, el('span', { class: 'vf-hint' }, 'fade'), flip);
  });
  const pick = async (title) => (await app.native.openDialog({ title, filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] }))?.[0];
  const viewSel = el('select', {}, el('option', { value: 'sheet' }, 'Sheet (all views)'), ...VIEWS.map((v) => el('option', { value: v }, v)));
  body.append(section('Blueprints', ...bpRows, row('Load as', viewSel), btn('Load Blueprint…', async () => { const f = await pick('Blueprint'); if (f) run('car_blueprint_load', { path: f, view: viewSel.value }); })));
  // curves
  const curveRows = Object.entries(CURVES).map(([id, c]) => {
    const o = findRole(app, car, 'curve', 'curve', id);
    const b = o ? btn('Edit', () => { app.sm.select([o]); app.setMode('edit'); }) : null;
    if (b) b.dataset.tip = 'Edit this curve: drag its points (G) on the blueprint, then Loft Body again.';
    return row(c.label, el('span', { class: 'vf-hint', 'data-tip': c.tip }, C[id] ? `${C[id].length} points` : 'none'), b);
  });
  const tpl = el('select', { 'data-tip': 'Generic curves for a body style (no blueprint needed).' }, ...['coupe', 'sedan', 'hatchback', 'suv'].map((s) => el('option', { value: s }, s)));
  body.append(section('Curves', ...curveRows, btn('Extract Curves', () => run('car_curves_extract')), row('Template', tpl, btn('Use', () => run('car_curves_extract', { template: tpl.value })))));
  // character lines
  const lineRows = S.lines.map((l) => row(l.name, el('span', { class: 'vf-hint' }, `${l.view}, ${l.points.length} pts${l.sharp ? ', sharp' : ''}`), btn('✕', () => run('car_character_line', { name: l.name, remove: true }))));
  body.append(section('Character Lines', ...lineRows, btn('Add Side Line…', async () => {
    const v = await app.ui.prompt('Side line: height y (m), from z, to z (e.g. 0.95, -1.2, 1.4)', '0.95, -1.2, 1.4');
    if (!v) return;
    const [y, z0, z1] = v.split(',').map(Number);
    if (![y, z0, z1].every(Number.isFinite)) return app.toast('Three numbers: y, z from, z to', 'error');
    run('car_character_line', { name: 'line_' + (S.lines.length + 1), view: 'side', points: [[z0, y], [z1, y]] });
  })));
  // loft
  const L = S.loft || {};
  const st = numIn(L.stations ?? 22, 1), rg = numIn(L.ring ?? 12, 1);
  const sp = el('select', {}, ...['adaptive', 'uniform'].map((s) => el('option', { value: s, selected: (L.spacing || 'adaptive') === s }, s)));
  const sh = el('select', {}, ...['flat', 'smooth'].map((s) => el('option', { value: s, selected: (L.shading || 'flat') === s }, s)));
  const ar = el('input', { type: 'checkbox', checked: L.arches !== false }), wh = el('input', { type: 'checkbox', checked: !!L.wheels });
  const col = el('input', { type: 'color', value: L.color || COLORS.body });
  body.append(section('Loft', row('Stations', st), row('Ring points', rg), row('Spacing', sp), row('Shading', sh), row('Wheel arches', ar), row('Wheels', wh), row('Paint', col),
    btn('Loft Body', () => run('car_loft', { stations: +st.value, ring: +rg.value, spacing: sp.value, shading: sh.value, arches: ar.checked, wheels: wh.checked, color: col.value }), 'primary')));
  // panels
  const P = S.panels || {};
  const dr = el('select', {}, el('option', { value: '2', selected: (P.doors ?? 2) === 2 }, '2 doors'), el('option', { value: '4', selected: P.doors === 4 }, '4 doors'));
  const gp = numIn(P.gap ?? 0.006, 0.001), shl = el('input', { type: 'checkbox', checked: P.shell !== false });
  body.append(section('Panels', row('Doors', dr), row('Panel gap', gp), row('Dark shell', shl), btn('Cut Panels', () => run('car_cut_panels', { doors: +dr.value, gap: +gp.value, shell: shl.checked })), S.panels ? btn('One Body', () => run('car_cut_panels', { preset: 'none' })) : null));
  // fit
  const lf = S.lastFit?.overall;
  body.append(section('Fit', lf ? el('div', { class: 'vf-hint' }, `Last check: max ${(lf.max_m * 1000).toFixed(0)} mm (${lf.max_pct}%), mean ${(lf.mean_m * 1000).toFixed(0)} mm: ${lf.verdict}`) : null, btn('Check Fit…', () => fitDialog(app, car))));
}
