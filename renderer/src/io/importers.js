// File importers → EditMesh objects. OBJ is parsed natively so quads / n-gons survive.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { EditMesh } from '../core/EditMesh.js';
import { base64ToArrayBuffer } from './exporters.js';

export const IMPORT_EXTS = ['obj', 'glb', 'gltf', 'fbx', 'stl', 'ply'];

/**
 * @returns Array<{ name, editMesh, mat }>
 * opts.upAxis: 'Y' | 'Z' — the source file's up axis (Z files are rotated to Y-up)
 */
export async function importFile(filePath, native, opts = {}) {
  const ext = filePath.split('.').pop().toLowerCase();
  let items;
  if (ext === 'obj') items = parseOBJ(await native.readFile(filePath, 'utf8'));
  else {
    const ab = base64ToArrayBuffer(await native.readFile(filePath, 'base64'));
    if (ext === 'glb' || ext === 'gltf') {
      const gltf = await new GLTFLoader().parseAsync(ab, '');
      items = fromObject3D(gltf.scene);
    } else if (ext === 'fbx') items = fromObject3D(new FBXLoader().parse(ab, ''), 0.01); // FBX usually in cm
    else if (ext === 'stl') items = [{ name: 'STL', editMesh: EditMesh.fromBufferGeometry(new STLLoader().parse(ab)) }];
    else if (ext === 'ply') items = [{ name: 'PLY', editMesh: EditMesh.fromBufferGeometry(new PLYLoader().parse(ab)) }];
    else throw new Error('Unsupported import format: ' + ext);
  }
  const base = filePath.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  for (const it of items) {
    if (!it.name || it.name === 'STL' || it.name === 'PLY') it.name = base;
    if (opts.upAxis === 'Z') {
      it.editMesh.positions = it.editMesh.positions.map(([x, y, z]) => [x, z, -y]);
    }
    if (opts.scale && opts.scale !== 1) it.editMesh.positions = it.editMesh.positions.map((p) => p.map((v) => v * opts.scale));
  }
  return items.filter((i) => i.editMesh.faces.length);
}

function fromObject3D(root, unitScale = 1) {
  root.updateMatrixWorld(true);
  const out = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    if (unitScale !== 1) g.scale(unitScale, unitScale, unitScale);
    const em = EditMesh.fromBufferGeometry(g);
    const list = Array.isArray(o.material) ? o.material : [o.material];
    const mats = list.map((m, i) => (m && m.color ? { name: m.name || 'Material.' + i, color: '#' + m.color.getHexString(), roughness: m.roughness ?? 0.6, metalness: m.metalness ?? 0 } : { name: 'Material.' + i }));
    out.push({ name: o.name || 'Mesh', editMesh: em, mats });
  });
  return out;
}

/** Minimal OBJ parser preserving n-gons and UVs. Splits by o/g. */
export function parseOBJ(text) {
  const V = [], VT = [];
  const objects = [];
  let cur = null;
  const begin = (name) => { cur = { name, faces: [], uvs: [] }; objects.push(cur); };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const parts = line.split(/\s+/);
    const k = parts[0];
    if (k === 'v') V.push([+parts[1], +parts[2], +parts[3]]);
    else if (k === 'vt') VT.push([+parts[1], +(parts[2] ?? 0)]);
    else if (k === 'o' || k === 'g') { if (!cur || cur.faces.length) begin(parts.slice(1).join(' ') || 'Object'); else cur.name = parts.slice(1).join(' ') || cur.name; }
    else if (k === 'f') {
      if (!cur) begin('Object');
      const f = [], uv = [];
      let hasUV = true;
      for (const tok of parts.slice(1)) {
        const [vi, ti] = tok.split('/');
        let a = parseInt(vi, 10); a = a < 0 ? V.length + a : a - 1;
        f.push(a);
        if (ti) { let t = parseInt(ti, 10); t = t < 0 ? VT.length + t : t - 1; uv.push(VT[t] ? VT[t].slice() : [0, 0]); } else hasUV = false;
      }
      if (f.length >= 3) { cur.faces.push(f); cur.uvs.push(hasUV ? uv : null); }
    }
  }
  // compact each object's vertex list
  return objects.filter((o) => o.faces.length).map((o) => {
    const remap = new Map(), pos = [];
    const faces = o.faces.map((f) => f.map((vi) => { if (!remap.has(vi)) { remap.set(vi, pos.length); pos.push(V[vi].slice()); } return remap.get(vi); }));
    return { name: o.name, editMesh: new EditMesh(pos, faces, o.uvs) };
  });
}
