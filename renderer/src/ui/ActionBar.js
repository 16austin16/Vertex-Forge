// ActionBar — on-screen buttons for every hotkey, so nothing has to be memorised.
//  • Quick bar (menubar): New, Open, Save, Import, Export, Undo, Redo
//  • Viewport action bar (bottom centre): context-sensitive tools for Object / Edit mode
//  • View widget (bottom right): Top / Front / Right / Frame, camera speed − / +, slow mode
import { el } from './dom.js';

export class ActionBar {
  constructor(app, ui) {
    this.app = app;
    this.ui = ui;
  }

  build() {
    this._buildQuickBar();
    const vp = document.getElementById('viewport');
    this.bar = el('div', { id: 'action-bar' });
    this.view = el('div', { id: 'view-widget' });
    vp.append(this.bar, this.view);
    this._buildViewWidget();
    this.render();
    const a = this.app;
    for (const ev of ['mode', 'selection', 'editSelection', 'extensions', 'scene']) a.events.on(ev, () => this._queue());
  }

  _queue() {
    if (this._pending) return;
    this._pending = true;
    requestAnimationFrame(() => { this._pending = false; this.render(); });
  }

  _buildQuickBar() {
    const a = this.app, ui = this.ui;
    const q = el('div', { class: 'quickbar' });
    const items = [
      ['New', 'Ctrl+N', async () => (await ui.confirm('Start a new scene? Unsaved changes are lost.')) && a.newScene()],
      ['Open', 'Ctrl+O', () => a.openProject()],
      ['Save', 'Ctrl+S', () => a.saveProject()],
      null,
      ['Import', 'Ctrl+I', () => a.importDialog()],
      ['Export', 'Ctrl+E', () => ui.showExportDialog()],
      ['Library', 'L', () => ui.library.toggle()],
      null,
      ['↶ Undo', 'Ctrl+Z', () => a.undo()],
      ['↷ Redo', 'Ctrl+Y', () => a.redo()],
    ];
    for (const it of items) {
      if (!it) { q.append(el('span', { class: 'qsep' })); continue; }
      q.append(el('button', { class: 'qb', title: `${it[0].replace(/^\W+\s/, '')} (${it[1]})`, onclick: it[2] }, it[0]));
    }
    this.quick = q;
  }

  /** Called by UI when the menubar is rebuilt. */
  mountQuickBar(menubar) {
    const spacer = menubar.querySelector('.spacer');
    if (spacer && this.quick) menubar.insertBefore(this.quick, spacer);
  }

  _buildViewWidget() {
    const a = this.app, f = a.viewport.fly;
    const b = (label, title, fn, cls = '') => el('button', { class: 'ab ' + cls, title, onclick: fn }, label);
    this.slowBtn = b('🐢 Slow', 'Slow movement (hold Left Ctrl)', () => { f.slowToggle = !f.slowToggle; this.slowBtn.classList.toggle('on', f.slowToggle); });
    this.view.append(
      el('div', { class: 'ab-group' },
        b('Top', 'Top view (Numpad 7)', () => a.viewFrom('top')),
        b('Front', 'Front view (Numpad 1)', () => a.viewFrom('front')),
        b('Right', 'Right view (Numpad 3)', () => a.viewFrom('right')),
        b('Frame', 'Frame selection (F)', () => a.frameSelection())),
      el('div', { class: 'ab-group' },
        b('Grid ↥ Selection', 'Move the floor grid up/down to the bottom of the selected objects (or of everything).', () => a.gridToSelection()),
        b('Grid 0', 'Put the floor grid back at height 0.', () => a.settings.set('gridHeight', 0))),
      el('div', { class: 'ab-group' },
        b('−', 'Slower fly speed (scroll while looking)', () => { f.speed = f.speed / 1.25; f.onSpeed?.(); }),
        b('Speed', 'Reset fly speed to 6 m/s', () => { f.speed = 6; f.onSpeed?.(); }),
        b('+', 'Faster fly speed (scroll while looking)', () => { f.speed = f.speed * 1.25; f.onSpeed?.(); }),
        this.slowBtn));
  }

  _defs() {
    const a = this.app, ui = this.ui, e = a.edit;
    const inset = async () => { const v = await ui.prompt('Inset amount (0-1)', '0.2'); if (v != null) e.inset(parseFloat(v)); };
    if (a.mode === 'edit') {
      const line = e.obj?.userData.vf.props.lines;
      const nF = line ? 0 : e.selectedFaceSet().size, nV = e.selectedVertSet().size;
      return [
        { group: 'Select', items: [
          ['All', 'Ctrl+A', () => e.selectAll()],
          ['None', 'Esc', () => { e.selVerts.clear(); e.selFaces.clear(); e.rebuildOverlay(); a.events.emit('editSelection'); }, !nV],
          ['Linked', 'Ctrl+L', () => e.selectLinked(), !nV],
          ['Similar ▾', 'Shift+G', (ev) => ui._popup(ev, e.similarItems(), 'Select similar')],
          ['X-ray', 'Alt+Z', () => { e.xray = !e.xray; e.rebuildOverlay(); this.render(); }, false, e.xray],
        ] },
        ...(line ? [{ group: 'Line', items: [
          ['Move', 'G', () => a.grab(), !nV],
          ['Add Point', 'E', () => e.extrude(), !nV],
          ['Split Edges', '', () => e.subdivide()],
          ['Join Points', 'Shift+F', () => e.fill(), nV !== 2],
          ['Merge', 'M', () => e.merge(), nV < 2],
        ] }] : [{ group: 'Faces', items: [
          ['Move', 'G', () => a.grab(), !nV],
          ['Extrude', 'E', () => e.extrude(), nV < 2],
          ['Inset', 'I', inset, !nF],
          ['Merge Faces', 'Alt+M', () => e.mergeFaces(), nF < 2],
          ['Subdivide', '', () => e.subdivide()],
          ['Loop Cut', 'Ctrl+R', () => e.loopCut(), false, !!e.modal?.loop],
          ['Knife', 'K', () => e.knife(), false, !!e.modal?.knife],
          ['Triangulate', 'Ctrl+T', () => e.triangulate()],
          ['Duplicate', 'Ctrl+D', () => e.duplicateFaces(), !nF],
          ['Separate', 'P', () => e.separate(), !nF],
        ] },
        { group: 'Texture', items: [
          ['Place Texture', 'U', () => a.uvEditor.toggle(), false, a.uvEditor.isOpen],
        ] },
        { group: 'Vertices', items: [
          ['Merge', 'M', () => e.merge(), nV < 2],
          ['Fill', 'Shift+F', () => e.fill(), nV < 3],
          ['Weld', '', () => e.mergeByDistance(0.001)],
          ['To Line', '', () => e.edgesToLine(), nV < 2],
        ] },
        { group: 'Normals', items: [
          ['Flip', '', () => e.flip()],
          ['Recalc', 'Shift+N', () => e.recalcNormals()],
        ] }]),
        { group: '', items: [['Delete', 'X', () => e.deleteSelected(), !nV, false, 'danger'], ['Done', 'Tab', () => a.setMode('object'), false, false, 'primary']] },
      ];
    }
    const sel = a.sm.selection.length;
    return [
      { group: 'Add', items: [['+ Add ▾', 'right-click empty space', (ev) => ui._popup(ev, [...Object.entries(a.PRIMITIVES).map(([k, p]) => ({ label: p.label, action: () => a.addPrimitive(k) })), { separator: true }, ...(a.lightMenu?.() || [])])], ['Library', 'L', () => ui.library.toggle()], ['Save to Library', '', () => ui.library.saveSelection(), !sel]] },
      { group: 'Select', items: [
        ['All', 'Ctrl+A', () => a.sm.selectAll()],
        ['None', 'Esc', () => a.sm.deselectAll(), !sel],
      ] },
      { group: 'Object', items: [
        ['Move', 'G', () => a.grab(), !sel],
        ['Copy', 'Ctrl+C', () => a.copyObjects(), !sel],
        ['Paste', 'Ctrl+V', () => a.pasteObjects()],
        ['Duplicate', 'Ctrl+D', () => a.duplicateSelected(), !sel],
        ['Join', 'Ctrl+J', () => a.joinSelected(), sel < 2],
        ['Link', '', () => a.links.linkSelected(), sel < 2],
        ['Union', '', () => a.booleanSelected('union'), sel < 2],
        ['Subtract', '', () => a.booleanSelected('subtract'), sel < 2],
        ['Intersect', '', () => a.booleanSelected('intersect'), sel < 2],
        ['Modifiers', '', () => ui.showModifiers(), !sel],
        ['Hide', 'H', () => { a.sm.selection.forEach((o) => (o.visible = false)); a.sm.deselectAll(); a.events.emit('scene'); a.viewport.requestRender(); }, !sel],
        [a.sm.isolated ? 'Show Others' : 'Isolate', 'Shift+H', () => a.isolate(a.sm.isolated ? [] : undefined), !sel && !a.sm.isolated, !!a.sm.isolated],
        ['Show All', 'Alt+H', () => a.showAll()],
        ['Apply Xform', '', () => a.applyTransforms(), !sel],
        ['Collection', 'M', (ev) => ui.showMoveToCollection(ev), !sel],
      ] },
      { group: '', items: [['Delete', 'X', () => a.deleteSelected(), !sel, false, 'danger'], ['Edit Mesh', 'Tab', () => a.setMode('edit'), !sel, false, 'primary']] },
    ];
  }

  render() {
    if (!this.bar) return;
    this.bar.innerHTML = '';
    for (const g of this._defs()) {
      const grp = el('div', { class: 'ab-group' });
      if (g.group) grp.append(el('span', { class: 'ab-label' }, g.group));
      for (const [label, key, fn, disabled, on, kind] of g.items) {
        const b = el('button', { class: `ab ${kind || ''}${on ? ' on' : ''}`, title: key ? `${label} (${key})` : label, 'aria-disabled': disabled ? 'true' : null }, label, key && !key.includes(' ') ? el('kbd', {}, key) : null);
        b.addEventListener('click', (ev) => { if (disabled) return; Promise.resolve(fn(ev)).catch((err) => this.app.toast(String(err.message || err), 'error')); });
        grp.append(b);
      }
      this.bar.append(grp);
    }
  }
}
