// Archetype definitions (.ytyp.xml) writer — CodeWalker meta XML (CMapTypes).
//
// Verified against:
//  - CodeWalker.Core/GameFiles/MetaTypes/MetaTypes.cs: CMapTypes, CBaseArchetypeDef, CMloArchetypeDef,
//    CMloRoomDef (note the game's own typo "exteriorVisibiltyDepth"), CMloPortalDef, CMloEntitySet,
//    CEntityDef field names and types.
//  - CodeWalker MetaXml.cs / XmlMeta.cs: Float_XYZ arrays (portal corners) are <Item>x, y, z</Item>
//    rows; uint arrays (attachedObjects, locations) are space-separated inner text; pointer arrays use
//    <Item type="...">.
//  - Sollumz/szio src/szio/gta5/cwxml/ytyp.py: element names, Corner text "x,y,z", room defaults
//    (blend 1, exteriorVisibiltyDepth -1).
//
// ROTATIONS — IMPORTANT, read before changing:
//  CONFIRMED IN GAME (FiveM session, garage MLO with 31 vanilla props): ytyp MLO entity rotations
//  must be written INVERTED. This matches both reference implementations:
//   * CodeWalker YmapFile.cs, YmapEntityDef(mloParent, MCEntityDef ent, ...):
//       MloRefOrientation = Quaternion.Invert(raw rotation)   → MLO child rotations are stored inverted;
//   * Sollumz ytyp/ytypexport.py returns `rotation.inverted()` for MLO entities.
//  So both write the CONJUGATE for ytyp MLO entities (like ymap CEntityDef; only CMloInstanceDef in a
//  ymap is un-inverted). Note a 180° yaw is unchanged by inversion, so "props rotated 180°" bugs are
//  not explained by this. This builder takes the TRUE entity orientation and, by default, writes the
//  conjugate (invertEntityRotations = true). Pass invertEntityRotations:false to write raw values.

import { XmlWriter, num, joaat, aabbUnion, transformAabb } from './xmlUtil.js';
import { writeEntityFields } from './ymap.js';

function writeArchetypeBase(w, a, assetTypeDefault) {
  w.value('lodDist', a.lodDist ?? 100);
  w.uvalue('flags', a.flags ?? 0);
  w.uvalue('specialAttribute', a.specialAttribute ?? 0);
  w.vec3('bbMin', a.bbMin || [0, 0, 0]);
  w.vec3('bbMax', a.bbMax || [0, 0, 0]);
  const c = a.bsCentre || (a.bbMin && a.bbMax ? a.bbMin.map((v, i) => (v + a.bbMax[i]) / 2) : [0, 0, 0]);
  const r = a.bsRadius ?? (a.bbMin && a.bbMax ? Math.hypot(...a.bbMax.map((v, i) => v - a.bbMin[i])) / 2 : 0);
  w.vec3('bsCentre', c);
  w.value('bsRadius', r);
  w.value('hdTextureDist', a.hdTextureDist ?? Math.min(100, a.lodDist ?? 100));
  w.text('name', a.name);
  w.text('textureDictionary', a.textureDictionary ?? '');
  w.text('clipDictionary', a.clipDictionary ?? '');
  w.text('drawableDictionary', a.drawableDictionary ?? '');
  w.text('physicsDictionary', a.physicsDictionary ?? '');
  w.text('assetType', a.assetType || assetTypeDefault);
  w.text('assetName', a.assetName ?? (assetTypeDefault === 'ASSET_TYPE_ASSETLESS' ? '' : a.name));
  w.leaf('extensions');
}

const uintList = (arr) => (arr || []).map((v) => String(Math.round(Number(v)) >>> 0)).join(' ');

/**
 * Compute per-room portal counts and attached objects. Exposed for validation/reporting.
 * @returns {{ portalCount:number[], exitPortals:number, attached:number[][] }}
 */
export function mloRoomStats(mlo) {
  const n = mlo.rooms.length;
  const portalCount = new Array(n).fill(0);
  let exitPortals = 0;
  for (const p of mlo.portals || []) {
    if (p.roomFrom >= 0 && p.roomFrom < n) portalCount[p.roomFrom]++;
    if (p.roomTo >= 0 && p.roomTo < n && p.roomTo !== p.roomFrom) portalCount[p.roomTo]++;
    if (p.roomTo === 0 || p.roomFrom === 0) exitPortals++;
  }
  const attached = Array.from({ length: n }, () => []);
  (mlo.entities || []).forEach((e, i) => {
    const r = Number.isInteger(e.room) && e.room >= 0 && e.room < n ? e.room : 0;
    attached[r].push(i);
  });
  return { portalCount, exitPortals, attached };
}

/**
 * Build a .ytyp.xml.
 * @param {Object} p
 * @param {string} p.name  ytyp name
 * @param {Array}  p.archetypes  CBaseArchetypeDef: [{ name, lodDist, flags?, bbMin, bbMax, bsCentre?, bsRadius?, hdTextureDist?,
 *                               textureDictionary?, physicsDictionary?, drawableDictionary?, assetName?, assetType? }]
 * @param {Object} [p.mlo]  CMloArchetypeDef:
 *   { name, lodDist?, flags?, mloFlags?, bbMin?, bbMax?,
 *     rooms: [{ name, bbMin, bbMax, blend?, timecycleName?, secondaryTimecycleName?, flags?, portalCount?, floorId?,
 *               exteriorVisibilityDepth?, attachedObjects? }]   — rooms[0] MUST be 'limbo' (the exterior),
 *     portals: [{ roomFrom, roomTo, corners:[4×[x,y,z]], flags?, mirrorPriority?, opacity?, audioOcclusion?, attachedObjects? }],
 *     entities: [{ archetypeName, position, rotation [w,x,y,z] TRUE orientation, flags, lodDist, room?: room index,
 *                  bbMin?, bbMax? }],
 *     entitySets?: [{ name, locations:number[] (room per entity), entities:[...] }],
 *     invertEntityRotations?: boolean (default true, see header) }
 * @returns {{ xml:string, warnings:string[], stats?:ReturnType<typeof mloRoomStats> }}
 */
export function buildYtyp(p) {
  const warnings = [];
  const w = new XmlWriter();
  w.open('CMapTypes');
  w.leaf('extensions');
  const archs = p.archetypes || [];
  const mlo = p.mlo || null;
  let stats;
  if (!archs.length && !mlo) w.leaf('archetypes');
  else {
    w.open('archetypes');
    for (const a of archs) {
      w.open('Item', { type: 'CBaseArchetypeDef' });
      writeArchetypeBase(w, a, 'ASSET_TYPE_DRAWABLE');
      w.close('Item');
    }
    if (mlo) {
      if (!mlo.rooms?.length || String(mlo.rooms[0].name).toLowerCase() !== 'limbo') {
        throw new Error('buildYtyp: mlo.rooms[0] must be the "limbo" room (exterior, index 0)');
      }
      stats = mloRoomStats(mlo);
      const invert = mlo.invertEntityRotations !== false;
      // MLO archetype bounds: union of entity boxes unless given.
      let bb = mlo.bbMin && mlo.bbMax ? { min: mlo.bbMin, max: mlo.bbMax } : null;
      if (!bb) bb = aabbUnion((mlo.entities || []).map((e) => (e.bbMin && e.bbMax ? transformAabb({ min: e.bbMin, max: e.bbMax }, e.position, e.rotation || [1, 0, 0, 0]) : null)));
      w.open('Item', { type: 'CMloArchetypeDef' });
      writeArchetypeBase(w, { ...mlo, bbMin: bb?.min, bbMax: bb?.max }, 'ASSET_TYPE_ASSETLESS');
      w.uvalue('mloFlags', mlo.mloFlags ?? 0);
      // entities
      const ents = mlo.entities || [];
      if (!ents.length) w.leaf('entities');
      else {
        w.open('entities');
        ents.forEach((e, i) => {
          w.open('Item', { type: 'CEntityDef' });
          writeEntityFields(w, { ...e, guid: e.guid ?? joaat(`${mlo.name}:${i}:${e.archetypeName}`) }, invert, { index: i, lodLevel: 'LODTYPES_DEPTH_HD' });
          w.close('Item');
        });
        w.close('entities');
      }
      // rooms
      w.open('rooms');
      mlo.rooms.forEach((r, i) => {
        w.open('Item');
        w.text('name', r.name);
        w.vec3('bbMin', r.bbMin || [0, 0, 0]);
        w.vec3('bbMax', r.bbMax || [0, 0, 0]);
        w.value('blend', r.blend ?? 1);
        w.text('timecycleName', r.timecycleName ?? '');
        w.text('secondaryTimecycleName', r.secondaryTimecycleName ?? '');
        w.uvalue('flags', r.flags ?? 0);
        w.uvalue('portalCount', r.portalCount ?? stats.portalCount[i]);
        w.ivalue('floorId', r.floorId ?? 0);
        w.ivalue('exteriorVisibiltyDepth', r.exteriorVisibilityDepth ?? -1);
        w.inline('attachedObjects', uintList(r.attachedObjects ?? stats.attached[i]));
        w.close('Item');
        if (i > 0 && stats.portalCount[i] === 0) warnings.push(`room "${r.name}" has no portals (it will never be visible)`);
      });
      w.close('rooms');
      // portals
      const portals = mlo.portals || [];
      if (!portals.length) w.leaf('portals');
      else {
        w.open('portals');
        portals.forEach((pt, i) => {
          if (!pt.corners || pt.corners.length !== 4) warnings.push(`portal ${i} has ${pt.corners?.length ?? 0} corners (needs 4)`);
          w.open('Item');
          w.uvalue('roomFrom', pt.roomFrom);
          w.uvalue('roomTo', pt.roomTo);
          w.uvalue('flags', pt.flags ?? 0);
          w.uvalue('mirrorPriority', pt.mirrorPriority ?? 0);
          w.uvalue('opacity', pt.opacity ?? 0);
          w.uvalue('audioOcclusion', pt.audioOcclusion ?? 0);
          w.open('corners');
          for (const c of (pt.corners || []).slice(0, 4)) w.inline('Item', `${num(c[0])}, ${num(c[1])}, ${num(c[2])}`);
          w.close('corners');
          w.inline('attachedObjects', uintList(pt.attachedObjects));
          w.close('Item');
        });
        w.close('portals');
      }
      // entity sets
      const sets = mlo.entitySets || [];
      if (!sets.length) w.leaf('entitySets');
      else {
        w.open('entitySets');
        for (const s of sets) {
          w.open('Item');
          w.text('name', s.name);
          w.inline('locations', uintList(s.locations));
          if (!s.entities?.length) w.leaf('entities');
          else {
            w.open('entities');
            s.entities.forEach((e, i) => {
              w.open('Item', { type: 'CEntityDef' });
              writeEntityFields(w, e, invert, { index: i, lodLevel: 'LODTYPES_DEPTH_HD' });
              w.close('Item');
            });
            w.close('entities');
          }
          w.close('Item');
        }
        w.close('entitySets');
      }
      w.leaf('timeCycleModifiers');
      w.close('Item');
      if (stats.exitPortals === 0) warnings.push('MLO has no exit portal (no portal to/from limbo room 0): the interior will not be visible from outside / will not load correctly');
    }
    w.close('archetypes');
  }
  w.text('name', p.name);
  const deps = p.dependencies || [];
  if (deps.length) { w.open('dependencies'); for (const d of deps) w.text('Item', d); w.close('dependencies'); } else w.leaf('dependencies');
  w.leaf('compositeEntityTypes', { itemType: 'CCompositeEntityType' });
  w.close('CMapTypes');
  return { xml: w.toString(), warnings, stats };
}

export function buildYtypXml(p) { return buildYtyp(p).xml; }
