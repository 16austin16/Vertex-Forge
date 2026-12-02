// App — wires everything together. Exposed as window.app (and to MCP execute_js).
import * as THREE from 'three';
import { Events } from './core/Events.js';
import { Settings } from './core/Settings.js';
import { SceneManager } from './core/SceneManager.js';
import { EditMesh } from './core/EditMesh.js';
import { PRIMITIVES } from './core/primitives.js';
import { Viewport } from './viewport/Viewport.js';
import { isTyping } from './viewport/FlyCamera.js';
import { EditMode } from './edit/EditMode.js';
import { exportObjects, EXPORT_FORMATS } from './io/exporters.js';
import { importFile } from './io/importers.js';
import { importGtaXml, isGtaXml, importGtaModel, registerGtaImportCommands } from './io/gtaXmlImport.js';
import { CommandRegistry } from './api/commands.js';
import { registerCoreCommands } from './api/coreCommands.js';
import { startRpc } from './api/rpc.js';
import { UI } from './ui/UI.js';
import { Extensions } from './core/Extensions.js';
import { registerAnalysisCommands } from './core/analysis.js';
import { AssetLibrary, registerLibraryCommands } from './library/AssetLibrary.js';
import { Materials, registerMaterialCommands } from './core/Materials.js';
import { MaterialLibrary, registerMaterialLibraryCommands } from './library/MaterialLibrary.js';
import { PropPreviews } from './gta/PropPreviews.js';

export class App {
  constructor() {
    this.THREE = THREE;
    this.EditMesh = EditMesh;
    this.PRIMITIVES = PRIMITIVES;
    this.native = window.vfNative;
    this.events = new Events();
    this.settings = new Settings();
    this.mode = 'object';   // 'object' | 'edit'
    this.tool = 'move';     // 'select' | 'move' | 'rotate' | 'scale'
    this.filePath = null;
    this.commands = new CommandRegistry(this);
    this.extensions = new Extensions(this);
  }

  async init() {
    this.ui = new UI(this);
    this.viewport = new Viewport(this, document.getElementById('viewport'));
    this.sm = new SceneManager(this.viewport.scene);
    this.edit = new EditMode(this);
    this._wireGizmo();
    this._wireEvents();
    this._wireKeys();
    registerCoreCommands(this);
    registerAnalysisCommands(this);
    this.materials = new Materials(this);
    registerMaterialCommands(this);
    this.library = new AssetLibrary(this);
    registerLibraryCommands(this);
    try { await this.library.init(); } catch (e) { console.error('[library]', e); }
    this.matLibrary = new MaterialLibrary(this);
    this.propPreviews = new PropPreviews(this);
    registerMaterialLibraryCommands(this);
    registerGtaImportCommands(this);
    try { await this.matLibrary.init(); } catch (e) { console.error('[materials library]', e); }
    await this.extensions.loadBuiltins();
    this.ui.build();
    this.newScene(true);
    startRpc(this);
    this.setTool('move');
    this.updateTitle();
    this.viewport.dom.focus();
  }

  // ---------- scene ----------
  newScene(withCube = false) {
    if (this.mode === 'edit') this.setMode('object');
    this.sm.clear();
    if (withCube) this.addPrimitive('cube', { position: [0, 1, 0] }, false);
    this.filePath = null;
    this.sm.history.reset();
    this.sm.select(this.sm.objects.slice(0, 1));
    this.updateTitle();
  }

  addPrimitive(type, opts = {}, commit = true) {
    const P = PRIMITIVES[type];
    if (!P) throw new Error(`Unknown primitive "${type}". Options: ${Object.keys(PRIMITIVES).join(', ')}`);
    const em = P.make(opts);
    let position = opts.position;
    if (!position) {
      // place in front of the camera, on the ground when looking down
      const vp = this.viewport;
      const f = vp.fly.forward();
      const p = vp.camera.position.clone().addScaledVector(f, 6);
      const ray = new THREE.Ray(vp.camera.position, f);
      const hit = ray.intersectPlane(vp.groundPlane(), new THREE.Vector3());
      if (hit && hit.distanceTo(vp.camera.position) < 40) p.copy(hit);
      const bb = em.boundingBox();
      p.y = Math.max(p.y, (+this.settings.get('gridHeight') || 0) - bb.min.y);
      const g = this.settings.get('gridSize');
      position = [Math.round(p.x / g) * g, p.y, Math.round(p.z / g) * g];
    }
    const obj = this.sm.addMesh(em, { name: opts.name || P.label.replace(/\s+/g, ''), position, rotation: opts.rotation, scale: opts.scale, mat: opts.mat, props: opts.props });
    if (this.mode === 'edit') this.setMode('object');
    this.sm.select([obj]);
    if (commit) this.commit('Add ' + P.label);
    return obj;
  }

  deleteSelected() {
    if (this.mode === 'edit') return this.edit.deleteSelected();
    const sel = [...this.sm.selection];
    if (!sel.length) return;
    for (const o of sel) this.sm.remove(o);
    this.commit(`Delete ${sel.length} object(s)`);
  }

  duplicateSelected() {
    if (this.mode === 'edit') return;
    const copies = this.sm.selection.map((o) => this.sm.duplicate(o, [this.settings.get('gridSize'), 0, 0]));
    this.sm.select(copies);
    this.commit('Duplicate');
  }

  /** Join selected objects into the active one. */
  joinSelected() {
    const sel = this.sm.selection;
    const target = this.sm.active;
    if (sel.length < 2) { this.toast('Select 2+ objects to join', 'warn'); return; }
    target.updateMatrixWorld();
    const inv = target.matrixWorld.clone().invert();
    for (const o of sel) {
      if (o === target) continue;
      o.updateMatrixWorld();
      // bring the other object's material slots along (re-using identical ones)
      const tm = target.userData.vf.mats;
      const remap = o.userData.vf.mats.map((m) => {
        const same = tm.findIndex((x) => JSON.stringify(x) === JSON.stringify(m));
        if (same >= 0) return same;
        tm.push(structuredClone(m));
        return tm.length - 1;
      });
      const src = o.userData.vf.editMesh.clone();
      src.faceMat = src.faceMat.map((s) => remap[s] ?? 0);
      target.userData.vf.editMesh.append(src, new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      this.sm.remove(o);
    }
    this.sm._rebuildMaterials(target);
    this.sm.updateGeometry(target);
    this.sm.select([target]);
    this.commit('Join');
  }

  /** Bake object transform into the mesh (like Blender's Apply All Transforms). */
  applyTransforms(objs = this.sm.selection) {
    for (const o of objs) {
      o.updateMatrix();
      o.userData.vf.editMesh.applyMatrix(o.matrix);
      o.position.set(0, 0, 0); o.quaternion.identity(); o.scale.set(1, 1, 1);
      this.sm.updateGeometry(o);
    }
    this.commit('Apply transforms');
  }

  /** Move the object origin to its geometry centre (or bottom centre). */
  originToGeometry(objs = this.sm.selection, where = 'center') {
    for (const o of objs) {
      const em = o.userData.vf.editMesh;
      const bb = em.boundingBox();
      const c = bb.getCenter(new THREE.Vector3());
      if (where === 'bottom') c.y = bb.min.y;
      em.positions.forEach((p) => { p[0] -= c.x; p[1] -= c.y; p[2] -= c.z; });
      o.updateMatrix();
      o.position.add(c.clone().multiply(o.scale).applyQuaternion(o.quaternion));
      this.sm.updateGeometry(o);
    }
    this.commit('Origin to geometry');
  }

  commit(label) {
    this.sm.history.commit(label);
    this.updateTitle();
  }

  undo() {
    if (this.edit.modal) return;
    const wasEdit = this.mode === 'edit' ? this.edit.obj?.userData.vf.id : null;
    if (wasEdit) this.setMode('object', true);
    const l = this.sm.history.undo();
    if (wasEdit) { const o = this.sm.getById(wasEdit); if (o) { this.sm.select([o]); this.setMode('edit', true); } }
    if (l) this.toast('Undo: ' + l);
  }

  redo() {
    const wasEdit = this.mode === 'edit' ? this.edit.obj?.userData.vf.id : null;
    if (wasEdit) this.setMode('object', true);
    const l = this.sm.history.redo();
    if (wasEdit) { const o = this.sm.getById(wasEdit); if (o) { this.sm.select([o]); this.setMode('edit', true); } }
    if (l) this.toast('Redo: ' + l);
  }

  // ---------- modes & tools ----------
  setMode(mode, quiet = false) {
    if (mode === this.mode) return;
    if (mode === 'edit') {
      const obj = this.sm.active;
      if (!obj) { if (!quiet) this.toast('Select an object to edit', 'warn'); return; }
      this.sm.select([obj]);
      this.mode = 'edit';
      this.viewport.gizmo.detach();
      this.edit.enter(obj);
    } else {
      this.edit.exit();
      this.mode = 'object';
    }
    this.viewport.refreshSelectionOverlay();
    this._attachGizmo();
    this.events.emit('mode', this.mode);
  }

  setTool(tool) {
    this.tool = tool;
    const g = this.viewport.gizmo;
    if (tool !== 'select') g.setMode(tool === 'move' ? 'translate' : tool);
    this._attachGizmo();
    this.events.emit('tool', tool);
  }

  _attachGizmo() {
    const g = this.viewport.gizmo;
    if (this.tool === 'select') { g.detach(); this.viewport.requestRender(); return; }
    if (this.mode === 'edit') { this.edit.updatePivot(); return; }
    const a = this.sm.active;
    if (a && !a.userData.vf.locked) g.attach(a); else g.detach();
    this.viewport.requestRender();
  }

  _wireGizmo() {
    const g = this.viewport.gizmo;
    let start = null;
    g.addEventListener('mouseDown', () => {
      if (this.mode === 'edit') { this.edit.beginTransform(); return; }
      const a = this.sm.active;
      a.updateMatrixWorld();
      start = {
        activeInv: a.matrixWorld.clone().invert(),
        others: this.sm.selection.filter((o) => o !== a).map((o) => ({ o, m: o.matrixWorld.clone() })),
      };
    });
    g.addEventListener('objectChange', () => {
      if (this.mode === 'edit') { this.edit.applyTransform(); return; }
      if (!start) return;
      const a = this.sm.active;
      a.updateMatrixWorld();
      const D = new THREE.Matrix4().multiplyMatrices(a.matrixWorld, start.activeInv);
      for (const { o, m } of start.others) {
        new THREE.Matrix4().multiplyMatrices(D, m).decompose(o.position, o.quaternion, o.scale);
      }
      this.events.emit('transform');
    });
    g.addEventListener('mouseUp', () => {
      if (this.mode === 'edit') { this.edit.endTransform(); return; }
      if (start) { start = null; this.sm.transformsCommitted(this.sm.selection); this.commit(this.tool === 'move' ? 'Move' : this.tool === 'rotate' ? 'Rotate' : 'Scale'); this.events.emit('transform'); }
    });
    // Ctrl = snapping while dragging
    const updateSnap = (e) => {
      const snap = e.ctrlKey;
      g.setTranslationSnap(snap ? this.settings.get('gridSize') : null);
      g.setRotationSnap(snap ? THREE.MathUtils.degToRad(this.settings.get('rotateSnap')) : null);
      g.setScaleSnap(snap ? 0.1 : null);
    };
    window.addEventListener('keydown', updateSnap);
    window.addEventListener('keyup', updateSnap);
  }

  _wireEvents() {
    this.sm.on('selection', () => {
      if (this.mode === 'object') this.viewport.refreshSelectionOverlay();
      this._attachGizmo();
      this.events.emit('selection');
    });
    this.sm.on('geometry', (o) => {
      if (this.mode === 'object' && this.sm.selection.includes(o)) this.viewport.refreshSelectionOverlay();
      if (this.settings.get('showWireframe')) this.viewport.setWireframeOverlay(true);
      this.viewport.requestRender();
      this.events.emit('scene');
    });
    this.sm.on('objects', () => {
      if (this.settings.get('showWireframe')) this.viewport.setWireframeOverlay(true);
      this.viewport.requestRender();
      this.events.emit('scene');
    });
    this.sm.on('material', () => { this.viewport.requestRender(); this.events.emit('scene'); });
    this.sm.on('render', () => this.viewport.requestRender());
    this.settings.on('change:showWireframe', (v) => this.viewport.setWireframeOverlay(v));
    this.viewport.fly.allowQE = () => this.mode === 'object';
  }

  // Viewport click / box (called by Viewport)
  handleClick(e, mode) {
    if (this.mode === 'edit') return this.edit.click(e, mode);
    const hit = this.viewport.pickObject(e);
    if (!hit) { if (mode === 'replace') this.sm.deselectAll(); return; }
    this.viewport.fly.pivot.copy(hit.point);
    if (mode === 'toggle' && this.sm.selection.includes(hit.object) && this.sm.active !== hit.object) this.sm.select([hit.object], 'add');
    else this.sm.select([hit.object], mode);
  }

  handleBoxSelect(rect, mode) {
    if (this.mode === 'edit') return this.edit.boxSelect(rect, mode);
    const vp = this.viewport;
    const hits = this.sm.objects.filter((o) => {
      if (!o.visible || o.userData.vf.locked) return false;
      const c = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
      const s = vp.toScreen(c);
      return s.x >= rect.x0 && s.x <= rect.x1 && s.y >= rect.y0 && s.y <= rect.y1;
    });
    this.sm.select(hits, mode === 'replace' ? 'replace' : mode);
  }

  frameSelection() {
    const box = new THREE.Box3();
    if (this.mode === 'edit' && this.edit.selectedVertSet().size) {
      const o = this.edit.obj; o.updateMatrixWorld();
      for (const v of this.edit.selectedVertSet()) box.expandByPoint(new THREE.Vector3().fromArray(this.edit.mesh.positions[v]).applyMatrix4(o.matrixWorld));
      if (box.min.distanceTo(box.max) < 0.5) box.expandByScalar(0.5);
    } else {
      const objs = this.sm.selection.length ? this.sm.selection : this.sm.objects.filter((o) => o.visible);
      for (const o of objs) box.expandByObject(o);
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2, 1));
    this.viewport.fly.frame(box);
  }

  /** Move the floor grid to the bottom of the selection (or all visible objects). */
  gridToSelection() {
    const objs = this.sm.selection.length ? this.sm.selection : this.sm.objects.filter((o) => o.visible);
    if (!objs.length) { this.settings.set('gridHeight', 0); return 0; }
    const box = new THREE.Box3();
    objs.forEach((o) => box.expandByObject(o));
    const y = Math.round(box.min.y * 1000) / 1000;
    this.settings.set('gridHeight', y);
    this.toast(`Grid moved to height ${y} m`);
    return y;
  }

  // ---------- keyboard ----------
  _wireKeys() {
    window.addEventListener('keydown', (e) => {
      if (isTyping(e) || this.ui?.modalOpen || this.edit.modal) return;
      const fly = this.viewport.fly;
      if (fly.looking) return; // all keys belong to the camera while looking
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.code;
      const run = (fn) => { e.preventDefault(); fn(); };
      // extension shortcuts first
      if (this.extensions.handleKey(e)) { e.preventDefault(); return; }
      if (ctrl && fly.isMoving()) return; // Ctrl = slow movement while flying
      if (ctrl) {
        if (this.mode === 'edit' && k === 'KeyD') return run(() => this.edit.duplicateFaces());
        if (this.mode === 'edit' && k === 'KeyT') return run(() => this.edit.triangulate());
        if (k === 'KeyZ' && e.shiftKey) return run(() => this.redo());
        if (k === 'KeyZ') return run(() => this.undo());
        if (k === 'KeyY') return run(() => this.redo());
        if (k === 'KeyS') return run(() => this.saveProject(e.shiftKey));
        if (k === 'KeyO') return run(() => this.openProject());
        if (k === 'KeyN') return run(() => this.ui.confirm('Start a new scene? Unsaved changes are lost.').then((ok) => ok && this.newScene()));
        if (k === 'KeyE') return run(() => this.ui.showExportDialog());
        if (k === 'KeyI') return run(() => this.importDialog());
        if (k === 'KeyD') return run(() => this.duplicateSelected());
        if (k === 'KeyJ') return run(() => this.joinSelected());
        if (k === 'KeyA') return run(() => (this.mode === 'edit' ? this.edit.selectAll() : this.sm.selectAll()));
        if (k === 'KeyL' && this.mode === 'edit') return run(() => this.edit.selectLinked());
        return;
      }
      if (fly.consumes(e)) return;
      if (k === 'Tab') return run(() => this.setMode(this.mode === 'edit' ? 'object' : 'edit'));
      if (k === 'KeyG') return run(() => this.setTool('move'));
      if (k === 'KeyR') return run(() => this.setTool('rotate'));
      if (k === 'KeyT') return run(() => this.setTool('scale'));
      if (k === 'KeyV') return run(() => this.setTool('select'));
      if (k === 'KeyF' && !e.shiftKey) return run(() => this.frameSelection());
      if (k === 'Delete' || k === 'KeyX') return run(() => this.deleteSelected());
      if (k === 'Escape') return run(() => (this.mode === 'edit' ? (this.edit.selVerts.clear(), this.edit.selFaces.clear(), this.edit.rebuildOverlay()) : this.sm.deselectAll()));
      if (k === 'KeyL' && !e.shiftKey && !e.altKey) return run(() => this.ui.library.toggle());
      if (k === 'KeyH') return run(() => { for (const o of this.sm.selection) o.visible = e.altKey ? true : !o.visible; if (e.altKey) this.sm.objects.forEach((o) => (o.visible = true)); this.events.emit('scene'); this.viewport.requestRender(); });
      if (k === 'KeyZ' && e.altKey) return run(() => { this.edit.xray = !this.edit.xray; this.edit.rebuildOverlay(); this.toast('X-ray ' + (this.edit.xray ? 'on' : 'off')); });
      if (k === 'Numpad7') return run(() => this.viewFrom('top'));
      if (k === 'Numpad1') return run(() => this.viewFrom(e.ctrlKey ? 'back' : 'front'));
      if (k === 'Numpad3') return run(() => this.viewFrom('right'));
      if (k === 'NumpadDecimal') return run(() => this.frameSelection());
      if (k === 'KeyM' && this.mode === 'object' && !e.shiftKey && !e.altKey) return run(() => this.ui.showMoveToCollection());
      if (this.mode === 'edit') {
        if (k === 'Digit1') return run(() => this.edit.setSelectMode('vertex'));
        if (k === 'Digit2') return run(() => this.edit.setSelectMode('edge'));
        if (k === 'Digit3') return run(() => this.edit.setSelectMode('face'));
        if (k === 'KeyE') return run(() => this.edit.extrude());
        if (k === 'KeyI') return run(() => this.ui.prompt('Inset amount (0-1)', '0.2').then((v) => v != null && this.edit.inset(parseFloat(v))));
        if (k === 'KeyF' && e.shiftKey) return run(() => this.edit.fill());
        if (k === 'KeyM' && e.altKey) return run(() => this.edit.mergeFaces());
        if (k === 'KeyM') return run(() => this.edit.merge());
        if (k === 'KeyP') return run(() => this.edit.separate());
        if (k === 'KeyN' && e.shiftKey) return run(() => this.edit.recalcNormals());
      }
    });
  }

  viewFrom(dir) {
    const box = new THREE.Box3();
    for (const o of this.sm.objects) if (o.visible) box.expandByObject(o);
    const c = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    const r = box.isEmpty() ? 5 : box.getBoundingSphere(new THREE.Sphere()).radius * 2.5 + 2;
    const poses = { top: [[c.x, c.y + r, c.z + 0.001], 0, -89.9], front: [[c.x, c.y, c.z + r], 0, 0], back: [[c.x, c.y, c.z - r], 180, 0], right: [[c.x + r, c.y, c.z], 90, 0], left: [[c.x - r, c.y, c.z], -90, 0] };
    const p = poses[dir];
    if (p) this.viewport.fly.setPose(...p);
  }

  // ---------- files ----------
  async saveProject(saveAs = false, path = null) {
    if (this.mode === 'edit') this.setMode('object');
    let p = path || (!saveAs && this.filePath);
    if (!p) p = await this.native.saveDialog({ title: 'Save project', defaultPath: 'scene.vforge', filters: [{ name: 'Vertex Forge project', extensions: ['vforge'] }] });
    if (!p) return null;
    const data = this.sm.serialize();
    data.camera = this.viewport.fly.getPose();
    data.gridHeight = +this.settings.get('gridHeight') || 0;
    data.extensions = this.extensions.serialize();
    await this.native.writeFile(p, JSON.stringify(data));
    this.filePath = p;
    this.sm.history.dirty = false;
    this.updateTitle();
    this.toast('Saved ' + p);
    return p;
  }

  async openProject(path = null) {
    const p = path || (await this.native.openDialog({ title: 'Open project', filters: [{ name: 'Vertex Forge project', extensions: ['vforge'] }] }))?.[0];
    if (!p) return null;
    const data = JSON.parse(await this.native.readFile(p, 'utf8'));
    if (this.mode === 'edit') this.setMode('object');
    this.sm.deserialize(data);
    if (data.camera) this.viewport.fly.setPose(data.camera.position, data.camera.yaw, data.camera.pitch);
    this.settings.set('gridHeight', +data.gridHeight || 0);
    this.extensions.deserialize(data.extensions || {});
    this.filePath = p;
    this.sm.history.reset();
    this.updateTitle();
    this.toast('Opened ' + p);
    return p;
  }

  async importDialog() {
    const p = (await this.native.openDialog({ title: 'Import', filters: [{ name: '3D models', extensions: ['obj', 'glb', 'gltf', 'fbx', 'stl', 'ply', 'xml'] }, { name: 'GTA V model XML (CodeWalker)', extensions: ['xml'] }] }))?.[0];
    if (p) return this.importPath(p, { upAxis: /\.(obj|fbx|stl|ply)$/i.test(p) ? this.settings.get('exportUpAxis') : 'Y' });
  }

  async importPath(p, opts = {}) {
    if (this.mode === 'edit') this.setMode('object');
    if (isGtaXml(p)) return this.importGtaXmlPath(p);
    const items = await importFile(p, this.native, opts);
    const objs = items.map((it) => this.sm.addMesh(it.editMesh, { name: it.name, mats: it.mats, mat: it.mat }));
    this.sm.select(objs);
    this.commit('Import');
    this.toast(`Imported ${objs.length} object(s) from ${p.replace(/^.*[\\/]/, '')}`);
    return objs;
  }

  /** GTA V model XML (CodeWalker .ydr/.yft/.ydd .xml): meshes + materials, textures pulled automatically. */
  async importGtaXmlPath(p) {
    this.toast('Importing ' + p.replace(/^.*[\\/]/, '') + ' and pulling its textures…', 'info', 2500);
    const { items, report } = await importGtaXml(this, p, { progress: (m) => this.status(m) });
    this.status('');
    const objs = items.map((it) => this.sm.addMesh(it.editMesh, { name: it.name, mats: it.mats }));
    this.sm.select(objs);
    this.commit('Import GTA model');
    const t = report.textures;
    const parts = [`${objs.length} object(s)`];
    if (t.folder.length) parts.push(`${t.folder.length} texture(s) from the export folder`);
    if (t.game.length) parts.push(`${t.game.length} from GTA V`);
    if (t.missing.length) parts.push(`${t.missing.length} missing`);
    this.toast('Imported ' + parts.join(', '), t.missing.length ? 'warn' : 'ok', 7000);
    if (t.missing.length) {
      const why = this.gtaTextures?.toolOk ? 'not in the export folder and not found in the GTA V texture catalog' : 'not in the export folder; link your GTA V folder (Library → GTA V Textures) to pull vanilla textures';
      this.ui.dialog({ title: 'Some textures were not found', body: Object.assign(document.createElement('pre'), { style: 'white-space:pre-wrap;user-select:text;max-height:50vh;overflow:auto', textContent: `${t.missing.join('\n')}\n\n(${why})` }) });
    }
    return objs;
  }

  /** Import a vanilla GTA V prop straight from the game as an editable mesh (textures included). */
  async importGtaProp(name, position = null) {
    this.toast(`Importing ${name} from GTA V…`, 'info', 2500);
    try {
      const { object, report } = await importGtaModel(this, name, { position, progress: (m) => this.status(m) });
      const t = report.textures;
      const parts = [`${report.tris.toLocaleString()} tris`];
      if (t.model.length) parts.push(`${t.model.length} texture(s) from the model`);
      if (t.game.length) parts.push(`${t.game.length} from texture dictionaries`);
      if (t.missing.length) parts.push(`${t.missing.length} missing (${t.missing.slice(0, 3).join(', ')}${t.missing.length > 3 ? '…' : ''})`);
      this.toast(`Imported ${object.name}: ${parts.join(', ')}`, t.missing.length ? 'warn' : 'ok', 7000);
      return object;
    } finally { this.status(''); }
  }

  /** Export with automatic triangulation & optimisation. */
  async exportTo(filePath, format, opts = {}) {
    if (this.mode === 'edit') this.setMode('object');
    let objs = opts.selectedOnly ? this.sm.selection : this.sm.objects.filter((o) => o.visible);
    if (opts.objects) objs = opts.objects.map((r) => this.sm.resolve(r)).filter(Boolean);
    objs = objs.filter((o) => !o.userData.vf.props.noExport && this.extensions.filterExport(o, opts));
    const res = await exportObjects(objs, filePath, format, {
      upAxis: this.settings.get('exportUpAxis'),
      weldDistance: this.settings.get('exportWeldDistance'),
      ...opts,
    }, this.native);
    const t = res.report;
    this.toast(`Exported ${objs.length} object(s): ${t.before.faces} faces → ${t.after.tris} triangles, ${t.before.verts} → ${t.after.verts} verts (welded ${t.welded}, removed ${t.degenerate} degenerate, ${t.duplicates} duplicate)`, 'ok', 7000);
    return res;
  }

  // ---------- feedback ----------
  toast(msg, kind = 'info', ms = 3500) { this.ui?.toast(msg, kind, ms); }
  status(msg) { this.ui?.setStatus(msg); }
  updateTitle() {
    const name = this.filePath ? this.filePath.replace(/^.*[\\/]/, '') : 'Untitled';
    this.native?.setTitle(`${this.sm.history.dirty ? '• ' : ''}${name} — Vertex Forge`);
  }
}

export { EXPORT_FORMATS };
