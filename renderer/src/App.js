// App — wires everything together. Exposed as window.app (and to MCP execute_js).
import { finalMesh, Modifiers, registerModifierCommands, isLine, isCage, lineMesh } from './core/modifiers.js';
import * as THREE from 'three';
import { Events } from './core/Events.js';
import { Settings } from './core/Settings.js';
import { SceneManager } from './core/SceneManager.js';
import { EditMesh } from './core/EditMesh.js';
import { PRIMITIVES } from './core/primitives.js';
import { Viewport } from './viewport/Viewport.js';
import { isTyping } from './viewport/FlyCamera.js';
import { EditMode } from './edit/EditMode.js';
import { exportObjects, EXPORT_FORMATS, STUD } from './io/exporters.js';
import { importFile } from './io/importers.js';
import { isYbnXml, parseYbnXml } from './io/ybnImport.js';
import { dirOf, baseOf } from './io/texturePull.js';
import { applyStyle, refreshStyles } from './fivem/style.js';
import { addGtaLights } from './fivem/lights.js';
import { importGtaXml, isGtaXml, importGtaModel, buildGtaModel, registerGtaImportCommands, pullTextures } from './io/gtaXmlImport.js';
import { cloneShared, packTextures, unpackTextures } from './core/snapshot.js';
import { grabObjects } from './edit/grab.js';
import { Snapper } from './viewport/Snapper.js';
import { booleanObjects } from './core/boolean.js';
import { importYmap, isYmapXml, ymapContents, importOccluders } from './io/ymapImport.js';
import { showImportDialog } from './ui/ImportDialog.js';
import { toApp as gtaToApp, quatToApp as gtaQuatToApp, headingToQuat, wxyzToThree } from './fivem/coords.js';
import { CommandRegistry } from './api/commands.js';
import { registerCoreCommands } from './api/coreCommands.js';
import { registerBatchCommand } from './api/batch.js';
import { registerMeasureCommand } from './core/measure.js';
import { registerModelCheckCommand } from './core/modelCheck.js';
import { registerShapeCommands } from './core/shape.js';
import { registerPatchCommands } from './core/patch.js';
import { registerSeeThroughCommand } from './core/seeThrough.js';
import { SavedViews, registerViewCommands } from './viewport/views.js';
import { startRpc } from './api/rpc.js';
import { UI } from './ui/UI.js';
import { Links, registerLinkCommands } from './core/links.js';
import { Updates } from './ui/updates.js';
import { Collab } from './collab/Collab.js';
import { registerCollabCommands } from './collab/CollabUI.js';
import { UVEditor, registerUVCommands } from './edit/UVEditor.js';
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
    // tabs opened by MCP clients (main.js) start from the user's settings but never write them
    this.instance = window.vfNative?.instance || { id: 'main', isDefault: true };
    this.settings = new Settings(undefined, { persist: this.instance.isDefault });
    this.mode = 'object';   // 'object' | 'edit'
    this.tool = 'move';     // 'select' | 'move' | 'rotate' | 'scale'
    this.filePath = null;
    this.commands = new CommandRegistry(this);
    this.extensions = new Extensions(this);
  }

  async init() {
    this.updates = new Updates(this);
    this.ui = new UI(this);
    this.viewport = new Viewport(this, document.getElementById('viewport'));
    this.sm = new SceneManager(this.viewport.scene);
    this.edit = new EditMode(this);
    this._wireGizmo();
    this._wireEvents();
    this._wireKeys();
    this.links = new Links(this);
    registerCoreCommands(this);
    registerLinkCommands(this);
    this.collab = new Collab(this);
    registerCollabCommands(this);
    this.uvEditor = new UVEditor(this);
    registerUVCommands(this);
    registerBatchCommand(this);
    registerMeasureCommand(this);
    registerModelCheckCommand(this);
    registerShapeCommands(this);
    registerPatchCommands(this);
    registerSeeThroughCommand(this);
    this.views = new SavedViews(this);
    registerViewCommands(this);
    this.modifiers = new Modifiers(this);
    registerModifierCommands(this);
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
    this.views.clear();
    if (withCube) this.addPrimitive('cube', { position: [0, 1, 0] }, false);
    this.filePath = null;
    this.sm.history.reset();
    this.sm.select(this.sm.objects.slice(0, 1));
    this.updateTitle();
  }

  /** Items of every Add menu: shapes, lights, and the Roblox parts while Roblox mode is on. */
  addMenu() {
    const shapes = Object.entries(this.PRIMITIVES).filter(([, p]) => !p.group).map(([k, p]) => ({ label: p.label, action: () => this.addPrimitive(k) }));
    const roblox = this.settings.get('robloxMode') ? Object.entries(this.PRIMITIVES).filter(([, p]) => p.group === 'roblox').map(([k, p]) => ({ label: p.label, tip: p.tip, action: () => this.addPrimitive(k) })) : [];
    return [...(roblox.length ? [{ label: 'Roblox Part', submenu: roblox }, { separator: true }] : []), ...shapes, { separator: true }, ...(this.lightMenu?.() || [])];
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
      // the shape's corner lands on a grid line, so a 1-stud part fills exactly one grid square
      const snap = (v, lo) => Math.round((v + lo) / g) * g - lo;
      position = [snap(p.x, bb.min.x), p.y, snap(p.z, bb.min.z)];
    }
    const obj = this.sm.addMesh(em, { name: opts.name || P.name || P.label.replace(/\s+/g, ''), position, rotation: opts.rotation, scale: opts.scale, mat: opts.mat || P.mat, props: { ...P.props, ...opts.props } });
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
    const map = new Map(this.sm.selection.map((o) => [o, this.sm.duplicate(o)]));
    const copies = [...map.values()];
    this.links.copied(map);
    this.modifiers.remap(new Map([...map].map(([o, c]) => [o.userData.vf.id, c])));
    this.sm.select(copies);
    this.commit('Duplicate');
    if (copies.length) this.toast(`Duplicated ${copies.length === 1 ? copies[0].name : copies.length + ' objects'} in the same place: move the selected copy`);
  }

  /** Keeps a copy of these objects (and what is linked to them) for pasting, also into another project. */
  copyObjects(objs = this.sm.selection) {
    if (this.mode === 'edit') { this.toast('Copy works on whole objects: leave Edit mode first (Tab)', 'warn'); return 0; }
    if (!objs.length) { this.toast('Select objects to copy', 'warn'); return 0; }
    this.links.sync();
    this.clipboard = [...objs, ...this.links.allFollowers(objs)].map((o) => ({ ...this.sm.serializeObject(o, true), picked: objs.includes(o) }));
    this.toast(`Copied ${objs.length === 1 ? objs[0].name : objs.length + ' objects'}`);
    return this.clipboard.length;
  }

  /** Pastes in the place the objects were copied from. */
  pasteObjects() {
    if (this.mode === 'edit') { this.toast('Paste works on whole objects: leave Edit mode first (Tab)', 'warn'); return []; }
    if (!this.clipboard?.length) { this.toast('Nothing to paste: copy objects first (Ctrl+C)', 'warn'); return []; }
    const map = new Map(this.clipboard.map((j) => [j.id, this.sm.addSerialized(j, { id: undefined, visible: true, locked: false })]));
    this.links.pasted(map);
    this.modifiers.remap(map);
    const objs = this.clipboard.filter((j) => j.picked).map((j) => map.get(j.id));
    this.sm.select(objs);
    this.commit('Paste');
    this.toast(`Pasted ${objs.length === 1 ? objs[0].name : objs.length + ' objects'} where it was copied: move the selected copy`.replace('objects where it was', 'objects where they were'));
    return [...map.values()];
  }

  /** Join selected objects into the active one. */
  joinSelected() {
    const sel = this.sm.selection;
    const target = this.sm.active;
    if (sel.length < 2) { this.toast('Select 2+ objects to join', 'warn'); return; }
    if (sel.some(isCage)) { this.toast('A cage cannot be joined', 'warn'); return; }
    const bare = (o) => isLine(o) && !!finalMesh(o).linesOnly, lines = bare(target);
    if (sel.some((o) => bare(o) !== lines)) { this.toast('Lines can only be joined with lines: give the line a Skin first', 'warn', 5000); return; }
    try { this.modifiers.bake(target); } catch (e) { this.toast(`Join: ${target.name}: ${e.message}`, 'warn', 6000); return; }
    target.updateMatrixWorld();
    const inv = target.matrixWorld.clone().invert(), slots = new Map(); // material → slot; textures make comparing them slow, so once each
    target.userData.vf.mats.forEach((m, i) => { const k = JSON.stringify(m); if (!slots.has(k)) slots.set(k, i); });
    for (const o of sel) {
      if (o === target) continue;
      o.updateMatrixWorld();
      // bring the other object's material slots along (re-using identical ones)
      const tm = target.userData.vf.mats;
      const remap = o.userData.vf.mats.map((m) => {
        const k = JSON.stringify(m);
        if (!slots.has(k)) slots.set(k, tm.push(cloneShared(m)) - 1);
        return slots.get(k);
      });
      const src = (lines ? lineMesh(o) : finalMesh(o)).clone();
      src.faceMat = src.faceMat.map((s) => remap[s] ?? 0);
      target.userData.vf.editMesh.append(src, new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      this.sm.remove(o);
    }
    this.links.moveTo(target, sel.filter((o) => o !== target));
    this.sm._rebuildMaterials(target);
    this.sm.updateGeometry(target);
    this.sm.select([target]);
    this.commit('Join');
  }

  /** Union / subtract / intersect the selection (subtract: the others are cut out of the active object). */
  booleanSelected(op) {
    const target = this.sm.active, others = this.sm.selection.filter((o) => o !== target);
    if (!target || !others.length) { this.toast('Select 2 or more objects first', 'warn'); return null; }
    if (this.sm.selection.some((o) => isCage(o) || (isLine(o) && finalMesh(o).linesOnly))) { this.toast('Lines and cages have no surface to cut with', 'warn'); return null; }
    if (this.mode === 'edit') this.setMode('object');
    try {
      const r = booleanObjects(this, target, others, op);
      const label = { union: 'Union', subtract: 'Subtract', intersect: 'Intersect' }[op];
      this.commit(label);
      const cutters = r.open.filter((n) => n !== r.object.name);
      if (r.holeOnly && !cutters.length) this.toast(`Cut a hole in ${r.object.name}. It isn't a closed solid, so no inside faces were added`, 'ok', 5000);
      else if (r.open.length) this.toast(`${label} done, but ${r.open.join(', ')} ${r.open.length > 1 ? 'are' : 'is'} not a closed solid, so check the result for holes (Ctrl+Z to undo)`, 'warn', 8000);
      else this.toast(`${label}: ${r.object.name} now has ${r.faces.toLocaleString()} faces`);
      return r.object;
    } catch (e) {
      console.error(e);
      this.toast(`Could not ${op}: ${e.message || e}`, 'error', 7000);
      return null;
    }
  }

  /** Bake object transform into the mesh (like Blender's Apply All Transforms). */
  applyTransforms(objs = this.sm.selection) {
    for (const o of objs) {
      if (isCage(o)) continue; // its points are relative to the cage's own box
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
      if (isCage(o)) continue;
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
    if (this._suspendCommit) return;
    this.links?.sync(true);
    this.modifiers?.sync();
    if (this._group) { this._group.changed = true; return; } // one undo step for the whole group, see endGroup
    this.sm.history.commit(label);
    this.updateTitle();
  }

  /** Until endGroup, commits count as one undo step. Returns null inside another group (which then covers it). */
  beginGroup() { return this._group ? null : (this._group = { changed: false }); }
  /** revert: take back everything done since beginGroup, without leaving an undo or redo step. */
  endGroup(group, label, revert = false) {
    if (!group || this._group !== group) return;
    this._group = null;
    if (!revert) { if (group.changed) this.commit(label); return; }
    this.commit(label);
    this.undo();
    this.sm.history.redoStack.pop();
  }

  undo() {
    if (this.edit.modal || this._group) return;
    const wasEdit = this.mode === 'edit' ? this.edit.obj?.userData.vf.id : null;
    const keep = this._editSel();
    if (wasEdit) this.setMode('object', true);
    const l = this.sm.history.undo();
    if (wasEdit) { const o = this.sm.getById(wasEdit); if (o) { this.sm.select([o]); this.setMode('edit', true); this._editSel(keep); } }
    if (l) this.toast('Undo: ' + l);
  }

  redo() {
    if (this._group) return;
    const wasEdit = this.mode === 'edit' ? this.edit.obj?.userData.vf.id : null;
    const keep = this._editSel();
    if (wasEdit) this.setMode('object', true);
    const l = this.sm.history.redo();
    if (wasEdit) { const o = this.sm.getById(wasEdit); if (o) { this.sm.select([o]); this.setMode('edit', true); this._editSel(keep); } }
    if (l) this.toast('Redo: ' + l);
  }
  /** Edit-mode selection kept through undo / redo when the mesh still has the same vertices and faces. */
  _editSel(keep) {
    const e = this.edit, m = e.mesh;
    if (!keep) return this.mode === 'edit' && m ? { mode: e.selectMode, v: [...e.selVerts], f: [...e.selFaces], nv: m.positions.length, nf: m.faces.length } : null;
    if (this.mode !== 'edit' || !m || m.positions.length !== keep.nv || m.faces.length !== keep.nf) return;
    if (e.selectMode !== keep.mode) e.setSelectMode(keep.mode);
    e.selVerts = new Set(keep.v); e.selFaces = new Set(keep.f); e.selEdges = null;
    e.rebuildOverlay();
    this.events.emit('editSelection');
  }

  // ---------- isolate ----------
  /** Hide everything but objs. Doing it again for the same objects, or with nothing, shows what was shown before. */
  isolate(objs = this.sm.selection) {
    const sm = this.sm, ids = objs.map((o) => o.userData.vf.id), was = sm.isolated;
    if (!was && !ids.length) { this.toast('Select an object to isolate', 'warn'); return false; }
    sm.history.amend(); // hiding is not an undo step of its own: undo must come back to this
    if (was) this._restoreHidden(); // another object: what was shown first stays remembered
    const same = was && was.keep.length === ids.length && ids.every((i) => was.keep.includes(i));
    sm.isolated = null;
    if (ids.length && !same) {
      if (this.mode === 'edit' && !objs.includes(this.edit.obj)) this.setMode('object');
      const keep = new Set(objs);
      sm.isolated = { keep: ids, objects: Object.fromEntries(sm.objects.map((o) => [o.userData.vf.id, o.userData.vf.selfVisible !== false])), collections: Object.fromEntries(sm.collections.map((c) => [c.id, c.visible])) };
      for (const o of sm.objects) o.visible = keep.has(o);
      for (const o of objs) for (let c = sm.getCollection(o.userData.vf.collection); c; c = sm.getCollection(c.parent)) if (!c.visible) sm.updateCollection(c.id, { visible: true });
      if (this.mode === 'object' && sm.selection.some((o) => !keep.has(o))) sm.select(sm.selection.filter((o) => keep.has(o)));
    }
    this._shown(sm.isolated ? 'Isolate' : 'Show others');
    return !!sm.isolated;
  }
  _restoreHidden() {
    const sm = this.sm, { objects, collections } = sm.isolated;
    for (const o of sm.objects) if (o.userData.vf.id in objects) o.visible = objects[o.userData.vf.id];
    for (const c of sm.collections) if (c.id in collections && c.visible !== collections[c.id]) sm.updateCollection(c.id, { visible: collections[c.id] });
  }
  showAll() {
    if (this.sm.isolated) { this.sm.history.amend(); this._restoreHidden(); this.sm.isolated = null; this.sm.objects.forEach((o) => (o.visible = true)); this._shown('Show all'); return; }
    this.sm.objects.forEach((o) => (o.visible = true));
    this.events.emit('scene'); this.viewport.requestRender();
  }
  _shown(label) {
    this.commit(label);
    this.events.emit('scene');
    this.sm.emit('objects', { visibility: true });
    this.viewport.requestRender();
  }

  // ---------- modes & tools ----------
  setMode(mode, quiet = false) {
    if (mode === this.mode) return;
    if (mode === 'edit') {
      const obj = this.sm.active;
      if (!obj) { if (!quiet) this.toast('Select an object to edit', 'warn'); return; }
      if (obj.userData.vf.peerLock) { if (!quiet) this.toast(`${obj.userData.vf.peerLock} is editing ${obj.name}. Wait until they leave Edit mode`, 'warn'); return; }
      this.sm.select([obj]);
      this.mode = 'edit';
      this.viewport.gizmo.detach();
      this.sm.editing = obj;
      if (obj.userData.vf.props.modifiers) this.sm.updateGeometry(obj);
      this.edit.enter(obj);
      this.modifiers.showGhost();
    } else {
      const was = this.edit.obj;
      this.modifiers.hideGhost();
      this.edit.exit();
      this.sm.editing = null;
      this.mode = 'object';
      if (was?.userData.vf.props.modifiers && this.sm.objects.includes(was)) this.sm.updateGeometry(was);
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

  /** G: grab the selection and move it with the mouse, like Blender. With nothing selected: the move gizmo. */
  grab() {
    const any = this.mode === 'edit' ? this.edit.selectedVertSet().size : this.sm.selection.length;
    if (!any) { this.setTool('move'); return; }
    if (this.mode === 'edit') this.edit.grab(); else grabObjects(this);
  }

  toggleSnap(on = !this.settings.get('snapOn')) {
    this.settings.set('snapOn', on);
    this.ui?._syncHeader();
    this.status(on ? 'Snapping on (hold Ctrl to move freely)' : 'Snapping off (hold Ctrl to snap)');
  }

  _attachGizmo() {
    const g = this.viewport.gizmo;
    if (this.tool === 'select') { g.detach(); this.viewport.requestRender(); return; }
    if (this.mode === 'edit') { this.edit.updatePivot(); return; }
    const a = this.sm.active;
    if (a && !a.userData.vf.locked && !a.userData.vf.peerLock) g.attach(a); else g.detach();
    this.viewport.requestRender();
  }

  _wireGizmo() {
    const g = this.viewport.gizmo;
    this.snap = new Snapper(this);
    let start = null;
    g.addEventListener('mouseDown', () => {
      updateSnap();
      const vis = this.sm.objects.filter((o) => o.visible);
      if (this.mode === 'edit') {
        this.edit.beginTransform();
        if (g.mode === 'translate') this.snap.begin({ src: this.edit._xf.startWorld, objects: vis, editObj: this.edit.obj, movingVerts: new Set(this.edit._xf.verts) });
        return;
      }
      const a = this.sm.active;
      a.updateMatrixWorld();
      start = {
        activeInv: a.matrixWorld.clone().invert(),
        others: this.sm.selection.filter((o) => o !== a).map((o) => ({ o, m: o.matrixWorld.clone() })),
      };
      if (g.mode === 'translate') {
        const src = this.sm.selection.flatMap((o) => { o.updateMatrixWorld(); return finalMesh(o).positions.map((p) => new THREE.Vector3().fromArray(p).applyMatrix4(o.matrixWorld)); });
        const along = this.links.allFollowers(this.sm.selection); // they move too
        this.snap.begin({ src, objects: vis.filter((o) => !this.sm.selection.includes(o) && !along.includes(o)) });
      }
    });
    g.addEventListener('objectChange', () => {
      this.snap.apply();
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
      this.snap.end();
      if (this.mode === 'edit') { this.edit.endTransform(); return; }
      if (start) { start = null; this.sm.transformsCommitted(this.sm.selection); this.commit(this.tool === 'move' ? 'Move' : this.tool === 'rotate' ? 'Rotate' : 'Scale'); this.events.emit('transform'); }
    });
    // the magnet button turns snapping on; holding Ctrl flips it while dragging
    const updateSnap = (e) => {
      if (e) this.snap.ctrl = !!e.ctrlKey;
      const snap = this.snap.on;
      g.setTranslationSnap(snap && this.snap.mode === 'grid' ? this.settings.get('gridSize') : null);
      g.setRotationSnap(snap ? THREE.MathUtils.degToRad(this.settings.get('rotateSnap')) : null);
      g.setScaleSnap(snap ? 0.1 : null);
    };
    window.addEventListener('keydown', updateSnap);
    window.addEventListener('keyup', updateSnap);
    window.addEventListener('blur', () => updateSnap({ ctrlKey: false }));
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
    // grid squares in studs (Roblox) or metres: snapping follows the squares
    this.settings.on('change:gridUnit', (u) => this.settings.set('gridSize', u === 'stud' ? STUD : 1));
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
      if (!o.visible || o.userData.vf.locked || o.userData.vf.peerLock) return false;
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
        if (this.mode === 'edit' && k === 'KeyR') return run(() => this.edit.loopCut());
        if (this.mode === 'edit' && k === 'KeyT') return run(() => this.edit.triangulate());
        if (k === 'KeyZ' && e.shiftKey) return run(() => this.redo());
        if (k === 'KeyZ') return run(() => this.undo());
        if (k === 'KeyY') return run(() => this.redo());
        if (k === 'KeyS') return run(() => this.saveProject(e.shiftKey));
        if (k === 'KeyO') return run(() => this.openProject());
        if (k === 'KeyN') return run(() => this.ui.newSceneAsk());
        if (k === 'KeyE') return run(() => this.ui.showExportDialog());
        if (k === 'KeyI') return run(() => this.importDialog());
        if (k === 'KeyD') return run(() => this.duplicateSelected());
        if (k === 'KeyC' && !e.shiftKey && !e.altKey) {
          if (String(window.getSelection())) return; // marked text is copied instead
          return run(() => e.repeat || this.copyObjects());
        }
        if (k === 'KeyV' && !e.shiftKey && !e.altKey) return run(() => e.repeat || this.pasteObjects());
        if (k === 'KeyJ') return run(() => this.joinSelected());
        if (k === 'KeyA') return run(() => (this.mode === 'edit' ? this.edit.selectAll() : this.sm.selectAll()));
        if (k === 'KeyL' && this.mode === 'edit') return run(() => this.edit.selectLinked());
        return;
      }
      if (fly.consumes(e)) return;
      if (k === 'Tab' && e.shiftKey) return run(() => this.toggleSnap());
      if (k === 'Tab') return run(() => this.setMode(this.mode === 'edit' ? 'object' : 'edit'));
      if (k === 'KeyG' && !e.shiftKey && !e.altKey) return run(() => this.grab());
      if (k === 'KeyR') return run(() => this.setTool('rotate'));
      if (k === 'KeyT') return run(() => this.setTool('scale'));
      if (k === 'KeyV') return run(() => this.setTool('select'));
      if (k === 'KeyF' && !e.shiftKey) return run(() => this.frameSelection());
      if (k === 'Delete' || k === 'KeyX') return run(() => this.deleteSelected());
      if (k === 'Escape') return run(() => (this.mode === 'edit' ? (this.edit.selVerts.clear(), this.edit.selFaces.clear(), this.edit.rebuildOverlay()) : this.sm.deselectAll()));
      if (k === 'KeyL' && !e.shiftKey && !e.altKey) return run(() => this.ui.library.toggle());
      if (k === 'KeyH' && e.shiftKey) return run(() => e.repeat || this.isolate());
      if (k === 'KeyH' && e.altKey) return run(() => this.showAll());
      if (k === 'KeyH') return run(() => { for (const o of this.sm.selection) o.visible = !o.visible; this.events.emit('scene'); this.viewport.requestRender(); });
      if (k === 'KeyZ' && e.altKey) return run(() => { this.edit.xray = !this.edit.xray; this.edit.rebuildOverlay(); this.toast('X-ray ' + (this.edit.xray ? 'on' : 'off')); });
      if (k === 'Numpad7') return run(() => this.viewFrom('top'));
      if (k === 'Numpad1') return run(() => this.viewFrom(e.ctrlKey ? 'back' : 'front'));
      if (k === 'Numpad3') return run(() => this.viewFrom('right'));
      if (k === 'NumpadDecimal') return run(() => this.frameSelection());
      if (k === 'KeyM' && this.mode === 'object' && !e.shiftKey && !e.altKey) return run(() => this.ui.showMoveToCollection());
      if (k === 'KeyU' && !e.shiftKey && !e.altKey) return run(() => this.uvEditor.toggle());
      if (this.mode === 'edit') {
        if (k === 'Digit1') return run(() => this.edit.setSelectMode('vertex'));
        if (k === 'Digit2') return run(() => this.edit.setSelectMode('edge'));
        if (k === 'Digit3') return run(() => this.edit.setSelectMode('face'));
        if (k === 'KeyE') return run(() => this.edit.extrude());
        if (k === 'KeyI') return run(() => this.ui.prompt('Inset amount (0-1)', '0.2').then((v) => v != null && this.edit.inset(parseFloat(v))));
        if (k === 'KeyF' && e.shiftKey) return run(() => this.edit.fill());
        if (k === 'KeyM' && e.altKey) return run(() => this.edit.mergeFaces());
        if (k === 'KeyM') return run(() => this.edit.merge());
        if (k === 'KeyG' && e.shiftKey && !e.altKey) return run(() => { const r = this.viewport.dom.getBoundingClientRect(), m = this.snap.mouse; this.ui._popup({ clientX: r.left + m.x, clientY: r.top + m.y }, this.edit.similarItems(), 'Select similar'); });
        if (k === 'KeyK' && !e.shiftKey && !e.altKey) return run(() => this.edit.knife());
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
    const state = this.sm.history.current;
    await this.native.writeFile(p, this._projectJSON());
    this.filePath = p;
    this.sm.history.dirty = this.sm.history.current !== state; // edits made while the file was being written
    this._dropRecovery();
    this.settings.set('lastSession', { file: p });
    this.updateTitle();
    this.toast('Saved ' + p);
    return p;
  }

  /** File → Open / Save on another computer over SSH (a Host of ~/.ssh/config). */
  async openRemote() {
    if (this.sm.history.dirty && !(await this.ui.confirm('Open another project? Unsaved changes are lost.'))) return null;
    const { pickRemote } = await import('./ui/RemoteDialog.js');
    const u = await pickRemote(this);
    if (!u) return null;
    this.status(`Downloading ${u}…`);
    try { return await this.openProject(u); } catch (e) { console.error(e); this.toast(`Could not open ${u}: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error', 9000); return null; } finally { this.status(''); }
  }
  async saveRemote() {
    const { pickRemote } = await import('./ui/RemoteDialog.js');
    const u = await pickRemote(this, { save: true, name: (this.filePath || 'scene.vforge').replace(/^.*[\\/]/, '') });
    if (!u) return null;
    this.status(`Uploading ${u}…`);
    try { return await this.saveProject(false, u); } catch (e) { console.error(e); this.toast(`Could not save ${u}: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error', 9000); return null; } finally { this.status(''); }
  }

  _projectJSON(extra = null) {
    const data = packTextures(this.sm.serialize());
    data.camera = this.viewport.fly.getPose();
    data.gridHeight = +this.settings.get('gridHeight') || 0;
    data.extensions = this.extensions.serialize();
    data.views = this.views.serialize();
    return JSON.stringify(extra ? { ...data, ...extra } : data);
  }

  // ---------- crash recovery: unsaved work is written to a recovery file every few minutes ----------
  async startRecovery(hidden = false) {
    if (!this.native?.info) return;
    const dir = (await this.native.info()).userData;
    const sep = dir.includes('\\') ? '\\' : '/';
    // other tabs keep their own auto-save (main.js removes it when the tab is closed)
    if (!this.instance.isDefault) await this.native.mkdir(`${dir}${sep}tabs`).catch(() => {});
    this._recoveryPath = this.instance.isDefault ? `${dir}${sep}recovery.vforge` : `${dir}${sep}tabs${sep}recovery-${this.instance.id}.vforge`;
    this._lastSessionPath = `${dir}${sep}last-session.vforge`;
    if (this.instance.isDefault) {
      // Started without a window: the user hasn't been offered their own unsaved work yet, so it must not be overwritten.
      // Until the window opens, this session's auto-save goes to a file of its own.
      this._userRecovery = this._recoveryPath;
      const own = `${dir}${sep}recovery-background.vforge`;
      try { // left by a background session that ended with unsaved work: offered like any other
        if (await this.native.exists(own) && !(await this.native.exists(this._userRecovery))) {
          await this.native.writeFile(this._userRecovery, await this.native.readFile(own, 'utf8'));
          await this.native.remove(own);
        }
      } catch (e) { console.warn('[recovery]', e); }
      if (hidden) this._recoveryPath = own;
    }
    this._autosavedAt = Date.now();
    setInterval(() => {
      const min = this.instance.isDefault ? +this.settings.get('autosaveMinutes') : Math.min(1, +this.settings.get('autosaveMinutes')); // agents work fast
      if (min > 0 && Date.now() - this._autosavedAt >= min * 60000) this._autosave();
    }, 10000);
  }

  async _autosave() {
    const h = this.sm.history;
    if (!h.dirty || this._recoveryState === h.current || this.viewport.gizmo.dragging || this.edit.modal || this._recoveryBusy) return;
    this._recoveryBusy = true;
    try {
      const state = h.current;
      await this.native.writeFile(this._recoveryPath, this._projectJSON({ recovery: { file: this.filePath, time: Date.now() } }));
      this._recoveryState = state;
      this._autosavedAt = Date.now();
      this.status(`Auto-saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
      if (!h.dirty) this._dropRecovery(); // saved meanwhile
    } catch (e) { console.warn('[recovery]', e); } finally { this._recoveryBusy = false; }
  }

  _dropRecovery() { if (this._recoveryPath) { this._recoveryState = null; this.native.remove(this._recoveryPath).catch(() => {}); } }

  /** The window of a session started in the background was opened: now offer what a normal start offers. */
  async backgroundShown() {
    if (!this._recoveryPath) return;
    const own = this._recoveryPath, dirty = this.sm.history.dirty || !!this.filePath || !!this.sm.history.undoStack?.length;
    this._recoveryPath = this._userRecovery;
    this._recoveryState = null;
    await this.offerRecovery(dirty);
    if (this.sm.history.dirty) await this._autosave();
    await this.native.remove(own).catch(() => {});
  }

  /** The main process keeps the app in the tray and tells the MCP server whether it may start it. */
  syncBackground() {
    const send = () => this.native?.background?.options({ autoStart: !!this.settings.get('agentAutoStart'), keepOnClose: !!this.settings.get('agentKeepOnClose'), autoUpdate: !!this.settings.get('autoUpdate'), skipUpdate: this.settings.get('skipUpdate') });
    send();
    for (const k of ['agentAutoStart', 'agentKeepOnClose', 'autoUpdate', 'skipUpdate']) this.settings.on('change:' + k, send);
  }

  /** At startup: offer unsaved work from a crash (or from closing without saving). Returns true if restored. */
  async offerRecovery(inUse = false) {
    this._prevSession = this.settings.get('lastSession') || null;
    if (!this._recoveryPath || !this.instance.isDefault) return false;
    const lastPath = this._lastSessionPath;
    if (!(await this.native.exists(this._recoveryPath))) { // a clean, saved exit
      if (await this.native.exists(lastPath)) this.native.remove(lastPath).catch(() => {});
      return false;
    }
    // keep it as the last session, so this session's auto-save can't overwrite it
    let data;
    try {
      const text = await this.native.readFile(this._recoveryPath, 'utf8');
      data = JSON.parse(text);
      await this.native.writeFile(lastPath, text);
    } catch (e) { console.warn('[recovery]', e); if (!data) { this.toast('The recovery file could not be read', 'warn'); return false; } }
    if (inUse) { // an agent has been working in this scene: don't offer to replace it
      this._dropRecovery();
      this.toast(`Unsaved work on ${this._recoveryName(data)} from an earlier session was kept: File → Recover Last Session`, 'warn', 12000);
      return false;
    }
    const ok = await this.ui.dialog({ title: 'Recover last session?', body: `Vertex Forge closed with unsaved changes to ${this._recoveryName(data)}. The auto-save from ${new Date(data.recovery?.time || 0).toLocaleString()} (${(data.objects || []).length} objects) can be recovered. You can also do this later with File → Recover Last Session.`, buttons: [{ label: 'Not now', value: false }, { label: 'Recover', value: true, primary: true }] });
    if (ok) this._restore(data); else this._dropRecovery();
    return !!ok;
  }

  _recoveryName(data) { return data.recovery?.file ? data.recovery.file.replace(/^.*[\\/]/, '') : 'an unsaved scene'; }

  _restore(data) {
    this._loadProject(data);
    this.filePath = data.recovery?.file || null;
    this.sm.history.dirty = true; // not saved yet
    this.updateTitle();
    this.toast(`Recovered ${this._recoveryName(data)}. Save it (Ctrl+S) to keep it.`, 'warn', 8000);
  }

  /** A tab an agent had open before a restart: its auto-save, else its project file. */
  async restoreTab({ recovery, file }) {
    if (this.instance.isDefault) throw new Error('Only for tabs of agents');
    const n = () => this.sm.objects.length;
    if (await this.native.exists(recovery)) {
      const data = JSON.parse(await this.native.readFile(recovery, 'utf8')), min = Math.round((Date.now() - (data.recovery?.time || 0)) / 60000);
      this._restore(data);
      return { from: 'recovery', age: min < 1 ? 'less than a minute old' : `${min} minute${min === 1 ? '' : 's'} old`, objects: n() };
    }
    if (file && await this.native.exists(file)) { await this.openProject(file); return { from: 'file', objects: n() }; }
    this.newScene(false);
    return { from: 'nothing', objects: 0 };
  }

  /** File → Recover Last Session: the previous session's auto-save, or the file it had open when everything was saved. */
  async recoverLastSession() {
    const dirty = () => !this.sm.history.dirty || this.ui.confirm('Recover the last session? Unsaved changes in the current scene are lost.');
    try {
      if (this._lastSessionPath && await this.native.exists(this._lastSessionPath)) {
        if (!(await dirty())) return false;
        this._restore(JSON.parse(await this.native.readFile(this._lastSessionPath, 'utf8')));
        return true;
      }
      const f = this._prevSession?.file;
      if (f && await this.native.exists(f)) {
        if (!(await dirty())) return false;
        await this.openProject(f);
        return true;
      }
      this.toast('There is no last session to recover', 'warn');
    } catch (e) { console.error(e); this.toast('Could not recover: ' + (e.message || e), 'error', 8000); }
    return false;
  }

  _loadProject(data) {
    unpackTextures(data);
    if (this.mode === 'edit') this.setMode('object');
    checkProject(data); // before the open scene is cleared
    this.sm.deserialize(data);
    this.views.load(data.views);
    if (data.camera) this.viewport.fly.setPose(data.camera.position, data.camera.yaw, data.camera.pitch);
    this.settings.set('gridHeight', +data.gridHeight || 0);
    this.extensions.deserialize(data.extensions || {});
    this.sm.history.reset();
  }

  async openProject(path = null) {
    // picked here (Ctrl+O, File → Open): unsaved work would be lost, and so would its auto-save
    if (!path && this.sm.history.dirty && !(await this.ui.confirm('Open another project? Unsaved changes are lost.'))) return null;
    if (this.collab?.active && !(await this.ui.confirm('Opening a project stops working together. The others keep their copy. Go on?'))) return null;
    if (this.collab?.active) await this.collab.leave();
    const p = path || (await this.native.openDialog({ title: 'Open project', filters: [{ name: 'Vertex Forge project', extensions: ['vforge'] }] }))?.[0];
    if (!p) return null;
    this._loadProject(JSON.parse(await this.native.readFile(p, 'utf8')));
    this.filePath = p;
    this._dropRecovery();
    this.settings.set('lastSession', { file: p });
    this.updateTitle();
    this.toast('Opened ' + p);
    return p;
  }

  /** A .vforge file opened from Windows (double-click, Open with). */
  async openFromSystem(p) {
    if (!p) return;
    if (this.sm.history.dirty && !(await this.ui.confirm(`Open ${p.replace(/^.*[\\/]/, '')}? Unsaved changes are lost.`))) return;
    try { await this.openProject(p); } catch (e) { console.error(e); this.toast(`Could not open ${p}: ${e.message || e}`, 'error', 9000); }
  }

  async importDialog() { return showImportDialog(this.ui); }

  /**
   * Place freshly imported objects. worldCoords=false: sit on the surface where the camera aims.
   * worldCoords=true + gtaPos: the import's origin goes to that GTA point, turned by heading (deg);
   * worldCoords=true without gtaPos: keep the coordinates from the file.
   */
  placeImported(objs, { worldCoords = false, gtaPos = null, heading = 0 } = {}) {
    if (!objs.length) return;
    if (!worldCoords) {
      const box = new THREE.Box3();
      objs.forEach((o) => { o.updateMatrixWorld(true); box.expandByObject(o); });
      if (box.isEmpty()) return;
      const anchor = box.getCenter(new THREE.Vector3()); anchor.y = box.min.y;
      const delta = this.library.defaultDropPoint().clone().sub(anchor);
      objs.forEach((o) => o.position.add(delta));
    } else if (gtaPos) {
      const target = new THREE.Vector3().fromArray(gtaToApp(gtaPos));
      const q = wxyzToThree(gtaQuatToApp(headingToQuat(heading || 0)));
      objs.forEach((o) => { o.position.applyQuaternion(q).add(target); o.quaternion.premultiply(q); });
    }
    objs.forEach((o) => o.updateMatrixWorld(true));
    this.sm.transformsCommitted(objs);
  }

  /** The import window's action. Everything lands as one undo step. */
  async importWithOptions(o) {
    let objs = [];
    this._suspendCommit = true;
    try {
      if (this.mode === 'edit') this.setMode('object');
      if (o.source === 'prop') {
        if (!o.prop) { this.toast('Enter a GTA V prop name', 'warn'); return null; }
        this.toast(`Importing ${o.prop} from GTA V…`, 'info', 2500);
        const built = await buildGtaModel(this, o.prop, { progress: (m) => this.status(m) });
        const obj = this.sm.addMesh(built.editMesh, { name: built.name, mats: built.mats });
        obj.userData.gtaLights = built.lights;
        objs = [obj];
      } else {
        const p = o.path;
        if (!p) { this.toast('Choose a file to import', 'warn'); return null; }
        if (/[\\/]/.test(p)) this.settings.set('importDir', dirOf(p));
        if (isYmapXml(p)) {
          const xml = await this.native.readFile(p, 'utf8');
          const has = ymapContents(xml), nOccl = has.boxes + has.models;
          const addOccluders = (offset) => {
            const oc = importOccluders(this, xml, baseOf(p), offset);
            this.toast(`Imported occlusion: ${oc.boxes} box(es), ${oc.models} mesh(es)${oc.skipped ? `; ${oc.skipped} unreadable, skipped` : ''}`, oc.skipped ? 'warn' : 'ok', 6000);
            return oc.objects;
          };
          if (!has.entities) { // occlusion-only map
            if (!nOccl) throw new Error('This map file has no objects and no occlusion');
            objs = addOccluders(null);
            this.placeImported(objs, { worldCoords: o.worldCoords });
            this.sm.select(objs);
            this.frameIfFar(objs);
            return objs;
          }
          const cam = this.viewport.camera.position;
          const camGta = [cam.x, -cam.z, cam.y];
          const sd = this.extensions.get('fivem')?.serialize?.(this) || {};
          const center = o.ymap?.around === 'mlo' ? (sd.originGta || camGta) : o.ymap?.around === 'all' ? null : camGta;
          const r = await importYmap(this, p, { worldCoords: o.worldCoords, center, radius: o.ymap?.around === 'all' ? 0 : o.ymap?.radius || 0, max: o.ymap?.max || 150, texsize: o.ymap?.hires ? 4096 : 256, progress: (m) => this.status(m) });
          objs = r.objects;
          if (nOccl) objs = [...objs, ...addOccluders(r.offset)];
          const rep = r.report;
          this.toast(`Placed ${rep.placed} object(s) from ${rep.models} model(s)${rep.failed.length ? `; ${rep.failed.length} model(s) not found` : ''}${rep.requested > rep.placed ? ` (of ${rep.requested} in range, limited)` : ''}`, rep.failed.length ? 'warn' : 'ok', 8000);
          if (rep.failed.length) this.ui.dialog({ title: 'Some models were not found', body: Object.assign(document.createElement('pre'), { style: 'white-space:pre-wrap;user-select:text;max-height:50vh;overflow:auto', textContent: rep.failed.join(String.fromCharCode(10)) }) });
          this.status('');
          this.sm.select(objs);
          return objs;
        }
        if (isGtaXml(p)) objs = await this.importGtaXmlPath(p, { lights: false });
        else {
          const upAxis = o.upAxis === 'auto' ? (/\.(obj|fbx|stl|ply)$/i.test(p) ? 'Z' : 'Y') : o.upAxis;
          objs = await this.importPath(p, { upAxis, scale: o.scale || 1 });
        }
      }
      // "world coordinates" with no position typed: look up where the game's map places this model
      let located = false;
      if (o.worldCoords && !o.gtaPos && (o.source === 'prop' || isGtaXml(o.path))) located = await this.placeFromGameMap(objs, o.source === 'prop' ? o.prop : null);
      if (!located) this.placeImported(objs, { worldCoords: o.worldCoords, gtaPos: o.gtaPos, heading: o.heading });
      objs = [...objs, ...addGtaLights(this, objs)]; // once the models are where they belong
      this.sm.select(objs);
      this.frameIfFar(objs);
      return objs;
    } catch (e) {
      console.error(e);
      this.toast('Import failed: ' + (e.message || e), 'error', 9000);
      return null;
    } finally {
      this._suspendCommit = false;
      this.status('');
      if (objs && objs.length) this.commit('Import');
    }
  }

  /**
   * Put imported GTA models where the game's map files place them. Each object is looked up by its model
   * name; with several placements the user picks one (nearest to the camera first).
   * @returns true if at least one object was placed
   */
  async placeFromGameMap(objs, name = null, choose = null) {
    const gt = this.gtaTextures, n = this.native.gtatex;
    if (!gt?.toolOk || !gt?.gameDir || !n?.locate) { this.toast('Link your GTA V folder (Library → GTA V Textures) to look up map positions; the file coordinates were kept.', 'warn', 7000); return false; }
    const cam = this.viewport.camera.position, camG = [cam.x, -cam.z, cam.y];
    let any = false;
    for (const o of objs) {
      const model = (name || o.name).toLowerCase().replace(/\.\d{3}$/, '');
      this.status(`Looking up ${model} in the GTA V map (the first lookup indexes the whole map and takes about a minute)…`);
      let r;
      try { r = await n.locate(gt.gameDir, gt.toolPath, { name: model }); } catch (e) { this.toast(`Map lookup failed: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error', 9000); continue; }
      const dist = (p) => Math.hypot(p.position[0] - camG[0], p.position[1] - camG[1], p.position[2] - camG[2]);
      const list = (r.placements || []).sort((a, b) => dist(a) - dist(b));
      if (!list.length) { this.toast(`${model} isn't placed in any map file (it may be inside an interior, or placed by a script). File coordinates kept.`, 'warn', 8000); continue; }
      const pick = list.length === 1 ? list[0] : choose ? choose(list) : await this._choosePlacement(model, list);
      if (!pick) continue;
      this.applyPlacement(o, pick);
      any = true;
      this.toast(`${model} placed at GTA ${pick.position.map((v) => v.toFixed(2)).join(', ')} (${pick.ymap})`, 'ok', 6000);
    }
    this.status('');
    this.sm.transformsCommitted(objs);
    return any;
  }

  applyPlacement(o, p) {
    o.position.fromArray(gtaToApp(p.position));
    o.quaternion.copy(wxyzToThree(gtaQuatToApp(p.rotation)));
    o.scale.set(p.scaleXY || 1, p.scaleZ || 1, p.scaleXY || 1);
    o.updateMatrixWorld(true);
  }

  /** Dialog: pick one of several map placements. */
  async _choosePlacement(model, list) {
    const sel = document.createElement('select');
    sel.className = 'vf-select'; sel.size = Math.min(14, list.length); sel.style.width = '100%';
    const cam = this.viewport.camera.position;
    list.slice(0, 300).forEach((p, i) => {
      const d = Math.hypot(p.position[0] - cam.x, p.position[1] + cam.z, p.position[2] - cam.y);
      const op = document.createElement('option');
      op.value = i; op.selected = i === 0;
      op.textContent = `${p.position.map((v) => v.toFixed(1)).join(', ')}  ·  ${p.ymap}${p.mlo ? ' (interior)' : ''}  ·  ${d < 1000 ? d.toFixed(0) + ' m' : (d / 1000).toFixed(1) + ' km'} away`;
      sel.append(op);
    });
    const body = document.createElement('div');
    body.style.minWidth = '560px';
    const hint = document.createElement('div'); hint.className = 'vf-hint'; hint.style.marginBottom = '6px';
    hint.textContent = `${model} is placed ${list.length} times in the map. Choose which one to use (nearest to the camera first):`;
    body.append(hint, sel);
    const ok = await this.ui.dialog({ title: 'Which location?', body, buttons: [{ label: 'Keep file coordinates', value: false }, { label: 'Place here', value: true, primary: true }], onOpen: () => sel.focus() });
    return ok ? list[+sel.value] : null;
  }

  /** Move the camera to the import when it's far from where the user is looking. */
  frameIfFar(objs) {
    if (!objs.length) return;
    const box = new THREE.Box3();
    objs.forEach((o) => box.expandByObject(o));
    if (box.isEmpty()) return;
    if (box.getCenter(new THREE.Vector3()).distanceTo(this.viewport.camera.position) > 120) this.viewport.fly.frame(box);
  }

  async importPath(p, opts = {}) {
    if (this.mode === 'edit') this.setMode('object');
    if (isGtaXml(p)) return this.importGtaXmlPath(p);
    if (isYbnXml(p)) return this.importYbnPath(p);
    if (/\.(ybn|ydr|yft|ydd|ymap|ytd|ytyp)$/i.test(p)) throw new Error('This is a binary GTA file. Export it as XML in CodeWalker, then import the .xml file.');
    const items = await importFile(p, this.native, opts);
    const objs = items.map((it) => this.sm.addMesh(it.editMesh, { name: it.name, mats: it.mats, mat: it.mat }));
    this.sm.select(objs);
    this.commit('Import');
    this.toast(`Imported ${objs.length} object(s) from ${p.replace(/^.*[\\/]/, '')}`);
    return objs;
  }

  /** GTA V model XML (CodeWalker .ydr/.yft/.ydd .xml): meshes + materials, textures pulled automatically. */
  async importGtaXmlPath(p, { lights = true } = {}) {
    this.toast('Importing ' + p.replace(/^.*[\\/]/, '') + ' and pulling its textures…', 'info', 2500);
    const { items, report } = await importGtaXml(this, p, { progress: (m) => this.status(m) });
    this.status('');
    const objs = items.map((it) => this.sm.addMesh(it.editMesh, { name: it.name, mats: it.mats, props: it.props }));
    objs.forEach((o, i) => { o.userData.gtaLights = items[i].lights; });
    const lit = lights ? addGtaLights(this, objs) : [];
    this.sm.select([...objs, ...lit]);
    this.commit('Import GTA model');
    const t = report.textures;
    const parts = [`${objs.length} object(s)`];
    if (t.folder.length) parts.push(`${t.folder.length} texture(s) from the export folder`);
    if (t.game.length) parts.push(`${t.game.length} from GTA V`);
    if (t.missing.length) parts.push(`${t.missing.length} missing`);
    this.toast('Imported ' + parts.join(', '), t.missing.length ? 'warn' : 'ok', 7000);
    if (t.missing.length) this._missingTexturesDialog(t.missing);
    return objs;
  }

  /** GTA V collision XML (.ybn.xml): one FiveM collision object per bound, with per-face materials. */
  async importYbnPath(p) {
    const { items, stats } = parseYbnXml(await this.native.readFile(p, 'utf8'), baseOf(p));
    const objs = items.map((it) => {
      const o = this.sm.addMesh(it.editMesh, { name: it.name, position: it.origin, props: { fivem: it.fivem, gtaYbn: { path: p, index: it.index } } });
      applyStyle(this, o);
      return o;
    });
    refreshStyles(this);
    this.sm.select(objs);
    this.commit('Import collision');
    const what = Object.entries(stats.shapes).map(([k, n]) => `${n.toLocaleString()} ${k.toLowerCase()}${n === 1 ? '' : k === 'Box' ? 'es' : 's'}`).join(', ');
    this.toast(`Imported ${objs.length} collision object(s): ${what}${stats.skipped ? `; ${stats.skipped} unreadable shape(s) skipped` : ''}`, stats.skipped ? 'warn' : 'ok', 7000);
    return objs;
  }

  /** Tools → Pull Textures: fill in the textures imported models are missing (selection, else everything). */
  async pullTexturesDialog() {
    const objs = this.sm.selection.length ? [...this.sm.selection] : [...this.sm.objects];
    if (!objs.length) { this.toast('There is nothing to pull textures for', 'warn'); return null; }
    this.toast(`Pulling textures for ${objs.length} object(s)…`, 'info', 2500);
    const progress = (m) => this.status(m);
    try {
      let r = await pullTextures(this, objs, { progress });
      // no texture names recorded: ask for the model file they came from
      if (r.needXml.length) {
        const p = await this.ui.dialog({ title: 'Which model file?', body: `No texture names are stored for: ${r.needXml.slice(0, 8).join(', ')}${r.needXml.length > 8 ? '…' : ''}. Choose the CodeWalker XML (.ydr.xml / .yft.xml / .ydd.xml) they were imported from to read the names.`, buttons: [{ label: 'Skip', value: false }, { label: 'Choose file…', value: true, primary: true }] })
          ? (await this.native.openDialog({ title: 'Model XML', defaultPath: this.settings.get('importDir') || undefined, filters: [{ name: 'GTA model XML', extensions: ['xml'] }] }))?.[0] : null;
        if (p && isGtaXml(p)) {
          const r2 = await pullTextures(this, r.needXml.map((n) => this.sm.resolve(n)).filter(Boolean), { xmlPath: p, progress });
          r = { objects: r.objects + r2.objects, slots: r.slots + r2.slots, needXml: r2.needXml, textures: Object.fromEntries(['folder', 'game', 'missing'].map((k) => [k, [...new Set([...r.textures[k], ...r2.textures[k]])]])) };
        } else if (p) this.toast('That is not a .ydr.xml, .yft.xml or .ydd.xml file', 'warn');
      }
      if (r.objects) this.commit('Pull textures');
      const t = r.textures, n = t.folder.length + t.game.length;
      this.toast(n || r.objects ? `Pulled ${n} texture(s) into ${r.slots} material slot(s)${t.missing.length ? `; ${t.missing.length} not found` : ''}` : t.missing.length ? `${t.missing.length} texture(s) not found` : 'No missing textures', t.missing.length ? 'warn' : 'ok', 6000);
      if (t.missing.length) this._missingTexturesDialog(t.missing);
      return r;
    } catch (e) {
      console.error(e);
      this.toast('Pull textures failed: ' + (e.message || e), 'error', 9000);
      return null;
    } finally { this.status(''); }
  }

  _missingTexturesDialog(missing) {
    const why = this.gtaTextures?.toolOk ? 'not in the export folder and not found in the GTA V texture catalog' : 'not in the export folder; link your GTA V folder (Library → GTA V Textures) to pull vanilla textures';
    this.ui.dialog({ title: 'Some textures were not found', body: Object.assign(document.createElement('pre'), { style: 'white-space:pre-wrap;user-select:text;max-height:50vh;overflow:auto', textContent: `${missing.join('\n')}\n\n(${why})` }) });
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
    const together = this.collab?.active ? ` (together with ${[...this.collab.people.values()].map((x) => x.name).join(', ') || '…'})` : '';
    this.native?.setTitle(`${this.sm.history.dirty ? '• ' : ''}${name}${together} — Vertex Forge`, { dirty: !!this.sm.history.dirty, file: this.filePath || null });
  }
}

/** Throws when a file is not a usable project, and fills in what a hand-made or damaged file may lack. */
function checkProject(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.objects)) throw new Error('This is not a Vertex Forge project (it has no list of objects)');
  const nums = (v, n, d) => (Array.isArray(v) && v.length === n && v.every(Number.isFinite) ? v : d);
  data.objects.forEach((o, i) => {
    if (!o || typeof o !== 'object' || !o.mesh || !(o.mesh.packed || (Array.isArray(o.mesh.positions) && Array.isArray(o.mesh.faces)))) throw new Error(`The project is damaged: object ${i + 1}${o?.name ? ` (${o.name})` : ''} has no mesh`);
    if (!o.mesh.packed) { const n = o.mesh.positions.length; if (o.mesh.faces.some((f) => !Array.isArray(f) || f.some((v) => !(v >= 0 && v < n)))) throw new Error(`The project is damaged: ${o.name || `object ${i + 1}`} has faces without vertices`); }
    o.position = nums(o.position, 3, [0, 0, 0]);
    o.quaternion = nums(o.quaternion, 4, [0, 0, 0, 1]);
    o.scale = nums(Array.isArray(o.scale) ? o.scale : [o.scale, o.scale, o.scale], 3, [1, 1, 1]);
  });
}

export { EXPORT_FORMATS };
