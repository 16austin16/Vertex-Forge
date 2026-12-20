// Live link to Roblox Studio. While it is on, the main process serves a read-only view of the scene on
// 127.0.0.1:<bridge port + 1>; the Vertex Forge Link plugin in Studio polls it and rebuilds what changed.
//   GET /vf/state?rev=R  → { rev, objects } (or { rev, same: true } when nothing changed)
//   GET /vf/mesh?key=K   → one mesh piece: { verts, uvs, normals, tris } (studs, centred on the piece)
//   GET /vf/image?key=K[&size=full] → one SurfaceAppearance map: { w, h, rgba } (raw RGBA bytes, base64);
//                                     size=full (for Keep, which uploads it) is up to 1024 px, Roblox's limit
// Roblox parts (Add → Roblox Part, unedited, untextured) become real Parts; everything else becomes
// MeshParts built in Studio from the mesh data (a live preview: use Export for the final import).
import * as THREE from 'three';
import { STUD, surfaceMaps, matKey, hashStr, splitMesh } from '../io/exporters.js';
import { buildExportMesh, DEFAULT_OPT } from '../io/optimize.js';
import { modsOf } from '../core/modifiers.js';
import { fidelityOf } from './collision.js';
import { accessoryOf, ATTACHMENTS } from './avatar.js';

export const SHAPES = { rb_block: 'Block', rb_wedge: 'Wedge', rb_cornerwedge: 'CornerWedge', rb_cylinder: 'Cylinder', rb_sphere: 'Ball' };
const MAX_IMAGE = 512; // live preview maps
const MAX_IMAGE_KEPT = 1024; // maps uploaded by the plugin's Keep (Roblox's image size limit)
const r4 = (x) => Math.round(x * 1e4) / 1e4;

export class RobloxLink {
  constructor(app, parts) {
    this.app = app;
    this.parts = parts; // ROBLOX_PARTS from index.js (generators of the 1-stud shapes)
    this.active = false;
    this.port = null;
    this.lastPoll = 0;
    this.meshCache = new Map(); // obj id -> { sig, pieces: [{ key, center, mat, data }] }
    this.pieceData = new Map(); // piece key -> mesh data
    this.images = new Map(); // image key -> { mm, kind }
    this.imageCache = new Map(); // image key -> payload (a few kept)
  }

  get connected() { return this.active && Date.now() - this.lastPoll < 3000; }

  async setActive(on) {
    if (!this.app.native?.robloxLink) throw new Error('The live link needs the desktop app.');
    const r = await this.app.native.robloxLink(!!on);
    this.active = !!r?.on; this.port = r?.port || null;
    if (!this.active) { this.meshCache.clear(); this.pieceData.clear(); this.images.clear(); this.imageCache.clear(); }
    clearInterval(this._statusTimer);
    if (this.active) this._statusTimer = setInterval(() => this.app.ui?.updateStatus?.(), 2000); // '· Studio linked' / 'waiting'
    this.app.events.emit('extensions'); // menu checkmark
    this.app.ui?.updateStatus?.();
    return { on: this.active, port: this.port };
  }

  /** HTTP request from the Studio plugin, forwarded by the main process. */
  async handle({ path, query = {} }) {
    this.lastPoll = Date.now();
    if (path === '/vf/hello') return { app: 'vertex-forge', unit: 'stud', version: 1 };
    if (path === '/vf/state') {
      const objects = this.state();
      const rev = hashStr(JSON.stringify(objects));
      return query.rev === rev ? { rev, same: true } : { rev, objects };
    }
    if (path === '/vf/mesh') {
      const d = this.pieceData.get(query.key);
      if (!d) throw new Error('unknown mesh ' + query.key);
      return d;
    }
    if (path === '/vf/image') return this.image(query.key, query.size === 'full' ? MAX_IMAGE_KEPT : MAX_IMAGE);
    throw new Error('not found');
  }

  // ------------------------------------------------------------ scene state
  state() {
    const out = [], live = new Set(), usedImages = new Set(), usedPieces = new Set();
    for (const o of this.app.sm.objects) {
      const vf = o.userData.vf, pr = vf.props || {};
      if (!o.isMesh || pr.noExport || pr.lightMarker || pr.lines || !o.visible) continue;
      o.updateMatrixWorld(true);
      const part = this.asPart(o);
      if (part) { out.push(part); continue; }
      const m = this.asMesh(o);
      if (!m) continue;
      live.add(vf.id);
      for (const p of m.pieces) { usedPieces.add(p.key); for (const k of Object.values(p.maps || {})) usedImages.add(k); }
      out.push(m);
    }
    for (const id of this.meshCache.keys()) if (!live.has(id)) this.meshCache.delete(id);
    for (const k of this.pieceData.keys()) if (!usedPieces.has(k)) this.pieceData.delete(k);
    for (const k of this.images.keys()) if (!usedImages.has(k)) { this.images.delete(k); this.imageCache.delete(k); }
    return out;
  }

  /** An unedited, untextured Roblox part → a real Studio Part. */
  asPart(o) {
    const vf = o.userData.vf, type = vf.props?.robloxPart;
    if (!SHAPES[type] || modsOf(o).length || vf.mats.length !== 1) return null;
    const mm = vf.mats[0];
    if (mm.map || mm.normalMap || mm.specMap) return null;
    const em = vf.editMesh;
    const tpl = this.parts[type]?.make({ size: 1 });
    if (!tpl || tpl.positions.length !== em.positions.length || tpl.faces.length !== em.faces.length) return null;
    const bb = new THREE.Box3().setFromArray(em.positions.flat()), size = bb.getSize(new THREE.Vector3());
    const k = Math.max(size.x, size.y, size.z) / STUD;
    if (!(k > 0) || em.positions.some((p, i) => p.some((x, j) => Math.abs(x - tpl.positions[i][j] * k) > 1e-4 * Math.max(1, k)))) return null; // edited
    const pos = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    o.matrixWorld.decompose(pos, q, s);
    if (s.x <= 0 || s.y <= 0 || s.z <= 0) return null; // mirrored: send as a mesh
    const c = bb.getCenter(new THREE.Vector3()).applyMatrix4(o.matrixWorld);
    return {
      id: vf.id, name: o.name, kind: 'part', shape: SHAPES[type],
      cf: [r4(c.x / STUD), r4(c.y / STUD), r4(c.z / STUD), r4(q.x), r4(q.y), r4(q.z), r4(q.w)],
      size: [r4(size.x * s.x / STUD), r4(size.y * s.y / STUD), r4(size.z * s.z / STUD)],
      ...this.look(mm),
    };
  }

  look(mm) {
    return { color: mm.color, material: mm.robloxMaterial || 'Plastic', transparency: r4(1 - (mm.opacity ?? 1)) };
  }

  /** Any other mesh → MeshPart pieces (one per material, big meshes split at 20,000 triangles). */
  asMesh(o) {
    const vf = o.userData.vf, em = vf.editMesh;
    const pos = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    o.matrixWorld.decompose(pos, q, s);
    const step = Math.max(1, Math.floor(em.positions.length / 64));
    const sig = hashStr(JSON.stringify([em.positions.length, em.faces.length, em.positions.filter((_, i) => i % step === 0), em.faceMat?.length, modsOf(o), vf.mats.map((m) => [m.uv, matKey(m)]), [s.x, s.y, s.z].map(r4)]));
    let c = this.meshCache.get(vf.id);
    if (!c || c.sig !== sig) { c = { sig, pieces: this.buildPieces(o, s) }; this.meshCache.set(vf.id, c); }
    if (!c.pieces.length) return null;
    const pieces = c.pieces.map((p) => {
      const w = new THREE.Vector3(...p.centerLocal).applyMatrix4(o.matrixWorld);
      const mm = vf.mats[p.mat] || vf.mats[0];
      const maps = (mm.map || mm.normalMap || mm.specMap) ? this.mapKeys(mm) : null;
      return { key: p.key, cf: [r4(w.x / STUD), r4(w.y / STUD), r4(w.z / STUD), r4(q.x), r4(q.y), r4(q.z), r4(q.w)], ...this.look(mm), maps, alpha: (mm.opacity ?? 1) < 1, doubleSided: !!mm.doubleSided };
    });
    const acc = accessoryOf(o);
    // accessories: Keep in Studio wraps them in an Accessory (Handle + attachment at the reference body's point, studs)
    const accessory = acc ? { type: acc.type, attachment: acc.attachment, at: ATTACHMENTS[acc.attachment] } : undefined;
    return { id: vf.id, name: o.name, kind: 'mesh', collision: fidelityOf(o), pieces, ...(accessory && { accessory }) };
  }

  buildPieces(o, s) {
    const m = buildExportMesh(o, { ...DEFAULT_OPT, applyTransforms: false, upAxis: 'Y', scale: 1, optimizeVertexCache: false });
    const flip = s.x * s.y * s.z < 0;
    const out = [];
    for (const part of splitMesh(m, 20000)) {
      const P = part.positions, N = part.normals, U = part.uvs, I = part.indices;
      for (const g of part.groups?.length ? part.groups : [{ mat: 0, start: 0, count: I.length }]) {
        const remap = new Map(), verts = [], uvs = [], normals = [], tris = [];
        for (let i = g.start; i < g.start + g.count; i++) {
          const v = I[i];
          if (!remap.has(v)) {
            remap.set(v, remap.size);
            verts.push(P[3 * v] * s.x / STUD, P[3 * v + 1] * s.y / STUD, P[3 * v + 2] * s.z / STUD);
            const n = new THREE.Vector3(N?.[3 * v] || 0, N?.[3 * v + 1] || 1, N?.[3 * v + 2] || 0).divide(s).normalize();
            normals.push(r4(n.x), r4(n.y), r4(n.z));
            uvs.push(r4(U ? U[2 * v] : 0), r4(U ? 1 - U[2 * v + 1] : 0)); // Roblox UVs start at the image's top-left
          }
          tris.push(remap.get(v));
        }
        if (flip) for (let t = 0; t < tris.length; t += 3) [tris[t + 1], tris[t + 2]] = [tris[t + 2], tris[t + 1]];
        // centre the piece: a MeshPart's position is the middle of its mesh
        const bb = new THREE.Box3().setFromArray(verts), c = bb.getCenter(new THREE.Vector3());
        for (let i = 0; i < verts.length; i += 3) { verts[i] = r4(verts[i] - c.x); verts[i + 1] = r4(verts[i + 1] - c.y); verts[i + 2] = r4(verts[i + 2] - c.z); }
        const data = { verts, uvs, normals, tris };
        const key = hashStr(JSON.stringify(data).slice(0, 200000) + verts.length + ':' + tris.length);
        this.pieceData.set(key, data);
        out.push({ key, mat: g.mat, centerLocal: [c.x * STUD / s.x, c.y * STUD / s.y, c.z * STUD / s.z] });
      }
    }
    return out;
  }

  // ------------------------------------------------------------ SurfaceAppearance maps
  mapKeys(mm) {
    const base = hashStr(matKey(mm)), keys = {};
    for (const kind of ['color', 'normal', 'roughness', 'metalness']) {
      if (kind === 'normal' && !mm.normalMap) continue;
      const k = base + '_' + kind;
      this.images.set(k, { mm, kind });
      keys[kind] = k;
    }
    return keys;
  }

  async image(key, max = MAX_IMAGE) {
    const ck = key + '@' + max;
    if (this.imageCache.has(ck)) return this.imageCache.get(ck);
    const e = this.images.get(key);
    if (!e) throw new Error('unknown image ' + key);
    const maps = await surfaceMaps(e.mm, { flipGreen: !!this.app.settings.get('exportFlipNormalGreen') });
    const b64 = maps[e.kind];
    if (!b64) throw new Error('no ' + e.kind + ' map');
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('bad image')); i.src = 'data:image/png;base64,' + b64; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data;
    let bin = '';
    for (let i = 0; i < px.length; i += 0x8000) bin += String.fromCharCode.apply(null, px.subarray(i, i + 0x8000));
    const out = { w, h, rgba: btoa(bin) };
    this.imageCache.set(ck, out);
    if (this.imageCache.size > 48) this.imageCache.delete(this.imageCache.keys().next().value);
    return out;
  }
}
