// Map data (.ymap.xml) writer — CodeWalker meta XML (CMapData).
//
// Verified against:
//  - CodeWalker.Core/GameFiles/MetaTypes/MetaTypes.cs (CMapData, CEntityDef, CMloInstanceDef field
//    names/types) and MetaXml.cs / XmlMeta.cs (how CodeWalker writes/reads them: Float_XYZ as
//    x/y/z attributes, Float_XYZW as x/y/z/w, scalars as value="", enums as inner text, pointer
//    arrays as <Item type="CEntityDef">).
//  - Sollumz test assets cwxml/ymap/test_mlo.ymap.xml, test_hd_lod_pair(_lod).ymap.xml (element order,
//    empty containers, MLO instance fields, contentFlags 1 = HD, 2 = LOD, 8 = MLO).
//  - Rotation storage, CodeWalker YmapFile.cs YmapEntityDef: CEntityDef.rotation is stored INVERTED
//    (conjugate) — "CMloInstanceDef quaternions aren't inverted, but CEntityDef ones are". Sollumz
//    ymapexport.py does the same.
//
// Unsure (flagged):
//  - streamingExtents: we use the union of entity boxes grown by each entity's lodDist (CodeWalker's
//    own CalcExtents is similar); entitiesExtents = union of entity world boxes.
//  - lodLevel for parentless entities: LODTYPES_DEPTH_ORPHANHD (Rockstar convention for HD entities
//    without a LOD parent); MLO instances default to LODTYPES_DEPTH_HD as in the Sollumz sample.

import { XmlWriter, num, joaat, quatNorm, quatConj, transformAabb, aabbUnion } from './xmlUtil.js';

/**
 * Write the shared CEntityDef fields (used for ymap entities, the MLO instance and ytyp MLO entities).
 * @param {XmlWriter} w
 * @param {Object} e  { archetypeName, flags, guid?, position[3], rotation [w,x,y,z] (TRUE orientation),
 *                      rawRotation?: [w,x,y,z] written verbatim, scaleXY?, scaleZ?, parentIndex?, lodDist?,
 *                      childLodDist?, lodLevel?, numChildren?, priorityLevel?, ambientOcclusionMultiplier?,
 *                      artificialAmbientOcclusion?, tintValue? }
 * @param {boolean} invert  store the conjugate of `rotation`
 */
export function writeEntityFields(w, e, invert, defaults = {}) {
  const q = e.rawRotation ? e.rawRotation : (invert ? quatConj(quatNorm(e.rotation)) : quatNorm(e.rotation));
  w.text('archetypeName', e.archetypeName);
  w.uvalue('flags', e.flags ?? defaults.flags ?? 1572896);
  w.uvalue('guid', e.guid ?? joaat(`${e.archetypeName}:${(e.position || []).join(',')}:${defaults.index ?? 0}`));
  w.vec3('position', e.position || [0, 0, 0]);
  w.leaf('rotation', { x: num(q[1]), y: num(q[2]), z: num(q[3]), w: num(q[0]) });
  w.value('scaleXY', e.scaleXY ?? 1);
  w.value('scaleZ', e.scaleZ ?? 1);
  w.ivalue('parentIndex', e.parentIndex ?? -1);
  w.value('lodDist', e.lodDist ?? defaults.lodDist ?? 100);
  w.value('childLodDist', e.childLodDist ?? 0);
  w.text('lodLevel', e.lodLevel || defaults.lodLevel || 'LODTYPES_DEPTH_HD');
  w.uvalue('numChildren', e.numChildren ?? 0);
  w.text('priorityLevel', e.priorityLevel || 'PRI_REQUIRED');
  w.leaf('extensions');
  w.ivalue('ambientOcclusionMultiplier', e.ambientOcclusionMultiplier ?? 255);
  w.ivalue('artificialAmbientOcclusion', e.artificialAmbientOcclusion ?? 255);
  w.uvalue('tintValue', e.tintValue ?? 0);
}

function entityBox(e) {
  const pos = e.position || [0, 0, 0];
  if (e.bbMin && e.bbMax) return transformAabb({ min: e.bbMin, max: e.bbMax }, pos, e.rotation || [1, 0, 0, 0]);
  return { min: pos.slice(), max: pos.slice() };
}

/**
 * Build a .ymap.xml.
 * @param {Object} p
 * @param {string} p.name
 * @param {string} [p.parent]
 * @param {number} [p.flags=0]
 * @param {number} [p.contentFlags]  auto: 1 (HD entities) | 2 (LOD entities) | 8 (MLO instance)
 * @param {Array}  p.entities  [{ archetypeName, position, rotation [w,x,y,z] TRUE orientation (written inverted),
 *                              flags, lodDist, bbMin?, bbMax? (archetype-local box, for extents), ...CEntityDef fields }]
 * @param {Object} [p.mloInstance]  { archetypeName, position, rotation [w,x,y,z] (written as-is), flags?, lodDist?,
 *                              numExitPortals?, groupId?, floorId?, defaultEntitySets?: string[], MLOInstflags?, bbMin?, bbMax? }
 * @param {string[]} [p.physicsDictionaries]
 * @param {{name?, exportedBy?, owner?, time?}} [p.block]
 */
export function buildYmap(p) {
  const ents = p.entities || [];
  const mlo = p.mloInstance || null;
  const boxes = [];
  const sboxes = [];
  const all = mlo ? [...ents, mlo] : ents;
  for (const e of all) {
    const b = entityBox(e);
    boxes.push(b);
    const d = Number(e.lodDist ?? 100);
    sboxes.push({ min: b.min.map((v) => v - d), max: b.max.map((v) => v + d) });
  }
  const ext = aabbUnion(boxes) || { min: [0, 0, 0], max: [0, 0, 0] };
  const sext = aabbUnion(sboxes) || { min: [0, 0, 0], max: [0, 0, 0] };
  let contentFlags = p.contentFlags;
  if (contentFlags == null) {
    contentFlags = 0;
    const isLod = (e) => /^LODTYPES_DEPTH_(LOD|SLOD\d)$/.test(e.lodLevel || '');
    if (ents.some((e) => !isLod(e))) contentFlags |= 1;
    if (ents.some(isLod)) contentFlags |= 2;
    if (mlo) contentFlags |= 8;
  }

  const w = new XmlWriter();
  w.open('CMapData');
  w.text('name', p.name);
  w.text('parent', p.parent || '');
  w.uvalue('flags', p.flags ?? 0);
  w.uvalue('contentFlags', contentFlags);
  w.vec3('streamingExtentsMin', sext.min);
  w.vec3('streamingExtentsMax', sext.max);
  w.vec3('entitiesExtentsMin', ext.min);
  w.vec3('entitiesExtentsMax', ext.max);
  if (!all.length) w.leaf('entities');
  else {
    w.open('entities');
    ents.forEach((e, i) => {
      w.open('Item', { type: 'CEntityDef' });
      writeEntityFields(w, e, true, { index: i, lodLevel: (e.parentIndex ?? -1) < 0 && !e.numChildren ? 'LODTYPES_DEPTH_ORPHANHD' : 'LODTYPES_DEPTH_HD' });
      w.close('Item');
    });
    if (mlo) {
      w.open('Item', { type: 'CMloInstanceDef' });
      writeEntityFields(w, mlo, false, { index: ents.length, flags: 1572872, lodDist: 200, lodLevel: 'LODTYPES_DEPTH_HD' });
      w.uvalue('groupId', mlo.groupId ?? 0);
      w.uvalue('floorId', mlo.floorId ?? 0);
      const sets = mlo.defaultEntitySets || [];
      if (sets.length) { w.open('defaultEntitySets'); for (const s of sets) w.text('Item', s); w.close('defaultEntitySets'); } else w.leaf('defaultEntitySets');
      w.uvalue('numExitPortals', mlo.numExitPortals ?? 1);
      w.uvalue('MLOInstflags', mlo.MLOInstflags ?? 0);
      w.close('Item');
    }
    w.close('entities');
  }
  w.leaf('containerLods', { itemType: 'rage__fwContainerLodDef' });
  w.leaf('boxOccluders', { itemType: 'BoxOccluder' });
  w.leaf('occludeModels', { itemType: 'OccludeModel' });
  const pd = p.physicsDictionaries || [];
  if (pd.length) { w.open('physicsDictionaries'); for (const d of pd) w.text('Item', d); w.close('physicsDictionaries'); } else w.leaf('physicsDictionaries');
  w.open('instancedData');
  w.leaf('ImapLink');
  w.leaf('PropInstanceList', { itemType: 'rage__fwPropInstanceListDef' });
  w.leaf('GrassInstanceList', { itemType: 'rage__fwGrassInstanceListDef' });
  w.close('instancedData');
  w.leaf('timeCycleModifiers', { itemType: 'CTimeCycleModifier' });
  w.leaf('carGenerators', { itemType: 'CCarGen' });
  w.open('LODLightsSOA');
  w.leaf('direction', { itemType: 'FloatXYZ' });
  for (const t of ['falloff', 'falloffExponent', 'timeAndStateFlags', 'hash', 'coneInnerAngle', 'coneOuterAngleOrCapExt', 'coronaIntensity']) w.leaf(t);
  w.close('LODLightsSOA');
  w.open('DistantLODLightsSOA');
  w.leaf('position', { itemType: 'FloatXYZ' });
  w.leaf('RGBI');
  w.uvalue('numStreetLights', 0);
  w.uvalue('category', 0);
  w.close('DistantLODLightsSOA');
  const b = p.block || {};
  w.open('block');
  w.uvalue('version', 0);
  w.uvalue('flags', 0);
  w.text('name', b.name ?? p.name);
  w.text('exportedBy', b.exportedBy ?? 'Vertex Forge');
  w.text('owner', b.owner ?? '');
  w.text('time', b.time ?? '');
  w.close('block');
  w.close('CMapData');
  return { xml: w.toString(), entitiesExtents: ext, streamingExtents: sext, contentFlags };
}

export function buildYmapXml(p) { return buildYmap(p).xml; }
