// FiveM resource exporter: scene → CodeWalker XML (.ydr.xml / .ybn.xml / .ytyp.xml / .ymap.xml),
// _manifest.ymf (XML), texture PNGs + .ytd.xml stubs, fxmanifest.lua and README.txt.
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

import * as THREE from 'three';
import { buildExportMesh } from '../io/optimize.js';
import * as model from './model.js';
import { toGta, quatToGta } from './coords.js';
import { sanitizeName, aabb } from './xml/xmlUtil.js';
import { buildYdr, INTERIOR_COLOUR0, EXTERIOR_COLOUR0, SHADER_DEFS } from './xml/ydr.js';
import { buildYbn } from './xml/ybn.js';
import { buildYtyp } from './xml/ytyp.js';
import { buildYmap } from './xml/ymap.js';
import { buildFxmanifest } from './xml/fxmanifest.js';
import { buildYmfXml } from './xml/ymf.js';
import { parseDataUrl, pngInfo, solidColourPng, buildYtdXml } from './xml/texture.js';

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
  const em = obj.userData.vf.editMesh;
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
    const mat = faceMats[fi] ?? faceMats[String(fi)] ?? f.collisionMaterial ?? 'DEFAULT';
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
 * Build every file of the resource in memory (no I/O). Exposed for tests / previews.
 * @returns {{ files: Array<{path:string, data:string, encoding?:'base64'}>, report:Object }}
 */
export function collectFiveMResource(app, opts = {}) {
  const o = {
    includeTextures: true,
    solidColourTextures: true,   // untextured materials get an 8×8 PNG of their colour
    collisionSpace: 'world',     // 'world' | 'local'
    mloEntityRotations: 'inverted', // 'inverted' (CodeWalker/Sollumz) | 'raw' (wishlist)
    writeYmf: null,              // null = only for MLOs
    skipHidden: false,
    interiorColour0: INTERIOR_COLOUR0,
    exteriorColour0: EXTERIOR_COLOUR0,
    ...camelKeys(opts),
  };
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
  const colName = sanitizeName(o.collisionName || `${prefix}_col`);

  const objs = app.sm.objects.filter((ob) => !(o.skipHidden && !ob.visible));
  const byType = (t) => objs.filter((ob) => typeOf(ob) === t);
  const rooms = byType('room');
  const portals = byType('portal');
  const isMlo = rooms.length > 0 || portals.length > 0;
  let ymapName = sanitizeName(sd.ymapName || `${prefix}_milo_`);
  if (!isMlo && ymapName === `${prefix}_milo_`) ymapName = `${prefix}_map`;

  // ---------- names ----------
  const used = new Set([ytypName, colName]);
  const assetName = (obName) => {
    let base = sanitizeName(obName);
    if (!base.startsWith(prefix + '_')) base = sanitizeName(`${prefix}_${base}`);
    let n = base, i = 1;
    while (used.has(n)) n = `${base.slice(0, 59)}_${String(i++).padStart(2, '0')}`;
    used.add(n);
    if (n.length > BUDGETS.maxNameLength) warnings.push(`name "${n}" is longer than ${BUDGETS.maxNameLength} chars`);
    return n;
  };

  // ---------- rooms ----------
  const roomIndex = new Map(); // object name (and sanitized) → index (1..)
  const roomDefs = [{ name: 'limbo', bbMin: [0, 0, 0], bbMax: [0, 0, 0], timecycleName: '' }];
  for (const r of rooms) {
    const { positions } = localMeshGta(r, originGta);
    const box = aabb(positions) || { min: [0, 0, 0], max: [0, 0, 0] };
    const idx = roomDefs.length;
    const rf = getF(r);
    roomDefs.push({ name: sanitizeName(r.name), bbMin: box.min, bbMax: box.max, timecycleName: rf.timecycle || o.roomTimecycle || '', flags: rf.roomFlags ?? 0, floorId: rf.floorId ?? 0, obj: r });
    roomIndex.set(r.name, idx);
    roomIndex.set(sanitizeName(r.name), idx);
  }
  const roomOf = (name, what) => {
    if (!isMlo) return 0;
    if (isExterior(name)) { if (what) warnings.push(`${what} has no room → attached to limbo (exterior, room 0)`); return 0; }
    const i = roomIndex.get(name) ?? roomIndex.get(sanitizeName(name));
    if (i === undefined) { warnings.push(`${what || 'object'}: room "${name}" not found → limbo`); return 0; }
    return i;
  };

  // ---------- drawables (+ in-drawable LODs) ----------
  const drawObjs = byType('drawable');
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

  const prepMesh = (ob, ydrName, texState) => {
    const em = buildExportMesh(ob, meshOpts);
    const f = getF(ob);
    const mat = em.mat || {};
    const shader = SHADER_DEFS[f.shader] ? f.shader : 'default';
    if (f.shader && !SHADER_DEFS[f.shader]) warnings.push(`${ob.name}: unknown shader "${f.shader}" → default`);
    let textureName = null, alpha = (mat.opacity ?? 1) < 1;
    const texKey = mat.map ? `map:${mat.map}` : `col:${mat.color}`;
    if (o.includeTextures && texState.byKey.has(texKey)) {
      textureName = texState.byKey.get(texKey); // same image/colour already in this drawable's ytd
    } else if (o.includeTextures) {
      const du = mat.map ? parseDataUrl(mat.map) : null;
      if (du) {
        textureName = sanitizeName(`${ydrName}_d${texState.list.length || ''}`);
        const info = du.mime === 'image/png' ? pngInfo(du.base64) : null;
        // An alpha channel alone does not switch the shader: 'default' stays opaque unless the
        // material opacity < 1 (→ alpha.sps); decals use decal.sps. The ytd format follows the alpha.
        texState.list.push({ name: textureName, ext: du.ext, base64: du.base64, width: info?.width, height: info?.height, alpha: !!info?.hasAlpha || shader.startsWith('decal'), mime: du.mime });
      } else if (o.solidColourTextures) {
        textureName = sanitizeName(`${ydrName}_c${texState.list.length || ''}`);
        texState.list.push({ name: textureName, ext: 'png', base64: solidColourPng(mat.color || '#bfbfbf', 1), width: 8, height: 8, alpha: false, mime: 'image/png', solid: true });
      }
      if (textureName) texState.byKey.set(texKey, textureName);
    }
    const room = isMlo ? roomOf(f.room, null) : 0;
    return {
      mesh: {
        positions: em.positions, normals: em.normals, uvs: em.uvs, indices: em.indices,
        shader, textureName, emissiveMultiplier: f.emissiveMultiplier, alpha,
        colours0: isMlo && room > 0 ? o.interiorColour0 : o.exteriorColour0,
      },
      tris: em.indices.length / 3,
      room,
    };
  };

  for (const ob of [...drawObjs, ...extraDraw]) {
    const f = getF(ob);
    const name = assetName(ob.name);
    const texState = { list: [], byKey: new Map() };
    const hi = prepMesh(ob, name, texState);
    if (!hi.tris) { warnings.push(`${ob.name}: no triangles, skipped`); continue; }
    if (hi.tris > BUDGETS.drawableTris) warnings.push(`${ob.name}: ${hi.tris} triangles (budget ${BUDGETS.drawableTris})`);
    const lodSets = lodsByTarget.get(ob) || { med: [], low: [], vlow: [] };
    const lods = {}, lodDist = { high: f.lodDist };
    for (const k of ['med', 'low', 'vlow']) {
      lods[k] = lodSets[k].map((l) => prepMesh(l, name, texState).mesh);
      if (lodSets[k][0]) lodDist[k] = getF(lodSets[k][0]).lodDist;
    }
    const ydr = buildYdr({ name, meshes: [hi.mesh], lods, lodDist, defaultColour0: hi.mesh.colours0 });
    add(`stream/${name}.ydr.xml`, ydr.xml);
    const hasTex = texState.list.length > 0;
    if (hasTex) {
      add(`stream/${name}.ytd.xml`, buildYtdXml(texState.list));
      for (const t of texState.list) {
        add(`stream/${name}/${t.name}.${t.ext}`, t.base64, 'base64');
        texReport.push({ ytd: name, texture: t.name, file: `stream/${name}/${t.name}.${t.ext}`, format: t.alpha ? 'A8R8G8B8 (alpha, with mips)' : 'DXT1', solidColour: !!t.solid, width: t.width, height: t.height });
        if (t.mime !== 'image/png') notes.push(`${t.name}: source is ${t.mime}; convert to DDS before importing the ytd`);
      }
    }
    const radius = ydr.sphere.radius;
    const lodD = Number(f.lodDist ?? Math.max(150, Math.ceil(radius * 3)));
    archetypes.push({
      name, lodDist: lodD, flags: f.archetypeFlags ?? 0, bbMin: ydr.bbox.min, bbMax: ydr.bbox.max,
      bsCentre: ydr.sphere.center, bsRadius: radius, hdTextureDist: Math.min(lodD, 100),
      textureDictionary: hasTex ? name : '', assetName: name,
    });
    drawEntities.push({ archetypeName: name, obj: ob, room: hi.room, roomName: f.room, bbMin: ydr.bbox.min, bbMax: ydr.bbox.max, lodDist: lodD, flags: f.flags ?? STATIC_FLAGS });
  }

  // ---------- collision ----------
  const colObjs = byType('collision');
  let collisionInfo = null;
  if (colObjs.length) {
    const offset = o.collisionSpace === 'local' ? [0, 0, 0] : originGta;
    const meshes = colObjs.map((c) => {
      const m = collisionMeshFor(c, originGta, offset);
      m.roomId = isMlo ? roomOf(getF(c).room, null) : 0;
      if (m.indices.length / 3 > BUDGETS.collisionTris) warnings.push(`${c.name}: ${m.indices.length / 3} collision triangles (budget ${BUDGETS.collisionTris})`);
      return m;
    });
    const ybn = buildYbn({ name: colName, meshes });
    warnings.push(...ybn.warnings);
    add(`stream/${colName}.ybn.xml`, ybn.xml);
    collisionInfo = { name: colName, children: ybn.childCount, triangles: ybn.triCount, space: o.collisionSpace };
    if (o.collisionSpace !== 'local') notes.push(`Collision ${colName}.ybn is in GTA world space (MLO origin ${originGta.join(', ')} added); static .ybn files are not transformed by any entity.`);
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
      mloInstance: { archetypeName: mloName, position: originGta, rotation: [1, 0, 0, 0], lodDist: o.mloInstanceLodDist ?? 300,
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

  const writeYmf = o.writeYmf ?? isMlo;
  if (writeYmf) {
    add('stream/_manifest.ymf.xml', buildYmfXml({
      imapDependencies: [{ imapName: ymapName, manifestFlags: isMlo ? 'INTERIOR_DATA' : '', itypDepArray: [ytypName, ...(sd.itypDeps || []).map(sanitizeName)] }],
      interiors: isMlo ? [{ name: mloName, bounds: collisionInfo ? [colName] : [] }] : [],
    }));
  }

  add('fxmanifest.lua', buildFxmanifest({ description: `${prefix} ${isMlo ? 'MLO' : 'map'} (Vertex Forge export)`, ytyps: [ytypName] }));

  const report = {
    mode: isMlo ? 'mlo' : 'map',
    prefix, originGta, ytyp: ytypName, ymap: ymapName, mlo: isMlo ? mloName : null,
    mloEntityRotations: o.mloEntityRotations === 'raw' ? 'raw' : 'inverted',
    counts: {
      drawables: archetypes.length, lods: lodObjs.length, collisionObjects: colObjs.length,
      rooms: rooms.length, portals: portals.length, entities: propEntities.length, textures: texReport.length,
    },
    collision: collisionInfo,
    portalsPerRoom: isMlo ? portalReport : null,
    exitPortals: isMlo ? ytypRes.stats.exitPortals : null,
    textures: texReport,
    warnings: [...new Set(warnings)],
    notes,
  };
  add('README.txt', buildReadme(report, files));
  report.files = files.map((f) => f.path);
  return { files, report };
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
  L.push('1. TEXTURES (skip if none). For every <name>.ytd.xml in stream/ there is a folder stream/<name>/');
  L.push('   with PNG images. Convert each PNG to DDS with the same base name in the same folder');
  L.push('   (e.g. texconv, Paint.NET or GIMP DDS export; power-of-two sizes; generate mipmaps):');
  L.push('     - opaque textures:  DXT1 (BC1)');
  L.push('     - textures with alpha / decals:  uncompressed A8R8G8B8 WITH mips (DXT1 drops alpha)');
  L.push('   CodeWalker reads the real size/format from the DDS files.');
  L.push('2. Convert every .xml in stream/ with CodeWalker: open its RPF Explorer, browse to (or create)');
  L.push('   a writable folder, enable Edit mode and use "Import XML", then export/copy the resulting');
  L.push('   binary files back into stream/ (exact menu names differ between CodeWalker versions):');
  for (const x of xmls) L.push(`     ${x}  ->  ${x.replace(/\.xml$/, '')}`);
  L.push('   (.ytd.xml needs the folder of .dds files described in step 1.)');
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
    for (const t of r.textures) L.push(`  ${t.file}  -> ${t.ytd}.ytd  [${t.format}]${t.solidColour ? ' (solid material colour)' : ''}`);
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
 * @param {boolean} [options.solidColourTextures=true]
 * @param {'world'|'local'} [options.collisionSpace='world']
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
  const { files, report } = collectFiveMResource(app, options);
  const root = String(dir).replace(/[\\/]+$/, '');
  const written = [];
  for (const f of files) {
    const p = `${root}/${f.path}`;
    await native.writeFile(p, f.data, f.encoding);
    written.push(p);
  }
  return { ...report, dir: root, files: written };
}

export { exportFiveMResource };
