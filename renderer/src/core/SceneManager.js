// SceneManager — owns the user's objects, selection and undo history.
// Every user object is a THREE.Mesh with:
//   userData.vf = { id, editMesh, mats:[slot,...], props:{...}, locked, kind }   (vf.mat = mats[0])
// Faces pick a slot via editMesh.faceMat. See docs/MATERIALS_SPEC.md.
// props is a free-form bag that extensions (e.g. FiveM mode) store data in.
import { finalMesh, dropModCache } from './modifiers.js';
import * as THREE from 'three';
import { EditMesh } from './EditMesh.js';
import { Events } from './Events.js';
import { cloneShared, internMat, packMesh, unpackMesh, snapshotBuffers } from './snapshot.js';

let _nextId = 1;
const newId = () => 'obj_' + (_nextId++).toString(36) + '_' + Math.random().toString(36).slice(2, 6);

/** Extension points for the viewport look of a slot (e.g. Roblox materials):
 *  material(threeMat, slot) adjusts the viewport material; uv(slot) returns UV options to use instead of slot.uv (or null). */
export const VIEW_HOOKS = { material: [], uv: [] };
const viewUV = (m) => { for (const h of VIEW_HOOKS.uv) { const r = h(m); if (r) return r; } return m.uv; };

export const DEFAULT_MAT = () => ({
  name: 'Material', key: null, color: '#bfbfbf', roughness: 0.6, metalness: 0.0, opacity: 1, doubleSided: false,
  map: null, normalMap: null, specMap: null,
  uv: { mode: 'stored', scale: 1 },
  shader: 'default', emissive: 0, gta: null,
});

/** Fill in missing fields of a (possibly old) material slot. */
export function normalizeMat(m = {}) {
  const d = DEFAULT_MAT();
  const out = { ...d, ...m };
  out.uv = { ...d.uv, ...(m.uv || {}) };
  return internMat(out);
}

function makeVf(fields) {
  const vf = { ...fields };
  Object.defineProperty(vf, 'mat', { get() { return this.mats[0]; }, set(v) { this.mats[0] = v; }, enumerable: false });
  return vf;
}

export class SceneManager extends Events {
  constructor(threeScene) {
    super();
    this.scene = threeScene;
    this.root = new THREE.Group();
    this.root.name = '__user_root__';
    this.scene.add(this.root);
    this.objects = [];
    this.collections = []; // [{ id, name, parent: id|null, visible, open }] — Blender-style folders
    this._collGroups = new Map(); // collection id -> THREE.Group (isCollection)
    this.selection = [];   // ordered, last = active
    this.history = new History(this);
    this.texCache = new Map(); // dataURL -> THREE.Texture (sRGB)
    this.texCacheLinear = new Map(); // normal / spec maps
  }

  get active() { return this.selection[this.selection.length - 1] || null; }

  // ---------- object lifecycle ----------
  addMesh(editMesh, opts = {}) {
    const mats = (opts.mats && opts.mats.length ? opts.mats : [opts.mat || {}]).map((m) => normalizeMat(cloneShared(m)));
    const vf = makeVf({
      id: opts.id || newId(),
      kind: opts.kind || 'mesh',
      editMesh,
      mats,
      props: cloneShared(opts.props || {}),
      locked: !!opts.locked,
    });
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mats.map((m) => this._makeMaterial(m)));
    mesh.userData.vf = vf;
    mesh.name = this.uniqueName(opts.name || 'Object');
    mesh.castShadow = mesh.receiveShadow = true;
    if (opts.position) mesh.position.fromArray(opts.position);
    if (opts.rotation) mesh.rotation.set(...opts.rotation.map((d) => THREE.MathUtils.degToRad(d)));
    if (opts.scale) mesh.scale.fromArray(Array.isArray(opts.scale) ? opts.scale : [opts.scale, opts.scale, opts.scale]);
    // effective visibility = own eye toggle AND every parent collection visible
    vf.selfVisible = opts.visible !== false;
    Object.defineProperty(mesh, 'visible', {
      configurable: true,
      get() {
        if (!this.userData.vf.selfVisible) return false;
        for (let p = this.parent; p; p = p.parent) if (p.isCollection && !p.visible) return false;
        return true;
      },
      set(v) { this.userData.vf.selfVisible = !!v; },
    });
    vf.collection = opts.collection && this._collGroups.has(opts.collection) ? opts.collection : null;
    mesh.updateMatrixWorld(true);
    mesh.geometry = finalMesh(mesh).toBufferGeometry(this.geometryOptions(mesh));
    this._groupFor(vf.collection).add(mesh);
    this.objects.push(mesh);
    this.emit('objects', { added: mesh });
    return mesh;
  }

  remove(obj) {
    const i = this.objects.indexOf(obj);
    if (i < 0) return;
    this.objects.splice(i, 1);
    obj.parent?.remove(obj);
    obj.geometry.dispose();
    disposeMat(obj.material);
    this.selection = this.selection.filter((o) => o !== obj);
    this.emit('objects', { removed: obj });
    this.emit('selection', this.selection);
  }

  clear() {
    for (const o of [...this.objects]) this.remove(o);
    for (const g of this._collGroups.values()) g.parent?.remove(g);
    this._collGroups.clear();
    this.collections = [];
    this.isolated = null;
  }

  duplicate(obj, offset = [0, 0, 0]) {
    const vf = obj.userData.vf;
    const c = this.addMesh(vf.editMesh.clone(), {
      name: obj.name, kind: vf.kind, mats: cloneShared(vf.mats), props: vf.props, collection: vf.collection,
      position: obj.position.toArray().map((v, i) => v + offset[i]),
      scale: obj.scale.toArray(),
    });
    c.quaternion.copy(obj.quaternion);
    return c;
  }

  getById(id) { return this.objects.find((o) => o.userData.vf.id === id) || null; }
  findByName(name) { return this.objects.find((o) => o.name === name) || null; }
  /** Resolve an object by id, exact name, or pass-through. */
  resolve(ref) {
    if (!ref) return null;
    if (ref.isObject3D) return ref;
    return this.getById(ref) || this.findByName(ref);
  }

  uniqueName(base) {
    const names = new Set(this.objects.map((o) => o.name));
    if (!names.has(base)) return base;
    const stem = base.replace(/\.\d{3}$/, '');
    for (let i = 1; ; i++) { const n = `${stem}.${String(i).padStart(3, '0')}`; if (!names.has(n)) return n; }
  }

  rename(obj, name) {
    obj.name = name === obj.name ? name : this.uniqueName(name);
    this.emit('objects', { renamed: obj });
  }

  // ---------- geometry / material ----------
  /** Options for EditMesh.toBufferGeometry: per-slot UV modes, world matrix, vertex-colour view. */
  geometryOptions(obj) {
    const vf = obj.userData.vf;
    obj.updateMatrixWorld(true);
    return { uvOpts: vf.mats.map(viewUV), matrix: obj.matrixWorld, colorChannel: this.vertexColorView ?? null, blendChannel: vf.mats.some((m) => m.layers) ? 2 : null };
  }

  updateGeometry(obj) {
    dropModCache(obj);
    const g = (obj === this.editing ? obj.userData.vf.editMesh : finalMesh(obj)).toBufferGeometry(this.geometryOptions(obj)); // Edit mode shows the mesh without its modifiers
    obj.geometry.dispose();
    obj.geometry = g;
    this.emit('geometry', obj);
  }

  /** True if any slot projects UVs in world space (geometry must follow transforms). */
  usesWorldUV(obj) { return obj.userData.vf.mats.some((m) => viewUV(m)?.mode === 'world'); }

  /** Call after transforms are committed: rebuilds world-UV objects so textures stay world-aligned. */
  transformsCommitted(objs) {
    for (const o of objs) if (this.usesWorldUV(o)) this.updateGeometry(o);
  }

  /** Patch one slot (default 0) or every slot ('all'). */
  setMaterial(obj, patch, slot = 0) {
    const vf = obj.userData.vf;
    const slots = slot === 'all' ? vf.mats.map((_, i) => i) : [slot];
    for (const i of slots) {
      if (!vf.mats[i]) vf.mats[i] = normalizeMat({ name: 'Material.' + i });
      const m = vf.mats[i];
      Object.assign(m, patch);
      if (patch.uv) m.uv = { ...DEFAULT_MAT().uv, ...m.uv, ...patch.uv };
    }
    this._rebuildMaterials(obj);
    if (patch.uv || 'robloxMaterial' in patch || 'map' in patch) this.updateGeometry(obj);
    this.emit('material', obj);
  }

  addMaterialSlot(obj, mat = {}) {
    const vf = obj.userData.vf;
    const names = new Set(vf.mats.map((m) => m.name));
    let name = mat.name || 'Material';
    for (let i = 1; names.has(name); i++) name = (mat.name || 'Material') + '.' + String(i).padStart(3, '0');
    vf.mats.push(normalizeMat({ ...cloneShared(mat), name }));
    this._rebuildMaterials(obj);
    this.emit('material', obj);
    return vf.mats.length - 1;
  }

  removeMaterialSlot(obj, idx) {
    const vf = obj.userData.vf;
    if (vf.mats.length <= 1) throw new Error('An object needs at least one material');
    vf.mats.splice(idx, 1);
    vf.editMesh.removeMaterialSlot(idx, Math.max(0, idx - 1));
    this._rebuildMaterials(obj);
    this.updateGeometry(obj);
    this.emit('material', obj);
  }

  assignFaces(obj, faceSet, slot) {
    obj.userData.vf.editMesh.setFaceMaterial(faceSet, slot);
    this.updateGeometry(obj);
  }

  _rebuildMaterials(obj) {
    disposeMat(obj.material);
    obj.material = obj.userData.vf.mats.map((m) => this._makeMaterial(m));
  }

  _tex(url, srgb = true) {
    if (!url) return null;
    const cache = srgb ? this.texCache : this.texCacheLinear;
    let tex = cache.get(url);
    if (!tex) {
      tex = new THREE.TextureLoader().load(url, () => this.emit('render'));
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = 8;
      cache.set(url, tex);
    }
    return tex;
  }

  /** Viewport material, approximating the GTA shader preset so the preview is closer to the game. */
  _makeMaterial(m) {
    m = normalizeMat(m);
    if (this.vertexColorView != null) {
      return new THREE.MeshBasicMaterial({ vertexColors: true, side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide });
    }
    const shader = m.shader || 'default';
    const params = {
      color: new THREE.Color(m.color),
      roughness: m.roughness,
      metalness: m.metalness,
      transparent: m.opacity < 1,
      opacity: m.opacity,
      side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, // keeps wire overlays crisp
    };
    if (shader === 'glass_env') {
      Object.assign(params, { transparent: true, opacity: Math.min(m.opacity, 0.35), roughness: Math.min(m.roughness, 0.08), metalness: 0.2, depthWrite: false });
    } else if (shader === 'decal' || shader === 'decal_dirt' || shader === 'alpha') {
      Object.assign(params, { transparent: true, alphaTest: 0.01, depthWrite: false });
    }
    const mat = new THREE.MeshStandardMaterial(params);
    mat.map = this._tex(m.map);
    if (m.normalMap) mat.normalMap = this._tex(m.normalMap, false);
    if (m.emissive > 0) {
      mat.emissive = new THREE.Color(m.map ? '#ffffff' : m.color);
      mat.emissiveMap = mat.map;
      mat.emissiveIntensity = Math.min(4, m.emissive / 2 + 0.5);
    }
    if (m.map && m.layers?.some((l) => l?.map)) {
      // GTA 4-layer terrain: layers 1-4 mixed by the vertex weights (green, blue) like the game's shader
      const t = m.layers.map((l) => this._tex(l?.map || m.map));
      mat.onBeforeCompile = (sh) => {
        sh.uniforms.vfL1 = { value: t[0] }; sh.uniforms.vfL2 = { value: t[1] }; sh.uniforms.vfL3 = { value: t[2] };
        sh.vertexShader = 'attribute vec2 vfblend;\nvarying vec2 vVfBlend;\n' + sh.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvVfBlend = vfblend;');
        sh.fragmentShader = 'uniform sampler2D vfL1, vfL2, vfL3;\nvarying vec2 vVfBlend;\n' + sh.fragmentShader.replace('#include <map_fragment>', [
          'vec4 vfA = mix(texture2D(map, vMapUv), texture2D(vfL1, vMapUv), vVfBlend.y);',
          'vec4 vfB = mix(texture2D(vfL2, vMapUv), texture2D(vfL3, vMapUv), vVfBlend.y);',
          'diffuseColor *= vec4(mix(vfA, vfB, vVfBlend.x).rgb, 1.0);'].join('\n'));
      };
      mat.customProgramCacheKey = () => 'vf-terrain4';
    }
    for (const h of VIEW_HOOKS.material) h(mat, m);
    if (mat.metalness > 0.2) { mat.envMap = metalSky(); mat.envMapIntensity = 0.9; } // metal shows only what it reflects
    mat.userData.vfShader = shader;
    return mat;
  }

  /** Viewport vertex-colour inspection: null (off) or channel 0/1/2. */
  setVertexColorView(ch) {
    this.vertexColorView = ch;
    for (const o of this.objects) { this._rebuildMaterials(o); this.updateGeometry(o); }
    this.emit('render');
  }

  // ---------- selection ----------
  select(objs, mode = 'replace') {
    objs = (Array.isArray(objs) ? objs : [objs]).filter(Boolean);
    if (mode === 'replace') this.selection = [...objs];
    else if (mode === 'add') { for (const o of objs) { this.selection = this.selection.filter((x) => x !== o); this.selection.push(o); } }
    else if (mode === 'toggle') {
      for (const o of objs) {
        if (this.selection.includes(o)) this.selection = this.selection.filter((x) => x !== o);
        else this.selection.push(o);
      }
    } else if (mode === 'remove') this.selection = this.selection.filter((x) => !objs.includes(x));
    this.emit('selection', this.selection);
  }
  selectAll() { this.select(this.objects.filter((o) => o.visible)); }

  // ---------- collections ----------
  _groupFor(id) { return (id && this._collGroups.get(id)) || this.root; }
  getCollection(ref) {
    if (!ref) return null;
    return this.collections.find((c) => c.id === ref) || this.collections.find((c) => c.name === ref) || null;
  }
  _addCollection(c) {
    const coll = { id: c.id || 'col_' + Math.random().toString(36).slice(2, 9), name: c.name || 'Collection', parent: c.parent || null, visible: c.visible !== false, open: c.open !== false };
    const g = new THREE.Group();
    g.name = '__collection__' + coll.name;
    g.isCollection = true;
    g.visible = coll.visible;
    this._groupFor(coll.parent).add(g);
    this._collGroups.set(coll.id, g);
    this.collections.push(coll);
    return coll;
  }
  uniqueCollectionName(base) {
    const names = new Set(this.collections.map((c) => c.name));
    if (!names.has(base)) return base;
    for (let i = 1; ; i++) { const n = `${base}.${String(i).padStart(3, '0')}`; if (!names.has(n)) return n; }
  }
  createCollection(name = 'Collection', parent = null) {
    const c = this._addCollection({ name: this.uniqueCollectionName(name), parent: this.getCollection(parent)?.id || null });
    this.emit('objects', { collections: true });
    return c;
  }
  /** Move objects into a collection (null = scene root). */
  moveToCollection(objs, ref) {
    const c = ref ? this.getCollection(ref) : null;
    if (ref && !c) throw new Error('Collection not found: ' + ref);
    for (const o of objs) {
      o.userData.vf.collection = c?.id || null;
      this._groupFor(c?.id).add(o); // THREE re-parents (object transforms are world-equal: groups are identity)
    }
    this.emit('objects', { collections: true });
  }
  /** Is `id` the same as or inside `ancestor`? */
  _isInside(id, ancestor) {
    for (let c = this.getCollection(id); c; c = this.getCollection(c.parent)) if (c.id === ancestor) return true;
    return false;
  }
  setCollectionParent(ref, parentRef) {
    const c = this.getCollection(ref), p = parentRef ? this.getCollection(parentRef) : null;
    if (!c) throw new Error('Collection not found: ' + ref);
    if (p && this._isInside(p.id, c.id)) throw new Error('Cannot put a collection inside itself');
    c.parent = p?.id || null;
    this._groupFor(c.parent).add(this._collGroups.get(c.id));
    this.emit('objects', { collections: true });
  }
  updateCollection(ref, patch) {
    const c = this.getCollection(ref);
    if (!c) throw new Error('Collection not found: ' + ref);
    if (patch.name != null && patch.name !== c.name) c.name = this.uniqueCollectionName(patch.name);
    if (patch.visible != null) { c.visible = !!patch.visible; this._collGroups.get(c.id).visible = c.visible; }
    if (patch.open != null) c.open = !!patch.open;
    if (patch.parent !== undefined) this.setCollectionParent(c.id, patch.parent);
    this.emit('objects', { collections: true });
    this.emit('render');
    return c;
  }
  /** Delete a collection. Its objects and sub-collections move to its parent unless deleteObjects. */
  deleteCollection(ref, { deleteObjects = false } = {}) {
    const c = this.getCollection(ref);
    if (!c) throw new Error('Collection not found: ' + ref);
    for (const child of this.collections.filter((x) => x.parent === c.id)) {
      if (deleteObjects) this.deleteCollection(child.id, { deleteObjects });
      else this.setCollectionParent(child.id, c.parent);
    }
    const members = this.objects.filter((o) => o.userData.vf.collection === c.id);
    if (deleteObjects) members.forEach((o) => this.remove(o));
    else this.moveToCollection(members, c.parent);
    const g = this._collGroups.get(c.id);
    g?.parent?.remove(g);
    this._collGroups.delete(c.id);
    this.collections = this.collections.filter((x) => x.id !== c.id);
    this.emit('objects', { collections: true });
  }
  /** Objects in a collection (recursive by default). */
  collectionObjects(ref, recursive = true) {
    const c = this.getCollection(ref);
    if (!c) return [];
    return this.objects.filter((o) => o.userData.vf.collection && (recursive ? this._isInside(o.userData.vf.collection, c.id) : o.userData.vf.collection === c.id));
  }
  collectionPath(id) {
    const parts = [];
    for (let c = this.getCollection(id); c; c = this.getCollection(c.parent)) parts.unshift(c.name);
    return parts.join(' / ');
  }
  deselectAll() { this.select([]); }

  // ---------- (de)serialization ----------
  /** packed: typed-array mesh for undo snapshots, sharing unchanged data with `prev` (the object's last snapshot). */
  serializeObject(o, packed = false, prev = null) {
    const vf = o.userData.vf;
    return {
      id: vf.id, name: o.name, kind: vf.kind, visible: vf.selfVisible !== false, locked: vf.locked, collection: vf.collection || null,
      position: o.position.toArray(), quaternion: o.quaternion.toArray(), scale: o.scale.toArray(),
      mats: cloneShared(vf.mats), props: cloneShared(vf.props), mesh: packed ? packMesh(vf.editMesh, prev) : structuredClone(vf.editMesh.toJSON()),
    };
  }

  /** An object from serializeObject data. changes: e.g. { id: undefined } for a copy. */
  addSerialized(data, changes = {}) {
    const j = { ...data, ...changes };
    const o = this.addMesh(EditMesh.fromJSON(j.mesh.packed ? unpackMesh(j.mesh) : j.mesh), { id: j.id, name: j.name, kind: j.kind, mats: j.mats, mat: j.mat, props: j.props, locked: j.locked, collection: j.collection });
    o.position.fromArray(j.position);
    o.quaternion.fromArray(j.quaternion);
    o.scale.fromArray(j.scale);
    o.visible = j.visible !== false;
    if (this.usesWorldUV(o)) this.updateGeometry(o);
    return o;
  }

  snapshot(prev = null) {
    const old = new Map((prev?.objects || []).map((j) => [j.id, j.mesh]));
    return { isolated: structuredClone(this.isolated), collections: structuredClone(this.collections), objects: this.objects.map((o) => this.serializeObject(o, true, old.get(o.userData.vf.id))), selection: this.selection.map((o) => o.userData.vf.id) };
  }

  serialize() {
    return { format: 'vertex-forge', version: 1, ...(this.isolated && { isolated: structuredClone(this.isolated) }), collections: structuredClone(this.collections), objects: this.objects.map((o) => this.serializeObject(o)), selection: this.selection.map((o) => o.userData.vf.id) };
  }

  deserialize(data, { silent = false } = {}) {
    for (const o of [...this.objects]) { o.parent?.remove(o); o.geometry.dispose(); disposeMat(o.material); }
    this.objects = [];
    for (const g of this._collGroups.values()) g.parent?.remove(g);
    this._collGroups.clear();
    this.collections = [];
    this.isolated = data.isolated ? structuredClone(data.isolated) : null; // what was shown before Isolate
    // parents before children
    const pending = [...(data.collections || [])];
    for (let guard = 0; pending.length && guard < 1000; guard++) {
      const c = pending.shift();
      if (c.parent && !this._collGroups.has(c.parent) && pending.some((x) => x.id === c.parent)) { pending.push(c); continue; }
      this._addCollection({ ...c, parent: this._collGroups.has(c.parent) ? c.parent : null });
    }
    this.selection = [];
    for (const j of data.objects || []) {
      this.addSerialized(j);
    }
    this.selection = (data.selection || []).map((id) => this.getById(id)).filter(Boolean);
    this.emit('objects', { reset: true });
    this.emit('selection', this.selection);
    if (!silent) this.emit('loaded');
  }

  stats() {
    let verts = 0, faces = 0, tris = 0;
    for (const o of this.objects) {
      if (!o.visible) continue;
      const m = finalMesh(o);
      verts += m.vertexCount; faces += m.faceCount; tris += m.triangleCount();
    }
    return { objects: this.objects.length, verts, faces, tris };
  }
}

// Snapshot-based undo/redo. Call history.commit(label) AFTER each user-visible change.
class History {
  constructor(sm) {
    this.sm = sm;
    this.undoStack = [];
    this.redoStack = [];
    this.current = null;
    this.limit = 80;
    this.maxBytes = 1.5e9;
    this.dirty = false;
  }
  reset() { this.undoStack = []; this.redoStack = []; this.current = this.sm.snapshot(); this.dirty = false; this.sm.emit('history'); }
  commit(label = 'Edit') {
    const snap = this.sm.snapshot(this.current);
    if (this.current) this.undoStack.push({ label, state: this.current });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this._trim(snap);
    this.current = snap;
    this.redoStack = [];
    this.dirty = true;
    this.sm.emit('history', label);
  }
  /** Forget the oldest steps when the undo history uses too much memory (always keeps a few). */
  _trim(snap) {
    const seen = new Set();
    let bytes = 0;
    const add = (s) => { for (const b of snapshotBuffers(s)) if (!seen.has(b)) { seen.add(b); bytes += b.byteLength; } };
    add(snap);
    for (let i = this.undoStack.length - 1; i >= 0; i--) {
      add(this.undoStack[i].state);
      if (bytes > this.maxBytes && this.undoStack.length - i > 5) { this.undoStack.splice(0, i); break; }
    }
  }
  /** Fold a follow-up change into the last step instead of adding one. */
  amend() { this.current = this.sm.snapshot(this.current); this.dirty = true; this.sm.emit('history'); }
  undo() {
    const e = this.undoStack.pop();
    if (!e) return false;
    this.redoStack.push({ label: e.label, state: this.current });
    this.current = e.state;
    this.sm.deserialize(this.current, { silent: true });
    this.sm.emit('history', 'Undo ' + e.label);
    return e.label;
  }
  redo() {
    const e = this.redoStack.pop();
    if (!e) return false;
    this.undoStack.push({ label: e.label, state: this.current });
    this.current = e.state;
    this.sm.deserialize(this.current, { silent: true });
    this.sm.emit('history', 'Redo ' + e.label);
    return e.label;
  }
}

let sky = null;
/** A plain sky, horizon and ground for metals to reflect; without it gold and steel are nearly black. */
function metalSky() {
  if (sky) return sky;
  const c = document.createElement('canvas'); c.width = 64; c.height = 128;
  const g = c.getContext('2d'), k = g.createLinearGradient(0, 0, 0, 128);
  for (const [at, col] of [[0, '#ffffff'], [0.3, '#e8eef6'], [0.49, '#c9d2dc'], [0.52, '#8b8782'], [0.75, '#6d6a66'], [1, '#5a5855']]) k.addColorStop(at, col);
  g.fillStyle = k; g.fillRect(0, 0, 64, 128);
  sky = new THREE.CanvasTexture(c);
  sky.mapping = THREE.EquirectangularReflectionMapping; sky.colorSpace = THREE.SRGBColorSpace;
  return sky;
}

function disposeMat(m) { (Array.isArray(m) ? m : [m]).forEach((x) => x?.dispose?.()); }
