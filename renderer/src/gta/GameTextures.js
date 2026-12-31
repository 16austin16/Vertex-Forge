// GameTextures — GTA V texture access for the renderer.
// Pixels come from one of two backends:
//   tool   : vf-gtatex.exe reads the linked game folder (settings gtaDir, gtaToolPath);
//            exports are cached on disk by the main process (native/gtaTextures.js).
//   folder : a folder of PNG/DDS files the user exported with CodeWalker
//            (setting gtaTexturesFolder); no tool needed. Shown as its own library tab.
// Texture metadata (names, categories) comes from the texture libraries in
// app.extLibs (see library/ExternalLibraries.js). Spec: docs/MATERIALS_SPEC.md section 4.
import { Events } from '../core/Events.js';
import { searchEntries, categoryCounts, findEntry, catalogFromIndex, indexMaps, mapsOf } from './catalogSearch.js';
import { decodeDDS, rgbaToPngDataURL } from './ddsDecode.js';

const THUMB_SIZE = 160;

class LRU {
  constructor(max) { this.max = max; this.map = new Map(); }
  get(k) { const v = this.map.get(k); if (v !== undefined) { this.map.delete(k); this.map.set(k, v); } return v; }
  set(k, v) { this.map.delete(k); this.map.set(k, v); while (this.map.size > this.max) this.map.delete(this.map.keys().next().value); return v; }
  has(k) { return this.map.has(k); }
  clear() { this.map.clear(); }
  get size() { return this.map.size; }
}

/** Strip Electron's "Error invoking remote method 'x': Error: " prefix. */
export function cleanError(e) {
  return String(e?.message || e).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
}

function b64ToBytes(b64) {
  const s = atob(b64);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

export class GameTextures extends Events {
  constructor(app) {
    super();
    this.app = app;
    this.native = app.native?.gtatex || null;
    this.defaults = null;
    this.check = null;            // last gtatex:check result
    this.previews = new LRU(48);  // id -> {dataURL, hasAlpha, w, h}
    this.thumbs = new LRU(1500);  // id -> dataURL
    this._pending = new Map();    // id -> {entry, resolve, reject}
    this._flushTimer = null;
    this._flushing = false;
    this._inflight = new Map();   // id -> promise (previews)
    this.ready = null;
  }

  get settings() { return this.app.settings; }
  get gameDir() { return this.settings.get('gtaDir') || null; }
  get toolPath() { return this.settings.get('gtaToolPath') || this.defaults?.toolPath || null; }
  get toolOk() { return !!this.check?.ok; }
  get libs() { return this.app.extLibs || null; }

  init() {
    if (!this.ready) this.ready = this._init();
    return this.ready;
  }

  async _init() {
    try { await this.libs?.init(); } catch (e) { console.warn('[gtatex] libraries', e); }
    if (!this.native) { this.emit('change'); return this.status(); }
    try { this.defaults = await this.native.defaults(); } catch (e) { console.warn('[gtatex]', e); }
    await this.recheck();
    return this.status();
  }

  async recheck() {
    if (!this.native) return null;
    try { this.check = await this.native.check(this.gameDir, this.toolPath); } catch (e) { this.check = { ok: false, toolFound: false, error: cleanError(e) }; }
    this.emit('change');
    return this.check;
  }

  /** {catalog, count, sample, tool, toolPath, toolVersion, gameDir, gameValid, folder, folderCount, ok, error, native} */
  status() {
    const libs = this.libs?.libs?.filter((l) => l.kind === 'textures' && !l.error) || [];
    const real = libs.filter((l) => !l.sample && l.source !== 'folder');
    const sample = libs.filter((l) => l.sample);
    const folder = libs.find((l) => l.source === 'folder');
    const c = this.check || {};
    const tool = !!c.toolFound;
    return {
      native: !!this.native,
      catalog: real.length > 0 || sample.length > 0,
      sample: !real.length && sample.length > 0,
      count: (real.length ? real : sample).reduce((n, l) => n + (l.count || 0), 0),
      tool, toolPath: c.toolPath || this.toolPath, toolVersion: c.version || null,
      gameDir: this.gameDir, gameValid: !!c.gameValid,
      folder: this.settings.get('gtaTexturesFolder') || null, folderCount: folder?.count || 0,
      ok: !!c.ok || !!folder?.count,
      toolReady: !!c.ok,
      error: this.native ? (c.ok ? null : c.error || null) : 'Restart Vertex Forge to enable game textures (preload changed).',
    };
  }

  // ---------------------------------------------------------------- search
  /** All texture entries across texture libraries (folder library first). */
  entries() {
    const libs = (this.libs?.libs || []).filter((l) => l.kind === 'textures' && l.entries);
    libs.sort((a, b) => (b.source === 'folder') - (a.source === 'folder'));
    return libs.flatMap((l) => l.entries);
  }
  search(opts = {}) {
    const src = opts.library ? (this.libs?.get(opts.library)?.entries || []) : this.entries();
    return searchEntries(src, opts);
  }
  categories(opts = {}) {
    const lib = opts.library ? this.libs?.get(opts.library) : null;
    const order = lib ? lib.categories : [...new Set((this.libs?.libs || []).filter((l) => l.kind === 'textures').flatMap((l) => l.categories || []))];
    return categoryCounts(lib ? lib.entries || [] : this.entries(), order, opts);
  }
  /** Maps of a texture by kind ({ normal, spec, … }: entries), from every texture library. */
  mapsOf(e) {
    const lists = (this.libs?.libs || []).filter((l) => l.kind === 'textures' && l.entries).map((l) => l.entries);
    const c = this._maps;
    if (!c || c.lists.length !== lists.length || c.lists.some((l, i) => l !== lists[i] || c.sizes[i] !== l.length)) this._maps = { lists, sizes: lists.map((l) => l.length), index: indexMaps(this.entries()), cache: new Map() };
    const k = this._maps.cache;
    if (!k.has(e.id)) k.set(e.id, mapsOf(this._maps.index, e));
    return k.get(e.id);
  }
  find(name, ytd) { return findEntry(this.entries(), name, ytd); }

  // ---------------------------------------------------------------- pixels
  /** Can we get pixels for this entry without user action? */
  canPreview(e) { return !!(e && (e.png || e.dds || (e.ytd && this.toolOk))); }
  whyNoPreview(e) {
    if (this.canPreview(e)) return null;
    if (!this.native) return 'Restart Vertex Forge to enable game textures.';
    if (!e?.ytd) return 'This entry has no texture dictionary (ytd) path.';
    if (!this.check?.toolFound) return 'The helper tool vf-gtatex.exe is missing, so game textures cannot be read. Link a folder of exported textures instead, or install the tool.';
    if (!this.gameDir) return 'Link your GTA V folder to load textures.';
    return this.check?.error || 'The texture tool is not ready.';
  }

  /** Full-size preview: {dataURL (PNG), hasAlpha, w, h}. */
  async previewInfo(e) {
    const hit = this.previews.get(e.id);
    if (hit) return hit;
    if (this._inflight.has(e.id)) return this._inflight.get(e.id);
    const p = (async () => {
      let info;
      if (e.png) {
        const b64 = await this.app.native.readFile(e.png, 'base64');
        info = { dataURL: 'data:image/png;base64,' + b64, hasAlpha: e.alpha ?? null, w: e.w, h: e.h };
      } else if (e.dds) {
        const d = decodeDDS(b64ToBytes(await this.app.native.readFile(e.dds, 'base64')));
        info = { dataURL: rgbaToPngDataURL(d.data, d.width, d.height), hasAlpha: d.hasAlpha, w: d.width, h: d.height };
      } else if (e.ytd && this.toolOk) {
        const r = await this._queueExport(e);
        const b64 = await this.app.native.readFile(r.file, 'base64');
        info = { dataURL: 'data:image/png;base64,' + b64, hasAlpha: r.alpha ?? e.alpha ?? null, w: r.w || e.w, h: r.h || e.h };
      } else throw new Error(this.whyNoPreview(e));
      return this.previews.set(e.id, info);
    })();
    this._inflight.set(e.id, p);
    try { return await p; } finally { this._inflight.delete(e.id); }
  }

  /** PNG data URL of the full texture. */
  async preview(e) { return (await this.previewInfo(e)).dataURL; }

  /** Small thumbnail data URL (webp) for the grid. */
  async thumbnail(e) {
    const hit = this.thumbs.get(e.id);
    if (hit) return hit;
    let url;
    if (e.dds && !e.png) {
      const d = decodeDDS(b64ToBytes(await this.app.native.readFile(e.dds, 'base64')));
      url = rgbaToPngDataURL(d.data, d.width, d.height, { maxSize: THUMB_SIZE, type: 'image/webp', quality: 0.85 });
    } else {
      const full = await this.preview(e);
      url = await downscale(full, THUMB_SIZE);
    }
    return this.thumbs.set(e.id, url);
  }

  /** Original DDS bytes (for export embedding). Throws if unavailable. */
  async ddsFor({ ytd, name }) {
    const cands = this.entries().filter((x) => x._name === String(name).toLowerCase());
    const sameYtd = (x) => !ytd || !x.ytd || x.ytd.toLowerCase().replace(/\\/g, '/') === String(ytd).toLowerCase().replace(/\\/g, '/');
    const local = cands.find((x) => x.dds && sameYtd(x));
    if (local) return b64ToBytes(await this.app.native.readFile(local.dds, 'base64'));
    const y = ytd || cands.find((x) => x.ytd)?.ytd;
    if (!y) throw new Error(`No DDS available for "${name}": unknown texture dictionary`);
    if (!this.native) throw new Error('Game texture support is not loaded (restart the app)');
    if (!this.toolOk) throw new Error(`Cannot embed "${name}": ${this.check?.error || 'the texture tool is not ready'}`);
    try {
      const r = await this.native.export(this.gameDir, this.toolPath, { ytd: y, name, format: 'dds' });
      return b64ToBytes(await this.app.native.readFile(r.file, 'base64'));
    } catch (err) { throw new Error(cleanError(err)); }
  }

  _queueExport(e) {
    const ex = this._pending.get(e.id);
    if (ex) return ex.promise;
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    this._pending.set(e.id, { entry: e, resolve, reject, promise });
    if (!this._flushTimer && !this._flushing) this._flushTimer = setTimeout(() => this._flush(), 40);
    return promise;
  }

  async _flush() {
    this._flushTimer = null;
    if (this._flushing) return;
    this._flushing = true;
    try {
      while (this._pending.size) {
        const batch = [...this._pending.values()].slice(0, 32);
        for (const b of batch) this._pending.delete(b.entry.id);
        try {
          if (batch.length === 1) {
            const e = batch[0].entry;
            batch[0].resolve(await this.native.export(this.gameDir, this.toolPath, { ytd: e.ytd, name: e.name, format: 'png' }));
            continue;
          }
          const r = await this.native.exportBatch(this.gameDir, this.toolPath, batch.map((b) => ({ ytd: b.entry.ytd, name: b.entry.name })), 'png');
          const key = (x) => (x.ytd + '|' + x.name).toLowerCase();
          const ok = new Map((r.files || []).map((f) => [key(f), f]));
          const bad = new Map((r.failed || []).map((f) => [key(f), f.error]));
          for (const b of batch) {
            const k = key(b.entry), f = ok.get(k);
            if (f) b.resolve(f); else b.reject(new Error(bad.get(k) || 'export failed'));
          }
        } catch (err) {
          const msg = cleanError(err);
          for (const b of batch) b.reject(new Error(msg));
        }
      }
    } finally { this._flushing = false; }
  }

  // ---------------------------------------------------------------- apply
  /** Apply a texture entry to obj's material slot. */
  async apply(obj, e, { slot = 0, embed = false, maps = false } = {}) {
    const a = this.app;
    if (!obj) throw new Error('Select an object first');
    const info = await this.previewInfo(e);
    const gta = { ytd: e.ytd || null, name: e.name, embed: !!embed };
    const hasAlpha = !!(info.hasAlpha ?? e.alpha);
    const extra = {};
    if (maps) {
      const m = this.mapsOf(e);
      for (const [kind, key] of [['normal', 'normalMap'], ['spec', 'specMap']]) if (m[kind]) extra[key] = (await this.previewInfo(m[kind])).dataURL;
      const s = obj.userData.vf.mats[slot] ? slot : 0;
      if (Object.keys(extra).length) a.sm.setMaterial(obj, extra, s); // committed with the texture
    }
    if (a.materials && typeof a.materials.applyTexture === 'function') {
      await a.materials.applyTexture(obj, slot, { dataURL: info.dataURL, hasAlpha, gta });
    } else {
      a.sm.setMaterial(obj, { map: info.dataURL, gta });
      a.commit('Texture');
    }
    return { object: obj.name, slot, maps: Object.keys(extra), texture: e.name, ytd: gta.ytd, embed: gta.embed, w: info.w, h: info.h, hasAlpha };
  }

  // ---------------------------------------------------------------- setup actions
  async linkGameFolder(dir = null) {
    if (!this.native) throw new Error('Restart Vertex Forge to enable game textures');
    if (!dir) dir = await this.app.native.folderDialog({ title: 'Select your GTA V folder (contains GTA5.exe)', defaultPath: this.gameDir || undefined });
    if (!dir) return null;
    const c = await this.native.check(dir, this.toolPath);
    if (!c.gameValid) throw new Error(`That folder has no GTA5.exe or GTA5_Enhanced.exe: ${dir}`);
    this.settings.set('gtaDir', dir);
    this.check = c;
    this.emit('change');
    return this.status();
  }

  async autoDetectGame() {
    if (!this.native) throw new Error('Restart Vertex Forge to enable game textures');
    const r = await this.native.findGame();
    if (!r.found) return null;
    await this.linkGameFolder(r.found);
    return r.found;
  }

  async chooseTool() {
    const p = (await this.app.native.openDialog({ title: 'Locate vf-gtatex.exe', filters: [{ name: 'vf-gtatex', extensions: ['exe'] }] }))?.[0];
    if (!p) return null;
    this.settings.set('gtaToolPath', p);
    await this.recheck();
    return p;
  }

  async linkTexturesFolder(dir = null) {
    if (!dir) dir = await this.app.native.folderDialog({ title: 'Folder of textures exported with CodeWalker (PNG / DDS)', defaultPath: this.settings.get('gtaTexturesFolder') || undefined });
    if (!dir) return null;
    this.settings.set('gtaTexturesFolder', dir);
    this.thumbs.clear(); this.previews.clear();
    await this.libs?.refresh();
    this.emit('change');
    return dir;
  }

  /** Index the game files and import the result as a textures library. Slow (minutes). */
  async buildCatalog() {
    if (!this.toolOk) throw new Error(this.check?.error || 'The texture tool is not ready');
    let r;
    try { r = await this.native.index(this.gameDir, this.toolPath, null); } catch (e) { throw new Error(cleanError(e)); }
    const rows = JSON.parse(await this.app.native.readFile(r.file, 'utf8'));
    const meta = await this.app.native.extlib.importData(catalogFromIndex(rows), { id: 'gta-v-textures-local' });
    await this.libs?.refresh();
    return meta;
  }

  async clearCache() {
    this.previews.clear(); this.thumbs.clear();
    return this.native ? this.native.clearCache() : null;
  }
}

/** Downscale an image data URL to a webp thumbnail. */
async function downscale(url, max) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * s)); c.height = Math.max(1, Math.round(img.naturalHeight * s));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/webp', 0.85);
}

const brief = (e) => ({ name: e.name, ytd: e.ytd, w: e.w, h: e.h, fmt: e.fmt, category: e.category, tags: e.tags, alpha: e.alpha, kind: e.kind, source: e.source || 'catalog', library: e.library });

/** Resolve the target object for texture application. */
export function textureTarget(app, ref) {
  if (ref) return app.sm.resolve(ref);
  return app.mode === 'edit' && app.edit?.obj ? app.edit.obj : app.sm.active;
}

export function registerGameTextureCommands(app) {
  const R = (c) => app.commands.register(c);
  const gt = () => app.gtaTextures;
  R({ name: 'gta_textures_status', description: 'GTA V texture browser status: catalog (count, sample?), helper tool, linked game folder, exported-textures folder.',
    params: {}, run: async () => { await gt().init(); return { ...gt().status(), categories: gt().categories() }; } });
  R({ name: 'gta_texture_search', description: 'Search GTA V texture catalogs by name/tag/ytd. Returns entries (no pixels). Normal/spec maps are hidden unless includeMaps.',
    params: { text: 'string?', category: 'string?', limit: 'number? (default 50)', offset: 'number?', includeMaps: 'bool?', library: 'string? library id' },
    run: async (_a, p) => { await gt().init(); const r = gt().search({ text: p.text, category: p.category, limit: p.limit ?? 50, offset: p.offset, includeMaps: p.includeMaps, library: p.library }); return { total: r.total, offset: r.offset, items: r.items.map(brief) }; } });
  R({ name: 'gta_texture_apply', description: 'Apply a GTA V texture (by name, optional ytd) to an object material slot. embed=true embeds the original DDS on export; false references the vanilla texture.',
    params: { object: 'string? (default: active)', texture: 'string', ytd: 'string?', slot: 'number|string? slot number or material name (default 0)', embed: 'bool?', maps: 'bool? also apply its normal and specular map' },
    run: async (a, p) => {
      await gt().init();
      const obj = textureTarget(a, p.object);
      if (!obj) throw new Error(p.object ? 'Object not found: ' + p.object : 'No active object');
      const e = gt().find(p.texture, p.ytd);
      if (!e) throw new Error(`Texture "${p.texture}" is not in any loaded texture catalog`);
      return gt().apply(obj, e, { slot: p.slot ?? 0, embed: !!p.embed, maps: !!p.maps });
    } });
}
