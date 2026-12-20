// Export-time mesh optimisation: weld, clean, triangulate, de-duplicate.
// Produces compact indexed triangle meshes ready for any writer.
import { finalMesh } from '../core/modifiers.js';
import { cloneShared } from '../core/snapshot.js';
import * as THREE from 'three';

export const DEFAULT_OPT = {
  applyTransforms: true,   // bake object transforms into vertices (world space)
  origin: [0, 0, 0],       // world-space point that becomes (0,0,0) in the file (e.g. MLO origin)
  weld: true,
  weldDistance: 0.0001,
  removeDegenerate: true,
  removeDuplicateFaces: true,
  upAxis: 'Y',             // 'Y' or 'Z' (GTA V / Blender are Z-up)
  scale: 1,
  smoothNormals: null,     // null = use each object's setting
  optimizeVertexCache: true,
};

/**
 * @param {THREE.Mesh} obj  app object (userData.vf.editMesh)
 * @returns {{name, positions, normals, uvs, indices, groups:[{mat,start,count}], mats, colours:{0:Uint8Array RGBA,...}|null, mat, matrix, report}}
 * Indices are sorted by material slot; see docs/MATERIALS_SPEC.md §2.
 */
export function buildExportMesh(obj, opts = {}) {
  const o = { ...DEFAULT_OPT, ...opts };
  const vf = obj.userData.vf;
  const m = finalMesh(obj).clone();
  m._sync();
  const report = { name: obj.name, before: { verts: m.vertexCount, faces: m.faceCount, tris: m.triangleCount() }, welded: 0, degenerate: 0, duplicates: 0 };

  obj.updateMatrixWorld(true);
  // freeze projected (world/box) UVs exactly as the viewport shows them, before any transform baking
  vf.mats.forEach((mat, s) => {
    if (mat.uv?.mode && mat.uv.mode !== 'stored') {
      const faces = new Set(m.faceMat.map((fm, i) => (fm === s ? i : -1)).filter((i) => i >= 0));
      m.bakeUVs(faces, mat.uv, obj.matrixWorld);
    } else {
      // stored mode: faces without UVs still need box UVs at this slot's scale
      const faces = new Set(m.faceMat.map((fm, i) => (fm === s && !m.uvs[i] ? i : -1)).filter((i) => i >= 0));
      if (faces.size) m.bakeUVs(faces, { mode: 'box', scale: mat.uv?.scale || 1 }, obj.matrixWorld);
    }
  });

  let matrix = obj.matrixWorld.clone();
  if (o.applyTransforms) {
    const bake = new THREE.Matrix4().makeTranslation(-o.origin[0], -o.origin[1], -o.origin[2]).multiply(obj.matrixWorld);
    m.applyMatrix(bake);
    matrix = new THREE.Matrix4();
  }

  if (o.weld) report.welded = m.mergeByDistance(o.weldDistance);

  // remove degenerate (zero-area) & duplicate faces (keeping per-face attributes in step)
  const seen = new Set();
  const areaEps = Math.max(1e-12, o.weldDistance * o.weldDistance * 1e-3);
  const recs = [];
  m.faces.forEach((f, fi) => {
    if (o.removeDegenerate && (new Set(f).size < 3 || m.faceArea(fi) <= areaEps)) { report.degenerate++; return; }
    if (o.removeDuplicateFaces) {
      const key = [...f].sort((a, b) => a - b).join(',');
      if (seen.has(key)) { report.duplicates++; return; }
      seen.add(key);
    }
    recs.push(m._rec(fi));
  });
  m._setRecs(recs);
  m.removeUnusedVerts();
  if (o.smoothNormals != null) m.smooth = o.smoothNormals;

  // triangulate (sorted by material) & build a de-duplicated indexed vertex buffer
  const g = m.toBufferGeometry({ allColors: true });
  const P = g.getAttribute('position').array, N = g.getAttribute('normal').array, U = g.getAttribute('uv').array;
  const chans = Object.keys(m.colors).map(Number).sort();
  const C = Object.fromEntries(chans.map((c) => [c, g.getAttribute('vfcolor' + c).array]));
  const n = P.length / 3;
  // which material each corner belongs to (from draw groups)
  const cornerMat = new Int32Array(n);
  for (const gr of g.groups) cornerMat.fill(gr.materialIndex, gr.start, gr.start + gr.count);
  const map = new Map();
  const pos = [], nor = [], uv = [], idx = new Uint32Array(n);
  const cols = Object.fromEntries(chans.map((c) => [c, []]));
  const q = (x) => Math.round(x * 1e5);
  for (let i = 0; i < n; i++) {
    let k = `${cornerMat[i]}|${q(P[3 * i])},${q(P[3 * i + 1])},${q(P[3 * i + 2])},${q(N[3 * i] * 10)},${q(N[3 * i + 1] * 10)},${q(N[3 * i + 2] * 10)},${q(U[2 * i])},${q(U[2 * i + 1])}`;
    for (const c of chans) k += `|${C[c][4 * i]},${C[c][4 * i + 1]},${C[c][4 * i + 2]},${C[c][4 * i + 3]}`;
    let id = map.get(k);
    if (id === undefined) {
      id = pos.length / 3;
      map.set(k, id);
      pos.push(P[3 * i], P[3 * i + 1], P[3 * i + 2]);
      nor.push(N[3 * i], N[3 * i + 1], N[3 * i + 2]);
      uv.push(U[2 * i], U[2 * i + 1]);
      for (const c of chans) cols[c].push(C[c][4 * i], C[c][4 * i + 1], C[c][4 * i + 2], C[c][4 * i + 3]);
    }
    idx[i] = id;
  }
  const groups = g.groups.map((gr) => ({ mat: gr.materialIndex, start: gr.start, count: gr.count }));
  g.dispose();

  // axis conversion & scale
  const positions = new Float32Array(pos), normals = new Float32Array(nor);
  if (o.upAxis === 'Z') {
    for (const arr of [positions, normals]) for (let i = 0; i < arr.length; i += 3) {
      const y = arr[i + 1], z = arr[i + 2];
      arr[i + 1] = -z; arr[i + 2] = y; // Y-up → Z-up (rotate +90° about X)
    }
  }
  if (o.scale !== 1) {
    for (let i = 0; i < positions.length; i++) positions[i] *= o.scale;
    // kept transforms: local points are scaled, so the placement must be too (S·M·S⁻¹ = M with the translation scaled)
    if (!o.applyTransforms) for (const k of [12, 13, 14]) matrix.elements[k] *= o.scale;
  }

  // vertex-cache optimisation per material group
  let indices = idx;
  if (o.optimizeVertexCache) {
    indices = new Uint32Array(idx.length);
    for (const gr of groups) indices.set(optimizeVertexCache(idx.subarray(gr.start, gr.start + gr.count), positions.length / 3), gr.start);
  }

  // vertex colours: RGBA bytes per vertex; unset corners (-1) get the channel default
  let colours = null;
  if (chans.length) {
    colours = {};
    for (const c of chans) {
      const def = c === 0 ? (o.defaultColour0 || [255, 255, 255, 255]) : [0, 0, 0, 255];
      const src = cols[c], out = new Uint8Array(src.length);
      for (let i = 0; i < src.length; i++) out[i] = src[i] < 0 ? def[i % 4] : src[i];
      colours[c] = out;
    }
  }

  const mats = vf.mats.map((x) => cloneShared(x));
  report.after = { verts: positions.length / 3, tris: indices.length / 3, materials: groups.length };
  return { name: obj.name, positions, normals, uvs: new Float32Array(uv), indices, groups, mats, colours, mat: mats[0], matrix, props: vf.props, report };
}

/**
 * Tom Forsyth's linear-speed vertex cache optimisation. Reorders triangles so the
 * GPU post-transform cache is hit more often (cheaper rendering in game engines).
 */
export function optimizeVertexCache(indices, vertexCount, cacheSize = 32) {
  const triCount = indices.length / 3;
  if (triCount < 3) return indices;
  const valence = new Uint32Array(vertexCount);
  for (let i = 0; i < indices.length; i++) valence[indices[i]]++;
  const offsets = new Uint32Array(vertexCount + 1);
  for (let v = 0; v < vertexCount; v++) offsets[v + 1] = offsets[v] + valence[v];
  const adj = new Uint32Array(indices.length), fillPos = offsets.slice(0, vertexCount);
  for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) { const v = indices[3 * t + k]; adj[fillPos[v]++] = t; }
  const remaining = valence.slice();
  const cachePos = new Int32Array(vertexCount).fill(-1);
  const score = new Float32Array(vertexCount);
  const emitted = new Uint8Array(triCount);
  const triScore = new Float32Array(triCount);
  const vScore = (v) => {
    if (remaining[v] === 0) return -1;
    let s = 0;
    const p = cachePos[v];
    if (p >= 0) s = p < 3 ? 0.75 : Math.pow(1 - (p - 3) / (cacheSize - 3), 1.5);
    return s + 2 * Math.pow(remaining[v], -0.5);
  };
  for (let v = 0; v < vertexCount; v++) score[v] = vScore(v);
  for (let t = 0; t < triCount; t++) triScore[t] = score[indices[3 * t]] + score[indices[3 * t + 1]] + score[indices[3 * t + 2]];
  let cache = [];
  const out = new Uint32Array(indices.length);
  let outN = 0, scanFrom = 0;
  let best = -1;
  for (let emittedCount = 0; emittedCount < triCount; emittedCount++) {
    if (best < 0) { // fall back to a linear scan for the next un-emitted triangle with the best score
      let bs = -Infinity;
      for (let t = scanFrom; t < triCount; t++) if (!emitted[t] && triScore[t] > bs) { bs = triScore[t]; best = t; }
      while (scanFrom < triCount && emitted[scanFrom]) scanFrom++;
    }
    const t = best;
    emitted[t] = 1;
    const tv = [indices[3 * t], indices[3 * t + 1], indices[3 * t + 2]];
    out[outN++] = tv[0]; out[outN++] = tv[1]; out[outN++] = tv[2];
    for (const v of tv) {
      remaining[v]--;
      // remove t from v's adjacency
      const s = offsets[v], e = s + remaining[v] + 1;
      for (let i = s; i < e; i++) if (adj[i] === t) { adj[i] = adj[e - 1]; break; }
    }
    cache = [...tv, ...cache.filter((v) => !tv.includes(v))];
    const evicted = cache.slice(cacheSize);
    cache = cache.slice(0, cacheSize);
    for (const v of evicted) cachePos[v] = -1;
    cache.forEach((v, i) => (cachePos[v] = i));
    const touched = new Set([...cache, ...evicted]);
    best = -1;
    let bs = -Infinity;
    for (const v of touched) {
      score[v] = vScore(v);
    }
    for (const v of touched) {
      const s = offsets[v];
      for (let i = s; i < s + remaining[v]; i++) {
        const tt = adj[i];
        triScore[tt] = score[indices[3 * tt]] + score[indices[3 * tt + 1]] + score[indices[3 * tt + 2]];
        if (triScore[tt] > bs) { bs = triScore[tt]; best = tt; }
      }
    }
  }
  return out;
}

export function exportMeshToGeometry(em) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(em.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(em.normals, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(em.uvs, 2));
  g.setIndex(new THREE.BufferAttribute(em.indices, 1));
  return g;
}
