// Online texture libraries: Poly Haven (polyhaven.com) and ambientCG (ambientcg.com). Both are CC0 (free for
// any use, no credit needed) and have open APIs. Lists, thumbnails and downloaded maps are cached under
// <userData>/online-textures. Only these sites' own servers are contacted (HOSTS), and only over https.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const HOSTS = new Set(['api.polyhaven.com', 'cdn.polyhaven.com', 'dl.polyhaven.org', 'ambientcg.com', 'acg-media.struffelproductions.com', 'acg-download.struffelproductions.com']);
const SOURCES = {
  polyhaven: { name: 'Poly Haven', site: 'https://polyhaven.com', license: 'CC0' },
  ambientcg: { name: 'ambientCG', site: 'https://ambientcg.com', license: 'CC0' },
};
const RES = ['1k', '2k', '4k'];
const LIST_DAYS = 7; // re-read the list of textures after this many days
const ID = /^[A-Za-z0-9_-]{1,80}$/;

function checkUrl(u) {
  const url = new URL(u);
  if (url.protocol !== 'https:' || !HOSTS.has(url.hostname)) throw new Error('Not an allowed texture site: ' + url.hostname);
  return url.href;
}

function createService({ userData, version = '0' }) {
  const root = path.join(userData, 'online-textures');
  const UA = `VertexForge/${version} (3D modeler; texture library)`;

  async function get(u, kind = 'json') {
    const r = await fetch(checkUrl(u), { headers: { 'User-Agent': UA }, redirect: 'follow' });
    checkUrl(r.url || u); // a redirect must stay on the same sites
    if (!r.ok) throw new Error(`${new URL(u).hostname} answered ${r.status}`);
    return kind === 'json' ? r.json() : Buffer.from(await r.arrayBuffer());
  }
  const exists = (p) => fs.promises.stat(p).then((s) => s.size > 0, () => false);
  const dataUrl = (buf, file) => `data:${/\.png$/i.test(file) ? 'image/png' : 'image/jpeg'};base64,${buf.toString('base64')}`;
  const src = (s) => { if (!SOURCES[s]) throw new Error('Unknown texture site: ' + s); return s; };
  const id = (x) => { if (!ID.test(String(x))) throw new Error('Bad texture id'); return String(x); };

  // ---------------------------------------------------------------- lists
  async function fetchPolyHaven() {
    const j = await get('https://api.polyhaven.com/assets?t=textures');
    return Object.entries(j).map(([k, a]) => ({
      id: k, name: a.name || k, categories: (a.categories || []).filter((c) => !/^collection:/i.test(c)), tags: a.tags || [],
      size: Array.isArray(a.dimensions) && a.dimensions[0] > 0 ? +(a.dimensions[0] / 1000).toFixed(2) : null, // mm → m
      thumb: `https://cdn.polyhaven.com/asset_img/thumbs/${k}.png?width=256&height=256`,
      popular: a.download_count || 0,
    }));
  }
  async function fetchAmbientCG() {
    const out = [];
    for (let offset = 0; offset < 20000; offset += 250) {
      const j = await get(`https://ambientcg.com/api/v2/full_json?type=Material&limit=250&offset=${offset}&include=imageData,tagData,displayData&sort=Popular`);
      for (const a of j.foundAssets || []) {
        if (!ID.test(a.assetId || '')) continue;
        out.push({
          id: a.assetId, name: a.displayName || a.assetId, categories: [a.displayCategory || a.category || 'Other'].filter(Boolean), tags: a.tags || [],
          size: a.dimensionX > 0 ? +(a.dimensionX / 100).toFixed(2) : null, // cm → m
          thumb: a.previewImage?.['256-JPG-242424'] || a.previewImage?.['256-PNG'] || null,
          popular: a.downloadCount || a.popularityScore || 0, maps: a.maps || [],
        });
      }
      if (!j.foundAssets?.length || offset + 250 >= (j.numberOfResults || 0)) break;
    }
    return out;
  }

  /** The texture list of a site (cached for LIST_DAYS days; refresh = read it again now). */
  async function list(source, refresh = false) {
    src(source);
    const file = path.join(root, source + '-list-v2.json'); // v2: popularity from download counts
    if (!refresh) {
      try {
        const st = await fs.promises.stat(file);
        if (Date.now() - st.mtimeMs < LIST_DAYS * 864e5) return { source, ...SOURCES[source], items: JSON.parse(await fs.promises.readFile(file, 'utf8')), cached: true };
      } catch {}
    }
    let items;
    try { items = source === 'polyhaven' ? await fetchPolyHaven() : await fetchAmbientCG(); }
    catch (e) { // offline: an old list is better than none
      try { return { source, ...SOURCES[source], items: JSON.parse(await fs.promises.readFile(file, 'utf8')), cached: true, stale: e.message }; } catch {}
      throw new Error(`Could not load ${SOURCES[source].name}: ${e.message}`);
    }
    await fs.promises.mkdir(root, { recursive: true });
    await fs.promises.writeFile(file, JSON.stringify(items));
    return { source, ...SOURCES[source], items, cached: false };
  }

  /** A 256 px preview as a data URL. */
  async function thumb(source, texId, url) {
    src(source); id(texId);
    const file = path.join(root, 'thumbs', `${source}_${texId}${/\.png(\?|$)/i.test(url) ? '.png' : '.jpg'}`);
    if (await exists(file)) return dataUrl(await fs.promises.readFile(file), file);
    const buf = await get(url, 'buffer');
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, buf);
    return dataUrl(buf, file);
  }

  // ---------------------------------------------------------------- downloads
  const KINDS = { color: /(_Color|_diff(use)?)\b/i, normal: /(_NormalGL|_nor_gl)\b/i, roughness: /(_Roughness|_rough)\b/i, metalness: /(_Metalness|_metal)\b/i, opacity: /(_Opacity|_alpha)\b/i };

  async function readMaps(dir) {
    const files = (await fs.promises.readdir(dir)).filter((f) => /\.(jpe?g|png)$/i.test(f));
    const maps = {};
    for (const [k, re] of Object.entries(KINDS)) {
      const f = files.find((x) => re.test(x.replace(/\.[^.]+$/, '')));
      if (f) maps[k] = dataUrl(await fs.promises.readFile(path.join(dir, f)), f);
    }
    if (!maps.color) throw new Error('The download has no colour map');
    return maps;
  }

  async function unzip(zip, dest) {
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'); // Windows' bsdtar reads zip
    await fs.promises.mkdir(dest, { recursive: true });
    await new Promise((res, rej) => execFile(tar, ['-xf', zip, '-C', dest], { windowsHide: true }, (e) => (e ? rej(e) : res())));
    // flatten: only image files at the top, never paths outside dest
    for (const f of await fs.promises.readdir(dest, { recursive: true })) {
      const full = path.resolve(dest, f);
      if (!full.startsWith(path.resolve(dest) + path.sep)) continue;
      if (path.dirname(full) !== path.resolve(dest) && /\.(jpe?g|png)$/i.test(f)) await fs.promises.rename(full, path.join(dest, path.basename(f))).catch(() => {});
    }
  }

  /** Download (or read from the cache) the maps of a texture: { color, normal?, roughness?, metalness?, opacity? } data URLs. */
  async function download(source, texId, res = '1k') {
    src(source); id(texId);
    if (!RES.includes(res)) throw new Error('Resolution must be ' + RES.join(', '));
    const dir = path.join(root, source, texId, res);
    if (await exists(path.join(dir, '.complete'))) try { return { source, id: texId, res, maps: await readMaps(dir), cached: true }; } catch {}
    await fs.promises.mkdir(dir, { recursive: true });
    if (source === 'polyhaven') {
      const files = await get(`https://api.polyhaven.com/files/${texId}`);
      for (const [key, name] of [['Diffuse', 'color'], ['nor_gl', 'normal'], ['Rough', 'roughness'], ['Metal', 'metalness']]) {
        const f = files[key]?.[res]?.jpg || files[key]?.[res]?.png;
        if (!f?.url) continue;
        const ext = /\.png$/i.test(f.url) ? '.png' : '.jpg';
        await fs.promises.writeFile(path.join(dir, `${texId}_${name === 'color' ? 'diffuse' : name === 'normal' ? 'nor_gl' : name === 'roughness' ? 'rough' : 'metal'}${ext}`), await get(f.url, 'buffer'));
      }
    } else {
      const j = await get(`https://ambientcg.com/api/v2/full_json?id=${encodeURIComponent(texId)}&include=downloadData`);
      const dl = j.foundAssets?.[0]?.downloadFolders?.default?.downloadFiletypeCategories?.zip?.downloads || [];
      const want = res.toUpperCase() + '-JPG';
      const d = dl.find((x) => x.attribute === want) || dl.find((x) => x.attribute === res.toUpperCase() + '-PNG');
      if (!d?.downloadLink) throw new Error(`${texId} has no ${res} download`);
      const zip = path.join(dir, 'download.zip');
      await fs.promises.writeFile(zip, await get(d.downloadLink, 'buffer'));
      await unzip(zip, dir);
      await fs.promises.rm(zip, { force: true });
    }
    const maps = await readMaps(dir);
    await fs.promises.writeFile(path.join(dir, '.complete'), 'ok'); // only a finished download is reused
    return { source, id: texId, res, maps, cached: false };
  }

  async function clearCache() { await fs.promises.rm(root, { recursive: true, force: true }); return true; }
  async function cacheSize() {
    let n = 0;
    try { for (const f of await fs.promises.readdir(root, { recursive: true })) { try { const s = await fs.promises.stat(path.join(root, f)); if (s.isFile()) n += s.size; } catch {} } } catch {}
    return n;
  }

  return { list, thumb, download, clearCache, cacheSize, sources: () => SOURCES, root };
}

function register(ipcMain, app) {
  const svc = createService({ userData: app.getPath('userData'), version: app.getVersion() });
  const h = (name, fn) => ipcMain.handle(name, async (_e, ...args) => fn(...args));
  h('online:list', (source, refresh) => svc.list(source, !!refresh));
  h('online:thumb', (source, texId, url) => svc.thumb(source, texId, url));
  h('online:download', (source, texId, res) => svc.download(source, texId, res));
  h('online:clearCache', () => svc.clearCache());
  h('online:cacheSize', () => svc.cacheSize());
  // a texture's page (or the site) in the web browser: only these two sites, built from a checked id
  h('online:openPage', (source, texId) => {
    if (!SOURCES[source]) throw new Error('Unknown texture site');
    if (texId != null && !ID.test(String(texId))) throw new Error('Bad texture id');
    const url = texId == null ? SOURCES[source].site : source === 'polyhaven' ? `https://polyhaven.com/a/${texId}` : `https://ambientcg.com/view?id=${encodeURIComponent(texId)}`;
    return require('electron').shell.openExternal(url);
  });
  return svc;
}

module.exports = { register, createService, _internals: { checkUrl, HOSTS } };
