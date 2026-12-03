// Light objects: a bulb, a spot or a tube with a colour, a brightness and a range. Each is a small marker mesh tagged
// props.fivem = { type:'light', light:{...} }; the object's own rotation aims it (spots shine along local -Y, tubes lie
// along local X). In GTA they become the <Lights> of one small drawable per room (exportResource.js).
import * as THREE from 'three';
import { EditMesh } from '../core/EditMesh.js';
import { getFivem } from './model.js';
import { toGta, toApp } from './coords.js';
import { roomAt } from './mlo.js';

export const LIGHT_KINDS = { bulb: 'Bulb', spot: 'Spot', tube: 'Tube' };
export const LIGHT_DEFAULTS = { kind: 'bulb', color: '#ffe2b8', brightness: 100, range: 5, angle: 100, length: 1.2, night: false, shadows: true };
const START = { bulb: {}, spot: { range: 6, color: '#fff1dc' }, tube: { color: '#f4f8ff', range: 6 } };
const TINTS = [['Warm', '#ffd09a'], ['Soft', '#ffe2b8'], ['White', '#fff8f0'], ['Cool', '#dcebff'], ['Red', '#ff3b30'], ['Green', '#4cff6a'], ['Blue', '#3d7bff']];
const LIMITS = { brightness: [0, 1000], range: [0.2, 50], angle: [10, 170], length: [0.1, 10] };
const MAX_LIT = 24; // lights shining in the viewport at once

// GTA's falloff inside the range is a/(e - e*a + a) with a = 1 - (d/range)². With e = 32 half way gives 0.086;
// 1.2 makes that about 0.1, between the level of vanilla room lights and of MLOs that looked right in game.
const EXPONENT = 32, GAIN = 1.2;
const FLAG = { INTERIOR: 1, SHADOWS: 64 | 128 | 256 };
const NIGHT = 14680191, ALWAYS = 16777215; // one bit per hour
const halfway = (e) => 0.75 / (e - 0.75 * e + 0.75);
const TYPES = { bulb: 'Point', spot: 'Spot', tube: 'Capsule' };

export const isLight = (o) => getFivem(o)?.type === 'light';

function clean(light) {
  const l = { ...LIGHT_DEFAULTS, ...light };
  if (!LIGHT_KINDS[l.kind]) l.kind = 'bulb';
  if (!/^#[0-9a-f]{6}$/i.test(l.color)) l.color = LIGHT_DEFAULTS.color;
  for (const [k, [a, b]] of Object.entries(LIMITS)) { const v = Number(l[k]); l[k] = Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : LIGHT_DEFAULTS[k]; }
  l.night = !!l.night; l.shadows = !!l.shadows;
  return l;
}
/** Settings of a light, completed and kept within limits. */
export const lightOf = (o) => clean(getFivem(o)?.light);

function markerMesh(l) {
  if (l.kind === 'spot') { // a lamp shade opening downwards
    const n = 10, P = [], F = [];
    for (const [r, y] of [[0.03, 0.08], [0.09, -0.06]]) for (let i = 0; i < n; i++) { const t = (i / n) * Math.PI * 2; P.push([r * Math.cos(t), y, -r * Math.sin(t)]); }
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; F.push([n + i, n + j, j, i]); }
    F.push([...Array(n).keys()], [...Array(n).keys()].map((i) => 2 * n - 1 - i));
    return new EditMesh(P, F);
  }
  if (l.kind === 'tube') {
    const x = l.length / 2, r = 0.03, P = [];
    for (const s of [-x, x]) P.push([s, -r, -r], [s, r, -r], [s, r, r], [s, -r, r]);
    return new EditMesh(P, [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [0, 4, 7, 3]]);
  }
  const r = 0.08, P = [[r, 0, 0], [0, r, 0], [0, 0, r], [-r, 0, 0], [0, -r, 0], [0, 0, -r]];
  return new EditMesh(P, [[0, 1, 2], [1, 3, 2], [3, 4, 2], [4, 0, 2], [1, 0, 5], [3, 1, 5], [4, 3, 5], [0, 4, 5]]);
}
const glow = (l) => ({ color: l.color, shader: 'emissivenight', emissive: 6, opacity: 1, roughness: 1, metalness: 0, map: null });

/** Change settings of lights. live: preview only (dragging a slider). */
export function setLights(app, objs, patch, live = false) {
  for (const o of objs) {
    const f = getFivem(o);
    f.light = clean({ ...f.light, ...patch });
    if (live) continue;
    const vf = o.userData.vf, m = vf.props.lightMarker;
    if (f.light.kind !== m?.kind || f.light.length !== m?.length) {
      if (app.mode === 'edit' && app.edit.obj === o) app.setMode('object');
      vf.editMesh = markerMesh(f.light);
      vf.props.lightMarker = { kind: f.light.kind, length: f.light.length };
      app.sm.updateGeometry(o);
      if (app.sm.selection.includes(o)) app.sm.emit('selection', app.sm.selection);
    }
    app.sm.setMaterial(o, glow(f.light));
  }
  app.lights?.update();
  if (!live) { app.commit('Light'); app.events.emit('scene'); }
}

/** Where a new light goes: just off the surface the camera looks at, shining away from it, or 3 m ahead. */
function placeAhead(app) {
  const vp = app.viewport, dir = vp.camera.getWorldDirection(new THREE.Vector3()), down = new THREE.Vector3(0, -1, 0);
  vp.raycaster.set(vp.camera.position, dir);
  const list = app.sm.objects.filter((o) => o.visible && !['room', 'portal', 'light'].includes(getFivem(o)?.type));
  const hit = vp.raycaster.intersectObjects(list, false)[0];
  if (!hit || hit.distance > 40) return { pos: vp.camera.position.clone().addScaledVector(dir, 3), normal: down };
  const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  if (n.dot(dir) > 0) n.negate();
  if (n.y > 0.7) return { pos: hit.point.clone().add(new THREE.Vector3(0, 2.3, 0)), normal: down }; // above a floor
  return { pos: hit.point.clone().addScaledVector(n, 0.12), normal: n };
}

function makeLight(app, light, name, pos, q, props = {}) {
  const o = app.sm.addMesh(markerMesh(light), { name, position: pos.toArray(), mat: glow(light), props: { fivem: { type: 'light', light }, lightMarker: { kind: light.kind, length: light.length }, ...props } });
  o.rotation.setFromQuaternion(q);
  o.updateMatrixWorld();
  app.sm.setMaterial(o, glow(light));
  return o;
}

export function addLight(app, kind = 'bulb', opts = {}) {
  if (app.mode === 'edit') app.setMode('object');
  const light = clean({ ...START[kind], ...Object.fromEntries(Object.keys(LIGHT_DEFAULTS).filter((k) => opts[k] != null).map((k) => [k, opts[k]])), kind });
  const at = opts.position ? { pos: new THREE.Vector3().fromArray(opts.position), normal: new THREE.Vector3(0, -1, 0) } : placeAhead(app);
  const q = kind === 'spot' ? new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), at.normal) : new THREE.Quaternion();
  const o = makeLight(app, light, opts.name || LIGHT_KINDS[kind], at.pos, q);
  app.sm.select([o]);
  app.lights?.update();
  app.commit('Add light');
  return o;
}

export const lightMenu = (app) => Object.entries(LIGHT_KINDS).map(([k, l]) => ({ label: `${l} Light`, action: () => addLight(app, k) }));

// ------------------------------------------------------------------------------------------ lights of GTA models
/**
 * A GTA light ({ type, position, direction, colour, intensity, falloff, exponent, outer, extent, flags, timeFlags }, GTA
 * space) as our settings. Brightness is matched half way along the range, where the two falloff curves are compared.
 */
export function fromGtaLight(g) {
  const kind = { Point: 'bulb', Spot: 'spot', Capsule: 'tube' }[g.type] || 'bulb';
  const hex = (x) => Math.max(0, Math.min(255, Math.round(+x || 0))).toString(16).padStart(2, '0');
  return clean({
    kind, color: '#' + g.colour.map(hex).join(''), range: +g.falloff || 5,
    brightness: Math.round(100 * (+g.intensity || 0) * halfway(Math.max(0, +g.exponent || 0)) / (GAIN * halfway(EXPONENT))),
    angle: 2 * (+g.outer || 50), length: kind === 'tube' ? +g.extent || 1 : LIGHT_DEFAULTS.length,
    night: ((+g.timeFlags >>> 0) & ALWAYS) !== ALWAYS && !((+g.timeFlags >>> 0) & (1 << 12)), shadows: !!((+g.flags >>> 0) & FLAG.SHADOWS),
  });
}

/** The lights of a drawable element (CodeWalker XML). */
export function parseGtaLights(root) {
  const kids = (e, t) => [...(e?.children || [])].filter((c) => c.tagName === t);
  const list = kids(root, 'Lights')[0];
  // lights can hang on a bone: the bone's place in the model is added to them
  const bones = kids(kids(kids(root, 'Skeleton')[0] || kids(kids(root, 'Drawable')[0], 'Skeleton')[0], 'Bones')[0], 'Item').map((b) => {
    const at = (t, ks, d) => ks.map((k, i) => { const x = parseFloat(kids(b, t)[0]?.getAttribute(k)); return Number.isFinite(x) ? x : d[i]; });
    const m = new THREE.Matrix4().compose(new THREE.Vector3(...at('Translation', ['x', 'y', 'z'], [0, 0, 0])), new THREE.Quaternion(...at('Rotation', ['x', 'y', 'z', 'w'], [0, 0, 0, 1])), new THREE.Vector3(...at('Scale', ['x', 'y', 'z'], [1, 1, 1])));
    return { tag: at('Tag', ['value'], [0])[0], parent: at('ParentIndex', ['value'], [-1])[0], m };
  });
  for (const b of bones) if (bones[b.parent]) b.m.premultiply(bones[b.parent].m); // parents come first
  return kids(list, 'Item').map((it) => {
    const el = (t) => kids(it, t)[0], v = (t) => parseFloat(el(t)?.getAttribute('value')) || 0, n = (t, ks, d) => ks.map((k, i) => { const x = parseFloat(el(t)?.getAttribute(k)); return Number.isFinite(x) ? x : d[i]; });
    const bone = bones.find((b) => b.tag === v('BoneId'))?.m;
    const P = new THREE.Vector3(...n('Position', ['x', 'y', 'z'], [0, 0, 0])), D = new THREE.Vector3(...n('Direction', ['x', 'y', 'z'], [0, 0, -1]));
    if (bone) { P.applyMatrix4(bone); D.transformDirection(bone); }
    return { type: (el('Type')?.textContent || 'Point').trim(), position: P.toArray(), direction: D.toArray(), colour: n('Colour', ['r', 'g', 'b'], [255, 255, 255]), intensity: v('Intensity'), falloff: v('Falloff'), exponent: v('FalloffExponent'), outer: Math.max(v('ConeOuterAngle'), 0), extent: n('Extent', ['x'], [1])[0], flags: v('Flags'), timeFlags: v('TimeFlags') };
  });
}

/** Our light's rotation for a GTA direction (in app space). */
function aim(kind, dir) {
  const d = new THREE.Vector3(...toApp(dir));
  if (d.lengthSq() < 1e-9) return new THREE.Quaternion();
  return new THREE.Quaternion().setFromUnitVectors(kind === 'tube' ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, -1, 0), d.normalize());
}

/** World position and rotation of a GTA light of a model object. */
function placed(o, g, kind) {
  o.updateMatrixWorld(true);
  const p = new THREE.Vector3(...toApp(g.position)).applyMatrix4(o.matrixWorld);
  return { p, q: o.getWorldQuaternion(new THREE.Quaternion()).multiply(aim(kind, g.direction)) };
}

/**
 * Light objects for an imported GTA model (set its userData.gtaLights first; place the model first). They remember the model
 * and its file: a light whose model the game draws itself is not exported again (exportedLights). Does not commit.
 */
export function addGtaLights(app, objs) {
  const out = [];
  for (const obj of objs) {
    const lights = obj.userData.gtaLights || [], vf = obj.userData.vf;
    delete obj.userData.gtaLights;
    lights.forEach((g, i) => {
      const light = fromGtaLight(g), { p, q } = placed(obj, g, light.kind);
      const o = makeLight(app, light, `${obj.name}_light${lights.length > 1 ? i + 1 : ''}`, p, q, { gtaLight: { of: vf.id, path: vf.props.gtaXml?.path || null, raw: g } });
      if (vf.collection) app.sm.moveToCollection([o], vf.collection);
      app.links.link(o, obj); // moves along with its model
      out.push(o);
    });
  }
  if (out.length) app.lights?.queue();
  return out;
}

/**
 * Which lights the export writes. A light that came with a GTA model is left out while that model is not one of our own
 * drawables (the game shows its own copy, lights included) or is written into the game's file (which keeps its lights).
 */
export function exportedLights(app, lights, replaced, drawn) {
  const files = new Set([...replaced].map((o) => o.userData.vf.props.gtaXml?.path).filter(Boolean));
  return lights.filter((o) => {
    const g = o.userData.vf.props.gtaLight;
    if (!g) return true;
    if (g.path && files.has(g.path)) return false;
    const owner = app.sm.objects.find((x) => x.userData.vf.id === g.of);
    return !owner || drawn.includes(owner);
  });
}

// ------------------------------------------------------------------------------------------ viewport
/** Real lights in the viewport, and the reach of the selected ones. Never part of the scene. */
export class LightPreview {
  constructor(app) {
    this.app = app;
    this.group = new THREE.Group();
    this.group.name = '__lights__';
    this.pool = { bulb: [], spot: [] };
    app.viewport.overlays.add(this.group);
    this.mat = new THREE.LineBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0.6, depthTest: false });
    for (const ev of ['scene', 'transform', 'selection', 'mode']) app.events.on(ev, () => this.queue());
    app.settings.on('change:nightView', () => this.night());
    this.night();
  }

  queue() { if (this.pending) return; this.pending = true; setTimeout(() => { this.pending = false; this.update(); }, 20); }

  night() {
    const vp = this.app.viewport, on = !!this.app.settings.get('nightView'), k = on ? 0.06 : 1;
    vp.hemi.intensity = 1.4 * k; vp.sun.intensity = 2 * k; vp.fill.intensity = 0.6 * k;
    vp.scene.background.set(on ? 0x0c0c10 : 0x2b2b2b);
    vp.requestRender();
  }

  update() {
    const a = this.app, cam = a.viewport.camera.position, shown = [];
    for (const o of a.sm.objects) {
      if (!o.visible) continue;
      const f = getFivem(o);
      if (f?.type === 'light') { o.updateMatrixWorld(true); shown.push({ o, l: lightOf(o), p: new THREE.Vector3().setFromMatrixPosition(o.matrixWorld), q: o.getWorldQuaternion(new THREE.Quaternion()) }); }
      // placed GTA props: the game adds their lights itself, so they only shine here
      else if (f?.type === 'entity') for (const g of (o.userData.vf.props.realModel === f.archetype && o.userData.vf.props.realLights) || []) { const l = fromGtaLight(g); shown.push({ o, l, ...placed(o, g, l.kind) }); }
    }
    shown.sort((x, y) => x.p.distanceToSquared(cam) - y.p.distanceToSquared(cam));
    const want = [];
    for (const { l, p, q } of shown) {
      const parts = l.kind === 'tube' ? Math.min(3, Math.max(1, Math.ceil(l.length / 1.5))) : 1;
      for (let i = 0; i < parts; i++) want.push({ l, q, p: parts > 1 ? new THREE.Vector3(((i + 0.5) / parts - 0.5) * l.length, 0, 0).applyQuaternion(q).add(p) : p, share: 1 / parts });
    }
    want.length = Math.min(want.length, MAX_LIT);
    const used = { bulb: 0, spot: 0 };
    for (const w of want) { // existing lights are reused: a changed count recompiles every material
      const k = w.l.kind === 'spot' ? 'spot' : 'bulb';
      let L = this.pool[k][used[k]++];
      if (!L) { L = k === 'spot' ? new THREE.SpotLight() : new THREE.PointLight(); this.pool[k].push(L); this.group.add(L); if (L.target) this.group.add(L.target); }
      L.color.set(w.l.color);
      L.distance = w.l.range; L.decay = 2;
      L.intensity = 1.2 * (w.l.brightness / 100) * (w.l.range / 2) ** 2 * w.share;
      L.position.copy(w.p);
      if (k === 'spot') { L.angle = THREE.MathUtils.degToRad(w.l.angle / 2); L.penumbra = 0.4; L.target.position.copy(w.p).add(new THREE.Vector3(0, -1, 0).applyQuaternion(w.q)); }
    }
    for (const k of ['bulb', 'spot']) while (this.pool[k].length > used[k]) { const L = this.pool[k].pop(); if (L.target) this.group.remove(L.target); this.group.remove(L); L.dispose(); }
    // reach of the selected lights
    if (this.lines) { this.group.remove(this.lines); this.lines.geometry.dispose(); this.lines = null; }
    const pts = [];
    for (const s of shown) if (isLight(s.o) && a.sm.selection.includes(s.o)) this._reach(s, pts);
    if (pts.length) {
      this.lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), this.mat);
      this.lines.frustumCulled = false; this.lines.raycast = () => {}; this.lines.renderOrder = 9;
      this.group.add(this.lines);
    }
    a.viewport.requestRender();
  }

  _reach({ l, p, q }, out) {
    const N = 40, V = (x, y, z) => new THREE.Vector3(x, y, z), r = l.range;
    const ring = (f) => { for (let i = 0; i < N; i++) for (const k of [i, i + 1]) out.push(f((k / N) * Math.PI * 2).applyQuaternion(q).add(p)); };
    if (l.kind === 'spot') {
      const h = THREE.MathUtils.degToRad(l.angle / 2), R = r * Math.sin(h), y = -r * Math.cos(h);
      ring((t) => V(R * Math.cos(t), y, R * Math.sin(t)));
      for (let i = 0; i < 4; i++) { const t = (i / 4) * Math.PI * 2; out.push(p.clone(), V(R * Math.cos(t), y, R * Math.sin(t)).applyQuaternion(q).add(p)); }
      return;
    }
    const x = l.kind === 'tube' ? l.length / 2 : 0, along = (t) => Math.cos(t) * r + Math.sign(Math.round(Math.cos(t) * 1e6)) * x;
    ring((t) => V(along(t), 0, r * Math.sin(t)));
    ring((t) => V(along(t), r * Math.sin(t), 0));
    ring((t) => V(0, r * Math.cos(t), r * Math.sin(t)));
  }
}

// ------------------------------------------------------------------------------------------ panel
/** ui = { h, section, row } of whichever panel shows it. */
export function lightSection(app, o, { h, section, row }) {
  const objs = app.sm.selection.filter(isLight);
  if (!objs.includes(o)) objs.push(o);
  const l = lightOf(o);
  const s = section(objs.length > 1 ? `Light (${objs.length})` : 'Light');
  const tip = (t, n) => { n.dataset.tip = t; return n; };
  const btn = (label, on, fn) => { const b = h('button', { class: 'vf-btn' + (on ? ' primary' : '') }, label); b.addEventListener('click', fn); return b; };
  s.append(tip('Bulb shines all round. Spot shines one way (rotate it to aim). Tube is a long strip, like a fluorescent light.',
    h('div', { class: 'vf-btns' }, ...Object.entries(LIGHT_KINDS).map(([k, n]) => btn(n, l.kind === k, () => setLights(app, objs, { kind: k }))))));
  const col = h('input', { type: 'color', class: 'vf-input' });
  col.value = l.color;
  col.addEventListener('input', () => setLights(app, objs, { color: col.value }, true));
  col.addEventListener('change', () => setLights(app, objs, { color: col.value }));
  s.append(tip('Colour of the light.', row('Colour', col)));
  s.append(h('div', { class: 'vf-btns' }, ...TINTS.map(([n, c]) => {
    const b = tip(`${n} light.`, btn('', false, () => setLights(app, objs, { color: c })));
    b.style.cssText = `flex:1;min-width:0;height:20px;padding:0;background:${c}`;
    b.setAttribute('aria-label', n);
    return b;
  })));
  const slider = (label, key, max, step, unit, text) => {
    const sl = h('input', { type: 'range', style: 'flex:1;min-width:0' }), nb = h('input', { type: 'number', class: 'vf-input', style: 'width:64px;flex:none' });
    for (const [e, top] of [[sl, Math.max(max, l[key])], [nb, LIMITS[key][1]]]) { e.min = LIMITS[key][0]; e.max = top; e.step = 'any'; e.value = +l[key].toFixed(2); }
    sl.addEventListener('input', () => { const v = Math.round(sl.value / step) * step; nb.value = +v.toFixed(2); setLights(app, objs, { [key]: v }, true); });
    sl.addEventListener('change', () => setLights(app, objs, { [key]: +nb.value }));
    nb.addEventListener('change', () => setLights(app, objs, { [key]: nb.value === '' ? l[key] : +nb.value }));
    nb.addEventListener('keydown', (e) => e.stopPropagation());
    s.append(tip(text, row(label, h('div', { style: 'display:flex;gap:6px;align-items:center;flex:1;min-width:0' }, sl, nb, unit))));
  };
  slider('Brightness', 'brightness', 400, 5, '%', '100% is a normal room light.');
  slider('Range', 'range', 20, 0.1, 'm', 'How far the light reaches.');
  if (l.kind === 'spot') slider('Beam', 'angle', 170, 1, '°', 'How wide the beam is, edge to edge.');
  if (l.kind === 'tube') slider('Length', 'length', 5, 0.05, 'm', 'Length of the tube.');
  const check = (label, key, text) => {
    const c = h('input', { type: 'checkbox', class: 'vf-check' });
    c.checked = !!l[key];
    c.addEventListener('change', () => setLights(app, objs, { [key]: c.checked }));
    s.append(tip(text, row(label, c)));
  };
  check('Only at night', 'night', 'In game the light is on from 9 pm to 7 am only.');
  check('Walls block it', 'shadows', 'In game the light casts shadows, so it does not shine through walls and floors. Turn it off for small fill lights: shadows cost performance. The viewport does not show shadows.');
  const night = !!app.settings.get('nightView');
  s.append(h('div', { class: 'vf-btns' }, tip('Darkens the viewport so you can see what your lights do.', btn('Night view', night, () => { app.settings.set('nightView', !night); app.events.emit('scene'); }))));
  return s;
}

// ------------------------------------------------------------------------------------------ export
/** One light in local GTA space: what buildYdr writes. */
export function gtaLight(o, originGta, inRoom) {
  const l = lightOf(o);
  o.updateMatrixWorld(true);
  const p = toGta(new THREE.Vector3().setFromMatrixPosition(o.matrixWorld)), q = o.getWorldQuaternion(new THREE.Quaternion());
  const axis = (v) => toGta(new THREE.Vector3(...v).applyQuaternion(q).normalize());
  const outer = l.kind === 'spot' ? l.angle / 2 : 60, len = l.kind === 'tube' ? l.length : 1;
  const raw = o.userData.vf.props.gtaLight?.raw, same = raw && JSON.stringify(fromGtaLight(raw)) === JSON.stringify(l);
  return {
    type: TYPES[l.kind], position: p.map((x, k) => x - originGta[k]),
    direction: axis(l.kind === 'tube' ? [1, 0, 0] : [0, -1, 0]), tangent: axis(l.kind === 'tube' ? [0, 1, 0] : [1, 0, 0]),
    colour: [1, 3, 5].map((i) => parseInt(l.color.slice(i, i + 2), 16)), intensity: GAIN * l.brightness / 100, falloff: l.range, exponent: EXPONENT,
    flags: (inRoom ? FLAG.INTERIOR : 0) | (l.shadows ? FLAG.SHADOWS : 0), timeFlags: l.night ? NIGHT : ALWAYS,
    inner: outer * 0.6, outer, extent: len, reach: l.range + (l.kind === 'tube' ? len / 2 : 0),
    ...(same ? { intensity: raw.intensity, exponent: raw.exponent, falloff: raw.falloff, timeFlags: raw.timeFlags } : {}), // untouched GTA light
  };
}

// ------------------------------------------------------------------------------------------ commands
export function registerLightCommands(app) {
  const params = { kind: 'string? bulb|spot|tube', color: 'string? #rrggbb', brightness: 'number? percent, 100 = a normal room light', range: 'number? m', angle: 'number? spot beam, full degrees', length: 'number? tube, m', night: 'bool? on at night only', shadows: 'bool? walls block it' };
  const pick = (p) => Object.fromEntries(Object.keys(params).filter((k) => p[k] != null).map((k) => [k, p[k]]));
  const check = (p) => {
    if (p.kind != null && !LIGHT_KINDS[p.kind]) throw new Error('kind must be bulb, spot or tube');
    if (p.color != null && !/^#[0-9a-f]{6}$/i.test(p.color)) throw new Error('color must be #rrggbb');
  };
  const info = (o) => ({ name: o.name, id: o.userData.vf.id, position: o.position.toArray(), rotation_deg: [o.rotation.x, o.rotation.y, o.rotation.z].map((r) => +THREE.MathUtils.radToDeg(r).toFixed(3)), ...lightOf(o), room: getFivem(o).room || roomAt(app, toGta(o.getWorldPosition(new THREE.Vector3()))) });
  app.commands.register({ name: 'create_light', description: 'Add a light object (bulb, spot or tube). Spots shine along local -Y (down when unrotated), tubes lie along local X. Exported into the MLO as GTA lights. position = app space (Y-up); default = where the camera aims.', params: { ...params, name: 'string?', position: '[x,y,z]?', rotation_deg: '[x,y,z]?' },
    run: (a, p) => {
      check(p);
      const o = addLight(a, p.kind || 'bulb', { ...pick(p), name: p.name, position: p.position });
      if (p.rotation_deg) { o.rotation.set(...p.rotation_deg.map(THREE.MathUtils.degToRad)); o.updateMatrixWorld(); a.events.emit('transform'); a.commit('Rotate light'); }
      return info(o);
    } });
  app.commands.register({ name: 'set_light', description: 'Change settings of light objects.', params: { objects: 'string[] (or object: string)', ...params },
    run: (a, p) => {
      check(p);
      const os = [...(p.objects || []), ...(p.object ? [p.object] : [])].map((n) => { const o = a.sm.resolve(n); if (!o || !isLight(o)) throw new Error('Not a light: ' + n); return o; });
      if (!os.length) throw new Error('objects required');
      setLights(a, os, pick(p));
      return os.map(info);
    } });
  app.commands.register({ name: 'list_lights', description: 'All light objects with their settings and room.', params: {}, run: (a) => a.sm.objects.filter(isLight).map(info) });
}
