// SceneManager — owns the user's objects, selection and undo history.
// Every user object is a THREE.Mesh with:
//   userData.vf = { id, editMesh, mat:{...}, props:{...}, locked, kind }
// props is a free-form bag that extensions (e.g. FiveM mode) store data in.
import * as THREE from 'three';
import { EditMesh } from './EditMesh.js';
import { Events } from './Events.js';

let _nextId = 1;
const newId = () => 'obj_' + (_nextId++).toString(36) + '_' + Math.random().toString(36).slice(2, 6);

export const DEFAULT_MAT = () => ({ name: 'Material', color: '#bfbfbf', roughness: 0.6, metalness: 0.0, opacity: 1, map: null, doubleSided: false });

export class SceneManager extends Events {
  constructor(threeScene) {
    super();
    this.scene = threeScene;
    this.root = new THREE.Group();
    this.root.name = '__user_root__';
    this.scene.add(this.root);
    this.objects = [];
    this.selection = [];   // ordered, last = active
    this.history = new History(this);
    this.texCache = new Map(); // dataURL -> THREE.Texture
  }

  get active() { return this.selection[this.selection.length - 1] || null; }

  // ---------- object lifecycle ----------
  addMesh(editMesh, opts = {}) {
    const vf = {
      id: opts.id || newId(),
      kind: opts.kind || 'mesh',
      editMesh,
      mat: { ...DEFAULT_MAT(), ...(opts.mat || {}) },
      props: structuredClone(opts.props || {}),
      locked: !!opts.locked,
    };
    const mesh = new THREE.Mesh(editMesh.toBufferGeometry(), this._makeMaterial(vf.mat));
    mesh.userData.vf = vf;
    mesh.name = this.uniqueName(opts.name || 'Object');
    mesh.castShadow = mesh.receiveShadow = true;
    if (opts.position) mesh.position.fromArray(opts.position);
    if (opts.rotation) mesh.rotation.set(...opts.rotation.map((d) => THREE.MathUtils.degToRad(d)));
    if (opts.scale) mesh.scale.fromArray(Array.isArray(opts.scale) ? opts.scale : [opts.scale, opts.scale, opts.scale]);
    if (opts.visible === false) mesh.visible = false;
    this.root.add(mesh);
    this.objects.push(mesh);
    this.emit('objects', { added: mesh });
    return mesh;
  }

  remove(obj) {
    const i = this.objects.indexOf(obj);
    if (i < 0) return;
    this.objects.splice(i, 1);
    this.root.remove(obj);
    obj.geometry.dispose();
    obj.material.dispose();
    this.selection = this.selection.filter((o) => o !== obj);
    this.emit('objects', { removed: obj });
    this.emit('selection', this.selection);
  }

  clear() {
    for (const o of [...this.objects]) this.remove(o);
  }

  duplicate(obj, offset = [0, 0, 0]) {
    const vf = obj.userData.vf;
    const c = this.addMesh(vf.editMesh.clone(), {
      name: obj.name, kind: vf.kind, mat: structuredClone(vf.mat), props: vf.props,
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
  updateGeometry(obj) {
    const g = obj.userData.vf.editMesh.toBufferGeometry();
    obj.geometry.dispose();
    obj.geometry = g;
    this.emit('geometry', obj);
  }

  setMaterial(obj, patch) {
    Object.assign(obj.userData.vf.mat, patch);
    obj.material.dispose();
    obj.material = this._makeMaterial(obj.userData.vf.mat);
    this.emit('material', obj);
  }

  _makeMaterial(m) {
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(m.color),
      roughness: m.roughness,
      metalness: m.metalness,
      transparent: m.opacity < 1,
      opacity: m.opacity,
      side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, // keeps wire overlays crisp
    });
    if (m.map) {
      let tex = this.texCache.get(m.map);
      if (!tex) {
        tex = new THREE.TextureLoader().load(m.map, () => this.emit('render'));
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = 8;
        this.texCache.set(m.map, tex);
      }
      mat.map = tex;
    }
    return mat;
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
  deselectAll() { this.select([]); }

  // ---------- (de)serialization ----------
  serializeObject(o) {
    const vf = o.userData.vf;
    return {
      id: vf.id, name: o.name, kind: vf.kind, visible: o.visible, locked: vf.locked,
      position: o.position.toArray(), quaternion: o.quaternion.toArray(), scale: o.scale.toArray(),
      mat: { ...vf.mat }, props: structuredClone(vf.props), mesh: structuredClone(vf.editMesh.toJSON()),
    };
  }

  serialize() {
    return { format: 'vertex-forge', version: 1, objects: this.objects.map((o) => this.serializeObject(o)), selection: this.selection.map((o) => o.userData.vf.id) };
  }

  deserialize(data, { silent = false } = {}) {
    for (const o of [...this.objects]) { this.root.remove(o); o.geometry.dispose(); o.material.dispose(); }
    this.objects = [];
    this.selection = [];
    for (const j of data.objects || []) {
      const o = this.addMesh(EditMesh.fromJSON(j.mesh), { id: j.id, name: j.name, kind: j.kind, mat: j.mat, props: j.props, locked: j.locked });
      o.position.fromArray(j.position);
      o.quaternion.fromArray(j.quaternion);
      o.scale.fromArray(j.scale);
      o.visible = j.visible !== false;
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
      const m = o.userData.vf.editMesh;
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
    this.dirty = false;
  }
  reset() { this.undoStack = []; this.redoStack = []; this.current = this.sm.serialize(); this.dirty = false; this.sm.emit('history'); }
  commit(label = 'Edit') {
    const snap = this.sm.serialize();
    if (this.current) this.undoStack.push({ label, state: this.current });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.current = snap;
    this.redoStack = [];
    this.dirty = true;
    this.sm.emit('history', label);
  }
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
