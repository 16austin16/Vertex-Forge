// UI — menubar, toolbar, outliner, properties, status bar, dialogs, toasts.
import * as THREE from 'three';
import { el, vec3Input, numInput, row, section, btn } from './dom.js';
import { EXPORT_FORMATS } from '../io/exporters.js';
import { ActionBar } from './ActionBar.js';
import { LibraryPanel } from './LibraryPanel.js';

const ICONS = {
  select: '<svg viewBox="0 0 24 24"><path d="M5 3l13 8-6 1.5L9 19z"/></svg>',
  move: '<svg viewBox="0 0 24 24"><path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/></svg>',
  rotate: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v4h-4"/></svg>',
  scale: '<svg viewBox="0 0 24 24"><rect x="4" y="10" width="10" height="10"/><path d="M13 11l7-7M15 4h5v5"/></svg>',
  cube: '<svg viewBox="0 0 24 24"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 18l4-12 8 4-4 8z"/><circle cx="4" cy="18" r="1.6"/><circle cx="8" cy="6" r="1.6"/><circle cx="16" cy="10" r="1.6"/><circle cx="12" cy="18" r="1.6"/></svg>',
  frame: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><circle cx="12" cy="12" r="3"/></svg>',
  library: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><path d="M16.5 13.5v6M13.5 16.5h6"/></svg>',
  export: '<svg viewBox="0 0 24 24"><path d="M12 3v12M7 8l5-5 5 5"/><path d="M4 15v5h16v-5"/></svg>',
  help: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7v.5M12 17.5v.1"/></svg>',
};

export class UI {
  constructor(app) {
    this.app = app;
    this.modalOpen = false;
    this.propTab = 'object';
  }

  build() {
    this.actionBar = new ActionBar(this.app, this);
    this.actionBar._buildQuickBar();
    this._buildMenubar();
    this._buildToolbar();
    this._buildViewportHeader();
    this._buildSplitter();
    this.renderOutliner();
    this.renderProperties();
    this._wire();
    this.updateStatus();
    this.actionBar.build();
    this.library = new LibraryPanel(this.app, this);
    this.library.build();
    this.app.events.on('selection', () => this.library.syncSaveButton());
    document.getElementById('vp-nav-hint').textContent = 'WASD fly · hold Wheel/Right-mouse to look · right-click = menu · F1 help';
  }

  _wire() {
    const a = this.app;
    let pending = false;
    const refresh = () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; this.renderOutliner(); this.renderProperties(); this.updateStatus(); this._syncHeader(); });
    };
    a.events.on('selection', refresh);
    a.events.on('scene', refresh);
    a.events.on('mode', refresh);
    a.events.on('tool', () => this._syncToolbar());
    a.events.on('extensions', () => { this._buildMenubar(); refresh(); });
    a.events.on('editSelection', () => { this.updateStatus(); if (this.propTab === 'mesh') this.renderProperties(); });
    let tPending = false;
    a.events.on('transform', () => {
      if (tPending) return; tPending = true;
      requestAnimationFrame(() => { tPending = false; if (this.propTab === 'object') this._updateTransformFields(); });
    });
    a.events.on('camera', () => this._updateCameraInfo());
    a.viewport.fly.onSpeed = () => this._updateCameraInfo();
    a.viewport.fly.onContextClick = (x, y) => this.showContextMenu(x, y);
    a.sm.on('history', () => { a.updateTitle(); });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'F1') { e.preventDefault(); this.showHelp(); }
    });
    // close menus on outside click
    window.addEventListener('pointerdown', (e) => { if (!e.target.closest('#menubar')) this._closeMenus(); });
    this._updateCameraInfo();
  }

  // ---------- menubar ----------
  _menus() {
    const a = this.app;
    const prim = Object.entries(a.PRIMITIVES).map(([k, p]) => ({ label: p.label, action: () => a.addPrimitive(k) }));
    const menus = [
      { label: 'File', items: [
        { label: 'New', sc: 'Ctrl+N', action: async () => (await this.confirm('Start a new scene? Unsaved changes are lost.')) && a.newScene() },
        { label: 'Open…', sc: 'Ctrl+O', action: () => a.openProject() },
        { label: 'Save', sc: 'Ctrl+S', action: () => a.saveProject() },
        { label: 'Save As…', sc: 'Ctrl+Shift+S', action: () => a.saveProject(true) },
        { separator: true },
        { label: 'Import…', sc: 'Ctrl+I', action: () => a.importDialog() },
        { label: 'Export (triangulated + optimised)…', sc: 'Ctrl+E', action: () => this.showExportDialog() },
        { separator: true },
        { label: 'Asset Library', sc: 'L', action: () => this.library.toggle() },
        { label: 'Save Selection to Library…', action: () => this.library.saveSelection() },
        { separator: true },
        { label: 'Settings…', action: () => this.showSettings() },
      ] },
      { label: 'Edit', items: [
        { label: 'Undo', sc: 'Ctrl+Z', action: () => a.undo() },
        { label: 'Redo', sc: 'Ctrl+Y', action: () => a.redo() },
        { separator: true },
        { label: 'Duplicate', sc: 'Ctrl+D', action: () => a.duplicateSelected() },
        { label: 'Delete', sc: 'X / Del', action: () => a.deleteSelected() },
        { label: 'Join', sc: 'Ctrl+J', action: () => a.joinSelected() },
        { separator: true },
        { label: 'Select All', sc: 'Ctrl+A', action: () => (a.mode === 'edit' ? a.edit.selectAll() : a.sm.selectAll()) },
        { label: 'Apply Transforms', action: () => a.applyTransforms() },
        { label: 'Origin to Geometry', action: () => a.originToGeometry() },
        { label: 'Origin to Bottom', action: () => a.originToGeometry(undefined, 'bottom') },
      ] },
      { label: 'Add', items: prim },
      { label: 'Mesh', items: [
        { label: 'Toggle Edit Mode', sc: 'Tab', action: () => a.setMode(a.mode === 'edit' ? 'object' : 'edit') },
        { separator: true },
        { label: 'Extrude Faces', sc: 'E', action: () => this._inEdit(() => a.edit.extrude()) },
        { label: 'Inset Faces', sc: 'I', action: () => this._inEdit(async () => { const v = await this.prompt('Inset amount (0-1)', '0.2'); if (v != null) a.edit.inset(parseFloat(v)); }) },
        { label: 'Fill (make face)', sc: 'Shift+F', action: () => this._inEdit(() => a.edit.fill()) },
        { label: 'Merge at Center', sc: 'M', action: () => this._inEdit(() => a.edit.merge()) },
        { label: 'Merge by Distance', action: () => this._inEdit(() => a.edit.mergeByDistance(0.001)) },
        { label: 'Subdivide', action: () => this._inEdit(() => a.edit.subdivide()) },
        { label: 'Delete', sc: 'X', action: () => this._inEdit(() => a.edit.deleteSelected()) },
        { separator: true },
        { label: 'Flip Normals', action: () => this._inEdit(() => a.edit.flip()) },
        { label: 'Recalculate Normals Outside', sc: 'Shift+N', action: () => this._inEdit(() => a.edit.recalcNormals()) },
        { label: 'Select Linked', sc: 'Ctrl+L', action: () => this._inEdit(() => a.edit.selectLinked()) },
        { separator: true },
        { label: 'Check Mesh (problems)…', action: () => this.showCheckMesh() },
      ] },
      { label: 'View', items: [
        { label: 'Frame Selected', sc: 'F', action: () => a.frameSelection() },
        { label: 'Top', sc: 'Num7', action: () => a.viewFrom('top') },
        { label: 'Front', sc: 'Num1', action: () => a.viewFrom('front') },
        { label: 'Right', sc: 'Num3', action: () => a.viewFrom('right') },
        { separator: true },
        { label: (a.settings.get('showGrid') ? '✓ ' : '') + 'Grid', action: () => { a.settings.set('showGrid', !a.settings.get('showGrid')); this._buildMenubar(); } },
        { label: (a.settings.get('showWireframe') ? '✓ ' : '') + 'Wireframe Overlay', action: () => { a.settings.set('showWireframe', !a.settings.get('showWireframe')); this._buildMenubar(); } },
        { label: 'X-ray (edit mode)', sc: 'Alt+Z', action: () => { a.edit.xray = !a.edit.xray; a.edit.rebuildOverlay(); } },
        { separator: true },
        { label: 'Camera Settings…', action: () => this.showSettings() },
      ] },
    ];
    for (const ext of a.extensions.enabled()) {
      if (ext.menu) {
        try { menus.push({ label: ext.menuLabel || ext.name, items: ext.menu(a).map(normalizeItem) }); } catch (e) { console.error(e); }
      }
    }
    menus.push({ label: 'Help', items: [{ label: 'Controls & Shortcuts', sc: 'F1', action: () => this.showHelp() }, { label: 'MCP Server Info', action: () => this.showMcpInfo() }] });
    return menus;
  }

  _inEdit(fn) {
    if (this.app.mode !== 'edit') this.app.setMode('edit');
    if (this.app.mode === 'edit') fn();
  }

  _buildMenubar() {
    const bar = document.getElementById('menubar');
    bar.innerHTML = '';
    bar.append(el('span', { class: 'brand' }, 'Vertex Forge'));
    for (const m of this._menus()) {
      const node = el('div', { class: 'menu' }, m.label);
      node.addEventListener('pointerdown', (e) => {
        if (e.target !== node) return;
        const wasOpen = node.classList.contains('open');
        this._closeMenus();
        if (!wasOpen) { node.classList.add('open'); node.append(this._dropdown(m.items)); }
      });
      node.addEventListener('pointerenter', () => {
        if (bar.querySelector('.menu.open') && !node.classList.contains('open')) { this._closeMenus(); node.classList.add('open'); node.append(this._dropdown(m.items)); }
      });
      bar.append(node);
    }
    bar.append(el('div', { class: 'spacer' }));
    this.actionBar?.mountQuickBar(bar);
    const on = this.app.settings.get('fivemMode');
    const t = el('div', { class: 'fivem-toggle' + (on ? ' on' : ''), title: 'Toggle the FiveM / GTA V toolset' }, el('span', { class: 'dot' }), 'FiveM Mode');
    t.addEventListener('click', () => { this.app.settings.set('fivemMode', !this.app.settings.get('fivemMode')); });
    bar.append(t);
  }

  _dropdown(items) {
    const dd = el('div', { class: 'dropdown' });
    for (const it of items) {
      if (it.separator) { dd.append(el('div', { class: 'sep' })); continue; }
      const node = el('div', { class: 'item' + (it.disabled ? ' disabled' : '') }, el('span', {}, it.label), el('span', { class: 'sc' }, it.submenu ? '▸' : it.sc || ''));
      if (it.submenu) node.append(this._dropdown(it.submenu));
      else node.addEventListener('pointerup', (e) => { e.stopPropagation(); this._closeMenus(); Promise.resolve().then(() => it.action?.()).catch((err) => this.toast(String(err.message || err), 'error')); });
      dd.append(node);
    }
    return dd;
  }

  _closeMenus() {
    document.querySelectorAll('#menubar .menu.open').forEach((m) => { m.classList.remove('open'); m.querySelector('.dropdown')?.remove(); });
  }

  // ---------- toolbar ----------
  _buildToolbar() {
    const a = this.app;
    const tb = document.getElementById('toolbar');
    tb.innerHTML = '';
    const tools = [['select', 'Select (V)'], ['move', 'Move (G)'], ['rotate', 'Rotate (R)'], ['scale', 'Scale (T)']];
    for (const [id, title] of tools) {
      const b = el('div', { class: 'tb', title, 'data-tool': id, html: ICONS[id] });
      b.addEventListener('click', () => a.setTool(id));
      tb.append(b);
    }
    tb.append(el('div', { class: 'sep' }));
    const add = el('div', { class: 'tb', title: 'Add primitive', html: ICONS.cube });
    add.addEventListener('click', (e) => this._popup(e, Object.entries(a.PRIMITIVES).map(([k, p]) => ({ label: p.label, action: () => a.addPrimitive(k) }))));
    tb.append(add);
    const ed = el('div', { class: 'tb', title: 'Edit mode (Tab)', 'data-mode': 'edit', html: ICONS.edit });
    ed.addEventListener('click', () => a.setMode(a.mode === 'edit' ? 'object' : 'edit'));
    tb.append(ed);
    const lb = el('div', { class: 'tb', title: 'Asset library (L)', html: ICONS.library });
    lb.addEventListener('click', () => this.library.toggle());
    tb.append(lb);
    a.events.on('library', (open) => lb.classList.toggle('active', open));
    const fr = el('div', { class: 'tb', title: 'Frame selected (F)', html: ICONS.frame });
    fr.addEventListener('click', () => a.frameSelection());
    tb.append(fr);
    tb.append(el('div', { class: 'sep' }));
    const ex = el('div', { class: 'tb', title: 'Export (Ctrl+E)', html: ICONS.export });
    ex.addEventListener('click', () => this.showExportDialog());
    tb.append(ex);
    const hp = el('div', { class: 'tb', title: 'Help (F1)', html: ICONS.help });
    hp.addEventListener('click', () => this.showHelp());
    tb.append(hp);
    this._syncToolbar();
  }

  _syncToolbar() {
    document.querySelectorAll('#toolbar .tb[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === this.app.tool));
    document.querySelectorAll('#toolbar .tb[data-mode]').forEach((b) => b.classList.toggle('active', this.app.mode === 'edit'));
  }

  _popup(e, items, title = null) {
    this._closeMenus();
    document.querySelectorAll('.popup-dd').forEach((n) => n.remove());
    const dd = this._dropdown(items);
    if (title) dd.prepend(el('div', { class: 'dd-title' }, title));
    dd.classList.add('popup-dd');
    dd.style.position = 'fixed';
    dd.style.left = e.clientX + 8 + 'px';
    dd.style.top = e.clientY - 10 + 'px';
    document.body.append(dd);
    // keep the menu on screen
    const r = dd.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 4) dd.style.top = Math.max(4, window.innerHeight - r.height - 4) + 'px';
    if (r.right > window.innerWidth - 4) dd.style.left = Math.max(4, e.clientX - r.width - 4) + 'px';
    const close = (ev) => { if (!dd.contains(ev.target)) { dd.remove(); window.removeEventListener('pointerdown', close, true); } };
    setTimeout(() => window.addEventListener('pointerdown', close, true));
    dd.addEventListener('pointerup', () => setTimeout(() => dd.remove()));
  }

  // ---------- right-click context menu ----------
  showContextMenu(x, y) {
    const a = this.app;
    if (this.modalOpen) return;
    let items, title;
    if (a.mode === 'edit') {
      const e = a.edit;
      const fs = e.selectedFaceSet(), vs = e.selectedVertSet();
      const nF = fs.size, nV = vs.size;
      title = nF ? `${nF} face${nF > 1 ? 's' : ''} selected` : nV ? `${nV} vert${nV > 1 ? 's' : ''} selected` : 'Edit mode';
      items = [];
      if (nF) {
        items.push(
          { label: 'Merge Faces', sc: 'Alt+M', action: () => e.mergeFaces(), disabled: nF < 2 },
          { label: 'Extrude', sc: 'E', action: () => e.extrude() },
          { label: 'Inset…', sc: 'I', action: async () => { const v = await this.prompt('Inset amount (0-1)', '0.2'); if (v != null) e.inset(parseFloat(v)); } },
          { label: 'Subdivide', action: () => e.subdivide() },
          { label: 'Triangulate', sc: 'Ctrl+T', action: () => e.triangulate() },
          { separator: true },
          { label: 'Duplicate Faces', sc: 'Ctrl+D', action: () => e.duplicateFaces() },
          { label: 'Separate to New Object', sc: 'P', action: () => e.separate() },
          { separator: true },
          { label: 'Flip Normals', action: () => e.flip() },
          { label: 'Recalculate Normals', sc: 'Shift+N', action: () => e.recalcNormals() },
          { separator: true });
      }
      if (nV >= 2) {
        items.push(
          { label: 'Merge Vertices at Center', sc: 'M', action: () => e.merge() },
          { label: 'Merge by Distance', action: () => e.mergeByDistance(0.001) });
      }
      if (nV >= 3) items.push({ label: 'Fill (Make Face)', sc: 'Shift+F', action: () => e.fill() });
      if (nV) {
        items.push(
          { separator: true },
          { label: 'Select Linked', sc: 'Ctrl+L', action: () => e.selectLinked() },
          nF ? { label: 'Select Faces Facing Same Way', action: () => e.selectFacing(5) } : null,
          { label: 'Deselect All', sc: 'Esc', action: () => { e.selVerts.clear(); e.selFaces.clear(); e.rebuildOverlay(); a.events.emit('editSelection'); } },
          { separator: true },
          { label: nF && e.selectMode === 'face' ? 'Delete Faces' : 'Delete', sc: 'X', action: () => e.deleteSelected() });
      } else {
        items.push(
          { label: 'Select All', sc: 'Ctrl+A', action: () => e.selectAll() },
          { label: 'Select Mode', submenu: [
            { label: 'Vertex', sc: '1', action: () => e.setSelectMode('vertex') },
            { label: 'Edge', sc: '2', action: () => e.setSelectMode('edge') },
            { label: 'Face', sc: '3', action: () => e.setSelectMode('face') }] });
      }
      items.push({ separator: true }, { label: 'Frame Selection', sc: 'F', action: () => a.frameSelection() }, { label: 'Exit Edit Mode', sc: 'Tab', action: () => a.setMode('object') });
    } else {
      // select what is under the cursor if it isn't already part of the selection
      const hit = a.viewport.pickObject({ clientX: x, clientY: y });
      if (hit && !a.sm.selection.includes(hit.object)) a.sm.select([hit.object]);
      const sel = a.sm.selection, o = a.sm.active;
      if (sel.length) {
        title = sel.length > 1 ? `${sel.length} objects` : o.name;
        const setShade = (smooth) => { for (const s of sel) { s.userData.vf.editMesh.smooth = smooth; a.sm.updateGeometry(s); } a.commit(smooth ? 'Shade smooth' : 'Shade flat'); };
        items = [
          { label: 'Edit Mesh', sc: 'Tab', action: () => a.setMode('edit') },
          { separator: true },
          { label: 'Duplicate', sc: 'Ctrl+D', action: () => a.duplicateSelected() },
          { label: 'Join Into Active', sc: 'Ctrl+J', action: () => a.joinSelected(), disabled: sel.length < 2 },
          { label: 'Rename…', action: async () => { const n = await this.prompt('Name', o.name); if (n) { a.sm.rename(o, n.trim()); a.commit('Rename'); } } },
          { separator: true },
          { label: 'Shade Smooth', action: () => setShade(true) },
          { label: 'Shade Flat', action: () => setShade(false) },
          { label: 'Apply Transforms', action: () => a.applyTransforms() },
          { label: 'Set Origin', submenu: [
            { label: 'Origin to Geometry Center', action: () => a.originToGeometry() },
            { label: 'Origin to Bottom Center', action: () => a.originToGeometry(undefined, 'bottom') }] },
          { separator: true },
          { label: 'Frame Selected', sc: 'F', action: () => a.frameSelection() },
          { label: 'Hide', sc: 'H', action: () => { sel.forEach((s) => (s.visible = false)); a.sm.deselectAll(); a.events.emit('scene'); a.viewport.requestRender(); } },
          { label: 'Save to Library…', action: () => this.library.saveSelection() },
          { label: 'Export Selected…', action: () => this.showExportDialog() },
          { separator: true },
          { label: 'Delete', sc: 'X', action: () => a.deleteSelected() },
        ];
      } else {
        title = 'Scene';
        items = [
          { label: 'Add', submenu: Object.entries(a.PRIMITIVES).map(([k, p]) => ({ label: p.label, action: () => a.addPrimitive(k) })) },
          { label: 'Insert From Library', submenu: a.library.items.length ? a.library.items.slice(0, 40).map((it) => ({ label: it.name + '  (' + (it.category || 'General') + ')', action: () => a.library.insert(it.id) })) : [{ label: 'Library is empty', disabled: true }] },
          { label: 'Open Library', sc: 'L', action: () => this.library.toggle(true) },
          { label: 'Select All', sc: 'Ctrl+A', action: () => a.sm.selectAll() },
          { label: 'Show All Hidden', sc: 'Alt+H', action: () => { a.sm.objects.forEach((s) => (s.visible = true)); a.events.emit('scene'); a.viewport.requestRender(); } },
          { label: 'Frame All', sc: 'F', action: () => a.frameSelection() },
          { label: 'Import…', sc: 'Ctrl+I', action: () => a.importDialog() },
        ];
      }
    }
    // extensions may add their own entries (ext.contextMenu(app) => items)
    for (const ext of a.extensions.enabled()) {
      try {
        const extra = ext.contextMenu?.(a);
        if (extra?.length) items.push({ separator: true }, { label: ext.menuLabel || ext.name, submenu: extra.map(normalizeItem) });
      } catch (err) { console.error(err); }
    }
    items = items.filter(Boolean).filter((it, i, arr) => !(it.separator && (i === 0 || arr[i - 1]?.separator || i === arr.length - 1)));
    this._popup({ clientX: x, clientY: y }, items, title);
  }

  // ---------- viewport header ----------
  _buildViewportHeader() {
    const a = this.app;
    const h = document.getElementById('vp-header');
    h.innerHTML = '';
    const mode = el('div', { class: 'seg', id: 'seg-mode' },
      el('button', { 'data-v': 'object', onclick: () => a.setMode('object') }, 'Object'),
      el('button', { 'data-v': 'edit', onclick: () => a.setMode('edit') }, 'Edit'));
    const sel = el('div', { class: 'seg', id: 'seg-sel' },
      el('button', { 'data-v': 'vertex', title: '1', onclick: () => a.edit.setSelectMode('vertex') }, 'Vertex'),
      el('button', { 'data-v': 'edge', title: '2', onclick: () => a.edit.setSelectMode('edge') }, 'Edge'),
      el('button', { 'data-v': 'face', title: '3', onclick: () => a.edit.setSelectMode('face') }, 'Face'));
    h.append(mode, sel);
    a.events.on('editSelection', () => this._syncHeader());
    this._syncHeader();
  }

  _syncHeader() {
    const a = this.app;
    document.querySelectorAll('#seg-mode button').forEach((b) => b.classList.toggle('active', b.dataset.v === a.mode));
    const sel = document.getElementById('seg-sel');
    if (sel) {
      sel.style.display = a.mode === 'edit' ? 'flex' : 'none';
      sel.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === a.edit.selectMode));
    }
    this._syncToolbar();
  }

  _buildSplitter() {
    const sp = document.getElementById('splitter'), sb = document.getElementById('sidebar');
    let drag = null;
    sp.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, w: sb.offsetWidth }; sp.setPointerCapture(e.pointerId); });
    sp.addEventListener('pointermove', (e) => { if (drag) sb.style.width = Math.max(220, Math.min(700, drag.w - (e.clientX - drag.x))) + 'px'; });
    sp.addEventListener('pointerup', () => (drag = null));
  }

  // ---------- outliner ----------
  renderOutliner() {
    const a = this.app;
    const list = document.getElementById('outliner-list');
    if (list.querySelector('input')) return; // renaming in progress
    list.innerHTML = '';
    for (const o of a.sm.objects) {
      const sel = a.sm.selection.includes(o);
      const r = el('div', { class: 'ol-row' + (sel ? ' sel' : '') + (a.sm.active === o ? ' active' : '') });
      r.append(el('span', { class: 'ico' }, '▣'));
      const nm = el('span', { class: 'nm' }, o.name);
      r.append(nm);
      for (const ext of a.extensions.enabled()) {
        const badge = ext.decorateOutliner?.(a, o);
        if (badge) r.append(el('span', { class: 'vf-badge' }, badge));
      }
      const eye = el('span', { class: 'eye' + (o.visible ? '' : ' off'), title: 'Toggle visibility' }, '👁');
      eye.addEventListener('click', (e) => { e.stopPropagation(); o.visible = !o.visible; a.events.emit('scene'); a.viewport.requestRender(); });
      r.append(eye);
      r.addEventListener('click', (e) => {
        if (a.mode === 'edit') a.setMode('object');
        a.sm.select([o], e.shiftKey || e.ctrlKey ? 'toggle' : 'replace');
      });
      r.addEventListener('dblclick', () => {
        const inp = el('input', { class: 'vf-input', value: o.name });
        nm.replaceWith(inp);
        inp.focus(); inp.select();
        const done = (ok) => { if (ok && inp.value.trim() && inp.value !== o.name) { a.sm.rename(o, inp.value.trim()); a.commit('Rename'); } inp.remove(); this.renderOutliner(); };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); });
        inp.addEventListener('blur', () => done(true));
      });
      list.append(r);
    }
    if (!a.sm.objects.length) list.append(el('div', { class: 'vf-hint', style: 'padding:10px' }, 'Empty scene — use Add or the cube button.'));
  }

  // ---------- properties ----------
  renderProperties() {
    const a = this.app;
    const tabs = document.getElementById('prop-tabs');
    const body = document.getElementById('prop-body');
    if (body.contains(document.activeElement) && document.activeElement.matches('input,select,textarea')) return; // don't clobber typing
    const list = [['object', 'Object'], ['mesh', 'Mesh'], ['material', 'Material'], ['scene', 'Scene']];
    for (const ext of a.extensions.enabled()) if (ext.panel) list.push(['ext:' + ext.id, ext.panel.title || ext.name, true]);
    if (!list.some(([id]) => id === this.propTab)) this.propTab = 'object';
    tabs.innerHTML = '';
    for (const [id, label, isExt] of list) {
      const t = el('div', { class: 'tab' + (id === this.propTab ? ' active' : '') + (isExt ? ' ext' : '') }, label);
      t.addEventListener('click', () => { this.propTab = id; this.renderProperties(); });
      tabs.append(t);
    }
    body.innerHTML = '';
    const o = a.sm.active;
    try {
      if (this.propTab === 'object') this._propObject(body, o);
      else if (this.propTab === 'mesh') this._propMesh(body, o);
      else if (this.propTab === 'material') this._propMaterial(body, o);
      else if (this.propTab === 'scene') this._propScene(body);
      else {
        const ext = a.extensions.get(this.propTab.slice(4));
        ext.panel.render(a, body);
      }
    } catch (e) {
      console.error(e);
      body.append(el('div', { class: 'vf-hint' }, 'Panel error: ' + e.message));
    }
  }

  _propObject(body, o) {
    const a = this.app;
    if (!o) { body.append(el('div', { class: 'vf-hint' }, 'Nothing selected. Click an object in the viewport or outliner.')); return; }
    const s = section('Object');
    const name = el('input', { class: 'vf-input', value: o.name });
    name.addEventListener('change', () => { a.sm.rename(o, name.value.trim() || o.name); a.commit('Rename'); });
    s.append(row('Name', name));
    body.append(s);
    const t = section('Transform');
    const commit = (label) => { a.viewport.requestRender(); a.events.emit('transform'); a._attachGizmo(); a.commit(label); };
    this._tf = {
      pos: vec3Input(o.position.toArray(), (v) => { o.position.fromArray(v); commit('Move'); }, 0.1),
      rot: vec3Input([o.rotation.x, o.rotation.y, o.rotation.z].map(THREE.MathUtils.radToDeg), (v) => { o.rotation.set(...v.map(THREE.MathUtils.degToRad)); commit('Rotate'); }, 5),
      scl: vec3Input(o.scale.toArray(), (v) => { o.scale.fromArray(v); commit('Scale'); }, 0.1),
      obj: o,
    };
    t.append(row('Location', this._tf.pos.el), row('Rotation °', this._tf.rot.el), row('Scale', this._tf.scl.el));
    const dims = el('div', { class: 'vf-hint' });
    this._tf.dims = dims;
    t.append(row('Dimensions', dims));
    this._updateTransformFields();
    t.append(el('div', { class: 'vf-btns' },
      btn('Apply Transforms', () => a.applyTransforms([o])),
      btn('Origin → Center', () => a.originToGeometry([o])),
      btn('Origin → Bottom', () => a.originToGeometry([o], 'bottom'))));
    body.append(t);
    const v = section('Visibility');
    const vis = el('input', { type: 'checkbox', class: 'vf-check', checked: o.visible });
    vis.addEventListener('change', () => { o.visible = vis.checked; a.events.emit('scene'); a.viewport.requestRender(); });
    const lock = el('input', { type: 'checkbox', class: 'vf-check', checked: o.userData.vf.locked });
    lock.addEventListener('change', () => { o.userData.vf.locked = lock.checked; a._attachGizmo(); a.commit('Lock'); });
    const noexp = el('input', { type: 'checkbox', class: 'vf-check', checked: !!o.userData.vf.props.noExport });
    noexp.addEventListener('change', () => { o.userData.vf.props.noExport = noexp.checked; a.commit('Export flag'); });
    v.append(row('Visible', vis), row('Locked', lock), row('Skip export', noexp));
    body.append(v);
  }

  _updateTransformFields() {
    const tf = this._tf;
    const o = this.app.sm.active;
    if (!tf || tf.obj !== o || !o) return;
    tf.pos.set(o.position.toArray());
    tf.rot.set([o.rotation.x, o.rotation.y, o.rotation.z].map(THREE.MathUtils.radToDeg));
    tf.scl.set(o.scale.toArray());
    const d = tf.dims;
    if (d) {
      const s = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
      d.textContent = `${s.x.toFixed(3)} × ${s.y.toFixed(3)} × ${s.z.toFixed(3)} m`;
    }
  }

  _propMesh(body, o) {
    const a = this.app;
    if (!o) { body.append(el('div', { class: 'vf-hint' }, 'Nothing selected.')); return; }
    const m = o.userData.vf.editMesh;
    const s = section('Statistics');
    s.append(el('div', { class: 'vf-stat' },
      el('span', {}, 'Vertices'), el('span', {}, m.vertexCount.toLocaleString()),
      el('span', {}, 'Faces (n-gons)'), el('span', {}, m.faceCount.toLocaleString()),
      el('span', {}, 'Triangles (export)'), el('span', {}, m.triangleCount().toLocaleString())));
    if (a.mode === 'edit') {
      s.append(el('div', { class: 'vf-hint', style: 'margin-top:6px' }, `Selected: ${a.edit.selectedVertSet().size} verts, ${a.edit.selectedFaceSet().size} faces`));
    }
    body.append(s);
    const sh = section('Shading');
    const smooth = el('input', { type: 'checkbox', class: 'vf-check', checked: m.smooth });
    smooth.addEventListener('change', () => { m.smooth = smooth.checked; a.sm.updateGeometry(o); a.commit('Shading'); });
    const ang = numInput(m.autoSmoothAngle, (v) => { m.autoSmoothAngle = v; a.sm.updateGeometry(o); a.commit('Auto smooth'); }, 1);
    sh.append(row('Smooth', smooth), row('Auto-smooth °', ang));
    body.append(sh);
    const ops = section(a.mode === 'edit' ? 'Edit Operations' : 'Mesh Operations');
    if (a.mode === 'edit') {
      ops.append(el('div', { class: 'vf-btns' },
        btn('Extrude (E)', () => a.edit.extrude()), btn('Inset (I)', async () => { const v = await this.prompt('Inset amount (0-1)', '0.2'); if (v != null) a.edit.inset(parseFloat(v)); }),
        btn('Fill (Shift+F)', () => a.edit.fill()), btn('Merge (M)', () => a.edit.merge()),
        btn('Subdivide', () => a.edit.subdivide()), btn('Merge by Distance', () => a.edit.mergeByDistance(0.001)),
        btn('Flip Normals', () => a.edit.flip()), btn('Recalc Normals', () => a.edit.recalcNormals()),
        btn('Delete (X)', () => a.edit.deleteSelected(), 'danger')));
      ops.append(el('div', { class: 'vf-hint', style: 'margin-top:6px' }, '1/2/3 vertex/edge/face · click / Shift+click / drag box · Ctrl+A all · Ctrl+L linked · Alt+Z x-ray'));
    } else {
      ops.append(el('div', { class: 'vf-btns' },
        btn('Edit Mode (Tab)', () => a.setMode('edit'), 'primary'),
        btn('Merge by Distance', () => { const n = m.mergeByDistance(0.0001); a.sm.updateGeometry(o); a.commit('Merge by distance'); a.toast(`Removed ${n} vertices`); }),
        btn('Recalc Normals', () => { m.recalcNormalsOutside(); a.sm.updateGeometry(o); a.commit('Recalculate normals'); }),
        btn('Subdivide', () => { m.subdivideFaces(); a.sm.updateGeometry(o); a.commit('Subdivide'); }),
        btn('Check Mesh…', () => this.showCheckMesh())));
    }
    body.append(ops);
  }

  _propMaterial(body, o) {
    const a = this.app;
    if (!o) { body.append(el('div', { class: 'vf-hint' }, 'Nothing selected.')); return; }
    const mat = o.userData.vf.mat;
    const s = section('Material');
    const set = (patch, label = 'Material') => { a.sm.setMaterial(o, patch); a.commit(label); };
    const nm = el('input', { class: 'vf-input', value: mat.name });
    nm.addEventListener('change', () => set({ name: nm.value }));
    const col = el('input', { type: 'color', class: 'vf-input', value: mat.color });
    col.addEventListener('input', () => { a.sm.setMaterial(o, { color: col.value }); });
    col.addEventListener('change', () => set({ color: col.value }));
    s.append(row('Name', nm), row('Base color', col),
      row('Roughness', numInput(mat.roughness, (v) => set({ roughness: clamp01(v) }), 0.05)),
      row('Metalness', numInput(mat.metalness, (v) => set({ metalness: clamp01(v) }), 0.05)),
      row('Opacity', numInput(mat.opacity, (v) => set({ opacity: clamp01(v) }), 0.05)));
    const ds = el('input', { type: 'checkbox', class: 'vf-check', checked: mat.doubleSided });
    ds.addEventListener('change', () => set({ doubleSided: ds.checked }));
    s.append(row('Double sided', ds));
    body.append(s);
    const t = section('Texture');
    if (mat.map) t.append(el('img', { src: mat.map, style: 'max-width:100%;max-height:160px;display:block;margin-bottom:6px;border-radius:3px' }));
    t.append(el('div', { class: 'vf-btns' },
      btn(mat.map ? 'Replace Image…' : 'Load Image…', async () => {
        const p = (await a.native.openDialog({ filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] }))?.[0];
        if (!p) return;
        const ext = p.split('.').pop().toLowerCase();
        set({ map: `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,` + (await a.native.readFile(p, 'base64')) }, 'Texture');
        this.renderProperties();
      }),
      mat.map ? btn('Remove', () => { set({ map: null }, 'Remove texture'); this.renderProperties(); }, 'danger') : null));
    t.append(el('div', { class: 'vf-hint', style: 'margin-top:6px' }, 'Faces without UVs get automatic box-projected UVs (1 tile per metre).'));
    body.append(t);
    if (a.sm.selection.length > 1) {
      body.append(el('div', { class: 'vf-btns' }, btn('Copy material to selected', () => {
        for (const x of a.sm.selection) if (x !== o) a.sm.setMaterial(x, structuredClone(mat));
        a.commit('Copy material');
      })));
    }
  }

  _propScene(body) {
    const a = this.app;
    const st = a.sm.stats();
    const s = section('Scene');
    s.append(el('div', { class: 'vf-stat' },
      el('span', {}, 'Objects'), el('span', {}, st.objects),
      el('span', {}, 'Vertices'), el('span', {}, st.verts.toLocaleString()),
      el('span', {}, 'Faces'), el('span', {}, st.faces.toLocaleString()),
      el('span', {}, 'Triangles'), el('span', {}, st.tris.toLocaleString())));
    body.append(s);
    const c = section('Camera');
    c.append(row('Fly speed', numInput(a.settings.get('flySpeed'), (v) => (a.viewport.fly.speed = v), 0.5)),
      row('Look sens.', numInput(a.settings.get('lookSensitivity'), (v) => a.settings.set('lookSensitivity', Math.max(0.05, v)), 0.1)));
    c.append(el('div', { class: 'vf-btns' }, btn('All camera settings…', () => this.showSettings())));
    body.append(c);
    const f = section('Optional toolsets');
    const fm = el('input', { type: 'checkbox', class: 'vf-check', checked: a.settings.get('fivemMode') });
    fm.addEventListener('change', () => a.settings.set('fivemMode', fm.checked));
    f.append(row('FiveM mode', fm), el('div', { class: 'vf-hint' }, 'Adds GTA V / FiveM MLO tools: rooms, portals, collision, entities, LODs, validation and CodeWalker XML export.'));
    body.append(f);
  }

  // ---------- status ----------
  updateStatus() {
    const a = this.app;
    const st = a.sm.stats();
    let left = `${a.mode === 'edit' ? 'EDIT' : 'OBJECT'} · ${a.sm.selection.length} selected`;
    if (a.mode === 'edit' && a.edit.obj) left += ` · ${a.edit.selectedVertSet().size} verts / ${a.edit.selectedFaceSet().size} faces`;
    document.getElementById('status-left').textContent = left;
    document.getElementById('status-right').textContent = `Objects ${st.objects} · Verts ${st.verts.toLocaleString()} · Faces ${st.faces.toLocaleString()} · Tris ${st.tris.toLocaleString()}${a.settings.get('fivemMode') ? ' · FiveM' : ''}`;
  }

  setStatus(msg) { document.getElementById('status-msg').textContent = msg || ''; }

  _updateCameraInfo() {
    const p = this.app.viewport.fly.getPose();
    const info = document.getElementById('vp-info');
    info.innerHTML = `Speed ${p.speed.toFixed(p.speed < 1 ? 2 : 1)} m/s<br>${p.position.map((v) => v.toFixed(1)).join(', ')}`;
  }

  // ---------- toasts & dialogs ----------
  toast(msg, kind = 'info', ms = 3500) {
    const t = el('div', { class: 'toast ' + kind }, msg);
    document.getElementById('toasts').append(t);
    setTimeout(() => t.remove(), ms);
  }

  dialog({ title, body, buttons = [{ label: 'OK', value: true, primary: true }], onOpen }) {
    return new Promise((resolve) => {
      this.modalOpen = true;
      const bg = el('div', { class: 'modal-bg' });
      const mf = el('div', { class: 'mf' });
      const close = (v) => { bg.remove(); this.modalOpen = false; window.removeEventListener('keydown', key, true); resolve(v); this.app.viewport.dom.focus(); };
      for (const b of buttons) mf.append(btn(b.label, () => close(typeof b.value === 'function' ? b.value() : b.value), b.primary ? 'primary' : b.danger ? 'danger' : ''));
      const m = el('div', { class: 'modal' }, el('div', { class: 'mh' }, title), el('div', { class: 'mb' }, body), mf);
      bg.append(m);
      bg.addEventListener('pointerdown', (e) => { if (e.target === bg) close(null); });
      const key = (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); close(null); }
        if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') { const p = buttons.find((b) => b.primary); if (p) { e.preventDefault(); close(typeof p.value === 'function' ? p.value() : p.value); } }
      };
      window.addEventListener('keydown', key, true);
      document.body.append(bg);
      onOpen?.(m);
    });
  }

  prompt(message, def = '') {
    const inp = el('input', { class: 'vf-input', value: def, style: 'width:100%' });
    return this.dialog({ title: message, body: inp, buttons: [{ label: 'Cancel', value: null }, { label: 'OK', value: () => inp.value, primary: true }], onOpen: () => { inp.focus(); inp.select(); } });
  }

  confirm(message) {
    return this.dialog({ title: 'Confirm', body: el('div', {}, message), buttons: [{ label: 'Cancel', value: false }, { label: 'OK', value: true, primary: true }] }).then((v) => !!v);
  }

  async showExportDialog() {
    const a = this.app;
    const fmt = el('select', { class: 'vf-select' }, ...Object.entries(EXPORT_FORMATS).map(([k, f]) => el('option', { value: k, selected: k === a.settings.get('exportFormat') }, f.label)));
    const scope = el('select', { class: 'vf-select' }, el('option', { value: 'all' }, 'All visible objects'), el('option', { value: 'sel', selected: a.sm.selection.length > 0 }, `Selected (${a.sm.selection.length})`));
    const up = el('select', { class: 'vf-select' }, el('option', { value: 'Z', selected: a.settings.get('exportUpAxis') === 'Z' }, 'Z up (Blender, GTA V, CodeWalker)'), el('option', { value: 'Y', selected: a.settings.get('exportUpAxis') === 'Y' }, 'Y up (Unity, three.js, glTF)'));
    const apply = el('input', { type: 'checkbox', class: 'vf-check', checked: true });
    const weld = el('input', { class: 'vf-input', value: a.settings.get('exportWeldDistance') });
    const scale = el('input', { class: 'vf-input', value: '1' });
    const body = el('div', { style: 'min-width:460px' },
      section('Format', row('Format', fmt), row('Objects', scope)),
      section('Space', row('Up axis', up), row('Apply transforms', apply), row('Scale', scale), el('div', { class: 'vf-hint' }, 'glTF is always Y-up by specification (importers convert). Apply transforms bakes world space into the vertices.')),
      section('Automatic optimisation (always on)', row('Weld distance', weld),
        el('ul', { class: 'vf-list vf-hint' },
          el('li', {}, '✔ Triangulate all quads and n-gons (ear clipping, concave-safe)'),
          el('li', {}, '✔ Weld vertices within the weld distance'),
          el('li', {}, '✔ Remove degenerate (zero-area) and duplicate faces'),
          el('li', {}, '✔ Remove unused vertices and de-duplicate vertex data'),
          el('li', {}, '✔ Reorder triangles for the GPU vertex cache (Forsyth)'))));
    const ok = await this.dialog({ title: 'Export', body, buttons: [{ label: 'Cancel', value: false }, { label: 'Export…', value: true, primary: true }] });
    if (!ok) return;
    const format = fmt.value;
    a.settings.set('exportFormat', format);
    a.settings.set('exportUpAxis', up.value);
    const wd = parseFloat(weld.value);
    if (wd >= 0) a.settings.set('exportWeldDistance', wd);
    const ext = EXPORT_FORMATS[format].ext;
    const base = a.filePath ? a.filePath.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') : (a.sm.active?.name || 'export');
    const p = await a.native.saveDialog({ title: 'Export', defaultPath: `${base}.${ext}`, filters: [{ name: EXPORT_FORMATS[format].label, extensions: [ext] }] });
    if (!p) return;
    try {
      const res = await a.exportTo(p, format, { selectedOnly: scope.value === 'sel', upAxis: up.value, applyTransforms: apply.checked, weldDistance: wd, scale: parseFloat(scale.value) || 1 });
      this.showExportReport(res);
    } catch (e) { this.toast('Export failed: ' + e.message, 'error', 8000); console.error(e); }
  }

  showExportReport(res) {
    const t = res.report;
    const tbl = el('table', { style: 'border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums' },
      el('tr', {}, ...['Object', 'Faces', '→ Tris', 'Verts', '→ Verts', 'Welded', 'Removed'].map((h) => el('th', { style: 'text-align:left;padding:3px 8px;color:var(--fg-dim)' }, h))),
      ...t.perObject.map((r) => el('tr', {}, ...[r.name, r.before.faces, r.after.tris, r.before.verts, r.after.verts, r.welded, r.degenerate + r.duplicates].map((v) => el('td', { style: 'padding:3px 8px;border-top:1px solid var(--bg3)' }, String(v))))));
    this.dialog({ title: 'Export complete', body: el('div', {}, el('div', { class: 'vf-hint', style: 'margin-bottom:8px' }, res.files.join('\n')), tbl) });
  }

  async showCheckMesh() {
    const a = this.app;
    const o = a.sm.active;
    if (!o) return this.toast('Select an object first', 'warn');
    if (!a.commands.map.has('check_mesh')) return this.toast('Mesh checker not available', 'warn');
    const r = await a.commands.run('check_mesh', { object: o.name, max_results: 50 });
    const pre = el('pre', { style: 'white-space:pre-wrap;font-size:11px;max-height:60vh;overflow:auto;user-select:text' }, JSON.stringify(r, null, 1));
    this.dialog({ title: `Check mesh — ${o.name}`, body: pre });
  }

  showSettings() {
    const a = this.app, S = a.settings;
    const chk = (k) => { const c = el('input', { type: 'checkbox', class: 'vf-check', checked: S.get(k) }); c.addEventListener('change', () => S.set(k, c.checked)); return c; };
    const num = (k, step, min = -Infinity) => numInput(S.get(k), (v) => S.set(k, Math.max(min, v)), step);
    const sel = (k, opts) => { const s = el('select', { class: 'vf-select' }, ...opts.map(([v, l]) => el('option', { value: v, selected: S.get(k) === v }, l))); s.addEventListener('change', () => S.set(k, s.value)); return s; };
    const prefix = el('input', { class: 'vf-input', value: S.get('fivemPrefix') });
    prefix.addEventListener('change', () => S.set('fivemPrefix', prefix.value.toLowerCase().replace(/[^a-z0-9_]/g, '')));
    const body = el('div', { style: 'min-width:480px' },
      section('Camera (WASD fly)',
        row('Fly speed m/s', num('flySpeed', 0.5, 0.05)),
        row('Look sensitivity', num('lookSensitivity', 0.1, 0.05)),
        row('Invert Y', chk('invertY')),
        row('Scroll wheel', sel('wheelMode', [['dolly', 'Move forward / back'], ['speed', 'Change fly speed']])),
        row('Fly mode', sel('flyMode', [['free', 'Free (fly where you look)'], ['horizontal', 'Horizontal (W/S stay level)']])),
        row('Smooth motion', chk('smoothing')),
        el('div', { class: 'vf-hint' }, 'Hold the mouse wheel (middle button) or right button and drag to look around. While holding, scroll changes fly speed.')),
      section('Grid & snapping',
        row('Grid size m', num('gridSize', 0.05, 0.001)),
        row('Rotate snap °', num('rotateSnap', 1, 0.1)),
        el('div', { class: 'vf-hint' }, 'Hold Ctrl while dragging the gizmo to snap.')),
      section('Export defaults',
        row('Up axis', sel('exportUpAxis', [['Z', 'Z up'], ['Y', 'Y up']])),
        row('Weld distance', num('exportWeldDistance', 0.0001, 0))),
      section('FiveM / GTA V',
        row('Enable FiveM mode', chk('fivemMode')),
        row('Resource prefix', prefix)));
    this.dialog({ title: 'Settings', body, buttons: [{ label: 'Close', value: true, primary: true }] });
  }

  showHelp() {
    const g = el('div', { class: 'help-grid' });
    const H = (t) => g.append(el('h5', {}, t));
    const K = (k, d) => g.append(el('div', {}, ...k.split(' | ').map((x) => el('kbd', {}, x))), el('div', {}, d));
    H('Camera');
    K('W | A | S | D', 'Fly forward / left / back / right');
    K('Q | E', 'Down / up (E is extrude in Edit mode unless you hold a look button)');
    K('Space | C', 'Up / down');
    K('Hold Mouse Wheel / Right Mouse', 'Look around (drag)');
    K('Scroll', 'Dolly forward / back (while looking: change speed)');
    K('Shift | Left Ctrl', 'Fast / slow movement (Ctrl shortcuts still work when not moving)');
    K('Right click (no drag)', 'Context menu (merge faces, extrude, separate, shading …)');
    K('Alt + Left drag', 'Orbit around last clicked point / selection');
    K('F | Num .', 'Frame selection');
    K('Num7 | Num1 | Num3', 'Top / front / right view');
    H('Objects');
    K('Click | Shift+Click | Drag', 'Select / toggle / box select');
    K('G | R | T | V', 'Move / rotate / scale gizmo / select only');
    K('Ctrl (while dragging)', 'Snap to grid / angle');
    K('Ctrl+D', 'Duplicate');
    K('X | Delete', 'Delete');
    K('Ctrl+J', 'Join selected into active');
    K('H | Alt+H', 'Hide / show all');
    K('Tab', 'Toggle Edit mode');
    K('L', 'Open / close the asset library (click or drag an asset to place it)');
    H('Edit mode');
    K('1 | 2 | 3', 'Vertex / edge / face select');
    K('E', 'Extrude (move mouse, click to confirm)');
    K('I', 'Inset faces');
    K('Shift+F', 'Fill (make face from selected verts)');
    K('M', 'Merge vertices at center');
    K('Shift+N', 'Recalculate normals');
    K('Ctrl+L', 'Select linked');
    K('Alt+Z', 'X-ray (select through)');
    H('File');
    K('Ctrl+S | Ctrl+O | Ctrl+N', 'Save / open / new');
    K('Ctrl+I | Ctrl+E', 'Import / export (auto-triangulated + optimised)');
    K('Ctrl+Z | Ctrl+Y', 'Undo / redo');
    this.dialog({ title: 'Controls & Shortcuts', body: g });
  }

  async showMcpInfo() {
    const info = await this.app.native.info();
    const pre = el('pre', { style: 'user-select:text;white-space:pre-wrap' },
      `Bridge: http://127.0.0.1:${info.bridgePort}/rpc (local only)\n\nRegister with Claude Code:\n  claude mcp add vertex-forge -- node "<install dir>/mcp-server/index.mjs"\n\nThe MCP server talks to this window while it is open.`);
    this.dialog({ title: 'MCP server', body: pre });
  }
}

function normalizeItem(it) {
  if (it.separator) return it;
  return { label: it.label, sc: it.shortcut || it.sc, action: it.action, disabled: it.disabled, submenu: it.submenu?.map(normalizeItem) };
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));
