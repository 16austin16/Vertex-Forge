// External libraries (main process): JSON catalogs shown as tabs in the Library drawer.
// Two kinds, set by the top-level "kind" field (inferred from a `textures` or `props` array):
//   textures: docs/MATERIALS_SPEC.md section 4 ({version, game, categories, textures:[...]})
//   props:    {version, kind:"props", game, name, categories, props:[{name, category, tags, bbMin, bbMax, ytyp}]}
// Sources:
//   shipped  data/gta_*_catalog.json (and the split folder data/gta_texture_catalog/)
//   sample   data/gta_*_catalog.sample.json (listed only while the renderer asks for samples
//            and no shipped catalog of the same kind exists)
//   imported <userData>/external-libraries/<id>.json (copied there by extlib:import)
//
// IPC: extlib:list({includeSamples}) -> [meta]; extlib:read(id) -> {meta, items};
//      extlib:import(filePath) -> meta; extlib:importData(obj) -> meta; extlib:remove(id) -> {ok}
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const MAX_IMPORT_BYTES = 512 * 1024 * 1024;

function inferKind(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('Library JSON must be an object');
  const k = String(obj.kind || '').toLowerCase();
  if (k === 'textures' || k === 'props') {
    if (!Array.isArray(obj[k])) throw new Error(`kind "${k}" needs a "${k}" array`);
    return k;
  }
  if (k) throw new Error(`Unknown library kind "${obj.kind}" (expected "textures" or "props")`);
  if (Array.isArray(obj.textures)) return 'textures';
  if (Array.isArray(obj.props)) return 'props';
  throw new Error('Not a library: expected a "textures" or "props" array');
}

function validate(obj) {
  const kind = inferKind(obj);
  const items = obj[kind];
  let bad = 0;
  for (const it of items) if (!it || typeof it !== 'object' || !it.name) bad++;
  if (bad === items.length && items.length) throw new Error(`None of the ${items.length} ${kind} entries has a "name"`);
  return kind;
}

function metaOf(obj, extra) {
  const kind = inferKind(obj);
  const items = obj[kind];
  const cats = Array.isArray(obj.categories) && obj.categories.length ? obj.categories.map(String)
    : [...new Set(items.map((i) => i && i.category).filter(Boolean).map(String))];
  return {
    name: String(obj.name || (kind === 'props' ? `${obj.game || 'Game'} props` : `${obj.game || 'Game'} textures`)),
    kind, game: obj.game || null, version: obj.version ?? null, generated: obj.generated || null,
    categories: cats, count: items.length, sample: !!obj.sample, ...extra,
  };
}

function slug(s) {
  return String(s || 'library').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'library';
}

async function readJson(p) { return JSON.parse((await fs.promises.readFile(p, 'utf8')).replace(/^﻿/, '')); }

function createService({ userData, appDir }) {
  const dir = path.join(userData, 'external-libraries');
  const dataDir = path.join(appDir, 'data');
  const cache = new Map(); // path -> {mtimeMs, obj}

  async function load(p, loader = readJson) {
    let st;
    try { st = await fs.promises.stat(p); } catch { return null; }
    const c = cache.get(p);
    if (c && c.mtimeMs === st.mtimeMs) return c.obj;
    const obj = await loader(p);
    cache.set(p, { mtimeMs: st.mtimeMs, obj });
    return obj;
  }

  /** Every source as {id, path, source, load()} (not yet parsed). */
  async function sources(includeSamples) {
    const out = [];
    let names = [];
    try { names = await fs.promises.readdir(dataDir); } catch { /* no data dir */ }
    const shippedKinds = new Set();
    for (const n of names.sort()) {
      const m = /^gta_(\w+?)_catalog(?:[._-]([\w-]+))?\.json$/i.exec(n);
      if (!m || /^sample$/i.test(m[2] || '')) continue;
      out.push({ id: 'shipped:' + n.replace(/\.json$/i, ''), path: path.join(dataDir, n), source: 'shipped' });
    }
    const split = path.join(dataDir, 'gta_texture_catalog');
    if (fs.existsSync(path.join(split, 'index.json'))) {
      const { _internals } = require('./gtaTextures.js');
      out.push({ id: 'shipped:gta_texture_catalog_split', path: path.join(split, 'index.json'), source: 'shipped', loader: () => _internals.loadSplitCatalog(split) });
    }
    for (const s of out) { try { const o = await load(s.path, s.loader); if (o) shippedKinds.add(inferKind(o)); } catch { /* reported in list */ } }
    if (includeSamples) {
      for (const n of names.sort()) {
        const m = /^gta_(\w+?)_catalog\.sample\.json$/i.exec(n);
        if (!m) continue;
        const p = path.join(dataDir, n);
        let kind = null;
        try { kind = inferKind(await load(p)); } catch { continue; }
        if (!shippedKinds.has(kind)) out.push({ id: 'sample:' + m[1].toLowerCase(), path: p, source: 'sample' });
      }
    }
    let imported = [];
    try { imported = (await fs.promises.readdir(dir)).filter((n) => /\.json$/i.test(n)).sort(); } catch { /* none yet */ }
    for (const n of imported) out.push({ id: n.replace(/\.json$/i, ''), path: path.join(dir, n), source: 'imported' });
    return out;
  }

  async function list({ includeSamples = true } = {}) {
    const res = [];
    for (const s of await sources(includeSamples)) {
      try {
        const obj = await load(s.path, s.loader);
        if (!obj) continue;
        res.push(metaOf(obj, { id: s.id, source: s.source, file: s.path, removable: s.source === 'imported', sample: s.source === 'sample' || !!obj.sample }));
      } catch (e) {
        res.push({ id: s.id, source: s.source, file: s.path, name: path.basename(s.path), kind: null, error: e.message, count: 0, categories: [], removable: s.source === 'imported' });
      }
    }
    return res;
  }

  async function read(id) {
    const s = (await sources(true)).find((x) => x.id === id);
    if (!s) throw new Error('Library not found: ' + id);
    const obj = await load(s.path, s.loader);
    const meta = metaOf(obj, { id: s.id, source: s.source, file: s.path, removable: s.source === 'imported', sample: s.source === 'sample' || !!obj.sample });
    return { meta, items: obj[meta.kind] };
  }

  async function importData(obj, { id } = {}) {
    validate(obj);
    const base = id ? slug(id) : slug(obj.name || (obj.game ? `${obj.game}-${inferKind(obj)}` : inferKind(obj)));
    await fs.promises.mkdir(dir, { recursive: true });
    const finalId = base;
    const p = path.join(dir, finalId + '.json');
    const tmp = p + '.' + crypto.randomUUID() + '.tmp';
    await fs.promises.writeFile(tmp, JSON.stringify(obj));
    await fs.promises.rename(tmp, p);
    cache.delete(p);
    return (await list({ includeSamples: false })).find((m) => m.id === finalId);
  }

  async function importFile(filePath) {
    const st = await fs.promises.stat(filePath);
    if (st.size > MAX_IMPORT_BYTES) throw new Error('File is too large to import');
    let obj;
    try { obj = await readJson(filePath); } catch (e) { throw new Error(`${path.basename(filePath)} is not valid JSON: ${e.message}`); }
    if (!obj.name) obj.name = path.basename(filePath).replace(/\.json$/i, '');
    return importData(obj);
  }

  async function remove(id) {
    if (!/^[a-z0-9-]+$/.test(String(id))) throw new Error('Only imported libraries can be removed: ' + id);
    const p = path.join(dir, id + '.json');
    await fs.promises.rm(p, { force: true });
    cache.delete(p);
    return { ok: true };
  }

  return { list, read, importFile, importData, remove, dir };
}

function register(ipcMain, app) {
  const svc = createService({ userData: app.getPath('userData'), appDir: app.getAppPath() });
  ipcMain.handle('extlib:list', (_e, opts) => svc.list(opts || {}));
  ipcMain.handle('extlib:read', (_e, id) => svc.read(id));
  ipcMain.handle('extlib:import', (_e, filePath) => svc.importFile(filePath));
  ipcMain.handle('extlib:importData', (_e, obj, opts) => svc.importData(obj, opts || {}));
  ipcMain.handle('extlib:remove', (_e, id) => svc.remove(id));
  return svc;
}

module.exports = { register, createService, _internals: { inferKind, metaOf, slug, validate } };
