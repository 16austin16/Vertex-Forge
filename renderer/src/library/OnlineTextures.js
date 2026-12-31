// Online texture libraries (Poly Haven, ambientCG; both CC0). The main process downloads and caches
// (native/onlineTextures.js); this side keeps the lists, searches them and applies a texture's maps to a
// material: colour → map, normal (OpenGL) → normalMap, roughness → specMap (inverted: shiny = bright, as GTA
// and the Roblox export read it), opacity → the colour map's alpha, metalness map → the slot's metalness.
import { textureTarget } from '../gta/GameTextures.js';

export const ONLINE_SOURCES = {
  polyhaven: { name: 'Poly Haven', site: 'polyhaven.com' },
  ambientcg: { name: 'ambientCG', site: 'ambientcg.com' },
};
export const ONLINE_RES = ['1k', '2k', '4k'];
// Poly Haven categories that say little about the material
const VAGUE = new Set(['outdoor', 'indoor', 'man made', 'natural', 'dirty', 'clean', 'aerial']);
const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
// map badges, as on GTA textures: ambientCG lists its maps; Poly Haven textures all come with normal,
// roughness (used as specular) and displacement (height) maps
const MAP_OF = { normal: 'normal', roughness: 'spec', displacement: 'height', opacity: 'alpha', metalness: 'metal' };
export const ONLINE_MAP_LABELS = { normal: ['N', 'Normal map'], spec: ['S', 'Specular (from roughness)'], height: ['H', 'Height map (not used yet)'], alpha: ['A', 'Transparency'], metal: ['Mt', 'Metal map'] };
const ORDER = ['normal', 'spec', 'height', 'alpha', 'metal'];
const mapsOf = (source, it) => (source === 'polyhaven' ? ['normal', 'spec', 'height'] : ORDER.filter((k) => (it.maps || []).some((m) => MAP_OF[m] === k)));

const loadImage = (url) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read a downloaded map')); i.src = url; });
function canvasOf(img, w = img.naturalWidth, h = img.naturalHeight) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h);
  return { c, g, d: g.getImageData(0, 0, w, h) };
}

export class OnlineTextures {
  constructor(app) {
    this.app = app;
    this.native = window.vfNative?.online || null;
    this.lists = {};    // source -> {items, cached, stale}
    this.loading = {};  // source -> Promise
    this.thumbs = new Map(); // source|id -> data URL
  }

  get available() { return !!this.native; }

  /** The list of a site (from the app's cache, then the disk cache, then the internet). */
  load(source, refresh = false) {
    if (!this.native) return Promise.reject(new Error('Restart Vertex Forge to use online textures'));
    if (!refresh && this.lists[source]) return Promise.resolve(this.lists[source]);
    if (!refresh && this.loading[source]) return this.loading[source];
    const p = this.native.list(source, refresh).then((l) => {
      for (const it of l.items) { it.source = source; it.key = `online:${source}:${it.id}`; it.cats = it.categories.filter((c) => !VAGUE.has(c)).map(cap); it.mapKinds = mapsOf(source, it); it.text = `${it.id} ${it.name} ${it.categories.join(' ')} ${it.tags.join(' ')}`.toLowerCase(); }
      l.items.sort((x, y) => (y.popular || 0) - (x.popular || 0)); // most used first
      this.lists[source] = l;
      return l;
    }).finally(() => { delete this.loading[source]; });
    this.loading[source] = p;
    return p;
  }

  categories(source) {
    const n = new Map();
    for (const it of this.lists[source]?.items || []) for (const c of it.cats) n.set(c, (n.get(c) || 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).slice(0, 18).map(([name, count]) => ({ name, count }));
  }

  search(source, { text = '', category = 'All', favs = null } = {}) {
    const words = String(text).toLowerCase().split(/\s+/).filter(Boolean);
    return (this.lists[source]?.items || []).filter((it) =>
      (category === 'All' || it.cats.some((c) => c.toLowerCase() === String(category).toLowerCase())) && (!favs || favs.has(it.key)) && words.every((w) => it.text.includes(w)));
  }

  find(source, id) { return this.lists[source]?.items.find((i) => i.id === id) || null; }

  async thumbnail(it) {
    const k = it.source + '|' + it.id;
    if (this.thumbs.has(k)) return this.thumbs.get(k);
    if (!it.thumb) throw new Error('No preview');
    const url = await this.native.thumb(it.source, it.id, it.thumb);
    this.thumbs.set(k, url);
    return url;
  }

  /** Download a texture's maps and put them on obj's material slot (one undo step). */
  async apply(obj, it, { slot = 0, res = '1k', realSize = true } = {}) {
    const a = this.app;
    if (!obj) throw new Error('Select an object first');
    const r = await this.native.download(it.source, it.id, res);
    const m = r.maps, vf = obj.userData.vf;
    if (!vf.mats[slot]) slot = 0;
    const patch = { map: m.color, normalMap: m.normal || null, specMap: null, gta: null, color: '#ffffff' };
    const color = await loadImage(m.color);
    if (m.opacity) { // see-through parts: the opacity map becomes the colour map's alpha
      const op = canvasOf(await loadImage(m.opacity), color.naturalWidth, color.naturalHeight), cc = canvasOf(color);
      for (let i = 0; i < cc.d.data.length; i += 4) cc.d.data[i + 3] = op.d.data[i];
      cc.g.putImageData(cc.d, 0, 0);
      patch.map = cc.c.toDataURL('image/png');
      if (vf.mats[slot].shader === 'default') patch.shader = 'alpha';
    }
    if (m.roughness) { // specular = inverted roughness
      const rc = canvasOf(await loadImage(m.roughness));
      let sum = 0;
      for (let i = 0; i < rc.d.data.length; i += 4) { const v = rc.d.data[i]; sum += v; rc.d.data[i] = rc.d.data[i + 1] = rc.d.data[i + 2] = 255 - v; rc.d.data[i + 3] = 255; }
      rc.g.putImageData(rc.d, 0, 0);
      patch.specMap = rc.c.toDataURL('image/jpeg', 0.92);
      patch.roughness = +(sum / (rc.d.data.length / 4) / 255).toFixed(2); // the slot keeps the average for the viewport
    }
    if (m.metalness) {
      const mc = canvasOf(await loadImage(m.metalness), 64, 64);
      let sum = 0; for (let i = 0; i < mc.d.data.length; i += 4) sum += mc.d.data[i];
      patch.metalness = +(sum / (mc.d.data.length / 4) / 255).toFixed(2);
    }
    const uv = vf.mats[slot].uv;
    if (realSize && it.size > 0 && uv?.mode && uv.mode !== 'stored') patch.uv = { ...uv, scale: it.size }; // one tile = the real size
    a.sm.setMaterial(obj, patch, slot);
    a.commit('Texture');
    return { object: obj.name, slot, texture: it.name, source: ONLINE_SOURCES[it.source].name, res, maps: Object.keys(m), tile_m: patch.uv?.scale ?? null, cached: r.cached };
  }
}

export function registerOnlineTextureCommands(app) {
  const R = (c) => app.commands.register(c);
  const ot = () => app.onlineTextures;
  R({ name: 'online_textures_search', description: 'Search the free (CC0) online texture libraries. source: polyhaven | ambientcg. Returns id, name, categories, size (m per tile).',
    params: { source: 'string', query: 'string?', category: 'string?', limit: 'number?' },
    run: async (a, p) => {
      await ot().load(p.source);
      const items = ot().search(p.source, { text: p.query || '', category: p.category || 'All' });
      return { total: items.length, items: items.slice(0, p.limit || 30).map((i) => ({ id: i.id, name: i.name, categories: i.categories, size_m: i.size })) };
    } });
  R({ name: 'online_texture_apply', description: 'Download an online texture (Poly Haven / ambientCG) and apply its colour, normal and roughness maps to an object\'s material slot. res: 1k | 2k | 4k. real_size (default true) sets the tile size to the texture\'s real size for box/world UVs.',
    params: { source: 'string', id: 'string', object: 'string?', slot: 'number|string? slot number or material name', res: 'string?', real_size: 'bool?' },
    run: async (a, p) => {
      await ot().load(p.source);
      const it = ot().find(p.source, p.id);
      if (!it) throw new Error(`No texture "${p.id}" on ${p.source}`);
      return ot().apply(textureTarget(a, p.object), it, { slot: p.slot ?? (a.ui?.currentMaterialSlot ?? 0), res: p.res || '1k', realSize: p.real_size ?? true });
    } });
}
