// FiveM resource exporter: scene → CodeWalker XML (.ydr.xml / .ybn.xml / .ytyp.xml / .ymap.xml),
// _manifest.ymf (XML), embedded DDS textures, fxmanifest.lua and README.txt.
//
// Textures (textureMode 'embed', the default): every drawable embeds its textures in the ydr
// (<ShaderGroup><TextureDictionary>, Sollumz "embedded" textures); the DDS files go to
// stream/<ydr name>/<texture>.dds, the folder CodeWalker's XML import reads them from. The archetype
// textureDictionary stays empty, except for materials that reference a vanilla texture without
// embedding (mat.gta && !mat.gta.embed): then it is the vanilla ytd name. textureMode 'png-stubs' is the
// old behaviour (PNG + .ytd.xml stub per drawable, converted by hand).
//
// Multi-material: buildExportMesh(...).groups [{mat, start, count}] + mats[] → one Geometry per group
// (split again at 65535 vertices), shaders de-duplicated by identical material. Without `groups`
// the whole mesh is one group using `mat`.
//
// The user converts the XML to binary in CodeWalker (see README.txt written next to the files).
//
// Space conventions
//  - Drawables (and MLO rooms / portals / entities) are written in LOCAL space relative to the MLO
//    origin (sceneData.originGta), Z-up, metres. Drawable entities are then placed at the origin
//    (MLO: entity at 0,0,0 inside the MLO; plain map: ymap entity at originGta).
//  - Standalone .ybn static collision is NOT attached to an entity: the game loads it at its own
//    coordinates, so by default it is written in GTA WORLD space (local + originGta). This differs
//    from the wishlist line "collision is also in local space"; pass collisionSpace:'local' to get
//    local coordinates (only correct if the MLO origin is 0,0,0). See report.notes.
//
// Rotation conventions: see xml/ytyp.js header. Defaults follow CodeWalker + Sollumz (MLO entity
// rotations stored inverted); inverted is confirmed in game (garage MLO, 31 props); 'raw' is kept only as an escape hatch.

import { finalMesh } from '../core/modifiers.js';
import { buildReplacements } from './gtaReplace.js';
import { gtaLight, exportedLights } from './lights.js';
import { roomAt } from './mlo.js';
import { assignCollisionRooms } from './collisionRooms.js';
import * as THREE from 'three';
import { buildExportMesh } from '../io/optimize.js';
import * as model from './model.js';
import { DEFAULT_ROOM_TIMECYCLE } from './timecycles.js';
import { toGta, quatToGta } from './coords.js';
import { sanitizeName, aabb } from './xml/xmlUtil.js';
import { buildYdr, INTERIOR_COLOUR0, EXTERIOR_COLOUR0, SHADER_DEFS, SHADER_NAMES } from './xml/ydr.js';
import { buildYbn, writeDoorBound } from './xml/ybn.js';
import { doorOf, doorFrame, DOOR_KINDS, DOOR_ARCHETYPE_FLAGS, DOOR_COLOUR0 } from './doors.js';
import { buildYtyp } from './xml/ytyp.js';
import { buildYmap } from './xml/ymap.js';
import { buildFxmanifest } from './xml/fxmanifest.js';
import { buildYmfXml } from './xml/ymf.js';
import { parseDataUrl, pngInfo, solidColourPng, buildYtdXml, bytesToBase64 } from './xml/texture.js';
import { encodeDDS, parseDDSHeader, resizeToPowerOfTwo, pickFormat, hasAlphaChannel, decodeImage } from '../io/dds.js';

const STATIC_FLAGS = 1572896;
const BUDGETS = model.BUDGETS || { drawableTris: 25000, collisionTris: 4000, maxNameLength: 63 };
const getF = (o) => model.getFivem(o) || {};
const typeOf = (o) => getF(o).type || 'drawable';
const isExterior = (n) => (model.isExteriorRoom ? model.isExteriorRoom(n) : (!n || n === 'exterior' || n === 'limbo'));

/** GTA → app point (inverse of coords.toGta). */
const gtaToApp = (g) => [g[0], g[2], -g[1]];

/** Object mesh in local GTA space (relative to originGta), plus winding flip flag. */
function localMeshGta(obj, originGta) {
  obj.updateMatrixWorld(true);
  const em = finalMesh(obj);
  const v = new THREE.Vector3();
  const positions = em.positions.map((p) => {
    const g = toGta(v.fromArray(p).applyMatrix4(obj.matrixWorld));
    return [g[0] - originGta[0], g[1] - originGta[1], g[2] - originGta[2]];
  });
  return { em, positions, flip: obj.matrixWorld.determinant() < 0 };
}

/** Triangulated, welded collision mesh with a material per triangle. */
function collisionMeshFor(obj, originGta, offset) {
  const f = getF(obj);
  const { em, positions, flip } = localMeshGta(obj, originGta);
  const map = new Map();
  const P = [], I = [], M = [];
  const q = (x) => Math.round(x * 1e4);
  const vid = (vi) => {
    const p = positions[vi];
    const k = `${q(p[0])},${q(p[1])},${q(p[2])}`;
    let id = map.get(k);
    if (id === undefined) { id = P.length / 3; map.set(k, id); P.push(p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]); }
    return id;
  };
  const faceMats = f.faceCollisionMaterials || {};
  for (let fi = 0; fi < em.faces.length; fi++) {
    const face = em.faces[fi];
    const mat = faceMats[em.src ? em.src[fi] : fi] ?? f.collisionMaterial ?? 'DEFAULT';
    for (const t of em.triangulateCorners(fi)) {
      const a = vid(face[t[0]]), b = vid(face[t[1]]), c = vid(face[t[2]]);
      if (flip) I.push(a, c, b); else I.push(a, b, c);
      M.push(mat);
    }
  }
  return { name: obj.name, positions: P, indices: I, faceMaterials: M };
}

function newellNormal(pts) {
  const n = [0, 0, 0];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    n[0] += (p[1] - q[1]) * (p[2] + q[2]);
    n[1] += (p[2] - q[2]) * (p[0] + q[0]);
    n[2] += (p[0] - q[0]) * (p[1] + q[1]);
  }
  const l = Math.hypot(...n) || 1;
  return n.map((x) => x / l);
}
/** Accept snake_case option names too (the MCP command passes its params through). */
const camelKeys = (opts) => Object.fromEntries(Object.entries(opts || {}).map(([k, v]) => [k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase()), v]));
const centre = (b) => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];

/**
 * Build every file of the resource in memory (no I/O). Exposed for tests / previews. Async (image decoding).
 * @returns {Promise<{ files: Array<{path:string, data:string, encoding?:'base64'}>, report:Object }>}
 */
export async function collectFiveMResource(app, opts = {}) {
  const o = {
    includeTextures: true,
    textureMode: 'embed',        // 'embed' (DDS embedded in each ydr) | 'png-stubs' (old: PNG + .ytd.xml stub)
    alphaFormat: 'A8R8G8B8',     // alpha decals / glass / alpha: 'A8R8G8B8' (FiveM convention) | 'DXT5'
    maxTextureSize: 2048,        // textures are resampled to powers of two, at most this size
    autoNormalSpec: true,        // 'default' material with normalMap/specMap → normal_spec.sps
    getGameTextureDDS: null,     // async ({ytd, name}) => Uint8Array|null  (original DDS for gta.embed)
    imageDecoder: null,          // async (bytes, mime) => {rgba,width,height}|null  (dds.decodeImage env.decode)
    vanillaTextureNames: null,   // Set|Array of vanilla texture names (exact clash check)
    isVanillaTextureName: null,  // (name) => boolean
    solidColourTextures: true,   // untextured materials get an 8×8 PNG of their colour
    collisionSpace: null,        // null = 'local' for MLOs (moves/rotates with the instance), 'world' for plain maps
    mloEntityRotations: 'inverted', // 'inverted' (CodeWalker/Sollumz) | 'raw' (wishlist)
    writeYmf: null,              // null = only for MLOs
    skipHidden: false,
    interiorColour0: INTERIOR_COLOUR0,
    exteriorColour0: EXTERIOR_COLOUR0,
    ...camelKeys(opts),
  };
  if (o.textureMode !== 'png-stubs') o.textureMode = 'embed';
  const warnings = [];
  const notes = [];
  const files = [];
  const add = (path, data, encoding) => files.push(encoding ? { path, data, encoding } : { path, data });

  const sd = model.sceneData(app);
  const prefix = sanitizeName(sd.prefix || 'mlo').replace(/_+$/, '') || 'mlo';
  const originGta = (sd.originGta || [0, 0, 0]).map(Number);
  const originApp = gtaToApp(originGta);
  const mloName = sanitizeName(sd.mloName || `${prefix}_milo_`);
  const ytypName = sanitizeName(o.ytypName || prefix);

  // "Skip export" (Object tab) keeps reference objects, e.g. imported vanilla surroundings, out of the resource
  const allObjs = app.sm.objects.filter((ob) => !ob.userData.vf.props?.noExport && !(o.skipHidden && !ob.visible));
  // edited vanilla files replace the game's own, under their own names; they are not part of the MLO
  const repl = o.replaceGtaFiles === false ? { files: [], used: new Set(), report: [], warnings: [] } : await buildReplacements(app, allObjs, { only: o.replaceOnly || null });
  files.push(...repl.files);
  warnings.push(...repl.warnings);
  for (const r of repl.report) notes.push(`${r.file}: ${r.status === 'edited' ? `replaces the game's file (${r.added} triangle(s) added, ${r.removed} removed)` : r.status === 'unchanged' ? 'not edited, so not exported (the game uses its own)' : r.status}`);
  const objs = allObjs.filter((ob) => !repl.used.has(ob));
  const byType = (t) => objs.filter((ob) => typeOf(ob) === t);
  const rooms = byType('room');
  const portals = byType('portal');
  const isMlo = rooms.length > 0 || portals.length > 0;
  // MLO collision lives in the archetype's physics dictionary: local space, named like the MLO archetype
  const colSpace = o.collisionSpace || (isMlo ? 'local' : 'world');
  const colName = sanitizeName(o.collisionName || (isMlo ? mloName : `${prefix}_col`));
  // MLO instance rotation (scene setting), written raw in CMloInstanceDef
  const mloRotation = Array.isArray(sd.mloRotation) && sd.mloRotation.length === 4 ? sd.mloRotation.map(Number) : [1, 0, 0, 0];
  let ymapName = sanitizeName(sd.ymapName || `${prefix}_milo_`);
  if (!isMlo && ymapName === `${prefix}_milo_`) ymapName = `${prefix}_map`;

  // ---------- names ----------
  const used = new Set([ytypName, colName]);
  const assetName = (obName) => {
    const base = sanitizeName(obName); // names are kept; GTA only allows lower-case letters, digits and _
    if (base !== obName) notes.push(`"${obName}" is written as "${base}" (GTA names allow only a-z, 0-9 and _)`);
    let n = base, i = 1;
    while (used.has(n)) n = `${base.slice(0, 59)}_${String(i++).padStart(2, '0')}`;
    used.add(n);
    if (n.length > BUDGETS.maxNameLength) warnings.push(`name "${n}" is longer than ${BUDGETS.maxNameLength} chars`);
    return n;
  };

  // ---------- rooms ----------
  if (isMlo && rooms.length) {
    const far = Math.max(...rooms.map((r) => { const b = aabb(localMeshGta(r, originGta).positions); return b ? Math.hypot(...centre(b)) : 0; }));
    if (far > 300) warnings.push(`the MLO origin is ${Math.round(far)} m from the rooms: set it in the FiveM tab with "Origin from rooms", or the interior may not load`);
  }
  const roomIndex = new Map(); // object name (and sanitized) → index (1..)
  const roomDefs = [{ name: 'limbo', bbMin: [0, 0, 0], bbMax: [0, 0, 0], timecycleName: '' }];
  for (const r of rooms) {
    const { positions } = localMeshGta(r, originGta);
    const box = aabb(positions) || { min: [0, 0, 0], max: [0, 0, 0] };
    const idx = roomDefs.length;
    const rf = getF(r);
    roomDefs.push({ name: sanitizeName(r.name), bbMin: box.min, bbMax: box.max, timecycleName: rf.timecycle || o.roomTimecycle || sd.roomTimecycle || DEFAULT_ROOM_TIMECYCLE /* empty: peds and cars get daylight */, flags: rf.roomFlags ?? 0, floorId: rf.floorId ?? 0, obj: r });
    roomIndex.set(r.name, idx);
    roomIndex.set(sanitizeName(r.name), idx);
  }
  if (roomDefs.length > 1) { // limbo: the box around everything
    const b = roomDefs.slice(1);
    roomDefs[0].bbMin = [0, 1, 2].map((k) => Math.min(...b.map((r) => r.bbMin[k])));
    roomDefs[0].bbMax = [0, 1, 2].map((k) => Math.max(...b.map((r) => r.bbMax[k])));
  }
  const roomOf = (name, what) => {
    if (!isMlo) return 0;
    if (isExterior(name)) { if (what) warnings.push(`${what} has no room → attached to limbo (exterior, room 0)`); return 0; }
    const i = roomIndex.get(name) ?? roomIndex.get(sanitizeName(name));
    if (i === undefined) { warnings.push(`${what || 'object'}: room "${name}" not found → limbo`); return 0; }
    return i;
  };

  // ---------- drawables (+ in-drawable LODs) ----------
  // Exterior shell (MLO mode): drawables + collision that render/collide from outside, in their own
  // non-interior ytyp + ymap + world-space static ybn. In plain-map mode they are ordinary drawables.
  const extObjs = isMlo ? byType('exterior') : [];
  const extColObjs = isMlo ? byType('exterior_col') : [];
  const extArchetypes = [], extEntities = [];
  const drawObjs = [...byType('drawable'), ...(isMlo ? [] : byType('exterior'))];
  const lodObjs = byType('lod');
  const lodsByTarget = new Map();
  const extraDraw = [];
  for (const l of lodObjs) {
    const f = getF(l);
    const lvl = String(f.lodLevel || 'MED').toUpperCase();
    const target = drawObjs.find((d) => d.name === f.lodOf);
    if (!target || lvl === 'HIGH') {
      warnings.push(`LOD "${l.name}": ${!target ? `lodOf "${f.lodOf}" not found` : 'lodLevel HIGH'} → exported as its own drawable`);
      extraDraw.push(l);
      continue;
    }
    if (!lodsByTarget.has(target)) lodsByTarget.set(target, { med: [], low: [], vlow: [] });
    const key = lvl === 'LOW' ? 'low' : lvl === 'VLOW' ? 'vlow' : 'med';
    lodsByTarget.get(target)[key].push(l);
  }

  const archetypes = [];
  const drawEntities = []; // {archetypeName, room, bbMin, bbMax, lodDist, flags}
  const texReport = [];
  const meshOpts = { upAxis: 'Z', applyTransforms: true, origin: originApp };
  const tex = makeTextureManager({ o, prefix, warnings, notes });

  /** Legacy (textureMode 'png-stubs'): diffuse PNG + per-drawable .ytd.xml stub. */
  const legacyDiffuse = (mat, shader, ydrName, state) => {
    const texKey = mat.map ? `map:${mat.map}` : `col:${mat.color}`;
    if (state.byKey.has(texKey)) return state.byKey.get(texKey);
    let textureName = null;
    const du = mat.map ? parseDataUrl(mat.map) : null;
    if (du) {
      textureName = sanitizeName(`${ydrName}_d${state.list.length || ''}`);
      const info = du.mime === 'image/png' ? pngInfo(du.base64) : null;
      state.list.push({ name: textureName, ext: du.ext, base64: du.base64, width: info?.width, height: info?.height, alpha: !!info?.hasAlpha || shader.startsWith('decal'), mime: du.mime });
    } else if (o.solidColourTextures) {
      textureName = sanitizeName(`${ydrName}_c${state.list.length || ''}`);
      state.list.push({ name: textureName, ext: 'png', base64: solidColourPng(mat.color || '#bfbfbf', 1), width: 8, height: 8, alpha: false, mime: 'image/png', solid: true });
    }
    if (textureName) state.byKey.set(texKey, textureName);
    return textureName;
  };

  /** Shader + textures + params for one material slot. */
  const resolveMaterial = async (mat, f, ob, ydrName, state) => {
    // a slot's own non-default shader wins; slots default to 'default', so the object's FiveM shader is the fallback
    let shader = (mat.shader && mat.shader !== 'default' ? mat.shader : null) || f.shader || mat.shader || 'default';
    if (!SHADER_NAMES.includes(shader)) { warnings.push(`${ob.name}: unknown shader "${shader}" → default`); shader = 'default'; }
    const opacity = Number(mat.opacity ?? 1);
    if (shader === 'default' && o.autoNormalSpec && o.textureMode === 'embed' && o.includeTextures && (mat.normalMap || mat.specMap)) shader = 'normal_spec';
    const alpha = opacity < 1 && (shader === 'default' || shader === 'emissivenight' || shader === 'normal_spec');
    const def = SHADER_DEFS[shader === 'alpha' ? 'default' : shader];
    const fmtShader = alpha || shader === 'alpha' ? 'alpha' : shader; // what pickFormat sees
    const out = { shader, alpha, textures: {}, params: {} };
    const what = `${ob.name}/${mat.name || 'material'}`;
    if (o.includeTextures) {
      if (o.textureMode === 'png-stubs') {
        const n = legacyDiffuse(mat, shader, ydrName, state);
        if (n) out.textures[def.diffuse] = n;
      } else {
        const stem = tex.stem(mat.name || ob.name);
        const d = await tex.diffuse(mat, fmtShader, stem, what, state);
        if (d) out.textures[def.diffuse] = d;
        if (def.normal) {
          const n = mat.normalMap ? await tex.image(mat.normalMap, { kind: 'normal', stem, suffix: 'n', state, what: `${what} normalMap` }) : null;
          out.textures[def.normal] = n || tex.flat('n', state);
        }
        if (def.spec) {
          const s = mat.specMap ? await tex.image(mat.specMap, { kind: 'linear', stem, suffix: 's', state, what: `${what} specMap` }) : null;
          out.textures[def.spec] = s || tex.flat('s', state);
          if (!s && shader === 'normal_spec') out.params.specularIntensityMult = Math.round(Math.max(0, Math.min(1, 1 - Number(mat.roughness ?? 0.6))) * 100) / 100;
        }
        if (shader === 'terrain_cb_w_4lyr') { // imported 4-layer terrain keeps its layers; a missing one repeats layer 0
          for (let l = 1; l < 4; l++) {
            const L = mat.layers?.[l - 1];
            const ls = tex.stem(L?.name || `${mat.name || ob.name}_l${l}`);
            const d = L?.map ? await tex.diffuse({ map: L.map, gta: L.gta, name: L.name, opacity: 1 }, fmtShader, ls, `${what} layer ${l}`, state) : out.textures.TextureSampler_layer0;
            if (d) out.textures[`TextureSampler_layer${l}`] = d;
            const n = L?.normalMap ? await tex.image(L.normalMap, { kind: 'normal', stem: ls, suffix: 'n', state, what: `${what} layer ${l} normalMap` }) : null;
            out.textures[`BumpSampler_layer${l}`] = n || out.textures.BumpSampler_layer0;
          }
        }
      }
    }
    if (shader === 'emissivenight') {
      const e = Number(mat.emissive);
      if (e > 0) out.emissiveMultiplier = e;
      else if (f.emissiveMultiplier != null) out.emissiveMultiplier = Number(f.emissiveMultiplier);
      else { out.emissiveMultiplier = 1; warnings.push(`${what}: emissivenight with emissive 0 → emissiveMultiplier 1`); }
    }
    if (!Object.keys(out.params).length) delete out.params;
    return out;
  };

  const prepMesh = async (ob, ydrName, state) => {
    const f = getF(ob);
    const room = isMlo ? roomOf(f.room, null) : 0;
    // inside an MLO everything gets the interior ambient (0,140,0) unless it is explicitly placed in limbo/exterior
    const explicitlyOutside = (f.room && isExterior(f.room)) || typeOf(ob) === 'exterior';
    const defaultColour0 = doorOf(ob) ? DOOR_COLOUR0 : isMlo && (room > 0 || !explicitlyOutside) ? o.interiorColour0 : o.exteriorColour0;
    const em = buildExportMesh(ob, { ...meshOpts, defaultColour0 });
    const mats = Array.isArray(em.mats) && em.mats.length ? em.mats : [em.mat || {}];
    const groups = Array.isArray(em.groups) && em.groups.length ? em.groups : [{ mat: 0, start: 0, count: em.indices.length }];
    const colours = em.colours || {};
    const meshes = [];
    for (const g of groups) {
      if (!g || !(g.count > 0)) continue;
      const mat = mats[g.mat] || mats[0] || {};
      const sh = await resolveMaterial(mat, f, ob, ydrName, state);
      const indices = typeof em.indices.subarray === 'function' ? em.indices.subarray(g.start, g.start + g.count) : em.indices.slice(g.start, g.start + g.count);
      meshes.push({
        positions: em.positions, normals: em.normals, uvs: em.uvs, indices,
        shader: sh.shader, textures: sh.textures, emissiveMultiplier: sh.emissiveMultiplier, alpha: sh.alpha, params: sh.params,
        colours0: colours[0] || defaultColour0,
        // terrain blend weights: spec channel 2 ("Color2") → the layout's Colour1 (GTAV1 has no Colour2)
        colours1: (sh.shader === 'terrain_cb_w_4lyr' ? colours[2] || colours[1] : colours[1]) || undefined,
      });
    }
    return { meshes, tris: em.indices.length / 3, room, defaultColour0 };
  };

  const doorEntities = []; // custom doors: their own entity at the hinge, like placed props
  /**
   * A door without a room goes in the room of the doorway it stands in (the inside one for an exit door): in limbo it
   * was lit like outdoors, full bright next to a dark room.
   */
  const doorRoom = (ob) => {
    const c = new THREE.Box3().setFromObject(ob).getCenter(new THREE.Vector3());
    let best = null, bd = 1.5;
    for (const po of portals) {
      const pd = getF(po).portal || {}, inside = [pd.fromRoom, pd.toRoom].find((n) => n && !isExterior(n));
      if (!inside) continue;
      const d = new THREE.Box3().setFromObject(po).distanceToPoint(c);
      if (d < bd) { bd = d; best = inside; }
    }
    if (best) notes.push(`${ob.name}: door put in room "${best}" (the room of its doorway)`);
    return best || roomAt(app, toGta(c.toArray())) || null;
  };
  for (const ob of [...drawObjs, ...extraDraw, ...extObjs]) {
    const f = getF(ob);
    const isExt = extObjs.includes(ob);
    const name = assetName(ob.name);
    const state = { list: [], byKey: new Map(), embedded: new Map(), vanillaYtds: [] };
    const hi = await prepMesh(ob, name, state);
    if (!hi.tris) { warnings.push(`${ob.name}: no triangles, skipped`); continue; }
    const door = !isExt && drawObjs.includes(ob) ? doorOf(ob) : null;
    let frame = null;
    if (door) { // the mesh goes into the door's own space: origin where GTA turns it, width along X
      frame = doorFrame(ob, door, hi.meshes[0].positions, hi.meshes[0].normals);
      for (const m of hi.meshes) { m.positions = frame.positions; m.normals = frame.normals; }
      if (lodsByTarget.has(ob)) { warnings.push(`${ob.name}: a custom door has no LODs; its LOD objects are left out`); lodsByTarget.delete(ob); }
    }
    if (hi.tris > BUDGETS.drawableTris) warnings.push(`${ob.name}: ${hi.tris} triangles (budget ${BUDGETS.drawableTris})`);
    const lodSets = lodsByTarget.get(ob) || { med: [], low: [], vlow: [] };
    const lods = {}, lodDist = { high: f.lodDist };
    for (const k of ['med', 'low', 'vlow']) {
      lods[k] = [];
      for (const l of lodSets[k]) lods[k].push(...(await prepMesh(l, name, state)).meshes);
      if (lodSets[k][0]) lodDist[k] = getF(lodSets[k][0]).lodDist;
    }
    const embedded = [...state.embedded.values()];
    const ydr = buildYdr({
      name, meshes: hi.meshes, lods, lodDist, defaultColour0: hi.defaultColour0,
      writeBounds: door ? (w) => writeDoorBound(w, frame.box, door.material) : null,
      embeddedTextures: embedded.map((t) => ({ name: t.name, width: t.width, height: t.height, mipLevels: t.mips, format: t.format, usage: t.usage, usageFlags: t.usageFlags })),
    });
    add(`stream/${name}.ydr.xml`, ydr.xml);
    let txd = '';
    if (o.textureMode === 'png-stubs' && state.list.length) {
      txd = name;
      add(`stream/${name}.ytd.xml`, buildYtdXml(state.list));
      for (const t of state.list) {
        add(`stream/${name}/${t.name}.${t.ext}`, t.base64, 'base64');
        texReport.push({ ytd: name, texture: t.name, file: `stream/${name}/${t.name}.${t.ext}`, format: t.alpha ? 'A8R8G8B8 (alpha, with mips)' : 'DXT1', solidColour: !!t.solid, width: t.width, height: t.height, mode: 'png-stubs' });
        if (t.mime !== 'image/png') notes.push(`${t.name}: source is ${t.mime}; convert to DDS before importing the ytd`);
      }
    }
    for (const t of embedded) {
      const file = `stream/${name}/${t.name}.dds`;
      add(file, tex.base64(t), 'base64');
      texReport.push({ ydr: name, texture: t.name, file, format: t.format, width: t.width, height: t.height, mips: t.mips, bytes: t.dds.length, source: t.source, usage: t.usage, mode: 'embed' });
    }
    if (state.vanillaYtds.length) {
      txd = state.vanillaYtds[0];
      if (state.vanillaYtds.length > 1) warnings.push(`${ob.name}: materials reference ${state.vanillaYtds.length} vanilla texture dictionaries (${state.vanillaYtds.join(', ')}); an archetype has only one textureDictionary → "${txd}" is used; set gta.embed on the others`);
      for (const y of state.vanillaYtds) texReport.push({ ydr: name, ytd: y, mode: 'vanilla-reference' });
    }
    const radius = ydr.sphere.radius;
    const lodD = Number(f.lodDist ?? (door ? 100 : Math.max(150, Math.ceil(radius * 3))));
    (isExt ? extArchetypes : archetypes).push({
      name, lodDist: lodD, flags: door ? DOOR_ARCHETYPE_FLAGS : f.archetypeFlags ?? 0, bbMin: ydr.bbox.min, bbMax: ydr.bbox.max,
      bsCentre: ydr.sphere.center, bsRadius: radius, hdTextureDist: Math.min(lodD, 100),
      textureDictionary: txd, assetName: name,
      // physicsDictionary = its own name makes the game use the collision inside the model (as the user's working door)
      ...(door ? { specialAttribute: DOOR_KINDS[door.kind].special, physicsDictionary: name } : {}),
    });
    if (door) {
      doorEntities.push({ archetypeName: name, obj: ob, roomName: f.room || doorRoom(ob), local: frame.position, world: frame.position.map((v, k) => v + originGta[k]),
        rotation: frame.rotation, flags: 0, lodDist: lodD, scaleXY: 1, scaleZ: 1, bbMin: ydr.bbox.min, bbMax: ydr.bbox.max });
      notes.push(`${ob.name}: custom ${door.kind} door (special attribute ${DOOR_KINDS[door.kind].special}), own collision box ${frame.box.max.map((v, k) => (v - frame.box.min[k]).toFixed(2)).join(' × ')} m. Leave the doorway out of the room's collision.`);
      continue;
    }
    (isExt ? extEntities : drawEntities).push({ archetypeName: name, obj: ob, room: hi.room, roomName: f.room, bbMin: ydr.bbox.min, bbMax: ydr.bbox.max, lodDist: lodD, flags: f.flags ?? STATIC_FLAGS });
  }

  // ---------- lights: one small drawable per room carries them ----------
  const lightSets = new Map();
  const lightObjs = exportedLights(app, byType('light'), repl.used, [...drawObjs, ...extObjs]);
  const skippedLights = byType('light').length - lightObjs.length;
  if (skippedLights) notes.push(`${skippedLights} light(s) that came with GTA models are not exported: the game shows those models with their own lights`);
  for (const ob of lightObjs) {
    ob.updateMatrixWorld(true);
    const pos = toGta(new THREE.Vector3().setFromMatrixPosition(ob.matrixWorld));
    let room = isMlo ? getF(ob).room || roomAt(app, pos) || '' : '';
    if (room && !rooms.some((r) => r.name === room)) { warnings.push(`light "${ob.name}": room "${room}" not found`); room = roomAt(app, pos) || ''; }
    if (isMlo && !room) warnings.push(`light "${ob.name}" is not inside any room, so it lights the outside`);
    if (!lightSets.has(room)) lightSets.set(room, []);
    lightSets.get(room).push(gtaLight(ob, originGta, !!room));
  }
  for (const [room, lights] of lightSets) {
    const name = assetName(sanitizeName(`${prefix}_lights${room ? '_' + room : ''}`));
    const rd = room ? roomDefs[roomIndex.get(room)] : null;
    // the box covers everything lit (kept to the room), so the game doesn't drop the lights while you look away from one
    const min = [0, 1, 2].map((k) => Math.max(rd ? rd.bbMin[k] : -Infinity, Math.min(...lights.map((l) => l.position[k] - l.reach))));
    const max = [0, 1, 2].map((k) => Math.min(rd ? rd.bbMax[k] : Infinity, Math.max(...lights.map((l) => l.position[k] + l.reach))));
    for (let k = 0; k < 3; k++) if (!(max[k] - min[k] > 0.1)) { min[k] = Math.min(...lights.map((l) => l.position[k])) - 0.1; max[k] = Math.max(...lights.map((l) => l.position[k])) + 0.1; }
    const c = centre({ min, max }), radius = Math.hypot(...max.map((v, k) => v - c[k])), p0 = lights[0].position, e = 0.001;
    // a drawable needs a mesh: a 1 mm triangle hidden in the first light
    const ydr = buildYdr({
      name, lights, bounds: { min, max, center: c, radius },
      meshes: [{ positions: [p0[0], p0[1], p0[2], p0[0] + e, p0[1], p0[2], p0[0], p0[1], p0[2] + e], normals: [0, -1, 0, 0, -1, 0, 0, -1, 0], uvs: [0, 0, 1, 0, 0, 1], indices: [0, 1, 2], shader: 'default', textures: {}, colours0: o.interiorColour0 }],
    });
    add(`stream/${name}.ydr.xml`, ydr.xml);
    const lodDist = Math.max(100, Math.ceil(radius * 3));
    archetypes.push({ name, lodDist, flags: 0, bbMin: min, bbMax: max, bsCentre: c, bsRadius: radius, hdTextureDist: 100, textureDictionary: '', assetName: name });
    drawEntities.push({ archetypeName: name, obj: { name }, room: room ? roomIndex.get(room) : 0, roomName: room || 'exterior', bbMin: min, bbMax: max, lodDist, flags: 0 });
  }

  // ---------- collision ----------
  const colObjs = [...byType('collision'), ...(isMlo ? [] : byType('exterior_col'))];
  let collisionInfo = null;
  if (colObjs.length) {
    const offset = colSpace === 'local' ? [0, 0, 0] : originGta;
    const inRooms = roomDefs.map((r) => ({ ...r, bbMin: r.bbMin.map((v, k) => v + offset[k]), bbMax: r.bbMax.map((v, k) => v + offset[k]) }));
    const floors = new Set();
    const meshes = colObjs.map((c) => {
      const m = collisionMeshFor(c, originGta, offset);
      const room = getF(c).room;
      if (isMlo && !room) assignCollisionRooms(m, inRooms).forEach((r) => floors.add(r));
      else { m.roomId = isMlo ? roomOf(room, null) : 0; floors.add(m.roomId); }
      if (m.indices.length / 3 > BUDGETS.collisionTris) warnings.push(`${c.name}: ${m.indices.length / 3} collision triangles (budget ${BUDGETS.collisionTris})`);
      return m;
    });
    const ybn = buildYbn({ name: colName, meshes });
    roomDefs.forEach((r, i) => { if (i && !floors.has(i)) warnings.push(`room "${r.name}" has no floor collision: the interior can disappear when a script places the player there (e.g. drawing a weapon)`); });
    warnings.push(...ybn.warnings);
    add(`stream/${colName}.ybn.xml`, ybn.xml);
    collisionInfo = { name: colName, children: ybn.childCount, triangles: ybn.triCount, space: colSpace };
    if (colSpace !== 'local') notes.push(`Collision ${colName}.ybn is in GTA world space (MLO origin ${originGta.join(', ')} added); static .ybn files are not transformed by any entity.`);
  } else {
    warnings.push('no collision objects: players and vehicles will fall through / walk through the geometry');
  }

  // ---------- placed entities (props / doors) ----------
  const propEntities = byType('entity').map((ob) => {
    const f = getF(ob);
    ob.updateMatrixWorld(true);
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    ob.matrixWorld.decompose(p, q, s);
    const g = toGta(p);
    const arch = sanitizeName(f.archetype || ob.name);
    const own = archetypes.find((a) => a.name === arch);
    if (!f.archetype) warnings.push(`entity "${ob.name}" has no archetype name; using "${arch}"`);
    if (Math.abs(s.x - s.z) > 1e-4) warnings.push(`entity "${ob.name}": non-uniform X/Y scale is not supported by CEntityDef (scaleXY)`);
    return {
      archetypeName: arch, obj: ob, roomName: f.room,
      local: [g[0] - originGta[0], g[1] - originGta[1], g[2] - originGta[2]], world: g,
      rotation: quatToGta(q), flags: f.flags ?? STATIC_FLAGS, lodDist: f.lodDist ?? 100,
      scaleXY: s.x, scaleZ: s.y, bbMin: own?.bbMin, bbMax: own?.bbMax,
    };
  });
  propEntities.push(...doorEntities);
  // Game props from an interior .ytyp (shelves, tool boxes, signs…): the game loads those files only with its own
  // interiors, so in this MLO the prop was unknown and did not appear. Its definition is copied into our .ytyp.
  {
    const want = [...new Set(propEntities.map((e) => String(e.archetypeName).toLowerCase()))].filter((n) => !archetypes.some((a) => a.name === n));
    if (want.length) {
      const { INTERIOR_ARCHETYPES } = await import('./interiorArchetypes.js');
      const copied = [];
      for (const n of want) {
        const d = INTERIOR_ARCHETYPES[n];
        if (!d) continue;
        const [flags, lodDist, specialAttribute, bbMin, bbMax, bsCentre, bsRadius, hdTextureDist, textureDictionary, drawableDictionary, physicsDictionary, clipDictionary, assetType, assetName] = d;
        archetypes.push({ name: n, flags, lodDist, specialAttribute, bbMin, bbMax, bsCentre, bsRadius, hdTextureDist, textureDictionary, drawableDictionary, physicsDictionary, clipDictionary, assetType, assetName, vanillaCopy: true });
        copied.push(n);
      }
      if (copied.length) notes.push(`Game props from interior files, defined again in ${ytypName}.ytyp so they appear (the game loads those files only with its own interiors): ${copied.join(', ')}`);
    }
  }

  const portalReport = {};
  let ytypRes, ymapRes;
  if (isMlo) {
    // MLO entities: drawables at the MLO origin, then props.
    const mloEntities = [];
    for (const d of drawEntities) {
      mloEntities.push({ archetypeName: d.archetypeName, position: [0, 0, 0], rotation: [1, 0, 0, 0], flags: d.flags, lodDist: d.lodDist,
        room: roomOf(d.roomName, `drawable "${d.obj.name}"`), bbMin: d.bbMin, bbMax: d.bbMax });
    }
    for (const e of propEntities) {
      mloEntities.push({ archetypeName: e.archetypeName, position: e.local, rotation: e.rotation, flags: e.flags, lodDist: e.lodDist,
        scaleXY: e.scaleXY, scaleZ: e.scaleZ, room: roomOf(e.roomName, `entity "${e.obj.name}"`), bbMin: e.bbMin, bbMax: e.bbMax });
    }
    // portals
    const portalDefs = [];
    for (const po of portals) {
      const f = getF(po);
      const pd = f.portal || {};
      const { em, positions, flip } = localMeshGta(po, originGta);
      let face = em.faces[0] || [];
      if (flip) face = face.slice().reverse();
      const corners = face.map((vi) => positions[vi]);
      if (em.faces.length !== 1 || corners.length !== 4) warnings.push(`portal "${po.name}" should be a single 4-vertex quad (has ${em.faces.length} face(s), ${corners.length} corners)`);
      const from = roomOf(pd.fromRoom, null), to = roomOf(pd.toRoom, null);
      if (!pd.fromRoom || isExterior(pd.fromRoom)) {
        if (isExterior(pd.toRoom)) warnings.push(`portal "${po.name}" connects limbo to limbo`);
      }
      if (from === to) warnings.push(`portal "${po.name}": fromRoom and toRoom are the same (${from})`);
      // winding check: normal should point from `from` toward `to`
      if (corners.length >= 3) {
        const n = newellNormal(corners);
        const pc = corners.reduce((a, c) => a.map((v, k) => v + c[k] / corners.length), [0, 0, 0]);
        let dir = null;
        if (from > 0 && to > 0) { const a = centre({ min: roomDefs[from].bbMin, max: roomDefs[from].bbMax }), b = centre({ min: roomDefs[to].bbMin, max: roomDefs[to].bbMax }); dir = b.map((v, k) => v - a[k]); }
        else if (from > 0) { const a = centre({ min: roomDefs[from].bbMin, max: roomDefs[from].bbMax }); dir = pc.map((v, k) => v - a[k]); }
        else if (to > 0) { const b = centre({ min: roomDefs[to].bbMin, max: roomDefs[to].bbMax }); dir = b.map((v, k) => v - pc[k]); }
        if (dir && n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2] < 0) warnings.push(`portal "${po.name}": corner winding faces away from "${pd.toRoom || 'exterior'}" (normal should point fromRoom → toRoom); flip the quad`);
      }
      portalDefs.push({ roomFrom: from, roomTo: to, corners, flags: pd.flags ?? 0, opacity: pd.opacity ?? 0, attachedObjects: [] });
    }
    const mlo = {
      name: mloName, lodDist: o.mloLodDist ?? 300, flags: 0, mloFlags: 0,
      physicsDictionary: collisionInfo && colSpace === 'local' ? colName : '',
      rooms: roomDefs.map(({ obj, ...r }) => r), portals: portalDefs, entities: mloEntities, entitySets: [],
      invertEntityRotations: o.mloEntityRotations !== 'raw',
    };
    ytypRes = buildYtyp({ name: ytypName, archetypes, mlo });
    warnings.push(...ytypRes.warnings);
    roomDefs.forEach((r, i) => { portalReport[r.name] = ytypRes.stats.portalCount[i]; });
    if (!portals.length) warnings.push('MLO has rooms but no portals: rooms are only rendered through portals');
    add(`stream/${ytypName}.ytyp.xml`, ytypRes.xml);
    const mb = mloBounds(mloEntities);
    ymapRes = buildYmap({
      name: ymapName, entities: [],
      mloInstance: { archetypeName: mloName, position: originGta, rotation: mloRotation, lodDist: o.mloInstanceLodDist ?? 300,
        numExitPortals: ytypRes.stats.exitPortals, flags: o.mloInstanceFlags ?? 1572872, bbMin: mb?.min, bbMax: mb?.max },
    });
    add(`stream/${ymapName}.ymap.xml`, ymapRes.xml);
  } else {
    ytypRes = buildYtyp({ name: ytypName, archetypes });
    add(`stream/${ytypName}.ytyp.xml`, ytypRes.xml);
    const ents = [
      ...drawEntities.map((d) => ({ archetypeName: d.archetypeName, position: originGta, rotation: [1, 0, 0, 0], flags: d.flags, lodDist: d.lodDist, bbMin: d.bbMin, bbMax: d.bbMax })),
      ...propEntities.map((e) => ({ archetypeName: e.archetypeName, position: e.world, rotation: e.rotation, flags: e.flags, lodDist: e.lodDist, scaleXY: e.scaleXY, scaleZ: e.scaleZ, bbMin: e.bbMin, bbMax: e.bbMax })),
    ];
    if (!ents.length) warnings.push('nothing to place: no drawables or entities');
    ymapRes = buildYmap({ name: ymapName, entities: ents });
    add(`stream/${ymapName}.ymap.xml`, ymapRes.xml);
  }

  // ---------- exterior shell (MLO) ----------
  let exterior = null;
  if (isMlo && (extArchetypes.length || extColObjs.length)) {
    const extName = sanitizeName(o.exteriorName || `${prefix}_ext`);
    exterior = { ytyp: extArchetypes.length ? extName : null, ymap: extArchetypes.length ? extName : null, collision: null, drawables: extArchetypes.length };
    if (extArchetypes.length) {
      add(`stream/${extName}.ytyp.xml`, buildYtyp({ name: extName, archetypes: extArchetypes }).xml);
      // same origin + heading as the MLO instance, so the shell lines up with the interior
      const ents = extEntities.map((d) => ({ archetypeName: d.archetypeName, position: originGta, rotation: mloRotation, flags: d.flags, lodDist: d.lodDist, bbMin: d.bbMin, bbMax: d.bbMax }));
      add(`stream/${extName}.ymap.xml`, buildYmap({ name: extName, entities: ents }).xml);
    }
    if (extColObjs.length) {
      // static .ybn files are world space: rotate local geometry by the MLO heading, then move to the origin
      const q = new THREE.Quaternion(mloRotation[1], mloRotation[2], mloRotation[3], mloRotation[0]);
      const v = new THREE.Vector3();
      const meshes = extColObjs.map((c) => {
        const m = collisionMeshFor(c, originGta, [0, 0, 0]);
        for (let i = 0; i < m.positions.length; i += 3) {
          v.set(m.positions[i], m.positions[i + 1], m.positions[i + 2]).applyQuaternion(q);
          m.positions[i] = v.x + originGta[0]; m.positions[i + 1] = v.y + originGta[1]; m.positions[i + 2] = v.z + originGta[2];
        }
        m.roomId = 0;
        return m;
      });
      const extCol = sanitizeName(`${extName}_col`);
      const ybn = buildYbn({ name: extCol, meshes });
      warnings.push(...ybn.warnings);
      add(`stream/${extCol}.ybn.xml`, ybn.xml);
      exterior.collision = extCol;
    }
    notes.push(`Exterior shell: ${exterior.drawables} drawable(s) in ${exterior.ymap || '-'}.ymap / ${exterior.ytyp || '-'}.ytyp${exterior.collision ? `, collision ${exterior.collision}.ybn (world space)` : ''}. It renders from outside, where interior rooms are culled.`);
  } else if (isMlo) {
    warnings.push('MLO has no exterior shell: from outside the building, walls are only drawn through portals. Use FiveM → Exterior shell from rooms, or tag outside geometry as "exterior".');
  }

  // the ytyps that define the placed vanilla props must load with the interior, or the props don't appear
  const propDeps = await vanillaYtyps(app, propEntities.map((e) => e.archetypeName).filter((n) => !archetypes.some((a) => a.name === n && !a.vanillaCopy)));
  const itypDeps = [...new Set([...cleanDeps(sd.itypDeps), ...propDeps.ytyps])].filter((d) => d !== ytypName).sort();
  if (propDeps.ytyps.length) notes.push(`Loaded with the interior for its props: ${propDeps.ytyps.join(', ')}`);
  if (propDeps.unknown.length) warnings.push(`not found in the GTA prop list, so another resource must provide them (or add their ytyp to "ityp deps"): ${propDeps.unknown.join(', ')}`);
  for (const [pack, names] of propDeps.packs) notes.push(`${names.join(', ')}: from the ${pack} DLC${DLC_BUILD[pack] ? `; the server needs sv_enforceGameBuild ${DLC_BUILD[pack]} or newer` : ''}`);

  const writeYmf = o.writeYmf ?? isMlo;
  if (writeYmf) {
    add('stream/_manifest.ymf.pso.xml', buildYmfXml({
      // ymap -> interior ytyp; interior ytyp -> vanilla prop ytyps; interior -> its collision
      imapDependencies: [{ imapName: ymapName, manifestFlags: isMlo ? 'INTERIOR_DATA' : '', itypDepArray: [ytypName] }],
      itypDependencies: [{ itypName: ytypName, manifestFlags: isMlo ? 'INTERIOR_DATA' : '', itypDepArray: itypDeps }],
      interiors: isMlo ? [{ name: mloName, bounds: collisionInfo ? [colName] : [] }] : [],
    }));
  }

  // Interior ytyps must load only via _manifest.ymf: force-loading one with DLC_ITYP_REQUEST crashes the game.
  add('fxmanifest.lua', buildFxmanifest({ description: `${prefix} ${isMlo ? 'MLO' : 'map'} (Vertex Forge export)`, ytyps: isMlo ? (exterior?.ytyp ? [exterior.ytyp] : []) : [ytypName] }));

  const report = {
    mode: isMlo ? 'mlo' : 'map',
    textureMode: o.includeTextures ? o.textureMode : 'none',
    prefix, originGta, ytyp: ytypName, ymap: ymapName, mlo: isMlo ? mloName : null,
    exterior,
    mloEntityRotations: o.mloEntityRotations === 'raw' ? 'raw' : 'inverted',
    counts: {
      drawables: archetypes.filter((a) => !a.vanillaCopy).length, lods: lodObjs.length, collisionObjects: colObjs.length,
      rooms: rooms.length, portals: portals.length, entities: propEntities.length, lights: lightObjs.length, textures: texReport.length,
    },
    collision: collisionInfo,
    portalsPerRoom: isMlo ? portalReport : null,
    exitPortals: isMlo ? ytypRes.stats.exitPortals : null,
    textures: texReport,
    replacements: repl.report,
    itypDeps,
    warnings: [...new Set(warnings)],
    notes,
  };
  add('README.txt', buildReadme(report, files));
  report.files = files.map((f) => f.path);
  return { files, report };
}

// ---------------------------------------------------------------------------------------------
// Embedded textures (textureMode 'embed')

/**
 * Prefixes vanilla GTA V texture names commonly start with (map-area codes, DLC packs, props). A texture
 * named "<prefix>_…" with one of these could shadow/clash with a vanilla texture, so we warn.
 * Not exhaustive: pass opts.vanillaTextureNames (Set/Array from data/gta_texture_catalog.json) or
 * opts.isVanillaTextureName(name) for an exact check.
 */
const VANILLA_PREFIXES = new Set(['v', 'vb', 'vfx', 'prop', 'p', 'hei', 'ch', 'sm', 'im', 'cs', 'cs1', 'cs2', 'cs3', 'cs4', 'cs5', 'cs6',
  'dt1', 'po1', 'id1', 'id2', 'ap1', 'bh1', 'ss1', 'sc1', 'hw1', 'kt1', 'sp1', 'vb', 'ch1', 'ch2', 'ch3', 'mp', 'apa', 'bkr', 'ex', 'imp',
  'gr', 'xm', 'sf', 'h4', 'tr', 'ba', 'xs', 'vw', 'reh', 'lr', 'sum', 'int', 'des', 'ng', 'lux', 'dlc', 'gen', 'prologue', 'po', 'rt',
  'hd', 'lod', 'slod', 'w', 'veh', 'vehicle', 'ped', 'mp_m', 'mp_f', 'ma', 'cj', 'tunnel', 'yacht']);

const fnv1a = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16) + ':' + s.length;
};
const hexRgb = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '#bfbfbf').trim()) || [null, 'bfbfbf'];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const ALPHA_SHADER = /decal|alpha|glass|cutout/i;
const USAGE = { d: 'DIFFUSE', n: 'NORMAL', s: 'SPECULAR' };
const ytdBase = (p) => String(p || '').split(/[\\/]/).pop().replace(/\.ytd$/i, '').toLowerCase();
const yieldToUi = () => new Promise((r) => setTimeout(r, 0));

/**
 * Texture cache shared by the whole resource: identical sources encode once; names are unique across
 * the resource (same name ⇒ same content), and each ydr embeds the entries it uses (state.embedded).
 */
function makeTextureManager({ o, prefix, warnings, notes }) {
  const cache = new Map();   // content key → entry
  const names = new Map();   // texture name → content key
  const env = { decode: o.imageDecoder || undefined };
  const vanillaSet = o.vanillaTextureNames ? new Set([...o.vanillaTextureNames].map((x) => String(x).toLowerCase())) : null;
  let warnedPrefix = false;

  const checkVanilla = (name) => {
    if (vanillaSet?.has(name) || o.isVanillaTextureName?.(name)) warnings.push(`texture "${name}" has the same name as a vanilla GTA texture; rename the material or change the prefix`);
    if (!warnedPrefix && (VANILLA_PREFIXES.has(prefix) || prefix.length < 3)) {
      warnedPrefix = true;
      warnings.push(`texture names start with "${prefix}_", a prefix vanilla GTA textures may use; a unique prefix (3+ letters) avoids name clashes with vanilla textures`);
    }
  };
  const uniqueName = (stem, suffix, key) => {
    for (let i = 1; ; i++) {
      const n = sanitizeName(`${stem}${i > 1 ? `_${i}` : ''}_${suffix}`);
      const k = names.get(n);
      if (k === undefined) { names.set(n, key); checkVanilla(n); return n; }
      if (k === key) return n;
    }
  };
  const use = (entry, state) => { state.embedded.set(entry.name, entry); return entry.name; };
  const make = (key, stem, suffix, dds, source, extra = {}) => {
    const hd = parseDDSHeader(dds);
    const entry = { key, name: uniqueName(stem, suffix, key), dds, width: hd.w, height: hd.h, mips: hd.mips, format: hd.fmt,
      usage: USAGE[suffix] || 'DEFAULT', usageFlags: 'UNK24', source, ...extra };
    cache.set(key, entry);
    return entry;
  };
  const encode = (rgba, width, height, format, kind) => {
    const r = resizeToPowerOfTwo(rgba, width, height, { max: o.maxTextureSize, min: 4 });
    return { dds: encodeDDS({ rgba: r.rgba, width: r.width, height: r.height, format, mips: true, kind }), resized: r.resized ? `${width}x${height} → ${r.width}x${r.height}` : null };
  };
  const solid = (rgbaPx, fmt, kind = 'srgb') => {
    const px = new Uint8Array(8 * 8 * 4);
    for (let i = 0; i < 64; i++) px.set(rgbaPx, i * 4);
    return encodeDDS({ rgba: px, width: 8, height: 8, format: fmt, mips: true, kind });
  };

  return {
    stem: (matName) => sanitizeName(`${prefix}_${sanitizeName(matName || 'mat')}`),
    base64: (entry) => (entry.b64 ??= bytesToBase64(entry.dds)),

    /** Image data URL → embedded DDS name (or null on failure, with a warning). */
    async image(dataURL, { kind = 'srgb', stem, suffix, state, what, shader = 'default', opacity = 1 }) {
      const bake = ALPHA_SHADER.test(shader) && opacity < 1;
      const key = `img|${suffix}|${kind}|${ALPHA_SHADER.test(shader) ? 'a' : 'o'}|${bake ? opacity : 1}|${fnv1a(String(dataURL))}`;
      if (cache.has(key)) return use(cache.get(key), state);
      let img;
      try { img = await decodeImage(dataURL, env); } catch (e) { warnings.push(`${what}: image could not be decoded (${e.message || e}); texture skipped`); return null; }
      let { rgba } = img;
      if (bake) { rgba = new Uint8Array(rgba); for (let i = 3; i < rgba.length; i += 4) rgba[i] = Math.round(rgba[i] * opacity); }
      const format = suffix === 'd' ? pickFormat({ hasAlpha: hasAlphaChannel(rgba), shader, alphaFormat: o.alphaFormat }) : 'DXT1';
      const { dds, resized } = encode(rgba, img.width, img.height, format, kind);
      if (resized) notes.push(`${what}: resized ${resized} (power of two)`);
      await yieldToUi();
      return use(make(key, stem, suffix, dds, suffix === 'd' ? 'map' : suffix === 'n' ? 'normalMap' : 'specMap'), state);
    },

    /** Shared flat normal (128,128,255) / flat white spec texture. */
    flat(kind, state) {
      const key = `flat|${kind}`;
      if (!cache.has(key)) make(key, `${prefix}_flat`, kind, kind === 'n' ? solid([128, 128, 255, 255], 'DXT1', 'normal') : solid([255, 255, 255, 255], 'DXT1', 'linear'), 'flat');
      return use(cache.get(key), state);
    },

    /**
     * Diffuse for a material: vanilla reference (gta && !embed) → returns gta.name and records the ytd;
     * gta.embed → original DDS from opts.getGameTextureDDS (as-is), else the map PNG preview; map → encode;
     * no map → solid colour (opts.solidColourTextures).
     */
    async diffuse(mat, shader, stem, what, state) {
      let gta = mat.gta && mat.gta.name ? mat.gta : null;
      if (gta && !gta.embed) {
        const y = ytdBase(gta.ytd);
        if (!y) warnings.push(`${what}: game texture "${gta.name}" has no ytd; not referenced`);
        else if (!state.vanillaYtds.length || state.vanillaYtds[0] === y) {
          if (!state.vanillaYtds.includes(y)) state.vanillaYtds.push(y);
          return String(gta.name).toLowerCase();
        } else {
          // an object can use only one game texture dictionary: a texture from another one is put inside the model
          // (it was referenced anyway, could not be found in game and showed random textures)
          notes.push(`${what}: game texture ${gta.name} is in ${y}, not ${state.vanillaYtds[0]}; it is put inside the model`);
          gta = { ...gta, embed: true };
        }
      }
      const opacity = Number(mat.opacity ?? 1);
      if (gta?.embed) {
        const key = `gta|${String(gta.ytd).toLowerCase()}|${String(gta.name).toLowerCase()}`;
        if (cache.has(key)) return use(cache.get(key), state);
        let bytes = null;
        if (typeof o.getGameTextureDDS === 'function') {
          try { bytes = await o.getGameTextureDDS({ ytd: gta.ytd, name: gta.name }); } catch (e) { warnings.push(`${what}: game texture ${gta.name} could not be exported (${e.message || e})`); }
        }
        if (bytes && bytes.length) {
          const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
          let hd = null;
          try { hd = parseDDSHeader(u8); } catch (e) { warnings.push(`${what}: game texture ${gta.name}: ${e.message}`); }
          if (hd && hd.fmt !== 'UNKNOWN') {
            if (ALPHA_SHADER.test(shader) && hd.fmt === 'DXT1') notes.push(`${what}: game texture ${gta.name} is DXT1 (no alpha) but the shader uses alpha`);
            return use(make(key, stem, 'd', u8, 'gta-dds', { gta: `${gta.ytd}:${gta.name}` }), state);
          }
          if (hd) warnings.push(`${what}: game texture ${gta.name} has an unsupported DDS format`);
        }
        warnings.push(`${what}: original DDS for game texture "${gta.name}" is not available (game-texture helper missing or failed) → embedded from the PNG preview instead (lower quality)`);
      }
      if (mat.map) {
        const n = await this.image(mat.map, { kind: 'srgb', stem, suffix: 'd', state, what: `${what} map`, shader, opacity });
        if (n) return n;
      }
      if (!o.solidColourTextures) return null;
      const a = ALPHA_SHADER.test(shader) ? Math.round(Math.max(0, Math.min(1, opacity)) * 255) : 255;
      const [r, g, b] = hexRgb(mat.color);
      const key = `solid|${r},${g},${b},${a}`;
      if (cache.has(key)) return use(cache.get(key), state);
      const fmt = a < 255 ? pickFormat({ hasAlpha: true, shader, alphaFormat: o.alphaFormat }) : 'DXT1';
      return use(make(key, stem, 'd', solid([r, g, b, a], fmt), 'solid'), state);
    },
  };
}

/** ityp dependency names: accepts arrays, comma lists or JSON strings; drops empties. */
/** FiveM game build that contains a DLC pack (packs up to the Casino Heist are in every current build). */
const DLC_BUILD = { mpheist3: 2060, mpsum: 2060, mpheist4: 2189, mptuner: 2372, mpsecurity: 2545, mpg9ec: 2612, mpsum2: 2699, mpchristmas3: 2802, mp2023_01: 2944, mp2023_02: 3095, mp2024_01: 3258, mp2024_02: 3407 };

/** ytyp names (no extension) defining these vanilla archetypes, from the GTA prop catalog. */
export async function vanillaYtyps(app, names) {
  const ytyps = new Set(), unknown = [], packs = new Map();
  const libs = app.extLibs;
  if (!names.length) return { ytyps: [], unknown, packs };
  try { await libs?.init?.(); } catch { /* no catalog */ }
  const lists = (libs?.libs || []).filter((l) => l.kind === 'props' && l.entries).map((l) => l.entries);
  for (const n of new Set(names.map((x) => String(x).toLowerCase()))) {
    const hits = lists.flatMap((l) => l.filter((e) => e._name === n && e.ytyp));
    if (!hits.length) { unknown.push(n); continue; }
    const path = hits[0].ytyp.split(/[\\/]/), k = path.findIndex((x) => /^dlcpacks$/i.test(x));
    ytyps.add(path.at(-1).replace(/\.ytyp$/i, '').toLowerCase());
    const pack = k >= 0 ? path[k + 1]?.toLowerCase() : null;
    if (pack) { if (!packs.has(pack)) packs.set(pack, []); packs.get(pack).push(n); }
  }
  return { ytyps: [...ytyps].sort(), unknown, packs };
}

function cleanDeps(v) {
  let list = v;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = list.split(','); } }
  if (!Array.isArray(list)) list = list ? [list] : [];
  return [...new Set(list.flatMap((x) => String(x).split(',')).map((x) => sanitizeName(x.trim().replace(/\.ytyp$/i, ''))).filter(Boolean))];
}

function mloBounds(entities) {
  const b = entities.filter((e) => e.bbMin && e.bbMax);
  if (!b.length) return null;
  return {
    min: [0, 1, 2].map((k) => Math.min(...b.map((e) => e.bbMin[k] + e.position[k]))),
    max: [0, 1, 2].map((k) => Math.max(...b.map((e) => e.bbMax[k] + e.position[k]))),
  };
}

function buildReadme(r, files) {
  const xmls = files.filter((f) => f.path.endsWith('.xml')).map((f) => f.path);
  const L = [];
  L.push(`Vertex Forge FiveM export — ${r.mode === 'mlo' ? `MLO "${r.mlo}"` : 'map'} (prefix "${r.prefix}")`);
  L.push('='.repeat(72));
  L.push('');
  L.push('This folder is a FiveM resource. The game files are written as CodeWalker XML and must be');
  L.push('converted to binary before use:');
  L.push('');
  if (r.textureMode === 'png-stubs') {
    L.push('1. TEXTURES (skip if none). For every <name>.ytd.xml in stream/ there is a folder stream/<name>/');
    L.push('   with PNG images. Convert each PNG to DDS with the same base name in the same folder');
    L.push('   (e.g. texconv, Paint.NET or GIMP DDS export; power-of-two sizes; generate mipmaps):');
    L.push('     - opaque textures:  DXT1 (BC1)');
    L.push('     - textures with alpha / decals:  uncompressed A8R8G8B8 WITH mips (DXT1 drops alpha)');
    L.push('   CodeWalker reads the real size/format from the DDS files.');
  } else {
    L.push('1. TEXTURES are embedded in the drawables: the DDS files of <name>.ydr.xml are in the folder');
    L.push('   stream/<name>/ (ready to use, power of two, with mips; DXT1 opaque, A8R8G8B8 alpha).');
    L.push('   Keep each folder next to its .ydr.xml while importing: CodeWalker reads the DDS files from it');
    L.push('   and fails with "Texture file not found" if one is missing.');
  }
  L.push('2. Convert every .xml in stream/ with CodeWalker: open its RPF Explorer, browse to (or create)');
  L.push('   a writable folder, enable Edit mode and use "Import XML", then export/copy the resulting');
  L.push('   binary files back into stream/ (exact menu names differ between CodeWalker versions):');
  for (const x of xmls) L.push(`     ${x}  ->  ${x.replace(/\.xml$/, '')}`);
  L.push('   (.ydr.xml / .ytd.xml need the folder of .dds files described in step 1.)');
  L.push('3. Delete the .xml files, the texture folders and any PNG/DDS leftovers from stream/ — FiveM');
  L.push('   streams every file in stream/.');
  L.push('4. Copy the resource folder into your server resources and add `ensure <folder name>` to server.cfg.');
  L.push('');
  L.push('Coordinates: Z-up, metres. Drawables are in local space relative to the MLO/map origin');
  L.push(`(${r.originGta.join(', ')}).`);
  if (r.collision) L.push(`Collision ${r.collision.name}.ybn is in ${r.collision.space === 'local' ? 'LOCAL' : 'GTA WORLD'} space.`);
  if (r.mode === 'mlo') L.push(`MLO entity rotations in the ytyp are written ${r.mloEntityRotations === 'raw' ? 'as-is (un-inverted)' : 'inverted (CodeWalker/Sollumz convention)'}; if props inside the MLO`, 'face the opposite way (yaw negated), re-export with the other setting.');
  L.push('');
  if (r.mode === 'mlo') {
    L.push(`MLO archetype: ${r.mlo}   ytyp: ${r.ytyp}   interior ymap: ${r.ymap}`);
    L.push(`Exit portals: ${r.exitPortals}`);
    for (const [room, n] of Object.entries(r.portalsPerRoom || {})) L.push(`  room ${room}: ${n} portal(s)`);
    L.push('');
  }
  if (r.textures.length) {
    L.push('Textures:');
    for (const t of r.textures) {
      if (t.mode === 'embed') L.push(`  ${t.file}  -> embedded in ${t.ydr}.ydr  [${t.format}, ${t.width}x${t.height}, ${t.mips} mips, ${t.source}]`);
      else if (t.mode === 'vanilla-reference') L.push(`  ${t.ydr}.ydr uses vanilla textures from ${t.ytd}.ytd (archetype textureDictionary)`);
      else L.push(`  ${t.file}  -> ${t.ytd}.ytd  [${t.format}]${t.solidColour ? ' (solid material colour)' : ''}`);
    }
    L.push('');
  }
  if (r.warnings.length) {
    L.push('Warnings:');
    for (const w of r.warnings) L.push(`  - ${w}`);
    L.push('');
  }
  if (r.notes.length) {
    L.push('Notes:');
    for (const n of r.notes) L.push(`  - ${n}`);
  }
  return L.join('\n') + '\n';
}

/**
 * Export the scene as a FiveM resource folder.
 * @param {Object} app  the Vertex Forge App (uses app.sm and app.native.writeFile)
 * @param {Object} options
 * @param {string} options.dir  target resource folder
 * @param {boolean} [options.includeTextures=true]
 * @param {boolean} [options.solidColourTextures=true]  untextured materials get a small solid-colour texture
 * @param {'embed'|'png-stubs'} [options.textureMode='embed']  embed DDS in each ydr, or the old PNG + .ytd.xml stubs
 * @param {'A8R8G8B8'|'DXT5'} [options.alphaFormat='A8R8G8B8']  format of diffuse textures with alpha on alpha shaders
 * @param {number} [options.maxTextureSize=2048]
 * @param {boolean} [options.autoNormalSpec=true]  'default' + normalMap/specMap → normal_spec
 * @param {(q:{ytd:string,name:string})=>Promise<Uint8Array|null>} [options.getGameTextureDDS]  original DDS for mat.gta.embed
 * @param {(bytes:Uint8Array, mime:string)=>Promise<{rgba,width,height}|null>} [options.imageDecoder]  extra image decoder
 * @param {Set<string>|string[]} [options.vanillaTextureNames]  exact vanilla-name clash check
 * @param {'world'|'local'|null} [options.collisionSpace=null]  null: 'local' for MLOs, 'world' for maps
 * @param {'inverted'|'raw'} [options.mloEntityRotations='inverted']
 * @param {boolean|null} [options.writeYmf=null]  null = only for MLOs
 * @param {string} [options.ytypName]  default = prefix
 * @param {Object} [options.native]  override app.native (tests)
 * @returns {Promise<Object>} report (JSON-serialisable): mode, files, counts, warnings, notes, ...
 */
export default async function exportFiveMResource(app, options = {}) {
  const { dir, native = app.native } = options;
  if (!dir) throw new Error('exportFiveMResource: options.dir is required');
  if (!native?.writeFile) throw new Error('exportFiveMResource: app.native.writeFile is not available');
  // original game DDS for vanilla textures set to "embed", when the game texture helper is linked
  const getGameTextureDDS = options.getGameTextureDDS ?? (app.gtaTextures?.ddsFor ? (t) => app.gtaTextures.ddsFor(t).catch(() => null) : undefined);
  const { files, report } = await collectFiveMResource(app, { ...options, getGameTextureDDS });
  // its own folder inside the chosen one
  const folder = options.folder ? String(options.folder).trim().replace(/[<>:"/\\|?*]+/g, '_') : '';
  const root = String(dir).replace(/[\\/]+$/, '') + (folder ? '/' + folder : '');
  const written = [];
  // files of an earlier export to this folder that are no longer part of it are removed (only ones listed there)
  const listFile = `${root}/.vertex-forge-export.json`;
  if (folder) {
    try {
      const old = (await native.exists(listFile)) ? JSON.parse(await native.readFile(listFile, 'utf8')).files || [] : [];
      const now = new Set(files.map((f) => f.path));
      for (const p of old) {
        if (typeof p !== 'string' || now.has(p) || /(^|[\\/])\.\.([\\/]|$)|^[\\/]|:/.test(p)) continue;
        for (const q of [p, p.replace(/\.pso\.xml$/i, ''), p.replace(/\.xml$/i, ''), 'xml_source/' + p]) await native.remove(`${root}/${q}`).catch(() => {});
      }
    } catch (e) { report.notes.push('Old files in the folder were not cleaned up: ' + (e.message || e)); }
  }
  for (const f of files) {
    const p = `${root}/${f.path}`;
    await native.writeFile(p, f.data, f.encoding);
    written.push(p);
  }
  if (folder) await native.writeFile(listFile, JSON.stringify({ files: files.map((f) => f.path) }, null, 1));
  // XML -> binary with the CodeWalker-based helper, so stream/ is ready for FiveM as-is
  const binary = options.binary ?? true;
  let conversion = null;
  if (binary && native.gtatex?.convertResource) {
    const toolPath = app.settings?.get?.('gtaToolPath') || null;
    const ver = await native.gtatex.version(toolPath).catch(() => null);
    if (!ver) {
      conversion = { ok: false, skipped: true, error: 'Converter not installed (or too old to convert). Files are XML; install it via Settings → GTA tools, or convert in CodeWalker.' };
    } else {
      try {
        conversion = await native.gtatex.convertResource(toolPath, root, { keepXml: true });
      } catch (e) {
        conversion = { ok: false, error: String(e.message || e) };
      }
    }
    report.warnings = report.warnings || [];
    if (!conversion.ok) report.warnings.push('Binary conversion: ' + (conversion.error || `${conversion.failed?.length || 0} file(s) failed — see conversion.failed`));
  }
  return { ...report, dir: root, files: written, binary: conversion?.ok === true, conversion };
}

export { exportFiveMResource };
