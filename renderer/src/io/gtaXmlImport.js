// Import GTA V model XML (CodeWalker / Sollumz: .ydr.xml, .yft.xml, .ydd.xml) as editable meshes,
// and pull every texture the materials use:
//   1. the .dds CodeWalker exported next to the XML (folder named after the file), else
//   2. the texture straight from the linked GTA V install (found by name in the texture catalog), else
//   3. reported as missing.
import { addGtaLights, parseGtaLights } from '../fivem/lights.js';
import { EditMesh } from '../core/EditMesh.js';
import { TexturePuller, shaderTextures, slotMissing, dirOf, sepOf, baseOf } from './texturePull.js';

export const isGtaXml = (p) => /\.(ydr|yft|ydd)\.xml$/i.test(p);

const COMP_WIDTH = { Position: 3, Normal: 3, Colour0: 4, Colour1: 4, Tangent: 4, Binormal: 4, BlendWeights: 4, BlendIndices: 4 };
const width = (n) => COMP_WIDTH[n] ?? (/^TexCoord/.test(n) ? 2 : 4);
const kids = (el, tag) => (el ? [...el.children].filter((c) => c.tagName === tag) : []);
const kid = (el, tag) => kids(el, tag)[0] || null;
const text = (el) => (el?.textContent || '').trim();
const b64ToBytes = (b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };

/** GTA shader file -> our shader key. */
function shaderKey(fileName) {
  const f = String(fileName || '').toLowerCase().replace(/\.sps$/, '');
  if (/^glass/.test(f)) return 'glass_env';
  if (/decal_dirt/.test(f)) return 'decal_dirt';
  if (/decal/.test(f)) return 'decal';
  if (/emissive/.test(f)) return 'emissivenight';
  if (/terrain/.test(f)) return 'terrain_cb_w_4lyr';
  if (/alpha|cutout|cloth/.test(f)) return 'alpha';
  return 'default';
}

/** Parse one <Drawable>-like element into { name, editMesh, shaders }. */
export function parseDrawable(d, fallbackName) {
  const name = (text(kid(d, 'Name')) || fallbackName).replace(/\.#[a-z]{2}$/i, ''); // CodeWalker writes "name.#dr"
  const sg = kid(d, 'ShaderGroup');
  const embedded = new Map(); // texture name (lower) -> FileName
  for (const it of kids(kid(sg, 'TextureDictionary'), 'Item')) embedded.set(text(kid(it, 'Name')).toLowerCase(), text(kid(it, 'FileName')) || text(kid(it, 'Name')) + '.dds');
  const shaders = kids(kid(sg, 'Shaders'), 'Item').map((s) => {
    const params = {};
    for (const p of kids(kid(s, 'Parameters'), 'Item')) {
      const n = p.getAttribute('name');
      if (p.getAttribute('type') === 'Texture') params[n] = { texture: text(kid(p, 'Name')) || null };
      else params[n] = { x: +p.getAttribute('x') || 0, y: +p.getAttribute('y') || 0, z: +p.getAttribute('z') || 0, w: +p.getAttribute('w') || 0 };
    }
    return { name: text(kid(s, 'Name')), fileName: text(kid(s, 'FileName')), params };
  });

  const positions = [], faces = [], uvs = [], faceMat = [], col0 = [], col1 = [], col2 = [];
  let hasColour = false, has1 = false, has2 = false;
  const models = kid(d, 'DrawableModelsHigh') || kid(d, 'DrawableModelsMedium') || kid(d, 'DrawableModels');
  for (const m of kids(models, 'Item')) {
    for (const g of kids(kid(m, 'Geometries'), 'Item')) {
      const shaderIndex = +kid(g, 'ShaderIndex')?.getAttribute('value') || 0;
      const vb = kid(g, 'VertexBuffer');
      const layout = [...(kid(vb, 'Layout')?.children || [])].map((c) => c.tagName);
      const data = [...(vb?.children || [])].find((c) => /^Data\d?$/.test(c.tagName));
      const idx = text(kid(kid(g, 'IndexBuffer'), 'Data')).split(/\s+/).filter(Boolean).map(Number);
      if (!data || !layout.includes('Position') || !idx.length) continue;
      const pi = layout.indexOf('Position'), ti = layout.indexOf('TexCoord0'), ci = layout.indexOf('Colour0'), c1 = layout.indexOf('Colour1');
      // Colour1 = terrain blend weights (our channel 2), otherwise channel 1
      const terrain = shaderKey(shaders[shaderIndex]?.fileName) === 'terrain_cb_w_4lyr';
      const base = positions.length;
      const vUV = [], vCol = [], vC1 = [];
      for (const line of text(data).split(/\r?\n/)) {
        if (!line.trim()) continue;
        const comps = line.trim().split(/\s{2,}/).map((c) => c.trim().split(/\s+/).map(Number));
        if (comps.length < layout.length) {
          // fallback: one flat list, split by known component widths
          const flat = line.trim().split(/\s+/).map(Number);
          comps.length = 0;
          let o = 0;
          for (const n of layout) { comps.push(flat.slice(o, o + width(n))); o += width(n); }
        }
        const p = comps[pi];
        positions.push([p[0], p[2], -p[1]]); // GTA Z-up -> app Y-up
        const t = ti >= 0 ? comps[ti] : null;
        vUV.push(t ? [t[0], 1 - t[1]] : [0, 0]); // DirectX V -> OpenGL V
        if (ci >= 0) { hasColour = true; vCol.push(comps[ci].slice(0, 4).map((x) => Math.round(x))); } else vCol.push(null);
        vC1.push(c1 >= 0 ? comps[c1].slice(0, 4).map((x) => Math.round(x)) : null);
      }
      for (let i = 0; i + 2 < idx.length; i += 3) {
        const f = [idx[i], idx[i + 1], idx[i + 2]];
        if (f.some((v) => v >= vUV.length)) continue;
        faces.push(f.map((v) => v + base));
        uvs.push(f.map((v) => vUV[v].slice()));
        col0.push(f.map((v) => vCol[v] || [255, 255, 255, 255]));
        const w = c1 >= 0 ? f.map((v) => vC1[v]) : null;
        col1.push(terrain ? null : w);
        col2.push(terrain ? w : null);
        if (w) { if (terrain) has2 = true; else has1 = true; }
        faceMat.push(shaderIndex);
      }
    }
  }
  const em = new EditMesh(positions, faces, uvs, faceMat, { ...(hasColour ? { 0: col0 } : {}), ...(has1 ? { 1: col1 } : {}), ...(has2 ? { 2: col2 } : {}) });
  em.mergeByDistance(1e-5); // GTA splits vertices at UV seams; weld so the mesh is editable (corner UVs kept)
  return { name, editMesh: em, shaders, embedded };
}

/**
 * @returns {Promise<{items:Array<{name, editMesh, mats}>, report:{textures:{folder:[],game:[],missing:[]}, drawables}}>}
 * opts.progress(msg) is called while textures are pulled.
 */
export async function importGtaXml(app, filePath, opts = {}) {
  const xml = await app.native.readFile(filePath, 'utf8');
  const base = baseOf(filePath);
  const drawables = drawablesOf(xml, base);
  const puller = new TexturePuller(app, { dirs: [dirOf(filePath) + sepOf(filePath) + base], owner: base, progress: opts.progress }); // CodeWalker: textures in a folder named after the file
  const items = [];
  for (let di = 0; di < drawables.length; di++) {
    const d = parseDrawable(drawables[di], drawables.length > 1 ? `${base}_${di}` : base);
    if (!d.editMesh.faces.length) continue;
    const list = d.shaders.length ? d.shaders : [{ params: {}, fileName: 'default.sps', name: 'default' }];
    const mats = await Promise.all(list.map(async (s, si) => {
      const tex = shaderTextures(s.params);
      const mat = { name: slotName(s, si), shader: shaderKey(s.fileName), uv: { mode: 'stored', scale: 1 }, color: '#bfbfbf', roughness: 0.7, metalness: 0 };
      if (mat.shader === 'emissivenight') mat.emissive = s.params.emissiveMultiplier?.x || 1;
      if (mat.shader === 'glass_env') mat.opacity = 0.35;
      return Object.assign(mat, await puller.patchFor(mat, tex, d.embedded));
    }));
    // a fragment keeps its lights beside its drawable
    const par = drawables[di].parentElement;
    const lights = parseGtaLights(par?.tagName === 'Fragment' ? par : drawables[di]);
    items.push({ name: d.name, lights, editMesh: d.editMesh, mats, props: { gtaXml: { path: filePath, index: di } } });
  }
  return { items, report: { textures: puller.report, drawables: items.length } };
}

const slotName = (s, si) => shaderTextures(s.params).map || `${s.name || 'shader'}_${si}`;

/** Drawables of a model XML document. */
export function drawablesOf(xml, base) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const err = doc.querySelector('parsererror');
  if (err) throw new Error('Not valid XML: ' + err.textContent.slice(0, 200));
  const root = doc.documentElement;
  let drawables = [];
  if (root.tagName === 'Drawable') drawables = [root];
  else if (root.tagName === 'Fragment') drawables = [root.querySelector('Drawable')].filter(Boolean);
  else if (root.tagName === 'DrawableDictionary') drawables = kids(root, 'Item');
  else drawables = [...root.getElementsByTagName('Drawable')];
  if (!drawables.length) throw new Error(`No drawable found in ${base} (root <${root.tagName}>)`);
  return drawables;
}

/**
 * Pull the textures that imported objects are missing. Texture names come from (in order) the slot's recorded
 * names, the model XML the object came from (or one found in the last import folder, or opts.xmlPath), and the
 * slot's own name. Textures a slot already has are kept unless opts.replace.
 * @returns {Promise<{objects, slots, textures:{folder,game,missing}, needXml:string[]}>}
 */
export async function pullTextures(app, objs, { xmlPath = null, replace = false, progress = null } = {}) {
  const out = { objects: 0, slots: 0, textures: { folder: [], game: [], missing: [] }, needXml: [] };
  const cacheXml = new Map();
  const readXml = async (p) => {
    if (!cacheXml.has(p)) cacheXml.set(p, (async () => ((await app.native.exists(p)) ? drawablesOf(await app.native.readFile(p, 'utf8'), baseOf(p)) : null))().catch(() => null));
    return cacheXml.get(p);
  };
  const importDir = app.settings.get('importDir');
  await app.gtaTextures?.init?.();
  for (const o of objs) {
    const vf = o.userData.vf;
    const stem = o.name.replace(/\.\d{3}$/, '');
    const paths = [xmlPath, vf.props.gtaXml?.path, ...(importDir ? ['ydr', 'yft', 'ydd'].map((x) => `${importDir}${sepOf(importDir)}${stem}.${x}.xml`) : [])].filter(Boolean);
    let d = null, src = null;
    for (const p of paths) {
      const list = await readXml(p);
      if (!list) continue;
      const all = list.map((e, i) => parseDrawable(e, list.length > 1 ? `${baseOf(p)}_${i}` : baseOf(p)));
      d = all.find((x) => x.name.toLowerCase() === stem.toLowerCase()) || (all.length === 1 ? all[0] : all[vf.props.gtaXml?.index ?? -1]) || null;
      if (d) { src = p; break; }
    }
    const puller = new TexturePuller(app, { dirs: src ? [dirOf(src) + sepOf(src) + baseOf(src)] : [], owner: stem, progress });
    // slot -> shader: same position and name first, then by name
    const shaderFor = (m, i) => {
      if (!d) return null;
      const nm = m.name.replace(/\.\d{3}$/, '').toLowerCase();
      const hit = (s, si) => s && [slotName(s, si), `${s.name || 'shader'}_${si}`].some((x) => x.toLowerCase() === nm);
      return hit(d.shaders[i], i) ? d.shaders[i] : d.shaders.find((s, si) => hit(s, si)) || (vf.mats.length === d.shaders.length ? d.shaders[i] : null);
    };
    let changed = false, unknown = false;
    await Promise.all(vf.mats.map(async (m, i) => {
      const s = shaderFor(m, i);
      let tex = s ? shaderTextures(s.params) : m.tex || null;
      if (!tex && !m.map) {
        const nm = m.name.replace(/\.\d{3}$/, '').toLowerCase();
        if (app.gtaTextures?.entries?.().some((e) => e._name === nm)) tex = { map: nm, normalMap: null, specMap: null, layers: null };
        else if (!/^material$/i.test(nm)) unknown = true;
      }
      if (!tex || !(replace || slotMissing(m, tex))) return;
      const patch = await puller.patchFor(replace ? { ...m, map: null, normalMap: null, specMap: null, layers: null } : m, tex, d?.embedded);
      if (s && (!m.shader || m.shader === 'default')) { const k = shaderKey(s.fileName); if (k !== 'default') patch.shader = k; }
      if (patch.map || patch.normalMap || patch.specMap || patch.layers?.some((l) => l.map)) { Object.assign(m, patch); changed = true; out.slots++; }
    }));
    // terrain blend weights (older imports did not keep them); only when the mesh is unchanged since import
    const em = vf.editMesh;
    if (d && vf.mats.some((m) => m.layers) && !em.colors[2] && d.editMesh.colors[2]
      && d.editMesh.faces.length === em.faces.length && d.editMesh.faceMat.every((x, i) => x === em.faceMat[i])) {
      em.colors[2] = d.editMesh.colors[2];
      changed = true;
    }
    if (src && changed) vf.props.gtaXml = { path: src, index: vf.props.gtaXml?.index ?? 0 };
    if (changed) { out.objects++; app.sm._rebuildMaterials(o); app.sm.updateGeometry(o); app.sm.emit('material', o); }
    if (unknown && !d) out.needXml.push(o.name);
    for (const k of ['folder', 'game', 'missing']) out.textures[k].push(...puller.report[k]);
  }
  for (const k of ['folder', 'game', 'missing']) out.textures[k] = [...new Set(out.textures[k])];
  return out;
}

// ---------------------------------------------------------------------------------------------
// Vanilla props straight from the game (no CodeWalker): vf-gtatex `model` -> editable mesh.
const f32 = (b64) => new Float32Array(b64ToBytes(b64).buffer);
const u16 = (b64) => new Uint16Array(b64ToBytes(b64).buffer);

/**
 * Build (don't place) a GTA V model by archetype name: editable mesh + material slots with textures.
 * Textures embedded in the model come with it; others are pulled from the game via the texture catalog.
 * @returns {Promise<{ name, editMesh, mats, textures:{model:[],game:[],missing:[]}, tris, file }>}
 */
export async function buildGtaModel(app, name, { progress, texsize = 4096 } = {}) {
  const gt = app.gtaTextures;
  if (!app.native.gtatex?.model) throw new Error('Restart Vertex Forge to enable game model import');
  if (!gt?.toolOk || !gt?.gameDir) throw new Error('Link your GTA V folder first (Library → GTA V Textures → Link game folder)');
  progress?.(`Reading ${name} from GTA V…`);
  const r = await app.native.gtatex.model(gt.gameDir, gt.toolPath, { name, texsize });
  const doc = JSON.parse(await app.native.readFile(r.file, 'utf8'));
  const report = { model: [], game: [], missing: [] };

  // one material slot per (texture, shader) pair
  const slotKey = (m) => `${(m.texture || '').toLowerCase()}|${shaderKey(m.shader)}`;
  const slots = new Map();
  const positions = [], faces = [], uvs = [], faceMat = [];
  for (const m of doc.meshes || []) {
    const key = slotKey(m);
    if (!slots.has(key)) slots.set(key, { index: slots.size, texture: m.texture, shader: shaderKey(m.shader) });
    const slot = slots.get(key).index;
    const P = f32(m.pos), U = m.uv ? f32(m.uv) : null, I = u16(m.idx);
    const base = positions.length;
    for (let i = 0; i < P.length; i += 3) positions.push([P[i], P[i + 2], -P[i + 1]]); // GTA Z-up -> Y-up
    for (let i = 0; i + 2 < I.length; i += 3) {
      const f = [I[i], I[i + 1], I[i + 2]];
      if (f[0] === f[1] || f[1] === f[2] || f[0] === f[2]) continue;
      faces.push(f.map((v) => v + base));
      uvs.push(f.map((v) => (U ? [U[2 * v], 1 - U[2 * v + 1]] : [0, 0]))); // DirectX V -> OpenGL V
      faceMat.push(slot);
    }
  }
  if (!faces.length) throw new Error(`${name} has no geometry`);
  const em = new EditMesh(positions, faces, uvs, faceMat);
  em.mergeByDistance(1e-5);

  const mats = [];
  for (const s of [...slots.values()].sort((a, b) => a.index - b.index)) {
    const mat = { name: s.texture || `${name}_${s.index}`, shader: s.shader, uv: { mode: 'stored', scale: 1 }, color: '#bfbfbf', roughness: 0.7, metalness: 0 };
    if (s.shader === 'glass_env') mat.opacity = 0.35;
    if (s.texture) {
      const emb = doc.textures?.[s.texture] || Object.entries(doc.textures || {}).find(([n]) => n.toLowerCase() === s.texture.toLowerCase())?.[1];
      if (emb?.png) {
        mat.map = 'data:image/png;base64,' + emb.png;
        report.model.push(s.texture);
      } else {
        const entry = gt.entries().find((x) => x._name === s.texture.toLowerCase());
        if (entry) {
          progress?.(`Pulling ${s.texture} from GTA V…`);
          try {
            const info = await gt.previewInfo(entry);
            mat.map = info.dataURL;
            mat.gta = { ytd: entry.ytd, name: entry.name, embed: false };
            if (info.hasAlpha && mat.shader === 'default') mat.shader = 'alpha';
            report.game.push(s.texture);
          } catch { report.missing.push(s.texture); }
        } else report.missing.push(s.texture);
      }
      if (mat.map) mat.color = '#ffffff';
    }
    mats.push(mat);
  }

  return { name, editMesh: em, mats, lights: doc.lights || [], textures: report, tris: doc.tris, file: doc.file };
}

/**
 * Import a GTA V model (prop archetype name) as an editable object.
 * position: app-space point ([x,y,z] or Vector3); default = where the camera aims. Placement to GTA
 * world coordinates is done by App.placeImported.
 */
export async function importGtaModel(app, name, { position = null, progress } = {}) {
  const built = await buildGtaModel(app, name, { progress });
  if (app.mode === 'edit') app.setMode('object');
  const obj = app.sm.addMesh(built.editMesh, { name, mats: built.mats });
  const p = position || app.library?.defaultDropPoint?.();
  if (p) obj.position.set(p.x ?? p[0], p.y ?? p[1], p.z ?? p[2]);
  app.sm.updateGeometry(obj);
  obj.userData.gtaLights = built.lights;
  addGtaLights(app, [obj]);
  app.sm.select([obj]);
  app.commit('Import ' + name);
  return { object: obj, report: { textures: built.textures, tris: built.tris, file: built.file } };
}

/** MCP / script commands for importing GTA models. */
export function registerGtaImportCommands(app) {
  app.commands.register({ name: 'pull_textures', description: 'Pull the textures imported GTA models are missing (from the exported .dds folder, else the linked GTA V). objects: names (default: selection, else everything). xml: the model .ydr/.yft/.ydd .xml to read texture names from. replace: reload textures the slots already have.', params: { objects: 'string[]?', xml: 'string?', replace: 'bool?' },
    run: async (a, p) => {
      const objs = p.objects ? p.objects.map((n) => { const o = a.sm.resolve(n); if (!o) throw new Error('Object not found: ' + n); return o; }) : a.sm.selection.length ? a.sm.selection : a.sm.objects;
      const r = await pullTextures(a, [...objs], { xmlPath: p.xml || null, replace: !!p.replace });
      if (r.objects) a.commit('Pull textures');
      return r;
    } });
  app.commands.register({ name: 'gta_locate', description: "Find where GTA V's map files place a model (archetype name): GTA position, rotation [w,x,y,z] (true), scale, ymap. First call indexes the whole map (minutes), then it is cached.", params: { name: 'string' },
    run: async (a, p) => { const gt = a.gtaTextures; if (!gt?.toolOk) throw new Error('Link the GTA V folder first'); return a.native.gtatex.locate(gt.gameDir, gt.toolPath, { name: p.name }); } });
  app.commands.register({ name: 'gta_place_at_map_location', description: 'Move an imported GTA model object to where the game map places it (nearest placement to the camera, or index).', params: { object: 'string', name: 'string? archetype (default: object name)', index: 'number?' },
    run: async (a, p) => { const o = a.sm.resolve(p.object); if (!o) throw new Error('Object not found: ' + p.object); const ok = await a.placeFromGameMap([o], p.name || null, (list) => list[p.index ?? 0]); if (ok) a.commit('Place at map location'); return { placed: ok, position: o.position.toArray() }; } });
  app.commands.register({ name: 'gta_prop_import', description: 'Import a vanilla GTA V prop (archetype name, e.g. prop_chair_01a) from the linked game as an editable mesh with its textures. position = world point (Y-up); default = where the camera aims.', params: { name: 'string', position: '[x,y,z]?', gta_position: '[X,Y,Z]? GTA world coords', heading: 'number? deg' },
    run: async (a, p) => { if (p.gta_position) { const os = await a.importWithOptions({ source: 'prop', prop: p.name, worldCoords: true, gtaPos: p.gta_position, heading: p.heading || 0 }); const o = os?.[0]; if (!o) throw new Error('Import failed'); return { name: o.name, id: o.userData.vf.id, slots: o.userData.vf.mats.length, tris: o.userData.vf.editMesh.triangleCount(), position: o.position.toArray() }; }
      const o = await a.importGtaProp(p.name, p.position || null); return { name: o.name, id: o.userData.vf.id, slots: o.userData.vf.mats.length, tris: o.userData.vf.editMesh.triangleCount() }; } });
}
