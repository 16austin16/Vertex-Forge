// Car objects in the scene. Everything about one car is kept on its objects (so undo, save and tabs just work):
//   <car>_rig        guide wire box (L × W × H, axles, wheels); props.car.spec = dimensions, view mappings, loft
//                    settings, character lines and panels
//   <car>_bp_<view>  blueprint reference planes (textured, Skip export, locked), <car>_bp_sheet = the whole sheet (hidden)
//   <car>_curve_<id> silhouette curves: line objects lying on their blueprint plane (Skip export); edit them like any line
//   <car>_body, panels, wheels: the meshes the loft and the panel cut make
// Every one has props.car = { car: name, role: 'rig' | 'blueprint' | 'sheet' | 'curve' | 'body' | 'panel' | 'shell' | 'wheel', ... }.
import { EditMesh } from '../core/EditMesh.js';
import { at } from './blueprint.js';

export const CURVES = {
  side_top: { view: 'side', label: 'Side: top line', axes: ['z', 'y'], color: '#ff4d4d', tip: 'Height of the top of the car (roof, hood, trunk) along its length.' },
  side_bottom: { view: 'side', label: 'Side: bottom line', axes: ['z', 'y'], color: '#ff9f1a', tip: 'Height of the bottom of the body (bumpers, sills) along its length. Wheels are not part of it.' },
  plan_half: { view: 'top', label: 'Top: half width', axes: ['z', 'half width'], color: '#3dd6ff', tip: 'Half the body width seen from above, along its length.' },
  front_half: { view: 'front', label: 'Front: half width', axes: ['y', 'half width'], color: '#7dff6a', tip: 'Half width at each height seen from the front (tumblehome: how the cabin narrows).' },
  rear_half: { view: 'rear', label: 'Rear: half width', axes: ['y', 'half width'], color: '#c77dff', tip: 'Half width at each height seen from the back.' },
};

export const DEFAULT_DIMS = { length: 4.5, width: 1.8, height: 1.4, wheelbase: 2.7, front_overhang: 0.85, wheel_radius: 0.32, wheel_width: 0.22 };

export const carOf = (o) => o?.userData?.vf?.props?.car || null;
export const carObjects = (app, car) => app.sm.objects.filter((o) => carOf(o)?.car === car);
export const findRole = (app, car, role, key = null, val = null) => carObjects(app, car).find((o) => carOf(o).role === role && (key == null || carOf(o)[key] === val)) || null;
export const carNames = (app) => [...new Set(app.sm.objects.map((o) => carOf(o)?.car).filter(Boolean))];

/** The car a command works on: the name given, else the only car in the scene. */
export function carName(app, name) {
  if (name) return String(name);
  const names = carNames(app);
  if (names.length === 1) return names[0];
  if (!names.length) throw new Error('No car yet: start with car_setup (dimensions) or car_blueprint_load.');
  throw new Error('Several cars in this scene (' + names.join(', ') + '): give car.');
}

export function rigOf(app, car, required = true) {
  const r = findRole(app, car, 'rig');
  if (!r && required) throw new Error(`Car "${car}" has no rig: run car_setup first.`);
  return r;
}
export const specOf = (app, car) => carOf(rigOf(app, car)).spec;

/** Where each view's reference plane lies (car space): side at x = −(W/2 + 0.6), top just under the ground, front behind the tail, rear before the nose. */
export function planes(d) {
  return { side: -(d.width / 2 + 0.6), top: -0.03, front: d.length / 2 + 0.6, rear: -(d.length / 2 + 0.6) };
}

/** A point of a view (a, b) in car space, `lift` metres off its plane towards the car. */
export function viewPoint(view, a, b, d, lift = 0) {
  const P = planes(d);
  if (view === 'side') return [P.side + lift, b, a];
  if (view === 'top') return [b, P.top + lift, a];
  if (view === 'front') return [a, b, P.front - lift];
  return [a, b, P.rear + lift];
}

/** 3D points of a curve (in its view, on the right-hand half for widths). */
export function curvePoints3D(id, pts, d) {
  const v = CURVES[id].view, lift = 0.015;
  if (id === 'side_top' || id === 'side_bottom') return pts.map(([z, y]) => viewPoint('side', z, y, d, lift));
  if (id === 'plan_half') return pts.map(([z, w]) => viewPoint('top', z, w, d, lift));
  return pts.map(([y, w]) => viewPoint(v, w, y, d, lift));
}

/** The curve's [a, b] points back from its line object (world positions, so a moved or edited line still reads right), sorted. */
export function readCurve(o, id) {
  o.updateMatrixWorld();
  const e = o.matrixWorld.elements, m = o.userData.vf.editMesh;
  const used = new Set(m.faces.flat());
  const pts = [];
  m.positions.forEach((p, i) => {
    if (!used.has(i) && m.faces.length) return;
    const x = e[0] * p[0] + e[4] * p[1] + e[8] * p[2] + e[12], y = e[1] * p[0] + e[5] * p[1] + e[9] * p[2] + e[13], z = e[2] * p[0] + e[6] * p[1] + e[10] * p[2] + e[14];
    pts.push(id === 'side_top' || id === 'side_bottom' ? [z, y] : id === 'plan_half' ? [z, Math.abs(x)] : [y, Math.abs(x)]);
  });
  pts.sort((p, q) => p[0] - q[0]);
  return dedupe(pts);
}

export function dedupe(pts) {
  const out = [];
  for (const p of pts) { const l = out[out.length - 1]; if (l && Math.abs(l[0] - p[0]) < 1e-5) l[1] = (l[1] + p[1]) / 2; else out.push([p[0], p[1]]); }
  return out;
}

/** All of a car's curves as { id: [[a, b]] }. */
export function readCurves(app, car) {
  const out = {};
  for (const id of Object.keys(CURVES)) { const o = findRole(app, car, 'curve', 'curve', id); if (o) out[id] = readCurve(o, id); }
  return out;
}

const lineMeshOf = (P) => new EditMesh(P, P.slice(1).map((_, i) => [i, i + 1]));

/** Create or replace a curve's line object. */
export function writeCurve(app, car, id, pts, d) {
  if (!CURVES[id]) throw new Error('curve: ' + Object.keys(CURVES).join(' | '));
  pts = dedupe([...pts].map((p) => [+p[0], +p[1]]).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).sort((p, q) => p[0] - q[0]));
  if (pts.length < 2) throw new Error(`${id}: needs at least 2 points`);
  const P = curvePoints3D(id, pts, d);
  let o = findRole(app, car, 'curve', 'curve', id);
  if (o) {
    o.position.set(0, 0, 0); o.rotation.set(0, 0, 0); o.scale.set(1, 1, 1); o.updateMatrixWorld();
    o.userData.vf.editMesh = lineMeshOf(P);
    app.sm.updateGeometry(o);
  } else {
    o = app.sm.addMesh(lineMeshOf(P), { name: `${car}_curve_${id}`, mat: { color: CURVES[id].color }, props: { lines: { smooth: false, steps: 8 }, noExport: true, car: { car, role: 'curve', curve: id } }, collection: collectionFor(app, car) });
  }
  return o;
}

export function collectionFor(app, car) {
  const name = 'Car: ' + car;
  let c = app.sm.collections.find((x) => x.name === name);
  if (!c) c = app.sm.createCollection(name, null);
  return c.id;
}

/** The rig: a wire box of the car's size with its axles and wheels (a guide; Skip export). */
export function rigMesh(d) {
  const L = d.length, W = d.width, H = d.height, P = [], E = [];
  const v = (p) => (P.push(p), P.length - 1);
  const c = [];
  for (const y of [0, H]) for (const [x, z] of [[-W / 2, -L / 2], [W / 2, -L / 2], [W / 2, L / 2], [-W / 2, L / 2]]) c.push(v([x, y, z]));
  for (let i = 0; i < 4; i++) { E.push([c[i], c[(i + 1) % 4]], [c[4 + i], c[4 + (i + 1) % 4]], [c[i], c[4 + i]]); }
  const zf = -L / 2 + d.front_overhang, zr = zf + d.wheelbase, r = d.wheel_radius, xw = W / 2 - d.wheel_width / 2 - 0.03;
  for (const z of [zf, zr]) {
    E.push([v([-W / 2, 0, z]), v([W / 2, 0, z])]); // axle mark on the ground
    for (const x of [-xw, xw]) {
      const s = P.length, n = 16;
      for (let k = 0; k < n; k++) { const t = (k / n) * Math.PI * 2; v([x, r + Math.sin(t) * r, z + Math.cos(t) * r]); }
      for (let k = 0; k < n; k++) E.push([s + k, s + ((k + 1) % n)]);
    }
  }
  return new EditMesh(P, E);
}

export function normDims(d0 = {}, base = DEFAULT_DIMS) {
  const d = { ...base };
  for (const k of Object.keys(DEFAULT_DIMS)) if (d0[k] != null) d[k] = +d0[k];
  if (d0.front_axle_z != null) d.front_overhang = +d0.front_axle_z + d.length / 2;
  if (d0.rear_overhang != null && d0.front_overhang == null && d0.front_axle_z == null) d.front_overhang = d.length - d.wheelbase - +d0.rear_overhang;
  for (const k of ['length', 'width', 'height', 'wheelbase', 'wheel_radius', 'wheel_width']) if (!(d[k] > 0)) throw new Error(`${k} must be > 0`);
  if (d.front_overhang <= 0 || d.front_overhang + d.wheelbase >= d.length) throw new Error('The axles must lie inside the length: front_overhang + wheelbase < length');
  d.rear_overhang = +(d.length - d.front_overhang - d.wheelbase).toFixed(6);
  d.front_axle_z = +(-d.length / 2 + d.front_overhang).toFixed(6);
  d.rear_axle_z = +(d.front_axle_z + d.wheelbase).toFixed(6);
  return d;
}

export { at };
