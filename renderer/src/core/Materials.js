// Materials — material slots, types, texture assignment, UV baking, decals and vertex colours.
// Exposed as app.materials (also used by the game-texture browser and MCP).
import * as THREE from 'three';
import { MATERIAL_TYPES, typePatch } from './materialTypes.js';

export class Materials {
  constructor(app) {
    this.app = app;
  }

  /** Built-in types + user types saved in settings. */
  types() {
    const custom = this.app.settings.get('customMaterialTypes') || [];
    const keys = new Set(custom.map((t) => t.key));
    return [...MATERIAL_TYPES.filter((t) => !keys.has(t.key)), ...custom.map((t) => ({ ...t, custom: true }))];
  }
  type(key) { return this.types().find((t) => t.key === key) || null; }

  saveCustomType(slotMat, key, label) {
    const list = (this.app.settings.get('customMaterialTypes') || []).filter((t) => t.key !== key);
    list.push({ key, label: label || key, shader: slotMat.shader, uvScale: slotMat.uv?.scale ?? 1, color: slotMat.color, roughness: slotMat.roughness, metalness: slotMat.metalness, opacity: slotMat.opacity, emissive: slotMat.emissive });
    this.app.settings.set('customMaterialTypes', list);
  }

  /** Find a slot on obj with this type key, or create one. Returns slot index. */
  slotForType(obj, key) {
    const vf = obj.userData.vf;
    const i = vf.mats.findIndex((m) => m.key === key);
    if (i >= 0) return i;
    const t = this.type(key);
    if (!t) throw new Error(`Unknown material type "${key}"`);
    // reuse the default untouched first slot
    if (vf.mats.length === 1 && !vf.mats[0].key && !vf.mats[0].map && vf.mats[0].name === 'Material') {
      this.app.sm.setMaterial(obj, typePatch(t), 0);
      return 0;
    }
    return this.app.sm.addMaterialSlot(obj, typePatch(t));
  }

  applyType(obj, slot, key) {
    const t = this.type(key);
    if (!t) throw new Error(`Unknown material type "${key}"`);
    const keepMap = obj.userData.vf.mats[slot]?.map;
    this.app.sm.setMaterial(obj, { ...typePatch(t), map: keepMap ?? null }, slot);
  }

  /** Assign faces to a slot (creating a slot for a type key if a key string is given). */
  assign(obj, faceSet, slotOrKey) {
    const slot = typeof slotOrKey === 'string' ? this.slotForType(obj, slotOrKey) : slotOrKey;
    this.app.sm.assignFaces(obj, faceSet, slot);
    return slot;
  }

  /** Called by the texture browser / MCP. */
  applyTexture(obj, slot = 0, { dataURL, hasAlpha = false, gta = null, kind = 'map' } = {}) {
    const vf = obj.userData.vf;
    if (!vf.mats[slot]) slot = 0;
    const patch = { [kind]: dataURL };
    if (kind === 'map') {
      patch.gta = gta || null;
      if (vf.mats[slot].color === '#bfbfbf') patch.color = '#ffffff'; // untinted texture
      if (hasAlpha && vf.mats[slot].shader === 'default') patch.shader = 'alpha';
    }
    this.app.sm.setMaterial(obj, patch, slot);
    this.app.commit('Texture');
    return slot;
  }

  /** Write the current projected UVs into stored UVs (and switch the slot to 'stored'). */
  bakeUVs(obj, slots = null) {
    const vf = obj.userData.vf;
    const m = vf.editMesh;
    obj.updateMatrixWorld(true);
    const list = slots ?? vf.mats.map((_, i) => i);
    for (const s of list) {
      const uvOpt = vf.mats[s].uv;
      const faces = new Set(m.faceMat.map((fm, i) => (fm === s ? i : -1)).filter((i) => i >= 0));
      m.bakeUVs(faces, uvOpt, obj.matrixWorld);
      vf.mats[s].uv = { ...uvOpt, mode: 'stored' };
    }
    this.app.sm._rebuildMaterials(obj);
    this.app.sm.updateGeometry(obj);
  }

  faceCounts(obj) {
    const c = obj.userData.vf.mats.map(() => 0);
    for (const fm of obj.userData.vf.editMesh.faceMat) if (c[fm] != null) c[fm]++;
    return c;
  }

  /**
   * Decal: copy faces as a separate object pushed `offset` metres out along their normals,
   * with a decal material (grime, streaks). Returns the new object.
   */
  makeDecal(obj, faceSet, { offset = 0.015, type = 'grime', name = null } = {}) {
    const a = this.app;
    const src = obj.userData.vf.editMesh;
    const part = src.extractFaces(faceSet);
    // push each vertex out along the average normal of its faces
    const acc = part.positions.map(() => new THREE.Vector3());
    const n = new THREE.Vector3();
    part.faces.forEach((f, fi) => { part.faceNormal(fi, n); f.forEach((v) => acc[v].add(n)); });
    // offset is in world metres; convert to local using the object's scale
    const s = obj.getWorldScale(new THREE.Vector3());
    part.positions = part.positions.map((p, i) => {
      const d = acc[i].lengthSq() ? acc[i].normalize() : acc[i];
      return [p[0] + d.x * offset / s.x, p[1] + d.y * offset / s.y, p[2] + d.z * offset / s.z];
    });
    part.faceMat = part.faces.map(() => 0);
    const t = this.type(type) || this.type('grime');
    const o = a.sm.addMesh(part, { name: name || `${obj.name}_${t.key}`, mats: [typePatch(t)] });
    o.position.copy(obj.position); o.quaternion.copy(obj.quaternion); o.scale.copy(obj.scale);
    a.sm.updateGeometry(o);
    return o;
  }

  // ---------- vertex colours ----------
  /** Set colour on face corners. target: { faces?:Set, verts?:Set } (verts = every corner using them). */
  paintColor(obj, channel, rgba, { faces = null, verts = null } = {}) {
    const m = obj.userData.vf.editMesh;
    m._sync();
    if (!m.colors[channel]) m.colors[channel] = m.faces.map(() => null);
    const layer = m.colors[channel];
    const def = channel === 0 ? [255, 255, 255, 255] : [0, 0, 0, 255];
    m.faces.forEach((f, fi) => {
      const whole = faces ? faces.has(fi) : !verts;
      if (!whole && !(verts && f.some((v) => verts.has(v)))) return;
      if (!layer[fi]) layer[fi] = f.map(() => def.slice());
      f.forEach((v, c) => { if (whole || verts.has(v)) layer[fi][c] = rgba.slice(); });
    });
    this.app.sm.updateGeometry(obj);
  }

  clearColor(obj, channel) {
    delete obj.userData.vf.editMesh.colors[channel];
    this.app.sm.updateGeometry(obj);
  }

  /** Average colour of a channel over faces (for inspection). */
  sampleColor(obj, channel, faces = null) {
    const m = obj.userData.vf.editMesh;
    const layer = m.colors[channel];
    if (!layer) return null;
    const sum = [0, 0, 0, 0];
    let n = 0;
    layer.forEach((cs, fi) => { if (!cs || (faces && !faces.has(fi))) return; for (const c of cs) { for (let k = 0; k < 4; k++) sum[k] += c[k]; n++; } });
    return n ? sum.map((x) => Math.round(x / n)) : null;
  }
}

/** MCP / script commands. */
export function registerMaterialCommands(app) {
  const R = (c) => app.commands.register(c);
  const need = (ref) => { const o = app.sm.resolve(ref); if (!o) throw new Error('Object not found: ' + ref); return o; };
  const brief = (m) => ({ ...m, map: m.map ? '[texture]' : null, normalMap: m.normalMap ? '[texture]' : null, specMap: m.specMap ? '[texture]' : null });
  const facesOf = (o, p) => {
    if (p.faces) return new Set(p.faces);
    if (p.normal) {
      o.updateMatrixWorld();
      const em = o.userData.vf.editMesh, nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
      const want = new THREE.Vector3().fromArray(p.normal).normalize(), cos = Math.cos(THREE.MathUtils.degToRad(p.tolerance_deg ?? 10));
      return new Set(em.faces.map((_, i) => i).filter((i) => em.faceNormal(i).applyMatrix3(nm).normalize().dot(want) >= cos));
    }
    return new Set(o.userData.vf.editMesh.faces.keys());
  };

  R({ name: 'material_types', description: 'List material types (wall, ext_wall, floor, glass, grime, signlit…) with shader, tile size (uvScale m) and default collision material.', run: (a) => a.materials.types() });
  R({ name: 'material_list', description: 'Material slots of an object with face counts.', params: { object: 'string' },
    run: (a, p) => { const o = need(p.object); const c = a.materials.faceCounts(o); return o.userData.vf.mats.map((m, i) => ({ slot: i, faces: c[i], ...brief(m) })); } });
  R({ name: 'material_assign', description: 'Assign faces to a material slot, or to a material type key (creates the slot). Faces: indices, or all faces facing `normal` (world, Y-up), or all faces.', params: { object: 'string', slot: 'number|string? slot number or material name', type: 'string? material type key', faces: 'int[]?', normal: '[x,y,z]?', tolerance_deg: 'number?' },
    run: (a, p) => {
      const o = need(p.object), n = o.userData.vf.mats.length;
      if (p.type == null && !(Number.isInteger(p.slot ?? 0) && (p.slot ?? 0) >= 0 && (p.slot ?? 0) < n)) throw new Error(`${o.name} has no material slot ${p.slot} (it has ${n}, counted from 0). Add one with material_add.`);
      const slot = a.materials.assign(o, facesOf(o, p), p.type ?? p.slot ?? 0);
      a.commit('Assign material');
      return { slot, material: brief(o.userData.vf.mats[slot]) };
    } });
  R({ name: 'material_set', description: 'Edit a material slot: name, type (applies preset), color, roughness, metalness, opacity, shader, emissive, uv_mode (stored|world|box), uv_scale (m per tile), double_sided, texture_path / normal_path / spec_path (image files).',
    params: { object: 'string', slot: 'number|string? slot number or material name', name: 'string?', type: 'string?', color: '#hex?', roughness: 'number?', metalness: 'number?', opacity: 'number?', shader: 'string?', emissive: 'number?', uv_mode: 'string?', uv_scale: 'number?', double_sided: 'bool?', texture_path: 'string?', normal_path: 'string?', spec_path: 'string?' },
    run: async (a, p) => {
      const o = need(p.object), slot = p.slot ?? 0;
      if (!o.userData.vf.mats[slot]) throw new Error(`Slot ${slot} does not exist (object has ${o.userData.vf.mats.length})`);
      if (p.type) a.materials.applyType(o, slot, p.type);
      const patch = {};
      for (const [k, v] of [['name', p.name], ['color', p.color], ['roughness', p.roughness], ['metalness', p.metalness], ['opacity', p.opacity], ['shader', p.shader], ['emissive', p.emissive], ['doubleSided', p.double_sided]]) if (v != null) patch[k] = v;
      if (p.uv_mode || p.uv_scale) patch.uv = { ...(p.uv_mode ? { mode: p.uv_mode } : {}), ...(p.uv_scale ? { scale: p.uv_scale } : {}) };
      for (const [k, path] of [['map', p.texture_path], ['normalMap', p.normal_path], ['specMap', p.spec_path]]) {
        if (!path) continue;
        const ext = path.split('.').pop().toLowerCase();
        patch[k] = `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,` + (await a.native.readFile(path, 'base64'));
      }
      a.sm.setMaterial(o, patch, slot);
      a.commit('Material');
      return brief(o.userData.vf.mats[slot]);
    } });
  R({ name: 'material_add', description: 'Add a material slot (optionally from a type key). Returns its index.', params: { object: 'string', type: 'string?', name: 'string?' },
    run: (a, p) => {
      const o = need(p.object);
      const slot = p.type ? a.materials.slotForType(o, p.type) : a.sm.addMaterialSlot(o, { name: p.name || 'Material' });
      if (p.name) a.sm.setMaterial(o, { name: p.name }, slot);
      a.commit('Add material');
      return { slot };
    } });
  R({ name: 'material_remove', description: 'Remove a material slot (its faces move to the previous slot).', params: { object: 'string', slot: 'number|string slot number or material name' },
    run: (a, p) => { const o = need(p.object); a.sm.removeMaterialSlot(o, p.slot); a.commit('Remove material'); return { slots: o.userData.vf.mats.length }; } });
  R({ name: 'uv_bake', description: 'Bake projected (world/box) UVs into stored UVs so they no longer change when the object moves.', params: { object: 'string', slots: 'int[]?' },
    run: (a, p) => { const o = need(p.object); a.materials.bakeUVs(o, p.slots); a.commit('Bake UVs'); return { ok: true }; } });
  R({ name: 'make_decal', description: 'Copy faces into a decal object pushed out along their normals (default 1.5 cm) with a decal material (type grime or shadow).', params: { object: 'string', faces: 'int[]?', normal: '[x,y,z]?', offset: 'number?', type: 'string?', name: 'string?' },
    run: (a, p) => { const o = need(p.object); const d = a.materials.makeDecal(o, facesOf(o, p), { offset: p.offset ?? 0.015, type: p.type || 'grime', name: p.name }); a.commit('Decal'); return { name: d.name, id: d.userData.vf.id }; } });
  R({ name: 'vertex_color_paint', description: 'Set vertex colour (RGBA 0-255) on a channel (0 = interior ambient, e.g. [0,140,0,255]; 2 = terrain blend). Target faces (indices), verts, or the whole object.', params: { object: 'string', channel: 'number', color: '[r,g,b,a]', faces: 'int[]?', verts: 'int[]?' },
    run: (a, p) => {
      const o = need(p.object);
      a.materials.paintColor(o, p.channel, p.color.length === 3 ? [...p.color, 255] : p.color, { faces: p.faces ? new Set(p.faces) : null, verts: p.verts ? new Set(p.verts) : null });
      a.commit('Vertex colour');
      return { average: a.materials.sampleColor(o, p.channel) };
    } });
  R({ name: 'vertex_color_view', description: 'Viewport inspection of a vertex-colour channel (0, 1, 2) or null to turn off.', params: { channel: 'number|null' },
    run: (a, p) => { a.sm.setVertexColorView(p.channel ?? null); a.events.emit('scene'); return { channel: a.sm.vertexColorView }; } });
}
