// LibraryPanel — drawer on the left of the viewport listing saved assets.
// Click a card to drop it where the camera aims, or drag it onto the exact spot.
import * as THREE from 'three';
import { el, section, row } from './dom.js';

export class LibraryPanel {
  constructor(app, ui) {
    this.app = app;
    this.ui = ui;
    this.lib = app.library;
    this.open = false;
    this.filter = '';
    this.category = 'All';
  }

  build() {
    this.root = el('div', { id: 'library', class: 'hidden' });
    document.getElementById('viewport').append(this.root);
    this.lib.on('change', () => this.render());
    this._wireDrop();
    this.render();
  }

  toggle(force) {
    this.open = force ?? !this.open;
    this.root.classList.toggle('hidden', !this.open);
    this.app.events.emit('library', this.open);
    if (this.open) this.lib.refresh().catch((e) => this.app.toast('Library: ' + e.message, 'error'));
  }

  render() {
    const a = this.app, lib = this.lib;
    const r = this.root;
    r.innerHTML = '';
    const head = el('div', { class: 'lib-head' },
      el('span', { class: 'lib-title' }, 'Library'),
      el('button', { class: 'ab', title: 'Refresh', onclick: () => lib.refresh() }, '⟳'),
      el('button', { class: 'ab', title: 'Open library folder', onclick: () => lib.openFolder() }, '📁'),
      el('button', { class: 'ab', title: 'Change library folder', onclick: () => this.chooseFolder() }, '⚙'),
      el('button', { class: 'ab', title: 'Close (L)', onclick: () => this.toggle(false) }, '✕'));
    const save = el('button', { class: 'ab primary lib-save', onclick: () => this.saveSelection(), disabled: !a.sm.selection.length }, '＋ Save Selection to Library');
    const search = el('input', { class: 'vf-input lib-search', placeholder: 'Search…', value: this.filter });
    search.addEventListener('input', () => { this.filter = search.value; this._renderGrid(grid); });
    search.addEventListener('keydown', (e) => e.stopPropagation());
    const cats = el('div', { class: 'lib-cats' });
    for (const c of ['All', ...lib.categories()]) {
      cats.append(el('button', { class: 'lib-cat' + (c === this.category ? ' on' : ''), onclick: () => { this.category = c; this.render(); } }, c));
    }
    const grid = el('div', { class: 'lib-grid' });
    r.append(head, save, search, cats, grid, el('div', { class: 'vf-hint lib-foot' }, `Click to place where you're looking · drag onto a surface · right-click for options`, el('br'), lib.dir || ''));
    this._renderGrid(grid);
    this._saveBtn = save;
  }

  syncSaveButton() { if (this._saveBtn) this._saveBtn.disabled = !this.app.sm.selection.length; }

  _renderGrid(grid) {
    grid.innerHTML = '';
    const q = this.filter.trim().toLowerCase();
    const items = this.lib.items.filter((i) => (this.category === 'All' || (i.category || 'General') === this.category)
      && (!q || i.name.toLowerCase().includes(q) || (i.category || '').toLowerCase().includes(q) || (i.tags || []).some((t) => t.toLowerCase().includes(q))));
    if (!items.length) {
      grid.append(el('div', { class: 'vf-hint', style: 'padding:12px;grid-column:1/-1' }, this.lib.items.length ? 'No matches.' : 'Your library is empty. Select an object and press "Save Selection to Library" (or right-click it).'));
      return;
    }
    for (const it of items) {
      const card = el('div', { class: 'lib-card', draggable: 'true', title: `${it.name}\n${it.category || 'General'} · ${it.tris.toLocaleString()} tris · ${it.objects} object(s)\n${(it.size || []).join(' × ')} m` },
        it.thumbnail ? el('img', { src: it.thumbnail, draggable: 'false' }) : el('div', { class: 'lib-noimg' }, '▣'),
        el('div', { class: 'lib-name' }, it.name),
        el('div', { class: 'lib-sub' }, `${it.tris.toLocaleString()} tris`));
      card.addEventListener('click', () => this.lib.insert(it.id).catch((e) => this.app.toast(e.message, 'error')));
      card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-vf-asset', it.id); e.dataTransfer.effectAllowed = 'copy'; });
      card.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); this._cardMenu(e, it); });
      grid.append(card);
    }
  }

  _cardMenu(e, it) {
    const a = this.app, lib = this.lib;
    this.ui._popup(e, [
      { label: 'Insert', action: () => lib.insert(it.id) },
      { label: 'Rename…', action: async () => { const n = await this.ui.prompt('Asset name', it.name); if (n) await lib.update(it.id, { name: n.trim() }); } },
      { label: 'Set Category…', action: async () => { const c = await this.ui.prompt('Category', it.category || 'General'); if (c) await lib.update(it.id, { category: c.trim() }); } },
      { label: 'Replace With Selection', disabled: !a.sm.selection.length, action: async () => {
        if (await this.ui.confirm(`Replace "${it.name}" with the ${a.sm.selection.length} selected object(s)?`)) { await lib.save(a.sm.selection, { name: it.name, category: it.category, overwrite: it.id }); a.toast(`Updated "${it.name}"`); }
      } },
      { separator: true },
      { label: 'Delete From Library', action: async () => { if (await this.ui.confirm(`Delete "${it.name}" from the library? Its files are removed from the library folder.`)) await lib.remove(it.id); } },
    ], it.name);
  }

  async saveSelection() {
    const a = this.app;
    const sel = [...a.sm.selection];
    if (!sel.length) { a.toast('Select the object(s) to save first', 'warn'); return; }
    const name = el('input', { class: 'vf-input', value: a.sm.active?.name || 'Asset' });
    const listId = 'lib-cat-list';
    const cat = el('input', { class: 'vf-input', value: this.category !== 'All' ? this.category : (this.lib.categories()[0] || 'General'), list: listId });
    const dl = el('datalist', { id: listId }, ...this.lib.categories().map((c) => el('option', { value: c })));
    const tags = el('input', { class: 'vf-input', placeholder: 'optional, comma separated' });
    const body = el('div', { style: 'min-width:380px' }, section(`Save ${sel.length} object(s) to library`, row('Name', name), row('Category', cat, dl), row('Tags', tags)),
      el('div', { class: 'vf-hint' }, 'Saved assets are available in every project. Multiple objects are kept together as one asset.'));
    const ok = await this.ui.dialog({ title: 'Save to Library', body, buttons: [{ label: 'Cancel', value: false }, { label: 'Save', value: true, primary: true }], onOpen: () => { name.focus(); name.select(); } });
    if (!ok) return;
    const existing = this.lib.find(name.value.trim());
    if (existing && !(await this.ui.confirm(`An asset called "${existing.name}" already exists. Replace it?`))) return;
    try {
      const meta = await this.lib.save(sel, { name: name.value.trim(), category: cat.value.trim() || 'General', tags: tags.value.split(',').map((t) => t.trim()).filter(Boolean), overwrite: existing?.id });
      a.toast(`Saved "${meta.name}" to the library`, 'ok');
      if (!this.open) this.toggle(true);
    } catch (e) { a.toast('Save failed: ' + e.message, 'error'); }
  }

  async chooseFolder() {
    const d = await this.app.native.folderDialog({ title: 'Choose library folder', defaultPath: this.lib.dir });
    if (d) { await this.lib.setDir(d); this.app.toast('Library folder: ' + d); }
  }

  _wireDrop() {
    const a = this.app;
    const dom = a.viewport.dom;
    dom.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('application/x-vf-asset')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    dom.addEventListener('drop', (e) => {
      const id = e.dataTransfer.getData('application/x-vf-asset');
      if (!id) return;
      e.preventDefault();
      const vp = a.viewport;
      vp.raycaster.setFromCamera(vp.ndc(e), vp.camera);
      const hit = vp.raycaster.intersectObjects(a.sm.objects.filter((o) => o.visible), false)[0];
      let p = hit?.point;
      if (!p) p = vp.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
      if (!p) p = a.library.defaultDropPoint();
      const g = a.settings.get('gridSize');
      if (e.ctrlKey) { p.x = Math.round(p.x / g) * g; p.z = Math.round(p.z / g) * g; }
      a.library.insert(id, { position: p.toArray() }).catch((err) => a.toast(err.message, 'error'));
    });
  }
}
