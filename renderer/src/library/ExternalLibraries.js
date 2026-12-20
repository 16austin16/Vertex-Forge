// ExternalLibraries — imported/shipped JSON catalogs shown as tabs in the Library drawer.
// kinds: "textures" (MATERIALS_SPEC section 4) and "props" (e.g. GTA V props placed as
// FiveM entity markers). Files live in the main process (native/externalLibraries.js).
// A virtual "folder" textures library is added when gtaTexturesFolder is set.
import { showRealModels, canShowModels } from '../fivem/realModels.js';
import { Events } from '../core/Events.js';
import { normaliseTexture, normaliseProp, searchEntries, categoryCounts, findEntry, UNCATEGORISED } from '../gta/catalogSearch.js';
import { GameTextures, registerGameTextureCommands, cleanError } from '../gta/GameTextures.js';
import { toGta } from '../fivem/coords.js';
import { OnlineTextures, registerOnlineTextureCommands } from './OnlineTextures.js';

export const FOLDER_LIB_ID = 'folder:exported-textures';

export class ExternalLibraries extends Events {
  constructor(app) {
    super();
    this.app = app;
    this.native = app.native?.extlib || null;
    this.libs = [];
    this.ready = null;
  }

  init() { if (!this.ready) this.ready = this.refresh(); return this.ready; }

  get(id) { return this.libs.find((l) => l.id === id) || null; }
  /** By id or (case-insensitive) name. */
  find(ref) {
    if (!ref) return null;
    const r = String(ref).toLowerCase();
    return this.get(ref) || this.libs.find((l) => l.name.toLowerCase() === r) || null;
  }
  ofKind(kind) { return this.libs.filter((l) => l.kind === kind && !l.error); }

  async refresh() {
    const s = this.app.settings;
    const libs = [];
    if (this.native) {
      let metas = [];
      try { metas = await this.native.list({ includeSamples: s.get('gtaUseSampleCatalog') !== false }); } catch (e) { console.error('[extlib]', e); }
      const hidden = new Set(s.get('extLibHidden') || []);
      metas = metas.filter((m) => !hidden.has(m.id));
      // a sample is only used while no real library of the same kind exists
      const realKinds = new Set(metas.filter((m) => !m.sample && !m.error).map((m) => m.kind));
      metas = metas.filter((m) => !m.sample || !realKinds.has(m.kind));
      for (const m of metas) {
        const lib = { ...m, entries: null };
        if (!m.error) {
          try {
            const { items } = await this.native.read(m.id);
            lib.entries = items.filter((x) => x && x.name).map((x) => (m.kind === 'props' ? normaliseProp(x, { library: m.id }) : normaliseTexture(x, { library: m.id, source: m.sample ? 'sample' : 'catalog' })));
          } catch (e) { lib.error = cleanError(e); }
        }
        libs.push(lib);
      }
    }
    const folder = s.get('gtaTexturesFolder');
    if (folder && this.app.native?.gtatex) {
      const lib = { id: FOLDER_LIB_ID, name: 'Exported textures', kind: 'textures', game: 'GTA V', source: 'folder', file: folder, removable: true, sample: false, categories: [], entries: [], count: 0 };
      try {
        const files = await this.app.native.gtatex.scanFolder(folder);
        const catalogEntries = libs.filter((l) => l.kind === 'textures' && l.entries).flatMap((l) => l.entries);
        const byName = new Map();
        for (const f of files) {
          const k = f.name.toLowerCase();
          let g = byName.get(k);
          if (!g) byName.set(k, (g = { name: f.name, w: f.w, h: f.h, fmt: f.fmt, alpha: f.alpha }));
          if (f.ext === 'png') { g.png = f.file; if (!g.w) { g.w = f.w; g.h = f.h; } if (g.alpha == null) g.alpha = f.alpha; }
          else { g.dds = f.file; g.w = f.w || g.w; g.h = f.h || g.h; g.fmt = f.fmt; }
        }
        lib.entries = [...byName.values()].map((g) => {
          const c = findEntry(catalogEntries, g.name);
          return normaliseTexture({ ...g, ytd: c?.ytd || null, category: c?.category || UNCATEGORISED, tags: c?.tags || [], alpha: g.alpha ?? c?.alpha ?? null }, { png: g.png || null, dds: g.dds || null, file: g.dds || g.png, library: FOLDER_LIB_ID, source: 'folder' });
        });
        lib.count = lib.entries.length;
      } catch (e) { lib.error = cleanError(e); }
      libs.unshift(lib);
    }
    for (const l of libs) if (l.entries) l.count = l.entries.length;
    this.libs = libs;
    this.emit('change');
    return libs;
  }

  search(id, opts) { return searchEntries(this.get(id)?.entries || [], opts); }
  categories(id, opts) { const l = this.get(id); return categoryCounts(l?.entries || [], l?.categories || [], opts); }

  async importDialog() {
    const p = (await this.app.native.openDialog({ title: 'Import library JSON', filters: [{ name: 'Library JSON', extensions: ['json'] }] }))?.[0];
    return p ? this.importFile(p) : null;
  }
  async importFile(p) {
    if (!this.native) throw new Error('Restart Vertex Forge to enable external libraries');
    let meta;
    try { meta = await this.native.import(p); } catch (e) { throw new Error(cleanError(e)); }
    const hidden = (this.app.settings.get('extLibHidden') || []).filter((x) => x !== meta.id);
    this.app.settings.set('extLibHidden', hidden);
    await this.refresh();
    return meta;
  }

  /** Remove a tab: deletes imported files; hides shipped ones; turns samples / folder off. */
  async remove(id) {
    const l = this.get(id);
    if (!l) return;
    const s = this.app.settings;
    if (l.source === 'imported') await this.native.remove(id);
    else if (l.source === 'folder') s.set('gtaTexturesFolder', null);
    else if (l.source === 'sample') s.set('gtaUseSampleCatalog', false);
    else s.set('extLibHidden', [...new Set([...(s.get('extLibHidden') || []), id])]);
    await this.refresh();
  }

  /** Restore hidden shipped libraries and samples. */
  async restoreDefaults() {
    this.app.settings.set('extLibHidden', []);
    this.app.settings.set('gtaUseSampleCatalog', true);
    await this.refresh();
  }

  // ---------------------------------------------------------------- props
  /** Ensure FiveM mode is on (asks when interactive). */
  async ensureFivem(interactive = true) {
    const a = this.app;
    if (a.settings.get('fivemMode')) return true;
    if (!interactive) return false;
    const ok = await a.ui.confirm('Placing GTA props creates FiveM entity markers. Turn on FiveM mode?');
    if (ok) a.settings.set('fivemMode', true);
    return !!ok;
  }

  /**
   * Place a prop as a FiveM entity marker.
   * @param prop  normalised prop entry (or a bare {name})
   * @param point app-space THREE.Vector3 / [x,y,z]; default: where the camera aims
   */
  async placeProp(prop, point = null, { interactive = true } = {}) {
    const a = this.app;
    if (!(await this.ensureFivem(interactive))) {
      if (!interactive) throw new Error('FiveM mode is off; enable it first (set_setting fivemMode=true)');
      return null;
    }
    const p = point ? (Array.isArray(point) ? point : [point.x, point.y, point.z]) : a.library?.defaultDropPoint?.().toArray?.() || [0, 0, 0];
    const params = { archetype: prop.name, position: toGta(p).map((v) => Math.round(v * 1000) / 1000), snap_to_ground: true };
    if (prop.size) params.size = Math.min(30, Math.max(0.1, Math.max(...prop.size)));
    if (a.mode === 'edit') a.setMode('object');
    const r = await a.commands.run('fivem_place_entity', params);
    const o = a.sm.resolve(r.id) || a.sm.active;
    if (o && canShowModels(a)) {
      const done = showRealModels(a, [o], { sitOnFloor: !!r.snapped?.object }).then(({ shown, failed }) => {
        if (shown.length) { if (a.sm.history.undoStack.at(-1)?.label === 'Place entity') a.sm.history.amend(); else a.commit('Show real model'); }
        if (failed.length) a.toast(`${failed[0][0]}: the model could not be shown, so a marker is used (${failed[0][1]})`, 'warn', 6000);
      });
      if (!interactive) await done;
    }
    return r;
  }
}

/** Create app.extLibs / app.gtaTextures (once) and register their MCP commands. */
export function ensureGameLibraries(app) {
  if (!app.extLibs) app.extLibs = new ExternalLibraries(app);
  if (!app.gtaTextures) app.gtaTextures = new GameTextures(app);
  if (!app.commands.map.has('gta_textures_status')) registerGameTextureCommands(app);
  if (!app.commands.map.has('external_libraries_list')) registerExternalLibraryCommands(app);
  if (!app.onlineTextures) app.onlineTextures = new OnlineTextures(app);
  if (!app.commands.map.has('online_textures_search')) registerOnlineTextureCommands(app);
  return { extLibs: app.extLibs, gtaTextures: app.gtaTextures, online: app.onlineTextures };
}

export function registerExternalLibraryCommands(app) {
  const R = (c) => app.commands.register(c);
  const libs = async () => { await app.extLibs.init(); return app.extLibs; };
  const meta = ({ entries, ...m }) => m;
  R({ name: 'external_libraries_list', description: 'List external libraries (Library drawer tabs): imported/shipped JSON catalogs of game textures or props.',
    params: {}, run: async () => (await libs()).libs.map(meta) });
  R({ name: 'external_library_search', description: 'Search an external library (id or name) by text/category. Returns entries (textures: no pixels; props: name, category, size).',
    params: { library: 'string', text: 'string?', category: 'string?', limit: 'number? (default 50)', offset: 'number?', includeMaps: 'bool?' },
    run: async (_a, p) => {
      const L = await libs();
      const lib = L.find(p.library);
      if (!lib) throw new Error(`Library "${p.library}" not found. Available: ${L.libs.map((l) => l.id).join(', ') || 'none'}`);
      const r = L.search(lib.id, { text: p.text, category: p.category, limit: p.limit ?? 50, offset: p.offset, includeMaps: p.includeMaps });
      return { library: lib.id, kind: lib.kind, total: r.total, offset: r.offset, items: r.items.map(({ _hay, _name, id, ...e }) => e) };
    } });
  R({ name: 'gta_prop_place', description: 'Place a GTA V prop (archetype name) as a FiveM entity marker. position = GTA coords [x,y,z] (Z-up); default = where the camera aims. Snaps to the ground. Needs FiveM mode.',
    params: { name: 'string', position: '[x,y,z]? GTA', library: 'string?' },
    run: async (a, p) => {
      const L = await libs();
      const pool = (p.library ? [L.find(p.library)].filter(Boolean) : L.ofKind('props')).flatMap((l) => l.entries || []);
      const prop = pool.find((x) => x._name === String(p.name).toLowerCase()) || { name: String(p.name), size: null };
      const appPoint = p.position ? [p.position[0], p.position[2], -p.position[1]] : null; // GTA -> app
      return L.placeProp(prop, appPoint, { interactive: false });
    } });
}
