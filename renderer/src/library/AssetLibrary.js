// AssetLibrary — a folder of reusable meshes shared by every project.
//
// Folder layout (default: Documents/Vertex Forge Library):
//   <id>.vfasset      full data: { format, version, name, category, objects:[serialized objects] }
//   <id>.meta.json    small index entry: { id, name, category, tags, tris, verts, objects, created, updated, thumbnail }
// Listing reads only the .meta.json files, so big libraries stay quick.
import { finalMesh } from '../core/modifiers.js';
import * as THREE from 'three';
import { EditMesh } from '../core/EditMesh.js';
import { Events } from '../core/Events.js';

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'asset';
const join = (dir, f) => dir.replace(/[\\/]+$/, '') + '/' + f;

export class AssetLibrary extends Events {
  constructor(app) {
    super();
    this.app = app;
    this.items = [];
    this.dir = null;
  }

  async init() {
    let dir = this.app.settings.get('libraryDir');
    if (!dir) {
      const info = await this.app.native.info();
      dir = join(info.documents, 'Vertex Forge Library');
    }
    await this.setDir(dir, false);
  }

  async setDir(dir, persist = true) {
    this.dir = dir.replace(/\\/g, '/');
    await this.app.native.mkdir(this.dir);
    if (persist) this.app.settings.set('libraryDir', this.dir);
    await this.refresh();
  }

  async refresh() {
    const files = await this.app.native.list(this.dir, '.meta.json');
    const out = [];
    for (const f of files) {
      try { out.push(JSON.parse(await this.app.native.readFile(join(this.dir, f), 'utf8'))); }
      catch (e) { console.warn('[library] bad meta', f, e); }
    }
    out.sort((a, b) => (a.category || '').localeCompare(b.category || '') || a.name.localeCompare(b.name));
    this.items = out;
    this.emit('change', this.items);
    return this.items;
  }

  categories() { return [...new Set(this.items.map((i) => i.category || 'General'))].sort(); }

  find(ref) {
    if (!ref) return null;
    const r = String(ref).toLowerCase();
    return this.items.find((i) => i.id === ref) || this.items.find((i) => i.name.toLowerCase() === r) || null;
  }

  /** Save objects as one asset. Returns its meta entry. */
  async save(objects, { name, category = 'General', tags = [], overwrite = null } = {}) {
    if (!objects?.length) throw new Error('Select one or more objects to save to the library');
    const a = this.app;
    if (a.mode === 'edit') a.setMode('object');
    // store relative to the group's bottom-centre so assets drop neatly onto surfaces
    const box = new THREE.Box3();
    objects.forEach((o) => box.expandByObject(o));
    const anchor = box.getCenter(new THREE.Vector3()); anchor.y = box.min.y;
    const data = objects.map((o) => {
      const j = a.sm.serializeObject(o);
      j.srcId = j.id; delete j.id;
      j.position = [j.position[0] - anchor.x, j.position[1] - anchor.y, j.position[2] - anchor.z];
      return j;
    });
    const existing = overwrite ? this.find(overwrite) : null;
    const id = existing?.id || `${slug(name || objects[0].name)}_${Date.now().toString(36)}`;
    const now = new Date().toISOString();
    let tris = 0, verts = 0;
    objects.forEach((o) => { const m = finalMesh(o); tris += m.triangleCount(); verts += m.vertexCount; });
    const meta = {
      id, name: name || existing?.name || objects[0].name, category: category || existing?.category || 'General', tags,
      tris, verts, objects: objects.length, created: existing?.created || now, updated: now,
      size: box.getSize(new THREE.Vector3()).toArray().map((v) => Math.round(v * 1000) / 1000),
      thumbnail: a.viewport.renderThumbnail(objects, 192),
    };
    await a.native.writeFile(join(this.dir, id + '.vfasset'), JSON.stringify({ format: 'vertex-forge-asset', version: 1, name: meta.name, category: meta.category, objects: data }));
    await a.native.writeFile(join(this.dir, id + '.meta.json'), JSON.stringify(meta));
    await this.refresh();
    return meta;
  }

  /** Insert an asset into the scene. position = world point for the asset's bottom-centre. */
  async insert(ref, { position = null, select = true } = {}) {
    const meta = this.find(ref);
    if (!meta) throw new Error(`Library asset not found: ${ref}`);
    const a = this.app;
    if (a.mode === 'edit') a.setMode('object');
    const data = JSON.parse(await a.native.readFile(join(this.dir, meta.id + '.vfasset'), 'utf8'));
    const target = position ? new THREE.Vector3().fromArray(position) : this.defaultDropPoint();
    const created = data.objects.map((j) => {
      const o = a.sm.addMesh(EditMesh.fromJSON(j.mesh), { name: j.name, kind: j.kind, mats: j.mats, mat: j.mat, props: j.props, locked: false });
      o.position.fromArray(j.position).add(target);
      o.quaternion.fromArray(j.quaternion);
      o.scale.fromArray(j.scale);
      o.visible = j.visible !== false;
      return o;
    });
    a.modifiers.remap(new Map(created.map((o, i) => [data.objects[i].srcId, o])));
    if (select) a.sm.select(created);
    a.commit('Insert ' + meta.name);
    a.toast(`Inserted "${meta.name}"`);
    return created;
  }

  /** Where the camera is aiming: the surface hit or the ground, else in front. */
  defaultDropPoint() {
    const vp = this.app.viewport;
    const f = vp.fly.forward();
    const rc = new THREE.Raycaster(vp.camera.position.clone(), f);
    const hit = rc.intersectObjects(this.app.sm.objects.filter((o) => o.visible), false)[0];
    if (hit && hit.distance < 60) return hit.point;
    const g = new THREE.Ray(vp.camera.position, f).intersectPlane(vp.groundPlane(), new THREE.Vector3());
    if (g && g.distanceTo(vp.camera.position) < 60) return g;
    const p = vp.camera.position.clone().addScaledVector(f, 6);
    p.y = Math.max(+this.app.settings.get('gridHeight') || 0, p.y);
    return p;
  }

  async update(ref, patch) {
    const meta = this.find(ref);
    if (!meta) throw new Error(`Library asset not found: ${ref}`);
    Object.assign(meta, patch, { updated: new Date().toISOString() });
    await this.app.native.writeFile(join(this.dir, meta.id + '.meta.json'), JSON.stringify(meta));
    await this.refresh();
    return meta;
  }

  async remove(ref) {
    const meta = this.find(ref);
    if (!meta) throw new Error(`Library asset not found: ${ref}`);
    await this.app.native.remove(join(this.dir, meta.id + '.vfasset'));
    await this.app.native.remove(join(this.dir, meta.id + '.meta.json'));
    await this.refresh();
    return meta;
  }

  openFolder() { return this.app.native.openPath(this.dir); }
}


/** MCP / script commands for the library. */
export function registerLibraryCommands(app) {
  const R = (c) => app.commands.register(c);
  const brief = ({ thumbnail, ...m }) => m;
  R({ name: 'library_list', description: 'List assets in the mesh library (shared by all projects). Optional search text / category.', params: { search: 'string?', category: 'string?' },
    run: async (a, p) => {
      await a.library.refresh();
      const q = (p.search || '').toLowerCase();
      return { folder: a.library.dir, categories: a.library.categories(), assets: a.library.items
        .filter((i) => (!p.category || i.category === p.category) && (!q || i.name.toLowerCase().includes(q) || (i.tags || []).some((t) => t.toLowerCase().includes(q))))
        .map(brief) };
    } });
  R({ name: 'library_save', description: 'Save objects to the library as one reusable asset (stored relative to their bottom-centre). Replaces an asset with the same name only if overwrite=true.', params: { objects: 'string[]', name: 'string', category: 'string?', tags: 'string[]?', overwrite: 'bool?' },
    run: async (a, p) => {
      const objs = p.objects.map((r) => { const o = a.sm.resolve(r); if (!o) throw new Error('Object not found: ' + r); return o; });
      const existing = a.library.find(p.name);
      if (existing && !p.overwrite) throw new Error('An asset named "' + existing.name + '" exists; pass overwrite:true to replace it');
      return brief(await a.library.save(objs, { name: p.name, category: p.category || 'General', tags: p.tags || [], overwrite: existing?.id }));
    } });
  R({ name: 'library_insert', description: 'Insert a library asset (by name or id). position = world point (Y-up) for its bottom-centre; default = where the camera aims.', params: { asset: 'string', position: '[x,y,z]?' },
    run: async (a, p) => (await a.library.insert(p.asset, { position: p.position })).map((o) => ({ id: o.userData.vf.id, name: o.name, position: o.position.toArray() })) });
  R({ name: 'library_delete', description: 'Delete an asset from the library folder.', params: { asset: 'string' },
    run: async (a, p) => brief(await a.library.remove(p.asset)) });
}
