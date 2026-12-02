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
  const { meshes, total } = prepare(objects, o);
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
  return { files, report: { ...total, perObject: meshes.map((m) => m.report) } };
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
