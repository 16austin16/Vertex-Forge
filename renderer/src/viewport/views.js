// Several pictures in one go, saved named views, and comparing with a photo: a saved view can hold a photo, its camera
// can be found from points marked on that photo, and render_views puts both next to or over each other.
import * as THREE from 'three';
import { loadImage, canvasOf } from '../car/blueprint.js';

const MAX_VIEWS = 12;
const r5 = (x) => Math.round(x * 1e5) / 1e5;
const num3 = (v, what) => { if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new Error(`${what} must be [x,y,z]`); return v; };

/** Quaternion of a camera at pos looking at target (roll in degrees, clockwise tilt of the camera). */
function lookQuat(pos, target, roll = 0) {
  const d = new THREE.Vector3().subVectors(target, pos).normalize(), up = Math.abs(d.y) > 0.9999 ? new THREE.Vector3(0, 0, d.y < 0 ? -1 : 1) : new THREE.Vector3(0, 1, 0);
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(pos, target, up));
  return roll ? q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -THREE.MathUtils.degToRad(roll))) : q;
}
/** "-z", "+x-z", "+x+y-z" … → the side the camera stands on */
function sideOf(text) {
  const m = String(text).match(/^(?:[+-][xyz])+$/i);
  if (!m) return null;
  const v = new THREE.Vector3();
  for (const [, s, a] of text.toLowerCase().matchAll(/([+-])([xyz])/g)) v[a] += s === '-' ? -1 : 1;
  return v.lengthSq() ? v.normalize() : null;
}
/** Camera on one side of a box, as near as it can be with everything in the picture. */
function frameBox(box, dir, fov, aspect) {
  const c = box.getCenter(new THREE.Vector3()), q = lookQuat(c.clone().add(dir), c), inv = q.clone().invert();
  const ty = Math.tan(THREE.MathUtils.degToRad(fov / 2)) * 0.94, tx = ty * aspect;
  let dist = 0.05;
  for (let i = 0; i < 8; i++) {
    const p = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(c).applyQuaternion(inv);
    dist = Math.max(dist, p.z + Math.max(Math.abs(p.x) / tx, Math.abs(p.y) / ty), p.z + 0.05);
  }
  return { position: c.add(dir.clone().multiplyScalar(dist)), quaternion: q };
}

export class SavedViews {
  constructor(app) { this.app = app; this.list = []; }
  get(name) { return this.list.find((v) => v.name.toLowerCase() === String(name).toLowerCase()); }
  clear() { this.list = []; }
  serialize() { return this.list.length ? structuredClone(this.list) : undefined; }
  load(list) { this.list = (Array.isArray(list) ? list : []).filter((v) => v?.name && v.position?.length === 3 && v.quaternion?.length === 4).map((v) => structuredClone(v)); }
  touch() { this.app.sm.history.dirty = true; this.app.updateTitle(); this.app.ui?._buildMenubar?.(); }
  /** Put the user's camera there (a tilted photo camera is set upright). */
  show(name) {
    const v = this.get(name); if (!v) return;
    const d = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion().fromArray(v.quaternion)), p = new THREE.Vector3().fromArray(v.position);
    this.app.viewport.camera.position.copy(p); this.app.viewport.fly.lookAt(p.clone().add(d));
  }
}
const info = (v) => {
  const q = new THREE.Quaternion().fromArray(v.quaternion), d = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  return { name: v.name, position: v.position.map(r5), direction: d.toArray().map(r5), fov: r5(v.fov), photo: v.photo ? [v.photo.width, v.photo.height] : null, ...(v.fit && { photo_fit: v.fit }) };
};

/** One picture from any camera, the user's own view untouched. clear: see-through background. */
function shoot(app, cam, w, h, { clear = false } = {}) {
  const vp = app.viewport, c = vp.camera, old = { p: c.position.clone(), fov: c.fov, bg: vp.scene.background, up: vp.fly.onChange };
  try {
    c.position.copy(cam.position); c.quaternion.copy(cam.quaternion); c.fov = cam.fov; c.updateProjectionMatrix(); c.updateMatrixWorld();
    const take = async (bg) => { if (bg != null) vp.scene.background = new THREE.Color(bg); const url = vp.screenshot({ width: w, height: h }); return url; };
    return clear ? [take(0x000000), take(0xffffff)] : [take(null)];
  } finally {
    vp.scene.background = old.bg; c.position.copy(old.p); c.fov = old.fov; c.updateProjectionMatrix(); vp.fly._apply(); vp.requestRender();
  }
}
async function toCanvas(url, w, h) { const im = await loadImage(null, await url), c = canvasOf(w, h); c.getContext('2d').drawImage(im, 0, 0, w, h); return c; }
/** The same picture over black and over white: the difference is how see-through each pixel is. */
async function cutOut(shots, w, h) {
  const [b, a] = await Promise.all(shots.map((u) => toCanvas(u, w, h))), gb = b.getContext('2d'), k = gb.getImageData(0, 0, w, h), l = a.getContext('2d').getImageData(0, 0, w, h);
  for (let i = 0; i < k.data.length; i += 4) {
    const al = 255 - Math.max(0, Math.min(255, Math.max(l.data[i] - k.data[i], l.data[i + 1] - k.data[i + 1], l.data[i + 2] - k.data[i + 2])));
    for (let q = 0; q < 3; q++) k.data[i + q] = al ? Math.min(255, k.data[i + q] * 255 / al) : 0;
    k.data[i + 3] = al;
  }
  gb.putImageData(k, 0, 0);
  return b;
}
const label = (g, t, x, y) => { g.font = '600 15px system-ui'; const w = g.measureText(t).width; g.fillStyle = 'rgba(0,0,0,0.65)'; g.fillRect(x, y, w + 14, 24); g.fillStyle = '#fff'; g.fillText(t, x + 7, y + 17); };

export async function renderViews(app, p) {
  const need = (r) => { const o = app.sm.resolve(r); if (!o) throw new Error('Object not found: ' + r); return o; };
  if (!Array.isArray(p.views) || !p.views.length) throw new Error('views must be a list, e.g. ["-z", "+x", "+x+y-z"]');
  if (p.views.length > MAX_VIEWS) throw new Error(`At most ${MAX_VIEWS} views in one call`);
  const W = Math.max(64, Math.min(2048, Math.round(p.width ?? (p.sheet ? 640 : 900)))), H0 = Math.max(64, Math.min(2048, Math.round(p.height ?? W * 0.66)));
  const shown = p.only?.length ? new Set(p.only.map(need)) : null, seen = (o) => (shown ? shown.has(o) : o.visible);
  const sm = app.sm, vp = app.viewport;
  // cameras first, so a wrong name is reported before anything is drawn
  const box = (list) => { const b = new THREE.Box3(); sm.objects.filter((o) => (list ? list.includes(o) : seen(o))).forEach((o) => b.expandByObject(o)); if (b.isEmpty()) b.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)); return b; };
  const views = p.views.map((v, i) => {
    const text = typeof v === 'string' ? v : v.view, saved = text != null ? app.views.get(text) : null, side = text != null && !saved ? sideOf(text) : null;
    const name = v.name || text || `view ${i + 1}`, fov = v.fov ?? saved?.fov ?? p.fov ?? 40;
    if (!(fov > 0.5 && fov < 170)) throw new Error('fov must be between 1 and 170 degrees');
    let h = H0, photo = null;
    if (saved?.photo && (v.photo ?? p.photo) !== 'none') { photo = { mode: v.photo ?? p.photo ?? 'side', ...saved.photo }; if (!['side', 'overlay', 'behind'].includes(photo.mode)) throw new Error('photo: side | overlay | behind | none'); h = Math.round(W * photo.height / photo.width); }
    if (saved) return { name, h, photo, cam: { position: new THREE.Vector3(...saved.position), quaternion: new THREE.Quaternion(...saved.quaternion), fov } };
    if (side) return { name, h, cam: { ...frameBox(box((v.frame || p.frame)?.map(need)), side, fov, W / h), fov } };
    if (v && typeof v === 'object' && v.position) {
      const pos = new THREE.Vector3(...num3(v.position, 'position')), tgt = v.target ? new THREE.Vector3(...num3(v.target, 'target')) : box((v.frame || p.frame)?.map(need)).getCenter(new THREE.Vector3());
      if (pos.distanceTo(tgt) < 1e-6) throw new Error(`${name}: position and target are the same`);
      return { name, h, cam: { position: pos, quaternion: lookQuat(pos, tgt, v.roll), fov } };
    }
    throw new Error(`View "${name}": not a saved view (${app.views.list.map((x) => x.name).join(', ') || 'there are none'}), not a side such as "-z" or "+x+y-z", and no position`);
  });
  const vis = sm.objects.map((o) => [o, o.userData.vf.selfVisible !== false]), old = [vp.grid.visible, vp.gizmoHelper.visible, vp.overlays.visible], outlines = [...vp._selectionLines.values()].flat().filter((l) => l?.visible);
  let shots;
  const exposure = vp.renderer.toneMappingExposure;
  try { // nothing waits in here: the user's view is back before anything else runs
    if (shown) sm.objects.forEach((o) => (o.visible = shown.has(o)));
    vp.grid.visible = !!p.show_grid; vp.gizmoHelper.visible = false; vp.overlays.visible = false; outlines.forEach((l) => (l.visible = false));
    if (p.brightness > 0) vp.renderer.toneMappingExposure = Math.min(10, p.brightness);
    shots = views.map((v) => shoot(app, v.cam, W, v.h, { clear: !!v.photo && v.photo.mode !== 'side' }));
  } finally {
    vp.renderer.toneMappingExposure = exposure;
    vis.forEach(([o, x]) => (o.visible = x)); outlines.forEach((l) => (l.visible = true)); [vp.grid.visible, vp.gizmoHelper.visible, vp.overlays.visible] = old; vp.requestRender();
  }
  const pics = [];
  for (const [i, v] of views.entries()) {
    let c;
    if (!v.photo) c = await toCanvas(shots[i][0], W, v.h);
    else {
      const ph = await loadImage(null, v.photo.url), side = v.photo.mode === 'side';
      c = canvasOf(side ? W * 2 + 6 : W, v.h);
      const g = c.getContext('2d');
      g.fillStyle = '#111'; g.fillRect(0, 0, c.width, c.height); g.drawImage(ph, 0, 0, W, v.h);
      if (side) { g.drawImage(await toCanvas(shots[i][0], W, v.h), W + 6, 0); label(g, 'photo', 8, v.h - 32); label(g, 'model', W + 14, v.h - 32); }
      else { g.globalAlpha = v.photo.mode === 'overlay' ? Math.max(0, Math.min(1, p.opacity ?? 0.5)) : 1; g.drawImage(await cutOut(shots[i], W, v.h), 0, 0); g.globalAlpha = 1; }
    }
    pics.push({ name: v.name, c });
  }
  let out = pics;
  if (p.sheet && pics.length > 1) {
    const cols = Math.max(1, Math.min(pics.length, Math.round(p.columns ?? Math.ceil(Math.sqrt(pics.length))))), cw = Math.max(...pics.map((x) => x.c.width)), rows = [];
    for (let i = 0; i < pics.length; i += cols) rows.push(pics.slice(i, i + cols));
    const k = Math.min(1, 4096 / (cw * cols)), rh = rows.map((r) => Math.max(...r.map((x) => x.c.height)));
    const c = canvasOf((cw * cols + 6 * (cols - 1)) * k, (rh.reduce((a, b) => a + b, 0) + 6 * (rows.length - 1)) * k), g = c.getContext('2d');
    g.fillStyle = '#111'; g.fillRect(0, 0, c.width, c.height);
    let y = 0;
    rows.forEach((r, ri) => { r.forEach((x, xi) => { const X = xi * (cw + 6) * k; g.drawImage(x.c, X, y * k, x.c.width * k, x.c.height * k); label(g, x.name, X + 6, y * k + 6); }); y += rh[ri] + 6; });
    out = [{ name: 'sheet', c }];
  }
  const files = [];
  const images = out.map((x) => ({ name: x.name, width: x.c.width, height: x.c.height, mimeType: 'image/png', base64: x.c.toDataURL('image/png').split(',')[1] }));
  if (p.save_dir) {
    const used = new Set();
    for (const im of images) {
      const stem = im.name.replace(/[^\w+.-]+/g, '_') || 'view'; let n = stem, i = 2;
      while (used.has(n.toLowerCase())) n = `${stem}_${i++}`;
      used.add(n.toLowerCase());
      const f = `${p.save_dir.replace(/[\\/]+$/, '')}/${n}.png`; await app.native.writeFile(f, im.base64, 'base64'); files.push(f);
    }
  }
  return { images, ...(files.length && { files }) };
}

/** Find the camera of a photo from points whose place on the model and on the photo are both known. */
export function solveCamera(points, w, h, fovGiven = null) {
  const P = points.map((q, i) => new THREE.Vector3(...num3(q.world, `points[${i}].world`))), U = points.map((q, i) => { if (!Array.isArray(q.pixel) || q.pixel.length !== 2 || !q.pixel.every(Number.isFinite)) throw new Error(`points[${i}].pixel must be [x, y]`); return q.pixel; });
  if (P.length < (fovGiven ? 4 : 5)) throw new Error(`Give at least ${fovGiven ? 4 : 5} points (6 or more, spread over the picture and in depth, is better)`);
  const box = new THREE.Box3().setFromPoints(P), c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3()).length();
  if (!(size > 0)) throw new Error('The points are all in one place');
  const px = Math.max(20, Math.hypot(Math.max(...U.map((u) => u[0])) - Math.min(...U.map((u) => u[0])), Math.max(...U.map((u) => u[1])) - Math.min(...U.map((u) => u[1]))));
  const n = fovGiven ? 6 : 7, t = new THREE.Vector3(), iq = new THREE.Quaternion(), dq = new THREE.Quaternion();
  const cam = (s, x) => ({ p: s.p.clone().add(t.set(x[0], x[1], x[2]).multiplyScalar(size)), q: s.q.clone().multiply(dq.setFromEuler(new THREE.Euler(x[3], x[4], x[5]))), f: n === 7 ? s.f * Math.exp(x[6]) : s.f });
  const err = (s) => { // pixels; f = focal length in pixels
    iq.copy(s.q).invert();
    return P.flatMap((q, i) => { t.copy(q).sub(s.p).applyQuaternion(iq); const z = Math.max(1e-4 * size, -t.z), pen = t.z > 0 ? 1e4 : 0; return [w / 2 + s.f * t.x / z - U[i][0] + pen, h / 2 - s.f * t.y / z - U[i][1] + pen]; });
  };
  const sum = (e) => e.reduce((a, x) => a + x * x, 0);
  let best = null;
  for (const fov0 of fovGiven ? [fovGiven] : [25, 50]) for (const el of [5, 30, -15, 65]) for (let az = 0; az < 360; az += 30) {
    const f = h / 2 / Math.tan(THREE.MathUtils.degToRad(fov0 / 2)), a = THREE.MathUtils.degToRad(az), b = THREE.MathUtils.degToRad(el);
    const pos = c.clone().add(new THREE.Vector3(Math.cos(b) * Math.sin(a), Math.sin(b), Math.cos(b) * Math.cos(a)).multiplyScalar(f * size / px));
    let s = { p: pos, q: lookQuat(pos, c), f }, e = err(s), E = sum(e), lam = 1e-2;
    for (let it = 0; it < 60; it++) {
      const J = [];
      for (let k = 0; k < n; k++) { const x = new Array(n).fill(0); x[k] = 1e-5; const e2 = err(cam(s, x)); J.push(e2.map((v, i) => (v - e[i]) / 1e-5)); }
      const A = J.map((r) => J.map((q) => r.reduce((m, v, i) => m + v * q[i], 0))), g = J.map((r) => -r.reduce((m, v, i) => m + v * e[i], 0));
      let ok = false;
      for (let tr = 0; tr < 6 && !ok; tr++) {
        const x = solve(A.map((r, i) => r.map((v, j) => (i === j ? v * (1 + lam) + 1e-9 : v))), g.slice());
        if (x && x.every(Number.isFinite)) { const s2 = cam(s, x), e2 = err(s2), E2 = sum(e2); if (E2 < E) { const gain = (E - E2) / E; s = s2; e = e2; E = E2; lam = Math.max(1e-9, lam / 5); ok = true; if (gain < 1e-9) it = 99; } }
        if (!ok) lam *= 8;
      }
      if (!ok) break;
    }
    if (!best || E < best.E) best = { E, s, e };
  }
  const off = P.map((_, i) => Math.hypot(best.e[2 * i], best.e[2 * i + 1])), fov = THREE.MathUtils.radToDeg(2 * Math.atan(h / 2 / best.s.f));
  return { position: best.s.p.toArray(), quaternion: best.s.q.normalize().toArray(), fov, fit: { average_pixels_off: r5(off.reduce((a, b) => a + b, 0) / off.length), per_point: off.map((x) => Math.round(x * 10) / 10) } };
}
function solve(A, b) { // Gaussian elimination
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let m = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r;
    if (Math.abs(A[m][i]) < 1e-300) return null;
    [A[i], A[m]] = [A[m], A[i]]; [b[i], b[m]] = [b[m], b[i]];
    for (let r = i + 1; r < n; r++) { const k = A[r][i] / A[i][i]; for (let q = i; q < n; q++) A[r][q] -= k * A[i][q]; b[r] -= k * b[i]; }
  }
  for (let i = n - 1; i >= 0; i--) { for (let q = i + 1; q < n; q++) b[i] -= A[i][q] * b[q]; b[i] /= A[i][i]; }
  return b;
}

async function saveView(app, p) {
  const name = String(p.name || '').trim();
  if (!name) throw new Error('Give the view a name');
  if (sideOf(name)) throw new Error(`"${name}" already means a side of the model: choose another name`);
  const was = app.views.get(name), v = { name, fov: p.fov ?? was?.fov ?? 40, photo: was?.photo || null };
  if (p.photo_path) {
    const im = await loadImage(app, p.photo_path), k = Math.min(1, 2048 / Math.max(im.naturalWidth, im.naturalHeight)), c = canvasOf(im.naturalWidth * k, im.naturalHeight * k);
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    v.photo = { url: c.toDataURL('image/jpeg', 0.9), width: c.width, height: c.height, full: [im.naturalWidth, im.naturalHeight] };
  }
  if (p.points) {
    if (!v.photo) throw new Error('points need a photo: give photo_path too');
    const k = v.photo.width / v.photo.full[0];
    const r = solveCamera(p.points.map((q) => ({ ...q, pixel: Array.isArray(q.pixel) ? q.pixel.map((x) => x * k) : q.pixel })), v.photo.width, v.photo.height, p.fov ?? null);
    r.fit.average_pixels_off = r5(r.fit.average_pixels_off / k); r.fit.per_point = r.fit.per_point.map((x) => Math.round(x / k * 10) / 10);
    Object.assign(v, r);
  } else if (p.position) {
    const pos = new THREE.Vector3(...num3(p.position, 'position'));
    if (!p.target) throw new Error('Give target with position');
    v.position = pos.toArray(); v.quaternion = lookQuat(pos, new THREE.Vector3(...num3(p.target, 'target')), p.roll).toArray();
  } else if (was && (p.photo_path || p.fov != null)) { v.position = was.position; v.quaternion = was.quaternion; if (was.fit && !p.photo_path) v.fit = was.fit; }
  else { const c = app.viewport.camera; v.position = c.position.toArray(); v.quaternion = c.quaternion.toArray(); v.fov = p.fov ?? c.fov; }
  if (!(v.fov > 0.5 && v.fov < 170)) throw new Error('fov must be between 1 and 170 degrees');
  if (was) app.views.list[app.views.list.indexOf(was)] = v; else app.views.list.push(v);
  app.views.touch();
  return info(v);
}

export function registerViewCommands(app) {
  const R = (c) => app.commands.register(c);
  R({ name: 'render_views', description: `Several pictures in one call (at most ${MAX_VIEWS}); the user's own view stays as it is. views: a list of sides the camera stands on ("-z", "+x", "+x+y-z": framed automatically on frame, or on everything shown), names of saved views, or {position, target, fov?, roll?, name?}. sheet true puts them on one labelled picture (cheapest to look at). only: show just these objects. For a saved view with a photo: photo "side" (default: photo and model next to each other), "overlay" (model see-through on the photo, opacity), "behind" (photo as the background) or "none". save_dir also writes PNG files.`,
    params: { views: 'array ["-z", "saved name", {position, target, fov?, roll?, name?}]', sheet: 'bool?', columns: 'number?', width: 'number? per picture (default 900, sheet 640)', height: 'number?', only: 'string[]?', frame: 'string[]? objects to frame', fov: 'number? degrees (default 40)', photo: 'string? side|overlay|behind|none', opacity: 'number? overlay (default 0.5)', show_grid: 'bool?', brightness: 'number? 1 = as in the app, 1.5 = lighter', save_dir: 'string? folder' },
    run: (a, p) => renderViews(a, p) });
  R({ name: 'view_save', description: 'Save a camera view by name in the project (saving again under the same name changes it), for render_views. Give position + target, or neither for the current view. photo_path adds a photo to compare with. points finds the photo\'s camera: [{world: [x,y,z] on the model, pixel: [x,y] on the photo from its top left}], at least 5 (4 when fov is given), better 6 or more spread out in depth; the result says how many pixels each point is off.',
    params: { name: 'string', position: '[x,y,z]?', target: '[x,y,z]?', fov: 'number? degrees, vertical', roll: 'number? degrees', photo_path: 'string? image file', points: 'object[]? [{world, pixel}]' }, run: (a, p) => saveView(a, p) });
  R({ name: 'view_list', description: 'The saved views of this project, with their cameras and photo sizes.', params: {}, run: (a) => a.views.list.map(info) });
  R({ name: 'view_delete', description: 'Delete a saved view.', params: { name: 'string' }, run: (a, p) => { const v = a.views.get(p.name); if (!v) throw new Error('No saved view: ' + p.name); a.views.list.splice(a.views.list.indexOf(v), 1); a.views.touch(); return { deleted: v.name }; } });
}
