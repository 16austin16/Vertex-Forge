// FiveM commands. Every position / rotation parameter and result is in GTA space (Z-up, metres,
// quaternions [w,x,y,z]). Registered with extension:'fivem' so the registry refuses them while FiveM mode is off.
import { finalMesh } from '../core/modifiers.js';
import { showRealModels, canShowModels } from './realModels.js';
import * as THREE from 'three';
import { EditMesh } from '../core/EditMesh.js';
import { analyzeMesh } from '../core/analysis.js';
import {
  getFivem, setFivem, sceneData, setSceneData, FIVEM_TYPES, COLLISION_MATERIALS, SHADER_PRESETS, ENTITY_FLAGS, LOD_LEVELS, isExteriorRoom, fivemType,
} from './model.js';
import { toGta, toApp, quatToApp, headingToQuat, objectPosGta, objectQuatGta, wxyzToThree } from './coords.js';
import { buildWallWithOpenings, gtaMeshToApp, boxGta, checkPortalWinding, entityProxyMesh } from './geometry.js';
import { registerInteriorProxyCommands } from './interiorProxies.js';
import { isShell, listMlo, worldBoxGta, roomByName, roomAt, portalInfo, entityInfo, portals, rv } from './mlo.js';
import { validate, fixName } from './validate.js';
import { applyStyle, refreshStyles } from './style.js';
import { DEFAULT_ROOM_TIMECYCLE } from './timecycles.js';
import { simplifyEditMesh, LOD_DEFAULT_DIST } from './lod.js';
import { registerDoorCommands, doorOf } from './doors.js';

const NON_GROUND = new Set(['room', 'portal', 'entity', 'lod', 'light']);

export function need(app, ref) {
  const o = app.sm.resolve(ref);
  if (!o) throw new Error(`Object not found: ${ref}`);
  return o;
}
const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const vec3 = (v, what) => {
  if (!Array.isArray(v) || v.length < 3 || v.slice(0, 3).some((x) => !Number.isFinite(+x))) throw new Error(`${what} must be [x,y,z] numbers`);
  return v.slice(0, 3).map(Number);
};

/** Object summary in GTA coords. */
export function gtaInfo(app, o) {
  const b = worldBoxGta(o);
  return {
    id: o.userData.vf.id, name: o.name, visible: o.visible, fivem: getFivem(o),
    position: rv(objectPosGta(o)), quaternion_wxyz: rv(objectQuatGta(o)),
    bbox_min: rv(b.min), bbox_max: rv(b.max), tris: finalMesh(o).triangleCount(),
  };
}

function addGtaObject(app, positions, faces, uvs, opts) {
  const { editMesh, positionApp } = gtaMeshToApp(positions, faces, uvs, opts.centre || null);
  const o = app.sm.addMesh(editMesh, { name: opts.name, position: positionApp, mat: opts.mat, props: { fivem: opts.fivem } });
  applyStyle(app, o);
  return o;
}

/** Downward raycast in GTA coords. Ignores rooms/portals/entity markers/LODs unless include_helpers. */
export function raycastDownGta(app, x, y, fromZ = 1000, { ignore = [], includeHelpers = false } = {}) {
  const origin = new THREE.Vector3(...toApp([x, y, fromZ]));
  const rc = new THREE.Raycaster(origin, new THREE.Vector3(0, -1, 0));
  const ign = new Set(list(ignore).map((r) => app.sm.resolve(r)).filter(Boolean));
  const targets = app.sm.objects.filter((o) => o.visible && !ign.has(o) && (includeHelpers || !NON_GROUND.has(fivemType(o))));
  // rooms render back-faces only; raycast against front faces of everything else
  const hit = rc.intersectObjects(targets, false)[0];
  if (!hit) return { hit: false };
  const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : null;
  const p = toGta(hit.point);
  return { hit: true, z: Math.round(p[2] * 1e5) / 1e5, point: rv(p), object: hit.object.name, normal: n ? rv(toGta(n)) : null, distance: Math.round(hit.distance * 1e5) / 1e5, face: hit.object.geometry.userData.triFace?.[hit.faceIndex] };
}

function normMaterial(m) {
  if (m == null) return null;
  const u = String(m).toUpperCase();
  if (!COLLISION_MATERIALS.includes(u)) throw new Error(`Unknown collision material ${m}. Options: ${COLLISION_MATERIALS.join(', ')}`);
  return u;
}

function entityRotation(p) {
  const q = p.quaternion_wxyz || p.rotation_wxyz || (Array.isArray(p.rotation) && p.rotation.length === 4 ? p.rotation : null);
  if (q) { const t = wxyzToThree(q.map(Number)).normalize(); return [t.w, t.x, t.y, t.z]; }
  if (p.heading != null) return headingToQuat(+p.heading);
  return [1, 0, 0, 0];
}

function setGtaTransform(o, p) {
  if (p.position) o.position.fromArray(toApp(vec3(p.position, 'position')));
  if (p.quaternion_wxyz || p.rotation_wxyz || p.heading != null) {
    const qa = quatToApp(entityRotation(p));
    o.quaternion.set(qa[1], qa[2], qa[3], qa[0]);
  }
  o.updateMatrixWorld();
}

export function registerFivemCommands(app) {
  registerDoorCommands(app);
  const R = (c) => app.commands.register({ extension: 'fivem', ...c });

  R({
    name: 'fivem_set_type',
    description: `Tag objects for FiveM export. type: ${FIVEM_TYPES.join('|')}. Optional: shader (${Object.keys(SHADER_PRESETS).join('|')}), emissive_multiplier, room (room object name; auto_room:true assigns by containment), collision_material, archetype, flags, lod_dist, lod_level, lod_of. Pass null to clear a field.`,
    params: { objects: 'string[] (or object: string)', type: 'string?', timecycle: 'string? (rooms: timecycle modifier, empty = the MLO default)', shader: 'string?', emissive_multiplier: 'number?', room: 'string?', auto_room: 'bool?', collision_material: 'string?', archetype: 'string?', flags: 'number?', lod_dist: 'number?', lod_level: 'string?', lod_of: 'string?' },
    run: (a, p) => {
      const objs = [...list(p.objects), ...list(p.object)].map((r) => need(a, r));
      if (!objs.length) throw new Error('objects required');
      if (p.type != null && !FIVEM_TYPES.includes(p.type)) throw new Error(`type must be one of ${FIVEM_TYPES.join(', ')}`);
      if (p.shader != null && !SHADER_PRESETS[p.shader]) throw new Error(`shader must be one of ${Object.keys(SHADER_PRESETS).join(', ')}`);
      if (p.lod_level != null && !LOD_LEVELS.includes(p.lod_level)) throw new Error(`lod_level must be one of ${LOD_LEVELS.join(', ')}`);
      if (p.room && !roomByName(a, p.room)) throw new Error(`room "${p.room}" not found`);
      const patch = {};
      const map = { timecycle: 'timecycle', type: 'type', shader: 'shader', emissive_multiplier: 'emissiveMultiplier', room: 'room', archetype: 'archetype', flags: 'flags', lod_dist: 'lodDist', lod_level: 'lodLevel', lod_of: 'lodOf' };
      for (const [k, f] of Object.entries(map)) if (k in p) patch[f] = p[k];
      if ('collision_material' in p) patch.collisionMaterial = normMaterial(p.collision_material);
      for (const o of objs) {
        const pp = { ...patch };
        if (p.auto_room) pp.room = roomAt(a, worldBoxGta(o).centre) || null;
        if (pp.type === 'entity' && getFivem(o)?.flags == null && pp.flags == null) pp.flags = /door/i.test(pp.archetype || getFivem(o)?.archetype || '') ? ENTITY_FLAGS.DOOR : ENTITY_FLAGS.STATIC;
        if (pp.type === 'collision' && !getFivem(o)?.collisionMaterial && !pp.collisionMaterial) pp.collisionMaterial = 'CONCRETE';
        setFivem(o, pp);
        applyStyle(a, o);
      }
      refreshStyles(a);
      a.events.emit('scene');
      a.commit('FiveM type');
      return objs.map((o) => ({ name: o.name, fivem: getFivem(o) }));
    },
  });

  R({
    name: 'fivem_clear',
    description: 'Remove FiveM data from objects (restores their normal look).',
    params: { objects: 'string[]' },
    run: (a, p) => {
      const objs = list(p.objects).map((r) => need(a, r));
      for (const o of objs) { setFivem(o, null); applyStyle(a, o); }
      a.events.emit('scene'); a.commit('FiveM clear');
      return { cleared: objs.map((o) => o.name) };
    },
  });

  R({
    name: 'fivem_create_room',
    description: 'Create an MLO room box from GTA min/max, or fit_to objects (bbox of their world geometry, + padding). assign (default true) sets the fitted objects\' room.',
    params: { name: 'string', min: '[x,y,z]? GTA', max: '[x,y,z]? GTA', fit_to: 'string[]?', padding: 'number? (m, default 0)', assign: 'bool?', select: 'bool? (default true; false keeps the selection and Edit mode)' },
    run: (a, p) => {
      if (!p.name) throw new Error('name required');
      let mn, mx;
      const fit = list(p.fit_to).map((r) => need(a, r));
      if (fit.length) {
        mn = [Infinity, Infinity, Infinity]; mx = [-Infinity, -Infinity, -Infinity];
        for (const o of fit) { const b = worldBoxGta(o); for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], b.min[k]); mx[k] = Math.max(mx[k], b.max[k]); } }
      } else { mn = vec3(p.min, 'min'); mx = vec3(p.max, 'max'); }
      const pad = +p.padding || 0;
      const lo = mn.map((v, k) => Math.min(v, mx[k]) - pad), hi = mn.map((v, k) => Math.max(v, mx[k]) + pad);
      if (hi.some((v, k) => v - lo[k] < 1e-4)) throw new Error('room box has no volume');
      if (roomByName(a, p.name)) throw new Error(`a room named "${p.name}" already exists`);
      const { positions, faces } = boxGta(lo, hi);
      const o = addGtaObject(a, positions, faces, null, { name: p.name, fivem: { type: 'room' } });
      if (o.name !== p.name) a.sm.rename(o, p.name);
      if (fit.length && p.assign !== false) for (const f of fit) if (!['room', 'portal'].includes(fivemType(f))) setFivem(f, { room: o.name, type: getFivem(f)?.type || 'drawable' });
      refreshStyles(a);
      if (p.select !== false) a.sm.select([o]);
      a.commit('Create room');
      return { ...gtaInfo(a, o), bbox_min: rv(lo), bbox_max: rv(hi), assigned: fit.length && p.assign !== false ? fit.map((f) => f.name) : [] };
    },
  });

  R({
    name: 'fivem_create_portal',
    description: 'Create a portal quad from 4 GTA corners between from_room and to_room (room name, or "exterior"/"" for outside). The winding is checked so the normal points from → to (exit portals: away from the interior) and auto-fixed with a warning. from_room "exterior" is accepted and stored as room → exterior.',
    params: { corners: '[[x,y,z] x4] GTA', from_room: 'string', to_room: 'string? (default exterior)', name: 'string?', flags: 'number?', opacity: 'number?', select: 'bool? (default true; false keeps the selection and Edit mode)' },
    run: (a, p) => {
      const corners = list(p.corners).map((c, i) => vec3(c, `corners[${i}]`));
      if (corners.length !== 4) throw new Error('corners must be 4 points');
      // exit portals are always stored room → exterior, so "from exterior" is turned round
      const turned = isExteriorRoom(p.from_room) && p.from_room && !isExteriorRoom(p.to_room);
      if (turned) p = { ...p, from_room: p.to_room, to_room: 'exterior' };
      const from = roomByName(a, p.from_room);
      if (!from) throw new Error(isExteriorRoom(p.from_room) ? 'a portal needs at least one room' : `from_room "${p.from_room}" not found`);
      const exit = isExteriorRoom(p.to_room);
      const to = exit ? null : roomByName(a, p.to_room);
      if (!exit && !to) throw new Error(`to_room "${p.to_room}" not found (use "exterior" for an exit portal)`);
      if (to === from) throw new Error('from_room and to_room are the same');
      const chk = checkPortalWinding(corners, worldBoxGta(from).centre, to ? worldBoxGta(to).centre : null);
      const name = p.name || `portal_${from.name}_${exit ? 'exterior' : to.name}`;
      const o = addGtaObject(a, chk.corners, [[0, 1, 2, 3]], null, {
        name, centre: chk.centre,
        fivem: { type: 'portal', portal: { fromRoom: from.name, toRoom: exit ? 'exterior' : to.name, flags: +p.flags || 0, opacity: p.opacity ?? 0 } },
      });
      refreshStyles(a);
      if (p.select !== false) a.sm.select([o]);
      a.commit('Create portal');
      const all = portals(a).map((x) => getFivem(x)?.portal || {});
      return { ...portalInfo(a, o), flipped: chk.flipped, turned_round: !!turned, warning: chk.warning, exit_portal_count: all.filter((x) => isExteriorRoom(x.toRoom)).length };
    },
  });

  R({
    name: 'fivem_fix_portals',
    description: 'Re-check every portal\'s winding against its rooms and reverse the ones pointing into their from-room.',
    run: (a) => {
      const fixed = [];
      for (const o of portals(a)) {
        const pi = portalInfo(a, o);
        if (pi.winding_ok === false) { o.userData.vf.editMesh.flipFaces(new Set([0])); a.sm.updateGeometry(o); fixed.push(o.name); }
      }
      if (fixed.length) a.commit('Fix portals');
      return { fixed, portals: portals(a).map((o) => portalInfo(a, o)) };
    },
  });

  R({
    name: 'fivem_list_mlo',
    description: 'MLO overview (GTA coords): scene settings, rooms with bboxes, portals with from/to + winding check, exit-portal count, entities with world position and quaternion wxyz (plus the inverted ymap form), drawables, collisions, LODs.',
    run: (a) => listMlo(a),
  });

  R({
    name: 'fivem_place_entity',
    description: 'Place a prop/entity marker: archetype, GTA position (origin at the prop base), rotation as quaternion_wxyz or heading (deg about Z). flags default 1572896 (static), 0 for archetypes containing "door". snap_to_ground drops it onto the surface below (raycast from position z + snap_from_height).',
    params: { archetype: 'string', position: '[x,y,z] GTA', quaternion_wxyz: '[w,x,y,z]?', heading: 'number? deg', flags: 'number?', snap_to_ground: 'bool?', snap_from_height: 'number? (default 1)', size: 'number? proxy size m (default 0.5)', name: 'string?', room: 'string?', lod_dist: 'number?' },
    run: (a, p) => {
      if (!p.archetype) throw new Error('archetype required');
      const pos = vec3(p.position, 'position');
      let snapped = null;
      if (p.snap_to_ground) {
        const hit = raycastDownGta(a, pos[0], pos[1], pos[2] + (p.snap_from_height ?? 1));
        if (hit.hit) { pos[2] = hit.z; snapped = hit; }
      }
      const q = entityRotation(p);
      const qa = quatToApp(q);
      const flags = p.flags != null ? +p.flags : /door/i.test(p.archetype) ? ENTITY_FLAGS.DOOR : ENTITY_FLAGS.STATIC;
      if (p.room && !roomByName(a, p.room)) throw new Error(`room "${p.room}" not found`);
      const room = p.room || roomAt(a, pos) || null;
      const fivem = { type: 'entity', archetype: String(p.archetype), flags, ...(room ? { room } : {}), ...(p.lod_dist != null ? { lodDist: +p.lod_dist } : {}) };
      const o = a.sm.addMesh(entityProxyMesh(+p.size || 0.5), { name: p.name || String(p.archetype), position: toApp(pos), props: { fivem } });
      o.quaternion.set(qa[1], qa[2], qa[3], qa[0]);
      applyStyle(a, o); refreshStyles(a);
      a.sm.select([o]);
      a.commit('Place entity');
      return { ...entityInfo(a, o), snapped: snapped ? { z: snapped.z, object: snapped.object } : (p.snap_to_ground ? 'no surface below' : null) };
    },
  });

  R({
    name: 'fivem_show_models',
    description: 'Show the real GTA V model on entity markers (display only; the export is unchanged). objects default: all entities. sit_on_floor lifts each so its lowest point is at the marker position.',
    params: { objects: 'string[]?', sit_on_floor: 'bool?' },
    run: async (a, p) => {
      if (!canShowModels(a)) throw new Error('Link your GTA V folder first (Library → GTA V Textures)');
      const objs = p.objects ? p.objects.map((r) => need(a, r)) : a.sm.objects.filter((o) => fivemType(o) === 'entity');
      const r = await showRealModels(a, objs, { sitOnFloor: !!p.sit_on_floor });
      if (r.shown.length) a.commit('Show real models');
      return r;
    },
  });

  R({
    name: 'fivem_set_transform',
    description: 'Move/rotate an object in GTA coords: position [x,y,z], quaternion_wxyz or heading (deg).',
    params: { object: 'string', position: '[x,y,z]?', quaternion_wxyz: '[w,x,y,z]?', heading: 'number?' },
    run: (a, p) => {
      const o = need(a, p.object);
      setGtaTransform(o, p);
      a.events.emit('transform'); a.viewport?.requestRender(); a._attachGizmo?.();
      a.commit('Transform');
      return fivemType(o) === 'entity' ? entityInfo(a, o) : gtaInfo(a, o);
    },
  });

  R({
    name: 'fivem_get_object',
    description: 'One object in GTA coords: position, quaternion wxyz, bbox, tris, FiveM data.',
    params: { object: 'string' },
    run: (a, p) => { const o = need(a, p.object); return fivemType(o) === 'entity' ? { ...gtaInfo(a, o), ...entityInfo(a, o) } : gtaInfo(a, o); },
  });

  R({
    name: 'fivem_wall_with_openings',
    description: 'Build a closed wall solid (all quads, no T-junctions) in GTA coords. axis x: wall runs along X at y=c; axis y: runs along Y at x=c. a0..a1 along the axis, z0..z1 height, thick centred on c. openings: [{a0,a1,z0,z1}] rectangular holes (doors touching z0 are open at the bottom). uv_scale = UV units per metre.',
    params: { axis: "'x'|'y'", c: 'number', a0: 'number', a1: 'number', z0: 'number', z1: 'number', thick: 'number', openings: '[{a0,a1,z0,z1}]?', name: 'string?', uv_scale: 'number?', room: 'string?', shader: 'string?', color: '#hex?' },
    run: (a, p) => {
      if (p.axis !== 'x' && p.axis !== 'y') throw new Error("axis must be 'x' or 'y'");
      const w = buildWallWithOpenings(p);
      if (p.room && !roomByName(a, p.room)) throw new Error(`room "${p.room}" not found`);
      const fivem = { type: 'drawable', ...(p.room ? { room: p.room } : {}), ...(p.shader ? { shader: p.shader } : {}) };
      const name = p.name || `${sceneData(a).prefix}_wall`;
      const o = addGtaObject(a, w.positions, w.faces, w.uvs, { name, fivem, mat: p.color ? { color: p.color } : undefined });
      if (!p.room) { const r = roomAt(a, worldBoxGta(o).centre); if (r) setFivem(o, { room: r }); }
      a.sm.select([o]);
      a.commit('Wall with openings');
      return { ...gtaInfo(a, o), ...w.stats };
    },
  });

  R({
    name: 'fivem_make_collision',
    description: 'Make a collision copy (world space, type collision) of source objects; holes/openings are kept because the real geometry is copied. join (default true) merges all sources into one object. material default CONCRETE.',
    params: { objects: 'string[]', material: 'string?', name: 'string?', join: 'bool?', weld: 'number? (default 0.001)', exterior: 'bool? (exterior_col: world-space static collision for the outside shell)' },
    run: (a, p) => {
      const all = list(p.objects).map((r) => need(a, r)).filter((o) => ['drawable', 'lod', 'collision', 'exterior', 'exterior_col'].includes(fivemType(o)) || !getFivem(o));
      const src = all.filter((o) => !doorOf(o)); // a custom door brings its own collision: copying it would close the doorway
      if (src.length < all.length) a.toast(`Left out ${all.length - src.length} custom door(s): they have their own collision`, 'info', 5000);
      if (!src.length) throw new Error('no drawable source objects');
      const material = normMaterial(p.material) || 'CONCRETE';
      const groups = p.join === false ? src.map((o) => [o]) : [src];
      const made = [];
      for (const g of groups) {
        const em = new EditMesh();
        for (const o of g) { o.updateMatrixWorld(); em.append(finalMesh(o), o.matrixWorld); }
        em.uvs = em.faces.map(() => null);
        em.mergeByDistance(p.weld ?? 0.001);
        const centre = em.boundingBox().getCenter(new THREE.Vector3());
        em.positions.forEach((q) => { q[0] -= centre.x; q[1] -= centre.y; q[2] -= centre.z; });
        const base = p.name || (g.length === 1 ? g[0].name + '_col' : `${sceneData(a).prefix}_col`);
        const room = getFivem(g[0])?.room;
        const ctype = p.exterior || g.every((x) => fivemType(x) === 'exterior') ? 'exterior_col' : 'collision';
        const o = a.sm.addMesh(em, { name: base, position: centre.toArray(), props: { fivem: { type: ctype, collisionMaterial: material, ...(room && ctype === 'collision' ? { room } : {}) } } });
        applyStyle(a, o);
        made.push(o);
      }
      refreshStyles(a);
      a.sm.select(made);
      a.commit('Make collision');
      return made.map((o) => {
        const tris = o.userData.vf.editMesh.triangleCount();
        return { ...gtaInfo(a, o), warning: tris > 4000 ? `${tris} tris is heavy for collision (budget ~4000); simplify with fivem_generate_lod on a copy or rebuild with boxes` : null };
      });
    },
  });

  R({
    name: 'fivem_make_exterior_shell',
    description: 'Build the MLO exterior shell: copy every face of the source objects (default: all drawables) whose front side points out of all rooms (outer walls, roof) into one "exterior" object, pushed `offset` m outward (default 0.002). Exported as a normal map (own ytyp/ymap) so the building is visible from outside. include_bottom adds downward faces; collision:true also makes an exterior_col copy.',
    params: { objects: 'string[]?', offset: 'number?', include_bottom: 'bool?', name: 'string?', collision: 'bool?' },
    run: (a, p) => {
      const roomsW = a.sm.objects.filter((o) => fivemType(o) === 'room').map((r) => new THREE.Box3().setFromObject(r).expandByScalar(0.01));
      if (!roomsW.length) throw new Error('no rooms: create the MLO rooms first (the shell is every face pointing out of them)');
      const src = p.objects ? list(p.objects).map((r) => need(a, r)) : a.sm.objects.filter((o) => o.visible && fivemType(o) === 'drawable');
      if (!src.length) throw new Error('no source drawables');
      const off = p.offset ?? 0.002;
      const shell = new EditMesh();
      const mats = [];
      const n = new THREE.Vector3(), c = new THREE.Vector3(), front = new THREE.Vector3();
      let faces = 0, used = 0;
      for (const o of src) {
        o.updateMatrixWorld();
        const em = finalMesh(o);
        const nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
        const pick = new Set();
        em.faces.forEach((_, fi) => {
          em.faceNormal(fi, n).applyMatrix3(nm).normalize();
          if (!p.include_bottom && n.y < -0.7) return;
          em.faceCenter(fi, c).applyMatrix4(o.matrixWorld);
          front.copy(c).addScaledVector(n, 0.1);
          if (!roomsW.some((b) => b.containsPoint(front))) pick.add(fi);
        });
        if (!pick.size) continue;
        used++; faces += pick.size;
        const part = em.extractFaces(pick);
        // keep this object's material slots (re-using identical ones)
        const remap = o.userData.vf.mats.map((m) => { const i = mats.findIndex((x) => JSON.stringify(x) === JSON.stringify(m)); if (i >= 0) return i; mats.push(structuredClone(m)); return mats.length - 1; });
        part.faceMat = part.faceMat.map((s) => remap[s] ?? 0);
        shell.append(part, o.matrixWorld);
      }
      if (!faces) throw new Error('no outward-facing faces found (are the rooms around the walls?)');
      // push outward along the averaged normals so the shell never z-fights the interior's outer faces
      if (off) {
        const acc = shell.positions.map(() => new THREE.Vector3());
        shell.faces.forEach((f, fi) => { shell.faceNormal(fi, n); f.forEach((v) => acc[v].add(n)); });
        shell.positions = shell.positions.map((q, i) => { const d = acc[i].lengthSq() ? acc[i].normalize() : acc[i]; return [q[0] + d.x * off, q[1] + d.y * off, q[2] + d.z * off]; });
      }
      const centre = shell.boundingBox().getCenter(new THREE.Vector3());
      shell.positions.forEach((q) => { q[0] -= centre.x; q[1] -= centre.y; q[2] -= centre.z; });
      const name = p.name || `${sceneData(a).prefix}_ext`;
      const o = a.sm.addMesh(shell, { name, position: centre.toArray(), mats: mats.length ? mats : undefined, props: { fivem: { type: 'exterior' } } });
      let col = null;
      if (p.collision) {
        const cm = shell.clone();
        cm.uvs = cm.faces.map(() => null);
        col = a.sm.addMesh(cm, { name: name + '_col', position: centre.toArray(), props: { fivem: { type: 'exterior_col', collisionMaterial: 'CONCRETE' } } });
        applyStyle(a, col);
      }
      refreshStyles(a);
      a.sm.select([o]);
      a.commit('Exterior shell');
      return { name: o.name, faces, sources: used, collision: col?.name || null };
    },
  });

  R({
    name: 'fivem_set_collision_material',
    description: `Set a collision object's material (whole object), or per-face with faces:[indices] (use find_faces / check_mesh to get indices). Materials: ${COLLISION_MATERIALS.slice(0, 12).join(', ')}, … (see fivem_info).`,
    params: { object: 'string', material: 'string', faces: 'int[]?' },
    run: (a, p) => {
      const o = need(a, p.object);
      const m = normMaterial(p.material);
      const f = getFivem(o) || {};
      let warning = null;
      if (f.type !== 'collision') warning = `"${o.name}" is type ${f.type || 'untagged'}, not collision; material stored anyway`;
      if (p.faces?.length) {
        const nF = o.userData.vf.editMesh.faceCount;
        const fm = { ...(f.faceCollisionMaterials || {}) };
        for (const fi of p.faces) { if (fi < 0 || fi >= nF) throw new Error(`face ${fi} out of range (0..${nF - 1})`); fm[fi] = m; }
        setFivem(o, { faceCollisionMaterials: fm });
      } else setFivem(o, { collisionMaterial: m });
      a.events.emit('scene'); a.commit('Collision material');
      return { name: o.name, fivem: getFivem(o), warning };
    },
  });

  R({
    name: 'fivem_generate_lod',
    description: 'Decimate an object into LOD objects (type lod, lodOf = source, hidden by default). ratio = fraction of triangles kept (default 0.5) or levels: [0.5, 0.25, 0.1] → MED, LOW, VLOW.',
    params: { object: 'string', ratio: 'number?', levels: 'number[]?', lod_dist: 'number|number[]?', visible: 'bool?' },
    run: async (a, p) => {
      const o = need(a, p.object);
      const ratios = p.levels?.length ? p.levels.slice(0, 3) : [p.ratio ?? 0.5];
      const names = ['MED', 'LOW', 'VLOW'];
      const f = getFivem(o) || {};
      const out = [];
      for (let i = 0; i < ratios.length; i++) {
        const level = names[i];
        const { editMesh, trisBefore, trisAfter } = await simplifyEditMesh(finalMesh(o), ratios[i]);
        const dist = Array.isArray(p.lod_dist) ? p.lod_dist[i] : (p.lod_dist != null && ratios.length === 1 ? p.lod_dist : LOD_DEFAULT_DIST[level]);
        const lod = a.sm.addMesh(editMesh, {
          name: `${o.name}_${level.toLowerCase()}`, mats: structuredClone(o.userData.vf.mats),
          props: { fivem: { type: 'lod', lodOf: o.name, lodLevel: level, lodDist: dist, ...(f.room ? { room: f.room } : {}), ...(f.shader ? { shader: f.shader } : {}) } },
          position: o.position.toArray(), scale: o.scale.toArray(), visible: !!p.visible,
        });
        lod.quaternion.copy(o.quaternion);
        out.push({ name: lod.name, level, ratio: ratios[i], tris_before: trisBefore, tris_after: trisAfter, lod_dist: dist });
      }
      a.events.emit('scene');
      a.commit('Generate LOD');
      return { source: o.name, lods: out, note: 'LODs are hidden; toggle visibility in the outliner to inspect them.' };
    },
  });

  R({ name: 'fivem_validate', description: 'Run the FiveM checks (names, poly budgets, rooms, portals/exit portals, entity flags, collision materials, LOD links).', run: (a) => validate(a) });

  R({
    name: 'fivem_set_scene',
    description: 'Scene settings: prefix (resource prefix, lowercase), mlo_name, origin [x,y,z] GTA (MLO origin; drawables export relative to it), origin_from: "rooms" (centre-bottom of all rooms), ymap_name, ityp_deps (vanilla prop ytyps), heading (deg) or quaternion_wxyz for the MLO instance rotation (the interior is exported as modelled and rotated in game).',
    params: { prefix: 'string?', room_timecycle: `string? (timecycle of rooms without their own; empty = ${DEFAULT_ROOM_TIMECYCLE})`, mlo_name: 'string?', origin: '[x,y,z]?', origin_from: "'rooms'?", ymap_name: 'string?', ityp_deps: 'string[]?', heading: 'number? deg', quaternion_wxyz: '[w,x,y,z]?' },
    run: (a, p) => {
      const patch = {};
      if (p.prefix != null) patch.prefix = p.prefix;
      if (p.mlo_name != null) patch.mloName = p.mlo_name;
      if (p.ymap_name != null) patch.ymapName = p.ymap_name;
      if (p.room_timecycle !== undefined) patch.roomTimecycle = p.room_timecycle;
      if (p.ityp_deps != null) patch.itypDeps = (typeof p.ityp_deps === 'string' ? p.ityp_deps.split(',') : list(p.ityp_deps)).map((x) => String(x).trim()).filter(Boolean);
      if (p.quaternion_wxyz) patch.mloRotation = p.quaternion_wxyz.map(Number);
      else if (p.heading != null) patch.mloRotation = headingToQuat(+p.heading);
      if (p.origin) patch.originGta = vec3(p.origin, 'origin');
      else if (p.origin_from === 'rooms') {
        const R = a.sm.objects.filter((o) => fivemType(o) === 'room');
        if (!R.length) throw new Error('no rooms');
        const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
        for (const r of R) { const b = worldBoxGta(r); for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], b.min[k]); mx[k] = Math.max(mx[k], b.max[k]); } }
        patch.originGta = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, mn[2]].map((x) => Math.round(x * 1000) / 1000);
      }
      const d = setSceneData(a, patch);
      if (p.prefix != null) a.settings.set('fivemPrefix', d.prefix);
      a.events.emit('scene');
      return { ...d };
    },
  });

  R({
    name: 'fivem_raycast_down',
    description: 'Surface height below GTA (x, y): ray straight down from from_z (default 1000). Returns z, hit point, object, normal (GTA). Ignores rooms/portals/entity markers/LODs.',
    params: { x: 'number', y: 'number', from_z: 'number?', ignore: 'string[]?', include_helpers: 'bool?' },
    run: (a, p) => raycastDownGta(a, +p.x, +p.y, p.from_z ?? 1000, { ignore: p.ignore, includeHelpers: !!p.include_helpers }),
  });

  R({
    name: 'fivem_check_mesh',
    description: 'check_mesh with GTA coordinates in the results (open edges, T-junctions, flipped normals, degenerate, duplicate verts, coplanar/z-fighting faces). against_scene compares with other objects of the same kind (render vs collision).',
    params: { object: 'string', coplanar_tolerance: 'number?', max_results: 'number?', against_scene: 'bool?', weld_distance: 'number?', tjunction_tolerance: 'number?', checks: 'string[]?' },
    run: (a, p) => {
      const o = need(a, p.object);
      return analyzeMesh(o, {
        coplanarTolerance: p.coplanar_tolerance, maxResults: p.max_results, weldDistance: p.weld_distance, tjunctionTolerance: p.tjunction_tolerance, checks: p.checks,
        others: p.against_scene ? a.sm.objects.filter((x) => x.visible && x !== o) : [], mapPoint: toGta,
      });
    },
  });

  R({
    name: 'fivem_assign_rooms',
    description: 'Assign drawables/entities/collisions (default: all) to the room containing their centre. Shells (named "shell", or reaching into several rooms) and Skip-export objects are left alone: a shell belongs in limbo.',
    params: { objects: 'string[]?' },
    run: (a, p) => {
      const objs = p.objects ? list(p.objects).map((r) => need(a, r)) : a.sm.objects.filter((o) => !['room', 'portal'].includes(fivemType(o)));
      const out = [], skipped = [], ignored = new Set();
      for (const o of objs) {
        if (['room', 'portal'].includes(fivemType(o))) continue;
        const gp = o.userData.vf.props;
        if (gp.noExport || (gp.gtaReplace !== false && (gp.gtaYbn || gp.gtaXml))) { ignored.add(o); continue; } // not part of the MLO
        if (isShell(a, o)) { skipped.push({ name: o.name, room: getFivem(o)?.room || null }); ignored.add(o); continue; }
        const c = fivemType(o) === 'entity' ? objectPosGta(o) : worldBoxGta(o).centre;
        const r = roomAt(a, c);
        if (r) { setFivem(o, { room: r, type: getFivem(o)?.type || 'drawable' }); out.push({ name: o.name, room: r }); }
      }
      a.events.emit('scene'); a.commit('Assign rooms');
      return { assigned: out, unassigned: objs.filter((o) => !ignored.has(o) && !out.some((x) => x.name === o.name)).map((o) => o.name), skipped_shells: skipped };
    },
  });

  R({
    name: 'fivem_fix_names',
    description: 'Rename drawables/collisions/LODs to lowercase, prefixed, no spaces/dots (updates lodOf references).',
    params: { objects: 'string[]?' },
    run: (a, p) => {
      const pre = sceneData(a).prefix;
      const objs = p.objects ? list(p.objects).map((r) => need(a, r)) : a.sm.objects.filter((o) => ['drawable', 'collision', 'lod'].includes(fivemType(o)));
      const renamed = [];
      for (const o of objs) {
        const t = fivemType(o);
        if (!['drawable', 'collision', 'lod'].includes(t)) continue;
        const n = fixName(o.name, pre);
        if (n === o.name) continue;
        const old = o.name;
        a.sm.rename(o, n);
        for (const x of a.sm.objects) if (getFivem(x)?.lodOf === old) setFivem(x, { lodOf: o.name });
        renamed.push({ from: old, to: o.name });
      }
      if (renamed.length) a.commit('Fix names');
      return { renamed };
    },
  });

  R({
    name: 'fivem_info',
    description: 'Reference data: FiveM types, shader presets, collision materials, entity flag presets, coordinate conventions.',
    run: () => ({
      types: FIVEM_TYPES, shaders: SHADER_PRESETS, collision_materials: COLLISION_MATERIALS, entity_flags: ENTITY_FLAGS, lod_levels: LOD_LEVELS,
      coordinates: 'All fivem_* commands use GTA space: Z-up metres, quaternions [w,x,y,z]. App space is Y-up: gta = (x, -z, y).',
      portal_winding: 'Portal normal (CCW corners, right-hand rule) points from from_room toward to_room; exit portals point away from the interior.',
    }),
  });

  registerInteriorProxyCommands(app, R);

  R({
    name: 'fivem_export_resource',
    description: 'Export the MLO as a FiveM resource folder (CodeWalker XML: ydr/ybn/ytyp/ymap .xml, _manifest.ymf, fxmanifest.lua) into dir.',
    params: { dir: 'string', folder: 'string? make/update this folder inside dir', replaceOnly: 'string[]? GTA files to replace, e.g. ["cs4_03_hardware.ydr"] (default: all edited)', replaceGtaFiles: 'bool? default true', '...': 'extra options passed to the exporter' },
    run: async (a, p) => {
      if (!p.dir) throw new Error('dir required');
      let mod;
      try { mod = await import('./exportResource.js'); } catch (e) {
        throw new Error(`FiveM resource exporter is not available (renderer/src/fivem/exportResource.js failed to load: ${e.message || e})`);
      }
      const fn = mod.default || mod.exportFiveMResource;
      if (typeof fn !== 'function') throw new Error('exportResource.js has no default export function');
      return await fn(a, { ...p, dir: p.dir });
    },
  });
}

