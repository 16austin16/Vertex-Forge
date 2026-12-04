// Blender-style grab: things follow the mouse until you click.
// X / Y / Z lock an axis (Shift+ = the other two), typing a number sets the distance, Ctrl flips snapping.
import { finalMesh } from '../core/modifiers.js';
import * as THREE from 'three';

const AX = { X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) };

/**
 * @param {object} o { label, src: world points (what snaps), objects: snap targets, editObj, movingVerts,
 *                     apply(delta), onEnd(), onCancel() }
 */
export function startGrab(app, o) {
  app.edit.cancelModal();
  const vp = app.viewport, cam = vp.camera, dom = vp.dom, snapper = app.snap;
  const box = new THREE.Box3().setFromPoints(o.src);
  const center = box.getCenter(new THREE.Vector3());
  vp.gizmo.detach();
  snapper.begin({ src: o.src, objects: o.objects, editObj: o.editObj || null, movingVerts: o.movingVerts || null, start: center });
  const first = { ...snapper.mouse }; // where the mouse was when the grab began
  let mouse = first, lock = null /* {axis, plane} */, typed = '', origin = null;
  const delta = new THREE.Vector3();

  /** Point under the mouse on the view plane, the locked plane or the locked axis, relative to the centre. */
  const at = (m) => {
    const r = dom.getBoundingClientRect();
    vp.raycaster.setFromCamera(new THREE.Vector2(m.x / r.width * 2 - 1, 1 - m.y / r.height * 2), cam);
    const ray = vp.raycaster.ray;
    if (lock && !lock.plane) {
      const a = AX[lock.axis], w = center.clone().sub(ray.origin), b = a.dot(ray.direction), den = 1 - b * b;
      return den < 1e-6 ? null : a.clone().multiplyScalar((b * ray.direction.dot(w) - a.dot(w)) / den);
    }
    const n = lock ? AX[lock.axis] : cam.getWorldDirection(new THREE.Vector3());
    const p = ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, center), new THREE.Vector3());
    return p ? p.sub(center) : null;
  };
  const constrain = (v) => {
    if (lock?.plane) v.addScaledVector(AX[lock.axis], -v.dot(AX[lock.axis]));
    else if (lock) { const k = v.dot(AX[lock.axis]); v.copy(AX[lock.axis]).multiplyScalar(k); }
    return v;
  };
  const update = () => {
    const num = parseFloat(typed);
    if (typed && Number.isFinite(num)) {
      const a = lock?.plane ? 'XYZ'.replace(lock.axis, '')[0] : lock?.axis || 'X';
      delta.copy(AX[a]).multiplyScalar(num);
      snapper.mark.style.display = 'none';
      snapper.drag.each = null;
    } else {
      const p = at(mouse);
      if (!origin) origin = at(first);
      if (p && origin) delta.copy(p).sub(origin);
      const s = snapper.snapDelta(delta, lock && !lock.plane ? AX[lock.axis] : null);
      if (s) delta.copy(constrain(s));
      else if (snapper.on && snapper.mode === 'grid') { const g = app.settings.get('gridSize'); for (const k of ['x', 'y', 'z']) delta[k] = Math.round(delta[k] / g) * g; }
    }
    o.apply(delta, typed ? null : snapper.drag?.each);
    vp.gizmo.detach();
    vp.requestRender();
    const where = lock ? (lock.plane ? ` on ${'XYZ'.replace(lock.axis, '')}` : ` along ${lock.axis}`) : '';
    app.status(`${o.label}: ${typed ? `[${typed}]` : delta.length().toFixed(3)} m${where}  (${delta.x.toFixed(3)}, ${delta.y.toFixed(3)}, ${delta.z.toFixed(3)})   click/Enter = confirm, Esc/right-click = cancel, X/Y/Z = lock axis (Shift = plane), type a distance, Ctrl = flip snapping`);
  };
  const onMove = (e) => {
    if (vp.fly.looking) return; // middle mouse still looks around
    const r = dom.getBoundingClientRect();
    mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
    snapper.ctrl = e.ctrlKey;
    update();
  };
  const finish = (ok) => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('keydown', onKey, true);
    app.edit.modal = null;
    snapper.ctrl = false;
    const moved = !!snapper.drag?.each?.some((v) => v.length() >= 1e-6);
    snapper.end();
    app.status('');
    if (ok && (delta.length() >= 1e-6 || moved)) o.onEnd();
    else o.onCancel();
  };
  const onDown = (e) => {
    if (e.button === 1) return;
    e.preventDefault(); e.stopImmediatePropagation();
    finish(e.button === 0);
  };
  const onKey = (e) => {
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.code === 'Escape') { stop(); finish(false); return; }
    if (e.code === 'Enter' || e.code === 'NumpadEnter') { stop(); finish(true); return; }
    if (e.ctrlKey || e.altKey) return;
    if (/^Key[XYZ]$/.test(e.code)) {
      stop();
      const axis = e.code[3], plane = e.shiftKey;
      lock = lock && lock.axis === axis && lock.plane === plane ? null : { axis, plane };
      origin = null; // measure again from where the grab began
      delta.set(0, 0, 0);
      update();
    } else if (/^(Digit|Numpad)\d$/.test(e.code)) { stop(); typed += e.code.slice(-1); update(); }
    else if (e.code === 'Period' || e.code === 'NumpadDecimal') { stop(); if (!typed.includes('.')) typed += '.'; update(); }
    else if (e.code === 'Minus' || e.code === 'NumpadSubtract') { stop(); typed = typed.startsWith('-') ? typed.slice(1) : '-' + typed; update(); }
    else if (e.code === 'Backspace') { stop(); typed = typed.slice(0, -1); update(); }
    else if (e.code === 'KeyG') stop();
  };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  app.edit.modal = { finish };
  update();
}

/** G in Object mode: move the selected objects. */
export function grabObjects(app) {
  const objs = app.sm.selection.filter((x) => !x.userData.vf.locked && !x.userData.vf.peerLock);
  if (!objs.length) { app.toast(app.sm.selection.length ? 'The selection is locked' : 'Select something to move', 'warn'); return; }
  const start = objs.map((x) => { x.updateMatrixWorld(); return x.position.clone(); });
  const src = objs.flatMap((x) => finalMesh(x).positions.map((p) => new THREE.Vector3().fromArray(p).applyMatrix4(x.matrixWorld)));
  if (!src.length) src.push(objs[0].position.clone());
  const along = app.links?.allFollowers(objs) || []; // linked objects move too
  const put = (d) => { objs.forEach((x, i) => { x.position.copy(start[i]).add(d); x.updateMatrixWorld(); }); app.events.emit('transform'); };
  startGrab(app, {
    label: 'Move', src, objects: app.sm.objects.filter((x) => x.visible && !objs.includes(x) && !along.includes(x)),
    apply: put,
    onEnd: () => { app.sm.transformsCommitted(objs); app.commit('Move'); app._attachGizmo(); app.events.emit('transform'); },
    onCancel: () => { put(new THREE.Vector3()); app._attachGizmo(); },
  });
}

/** Move vertices of the edited mesh (G in Edit mode, and edge extrude). */
export function grabVerts(app, verts, { label = 'Move vertices', onEnd, onCancel }) {
  const ed = app.edit, obj = ed.obj;
  obj.updateMatrixWorld();
  const mw = obj.matrixWorld.clone(), inv = mw.clone().invert();
  const list = [...verts], local = list.map((v) => ed.mesh.positions[v].slice());
  const src = local.map((p) => new THREE.Vector3().fromArray(p).applyMatrix4(mw));
  startGrab(app, {
    label, src, objects: app.sm.objects.filter((x) => x.visible), editObj: obj, movingVerts: new Set(list),
    apply: (d, each) => {
      const p = new THREE.Vector3();
      list.forEach((v, i) => { p.copy(src[i]).add(each ? each[i] : d).applyMatrix4(inv); ed.mesh.positions[v] = [p.x, p.y, p.z]; });
      app.sm.updateGeometry(obj);
      ed.rebuildOverlay();
    },
    onEnd,
    onCancel: () => {
      list.forEach((v, i) => { ed.mesh.positions[v] = local[i]; });
      if (onCancel) onCancel();
      else { app.sm.updateGeometry(obj); ed.rebuildOverlay(); }
    },
  });
}
