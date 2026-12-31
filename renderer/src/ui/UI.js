// UI — menubar, toolbar, outliner, properties, status bar, dialogs, toasts.
import { modifierPanel, finalMesh } from '../core/modifiers.js';
import { isLight, lightSection } from '../fivem/lights.js';
import { linkSection } from '../core/links.js';
import { tipTarget, tipFor } from './tips.js';
import { SNAP_MODES } from '../viewport/Snapper.js';
import * as THREE from 'three';
import { el, vec3Input, numInput, row, section, btn, KEEP_OPEN } from './dom.js';
import { EXPORT_FORMATS, EXPORT_PRESETS, presetOptions } from '../io/exporters.js';
import { ActionBar } from './ActionBar.js';
import { showCollabDialog, collabChip } from '../collab/CollabUI.js';
import { LibraryPanel } from './LibraryPanel.js';
import { SHADERS, UV_MODES } from '../core/materialTypes.js';
import { ROBLOX_MATERIALS } from '../roblox/materials.js';
import { FIDELITIES, fidelityOf } from '../roblox/collision.js';
import { ACCESSORY_TYPES, accessoryOf } from '../roblox/avatar.js';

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
    a.events.on('editSelection', () => { this.updateStatus(); if (this.propTab === 'mesh') this.renderProperties(); else if (this.propTab === 'object') this._updateTransformFields(); });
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
    window.addEventListener('pointerdown', (e) => { if (!e.target.closest('#menubar, .popup-dd')) this._closeMenus(); });
    this._updateCameraInfo();
    this._setupTooltips();
  }

  /** Styled hover descriptions (tips.js) for every button, menu item and field; shows after a short delay. */
  _setupTooltips() {
    const tip = el('div', { class: 'vf-tip' });
    document.body.append(tip);
    let timer = null, cur = null;
    const hide = () => { clearTimeout(timer); timer = null; cur = null; tip.classList.remove('show'); };
    document.addEventListener('pointerover', (e) => {
      const t = tipTarget(e.target);
      if (t === cur) return;
      hide();
      if (!t) return;
      // the styled tip replaces the browser's own
      if (t.title) { t.dataset.title = t.title; t.setAttribute('aria-label', t.title); t.removeAttribute('title'); }
      const text = tipFor(t);
      // open menus and submenus are not covered by a tip
      if (!text || (t.classList.contains('menu') && t.classList.contains('open')) || (t.classList.contains('item') && t.querySelector('.dropdown'))) return;
      cur = t;
      timer = setTimeout(() => {
        if (!cur?.isConnected) return;
        tip.textContent = text;
        tip.classList.add('show');
        const r = cur.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
        // prefer the left side of the sidebar control, else below it
        let x = r.left - w - 10, y = r.top + r.height / 2 - h / 2;
        if (cur.classList.contains('item') || cur.classList.contains('tb')) x = r.right + 10 + w < window.innerWidth ? r.right + 10 : r.left - w - 10; // beside menus and the toolbar
        else if (cur.classList.contains('ab') || cur.closest('#vp-header, #menubar')) { x = -1; if (r.bottom + h + 10 > window.innerHeight || cur.closest('#action-bar')) { tip.style.left = Math.min(Math.max(6, r.left), window.innerWidth - w - 6) + 'px'; tip.style.top = r.top - h - 8 + 'px'; return; } }
        if (x < 6) { x = Math.min(Math.max(6, r.left), window.innerWidth - w - 6); y = r.bottom + 6; }
        y = Math.min(Math.max(6, y), window.innerHeight - h - 6);
        tip.style.left = x + 'px'; tip.style.top = y + 'px';
      }, 350);
    });
    document.addEventListener('pointerdown', hide, true);
    window.addEventListener('blur', hide);
  }

  // ---------- menubar ----------
  _menus() {
    const a = this.app;
    const prim = a.addMenu();
    const menus = [
      { label: 'File', items: [
        { label: 'New', sc: 'Ctrl+N', action: () => this.newSceneAsk() },
        { label: 'Open…', sc: 'Ctrl+O', action: () => a.openProject() },
        { label: 'Save', sc: 'Ctrl+S', action: () => a.saveProject() },
        { label: 'Recover Last Session', action: () => a.recoverLastSession() },
        { label: 'Save As…', sc: 'Ctrl+Shift+S', action: () => a.saveProject(true) },
        { separator: true },
        { label: 'Open from Another Computer (SSH)…', action: () => a.openRemote() },
        { label: 'Save to Another Computer (SSH)…', action: () => a.saveRemote() },
        { separator: true },
        { label: a.collab?.active ? 'Working Together…' : 'Work Together…', action: () => showCollabDialog(a) },
        { separator: true },
        { label: 'Import…', sc: 'Ctrl+I', action: () => a.importDialog() },
        { label: 'Export (triangulated + optimised)…', sc: 'Ctrl+E', action: () => this.showExportDialog() },
        { separator: true },
        { label: 'Asset Library', sc: 'L', action: () => this.library.toggle() },
        { label: 'Save Selection to Library…', action: () => this.library.saveSelection() },
        { separator: true },
        { label: 'Settings…', action: () => this.showSettings() },
        ...(a.native?.background ? [{ label: 'Run in Background', action: () => a.native.background.hide() }] : []),
      ] },
      { label: 'Edit', items: [
        { label: 'Undo', sc: 'Ctrl+Z', action: () => a.undo() },
        { label: 'Redo', sc: 'Ctrl+Y', action: () => a.redo() },
        { separator: true },
        { label: 'Copy', sc: 'Ctrl+C', action: () => a.copyObjects() },
        { label: 'Paste', sc: 'Ctrl+V', action: () => a.pasteObjects() },
        { label: 'Duplicate', sc: 'Ctrl+D', action: () => a.duplicateSelected() },
        { label: 'Delete', sc: 'X / Del', action: () => a.deleteSelected() },
        { label: 'Join', sc: 'Ctrl+J', action: () => a.joinSelected() },
        { label: 'Link to Active', action: () => a.links.linkSelected() },
        { label: 'Unlink', action: () => a.links.unlink(a.sm.selection) },
        { label: 'Union', action: () => a.booleanSelected('union') },
        { label: 'Subtract (cut others out of active)', action: () => a.booleanSelected('subtract') },
        { label: 'Intersect (keep the overlap)', action: () => a.booleanSelected('intersect') },
        { label: 'Modifiers…', action: () => this.showModifiers() },
        { label: 'Apply Modifiers', action: () => this.applyModifiers() },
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
        { label: 'Extrude (faces or edges)', sc: 'E', action: () => this._inEdit(() => a.edit.extrude()) },
        { label: 'Inset Faces', sc: 'I', action: () => this._inEdit(async () => { const v = await this.prompt('Inset amount (0-1)', '0.2'); if (v != null) a.edit.inset(parseFloat(v)); }) },
        { label: 'Loop Cut', sc: 'Ctrl+R', action: () => this._inEdit(() => a.edit.loopCut()) },
        { label: 'Knife (slice faces)', sc: 'K', action: () => this._inEdit(() => a.edit.knife()) },
        { label: 'Fill (make face)', sc: 'Shift+F', action: () => this._inEdit(() => a.edit.fill()) },
        { label: 'Merge at Center', sc: 'M', action: () => this._inEdit(() => a.edit.merge()) },
        { label: 'Merge by Distance', action: () => this._inEdit(() => a.edit.mergeByDistance(0.001)) },
        { label: 'Subdivide', action: () => this._inEdit(() => a.edit.subdivide()) },
        { label: 'Delete', sc: 'X', action: () => this._inEdit(() => a.edit.deleteSelected()) },
        { separator: true },
        { label: 'Flip Normals', action: () => this._inEdit(() => a.edit.flip()) },
        { label: 'Recalculate Normals Outside', sc: 'Shift+N', action: () => this._inEdit(() => a.edit.recalcNormals()) },
        { label: 'Select Similar', submenu: a.edit.similarItems().map((x) => (x.separator ? x : { ...x, action: () => this._inEdit(x.action) })) },
        { label: 'Select Linked', sc: 'Ctrl+L', action: () => this._inEdit(() => a.edit.selectLinked()) },
        { separator: true },
        { label: 'Check Mesh (problems)…', action: () => this.showCheckMesh() },
      ] },
      { label: 'View', items: [
        { label: 'Frame Selected', sc: 'F', action: () => a.frameSelection() },
        { label: 'Top', sc: 'Num7', action: () => a.viewFrom('top') },
        { label: 'Front', sc: 'Num1', action: () => a.viewFrom('front') },
        { label: 'Right', sc: 'Num3', action: () => a.viewFrom('right') },
        ...(a.views?.list.length ? [{ label: 'Saved Views', submenu: a.views.list.map((v) => ({ label: v.name, action: () => a.views.show(v.name) })) }] : []),
        { separator: true },
        { label: (a.settings.get('nightView') ? '✓ ' : '') + 'Night View', action: () => a.settings.set('nightView', !a.settings.get('nightView')) },
        { label: (a.settings.get('showGrid') ? '✓ ' : '') + 'Grid', action: () => { a.settings.set('showGrid', !a.settings.get('showGrid')); this._buildMenubar(); } },
        { label: 'Grid to Selection', action: () => a.gridToSelection() },
        { label: 'Grid Height…', action: async () => { const v = await this.prompt('Grid height (m, world Y)', String(a.settings.get('gridHeight') || 0)); if (v != null && isFinite(+v)) a.settings.set('gridHeight', +v); } },
        { label: 'Reset Grid Height', action: () => a.settings.set('gridHeight', 0) },
        { label: (a.settings.get('gridUnit') === 'stud' ? '✓ ' : '') + 'Grid in Studs (Roblox)', action: () => { a.settings.set('gridUnit', a.settings.get('gridUnit') === 'stud' ? 'm' : 'stud'); this._buildMenubar(); this.toast(a.settings.get('gridUnit') === 'stud' ? 'Grid squares are 1 stud (0.28 m); grid snapping moves in studs' : 'Grid squares are 1 m again', 'info'); } },
        { label: (a.settings.get('showWireframe') ? '✓ ' : '') + 'Wireframe Overlay', action: () => { a.settings.set('showWireframe', !a.settings.get('showWireframe')); this._buildMenubar(); } },
        { label: 'X-ray (edit mode)', sc: 'Alt+Z', action: () => { a.edit.xray = !a.edit.xray; a.edit.rebuildOverlay(); } },
        { separator: true },
        { label: 'Camera Settings…', action: () => this.showSettings() },
      ] },
    ];
    menus.push({ label: 'Tools', items: [
      { label: 'Pull Textures', action: () => a.pullTexturesDialog() },
      { label: 'Check Mesh (problems)…', action: () => this.showCheckMesh() },
    ] });
    for (const ext of a.extensions.enabled()) {
      if (ext.menu) {
        try { menus.push({ label: ext.menuLabel || ext.name, items: ext.menu(a).map(normalizeItem) }); } catch (e) { console.error(e); }
      }
    }
    menus.push({ label: 'Help', items: [{ label: 'Controls & Shortcuts', sc: 'F1', action: () => this.showHelp() }, { label: 'MCP Server Info', action: () => this.showMcpInfo() }, { label: 'Check for Updates', action: () => a.updates.check(true) }, { label: 'About', action: () => this.showAbout() }] });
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
    if (this.app.collab) bar.append(collabChip(this.app));
    this.actionBar?.mountQuickBar(bar);
    const up = this.app.updates?.button();
    if (up) bar.append(up);
    // Game Tools: one optional toolset at a time (FiveM / GTA V or Roblox)
    const S = this.app.settings;
    const modes = [['', 'Off', 'Plain modelling, no game tools.'], ['fivemMode', 'FiveM / GTA V', 'MLO tools: rooms, portals, collision, props, checks and resource export (GTA coordinates, Z up).'], ['robloxMode', 'Roblox', 'Stud grid, Roblox Studio export preset (MeshParts, big meshes split) and a triangle check.']];
    const cur = modes.find(([k]) => k && S.get(k)) || modes[0];
    const t = el('div', { class: 'fivem-toggle' + (cur[0] ? ' on' : ''), 'data-tip': 'Game Tools: turn on the FiveM / GTA V or the Roblox toolset.' }, el('span', { class: 'dot' }), cur[0] ? `Game Tools: ${cur[1]}` : 'Game Tools', el('span', { class: 'caret' }, '▾'));
    t.addEventListener('click', () => {
      const r = t.getBoundingClientRect();
      this._popup({ clientX: r.left - 8, clientY: r.bottom + 12 }, modes.map(([k, label, tip]) => ({
        label: (k === cur[0] ? '✓ ' : '') + label, tip,
        action: () => { for (const [o] of modes) if (o && o !== k && S.get(o)) S.set(o, false); if (k) S.set(k, true); },
      })), 'Game Tools');
    });
    bar.append(t);
  }

  _dropdown(items) {
    const dd = el('div', { class: 'dropdown' });
    for (const it of items) {
      if (it.separator) { dd.append(el('div', { class: 'sep' })); continue; }
      const node = el('div', { class: 'item' + (it.disabled ? ' disabled' : '') }, el('span', { 'data-tip': it.tip }, it.label), el('span', { class: 'sc' }, it.submenu ? '▸' : it.sc || ''));
      if (it.submenu) node.append(this._dropdown(it.submenu));
      else node.addEventListener('pointerup', (e) => { e.stopPropagation(); if (it.disabled) return; this._closeMenus(); Promise.resolve().then(() => it.action?.()).catch((err) => this.toast(String(err.message || err), 'error')); });
      dd.append(node);
    }
    return dd;
  }

  _closeMenus() {
    document.querySelectorAll('.popup-dd').forEach((n) => n.remove()); // right-click menus too
    document.querySelectorAll('#menubar .menu.open').forEach((m) => { m.classList.remove('open'); m.querySelector('.dropdown')?.remove(); });
  }

  // ---------- toolbar ----------
  _buildToolbar() {
    const a = this.app;
    const tb = document.getElementById('toolbar');
    tb.innerHTML = '';
    const tools = [['select', 'Select (V)'], ['move', 'Move gizmo (press G to grab instead)'], ['rotate', 'Rotate (R)'], ['scale', 'Scale (T)']];
    for (const [id, title] of tools) {
      const b = el('div', { class: 'tb', title, 'data-tool': id, html: ICONS[id] });
      b.addEventListener('click', () => a.setTool(id));
      tb.append(b);
    }
    tb.append(el('div', { class: 'sep' }));
    const add = el('div', { class: 'tb', title: 'Add primitive', html: ICONS.cube });
    add.addEventListener('click', (e) => this._popup(e, a.addMenu()));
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
      const line = e.obj.userData.vf.props.lines;
      const nF = line ? 0 : fs.size, nV = vs.size;
      title = nF ? `${nF} face${nF > 1 ? 's' : ''} selected` : nV ? `${nV} vert${nV > 1 ? 's' : ''} selected` : 'Edit mode';
      items = [];
      if (nF) {
        items.push(
          { label: 'Merge Faces', sc: 'Alt+M', action: () => e.mergeFaces(), disabled: nF < 2 },
          { label: 'Extrude', sc: 'E', action: () => e.extrude() },
          { label: 'Inset…', sc: 'I', action: async () => { const v = await this.prompt('Inset amount (0-1)', '0.2'); if (v != null) e.inset(parseFloat(v)); } },
          { label: 'Subdivide', action: () => e.subdivide() },
          { label: 'Loop Cut', sc: 'Ctrl+R', action: () => e.loopCut() },
          { label: 'Knife (slice selected faces)', sc: 'K', action: () => e.knife() },
          { label: 'Triangulate', sc: 'Ctrl+T', action: () => e.triangulate() },
          { separator: true },
          { label: 'Assign Material', submenu: [
            ...a.sm.active.userData.vf.mats.map((m, i) => ({ label: `Slot ${i}: ${m.name}`, action: () => { a.sm.assignFaces(a.sm.active, fs, i); a.commit('Assign material'); e.rebuildOverlay(); } })),
            { separator: true },
            ...a.materials.types().map((t) => ({ label: `New: ${t.label}`, action: () => { a.materials.assign(a.sm.active, fs, t.key); a.commit('Assign material'); e.rebuildOverlay(); this.propTab = 'material'; this.renderProperties(); } })),
          ] },
          { label: 'Make Grime Decal', action: () => { const d = a.materials.makeDecal(a.sm.active, fs, { offset: 0.015, type: 'grime' }); a.commit('Decal'); a.toast(`Created decal "${d.name}"`); } },
          { label: 'Duplicate Faces', sc: 'Ctrl+D', action: () => e.duplicateFaces() },
          { label: 'Separate to New Object', sc: 'P', action: () => e.separate() },
          { separator: true },
          { label: 'Flip Normals', action: () => e.flip() },
          { label: 'Recalculate Normals', sc: 'Shift+N', action: () => e.recalcNormals() },
          { separator: true });
      }
      if (nV >= 2 && a.settings.get('fivemMode')) items.push({ label: 'Create Room From Vertices…', action: () => import('../fivem/panel.js').then((m) => m.createRoomDialog(a, [])) }, { label: 'Create Portal From Selection…', action: () => import('../fivem/panel.js').then((m) => m.portalFromQuadDialog(a, e.obj)) });
      if (line && nV) items.push({ label: 'Add Point', sc: 'E', action: () => e.extrude() }, { label: 'Split Edges', action: () => e.subdivide() }, { label: 'Join Points', sc: 'Shift+F', action: () => e.fill(), disabled: nV !== 2 }, { label: 'Merge Points', sc: 'M', action: () => e.merge(), disabled: nV < 2 });
      if (nV >= 2 && !line) {
        items.push(
          ...(nF ? [] : [{ label: 'Extrude Edge (make face)', sc: 'E', action: () => e.extrude() }]),
          { label: 'Merge Vertices at Center', sc: 'M', action: () => e.merge() },
          { label: 'Merge by Distance', action: () => e.mergeByDistance(0.001) },
          { label: 'Edges to Line', action: () => e.edgesToLine() });
      }
      if (nV >= 3 && !line) items.push({ label: 'Fill (Make Face)', sc: 'Shift+F', action: () => e.fill() });
      if (nV) {
        items.push(
          { separator: true },
          { label: 'Select Similar', submenu: e.similarItems() },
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
          { label: 'Copy', sc: 'Ctrl+C', action: () => a.copyObjects() },
          { label: 'Paste', sc: 'Ctrl+V', action: () => a.pasteObjects(), disabled: !a.clipboard },
          { label: 'Duplicate', sc: 'Ctrl+D', action: () => a.duplicateSelected() },
          { label: 'Join Into Active', sc: 'Ctrl+J', action: () => a.joinSelected(), disabled: sel.length < 2 },
          { label: 'Link to Active', action: () => a.links.linkSelected(), disabled: sel.length < 2 },
          { label: 'Unlink', action: () => a.links.unlink(sel), disabled: !sel.some((x) => a.links.owner(x)) },
          { label: 'Union (one solid)', action: () => a.booleanSelected('union'), disabled: sel.length < 2 },
          { label: 'Subtract From Active', action: () => a.booleanSelected('subtract'), disabled: sel.length < 2 },
          { label: 'Intersect', action: () => a.booleanSelected('intersect'), disabled: sel.length < 2 },
          { label: 'Modifiers…', action: () => this.showModifiers() },
          { label: 'Apply Modifiers', action: () => this.applyModifiers(), disabled: !sel.some((x) => x.userData.vf.props.modifiers) },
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
          { label: a.sm.isolated ? 'Show Others' : 'Isolate (hide others)', sc: 'Shift+H', action: () => a.isolate(a.sm.isolated ? [] : sel) },
          { label: 'Pull Textures', action: () => a.pullTexturesDialog() },
          { label: 'Move to Collection', sc: 'M', submenu: this._moveToCollectionItems(sel) },
          { label: 'Save to Library…', action: () => this.library.saveSelection() },
          { label: 'Export Selected…', action: () => this.showExportDialog() },
          { separator: true },
          { label: 'Delete', sc: 'X', action: () => a.deleteSelected() },
        ];
      } else {
        title = 'Scene';
        items = [
          { label: 'Add', submenu: a.addMenu() },
          { label: 'Insert From Library', submenu: a.library.items.length ? a.library.items.slice(0, 40).map((it) => ({ label: it.name + '  (' + (it.category || 'General') + ')', action: () => a.library.insert(it.id) })) : [{ label: 'Library is empty', disabled: true }] },
          { label: 'Open Library', sc: 'L', action: () => this.library.toggle(true) },
          { label: 'Paste', sc: 'Ctrl+V', action: () => a.pasteObjects(), disabled: !a.clipboard },
          { label: 'Select All', sc: 'Ctrl+A', action: () => a.sm.selectAll() },
          ...(a.sm.isolated ? [{ label: 'Show Others', sc: 'Shift+H', action: () => a.isolate([]) }] : []),
          { label: 'Show All Hidden', sc: 'Alt+H', action: () => a.showAll() },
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
    const magnet = el('div', { class: 'seg', id: 'seg-snap' },
      el('button', { 'data-v': 'snap', 'data-tip': 'Snap while moving with the gizmo (Shift+Tab). The closest corner of what you move jumps to the target under the mouse. Hold Ctrl to flip it for one move.', onclick: () => a.toggleSnap() }, '🧲 Snap'),
      (() => {
        const s = el('select', { class: 'vf-select', style: 'width:auto', 'data-tip': 'What to snap to', onchange: () => { a.settings.set('snapTo', s.value); a.toggleSnap(true); s.blur(); } }, ...SNAP_MODES.map(([v, l]) => el('option', { value: v }, l)));
        return s;
      })(),
      el('button', { 'data-v': 'each', 'data-tip': 'Edit mode, moving along one axis (an arrow, or G then X / Y / Z): every selected vertex lines up with the target by itself, so the whole edge ends up exactly on it. Off: the selection keeps its shape and one corner lines up.', onclick: () => { a.settings.set('snapEach', !a.settings.get('snapEach')); this._syncHeader(); } }, 'Each'));
    const am = el('div', { class: 'seg', id: 'seg-merge' }, el('button', { 'data-tip': 'Auto-merge (Edit mode): after moving or extruding, vertices that land on another vertex or on an edge (within 1 mm) are joined to it, so faces meet without gaps.', onclick: () => { a.settings.set('autoMerge', !a.settings.get('autoMerge')); this._syncHeader(); } }, 'Auto-merge'));
    h.append(mode, sel, magnet, am);
    a.events.on('editSelection', () => this._syncHeader());
    this._syncHeader();
  }

  _syncHeader() {
    const a = this.app;
    document.querySelectorAll('#seg-mode button').forEach((b) => b.classList.toggle('active', b.dataset.v === a.mode));
    const mergeSeg = document.getElementById('seg-merge');
    if (mergeSeg) { mergeSeg.style.display = a.mode === 'edit' ? 'flex' : 'none'; mergeSeg.firstChild.classList.toggle('active', !!a.settings.get('autoMerge')); }
    const snapSeg = document.getElementById('seg-snap');
    if (snapSeg) { snapSeg.firstChild.classList.toggle('active', !!a.settings.get('snapOn')); snapSeg.querySelector('select').value = a.settings.get('snapTo'); snapSeg.lastChild.classList.toggle('active', !!a.settings.get('snapEach')); snapSeg.lastChild.style.display = a.mode === 'edit' ? '' : 'none'; }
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
    const a = this.app, sm = a.sm;
    const list = document.getElementById('outliner-list');
    if (list.querySelector('input')) return; // renaming in progress
    const scroll = list.scrollTop;
    list.innerHTML = '';
    this._buildOutlinerHeader();

    const DRAG = 'application/x-vf-outliner';
    const startDrag = (e, payload) => { e.dataTransfer.setData(DRAG, JSON.stringify(payload)); e.dataTransfer.effectAllowed = 'move'; };
    const dropTarget = (node, collId) => {
      node.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); node.classList.add('drop'); } });
      node.addEventListener('dragleave', () => node.classList.remove('drop'));
      node.addEventListener('drop', (e) => {
        node.classList.remove('drop');
        const raw = e.dataTransfer.getData(DRAG);
        if (!raw) return;
        e.preventDefault(); e.stopPropagation();
        const d = JSON.parse(raw);
        try {
          if (d.collection) { sm.setCollectionParent(d.collection, collId); a.commit('Move collection'); }
          else {
            const objs = d.objects.map((id) => sm.getById(id)).filter(Boolean);
            const along = a.links.withFollowers(objs), all = [...objs, ...along];
            // out to Scene: they stop following what stays behind
            if (!collId) for (const o of objs) if (a.links.owner(o) && !all.includes(a.links.owner(o))) delete o.userData.vf.props.link;
            sm.moveToCollection(all, collId);
            a.commit(`Move to ${collId ? sm.getCollection(collId).name : 'Scene'}`);
          }
        } catch (err) { a.toast(err.message, 'warn'); }
      });
    };

    // dropping objects on an object links them to it
    const linkTarget = (node, owner) => {
      node.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); node.classList.add('drop'); } });
      node.addEventListener('dragleave', () => node.classList.remove('drop'));
      node.addEventListener('drop', (e) => {
        node.classList.remove('drop');
        const raw = e.dataTransfer.getData(DRAG);
        if (!raw) return;
        e.preventDefault(); e.stopPropagation();
        const d = JSON.parse(raw);
        if (!d.objects) { a.toast('Drop objects here to link them. Collections go on a collection or on Scene.', 'warn'); return; }
        const objs = d.objects.map((id) => sm.getById(id)).filter((o) => o && o !== owner);
        if (objs.length) a.links.linkTo(objs, owner, { collect: true });
      });
    };

    if (this._olShow) this._olShow.style.display = sm.isolated ? '' : 'none';
    // linked objects are listed under the one they follow
    const children = new Map(), nested = new Set();
    for (const o of sm.objects) {
      const p = a.links.owner(o);
      if (!p || (p.userData.vf.collection || null) !== (o.userData.vf.collection || null)) continue;
      if (!children.has(p)) children.set(p, []);
      children.get(p).push(o);
      nested.add(o);
    }
    this._olRows = []; // objects in the order shown
    const addRow = (o, depth) => {
      this._olRows.push(o.userData.vf.id);
      list.append(objectRow(o, depth));
      if (!this._olClosed?.has(o.userData.vf.id)) for (const k of children.get(o) || []) addRow(k, depth + 2);
    };

    const objectRow = (o, depth) => {
      const sel = sm.selection.includes(o);
      const r = el('div', { class: 'ol-row' + (sel ? ' sel' : '') + (sm.active === o ? ' active' : ''), draggable: 'true', style: `padding-left:${10 + depth * 14}px` });
      if (children.has(o)) {
        const tw = el('span', { class: 'twisty', 'data-tip': 'Show / hide the objects linked to this one' }, this._olClosed?.has(o.userData.vf.id) ? '▸' : '▾');
        tw.addEventListener('click', (e) => { e.stopPropagation(); const id = o.userData.vf.id; this._olClosed ||= new Set(); if (!this._olClosed.delete(id)) this._olClosed.add(id); this.renderOutliner(); });
        r.append(tw);
      }
      r.append(el('span', { class: 'ico' }, '▣'));
      const nm = el('span', { class: 'nm' }, o.name);
      r.append(nm);
      for (const ext of a.extensions.enabled()) {
        const badge = ext.decorateOutliner?.(a, o);
        if (badge) r.append(el('span', { class: 'vf-badge' }, badge));
      }
      for (const x of a.collab?.presence.selecting(o.userData.vf.id) || []) r.append(el('span', { class: 'collab-mark', style: `background:${x.color}`, 'data-tip': x.editing === o.userData.vf.id ? `${x.name} is editing this: it is locked for you` : `${x.name} has this selected` }, x.editing === o.userData.vf.id ? '✎' : x.name.slice(0, 1).toUpperCase()));
      const follows = a.links.owner(o);
      if (follows) { const b = el('span', { class: 'vf-badge' }, '🔗'); b.dataset.tip = `Linked to ${follows.name}: moves with it.`; r.append(b); }
      const self = o.userData.vf.selfVisible !== false;
      const eye = el('span', { class: 'eye' + (self ? '' : ' off') + (self && !o.visible ? ' dim' : ''), 'data-tip': self && !o.visible ? 'Hidden because its collection is hidden' : 'Show / hide. Shift+click: hide everything else, again to bring it back' }, '👁');
      eye.addEventListener('click', (e) => { e.stopPropagation(); if (e.shiftKey) { a.isolate([o]); return; } o.visible = !self; a.events.emit('scene'); a.viewport.requestRender(); });
      r.append(eye);
      r.addEventListener('click', (e) => {
        if (a.mode === 'edit') a.setMode('object');
        // Ctrl+Shift: everything listed between the last clicked row and this one
        const ids = this._olRows, from = ids.indexOf(this._olAnchor ?? sm.active?.userData.vf.id), to = ids.indexOf(o.userData.vf.id);
        if (e.ctrlKey && e.shiftKey && from >= 0) {
          const range = ids.slice(Math.min(from, to), Math.max(from, to) + 1).map((id) => sm.getById(id)).filter((x) => x && x !== o);
          sm.select([...new Set([...sm.selection.filter((x) => x !== o), ...range, o])], 'replace');
          return;
        }
        this._olAnchor = o.userData.vf.id;
        sm.select([o], e.shiftKey || e.ctrlKey ? 'toggle' : 'replace');
      });
      r.addEventListener('dragstart', (e) => {
        const ids = (sm.selection.includes(o) ? sm.selection : [o]).map((x) => x.userData.vf.id);
        startDrag(e, { objects: ids });
      });
      linkTarget(r, o);
      r.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (!sm.selection.includes(o)) sm.select([o]);
        this._popup(e, [{ label: 'Move to Collection', submenu: this._moveToCollectionItems(sm.selection) }, { label: 'Rename…', action: () => r.dispatchEvent(new MouseEvent('dblclick')) }, { label: 'Delete', action: () => a.deleteSelected() }], o.name);
      });
      r.addEventListener('dblclick', () => {
        const inp = el('input', { class: 'vf-input', value: o.name });
        nm.replaceWith(inp);
        inp.focus(); inp.select();
        const done = (ok) => { if (ok && inp.value.trim() && inp.value !== o.name) { sm.rename(o, inp.value.trim()); a.commit('Rename'); } inp.remove(); this.renderOutliner(); };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); });
        inp.addEventListener('blur', () => done(true));
      });
      return r;
    };

    const collectionRow = (c, depth) => {
      const members = sm.collectionObjects(c.id);
      const allSel = members.length && members.every((o) => sm.selection.includes(o));
      const r = el('div', { class: 'ol-row ol-coll' + (allSel ? ' sel' : ''), draggable: 'true', style: `padding-left:${6 + depth * 14}px` });
      const tw = el('span', { class: 'twisty' }, c.open ? '▾' : '▸');
      tw.addEventListener('click', (e) => { e.stopPropagation(); sm.updateCollection(c.id, { open: !c.open }); this.renderOutliner(); });
      const nm = el('span', { class: 'nm' }, c.name);
      const eye = el('span', { class: 'eye' + (c.visible ? '' : ' off'), 'data-tip': 'Show / hide everything in this collection. Shift+click: hide everything else, again to bring it back' }, '👁');
      eye.addEventListener('click', (e) => { e.stopPropagation(); if (e.shiftKey) { a.isolate(members); return; } sm.updateCollection(c.id, { visible: !c.visible }); a.commit(c.visible ? 'Show collection' : 'Hide collection'); a.viewport.requestRender(); });
      r.append(tw, el('span', { class: 'ico coll' }, '🗀'), nm, el('span', { class: 'ol-count' }, String(members.length)), eye);
      r.addEventListener('click', (e) => {
        if (a.mode === 'edit') a.setMode('object');
        sm.select(members, e.shiftKey || e.ctrlKey ? 'add' : 'replace');
      });
      r.addEventListener('dragstart', (e) => startDrag(e, { collection: c.id }));
      dropTarget(r, c.id);
      const rename = () => {
        const inp = el('input', { class: 'vf-input', value: c.name });
        nm.replaceWith(inp);
        inp.focus(); inp.select();
        const done = (ok) => { if (ok && inp.value.trim()) { sm.updateCollection(c.id, { name: inp.value.trim() }); a.commit('Rename collection'); } inp.remove(); this.renderOutliner(); };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); });
        inp.addEventListener('blur', () => done(true));
      };
      r.addEventListener('dblclick', rename);
      r.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this._popup(e, [
          { label: 'Select Objects', action: () => sm.select(members) },
          { label: 'Move Selected Here', disabled: !sm.selection.length, action: () => { sm.moveToCollection(sm.selection, c.id); a.commit('Move to ' + c.name); } },
          { label: 'New Sub-collection', action: () => { const n = sm.createCollection('Collection', c.id); sm.updateCollection(c.id, { open: true }); a.commit('New collection'); this._renameCollectionSoon(n.id); } },
          { label: 'Rename…', action: rename },
          { label: c.visible ? 'Hide' : 'Show', action: () => { sm.updateCollection(c.id, { visible: !c.visible }); a.commit('Collection visibility'); } },
          { label: 'Isolate (hide others)', disabled: !members.length, action: () => a.isolate(members) },
          { label: 'Save to Library…', disabled: !members.length, action: () => { sm.select(members); this.library.saveSelection(); } },
          { separator: true },
          { label: 'Delete Collection (keep objects)', action: () => { sm.deleteCollection(c.id); a.commit('Delete collection'); } },
          { label: 'Delete Collection and Objects', action: async () => { if (await this.confirm(`Delete "${c.name}" and its ${members.length} object(s)?`)) { sm.deleteCollection(c.id, { deleteObjects: true }); a.commit('Delete collection'); } } },
        ], c.name);
      });
      return r;
    };

    // Scene root row (drop here = move out of any collection)
    const root = el('div', { class: 'ol-row ol-root' }, el('span', { class: 'ico' }, '◈'), el('span', { class: 'nm', 'data-tip': 'Drop objects here to unlink them and take them out of their collection.' }, 'Scene'), el('span', { class: 'ol-count' }, String(sm.objects.length)));
    root.addEventListener('click', () => { if (a.mode === 'edit') a.setMode('object'); sm.deselectAll(); });
    dropTarget(root, null);
    list.append(root);

    const walk = (parentId, depth) => {
      for (const c of sm.collections.filter((x) => (x.parent || null) === parentId)) {
        list.append(collectionRow(c, depth));
        if (c.open) walk(c.id, depth + 1);
      }
      for (const o of sm.objects.filter((x) => (x.userData.vf.collection || null) === parentId)) if (!nested.has(o)) addRow(o, depth);
    };
    walk(null, 1);
    if (!sm.objects.length && !sm.collections.length) list.append(el('div', { class: 'vf-hint', style: 'padding:10px' }, 'Empty scene — use Add or the cube button.'));
    list.scrollTop = scroll;
  }

  _buildOutlinerHeader() {
    const head = document.querySelector('#outliner .panel-title');
    if (head.dataset.built) return;
    head.dataset.built = '1';
    head.classList.add('ol-head');
    head.innerHTML = '';
    const a = this.app;
    head.append(el('span', { style: 'flex:1', 'data-tip': 'Click selects, Ctrl+click or Shift+click adds or removes, Ctrl+Shift+click selects everything between the last clicked object and this one.' }, 'Outliner'),
      this._olShow = tipBtn('Show Others', 'Other objects are hidden. Shows everything that was shown before.', () => a.isolate([]), 'ol-hbtn'),
      tipBtn('+ Collection', 'New collection. If objects are selected they are moved into it. Drag objects or collections onto a collection to move them; drag onto "Scene" to take them out.', () => this.newCollectionFromSelection(), 'ol-hbtn'));
  }

  newCollectionFromSelection() {
    const a = this.app, sm = a.sm;
    const parent = sm.selection.length ? sm.selection[0].userData.vf.collection : null;
    const c = sm.createCollection('Collection', parent);
    if (sm.selection.length) sm.moveToCollection(sm.selection, c.id);
    a.commit('New collection');
    this._renameCollectionSoon(c.id);
    return c;
  }

  _renameCollectionSoon(id) {
    requestAnimationFrame(() => {
      this.renderOutliner();
      const c = this.app.sm.getCollection(id);
      const row = [...document.querySelectorAll('#outliner-list .ol-coll')].find((r) => r.querySelector('.nm')?.textContent === c?.name);
      row?.dispatchEvent(new MouseEvent('dblclick'));
    });
  }

  _moveToCollectionItems(objs) {
    const a = this.app, sm = a.sm;
    const items = [{ label: 'Scene (no collection)', action: () => { sm.moveToCollection(objs, null); a.commit('Move to Scene'); } }];
    for (const c of sm.collections) items.push({ label: sm.collectionPath(c.id), action: () => { sm.moveToCollection(objs, c.id); a.commit('Move to ' + c.name); } });
    items.push({ separator: true }, { label: '+ New Collection…', action: () => this.newCollectionFromSelection() });
    return items;
  }

  showMoveToCollection(e) {
    const sel = this.app.sm.selection;
    if (!sel.length) return this.toast('Select objects to move', 'warn');
    const r = this.app.viewport.dom.getBoundingClientRect();
    this._popup(e?.clientX != null ? e : { clientX: r.left + r.width / 2 - 100, clientY: r.top + r.height / 2 - 100 }, this._moveToCollectionItems(sel), 'Move to Collection');
  }

  // ---------- properties ----------
  renderProperties() {
    const a = this.app;
    const tabs = document.getElementById('prop-tabs');
    const body = document.getElementById('prop-body');
    // don't clobber typing, nor a dropdown being looked through (redrawing would close it). Right after a pick from a
    // dropdown, do redraw (to show what the pick adds) and put the focus back on it, so keys don't reach the tools.
    if (!this._selWatch) { this._selWatch = true; body.addEventListener('change', (e) => { if (e.target.matches?.('select')) this._selPicked = e.target; }, true); }
    const act = document.activeElement, inBody = body.contains(act);
    if (inBody && act.matches('input,textarea')) return;
    if (inBody && act.matches('select') && this._selPicked !== act) return;
    const refocus = inBody && act.matches('select') ? [...body.querySelectorAll('select')].indexOf(act) : -1;
    this._selPicked = null;
    const list = [['object', 'Object'], ['mesh', 'Mesh'], ['modifiers', 'Modifiers'], ['material', 'Material'], ['scene', 'Scene']];
    for (const ext of a.extensions.enabled()) if (ext.panel && ext.panel.show?.(a) !== false) list.push(['ext:' + ext.id, ext.panel.title || ext.name, true]);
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
      else if (this.propTab === 'modifiers') modifierPanel(a, body, o, { el, section, row, btn, numInput, vec3Input, popup: (e, items, t) => this._popup(e, items, t) });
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
    if (refocus >= 0) body.querySelectorAll('select')[refocus]?.focus({ preventScroll: true });
  }

  async newSceneAsk() {
    const a = this.app;
    if (!(await this.confirm(a.collab?.active ? 'A new scene stops working together (the others keep their copy). Unsaved changes are lost.' : 'Start a new scene? Unsaved changes are lost.'))) return;
    if (a.collab?.active) await a.collab.leave();
    a.newScene();
  }

  showModifiers() { this.propTab = 'modifiers'; this.renderProperties(); }
  applyModifiers() {
    const a = this.app;
    try { const n = a.modifiers.apply(a.sm.selection); a.toast(n ? `Applied the modifiers of ${n} object${n > 1 ? 's' : ''}` : 'The selection has no modifiers', n ? 'ok' : 'warn'); } catch (e) { a.toast(e.message, 'warn', 6000); }
    this.renderProperties();
  }

  _propObject(body, o) {
    const a = this.app;
    if (!o) { body.append(el('div', { class: 'vf-hint' }, 'Nothing selected. Click an object in the viewport or outliner.')); return; }
    const s = section('Object');
    const name = el('input', { class: 'vf-input', value: o.name });
    name.addEventListener('change', () => { a.sm.rename(o, name.value.trim() || o.name); a.commit('Rename'); });
    s.append(row('Name', name));
    body.append(s);
    if (isLight(o)) body.append(lightSection(a, o, { h: el, section, row }));
    const t = section('Transform');
    const commit = (label) => { a.viewport.requestRender(); a.events.emit('transform'); a._attachGizmo(); a.commit(label); };
    const editing = () => a.mode === 'edit' && a.edit.obj === o && a.edit.selectedVertSet().size > 0;
    this._tf = {
      pos: vec3Input(o.position.toArray(), (v) => { if (editing()) { a.edit.setSelectionPosition(v); return; } o.position.fromArray(v); commit('Move'); }, 0.1),
      rot: vec3Input([o.rotation.x, o.rotation.y, o.rotation.z].map(THREE.MathUtils.radToDeg), (v) => { o.rotation.set(...v.map(THREE.MathUtils.degToRad)); commit('Rotate'); }, 5),
      scl: vec3Input(o.scale.toArray(), (v) => { o.scale.fromArray(v); commit('Scale'); }, 0.1),
      obj: o,
    };
    this._tf.posRow = row('Location', this._tf.pos.el);
    this._tf.info = el('div', { class: 'vf-hint' });
    t.append(this._tf.posRow, this._tf.info, row('Rotation °', this._tf.rot.el), row('Scale', this._tf.scl.el));
    const dims = el('div', { class: 'vf-hint' });
    this._tf.dims = dims;
    t.append(row('Dimensions', dims));
    this._updateTransformFields();
    t.append(el('div', { class: 'vf-btns' },
      btn('Apply Transforms', () => a.applyTransforms([o])),
      btn('Origin → Center', () => a.originToGeometry([o])),
      btn('Origin → Bottom', () => a.originToGeometry([o], 'bottom'))));
    body.append(t);
    body.append(linkSection(a, o, { el, section, row, btn }));
    const v = section('Visibility');
    const vis = el('input', { type: 'checkbox', class: 'vf-check', checked: o.userData.vf.selfVisible !== false });
    vis.addEventListener('change', () => { o.visible = vis.checked; a.events.emit('scene'); a.viewport.requestRender(); });
    const lock = el('input', { type: 'checkbox', class: 'vf-check', checked: o.userData.vf.locked });
    lock.addEventListener('change', () => { o.userData.vf.locked = lock.checked; a._attachGizmo(); a.commit('Lock'); });
    const noexp = el('input', { type: 'checkbox', class: 'vf-check', checked: !!o.userData.vf.props.noExport });
    noexp.addEventListener('change', () => { o.userData.vf.props.noExport = noexp.checked; a.commit('Export flag'); });
    v.append(row('Visible', vis), row('Locked', lock), row('Skip export', noexp));
    body.append(v);
    if (a.settings.get('robloxMode') && !o.userData.vf.props.lightMarker) {
      const rs = section('Roblox');
      const fid = el('select', { class: 'vf-select' }, ...FIDELITIES.map(([val, label, tip]) => el('option', { value: val, title: tip, selected: val === fidelityOf(o) }, label)));
      fid.addEventListener('change', () => { o.userData.vf.props.robloxCollision = fid.value; a.commit('Collision fidelity'); a.robloxCollision?.schedule(); });
      const acc = accessoryOf(o);
      const accSel = el('select', { class: 'vf-select' }, el('option', { value: '' }, '(not an accessory)'), ...Object.entries(ACCESSORY_TYPES).map(([k, t]) => el('option', { value: k, selected: acc?.type === k }, t.label)));
      accSel.addEventListener('change', () => { a.commands.run('roblox_set_accessory', { objects: [o.userData.vf.id], type: accSel.value || null, move: !!accSel.value && !acc }).then(() => this.renderProperties()).catch((e) => a.toast(e.message, 'error')); });
      rs.append(tipRow('Accessory', 'Roblox avatar accessory type (rigid). Its allowed box shows on the reference body (Roblox → Avatar → Show Reference Body); Roblox → Avatar → Check Accessories… checks it.', accSel));
      if (acc && Object.keys(ACCESSORY_TYPES[acc.type].at).length > 1) {
        const atSel = el('select', { class: 'vf-select' }, ...Object.keys(ACCESSORY_TYPES[acc.type].at).map((k) => el('option', { value: k, selected: acc.attachment === k }, k.replace('Attachment', ''))));
        atSel.addEventListener('change', () => { a.commands.run('roblox_set_accessory', { objects: [o.userData.vf.id], type: acc.type, attachment: atSel.value, move: true }).then(() => this.renderProperties()).catch((e) => a.toast(e.message, 'error')); });
        rs.append(tipRow('Attachment', 'Where it is worn: the attachment point on the body (moves it there).', atSel));
      }
      rs.append(tipRow('Collision', 'CollisionFidelity in Studio (live link). Default: coarse convex pieces · Hull: one convex shape (fills openings) · Box: bounding box · Precise: close fit, most expensive. Roblox → Show Collision previews it.', fid));
      body.append(rs);
    }
  }

  _updateTransformFields() {
    const tf = this._tf;
    const o = this.app.sm.active;
    if (!tf || tf.obj !== o || !o) return;
    const sel = this.app.mode === 'edit' && this.app.edit.obj === o ? this.app.edit.selectionInfo() : null;
    tf.pos.set(sel ? sel.position : o.position.toArray());
    if (tf.posRow) {
      tf.posRow.firstChild.textContent = sel ? `${sel.label} location` : 'Location';
      tf.info.style.display = sel ? '' : 'none';
      tf.info.textContent = sel ? `Selection, in world coordinates${sel.count > 1 ? ' (its middle)' : ''}${sel.detail ? ' · ' + sel.detail : ''}` : '';
    }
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
      el('span', {}, 'Triangles (export)'), el('span', {}, finalMesh(o).triangleCount().toLocaleString())));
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
        btn('Modifiers', () => this.showModifiers()),
        btn('Merge by Distance', () => { const n = m.mergeByDistance(0.0001); a.sm.updateGeometry(o); a.commit('Merge by distance'); a.toast(`Removed ${n} vertices`); }),
        btn('Recalc Normals', () => { m.recalcNormalsOutside(); a.sm.updateGeometry(o); a.commit('Recalculate normals'); }),
        btn('Subdivide', () => { m.subdivideFaces(); a.sm.updateGeometry(o); a.commit('Subdivide'); }),
        btn('Check Mesh…', () => this.showCheckMesh())));
    }
    body.append(ops);
    this._vertexColorSection(body, o);
  }

  _propMaterial(body, o) {
    const a = this.app;
    if (!o) { body.append(el('div', { class: 'vf-hint' }, 'Nothing selected.')); return; }
    const vf = o.userData.vf;
    const M = a.materials;
    if (this.currentMaterialSlot == null || this.currentMaterialSlot >= vf.mats.length) this.currentMaterialSlot = 0;
    const cur = this.currentMaterialSlot;
    const counts = M.faceCounts(o);
    const editFaces = a.mode === 'edit' && a.edit.obj === o ? a.edit.selectedFaceSet() : null;

    // ----- slot list -----
    const slots = section(`Material slots (${vf.mats.length})`);
    const list = el('div', { class: 'mat-slots' });
    vf.mats.forEach((m, i) => {
      const sw = m.map ? el('img', { class: 'mat-sw', src: m.map }) : el('span', { class: 'mat-sw', style: `background:${m.color}` });
      const r = el('div', { class: 'mat-slot' + (i === cur ? ' on' : ''), 'data-tip': `Slot ${i}: ${m.name}${m.key ? ' (' + m.key + ')' : ''} · shader ${m.shader} · ${counts[i]} faces · UV ${m.uv.mode}${m.uv.mode !== 'stored' ? ' ' + m.uv.scale + ' m/tile' : ''}` },
        sw, el('span', { class: 'mat-nm' }, m.name), m.key ? el('span', { class: 'vf-badge' }, m.key) : null, el('span', { class: 'mat-ct' }, String(counts[i])));
      r.addEventListener('click', () => { this.currentMaterialSlot = i; this.renderProperties(); });
      list.append(r);
    });
    slots.append(list);
    const typeOpts = [['', 'Add slot from type…'], ...M.types().map((t) => [t.key, `${t.label} (${t.key})`])];
    const addType = el('select', { class: 'vf-select', 'data-tip': 'Adds a material slot pre-set for a surface type: shader, tile size and colour from a real FiveM build.' }, ...typeOpts.map(([v, l]) => el('option', { value: v }, l)));
    addType.addEventListener('change', () => { if (!addType.value) return; const s = M.slotForType(o, addType.value); this.currentMaterialSlot = s; a.commit('Add material'); this.renderProperties(); });
    slots.append(el('div', { class: 'vf-btns' },
      tipBtn('+ Slot', 'Add an empty material slot to this object.', () => { this.currentMaterialSlot = a.sm.addMaterialSlot(o, { name: 'Material' }); a.commit('Add material'); this.renderProperties(); }),
      tipBtn('− Remove', 'Remove the selected slot. Its faces move to the slot above.', () => { try { a.sm.removeMaterialSlot(o, cur); this.currentMaterialSlot = Math.max(0, cur - 1); a.commit('Remove material'); this.renderProperties(); } catch (e) { a.toast(e.message, 'warn'); } }, vf.mats.length < 2 ? 'disabled' : ''),
      addType));
    if (editFaces) {
      slots.append(el('div', { class: 'vf-btns' },
        tipBtn(`Assign ${editFaces.size} selected face(s) → ${vf.mats[cur].name}`, 'Put the selected faces on the highlighted material slot.', () => { a.sm.assignFaces(o, editFaces, cur); a.commit('Assign material'); a.edit.rebuildOverlay(); this.renderProperties(); }, editFaces.size ? 'primary' : 'disabled'),
        tipBtn('Select faces', 'Select every face that uses this slot.', () => {
          a.edit.setSelectMode('face');
          a.edit.selFaces = new Set(vf.editMesh.faceMat.map((fm, i) => (fm === cur ? i : -1)).filter((i) => i >= 0));
          a.edit.rebuildOverlay(); a.events.emit('editSelection');
        })));
    } else {
      slots.append(el('div', { class: 'vf-hint' }, 'Tip: in Edit mode select faces, then Assign them to a slot, or right-click → Assign Material.'));
    }
    body.append(slots);

    // ----- slot editor -----
    const mat = vf.mats[cur];
    const set = (patch, label = 'Material') => { a.sm.setMaterial(o, patch, cur); a.commit(label); };
    const s = section(`Slot ${cur}: ${mat.name}`);
    const typeSel = el('select', { class: 'vf-select' }, el('option', { value: '' }, '(custom)'), ...M.types().map((t) => el('option', { value: t.key, selected: t.key === mat.key }, t.label)));
    typeSel.addEventListener('change', () => { if (typeSel.value) { M.applyType(o, cur, typeSel.value); a.commit('Material type'); this.renderProperties(); } else set({ key: null }); });
    const nm = el('input', { class: 'vf-input', value: mat.name });
    nm.addEventListener('change', () => set({ name: nm.value.trim() || mat.name }));
    const col = el('input', { type: 'color', class: 'vf-input', value: mat.color });
    col.addEventListener('input', () => a.sm.setMaterial(o, { color: col.value }, cur));
    col.addEventListener('change', () => set({ color: col.value }));
    const shader = el('select', { class: 'vf-select' }, ...SHADERS.map(([v, l]) => el('option', { value: v, selected: v === mat.shader }, l)));
    shader.addEventListener('change', () => { set({ shader: shader.value }); this.renderProperties(); });
    s.append(
      tipRow('Type', 'Material type preset (wall, ext_wall, glass, grime…). Sets shader, tile size and default colour; the type key is also used to pick collision materials.', typeSel),
      tipRow('Name', 'Slot name. Used for exported shader/texture names.', nm),
      tipRow('Base color', 'Tint multiplied with the texture (white = untinted).', col),
      tipRow('Shader', 'GTA shader used on export. The viewport approximates it: glass is see-through, decals are alpha overlays, emissivenight glows.', shader));
    if (a.settings.get('robloxMode') || mat.robloxMaterial) {
      const rm = el('select', { class: 'vf-select' }, el('option', { value: '' }, '(none)'), ...Object.entries(ROBLOX_MATERIALS).map(([v, d]) => el('option', { value: v, selected: v === mat.robloxMaterial }, d[0])));
      rm.addEventListener('change', () => set({ robloxMaterial: rm.value || null }, 'Roblox material'));
      s.append(tipRow('Roblox material', 'Roblox Material (Plastic, Wood, Brick, Neon…). The viewport previews it on slots without a texture, tinted by Base color; the Studio live link sends it as the part\'s Material.', rm));
    }
    if (mat.shader === 'emissivenight') s.append(tipRow('Emissive ×', 'emissiveMultiplier: how bright the surface glows at night.', numInput(mat.emissive || 1, (v) => set({ emissive: Math.max(0, v) }), 0.5)));
    s.append(
      tipRow('Roughness', '0 = mirror-like, 1 = matte (viewport only).', numInput(mat.roughness, (v) => set({ roughness: clamp01(v) }), 0.05)),
      tipRow('Metalness', 'Viewport only.', numInput(mat.metalness, (v) => set({ metalness: clamp01(v) }), 0.05)),
      tipRow('Opacity', 'Below 1 makes the material transparent (exports with an alpha shader).', numInput(mat.opacity, (v) => set({ opacity: clamp01(v) }), 0.05)));
    const ds = el('input', { type: 'checkbox', class: 'vf-check', checked: mat.doubleSided });
    ds.addEventListener('change', () => set({ doubleSided: ds.checked }));
    s.append(tipRow('Double sided', 'Render both sides of each face.', ds));
    body.append(s);

    // ----- UV mapping -----
    const u = section('UV mapping');
    const mode = el('select', { class: 'vf-select' }, ...UV_MODES.map(([v, l]) => el('option', { value: v, selected: v === mat.uv.mode }, l)));
    mode.addEventListener('change', () => { set({ uv: { mode: mode.value } }, 'UV mode'); this.renderProperties(); });
    u.append(tipRow('Mode', 'World-aligned: texture is projected from world position, so neighbouring walls line up with no seams (recommended for MLOs). Stored: keeps the UVs from imports / bake. Box: projected in object space (moves with the object).', mode));
    if (mat.uv.mode !== 'stored') u.append(tipRow('Tile size (m)', 'Metres covered by one repeat of the texture. e.g. 2 = the texture repeats every 2 m.', numInput(mat.uv.scale, (v) => set({ uv: { scale: Math.max(0.01, v) } }, 'Tile size'), 0.25)));
    u.append(el('div', { class: 'vf-btns' },
      tipBtn('Place texture…', 'Opens the texture editor for the faces using this slot: move, scale and rotate the texture on them, or put them on one part of an atlas (several pictures in one file). Select faces in Edit mode first to place it on only those (U).', () => a.uvEditor.openSlot(o, cur)),
      tipBtn('Bake UVs', 'Freeze the current projected UVs into the mesh (mode → Stored), so moving or editing the object no longer shifts the texture.', () => { M.bakeUVs(o, [cur]); a.commit('Bake UVs'); this.renderProperties(); }),
      tipBtn('World-align all slots', 'Switch every slot of this object to world-aligned UVs, keeping each slot\'s tile size.', () => { vf.mats.forEach((_, i) => a.sm.setMaterial(o, { uv: { mode: 'world' } }, i)); a.commit('World UVs'); this.renderProperties(); })));
    body.append(u);

    // ----- textures -----
    const t = section('Textures');
    const texRow = (label, key, tip, linear = false) => {
      const url = mat[key];
      const load = async () => {
        const p = (await a.native.openDialog({ filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] }))?.[0];
        if (!p) return;
        const ext = p.split('.').pop().toLowerCase();
        const patch = { [key]: `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,` + (await a.native.readFile(p, 'base64')) };
        if (key === 'map') { patch.gta = null; if (mat.color === '#bfbfbf') patch.color = '#ffffff'; }
        set(patch, 'Texture'); this.renderProperties();
      };
      return tipRow(label, tip, el('div', { class: 'tex-row' },
        url ? el('img', { class: 'tex-thumb', src: url }) : el('span', { class: 'tex-thumb empty' }, '—'),
        el('button', { class: 'vf-btn', onclick: load }, url ? 'Replace…' : 'Load…'),
        url ? el('button', { class: 'vf-btn danger', onclick: () => { set({ [key]: null, ...(key === 'map' ? { gta: null } : {}) }, 'Remove texture'); this.renderProperties(); } }, '✕') : null));
    };
    t.append(
      texRow('Diffuse', 'map', 'Colour texture (the _d / diffuse map). Exported as DXT1, or A8R8G8B8 when it has alpha.'),
      texRow('Normal', 'normalMap', 'Normal map (_n) for surface detail, e.g. glass uses im_glass_n.', true),
      texRow('Specular', 'specMap', 'Specular map (_s). Exported with the material; not previewed in the viewport.', true));
    if (mat.gta) {
      const embed = el('input', { type: 'checkbox', class: 'vf-check', checked: mat.gta.embed !== false });
      embed.addEventListener('change', () => set({ gta: { ...mat.gta, embed: embed.checked } }));
      t.append(el('div', { class: 'vf-hint' }, `GTA texture: ${mat.gta.name}`, el('br'), mat.gta.ytd),
        tipRow('Embed copy', 'On: the original texture is copied into your .ydr. Off: the model references the vanilla texture dictionary instead (smaller resource, needs the vanilla ytd loaded).', embed));
    }
    t.append(el('div', { class: 'vf-btns' }, tipBtn('Browse game / external textures…', 'Open the Library to pick a texture from an imported texture catalog (e.g. GTA V textures).', () => this.library.toggle(true))));
    t.append(el('div', { class: 'vf-hint', style: 'margin-top:6px' }, 'Faces without stored UVs use the slot\'s projection (tile size above).'));
    body.append(t);

    // ----- decals & copy -----
    const d = section('Decals & sharing');
    d.append(el('div', { class: 'vf-btns' },
      tipBtn('Make grime decal from selected faces', 'Copies the selected faces into a separate decal object 1.5 cm in front of the surface with an alpha decal material, so grime/streaks never z-fight with the wall.', async () => {
        if (!editFaces?.size) return a.toast('Select faces in Edit mode first', 'warn');
        const v = await this.prompt('Offset from surface (m)', '0.015'); if (v == null) return;
        const dobj = M.makeDecal(o, editFaces, { offset: parseFloat(v) || 0.015, type: 'grime' }); a.commit('Decal'); a.toast(`Created decal "${dobj.name}"`);
      }),
      a.sm.selection.length > 1 ? tipBtn('Copy slots to selected objects', 'Replace the material slots of the other selected objects with this object\'s slots.', () => {
        for (const x of a.sm.selection) if (x !== o) { x.userData.vf.mats = structuredClone(vf.mats); x.userData.vf.editMesh.faceMat = x.userData.vf.editMesh.faceMat.map((fm) => Math.min(fm, vf.mats.length - 1)); a.sm._rebuildMaterials(x); a.sm.updateGeometry(x); }
        a.commit('Copy materials');
      }) : null,
      tipBtn('Save to Material Library…', 'Save this slot (colour, shader, tile size, textures) as a reusable material with a preview. Find it in Library → Materials in any project.', () => this.library.saveMaterial(o, cur), 'primary'),
      tipBtn('Browse Material Library', 'Open Library → Materials: presets and your saved materials with previews. Click to apply, or drag onto an object.', () => this.library.showTab('materials')),
      tipBtn('Save as material type…', 'Store this slot\'s shader, tile size and look as a reusable material type.', async () => { const k = await this.prompt('Type key (e.g. pd_wall)', mat.key || mat.name); if (k) { M.saveCustomType(mat, k.trim().toLowerCase().replace(/\s+/g, '_'), mat.name); a.toast('Saved material type ' + k); this.renderProperties(); } })));
    body.append(d);
  }

  _vertexColorSection(body, o) {
    const a = this.app, M = a.materials;
    const s = section('Vertex colours');
    const ch = this._vcChannel ?? 0;
    const chSel = el('select', { class: 'vf-select' }, ...[[0, 'Color0 — interior ambient'], [1, 'Color1'], [2, 'Color2 — terrain blend']].map(([v, l]) => el('option', { value: v, selected: v === ch }, l)));
    chSel.addEventListener('change', () => { this._vcChannel = +chSel.value; this.renderProperties(); });
    const avg = M.sampleColor(o, ch);
    const color = el('input', { type: 'color', class: 'vf-input', value: this._vcColor || '#008c00' });
    color.addEventListener('change', () => (this._vcColor = color.value));
    const alpha = numInput(this._vcAlpha ?? 255, (v) => (this._vcAlpha = Math.max(0, Math.min(255, v | 0))), 5);
    const rgba = () => { const c = new THREE.Color(color.value); return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255), this._vcAlpha ?? 255]; };
    const target = () => (a.mode === 'edit' && a.edit.obj === o ? (a.edit.selectMode === 'face' ? { faces: a.edit.selectedFaceSet() } : { verts: a.edit.selectedVertSet() }) : {});
    s.append(
      tipRow('Channel', 'GTA shaders read vertex colours: Color0 = interior ambient lighting (use 0,140,0 inside MLOs; white looks full-bright), Color2 = terrain layer blend weights.', chSel),
      tipRow('Colour', 'Colour to paint (RGB).', color),
      tipRow('Alpha', '0-255', alpha),
      el('div', { class: 'vf-hint' }, avg ? `Current average: ${avg.join(', ')}` : 'Channel not set — exporter uses its default.'),
      el('div', { class: 'vf-btns' },
        tipBtn(a.mode === 'edit' ? 'Paint selection' : 'Paint whole object', 'Edit mode: paints the selected faces/vertices. Object mode: paints every face.', () => { M.paintColor(o, ch, rgba(), target()); a.commit('Vertex colour'); this.renderProperties(); }, 'primary'),
        tipBtn('Interior ambient (0,140,0)', 'Paint Color0 = (0,140,0,255) on the whole object — the standard interior ambient value.', () => { M.paintColor(o, 0, [0, 140, 0, 255]); a.commit('Interior ambient'); this.renderProperties(); }),
        tipBtn('Clear channel', 'Remove this channel; the exporter falls back to its default.', () => { M.clearColor(o, ch); a.commit('Clear vertex colour'); this.renderProperties(); })),
      el('div', { class: 'vf-btns' },
        ...[[null, 'View: shaded'], [0, 'View C0'], [1, 'View C1'], [2, 'View C2']].map(([v, l]) => {
          const b = tipBtn(l, v == null ? 'Normal shaded viewport.' : `Show raw vertex colour channel ${v} on every object (unset = default colour).`, () => { a.sm.setVertexColorView(v); this.renderProperties(); });
          if ((a.sm.vertexColorView ?? null) === v) b.classList.add('primary');
          return b;
        })));
    body.append(s);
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
    document.getElementById('status-right').textContent = `Objects ${st.objects} · Verts ${st.verts.toLocaleString()} · Faces ${st.faces.toLocaleString()} · Tris ${st.tris.toLocaleString()}${a.settings.get('fivemMode') ? ' · FiveM' : ''}${a.settings.get('robloxMode') ? ' · Roblox' : ''}${a.robloxLink?.active ? (a.robloxLink.connected ? ' · Studio linked' : ' · Studio link waiting') : ''}`;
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
      this._closeMenus();
      const bg = el('div', { class: 'modal-bg' });
      const mf = el('div', { class: 'mf' });
      const close = (v) => { bg.remove(); this.modalOpen = false; window.removeEventListener('keydown', key, true); resolve(v); this.app.viewport.dom.focus(); };
      const fire = (b) => { const v = typeof b.value === 'function' ? b.value() : b.value; if (v !== KEEP_OPEN) close(v); };
      for (const b of buttons) mf.append(btn(b.label, () => fire(b), b.primary ? 'primary' : b.danger ? 'danger' : ''));
      const m = el('div', { class: 'modal' }, el('div', { class: 'mh' }, title), el('div', { class: 'mb' }, body), mf);
      bg.append(m);
      bg.addEventListener('pointerdown', (e) => { if (e.target === bg) close(null); });
      const key = (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); close(null); }
        if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && !e.target.closest?.('[data-own-enter]')) { /* a box with its own Enter, e.g. a folder path */ const p = buttons.find((b) => b.primary); if (p) { e.preventDefault(); fire(p); } }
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
    const preset = el('select', { class: 'vf-select' }, el('option', { value: '' }, 'None (my settings below)'),
      ...Object.entries(EXPORT_PRESETS).map(([k, p]) => el('option', { value: k, selected: k === a.settings.get('exportPreset') }, p.label)));
    const fmt = el('select', { class: 'vf-select' }, ...Object.entries(EXPORT_FORMATS).map(([k, f]) => el('option', { value: k, selected: k === a.settings.get('exportFormat') }, f.label)));
    const scope = el('select', { class: 'vf-select' }, el('option', { value: 'all' }, 'All visible objects'), el('option', { value: 'sel', selected: a.sm.selection.length > 0 }, `Selected (${a.sm.selection.length})`));
    const up = el('select', { class: 'vf-select' }, el('option', { value: 'Z', selected: a.settings.get('exportUpAxis') === 'Z' }, 'Z up (Blender, GTA V, CodeWalker)'), el('option', { value: 'Y', selected: a.settings.get('exportUpAxis') === 'Y' }, 'Y up (Unity, three.js, glTF)'));
    const apply = el('input', { type: 'checkbox', class: 'vf-check', checked: true });
    const weld = el('input', { class: 'vf-input', value: a.settings.get('exportWeldDistance') });
    const scale = el('input', { class: 'vf-input', value: '1' });
    const split = el('input', { type: 'checkbox', class: 'vf-check', checked: true });
    const smaps = el('input', { type: 'checkbox', class: 'vf-check', checked: true });
    const grp = el('input', { type: 'checkbox', class: 'vf-check', checked: false });
    const grpRow = section('Groups', row('Keep collections as groups', grp));
    const ownDir = el('input', { type: 'checkbox', class: 'vf-check', checked: true, title: 'Put the model and its textures in a new folder named after it, inside the folder you pick' });
    const flipG = el('input', { type: 'checkbox', class: 'vf-check', checked: !!a.settings.get('exportFlipNormalGreen') });
    const maxTex = el('select', { class: 'vf-select', title: 'Textures bigger than this are shrunk. 512 is plenty for most game props and keeps files small.' }, ...[256, 512, 1024, 2048].map((n) => el('option', { value: n, selected: n === (a.settings.get('exportMaxTexture') || 1024) }, n + ' px')));
    const jpeg = el('input', { type: 'checkbox', class: 'vf-check', checked: a.settings.get('exportJpeg') !== false, title: 'Store textures without transparency as JPEG (much smaller); see-through ones stay PNG.' });
    const presetHint = el('div', { class: 'vf-hint' });
    const space = section('Space', row('Up axis', up), row('Apply transforms', apply), row('Scale', scale), el('div', { class: 'vf-hint' }, 'glTF is always Y-up by specification (importers convert). Apply transforms bakes world space into the vertices.'));
    const presetBox = section('Preset settings', row('Split big meshes', split), row('Own folder', ownDir), row('SurfaceAppearance maps', smaps), row('Flip normal map green', flipG), row('Max texture size', maxTex), row('JPEG textures', jpeg), presetHint);
    const showPreset = () => {
      const p = EXPORT_PRESETS[preset.value];
      space.style.display = p ? 'none' : '';
      presetBox.style.display = p ? '' : 'none';
      grpRow.style.display = /^gl/.test(p && !p.formats.includes(fmt.value) ? p.format : fmt.value) ? '' : 'none';
      for (const o of fmt.options) o.disabled = !!p && !p.formats.includes(o.value);
      if (p && !p.formats.includes(fmt.value)) fmt.value = p.format;
      if (p) presetHint.textContent = p.hint;
    };
    preset.addEventListener('change', () => { const p = EXPORT_PRESETS[preset.value]; if (p) fmt.value = p.format; showPreset(); });
    const body = el('div', { style: 'min-width:460px' },
      section('Format', row('Preset', preset), row('Format', fmt), row('Objects', scope)),
      space, presetBox, grpRow,
      section('Automatic optimisation (always on)', row('Weld distance', weld),
        el('ul', { class: 'vf-list vf-hint' },
          el('li', {}, '✔ Triangulate all quads and n-gons (ear clipping, concave-safe)'),
          el('li', {}, '✔ Weld vertices within the weld distance'),
          el('li', {}, '✔ Remove degenerate (zero-area) and duplicate faces'),
          el('li', {}, '✔ Remove unused vertices and de-duplicate vertex data'),
          el('li', {}, '✔ Reorder triangles for the GPU vertex cache (Forsyth)'))));
    fmt.addEventListener('change', showPreset);
    showPreset();
    const ok = await this.dialog({ title: 'Export', body, buttons: [{ label: 'Cancel', value: false }, { label: 'Export…', value: true, primary: true }] });
    if (!ok) return;
    const format = fmt.value;
    a.settings.set('exportPreset', preset.value);
    if (preset.value) { a.settings.set('exportFlipNormalGreen', flipG.checked); a.settings.set('exportMaxTexture', +maxTex.value); a.settings.set('exportJpeg', jpeg.checked); }
    a.settings.set('exportFormat', format);
    if (!preset.value) a.settings.set('exportUpAxis', up.value);
    const wd = parseFloat(weld.value);
    if (wd >= 0) a.settings.set('exportWeldDistance', wd);
    const ext = EXPORT_FORMATS[format].ext;
    const base = a.filePath ? a.filePath.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') : (a.sm.active?.name || 'export');
    const p = await a.native.saveDialog({ title: 'Export', defaultPath: `${base}.${ext}`, filters: [{ name: EXPORT_FORMATS[format].label, extensions: [ext] }] });
    if (!p) return;
    try {
      const opts = preset.value
        ? { ...presetOptions(preset.value, format).opts, ...(split.checked ? {} : { splitTris: 0 }), ...(smaps.checked ? {} : { surfaceMaps: false }), ...(ownDir.checked ? {} : { ownFolder: false }), flipNormalGreen: flipG.checked, maxTextureSize: +maxTex.value, jpeg: jpeg.checked, selectedOnly: scope.value === 'sel', weldDistance: wd }
        : { selectedOnly: scope.value === 'sel', upAxis: up.value, applyTransforms: apply.checked, weldDistance: wd, scale: parseFloat(scale.value) || 1 };
      if (grp.checked) opts.groups = 'center';
      const res = await a.exportTo(p, format, opts);
      this.showExportReport(res);
    } catch (e) { this.toast('Export failed: ' + e.message, 'error', 8000); console.error(e); }
  }

  showExportReport(res) {
    const t = res.report;
    const tbl = el('table', { style: 'border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums' },
      el('tr', {}, ...['Object', 'Faces', '→ Tris', 'Verts', '→ Verts', 'Welded', 'Removed'].map((h) => el('th', { style: 'text-align:left;padding:3px 8px;color:var(--fg-dim)' }, h))),
      ...t.perObject.map((r) => el('tr', {}, ...[r.name, r.before.faces, r.after.tris, r.before.verts, r.after.verts, r.welded, r.degenerate + r.duplicates].map((v) => el('td', { style: 'padding:3px 8px;border-top:1px solid var(--bg3)' }, String(v))))));
    const warn = t.warnings?.length ? el('div', { style: 'margin-top:8px;color:var(--warn, #e0b050)' }, el('b', {}, 'Notes'), el('ul', { class: 'vf-list' }, ...t.warnings.map((w) => el('li', {}, w)))) : null;
    this.dialog({ title: 'Export complete', body: el('div', {}, el('div', { class: 'vf-hint', style: 'margin-bottom:8px' }, res.files.join('\n')), tbl, warn) });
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
    const gridSizeIn = num('gridSize', 0.05, 0.001);
    const offGrid = S.on('change:gridSize', (v) => { if (document.activeElement !== gridSizeIn) gridSizeIn.value = String(+(+v).toFixed(4)); });
    const prefix = el('input', { class: 'vf-input', value: S.get('fivemPrefix') });
    prefix.addEventListener('change', () => S.set('fivemPrefix', prefix.value.toLowerCase().replace(/[^a-z0-9_]/g, '').replace(/_+$/, '')));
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
        row('Grid squares', sel('gridUnit', [['m', '1 metre'], ['stud', '1 stud (Roblox, 0.28 m)']])),
        row('Grid size m', gridSizeIn),
        row('Grid height m', num('gridHeight', 0.5)),
        row('Rotate snap °', num('rotateSnap', 1, 0.1)),
        el('div', { class: 'vf-hint' }, 'Turn on the magnet above the viewport (Shift+Tab) to snap while moving, and choose what to snap to: grid, vertex, edge, midpoint or face. Hold Ctrl to flip it.')),
      section('Auto-save',
        row('Every minutes', num('autosaveMinutes', 1, 0)),
        el('div', { class: 'vf-hint' }, 'Keeps a recovery copy of unsaved work in case of a crash, and offers it at the next start (also File → Recover Last Session). Your own file is only changed when you save. 0 = off.')),
      section('Updates',
        row('Check automatically', chk('autoUpdate')),
        el('div', { class: 'vf-hint' }, 'Looks for a newer version on GitHub at startup and every few hours. While Vertex Forge runs in the background, the tray icon tells you. Nothing is installed until you click Update. Also Help → Check for Updates.')),
      section('AI agents',
        row('Start in the background', chk('agentAutoStart')),
        row('Keep running when closed', chk('agentKeepOnClose')),
        el('div', { class: 'vf-hint' }, 'Start in the background: when an AI agent (MCP) needs Vertex Forge and it isn\'t open, it starts without a window, with an icon in the system tray. Keep running when closed: closing the window while agents are using it hides it in the tray instead of quitting. Either way it quits by itself after 30 minutes without agents, unless there is unsaved work. File → Run in Background hides it until you open or quit it from the tray icon.')),
      section('Export defaults',
        row('Up axis', sel('exportUpAxis', [['Z', 'Z up'], ['Y', 'Y up']])),
        row('Weld distance', num('exportWeldDistance', 0.0001, 0))),
      section('FiveM / GTA V',
        row('Enable FiveM mode', chk('fivemMode')),
        row('Enable Roblox mode', chk('robloxMode')),
        row('Resource prefix', prefix)),
      this._gtaToolsSection());
    this.dialog({ title: 'Settings', body, buttons: [{ label: 'Close', value: true, primary: true }] }).finally(offGrid);
  }

  /** Settings → GTA tools: the CodeWalker-based converter / texture helper. */
  _gtaToolsSection() {
    const a = this.app, n = a.native.gtatex;
    const status = el('div', { class: 'vf-hint' }, 'Checking…');
    const refresh = async () => {
      if (!n) { status.textContent = 'Restart Vertex Forge to enable GTA tools.'; return; }
      const d = await n.defaults();
      const tool = a.settings.get('gtaToolPath') || d.toolPath;
      const ver = await n.version(a.settings.get('gtaToolPath') || null);
      status.textContent = ver ? `Converter v${ver} — ${tool}` : (d.toolExists ? `Tool found but too old for binary export (no convert command) — ${tool}` : 'Converter not installed. Export Resource will write XML only.');
    };
    refresh();
    return section('GTA tools (CodeWalker converter)',
      status,
      el('div', { class: 'vf-hint', style: 'margin:6px 0' }, 'Download vf-gtatex-win-x64.zip from your GitHub repo (Releases → gta-tool-latest, or Actions → Build GTA helper → artifact), then install it here. With it, Export Resource writes binary .ydr/.ybn/.ytyp/.ymap files FiveM can stream directly, and the texture library can pull textures from your game folder.'),
      el('div', { class: 'vf-btns' },
        tipBtn('Install converter from zip…', 'Unpack a downloaded vf-gtatex-win-x64.zip into the app tools folder.', async () => {
          const z = (await a.native.openDialog({ title: 'vf-gtatex zip', filters: [{ name: 'Zip', extensions: ['zip'] }] }))?.[0];
          if (!z) return;
          try { const r = await n.installZip(z); a.settings.set('gtaToolPath', ''); this.toast(`Converter installed (v${r.version || '?'})`, 'ok'); } catch (e) { this.toast(String(e.message || e), 'error', 8000); }
          refresh();
        }, 'primary'),
        tipBtn('Locate vf-gtatex.exe…', 'Use an exe from somewhere else (e.g. one you built yourself).', async () => {
          const p = (await a.native.openDialog({ title: 'vf-gtatex.exe', filters: [{ name: 'vf-gtatex', extensions: ['exe'] }] }))?.[0];
          if (p) { a.settings.set('gtaToolPath', p); refresh(); }
        })));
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
    K('Ctrl+Shift+Click (outliner)', 'Select everything between the last clicked object and this one');
    K('G | R | T | V', 'Move / rotate / scale gizmo / select only');
    K('Ctrl (while dragging)', 'Snap to grid / angle');
    K('+ Add', 'Adds shapes and lights (bulb, spot, tube)');
    K('Ctrl+C | Ctrl+V', 'Copy / paste objects, also into another project');
    K('Ctrl+D', 'Duplicate');
    K('X | Delete', 'Delete');
    K('Ctrl+J', 'Join selected into active');
    K('Modifiers', 'Effects that stay editable: mirror, array, bevel, bend… (Modifiers tab)');
    K('+ Add → Line', 'A path for the Curve and Skin modifiers. Edit mode: E adds a point, Shift+F joins two');
    K('Link', 'Selected objects follow the last one selected (Object tab, right-click or the Object bar)');
    K('H | Alt+H', 'Hide / show all');
    K('File → Work Together', 'Work on one scene with a friend at the same time');
    K('U', 'Texture placement: move, scale, rotate the texture on the selected faces, or put them on one part of an atlas');
    K('Shift+H | Shift+click 👁', 'Hide everything else. Again: show what was shown before');
    K('Tab', 'Toggle Edit mode');
    K('File → Run in Background', 'Hide the window and keep working for AI agents (MCP). Click the tray icon to open it again, right-click it to quit. Agents also start Vertex Forge this way when it isn\'t open (Settings → AI agents)');
    K('Tray icon → Update to …', 'Shown when a newer version is out while Vertex Forge runs in the background; opens the window with what is new');
    K('Ctrl+Tab | Ctrl+Shift+Tab', 'Next / previous tab, when AI agents (MCP) have opened their own tabs (click a tab in the strip at the top; × or middle-click closes an agent\'s tab)');
    K('M', 'Move selected objects to a collection (Object mode)');
    K('L', 'Open / close the asset library (click or drag an asset to place it); 🌐 Online Textures tab: free Poly Haven / ambientCG textures');
    H('Edit mode');
    K('1 | 2 | 3', 'Vertex / edge / face select');
    K('G', 'Grab: move the selection with the mouse (X / Y / Z lock an axis, Shift+axis locks a plane, type a distance, click = confirm, Esc = cancel)');
    K('E', 'Extrude faces, or an edge into a new face (move mouse, click to confirm)');
    K('Shift+Tab', 'Snapping on / off (grid, vertex, edge, midpoint, face); hold Ctrl to flip it while moving');
    K('Shift+G', 'Select similar: same height, same X / Z, same plane, facing the same way, open edges');
    K('Ctrl+R', 'Loop cut: add a line across a run of four-sided faces, then slide it (snaps; type a distance)');
    K('K', 'Knife: drag a line to slice the faces under it (selected faces only, if any are selected)');
    K('I', 'Inset faces');
    K('Shift+F', 'Fill (make face from selected verts)');
    K('M', 'Merge vertices at center');
    K('Shift+N', 'Recalculate normals');
    K('Ctrl+L', 'Select linked');
    K('Alt+Z', 'X-ray (select through)');
    H('Car bodies');
    K('Car → New Car…', 'Enter the real dimensions (length, width, height, wheelbase, front overhang, wheels)');
    K('Car → Load Blueprint Sheet…', 'One picture with side, top, front and rear views: found, cropped and scaled; reference planes are never exported');
    K('Car → Extract Curves', 'Trace the silhouette curves (edit them with G in Edit mode), or Curve Template for a generic body');
    K('Car → Loft Body', 'Closed, symmetric low-poly body with wheel arches (stations and ring points in the Car tab)');
    K('Car → Cut Panels', 'Hood, doors, fenders, bumpers, trunk, roof and glass with a small gap; doors pivot at the hinge');
    K('Car → Check Fit…', 'Body against the blueprints: max / mean error per view and an overlay picture');
    H('File');
    K('Ctrl+S | Ctrl+O | Ctrl+N', 'Save / open / new');
    K('Ctrl+I | Ctrl+E', 'Import / export (auto-triangulated + optimised); Preset → Roblox Studio for Roblox');
    K('Game Tools ▾', 'Top right: turn on FiveM / GTA V or Roblox tools (one at a time)');
    K('Add → Roblox Part', 'Roblox mode: Block, Wedge, Corner Wedge, Cylinder, Sphere, 1 × 1 × 1 stud');
    K('Roblox → Live Link to Studio', 'Show the scene live in Roblox Studio (install the plugin first: Roblox → Install Studio Plugin…)');
    K('Roblox → Show Collision', 'Preview Roblox collision (set Default / Hull / Box / Precise per object in the Object tab)');
    K('Roblox → Avatar', 'Reference body, Make Accessory (Hat, Hair, Face, Back…), Move to Attachment, Check Accessories');
    K('Material tab → Roblox material', 'Plastic, Wood, Brick, Neon… previewed in the viewport and sent by the live link');
    K('Export → Keep collections as groups', '.glb / .gltf: each collection becomes a group with its own center point (a Model in Roblox Studio)');
    K('View → Saved Views', 'Go to a camera saved in the project (shown when there is one; AI agents save them with view_save)');
    K('View → Grid in Studs', 'Floor grid and grid snapping in Roblox studs (1 stud = 0.28 m)');
    K('Ctrl+Z | Ctrl+Y', 'Undo / redo');
    this.dialog({ title: 'Controls & Shortcuts', body: g });
  }

  async showAbout() {
    const info = await this.app.native.info();
    this.dialog({ title: 'About', body: el('div', { style: 'user-select:text' }, `Vertex Forge ${info.version}`) });
  }

  async showMcpInfo() {
    const info = await this.app.native.info();
    const pre = el('pre', { style: 'user-select:text;white-space:pre-wrap' },
      `Bridge: http://127.0.0.1:${info.bridgePort}/rpc (local only)\n\nRegister with Claude Code:\n  claude mcp add vertex-forge -- node "<install dir>/mcp-server/index.mjs"\n\nWhen Vertex Forge isn't open, the MCP server starts it in the background (tray icon, no window). Turn that off in Settings → AI agents.`);
    this.dialog({ title: 'MCP server', body: pre });
  }
}

function normalizeItem(it) {
  if (it.separator) return it;
  return { label: it.label, sc: it.shortcut || it.sc, action: it.action, disabled: it.disabled, submenu: it.submenu?.map(normalizeItem) };
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));

/** Button / row with a hover description (data-tip). kind: '' | 'primary' | 'danger' | 'disabled' */
function tipBtn(label, tip, onClick, kind = '') {
  const b = btn(label, onClick, kind === 'disabled' ? '' : kind);
  b.dataset.tip = tip;
  if (kind === 'disabled') b.disabled = true;
  return b;
}
function tipRow(label, tip, ...controls) { const r = row(label, ...controls); r.dataset.tip = tip; return r; }
