// MaterialLibrary — reusable materials (colour, shader, tile size, textures), shared by every project.
// Stored next to the mesh library:  <libraryDir>/materials/<id>.vfmat   (full slot, textures embedded)
//                                   <libraryDir>/materials/<id>.meta.json (name, category, thumbnail …)
// Built-in material types (wall, glass, grime …) are shown as presets alongside saved materials.
import * as THREE from 'three';
import { Events } from '../core/Events.js';
import { normalizeMat } from '../core/SceneManager.js';
import { typePatch } from '../core/materialTypes.js';

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'material';
const join = (dir, f) => dir.replace(/[\\/]+$/, '') + '/' + f;

export class MaterialLibrary extends Events {
  constructor(app) {
    super();
    this.app = app;
    this.items = [];          // saved materials (meta)
    this.presetThumbs = new Map(); // preset key -> data URL (rendered lazily, cached in memory)
  }

  get dir() { return this.app.library?.dir ? join(this.app.library.dir, 'materials') : null; }

  async init() {
    await this.refresh();
    this.app.library?.on('change', () => this.refresh().catch(() => {})); // follows a library folder change
  }

  async refresh() {
    if (!this.dir) return [];
    await this.app.native.mkdir(this.dir);
    const files = await this.app.native.list(this.dir, '.meta.json');
    const out = [];
    for (const f of files) {
      try { out.push(JSON.parse(await this.app.native.readFile(join(this.dir, f), 'utf8'))); } catch (e) { console.warn('[materials] bad meta', f, e); }
    }
    out.sort((a, b) => (a.category || '').localeCompare(b.category || '') || a.name.localeCompare(b.name));
    const before = JSON.stringify(this.items.map((i) => [i.id, i.updated]));
    this.items = out;
    if (before !== JSON.stringify(out.map((i) => [i.id, i.updated]))) this.emit('change', out);
    return out;
  }

  /** Built-in types as preset entries. */
  presets() {
    return this.app.materials.types().map((t) => ({ id: 'preset:' + t.key, preset: true, name: t.label, key: t.key, category: 'Presets', shader: t.shader, uvScale: t.uvScale, thumbnail: this.presetThumbs.get(t.key) || null }));
  }

  categories() { return [...new Set(this.items.map((i) => i.category || 'General'))].sort(); }

  find(ref) {
    if (!ref) return null;
    const r = String(ref).toLowerCase();
    return this.items.find((i) => i.id === ref) || this.items.find((i) => i.name.toLowerCase() === r)
      || this.presets().find((p) => p.id === ref || p.key === r || p.name.toLowerCase() === r) || null;
  }

  /** Full material slot for an entry (preset or saved). */
  async load(ref) {
    const e = typeof ref === 'object' ? ref : this.find(ref);
    if (!e) throw new Error('Material not found in library: ' + ref);
    if (e.preset) { const t = this.app.materials.type(e.key); return normalizeMat({ ...typePatch(t), name: t.key }); }
    const data = JSON.parse(await this.app.native.readFile(join(this.dir, e.id + '.vfmat'), 'utf8'));
    return normalizeMat(data.material);
  }

  async presetThumbnail(key) {
    if (this.presetThumbs.has(key)) return this.presetThumbs.get(key);
    const t = this.app.materials.type(key);
    const url = await this.app.viewport.renderMaterialPreview(normalizeMat(typePatch(t)), 128);
    this.presetThumbs.set(key, url);
    return url;
  }

  /** Save a material slot. Returns the meta entry. */
  async save(mat, { name, category = 'General', tags = [], overwrite = null } = {}) {
    const m = normalizeMat(structuredClone(mat));
    const existing = overwrite ? this.items.find((i) => i.id === overwrite) : null;
    const id = existing?.id || `${slug(name || m.name)}_${Date.now().toString(36)}`;
    const now = new Date().toISOString();
    m.name = name || m.name;
    const meta = {
      id, name: m.name, category: category || 'General', tags, key: m.key || null, shader: m.shader, uvScale: m.uv?.scale ?? 1,
      textured: !!m.map, gta: m.gta ? `${m.gta.name}` : null,
      created: existing?.created || now, updated: now,
      thumbnail: await this.app.viewport.renderMaterialPreview(m, 128),
    };
    await this.app.native.writeFile(join(this.dir, id + '.vfmat'), JSON.stringify({ format: 'vertex-forge-material', version: 1, material: m }));
    await this.app.native.writeFile(join(this.dir, id + '.meta.json'), JSON.stringify(meta));
    await this.refresh();
    return meta;
  }

  async update(ref, patch) {
    const e = this.items.find((i) => i.id === ref || i.name === ref);
    if (!e) throw new Error('Saved material not found: ' + ref);
    Object.assign(e, patch, { updated: new Date().toISOString() });
    await this.app.native.writeFile(join(this.dir, e.id + '.meta.json'), JSON.stringify(e));
    await this.refresh();
    return e;
  }

  async remove(ref) {
    const e = this.items.find((i) => i.id === ref || i.name === ref);
    if (!e) throw new Error('Saved material not found: ' + ref);
    await this.app.native.remove(join(this.dir, e.id + '.vfmat'));
    await this.app.native.remove(join(this.dir, e.id + '.meta.json'));
    await this.refresh();
    return e;
  }

  /**
   * Apply a library material.
   *  - faces given (or Edit mode with faces selected): those faces get a slot with this material
   *    (an identical existing slot is reused, otherwise a new slot is added)
   *  - otherwise: replaces the content of `slot` (default: the Material tab's current slot)
   */
  async apply(ref, obj, { slot = null, faces = null } = {}) {
    const a = this.app;
    if (!obj) throw new Error('Select an object to apply the material to');
    const mat = await this.load(ref);
    const vf = obj.userData.vf;
    let fs = faces;
    if (!fs && a.mode === 'edit' && a.edit.obj === obj) { const sel = a.edit.selectedFaceSet(); if (sel.size) fs = sel; }
    let target;
    if (fs && fs.size) {
      target = vf.mats.findIndex((m) => JSON.stringify(m) === JSON.stringify(mat));
      if (target < 0) target = a.sm.addMaterialSlot(obj, mat);
      a.sm.assignFaces(obj, fs, target);
      if (a.mode === 'edit') a.edit.rebuildOverlay();
    } else {
      target = slot ?? a.ui?.currentMaterialSlot ?? 0;
      if (!vf.mats[target]) target = 0;
      // replace every field (incl. textures) — keep nothing from the old slot
      vf.mats[target] = normalizeMat(structuredClone(mat));
      a.sm._rebuildMaterials(obj);
      a.sm.updateGeometry(obj);
      a.sm.emit('material', obj);
    }
    a.commit('Apply material');
    return target;
  }
}

/** MCP / script commands. */
export function registerMaterialLibraryCommands(app) {
  const R = (c) => app.commands.register(c);
  const need = (ref) => { const o = app.sm.resolve(ref); if (!o) throw new Error('Object not found: ' + ref); return o; };
  const brief = ({ thumbnail, ...m }) => m;
  R({ name: 'material_library_list', description: 'List library materials: presets (material types) and saved materials (with category, shader, tile size).', params: { search: 'string?' },
    run: async (a, p) => {
      await a.matLibrary.refresh();
      const q = (p.search || '').toLowerCase();
      return [...a.matLibrary.presets(), ...a.matLibrary.items].filter((m) => !q || m.name.toLowerCase().includes(q) || (m.key || '').includes(q)).map(brief);
    } });
  R({ name: 'material_library_save', description: 'Save an object\'s material slot to the material library (shared by all projects).', params: { object: 'string', slot: 'number|string? slot number or material name', name: 'string?', category: 'string?' },
    run: async (a, p) => { const o = need(p.object); const m = o.userData.vf.mats[p.slot ?? 0]; if (!m) throw new Error('No such slot'); return brief(await a.matLibrary.save(m, { name: p.name || m.name, category: p.category || 'General' })); } });
  R({ name: 'material_library_apply', description: 'Apply a library material (saved name/id or preset type key) to an object: to faces (indices) as a new/reused slot, or replacing a slot.', params: { material: 'string', object: 'string', slot: 'number|string? slot number or material name', faces: 'int[]?' },
    run: async (a, p) => ({ slot: await a.matLibrary.apply(p.material, need(p.object), { slot: p.slot ?? null, faces: p.faces ? new Set(p.faces) : null }) }) });
}
