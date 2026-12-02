// Find and load the textures a GTA shader uses. Shared by the model importer and by Tools → Pull Textures.
import { decodeDDS, rgbaToPngDataURL } from '../gta/ddsDecode.js';

const b64ToBytes = (b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
export const dirOf = (p) => p.replace(/[\\/][^\\/]*$/, '');
export const sepOf = (p) => (p.includes('\\') ? '\\' : '/');
export const baseOf = (p) => p.replace(/^.*[\\/]/, '').replace(/\.(ydr|yft|ydd|ybn|ymap)\.xml$/i, '');

// samplers that are not a surface colour
const NOT_COLOUR = /bump|normal|spec|height|lookup|noise|mask|detail|tint|palette|env|reflect|dirt|wrinkle|snow|distance|cube|foam|flow/i;

/** Texture names used by a shader's params: { map, normalMap, specMap, layers:[{map,normalMap}×3]|null } (null = not used). */
export function shaderTextures(params = {}) {
  const tex = new Map(); // lower-case sampler -> texture name
  for (const [k, v] of Object.entries(params)) if (v?.texture) tex.set(k.toLowerCase(), v.texture);
  const first = (test) => { for (const [k, v] of tex) if (test(k)) return v; return null; };
  const t = (k) => tex.get(k.toLowerCase()) || null;
  const out = {
    map: t('DiffuseSampler') || t('TextureSampler_layer0') || t('TextureSampler') || t('DiffuseSampler2')
      || first((k) => /diffuse|texture|colou?r|plateBg/i.test(k) && !NOT_COLOUR.test(k)),
    normalMap: t('BumpSampler') || t('BumpSampler_layer0') || first((k) => /bump|normal/.test(k) && !/detail|mask/.test(k)),
    specMap: t('SpecSampler') || first((k) => /^spec/.test(k)),
    layers: null,
  };
  if (t('TextureSampler_layer1') || t('TextureSampler_layer2') || t('TextureSampler_layer3')) {
    out.layers = [1, 2, 3].map((l) => ({ map: t('TextureSampler_layer' + l), normalMap: t('BumpSampler_layer' + l) }));
  }
  return out;
}

/** True when a slot lacks a texture its `tex` names. */
export function slotMissing(mat, tex) {
  if (!tex) return false;
  if ((tex.map && !mat.map) || (tex.normalMap && !mat.normalMap) || (tex.specMap && !mat.specMap)) return true;
  return !!tex.layers?.some((l, i) => l.map && !mat.layers?.[i]?.map);
}

/**
 * Texture loader with a cache and a report. dirs: folders with exported .dds files, searched first;
 * then the linked GTA V install (largest copy of the name first, other copies if one fails).
 */
export class TexturePuller {
  constructor(app, { dirs = [], owner = '', progress = null } = {}) {
    this.owner = owner.toLowerCase(); // model name: its own area's dictionaries are preferred
    this.app = app;
    this.dirs = dirs;
    this.progress = progress;
    this.cache = new Map();
    this.report = { folder: [], game: [], missing: [] };
    this.done = 0;
  }

  get(name, embeddedFile = null) {
    const k = name.toLowerCase();
    if (!this.cache.has(k)) this.cache.set(k, this._load(name, k, embeddedFile));
    return this.cache.get(k);
  }

  async _load(name, k, embeddedFile) {
    const a = this.app, gt = a.gtaTextures;
    const finish = (res, list) => { this.report[list].push(name); this.progress?.(`Textures: ${++this.done} of ${this.cache.size}`); return res; };
    for (const d of this.dirs) for (const f of new Set([embeddedFile, name + '.dds'].filter(Boolean))) {
      const c = d + sepOf(d) + f;
      try {
        if (!(await a.native.exists(c))) continue;
        const r = decodeDDS(b64ToBytes(await a.native.readFile(c, 'base64')));
        return finish({ dataURL: rgbaToPngDataURL(r.data, r.width, r.height), hasAlpha: !!r.hasAlpha, gta: null }, 'folder');
      } catch { /* try the next candidate */ }
    }
    if (gt?.entries) {
      await gt.init?.();
      const size = (e) => (e.w || 0) * (e.h || 0);
      const file = (e) => String(e.ytd || '').toLowerCase().replace(/^.*[\/]/, '').replace(/\.ytd$/, '');
      const near = (e) => { const f = file(e); let i = 0; while (i < f.length && f[i] === this.owner[i]) i++; return i >= 4 ? i : 0; };
      const cands = gt.entries().filter((x) => x._name === k && gt.canPreview(x)).sort((x, y) => size(y) - size(x) || near(y) - near(x));
      // what the export references: a normal dictionary (not a streamed +hi copy), the model's own if it has the texture
      const ref = cands.filter((e) => e.ytd && !/\+hi/.test(file(e))).sort((x, y) => near(y) - near(x) || size(y) - size(x))[0];
      for (const e of cands.slice(0, 4)) {
        try {
          const info = await gt.previewInfo(e);
          return finish({ dataURL: info.dataURL, hasAlpha: !!info.hasAlpha, gta: e.ytd ? { ytd: (ref || e).ytd, name: (ref || e).name, embed: false } : null }, 'game');
        } catch { /* another dictionary may have it */ }
      }
    }
    return finish(null, 'missing');
  }

  /** Load what `tex` names into a patch for a material slot. Textures the slot already has are kept. */
  async patchFor(mat, tex, embedded = null) {
    const get = (n) => (n ? this.get(n, embedded?.get(n.toLowerCase())) : null);
    const want = async (key) => (tex[key] && !mat[key] ? get(tex[key]) : null);
    const [map, nrm, spec, layers] = await Promise.all([want('map'), want('normalMap'), want('specMap'),
      tex.layers ? Promise.all(tex.layers.map(async (l, i) => {
        const old = mat.layers?.[i] || {};
        const [m, n] = await Promise.all([old.map ? null : get(l.map), old.normalMap ? null : get(l.normalMap)]);
        return { ...old, name: l.map, ...(m ? { map: m.dataURL, gta: m.gta } : {}), ...(n ? { normalMap: n.dataURL } : {}) };
      })) : null]);
    const patch = { tex };
    if (map) {
      patch.map = map.dataURL;
      if (!mat.color || mat.color === '#bfbfbf') patch.color = '#ffffff';
      if (map.gta) patch.gta = map.gta;
      if (map.hasAlpha && mat.shader === 'default') patch.shader = 'alpha';
    }
    if (nrm) patch.normalMap = nrm.dataURL;
    if (spec) patch.specMap = spec.dataURL;
    if (layers) patch.layers = layers;
    return patch;
  }
}
