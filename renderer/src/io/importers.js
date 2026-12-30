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
      items = await fromObject3D(gltf.scene, 1, true);
    } else if (ext === 'fbx') items = await fromObject3D(new FBXLoader().parse(ab, ''), 0.01); // FBX usually in cm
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

/** A loaded texture as a data URL (each image once). glTF images start at the top: with its UVs turned over they are stored the usual way up. */
async function dataUrl(tex, done) {
  const im = tex?.image;
  if (!im) return null;
  if (!done.has(im)) done.set(im, (async () => {
    if (im.decode && !im.complete) await new Promise((ok) => { im.onload = im.onerror = ok; setTimeout(ok, 8000); });
    const w = im.naturalWidth || im.width, h = im.naturalHeight || im.height;
    if (!w || !h) return null;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    try { c.getContext('2d').drawImage(im, 0, 0); return c.toDataURL('image/png'); } catch (e) { console.warn('[import] texture', e); return null; }
  })());
  return done.get(im);
}

/** Models coloured by their vertices only: the viewport shows material colours, so each colour becomes a slot (up to 32, then the average). */
function colourSlots(em, mats, list) {
  const cols = em.colors[0];
  if (!cols) return;
  list.forEach((m, slot) => {
    if (!m?.vertexColors || mats[slot]?.map) return;
    const by = new Map(), all = [0, 0, 0], base = m.color || new THREE.Color(1, 1, 1);
    let n = 0;
    em.faceMat.forEach((s, fi) => {
      if (s !== slot || !cols[fi]) return;
      const c = [0, 1, 2].map((k) => cols[fi].reduce((a, x) => a + x[k], 0) / cols[fi].length);
      c.forEach((x, k) => { all[k] += x; }); n++;
      const hex = new THREE.Color(...c.map((x) => Math.round(x / 4) * 4 / 255)).multiply(base).getHexString();
      if (!by.has(hex)) by.set(hex, []);
      by.get(hex).push(fi);
    });
    if (!n) return;
    if (by.size > 32) { mats[slot].color = '#' + new THREE.Color(...all.map((x) => x / n / 255)).multiply(base).getHexString(); return; }
    [...by].forEach(([hex, faces], i) => {
      if (!i) { mats[slot].color = '#' + hex; return; }
      mats.push({ ...mats[slot], name: `${mats[slot].name} ${i + 1}`, color: '#' + hex });
      for (const fi of faces) em.faceMat[fi] = mats.length - 1;
    });
  });
}

async function fromObject3D(root, unitScale = 1, gltf = false) {
  root.updateMatrixWorld(true);
  const out = [], done = new Map(), meshes = [];
  root.traverse((o) => { if (o.isMesh) meshes.push(o); });
  for (const o of meshes) {
    const g = o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    if (unitScale !== 1) g.scale(unitScale, unitScale, unitScale);
    const em = EditMesh.fromBufferGeometry(g);
    const list = Array.isArray(o.material) ? o.material : [o.material];
    // texture placement: shift, scale and turn are worked into the UVs; glTF counts V from the top
    em.uvs = em.uvs.map((f, fi) => {
      const t = list[em.faceMat[fi]]?.map;
      if (!f) return f;
      if (t?.matrixAutoUpdate) t.updateMatrix();
      return f.map(([u, v]) => { const p = new THREE.Vector2(u, v); if (t) p.applyMatrix3(t.matrix); return [p.x, gltf ? 1 - p.y : p.y]; });
    });
    const mats = [];
    for (const [i, m] of list.entries()) {
      if (!m?.color) { mats.push({ name: 'Material.' + i }); continue; }
      const glow = m.emissive && m.emissive.getHex() && (m.emissiveIntensity ?? 1) > 0 && !m.emissiveMap;
      const map = await dataUrl(m.map, done), normalMap = await dataUrl(m.normalMap, done);
      mats.push({ name: m.name || 'Material.' + i, color: '#' + (glow && !m.color.getHex() ? m.emissive : m.color).getHexString(), roughness: m.roughness ?? 0.6, metalness: m.metalness ?? 0, opacity: m.transparent ? m.opacity : 1, doubleSided: m.side === THREE.DoubleSide,
        ...(map && { map }), ...(normalMap && { normalMap }), ...(glow && { emissive: Math.max(1, m.emissiveIntensity ?? 1) }), uv: { mode: 'stored', scale: 1 } });
    }
    colourSlots(em, mats, list);
    out.push({ name: o.name || 'Mesh', editMesh: em, mats });
  }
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
