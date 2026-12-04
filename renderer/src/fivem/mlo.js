// MLO queries: rooms, portals, entities in GTA coordinates.
import { finalMesh } from '../core/modifiers.js';
import * as THREE from 'three';
import { getFivem, listByType, sceneData, isExteriorRoom } from './model.js';
import { toGta, objectPosGta, objectQuatGta, quatToHeading, quatInvert } from './coords.js';
import { checkPortalWinding, polygonNormal } from './geometry.js';

const r5 = (x) => Math.round(x * 1e5) / 1e5;
export const rv = (a) => a.map(r5);

/** World AABB of an object in GTA coords: { min, max, centre }. */
export function worldBoxGta(obj) {
  obj.updateMatrixWorld();
  const em = finalMesh(obj);
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  const v = new THREE.Vector3();
  for (const p of em.positions) {
    const g = toGta(v.fromArray(p).applyMatrix4(obj.matrixWorld));
    for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], g[k]); mx[k] = Math.max(mx[k], g[k]); }
  }
  if (!em.positions.length) return { min: [0, 0, 0], max: [0, 0, 0], centre: [0, 0, 0] };
  return { min: mn, max: mx, centre: [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2] };
}

/**
 * A shell covers the whole interior and belongs in limbo (no room), where it is drawn from every room.
 * True when it is named "…shell…" or reaches well into two or more rooms.
 */
export function isShell(app, obj) {
  const t = getFivem(obj)?.type || 'drawable';
  if (['room', 'portal', 'entity', 'light'].includes(t)) return false;
  if (/(^|_)shell(_|\d|\.|$)/i.test(obj.name)) return true;
  const b = worldBoxGta(obj), DEEP = 0.5; // metres; a wall between two rooms only touches both
  return rooms(app).filter((r) => { const x = worldBoxGta(r); return [0, 1, 2].every((k) => Math.min(b.max[k], x.max[k]) - Math.max(b.min[k], x.min[k]) > Math.min(DEEP, (x.max[k] - x.min[k]) / 2, Math.max(0, (b.max[k] - b.min[k]) * 0.9) - 1e-6)); }).length >= 2;
}

export const rooms = (app) => listByType(app, 'room');
export const portals = (app) => listByType(app, 'portal');
export const entities = (app) => listByType(app, 'entity');

export function roomByName(app, name) {
  if (!name) return null;
  return rooms(app).find((o) => o.name === name) || null;
}

/** Name of the (smallest) room whose GTA bbox contains the point, or null. */
export function roomAt(app, pGta, pad = 0.01) {
  let best = null, bestVol = Infinity;
  for (const r of rooms(app)) {
    const b = worldBoxGta(r);
    if ([0, 1, 2].every((k) => pGta[k] >= b.min[k] - pad && pGta[k] <= b.max[k] + pad)) {
      const vol = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
      if (vol < bestVol) { bestVol = vol; best = r.name; }
    }
  }
  return best;
}

/** Portal corners in GTA world coords (face 0 order, or vertex order when there is no face). */
export function portalCornersGta(obj) {
  obj.updateMatrixWorld();
  const em = obj.userData.vf.editMesh;
  const idx = em.faces[0] || em.positions.map((_, i) => i);
  const v = new THREE.Vector3();
  const det = obj.matrixWorld.determinant();
  const ids = det < 0 ? idx.slice().reverse() : idx;
  return ids.map((i) => toGta(v.fromArray(em.positions[i]).applyMatrix4(obj.matrixWorld)));
}

/** Portal record (GTA) with a winding check. */
export function portalInfo(app, obj) {
  const f = getFivem(obj) || {};
  const pd = f.portal || {};
  const corners = portalCornersGta(obj);
  const exit = isExteriorRoom(pd.toRoom);
  const info = {
    name: obj.name, from_room: pd.fromRoom || null, to_room: exit ? 'exterior' : pd.toRoom, exit,
    flags: pd.flags ?? 0, opacity: pd.opacity ?? 0, corners: corners.map(rv), problems: [],
  };
  if (corners.length !== 4) { info.problems.push(`portal has ${corners.length} vertices (needs 4)`); return info; }
  info.normal = rv(polygonNormal(corners));
  const from = roomByName(app, pd.fromRoom);
  if (!from) info.problems.push(`from-room "${pd.fromRoom || ''}" not found`);
  const to = exit ? null : roomByName(app, pd.toRoom);
  if (!exit && !to) info.problems.push(`to-room "${pd.toRoom}" not found`);
  if (from) {
    const chk = checkPortalWinding(corners, worldBoxGta(from).centre, to ? worldBoxGta(to).centre : null);
    info.winding_ok = !chk.flipped;
    if (chk.flipped) info.problems.push('winding points into the from-room (run fivem_create_portal / Fix Portal Winding)');
    if (!chk.planar) info.problems.push('corners not planar');
  }
  return info;
}

/** Entity record (GTA). */
export function entityInfo(app, obj) {
  const f = getFivem(obj) || {};
  const pos = objectPosGta(obj);
  const q = objectQuatGta(obj);
  const o = sceneData(app).originGta;
  return {
    name: obj.name, archetype: f.archetype || null, flags: f.flags ?? null, lod_dist: f.lodDist ?? null,
    position: rv(pos), local_position: rv([pos[0] - o[0], pos[1] - o[1], pos[2] - o[2]]),
    quaternion_wxyz: rv(q), quaternion_ymap_wxyz: rv(quatInvert(q)), heading: r5(quatToHeading(q)),
    room: f.room || roomAt(app, pos) || null,
  };
}

/** Full MLO listing used by fivem_list_mlo. */
export function listMlo(app) {
  const sd = sceneData(app);
  const P = portals(app).map((p) => portalInfo(app, p));
  const roomList = rooms(app).map((r) => {
    const b = worldBoxGta(r);
    const members = app.sm.objects.filter((o) => { const f = getFivem(o); return f && f.room === r.name && f.type !== 'entity'; }).map((o) => o.name);
    return {
      name: r.name, bbox_min: rv(b.min), bbox_max: rv(b.max), centre: rv(b.centre),
      local_bbox_min: rv(b.min.map((x, k) => x - sd.originGta[k])), local_bbox_max: rv(b.max.map((x, k) => x - sd.originGta[k])),
      portal_count: P.filter((p) => p.from_room === r.name || p.to_room === r.name).length, objects: members,
    };
  });
  const typed = (t) => listByType(app, t).filter((o) => getFivem(o)).map((o) => {
    const f = getFivem(o);
    return { name: o.name, room: f.room || null, shader: f.shader || null, tris: finalMesh(o).triangleCount(), lod_dist: f.lodDist ?? null, ...(t === 'lod' ? { lod_of: f.lodOf, lod_level: f.lodLevel } : {}), ...(t === 'collision' ? { material: f.collisionMaterial || 'DEFAULT' } : {}) };
  });
  return {
    scene: { ...sd },
    rooms: roomList,
    portals: P,
    portal_count: P.length,
    exit_portal_count: P.filter((p) => p.exit).length,
    entities: entities(app).map((e) => entityInfo(app, e)),
    drawables: typed('drawable'),
    untagged_objects: app.sm.objects.filter((o) => !getFivem(o)).map((o) => o.name),
    collisions: typed('collision'),
    lods: typed('lod'),
    note: 'All coordinates GTA (Z-up). quaternion_wxyz = world rotation (ytyp MLO entities use it as-is); quaternion_ymap_wxyz = inverted, as ymap entities store it.',
  };
}
