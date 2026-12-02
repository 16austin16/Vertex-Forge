// LibraryPanel — drawer on the left of the viewport.
// Tabs: "My Assets" (saved meshes: click a card to drop it where the camera aims, or drag
// it onto the exact spot) plus one tab per external library (imported JSON catalogs):
//   textures — GTA V texture catalog; click applies to the selected object's material slot
//   props    — GTA V props; click/drag places a FiveM entity marker
import * as THREE from 'three';
import { el, section, row } from './dom.js';
import { ensureGameLibraries } from '../library/ExternalLibraries.js';
import { textureTarget, cleanError } from '../gta/GameTextures.js';

const PAGE = 120;
const ASSETS = 'assets';

/** Small concurrency-limited job queue (skips jobs whose card left the DOM). */
class JobQueue {
  constructor(max) { this.max = max; this.running = 0; this.q = []; }
  push(job) { this.q.push(job); this._pump(); }
  clear() { this.q.length = 0; }
  _pump() {
    while (this.running < this.max && this.q.length) {
      const job = this.q.shift();
      if (job.alive && !job.alive()) continue;
      this.running++;
      Promise.resolve().then(job.run).catch(() => {}).finally(() => { this.running--; this._pump(); });
    }
  }
}

export class LibraryPanel {
  constructor(app, ui) {
    this.app = app;
    this.ui = ui;
    this.lib = app.library;
    this.open = false;
    this.filter = '';
    this.category = 'All';
    this.tab = ASSETS;
    this.extState = {};                 // lib id -> {filter, category, includeMaps}
    this.fileQueue = new JobQueue(6);   // thumbnails read from disk
    this.toolQueue = new JobQueue(32);  // thumbnails via vf-gtatex (batched by GameTextures)
  }

  build() {
    const a = this.app;
    ({ extLibs: this.ext, gtaTextures: this.gt } = ensureGameLibraries(a));
    this.tab = a.settings.get('libraryTab') || ASSETS;
    this.root = el('div', { id: 'library', class: 'hidden' });
    document.getElementById('viewport').append(this.root);
    this.lib.on('change', () => { if (this.tab === ASSETS) this.render(); });
    this.ext.on('change', () => this.render());
    this.gt.on('change', () => { if (this._isTab('textures')) this.render(); });
    a.events.on('selection', () => this._syncTarget());
    a.events.on('mode', () => this._syncTarget());
    a.settings.on('change:fivemMode', () => { if (this._isTab('props')) this.render(); });
    this._wireDrop();
    this.render();
    Promise.all([this.ext.init(), this.gt.init()]).catch((e) => console.error('[library] external libraries:', e));
  }

  toggle(force) {
    this.open = force ?? !this.open;
    this.root.classList.toggle('hidden', !this.open);
    this.app.events.emit('library', this.open);
    if (this.open && this.tab === ASSETS) this.lib.refresh().catch((e) => this.app.toast('Library: ' + e.message, 'error'));
  }

  /** Open the drawer on a given tab ('assets' or an external library id). */
  showTab(id) {
    this.setTab(id);
    if (!this.open) this.toggle(true);
  }

  setTab(id) {
    this.tab = id;
    this.app.settings.set('libraryTab', id);
    this.render();
    if (id === ASSETS) this.lib.refresh().catch(() => {});
  }

  _isTab(kind) { const l = this.tab !== ASSETS && this.ext?.get(this.tab); return !!l && l.kind === kind; }

  render() {
    const r = this.root;
    if (!r) return;
    this._io?.disconnect(); this._pageIo?.disconnect();
    this.fileQueue.clear(); this.toolQueue.clear();
    r.innerHTML = '';
    const lib = this.tab !== ASSETS ? this.ext.get(this.tab) : null;
    if (this.tab !== ASSETS && !lib) this.tab = ASSETS;
    r.classList.toggle('lib-ext', !!lib);
    r.append(this._tabBar());
    if (!lib) this._renderAssets(r);
    else if (lib.kind === 'textures') this._renderTextures(r, lib);
    else if (lib.kind === 'props') this._renderProps(r, lib);
    else this._renderBroken(r, lib);
  }

  // ---------------------------------------------------------------- tab bar
  _tabBar() {
    const bar = el('div', { class: 'lib-tabs' });
    const tab = (id, label, title, extra = '') => {
      const b = el('button', { class: 'lib-tab' + (this.tab === id ? ' on' : '') + extra, title }, label);
      b.addEventListener('click', () => this.setTab(id));
      if (id !== ASSETS) b.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); this._tabMenu(e, id); });
      return b;
    };
    bar.append(tab(ASSETS, 'My Assets', 'Your saved assets'));
    for (const l of this.ext.libs) {
      const icon = l.kind === 'props' ? '▣ ' : l.kind === 'textures' ? '▦ ' : '⚠ ';
      const label = el('span', {}, icon + l.name, l.sample ? el('span', { class: 'lib-tab-badge' }, 'sample') : null);
      bar.append(tab(l.id, label, `${l.name}\n${l.kind || 'invalid'} · ${(l.count || 0).toLocaleString()} entries · ${l.source}${l.error ? '\n' + l.error : ''}\nRight-click for options`, l.error ? ' bad' : ''));
    }
    bar.append(el('button', { class: 'lib-tab lib-tab-add', title: 'Import a library JSON (textures or props catalog)', onclick: () => this.importLibrary() }, '＋ Import library JSON…'));
    return bar;
  }

  _tabMenu(e, id) {
    const l = this.ext.get(id);
    if (!l) return;
    const removeLabel = l.source === 'imported' ? 'Remove Library' : l.source === 'folder' ? 'Stop Using Exported Textures Folder' : l.source === 'sample' ? 'Hide Sample Catalog' : 'Hide Library';
    this.ui._popup(e, [
      { label: 'Refresh', action: () => this.ext.refresh() },
      { label: 'Show File', disabled: !l.file, action: () => this.app.native.openPath(l.file.replace(/[\\/][^\\/]*\.json$/i, '')) },
      { separator: true },
      { label: removeLabel, action: async () => {
        const msg = l.source === 'imported' ? `Remove the library "${l.name}"? Its imported copy is deleted (the original file is untouched).` : `${removeLabel}? You can bring it back from the ⋯ menu (Restore Hidden Libraries).`;
        if (await this.ui.confirm(msg)) { await this.ext.remove(id); if (this.tab === id) this.setTab(ASSETS); }
      } },
    ], l.name);
  }

  async importLibrary() {
    try {
      const m = await this.ext.importDialog();
      if (!m) return;
      this.app.toast(`Imported library "${m.name}" (${(m.count || 0).toLocaleString()} ${m.kind})`, 'ok');
      this.showTab(m.id);
    } catch (e) { this.app.toast('Import failed: ' + cleanError(e), 'error', 7000); }
  }

  _head(title, extra = []) {
    return el('div', { class: 'lib-head' },
      el('span', { class: 'lib-title', title }, title), ...extra,
      el('button', { class: 'ab', title: 'Close (L)', onclick: () => this.toggle(false) }, '✕'));
  }

  _search(st, onChange, placeholder = 'Search…') {
    const search = el('input', { class: 'vf-input lib-search', placeholder, value: st.filter || '' });
    let t = null;
    search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { st.filter = search.value; onChange(); }, 120); });
    search.addEventListener('keydown', (e) => e.stopPropagation());
    return search;
  }

  _chips(cats, st, total, onChange) {
    const wrap = el('div', { class: 'lib-cats' });
    const chip = (name, count) => {
      const b = el('button', { class: 'lib-cat' + ((st.category || 'All') === name ? ' on' : '') }, name, el('span', { class: 'lib-cat-n' }, count.toLocaleString()));
      b.addEventListener('click', () => { st.category = name; wrap.querySelectorAll('.lib-cat').forEach((n) => n.classList.toggle('on', n === b)); onChange(); });
      return b;
    };
    wrap.append(chip('All', total));
    for (const c of cats) wrap.append(chip(c.name, c.count));
    return wrap;
  }

  _state(id) { return (this.extState[id] ||= { filter: '', category: 'All', includeMaps: false }); }

  /** Paged grid: renders PAGE cards, then more as the sentinel scrolls into view. */
  _pagedGrid(grid, items, makeCard, emptyText) {
    grid.innerHTML = '';
    this._pageIo?.disconnect();
    if (!items.length) { grid.append(el('div', { class: 'vf-hint', style: 'padding:12px;grid-column:1/-1' }, emptyText)); return; }
    let shown = 0;
    const sentinel = el('div', { class: 'lib-more' });
    const more = () => {
      const next = items.slice(shown, shown + PAGE);
      shown += next.length;
      for (const it of next) grid.insertBefore(makeCard(it), sentinel);
      sentinel.textContent = shown < items.length ? `Showing ${shown.toLocaleString()} of ${items.length.toLocaleString()}…` : '';
      if (shown >= items.length) this._pageIo?.disconnect();
    };
    grid.append(sentinel);
    more();
    this._pageIo = new IntersectionObserver((ents) => { if (ents.some((e) => e.isIntersecting)) more(); }, { root: grid, rootMargin: '300px' });
    this._pageIo.observe(sentinel);
  }

  // ---------------------------------------------------------------- My Assets (unchanged behaviour)
  _renderAssets(r) {
    const a = this.app, lib = this.lib;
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

  syncSaveButton() { if (this._saveBtn && this._saveBtn.isConnected) this._saveBtn.disabled = !this.app.sm.selection.length; }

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
      if (this.tab !== ASSETS) this.setTab(ASSETS);
      if (!this.open) this.toggle(true);
    } catch (e) { a.toast('Save failed: ' + e.message, 'error'); }
  }

  async chooseFolder() {
    const d = await this.app.native.folderDialog({ title: 'Choose library folder', defaultPath: this.lib.dir });
    if (d) { await this.lib.setDir(d); this.app.toast('Library folder: ' + d); }
  }

  // ---------------------------------------------------------------- textures tab
  _renderTextures(r, lib) {
    const a = this.app, gt = this.gt;
    const st = this._state(lib.id);
    const s = gt.status();
    const isFolder = lib.source === 'folder';
    const run = (fn, okMsg) => async () => {
      try { const res = await fn(); if (okMsg && res) a.toast(typeof okMsg === 'function' ? okMsg(res) : okMsg, 'ok'); } catch (e) { a.toast(cleanError(e), 'error', 7000); }
    };
    const linkGame = run(() => gt.linkGameFolder(), (st2) => 'GTA V folder linked' + (st2.toolReady ? '' : ' (texture tool not ready yet)'));
    const useFolder = run(async () => { const d = await gt.linkTexturesFolder(); if (d) this.setTab('folder:exported-textures'); return d; }, (d) => 'Using exported textures from ' + d);
    const autoDetect = run(async () => { const f = await gt.autoDetectGame(); if (!f) a.toast('GTA V was not found in the usual Steam / Epic / Rockstar locations. Use "Link game folder…".', 'warn', 6000); return f; }, (f) => 'Found GTA V: ' + f);
    const locateTool = run(() => gt.chooseTool(), () => (gt.toolOk ? 'Texture tool ready' : 'Tool set: ' + (gt.check?.error || '')));
    const refresh = run(async () => { await gt.recheck(); await this.ext.refresh(); });
    const more = (e) => this.ui._popup(e, [
      { label: 'Auto-detect GTA V Folder', action: autoDetect },
      { label: 'Locate vf-gtatex.exe…', action: locateTool },
      { label: 'Build Catalog From Game Files', disabled: !gt.toolOk, action: run(async () => {
        if (!(await this.ui.confirm('Index every texture dictionary in your GTA V folder? This can take several minutes; the result is added as a new library tab.'))) return null;
        a.toast('Indexing GTA V textures… this can take several minutes', 'info', 8000);
        const m = await gt.buildCatalog(); this.showTab(m.id); return m;
      }, (m) => `Catalog built: ${m.count.toLocaleString()} textures`) },
      { separator: true },
      { label: 'Clear Texture Cache', disabled: !s.native, action: run(() => gt.clearCache(), 'Texture cache cleared') },
      { label: 'Restore Hidden Libraries', action: run(() => this.ext.restoreDefaults()) },
    ], 'Game textures');

    r.append(this._head(lib.name + (lib.sample ? ' (sample)' : ''), [
      el('button', { class: 'ab', title: 'Refresh (re-check tool, reload catalogs)', onclick: refresh }, '⟳'),
      el('button', { class: 'ab', title: 'More', onclick: more }, '⋯'),
    ]));

    // status
    const dot = (ok) => el('span', { class: 'gtx-dot' + (ok ? ' ok' : ok === null ? '' : ' bad') });
    const lines = el('div', { class: 'gtx-status' });
    if (isFolder) lines.append(el('div', {}, dot(lib.count > 0), `Folder: ${lib.count.toLocaleString()} textures`, el('div', { class: 'gtx-path' }, lib.file || '')));
    else lines.append(el('div', {}, dot(!lib.sample), lib.sample ? `Sample catalog · ${lib.count} entries` : `Catalog · ${lib.count.toLocaleString()} textures`));
    lines.append(el('div', {}, dot(s.tool ? (s.toolReady ? true : null) : false), s.tool ? `Tool OK${s.toolVersion ? ' · v' + s.toolVersion : ''}` : 'Tool missing (vf-gtatex.exe)'));
    lines.append(el('div', {}, dot(s.gameValid), s.gameDir ? 'Game folder' : 'Game folder not linked', s.gameDir ? el('div', { class: 'gtx-path' }, s.gameDir) : null));
    r.append(lines, el('div', { class: 'gtx-btns' },
      el('button', { class: 'ab', title: 'Pick your GTA V install folder (contains GTA5.exe)', onclick: linkGame }, 'Link game folder…'),
      el('button', { class: 'ab', title: 'Use PNG/DDS textures you exported yourself with CodeWalker', onclick: useFolder }, 'Use exported textures folder…'),
      el('button', { class: 'ab', title: 'Refresh', onclick: refresh }, 'Refresh')));

    // what is missing, with fixes
    const notes = [];
    const note = (kind, text, ...btns) => notes.push(el('div', { class: 'gtx-notice ' + kind }, el('div', {}, text), btns.length ? el('div', { class: 'gtx-btns' }, ...btns) : null));
    const b = (label, fn, primary) => el('button', { class: 'ab' + (primary ? ' primary' : ''), onclick: fn }, label);
    if (!s.native) note('bad', 'Game texture support needs a full restart of Vertex Forge (the preload script changed).');
    else if (isFolder) {
      if (lib.error) note('bad', 'Could not read the folder: ' + lib.error, b('Choose another folder…', useFolder, true));
      else if (!lib.count) note('warn', 'No PNG or DDS files found in this folder (sub-folders are included). Export textures from CodeWalker\'s RPF Explorer first.', b('Choose another folder…', useFolder, true));
    } else {
      if (lib.sample) note('warn', 'Sample catalog: about 40 made-up entries to try the browser. The real catalog (data/gta_texture_catalog.json) arrives with the gta-textures branch, or import one.', b('Import library JSON…', () => this.importLibrary()), b('Hide sample', () => this.ext.remove(lib.id)));
      if (!s.tool) note('bad', 'The helper tool vf-gtatex.exe is missing, so textures cannot be read from the game. Thumbnails are replaced by name cards. Build it from the gta-textures branch (tools/gta-textures), or export textures with CodeWalker and use that folder.', b('Locate tool…', locateTool), b('Use exported textures folder…', useFolder, true));
      else if (!s.gameDir || !s.gameValid) note('warn', 'Link your GTA V folder so textures can be loaded.', b('Auto-detect', autoDetect, true), b('Link game folder…', linkGame));
      else if (!s.toolReady) note('bad', 'Texture tool problem: ' + (s.error || 'unknown error'), b('Retry', refresh, true), b('Locate tool…', locateTool));
    }
    if (notes.length) r.append(el('div', { class: 'gtx-notices' }, ...notes));

    // target + options
    this._targetEl = el('div', { class: 'gtx-target' });
    const embed = el('input', { type: 'checkbox', checked: !!a.settings.get('gtaEmbedDefault') });
    embed.addEventListener('change', () => a.settings.set('gtaEmbedDefault', embed.checked));
    const maps = el('input', { type: 'checkbox', checked: !!st.includeMaps });
    maps.addEventListener('change', () => { st.includeMaps = maps.checked; this.render(); });
    r.append(this._targetEl, el('div', { class: 'gtx-opts' },
      el('label', { title: 'On export, embed a copy of the original DDS instead of referencing the vanilla texture' }, embed, ' Embed copy on export'),
      el('label', { title: 'Also list normal / specular / height maps' }, maps, ' Show normal/spec maps')));
    this._syncTarget();

    const grid = el('div', { class: 'lib-grid gtx-grid' });
    const update = () => {
      const res = this.ext.search(lib.id, { text: st.filter, category: st.category, includeMaps: st.includeMaps, limit: Infinity });
      this._textureGrid(grid, res.items, lib);
    };
    const cats = this.ext.categories(lib.id, { includeMaps: st.includeMaps });
    const total = cats.reduce((n, c) => n + c.count, 0);
    if (st.category !== 'All' && !cats.some((c) => c.name === st.category)) st.category = 'All';
    r.append(this._search(st, update, 'Search name, tag or ytd…'), this._chips(cats, st, total, update), grid,
      el('div', { class: 'vf-hint lib-foot' }, 'Click to apply to the selected object\'s current material slot · right-click for options'));
    update();
  }

  _syncTarget() {
    const t = this._targetEl;
    if (!t || !t.isConnected) return;
    const o = textureTarget(this.app);
    const slot = this.app.ui?.currentMaterialSlot ?? 0;
    t.textContent = o ? `Applies to: ${o.name} · slot ${slot}` : 'Select an object to apply textures';
    t.classList.toggle('none', !o);
  }

  _textureGrid(grid, items, lib) {
    const gt = this.gt;
    this._io?.disconnect();
    this.fileQueue.clear(); this.toolQueue.clear();
    this._io = new IntersectionObserver((ents) => {
      for (const en of ents) {
        if (!en.isIntersecting) continue;
        const card = en.target;
        this._io.unobserve(card);
        const e = card._entry;
        const q = e.png || e.dds ? this.fileQueue : this.toolQueue;
        q.push({ alive: () => card.isConnected, run: async () => {
          try {
            const url = await gt.thumbnail(e);
            const box = card.querySelector('.gtx-thumb');
            if (box) { box.innerHTML = ''; box.append(el('img', { src: url, draggable: 'false' })); box.classList.add('loaded'); }
          } catch (err) {
            card.querySelector('.gtx-thumb')?.classList.add('failed');
            card.title += '\nPreview failed: ' + cleanError(err);
          }
        } });
      }
    }, { root: grid, rootMargin: '200px' });
    const empty = lib.count ? 'No matches.' : 'This library is empty.';
    this._pagedGrid(grid, items, (e) => this._textureCard(e), empty);
  }

  _textureCard(e) {
    const gt = this.gt;
    const dims = e.w && e.h ? `${e.w}×${e.h}` : '';
    const badge = [dims, e.fmt].filter(Boolean).join(' · ');
    const can = gt.canPreview(e);
    const thumb = el('div', { class: 'gtx-thumb' + (can ? ' loading' : ' namecard') },
      el('span', { class: 'gtx-thumb-name' }, e.name), badge ? el('span', { class: 'gtx-badge' }, badge) : null);
    const card = el('div', { class: 'lib-card gtx-card', title: `${e.name}\n${e.category}${badge ? ' · ' + badge : ''}${e.alpha ? ' · alpha' : ''}\n${e.ytd || e.file || ''}${e.tags.length ? '\nTags: ' + e.tags.join(', ') : ''}` },
      thumb, el('div', { class: 'lib-name' }, e.name), el('div', { class: 'lib-sub' }, e.category));
    card._entry = e;
    card.addEventListener('click', () => this.applyTexture(e));
    card.addEventListener('contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); this._textureMenu(ev, e); });
    if (can) this._io.observe(card);
    return card;
  }

  _textureMenu(ev, e) {
    const copy = (s) => navigator.clipboard.writeText(s).then(() => this.app.toast('Copied ' + s));
    this.ui._popup(ev, [
      { label: 'Apply (embed copy)', action: () => this.applyTexture(e, { embed: true }) },
      { label: 'Apply (reference vanilla, no copy)', disabled: !e.ytd, action: () => this.applyTexture(e, { embed: false }) },
      { separator: true },
      { label: 'Copy Name', action: () => copy(e.name) },
      { label: 'Copy YTD Path', disabled: !e.ytd, action: () => copy(e.ytd) },
    ], e.name);
  }

  async applyTexture(e, { embed } = {}) {
    const a = this.app, gt = this.gt;
    const obj = textureTarget(a);
    if (!obj) { a.toast('Select an object to apply the texture to', 'warn'); return; }
    if (!gt.canPreview(e)) { a.toast(gt.whyNoPreview(e), 'warn', 7000); return; }
    const slot = a.ui?.currentMaterialSlot ?? 0;
    // without a ytd (folder textures not in any catalog) the texture can only be embedded
    const emb = embed ?? (!e.ytd || !!a.settings.get('gtaEmbedDefault'));
    a.status?.(`Loading ${e.name}…`);
    try {
      const r = await gt.apply(obj, e, { slot, embed: emb });
      a.toast(`Applied ${e.name} to ${r.object} (slot ${slot}${emb ? ', embedded' : ', vanilla reference'})`, 'ok');
    } catch (err) { a.toast(`Could not apply ${e.name}: ${cleanError(err)}`, 'error', 7000); }
    finally { a.status?.(''); }
  }

  // ---------------------------------------------------------------- props tab
  _renderProps(r, lib) {
    const a = this.app;
    const st = this._state(lib.id);
    r.append(this._head(lib.name + (lib.sample ? ' (sample)' : ''), [
      el('button', { class: 'ab', title: 'Refresh', onclick: () => this.ext.refresh() }, '⟳'),
    ]));
    const notes = [];
    if (!a.settings.get('fivemMode')) notes.push(el('div', { class: 'gtx-notice warn' }, el('div', {}, 'Props are placed as FiveM entity markers, which needs FiveM mode.'),
      el('div', { class: 'gtx-btns' }, el('button', { class: 'ab primary', onclick: () => a.settings.set('fivemMode', true) }, 'Turn on FiveM mode'))));
    if (lib.sample) notes.push(el('div', { class: 'gtx-notice warn' }, el('div', {}, 'Sample prop catalog: a short list of vanilla props with approximate sizes. Import a full props JSON for the complete list.'),
      el('div', { class: 'gtx-btns' }, el('button', { class: 'ab', onclick: () => this.importLibrary() }, 'Import library JSON…'), el('button', { class: 'ab', onclick: () => this.ext.remove(lib.id) }, 'Hide sample'))));
    if (notes.length) r.append(el('div', { class: 'gtx-notices' }, ...notes));
    const grid = el('div', { class: 'lib-grid gtp-grid' });
    const update = () => {
      const res = this.ext.search(lib.id, { text: st.filter, category: st.category, limit: Infinity });
      this._pagedGrid(grid, res.items, (p) => this._propCard(p, lib), lib.count ? 'No matches.' : 'This library is empty.');
    };
    const cats = this.ext.categories(lib.id);
    if (st.category !== 'All' && !cats.some((c) => c.name === st.category)) st.category = 'All';
    r.append(this._search(st, update, 'Search props…'), this._chips(cats, st, lib.count, update), grid,
      el('div', { class: 'vf-hint lib-foot' }, 'Click to place where you\'re looking · drag onto a surface · placed as FiveM entity markers'));
    update();
  }

  _propCard(p, lib) {
    const size = p.size ? p.size.map((v) => (v >= 10 ? v.toFixed(0) : v.toFixed(1))).join('×') + ' m' : '';
    const card = el('div', { class: 'lib-card gtp-card', draggable: 'true', title: `${p.name}\n${p.category}${size ? ' · ' + size : ''}${p.ytyp ? '\n' + p.ytyp : ''}${p.tags.length ? '\nTags: ' + p.tags.join(', ') : ''}` },
      el('div', { class: 'gtp-icon' }, '▣'),
      el('div', { class: 'gtp-text' }, el('div', { class: 'lib-name' }, p.name), el('div', { class: 'lib-sub' }, [p.category, size].filter(Boolean).join(' · '))));
    card.addEventListener('click', () => this.placeProp(p));
    card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-vf-prop', JSON.stringify({ lib: lib.id, name: p.name })); e.dataTransfer.effectAllowed = 'copy'; });
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      this.ui._popup(e, [
        { label: 'Place Where Looking', action: () => this.placeProp(p) },
        { label: 'Copy Name', action: () => navigator.clipboard.writeText(p.name).then(() => this.app.toast('Copied ' + p.name)) },
      ], p.name);
    });
    return card;
  }

  async placeProp(p, point = null) {
    try {
      const r = await this.ext.placeProp(p, point);
      if (r) this.app.toast(`Placed ${p.name}${r.snapped === 'no surface below' ? ' (no surface below; left at aim point)' : ''}`, 'ok');
    } catch (e) { this.app.toast(`Could not place ${p.name}: ${cleanError(e)}`, 'error', 7000); }
  }

  _renderBroken(r, lib) {
    r.append(this._head(lib.name), el('div', { class: 'gtx-notices' }, el('div', { class: 'gtx-notice bad' },
      el('div', {}, `This library could not be loaded: ${lib.error || 'unknown format'}`),
      el('div', { class: 'gtx-btns' }, el('button', { class: 'ab', onclick: () => this.ext.remove(lib.id).then(() => this.setTab(ASSETS)) }, lib.source === 'imported' ? 'Remove library' : 'Hide library')))));
  }

  // ---------------------------------------------------------------- drag & drop onto the viewport
  _wireDrop() {
    const a = this.app;
    const dom = a.viewport.dom;
    const accepts = (e) => e.dataTransfer.types.includes('application/x-vf-asset') || e.dataTransfer.types.includes('application/x-vf-prop');
    dom.addEventListener('dragover', (e) => { if (accepts(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    dom.addEventListener('drop', (e) => {
      const id = e.dataTransfer.getData('application/x-vf-asset');
      const prop = e.dataTransfer.getData('application/x-vf-prop');
      if (!id && !prop) return;
      e.preventDefault();
      const vp = a.viewport;
      vp.raycaster.setFromCamera(vp.ndc(e), vp.camera);
      const hit = vp.raycaster.intersectObjects(a.sm.objects.filter((o) => o.visible), false)[0];
      let p = hit?.point;
      if (!p) p = vp.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
      if (!p) p = a.library.defaultDropPoint();
      const g = a.settings.get('gridSize');
      if (e.ctrlKey) { p.x = Math.round(p.x / g) * g; p.z = Math.round(p.z / g) * g; }
      if (id) { a.library.insert(id, { position: p.toArray() }).catch((err) => a.toast(err.message, 'error')); return; }
      try {
        const { lib, name } = JSON.parse(prop);
        const entry = this.ext.get(lib)?.entries?.find((x) => x.name === name) || { name, size: null };
        this.placeProp(entry, p);
      } catch (err) { a.toast('Drop failed: ' + err.message, 'error'); }
    });
  }
}
