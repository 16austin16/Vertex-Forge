// Viewport look of FiveM helper objects (rooms, portals, collision, entity markers, LODs).
// Persistent parts (colour / opacity / double-sided) go through sm.setMaterial so they survive undo & save;
// non-persistent tweaks (back-face-only rooms, depthWrite) are re-applied by refreshStyles() on scene changes.
import * as THREE from 'three';
import { getFivem } from './model.js';

export const STYLE = {
  room: { color: '#4aa3ff', opacity: 0.12, doubleSided: false, roughness: 1, metalness: 0 },
  portal: { color: '#00e5ff', opacity: 0.4, doubleSided: true, roughness: 1, metalness: 0 },
  collision: { color: '#ff9a2e', opacity: 0.35, doubleSided: false, roughness: 1, metalness: 0 },
  exterior_col: { color: '#7ed957', opacity: 0.35, doubleSided: false, roughness: 1, metalness: 0 },
  entity: { color: '#e040fb', opacity: 0.85, doubleSided: false, roughness: 0.5, metalness: 0 },
};
const STYLE_KEYS = ['color', 'opacity', 'doubleSided', 'roughness', 'metalness'];

/** Apply (or remove) the helper look for an object, saving / restoring its original material. Returns true if changed. */
export function applyStyle(app, obj) {
  const vf = obj.userData.vf;
  const type = getFivem(obj)?.type;
  const st = type === 'entity' && vf.props.realModel ? null : STYLE[type]; // a prop showing its real model keeps its own look
  if (st) {
    const same = STYLE_KEYS.every((k) => vf.mat[k] === st[k]);
    if (!vf.props.fivemOrigMat) vf.props.fivemOrigMat = pick(vf.mat);
    if (!same) { app.sm.setMaterial(obj, { ...st }, 'all'); return true; }
    return false;
  }
  if (vf.props.fivemOrigMat) {
    const orig = vf.props.fivemOrigMat;
    delete vf.props.fivemOrigMat;
    app.sm.setMaterial(obj, orig, 'all');
    return true;
  }
  return false;
}

function pick(m) { const o = {}; for (const k of STYLE_KEYS) o[k] = m[k]; return o; }

/** Non-persistent material tweaks; cheap, call on every scene change. */
export function refreshStyles(app) {
  let changed = false;
  for (const o of app.sm.objects) {
    const t = getFivem(o)?.type;
    const ms = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of ms) {
    if (!m) continue;
    if (t === 'room') {
      // back faces only: rooms never block clicks on the geometry inside them
      if (m.side !== THREE.BackSide || m.depthWrite) { m.side = THREE.BackSide; m.depthWrite = false; m.needsUpdate = true; changed = true; }
      if (o.renderOrder !== 2) { o.renderOrder = 2; o.castShadow = o.receiveShadow = false; changed = true; }
    } else if (t === 'portal' || t === 'collision' || t === 'exterior_col') {
      if (m.depthWrite) { m.depthWrite = false; m.needsUpdate = true; changed = true; }
      if ((t === 'collision' || t === 'exterior_col') && m.polygonOffsetFactor !== -1) { m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -4; m.needsUpdate = true; changed = true; }
      if (o.renderOrder !== 3) { o.renderOrder = 3; o.castShadow = o.receiveShadow = false; changed = true; }
    }
    }
  }
  if (changed) app.viewport?.requestRender?.();
  return changed;
}

/** Style every FiveM object (used on enable / after load). */
export function styleAll(app) {
  let n = 0;
  for (const o of app.sm.objects) if (getFivem(o) || o.userData.vf.props.fivemOrigMat) { if (applyStyle(app, o)) n++; }
  refreshStyles(app);
  return n;
}
