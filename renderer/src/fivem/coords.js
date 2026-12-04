// App <-> GTA coordinate conversion.
//
// App space: Y-up, metres (three.js convention).
// GTA space: Z-up, metres.
//   gta = (x, -z, y)        app = (X, Z, -Y)
// This mapping is a proper rotation (+90 deg about X), so it preserves handedness and
// polygon winding (CCW stays CCW).
//
// Quaternions are plain arrays [w, x, y, z] (the order used by GTA / CodeWalker / Blender).
//   q_gta = R * q_app * R^-1, with R = rotation of +90 deg about X
//   q_app = R^-1 * q_gta * R
import { finalMesh } from '../core/modifiers.js';
import * as THREE from 'three';

const S = Math.SQRT1_2;
/** +90 deg about X (app -> gta). */
const R = new THREE.Quaternion(S, 0, 0, S);
const RI = R.clone().invert();

const arr = (v) => (Array.isArray(v) ? v : v && v.isVector3 ? [v.x, v.y, v.z] : [v.x, v.y, v.z]);
const qarr = (q) => (Array.isArray(q) ? q : [q.w, q.x, q.y, q.z]); // THREE.Quaternion -> wxyz

/** App (Y-up) point/vector -> GTA (Z-up) [x, y, z]. Accepts [x,y,z] or {x,y,z}. */
export function toGta(v) {
  const [x, y, z] = arr(v);
  return [x, -z, y];
}

/** GTA (Z-up) point/vector -> app (Y-up) [x, y, z]. Accepts [x,y,z] or {x,y,z}. */
export function toApp(v) {
  const [X, Y, Z] = arr(v);
  return [X, Z, -Y];
}

/** App-space rotation (THREE.Quaternion or [w,x,y,z]) -> GTA-space [w,x,y,z]. */
export function quatToGta(q) {
  const [w, x, y, z] = qarr(q);
  const out = R.clone().multiply(new THREE.Quaternion(x, y, z, w)).multiply(RI);
  return canon([out.w, out.x, out.y, out.z]);
}

/** GTA-space rotation [w,x,y,z] (or a THREE.Quaternion holding GTA values) -> app-space [w,x,y,z]. */
export function quatToApp(q) {
  const [w, x, y, z] = qarr(q);
  const out = RI.clone().multiply(new THREE.Quaternion(x, y, z, w)).multiply(R);
  return canon([out.w, out.x, out.y, out.z]);
}

/** [w,x,y,z] -> THREE.Quaternion. */
export function wxyzToThree(q) { return new THREE.Quaternion(q[1], q[2], q[3], q[0]); }
/** THREE.Quaternion -> [w,x,y,z]. */
export function threeToWxyz(q) { return [q.w, q.x, q.y, q.z]; }

/** GTA heading (degrees, rotation about GTA +Z, CCW seen from above) -> GTA quaternion [w,x,y,z]. */
export function headingToQuat(deg) {
  const h = THREE.MathUtils.degToRad(deg) / 2;
  return [Math.cos(h), 0, 0, Math.sin(h)];
}

/** GTA quaternion [w,x,y,z] -> heading in degrees (yaw about +Z), range (-180, 180]. */
export function quatToHeading(q) {
  const [w, x, y, z] = q;
  return THREE.MathUtils.radToDeg(Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)));
}

/** Conjugate (inverse of a unit quaternion) — ymap entity rotations are stored inverted. */
export function quatInvert(q) { return [q[0], -q[1], -q[2], -q[3]]; }

// keep w >= 0 so values are stable / comparable
function canon(q) {
  const s = q[0] < 0 ? -1 : 1;
  return q.map((c) => { const v = c * s; return Math.abs(v) < 1e-12 ? 0 : v; });
}

/** World position (GTA) of an app object. */
export function objectPosGta(obj) {
  obj.updateMatrixWorld();
  const p = new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld);
  return toGta(p);
}

/** World rotation (GTA, [w,x,y,z]) of an app object. */
export function objectQuatGta(obj) {
  obj.updateMatrixWorld();
  const q = new THREE.Quaternion();
  obj.matrixWorld.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  return quatToGta(q);
}

/**
 * World-space mesh of an object in GTA coordinates (for exporters).
 * Returns { positions: [[x,y,z]] (GTA world), faces: [[i..]] (CCW front, unchanged) }.
 * Pass origin (GTA [x,y,z]) to get positions relative to it (e.g. the MLO origin).
 */
export function objectMeshGta(obj, origin = null) {
  obj.updateMatrixWorld();
  const em = finalMesh(obj);
  const v = new THREE.Vector3();
  const o = origin || [0, 0, 0];
  const det = obj.matrixWorld.determinant();
  const positions = em.positions.map((p) => {
    const g = toGta(v.fromArray(p).applyMatrix4(obj.matrixWorld));
    return [g[0] - o[0], g[1] - o[1], g[2] - o[2]];
  });
  const faces = em.faces.map((f) => (det < 0 ? f.slice().reverse() : f.slice()));
  return { positions, faces };
}
