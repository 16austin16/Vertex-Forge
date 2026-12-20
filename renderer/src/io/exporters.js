// File exporters. Every export runs through buildExportMesh() → triangulated + optimised.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { buildExportMesh, exportMeshToGeometry, DEFAULT_OPT } from './optimize.js';

export const EXPORT_FORMATS = {
  obj: { label: 'Wavefront OBJ (+MTL)', ext: 'obj' },
  glb: { label: 'glTF Binary (.glb)', ext: 'glb' },
  gltf: { label: 'glTF (.gltf, embedded)', ext: 'gltf' },
  stl: { label: 'STL (binary)', ext: 'stl' },
  ply: { label: 'PLY (binary)', ext: 'ply' },
};

/** Roblox: 1 stud = 0.28 m (Roblox's own avatar scale). */
export const STUD = 0.28;

/**
 * Ready-made export settings. Each preset fills the export dialog / `export` command options.
 * Roblox Studio's 3D Importer simplifies (and can distort) any mesh over about 20,000 triangles, and parts can't be
 * bigger than 2048 studs, so the preset splits big meshes and warns about oversize parts.
 */
export const EXPORT_PRESETS = {
  roblox: {
    label: 'Roblox Studio',
    format: 'glb',
    formats: ['glb', 'obj'],
    opts: { upAxis: 'Y', applyTransforms: false, scale: 1 / STUD, splitTris: 20000, maxTextureSize: 1024, maxPartSize: 2048, unit: 'studs' },
    hint: 'Sizes are written in studs (1 stud = 0.28 m). In Studio\'s 3D Importer set File Dimensions → Scale Unit to Stud. Each object becomes its own MeshPart (with .glb its pivot is the object\'s origin); meshes over 20,000 triangles are split into parts so Studio does not simplify them, and textures are limited to 1024 px.',
  },
};

/** Options for a preset and format. OBJ has no object transforms, so its points are always written in place. */
export function presetOptions(name, format) {
  const p = EXPORT_PRESETS[name];
  if (!p) throw new Error('Unknown export preset: ' + name + ' (known: ' + Object.keys(EXPORT_PRESETS).join(', ') + ')');
  const f = format || p.format;
  if (!p.formats.includes(f)) throw new Error(`The ${p.label} preset exports ${p.formats.join(' or ')}, not ${f}`);
  return { format: f, opts: { ...p.opts, ...(f === 'obj' ? { applyTransforms: true } : {}) } };
}

const sanitize = (s) => String(s).replace(/[^\w.-]+/g, '_');
const basename = (p) => p.replace(/^.*[\\/]/, '');
const dirname = (p) => p.replace(/[\\/][^\\/]*$/, '');
const stripExt = (p) => p.replace(/\.[^.\\/]+$/, '');

/** Prepare optimised meshes for a set of objects. */
export function prepare(objects, opts) {
  const meshes = objects.map((o) => buildExportMesh(o, opts));
  const total = meshes.reduce((t, m) => {
    t.before.verts += m.report.before.verts; t.before.tris += m.report.before.tris; t.before.faces += m.report.before.faces;
    t.after.verts += m.report.after.verts; t.after.tris += m.report.after.tris;
    t.welded += m.report.welded; t.degenerate += m.report.degenerate; t.duplicates += m.report.duplicates;
    return t;
  }, { before: { verts: 0, faces: 0, tris: 0 }, after: { verts: 0, tris: 0 }, welded: 0, degenerate: 0, duplicates: 0 });
  return { meshes, total };
}

/**
 * Export objects to a file. Returns { files:[...], report }.
 * native = { writeFile(path, data, encoding) }
 */
export async function exportObjects(objects, filePath, format, opts, native) {
  if (!objects.length) throw new Error('Nothing to export');
  const o = { ...DEFAULT_OPT, ...opts };
  if (format === 'glb' || format === 'gltf') o.upAxis = 'Y'; // glTF is Y-up by spec; importers convert
  if (format === 'gltf' || format === 'glb') o.applyTransforms = opts.applyTransforms ?? false;
  const prepared = prepare(objects, o);
  const { total } = prepared;
  let meshes = prepared.meshes;
  const warnings = [];
  if (o.splitTris > 0) {
    meshes = meshes.flatMap((m) => {
      const parts = splitMesh(m, o.splitTris);
      if (parts.length > 1) warnings.push(`${m.name}: ${(m.indices.length / 3).toLocaleString()} triangles, split into ${parts.length} parts (${parts.map((p) => p.name).join(', ')})`);
      return parts;
    });
  }
  if (o.maxPartSize > 0) {
    for (const m of meshes) {
      const s = meshSize(m), big = Math.max(...s);
      if (big > o.maxPartSize) warnings.push(`${m.name}: ${s.map((x) => Math.round(x)).join(' × ')} ${o.unit || 'units'}, bigger than the ${o.maxPartSize} limit. Split it into smaller objects.`);
    }
  }
  if (o.maxTextureSize > 0) {
    const done = new Map(); // the same image is shrunk once
    const cap = (u) => { if (!done.has(u)) done.set(u, capTexture(u, o.maxTextureSize)); return done.get(u); };
    for (const m of meshes) for (const mm of m.mats || [m.mat]) for (const k of ['map', 'normalMap', 'specMap']) if (typeof mm?.[k] === 'string' && mm[k].startsWith('data:image/')) mm[k] = await cap(mm[k]);
  }
  const files = [];
  if (format === 'obj') {
    const { obj, mtl, textures } = writeOBJ(meshes, basename(stripExt(filePath)) + '.mtl');
    await native.writeFile(filePath, obj);
    await native.writeFile(stripExt(filePath) + '.mtl', mtl);
    files.push(filePath, stripExt(filePath) + '.mtl');
    for (const t of textures) {
      const p = dirname(filePath) + '/' + t.file;
      await native.writeFile(p, t.base64, 'base64');
      files.push(p);
    }
  } else if (format === 'glb' || format === 'gltf') {
    const data = await writeGLTF(meshes, format === 'glb');
    if (format === 'glb') await native.writeFile(filePath, arrayBufferToBase64(data), 'base64');
    else await native.writeFile(filePath, JSON.stringify(data, null, 1));
    files.push(filePath);
  } else if (format === 'stl') {
    await native.writeFile(filePath, arrayBufferToBase64(writeSTL(meshes)), 'base64');
    files.push(filePath);
  } else if (format === 'ply') {
    await native.writeFile(filePath, arrayBufferToBase64(writePLY(meshes)), 'base64');
    files.push(filePath);
  } else throw new Error('Unknown export format: ' + format);
  return { files, report: { ...total, perObject: meshes.map((m) => m.report), warnings } };
}

/** Size of a mesh's own points (x, y, z extent) in file units, including the object's own scale. */
function meshSize(m) {
  const P = m.positions, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const sc = new THREE.Vector3(); m.matrix.decompose(new THREE.Vector3(), new THREE.Quaternion(), sc);
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[i + k]); hi[k] = Math.max(hi[k], P[i + k]); }
  if (!P.length) return [0, 0, 0];
  const s = [Math.abs(sc.x), Math.abs(sc.y), Math.abs(sc.z)];
  return hi.map((h, k) => (h - lo[k]) * s[k]);
}

/**
 * Split an export mesh into parts of at most maxTris triangles. Parts are cut in half along the longest side
 * again and again, so each part is a compact piece of the model; triangles stay sorted by material.
 */
export function splitMesh(m, maxTris) {
  const triCount = m.indices.length / 3;
  if (triCount <= maxTris) return [m];
  const I = m.indices, P = m.positions;
  const triMat = new Int32Array(triCount);
  for (const g of m.groups || []) triMat.fill(g.mat, g.start / 3, (g.start + g.count) / 3);
  const cen = new Float32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) cen[3 * t + k] = (P[3 * I[3 * t] + k] + P[3 * I[3 * t + 1] + k] + P[3 * I[3 * t + 2] + k]) / 3;
  const pieces = [];
  const cut = (tris) => {
    if (tris.length <= maxTris) return pieces.push(tris);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const t of tris) for (let k = 0; k < 3; k++) { const v = cen[3 * t + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
    const ax = [0, 1, 2].reduce((b, k) => (hi[k] - lo[k] > hi[b] - lo[b] ? k : b), 0);
    const sorted = Array.from(tris).sort((a, b) => cen[3 * a + ax] - cen[3 * b + ax]);
    const half = sorted.length >> 1;
    cut(sorted.slice(0, half)); cut(sorted.slice(half));
  };
  cut(Array.from({ length: triCount }, (_, i) => i));
  const pad = String(pieces.length).length;
  return pieces.map((tris, pi) => {
    tris.sort((a, b) => triMat[a] - triMat[b] || a - b);
    const remap = new Map(), idx = new Uint32Array(tris.length * 3), groups = [];
    const pos = [], nor = [], uv = [], cols = m.colours ? Object.fromEntries(Object.keys(m.colours).map((c) => [c, []])) : null;
    tris.forEach((t, j) => {
      const mat = triMat[t];
      if (!groups.length || groups[groups.length - 1].mat !== mat) groups.push({ mat, start: j * 3, count: 0 });
      groups[groups.length - 1].count += 3;
      for (let c = 0; c < 3; c++) {
        const v = I[3 * t + c];
        let n = remap.get(v);
        if (n === undefined) {
          n = remap.size; remap.set(v, n);
          pos.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]);
          nor.push(m.normals[3 * v], m.normals[3 * v + 1], m.normals[3 * v + 2]);
          uv.push(m.uvs[2 * v], m.uvs[2 * v + 1]);
          if (cols) for (const ch in cols) for (let q = 0; q < 4; q++) cols[ch].push(m.colours[ch][4 * v + q]);
        }
        idx[3 * j + c] = n;
      }
    });
    const name = `${m.name}_${String(pi + 1).padStart(pad, '0')}`;
    const colours = cols ? Object.fromEntries(Object.entries(cols).map(([c, a]) => [c, new Uint8Array(a)])) : null;
    return {
      ...m, name, positions: new Float32Array(pos), normals: new Float32Array(nor), uvs: new Float32Array(uv), indices: idx, groups, colours,
      report: { ...m.report, name, before: { ...m.report.before }, after: { verts: remap.size, tris: tris.length, materials: groups.length } },
    };
  });
}

/** A texture no bigger than max px on its longest side (as a data URL); smaller ones are returned unchanged. */
async function capTexture(url, max) {
  if (!max) return url;
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read a texture')); i.src = url; });
  const big = Math.max(img.naturalWidth, img.naturalHeight);
  if (big <= max) return url;
  const k = max / big, c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

// ---------- OBJ ----------
export function writeOBJ(meshes, mtlName) {
  const lines = ['# Vertex Forge OBJ export (triangulated, optimised)', `mtllib ${mtlName}`];
  const mtl = ['# Vertex Forge MTL'];
  const textures = [];
  const matNames = new Map();
  const nameFor = (mat) => {
    const key = JSON.stringify(mat);
    let matName = matNames.get(key);
    if (matName) return matName;
    matName = sanitize(mat.name || 'Material');
    while ([...matNames.values()].includes(matName)) matName += '_';
    matNames.set(key, matName);
    const c = new THREE.Color(mat.color);
    mtl.push('', `newmtl ${matName}`, `Kd ${c.r.toFixed(4)} ${c.g.toFixed(4)} ${c.b.toFixed(4)}`, 'Ka 0 0 0', 'Ks 0.1 0.1 0.1', `d ${mat.opacity ?? 1}`, 'illum 2');
    for (const [key2, stmt, suffix] of [['map', 'map_Kd', ''], ['normalMap', 'norm', '_n'], ['specMap', 'map_Ks', '_s']]) {
      const mt = mat[key2] && /^data:image\/(\w+);base64,(.*)$/.exec(mat[key2]);
      if (!mt) continue;
      const file = `${matName}${suffix}.${mt[1] === 'jpeg' ? 'jpg' : mt[1]}`;
      textures.push({ file, base64: mt[2] });
      mtl.push(`${stmt} ${file}`);
    }
    return matName;
  };
  let vOff = 1;
  for (const m of meshes) {
    lines.push('', `o ${sanitize(m.name)}`);
    const P = m.positions, N = m.normals, U = m.uvs;
    for (let i = 0; i < P.length; i += 3) lines.push(`v ${fmt(P[i])} ${fmt(P[i + 1])} ${fmt(P[i + 2])}`);
    for (let i = 0; i < U.length; i += 2) lines.push(`vt ${fmt(U[i])} ${fmt(U[i + 1])}`);
    for (let i = 0; i < N.length; i += 3) lines.push(`vn ${fmt(N[i])} ${fmt(N[i + 1])} ${fmt(N[i + 2])}`);
    lines.push('s off');
    const I = m.indices;
    const groups = m.groups?.length ? m.groups : [{ mat: 0, start: 0, count: I.length }];
    for (const gr of groups) {
      lines.push(`usemtl ${nameFor((m.mats || [m.mat])[gr.mat] || m.mat)}`);
      for (let i = gr.start; i < gr.start + gr.count; i += 3) {
        const a = I[i] + vOff, b = I[i + 1] + vOff, c = I[i + 2] + vOff;
        lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
      }
    }
    vOff += P.length / 3;
  }
  return { obj: lines.join('\n') + '\n', mtl: mtl.join('\n') + '\n', textures };
}

const fmt = (x) => (Math.abs(x) < 1e-9 ? '0' : Number(x.toFixed(6)).toString());

// ---------- glTF ----------
async function writeGLTF(meshes, binary) {
  const scene = new THREE.Scene();
  const texLoader = new THREE.TextureLoader();
  const makeMat = async (mm) => {
    const mat = new THREE.MeshStandardMaterial({
      name: mm.name, color: new THREE.Color(mm.color), roughness: mm.roughness, metalness: mm.metalness,
      transparent: (mm.opacity ?? 1) < 1, opacity: mm.opacity ?? 1, side: mm.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    });
    for (const [key, slot, srgb] of [['map', 'map', true], ['normalMap', 'normalMap', false]]) {
      if (!mm[key]) continue;
      const tex = await texLoader.loadAsync(mm[key]);
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.flipY = false;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      mat[slot] = tex;
    }
    return mat;
  };
  for (const m of meshes) {
    const mats = m.mats || [m.mat];
    const geo = exportMeshToGeometry(m);
    if (m.colours?.[0]) geo.setAttribute('color', new THREE.BufferAttribute(m.colours[0], 4, true));
    for (const gr of m.groups || []) geo.addGroup(gr.start, gr.count, gr.mat);
    const used = [...new Set((m.groups || [{ mat: 0 }]).map((g) => g.mat))];
    const matList = await Promise.all(mats.map((mm, i) => (used.includes(i) ? makeMat(mm) : new THREE.MeshStandardMaterial())));
    const mesh = new THREE.Mesh(geo, m.groups?.length > 1 ? matList : matList[m.groups?.[0]?.mat ?? 0]);
    mesh.name = m.name;
    m.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
    if (m.props && Object.keys(m.props).length) mesh.userData = { vertexForge: m.props };
    scene.add(mesh);
  }
  return new GLTFExporter().parseAsync(scene, { binary, onlyVisible: false });
}

// ---------- STL ----------
function writeSTL(meshes) {
  const triCount = meshes.reduce((n, m) => n + m.indices.length / 3, 0);
  const buf = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buf);
  const header = 'Vertex Forge STL export';
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, triCount, true);
  let off = 84;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (const m of meshes) {
    const P = m.positions, I = m.indices;
    for (let i = 0; i < I.length; i += 3) {
      a.fromArray(P, I[i] * 3); b.fromArray(P, I[i + 1] * 3); c.fromArray(P, I[i + 2] * 3);
      n.subVectors(c, b).cross(new THREE.Vector3().subVectors(a, b)).normalize();
      for (const v of [n, a, b, c]) { dv.setFloat32(off, v.x, true); dv.setFloat32(off + 4, v.y, true); dv.setFloat32(off + 8, v.z, true); off += 12; }
      dv.setUint16(off, 0, true); off += 2;
    }
  }
  return buf;
}

// ---------- PLY ----------
function writePLY(meshes) {
  const vCount = meshes.reduce((n, m) => n + m.positions.length / 3, 0);
  const fCount = meshes.reduce((n, m) => n + m.indices.length / 3, 0);
  const header = `ply\nformat binary_little_endian 1.0\ncomment Vertex Forge\nelement vertex ${vCount}\nproperty float x\nproperty float y\nproperty float z\nproperty float nx\nproperty float ny\nproperty float nz\nproperty float s\nproperty float t\nelement face ${fCount}\nproperty list uchar int vertex_indices\nend_header\n`;
  const hb = new TextEncoder().encode(header);
  const buf = new ArrayBuffer(hb.length + vCount * 32 + fCount * 13);
  new Uint8Array(buf).set(hb);
  const dv = new DataView(buf);
  let off = hb.length;
  for (const m of meshes) for (let i = 0; i < m.positions.length / 3; i++) {
    for (const v of [m.positions[3 * i], m.positions[3 * i + 1], m.positions[3 * i + 2], m.normals[3 * i], m.normals[3 * i + 1], m.normals[3 * i + 2], m.uvs[2 * i], m.uvs[2 * i + 1]]) { dv.setFloat32(off, v, true); off += 4; }
  }
  let base = 0;
  for (const m of meshes) {
    for (let i = 0; i < m.indices.length; i += 3) {
      dv.setUint8(off, 3); off += 1;
      for (let k = 0; k < 3; k++) { dv.setInt32(off, m.indices[i + k] + base, true); off += 4; }
    }
    base += m.positions.length / 3;
  }
  return buf;
}

export function arrayBufferToBase64(ab) {
  const bytes = new Uint8Array(ab);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function base64ToArrayBuffer(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out.buffer;
}
