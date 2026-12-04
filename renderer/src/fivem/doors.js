// Custom doors: an object of your own that swings (or slides) in game like the game's doors.
// Set up the way Rockstar's own door props are (values read from ~1200 door archetypes of the game):
//  - its own model, width along local X, the origin where GTA turns or moves it:
//      hinged: on the hinge edge, half way up · sliding: on one edge, at the bottom
//      roll-up: bottom centre · garage: centre
//  - a box collision inside the model (like p_mp_door_01), not part of the room's static collision
//  - archetype flags 604110848 (Dynamic + Enable Door Physics + Use Ambient Scale) and the special attribute
//    of the door kind (7 hinged, 8 sliding, 10 roll-up, 5 garage)
//  - entity flags 0
import * as THREE from 'three';
import { quatToGta, toGta, toApp } from './coords.js';
import { getFivem, setFivem } from './model.js';

export const DOOR_KINDS = {
  hinged: { special: 7, label: 'Hinged (swings)' },
  sliding: { special: 8, label: 'Sliding (to the side)' },
  rollup: { special: 10, label: 'Roll-up (slides up)' },
  garage: { special: 5, label: 'Garage (tilts up)' },
};
// Dynamic + door physics + Use Ambient Scale, as most of the game's doors. (The collision fix was the physics dictionary;
// 67239936, without Use Ambient Scale, left the door lit at full brightness.)
export const DOOR_ARCHETYPE_FLAGS = 604110848;
/** Vertex colour 0 of a door, about what the game's doors have (light from the sky and from lamps, both sides). */
export const DOOR_COLOUR0 = [210, 210, 0, 255];
export const DOOR_MATERIALS = ['WOOD_SOLID_MEDIUM', 'WOOD_SOLID_LARGE', 'WOOD_SOLID_POLISHED', 'METAL_SOLID_MEDIUM', 'METAL_SOLID_LARGE', 'METAL_GARAGE_DOOR', 'GLASS_SHOOT_THROUGH', 'PLASTIC_HOLLOW', 'CONCRETE'];

export const doorOf = (o) => {
  const d = getFivem(o)?.door;
  return d && DOOR_KINDS[d.kind] ? { hinge: 'left', material: 'WOOD_SOLID_MEDIUM', ...d } : null;
};

/**
 * Put an exported mesh into the door's own space.
 * positions / normals: flat GTA coordinates relative to the MLO origin (as buildExportMesh gives them).
 * Returns { positions, normals, position (entity, MLO-local GTA), rotation [w,x,y,z] GTA, box {min,max} local }.
 */
export function doorFrame(ob, door, positions, normals) {
  ob.updateMatrixWorld(true);
  const qa = new THREE.Quaternion();
  ob.matrixWorld.decompose(new THREE.Vector3(), qa, new THREE.Vector3());
  const g = quatToGta(qa); // [w,x,y,z]
  let R = new THREE.Quaternion(g[1], g[2], g[3], g[0]);
  const inv = R.clone().invert(), v = new THREE.Vector3();
  const P = new Float32Array(positions.length), N = new Float32Array(normals?.length || 0);
  for (let i = 0; i < positions.length; i += 3) { v.set(positions[i], positions[i + 1], positions[i + 2]).applyQuaternion(inv); P[i] = v.x; P[i + 1] = v.y; P[i + 2] = v.z; }
  for (let i = 0; i < N.length; i += 3) { v.set(normals[i], normals[i + 1], normals[i + 2]).applyQuaternion(inv); N[i] = v.x; N[i + 1] = v.y; N[i + 2] = v.z; }
  const box = () => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], P[i + k]); max[k] = Math.max(max[k], P[i + k]); }
    return { min, max };
  };
  let b = box();
  // the width must run along X: turn a door modelled along its Y a quarter turn
  if (b.max[1] - b.min[1] > b.max[0] - b.min[0]) {
    for (const A of [P, N]) for (let i = 0; i < A.length; i += 3) { const x = A[i]; A[i] = A[i + 1]; A[i + 1] = -x; }
    R = R.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2));
    b = box();
  }
  const mid = (k) => (b.min[k] + b.max[k]) / 2;
  const side = door.hinge === 'right' ? b.max[0] : b.min[0];
  const pivot = {
    hinged: [side, mid(1), mid(2)],
    sliding: [side, mid(1), b.min[2]],
    rollup: [mid(0), mid(1), b.min[2]],
    garage: [mid(0), mid(1), mid(2)],
  }[door.kind];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) P[i + k] -= pivot[k];
  b = box();
  const pos = new THREE.Vector3(...pivot).applyQuaternion(R);
  return { positions: P, normals: N, position: [pos.x, pos.y, pos.z], rotation: [R.w, R.x, R.y, R.z], box: b };
}

// ------------------------------------------------------------------ editor helpers
/** Where the door turns and how it moves, worked out exactly as the export does (app world space). */
export function doorMotion(o, door) {
  const em = o.geometry.attributes.position, w = new THREE.Vector3(), flat = new Float32Array(em.count * 3);
  o.updateMatrixWorld(true);
  for (let i = 0; i < em.count; i++) { w.fromBufferAttribute(em, i).applyMatrix4(o.matrixWorld); const g = toGta(w); flat.set(g, i * 3); }
  // doorFrame wants MLO-local points; world points with the object's rotation work the same
  const f = doorFrame(o, door, flat, null);
  const R = new THREE.Quaternion(f.rotation[1], f.rotation[2], f.rotation[3], f.rotation[0]);
  const app = (v) => new THREE.Vector3(...toApp([v.x, v.y, v.z]));
  return {
    pivot: new THREE.Vector3(...toApp(f.position)),
    up: app(new THREE.Vector3(0, 0, 1).applyQuaternion(R)),
    along: app(new THREE.Vector3(1, 0, 0).applyQuaternion(R)),
    width: f.box.max[0] - f.box.min[0], height: f.box.max[2] - f.box.min[2],
    leafSign: Math.sign(f.box.max[0] + f.box.min[0]) || 1, // which way the leaf runs from the origin
  };
}

/** Shows how the door moves for 1.6 s (nothing is changed). */
export function previewDoor(app, o) {
  const door = doorOf(o);
  if (!door || o.userData.__doorPreview) return;
  const m = doorMotion(o, door);
  const start = { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() };
  o.userData.__doorPreview = true;
  const parentInv = o.parent ? o.parent.matrixWorld.clone().invert() : new THREE.Matrix4();
  const base = o.matrixWorld.clone(), t0 = performance.now(), T = 1600;
  const step = () => {
    const t = Math.min(1, (performance.now() - t0) / T), s = Math.sin(t * Math.PI); // open and back
    const M = new THREE.Matrix4();
    if (door.kind === 'hinged' || door.kind === 'garage') {
      const axis = door.kind === 'hinged' ? m.up : m.along;
      M.makeTranslation(m.pivot.x, m.pivot.y, m.pivot.z).multiply(new THREE.Matrix4().makeRotationAxis(axis, s * Math.PI * (door.kind === 'hinged' ? 0.45 : -0.45))).multiply(new THREE.Matrix4().makeTranslation(-m.pivot.x, -m.pivot.y, -m.pivot.z));
    } else {
      const d = door.kind === 'sliding' ? m.along.clone().multiplyScalar(-m.leafSign * s * m.width * 0.9) : m.up.clone().multiplyScalar(s * m.height * 0.9);
      M.makeTranslation(d.x, d.y, d.z);
    }
    parentInv.clone().multiply(M.multiply(base)).decompose(o.position, o.quaternion, new THREE.Vector3());
    o.updateMatrixWorld(true);
    app.viewport.requestRender();
    if (t < 1) requestAnimationFrame(step);
    else { o.position.copy(start.p); o.quaternion.copy(start.q); o.scale.copy(start.s); o.updateMatrixWorld(true); delete o.userData.__doorPreview; app.viewport.requestRender(); }
  };
  requestAnimationFrame(step);
}

export function registerDoorCommands(app) {
  app.commands.register({
    name: 'fivem_door',
    description: 'Make objects custom doors that open in game (or kind "none" to make them normal again). kind: hinged | sliding | rollup | garage. hinge: left | right (seen from the front, the object\'s local +Z side in the app; for sliding doors, the edge on the side it slides toward is the other one). material: collision material (WOOD_SOLID_MEDIUM default). Exported as their own model with a box collision inside, archetype flags 604110848, entity flags 0.',
    params: { objects: 'string[] (or object: string)', kind: 'string', hinge: 'string?', material: 'string?' },
    run: (a, p) => {
      const objs = [...(p.objects || []), ...(p.object ? [p.object] : [])].map((r) => { const o = a.sm.resolve(r); if (!o) throw new Error('Object not found: ' + r); return o; });
      if (!objs.length) throw new Error('objects required');
      if (p.kind !== 'none' && !DOOR_KINDS[p.kind]) throw new Error('kind must be hinged, sliding, rollup, garage or none');
      if (p.hinge && !['left', 'right'].includes(p.hinge)) throw new Error('hinge must be left or right');
      for (const o of objs) {
        if (p.kind === 'none') { setFivem(o, { door: null }); continue; }
        const cur = getFivem(o)?.door || {};
        setFivem(o, { type: 'drawable', door: { kind: p.kind, hinge: p.hinge || cur.hinge || 'left', material: p.material || cur.material || 'WOOD_SOLID_MEDIUM' } });
      }
      a.events.emit('scene');
      a.commit(p.kind === 'none' ? 'Not a door' : 'Custom door');
      return objs.map((o) => ({ name: o.name, door: getFivem(o)?.door || null }));
    },
  });
}
