// FiveM validation — the checks shown in the panel and returned by fivem_validate.
import { finalMesh } from '../core/modifiers.js';
import { getFivem, sceneData, COLLISION_MATERIALS, SHADER_PRESETS, BUDGETS, isExteriorRoom, FIVEM_TYPES } from './model.js';
import { rooms, portals, entities, portalInfo, roomAt, roomByName } from './mlo.js';
import { objectPosGta } from './coords.js';

/** Problems with an object/archetype name ([] when fine). */
export function nameProblems(name, prefix = '') {
  const out = [];
  if (/\s/.test(name)) out.push('contains spaces');
  if (name !== name.toLowerCase()) out.push('not lowercase');
  if (name.length > BUDGETS.maxNameLength) out.push(`longer than ${BUDGETS.maxNameLength} chars`);
  if (/[^a-z0-9_\-]/i.test(name.replace(/\s/g, ''))) out.push('has characters other than a-z 0-9 _ -');
  if (prefix && !name.toLowerCase().startsWith(prefix.toLowerCase() + '_')) out.push(`missing prefix "${prefix}_"`);
  return out;
}

/** Suggested valid name. */
export function fixName(name, prefix = '') {
  let n = name.toLowerCase().replace(/\.(\d+)$/, '_$1').replace(/[^a-z0-9_\-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (prefix && !n.startsWith(prefix + '_')) n = prefix + '_' + n;
  return n.slice(0, BUDGETS.maxNameLength);
}

/** Per-object warnings (for the panel). */
export function objectIssues(app, o) {
  const f = getFivem(o);
  const sd = sceneData(app);
  const issues = [];
  const add = (level, code, message) => issues.push({ level, code, object: o.name, message });
  const type = f?.type || 'drawable';
  const tris = finalMesh(o).triangleCount();
  if (type !== 'light' && !FIVEM_TYPES.includes(type)) add('error', 'bad_type', `unknown FiveM type "${type}"`);
  const gtaFile = o.userData.vf.props.gtaReplace !== false && (o.userData.vf.props.gtaYbn || (o.userData.vf.props.gtaXml && type === 'drawable'));
  const exported = !gtaFile && !o.userData.vf.props.noExport && ['drawable', 'collision', 'lod', 'room', 'portal', 'exterior', 'exterior_col'].includes(type);
  if (exported && o.visible !== false) {
    const np = nameProblems(o.name, ['drawable', 'collision', 'lod', 'exterior', 'exterior_col'].includes(type) ? sd.prefix : '');
    if (np.length) add('warn', 'name', `name "${o.name}" ${np.join(', ')} → suggest "${fixName(o.name, type === 'room' || type === 'portal' ? '' : sd.prefix)}"`);
  }
  if (type === 'drawable' && tris > BUDGETS.drawableTris) add('warn', 'poly_budget', `${tris} tris > ${BUDGETS.drawableTris} drawable budget (split it or add LODs)`);
  if (type === 'collision') {
    if (tris > BUDGETS.collisionTris) add('warn', 'poly_budget', `${tris} tris > ${BUDGETS.collisionTris} collision budget (simplify the collision)`);
    if (f.collisionMaterial && !COLLISION_MATERIALS.includes(f.collisionMaterial)) add('warn', 'material', `unknown collision material ${f.collisionMaterial}`);
    for (const [fi, m] of Object.entries(f.faceCollisionMaterials || {})) {
      if (+fi >= o.userData.vf.editMesh.faceCount) { add('warn', 'material', `face material for face ${fi} which no longer exists`); break; }
      if (!COLLISION_MATERIALS.includes(m)) { add('warn', 'material', `unknown collision material ${m} on face ${fi}`); break; }
    }
  }
  if (f?.shader && !SHADER_PRESETS[f.shader]) add('warn', 'shader', `unknown shader preset ${f.shader}`);
  if (f?.room && !roomByName(app, f.room)) add('error', 'room_missing', `assigned room "${f.room}" does not exist`);
  if (type === 'portal') {
    const pi = portalInfo(app, o);
    for (const p of pi.problems) add('error', 'portal', p);
  }
  if (type === 'entity') {
    if (!f.archetype) add('error', 'archetype', 'entity has no archetype');
    else {
      if (/door/i.test(f.archetype) && (f.flags ?? 0) !== 0) add('warn', 'door_flags', `door "${f.archetype}" has flags ${f.flags}; doors must be 0 or they won't open`);
      if (f.archetype !== f.archetype.toLowerCase()) add('info', 'archetype_case', 'archetype names are usually lowercase');
    }
    if (rooms(app).length && !f.room && !roomAt(app, objectPosGta(o))) add('warn', 'entity_room', 'entity is not inside any room (it will be placed in limbo)');
  }
  if (type === 'light' && rooms(app).length && !f.room && !roomAt(app, objectPosGta(o))) add('warn', 'light_room', 'light is not inside any room (it will light the outside)');
  if (type === 'lod') {
    if (!f.lodOf || !app.sm.resolve(f.lodOf)) add('warn', 'lod_of', `LOD source "${f.lodOf || ''}" not found`);
  }
  if ((type === 'drawable' || type === 'lod') && f?.shader === 'emissivenight' && f.emissiveMultiplier == null) add('info', 'emissive', 'emissivenight without emissiveMultiplier (defaults to 1)');
  if (type === 'room' && o.userData.vf.editMesh.vertexCount < 4) add('error', 'room_geometry', 'room has no volume');
  return issues;
}

/** Whole-scene validation. */
export function validate(app) {
  const sd = sceneData(app);
  const issues = [];
  const add = (level, code, message, object) => issues.push({ level, code, message, ...(object ? { object } : {}) });
  if (!sd.prefix || /[^a-z0-9_]/.test(sd.prefix)) add('warn', 'prefix', `prefix "${sd.prefix}" should be short lowercase a-z0-9_`);
  if (sd.prefix.length > 8) add('info', 'prefix', 'prefixes are usually short (3-5 chars)');
  const mn = nameProblems(sd.mloName);
  if (mn.length) add('warn', 'mlo_name', `MLO name "${sd.mloName}" ${mn.join(', ')}`);
  const R = rooms(app), P = portals(app), E = entities(app);
  const typed = app.sm.objects.filter((o) => getFivem(o));
  if (typed.length) {
    if (!R.length) add('error', 'no_rooms', 'MLO has no rooms (fivem_create_room)');
    if (R.length && !P.length) add('error', 'no_portals', 'MLO has no portals');
    const exits = P.filter((p) => isExteriorRoom(getFivem(p)?.portal?.toRoom));
    if (R.length && !exits.length) add('error', 'no_exit_portal', 'no exit portal (a portal with to_room = exterior); the interior will never be entered/visible');
    if (!app.sm.objects.some((o) => getFivem(o)?.type === 'collision')) add('warn', 'no_collision', 'no collision objects (fivem_make_collision)');
    // rooms without portals
    for (const r of R) if (!P.some((p) => { const pd = getFivem(p)?.portal || {}; return pd.fromRoom === r.name || pd.toRoom === r.name; })) add('warn', 'room_unconnected', `room "${r.name}" has no portals`, r.name);
    // duplicate names (case-insensitive)
    const seen = new Map();
    for (const o of app.sm.objects) { const k = o.name.toLowerCase(); if (seen.has(k)) add('error', 'dup_name', `"${o.name}" and "${seen.get(k)}" collide (names are case-insensitive hashes)`, o.name); else seen.set(k, o.name); }
  }
  for (const o of app.sm.objects) {
    if (!getFivem(o) && !typed.length) continue; // plain scene, no FiveM data → only budgets below
    issues.push(...objectIssues(app, o));
  }
  if (!typed.length) {
    for (const o of app.sm.objects) {
      const t = finalMesh(o).triangleCount();
      if (t > 25000) add('warn', 'poly_budget', `${t} tris > 25000 drawable budget`, o.name);
    }
    add('info', 'untagged', 'no FiveM data yet: tag objects with fivem_set_type, create rooms/portals, place entities');
  }
  const counts = { error: 0, warn: 0, info: 0 };
  for (const i of issues) counts[i.level]++;
  return { ok: counts.error === 0, counts, rooms: R.length, portals: P.length, entities: E.length, issues };
}
