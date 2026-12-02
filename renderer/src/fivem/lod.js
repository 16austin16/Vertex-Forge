// LOD generation: decimate an EditMesh with three's SimplifyModifier (meshoptimizer).
import * as THREE from 'three';
import { EditMesh } from '../core/EditMesh.js';

export const LOD_DEFAULT_DIST = { HIGH: 30, MED: 60, LOW: 150, VLOW: 300 };

/**
 * Decimated copy of an EditMesh. ratio = fraction of triangles to keep (0..1).
 * Works on a welded, triangulated, positions-only copy so the simplifier can collapse across faces
 * (UVs are not preserved: the LOD gets the app's box-projected UVs).
 * @returns {Promise<{editMesh: EditMesh, trisBefore:number, trisAfter:number}>}
 */
export async function simplifyEditMesh(em, ratio = 0.5) {
  ratio = Math.min(1, Math.max(0.01, +ratio || 0.5));
  const { SimplifyModifier } = await import('three/addons/modifiers/SimplifyModifier.js');
  // weld + triangulate
  const w = em.clone();
  w.mergeByDistance(1e-5);
  const pos = new Float32Array(w.positions.length * 3);
  w.positions.forEach((p, i) => { pos[i * 3] = p[0]; pos[i * 3 + 1] = p[1]; pos[i * 3 + 2] = p[2]; });
  const index = [];
  w.faces.forEach((f, fi) => { for (const t of w.triangulateCorners(fi)) index.push(f[t[0]], f[t[1]], f[t[2]]); });
  const trisBefore = index.length / 3;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(index);
  const removeVerts = Math.floor(w.positions.length * (1 - ratio));
  const out = removeVerts > 0 ? await new SimplifyModifier().modify(g, removeVerts) : g;
  const res = EditMesh.fromBufferGeometry(out, 1e-6);
  res.uvs = res.faces.map(() => null);
  res.smooth = em.smooth; res.autoSmoothAngle = em.autoSmoothAngle;
  return { editMesh: res, trisBefore, trisAfter: res.triangleCount() };
}
