// Panels: the lofted body cut into named parts along lines that the loft has already made into rows and stations
// (so every cut follows real edges), each part pulled back from its cut edges by half the panel gap.
import { EditMesh } from '../core/EditMesh.js';
import { at } from './blueprint.js';
import { railX } from './loft.js';

/**
 * Key positions of a car from its curves (all can be overridden by the caller):
 * belt_y (bottom of the side windows), roof_y, roof_start_z / roof_end_z (roof between windscreen and rear window),
 * hood_end_z (windscreen base), trunk_start_z (rear window base), bumper_front_z / bumper_rear_z (bumper backs),
 * bumper_front_y / bumper_rear_y (bumper tops), sill_y (door bottoms), door_front_z / door_rear_z, b_pillar_z (4 doors).
 */
export function carKeys(C, d, over = {}) {
  const T = C.side_top, B = C.side_bottom, z0 = T[0][0], z1 = T.at(-1)[0];
  const samp = (f) => { const out = []; for (let z = z0; z <= z1; z += 0.01) out.push([z, f(z)]); return out; };
  const top = samp((z) => at(T, z));
  const roofY = Math.max(...top.map((p) => p[1]));
  const roofPts = top.filter((p) => p[1] >= roofY - Math.max(0.05, d.height * 0.04));
  const k = { roof_y: roofY, roof_start_z: roofPts[0][0], roof_end_z: roofPts.at(-1)[0] };
  const deck = Math.max(at(T, d.front_axle_z), at(T, d.rear_axle_z));
  k.belt_y = over.belt_y ?? Math.min(deck + 0.04, roofY - 0.25);
  const cross = (from, dir) => { for (let z = from; z > z0 && z < z1; z += dir * 0.005) if (at(T, z) <= k.belt_y + 0.05) return z; return from + dir * 0.4; };
  k.hood_end_z = over.hood_end_z ?? cross(k.roof_start_z, -1);
  k.trunk_start_z = over.trunk_start_z ?? cross(k.roof_end_z, 1);
  const archR = d.wheel_radius + 0.04;
  k.bumper_front_z = over.bumper_front_z ?? Math.min(z0 + d.front_overhang * 0.42, d.front_axle_z - archR - 0.02);
  k.bumper_rear_z = over.bumper_rear_z ?? Math.max(z1 - d.rear_overhang * 0.42, d.rear_axle_z + archR + 0.02);
  const yb = (z) => at(B, z);
  k.bumper_front_y = over.bumper_front_y ?? yb(k.bumper_front_z) + (k.belt_y - yb(k.bumper_front_z)) * 0.55;
  k.bumper_rear_y = over.bumper_rear_y ?? yb(k.bumper_rear_z) + (k.belt_y - yb(k.bumper_rear_z)) * 0.55;
  const zMid = (d.front_axle_z + d.rear_axle_z) / 2;
  k.sill_y = over.sill_y ?? yb(zMid) + 0.1;
  k.door_front_z = over.door_front_z ?? Math.max(d.front_axle_z + archR + 0.05, k.hood_end_z - 0.05);
  k.door_rear_z = over.door_rear_z ?? Math.min(d.rear_axle_z - archR - 0.05, k.door_front_z + (over.doors === 4 ? 2.1 : 1.25));
  k.b_pillar_z = over.b_pillar_z ?? (k.door_front_z + k.door_rear_z) / 2;
  k.hood_edge = over.hood_edge ?? 0.84; // hood / trunk lid edge as a fraction of the half width
  k.rail_angle = over.rail_angle ?? 40; // roof rail: where the greenhouse outline gets steeper than this (degrees)
  k.doors = over.doors === 4 ? 4 : 2;
  for (const key of Object.keys(k)) if (typeof k[key] === 'number') k[key] = Math.round(k[key] * 10000) / 10000;
  return k;
}

/** The standard panel set from the keys: list of panel definitions, first match wins. */
export function standardPanels(C, d, k) {
  const zMin = -d.length, zMax = d.length;
  const edge = (z0, z1) => { const pts = []; const n = 8; for (let i = 0; i <= n; i++) { const z = z0 + ((z1 - z0) * i) / n; pts.push([z, at(C.plan_half, z) * k.hood_edge]); } return pts; };
  const doors = k.doors === 4
    ? [{ name: 'door_front', mirror: true, z: [k.door_front_z, k.b_pillar_z], y: [k.sill_y, k.belt_y], facing: ['side'], hinge: 'front' },
      { name: 'door_rear', mirror: true, z: [k.b_pillar_z, k.door_rear_z], y: [k.sill_y, k.belt_y], facing: ['side'], hinge: 'front' }]
    : [{ name: 'door', mirror: true, z: [k.door_front_z, k.door_rear_z], y: [k.sill_y, k.belt_y], facing: ['side'], hinge: 'front' }];
  const winA = (k.hood_end_z + k.roof_start_z) / 2, winC = (k.roof_end_z + k.trunk_start_z) / 2;
  // roof rail: a row pinned where the roof meets the side, so roof, glass and side windows part along one edge
  const rail = [], n = Math.max(4, Math.ceil((k.trunk_start_z - k.hood_end_z) / 0.05));
  for (let i = 0; i <= n; i++) { const z = k.hood_end_z + ((k.trunk_start_z - k.hood_end_z) * i) / n; rail.push([z, railX(C, d, z, k.rail_angle)]); }
  return {
    lines: [
      { name: 'belt', view: 'side', points: [[k.hood_end_z, k.belt_y], [k.trunk_start_z, k.belt_y]], sharp: true },
      { name: 'sill', view: 'side', points: [[k.door_front_z - 0.3, k.sill_y], [k.door_rear_z + 0.3, k.sill_y]], sharp: false },
      { name: 'bumper_front_top', view: 'side', points: [[zMin, k.bumper_front_y], [k.bumper_front_z, k.bumper_front_y]], sharp: false },
      { name: 'bumper_rear_top', view: 'side', points: [[k.bumper_rear_z, k.bumper_rear_y], [zMax, k.bumper_rear_y]], sharp: false },
      { name: 'hood_edge', view: 'top', points: edge(k.bumper_front_z, k.hood_end_z), sharp: true },
      { name: 'trunk_edge', view: 'top', points: edge(k.trunk_start_z, k.bumper_rear_z), sharp: true },
      { name: 'roof_rail', view: 'top', points: rail, sharp: true },
    ],
    panels: [
      { name: 'windshield', material: 'glass', z: [k.hood_end_z, k.roof_start_z], y: [k.belt_y, 9], inside: 'roof_rail' },
      { name: 'rear_window', material: 'glass', z: [k.roof_end_z, k.trunk_start_z], y: [k.belt_y, 9], inside: 'roof_rail' },
      { name: 'roof', z: [k.hood_end_z, k.trunk_start_z], y: [k.belt_y, 9], inside: 'roof_rail', hinge: 'center' },
      { name: 'side_window', material: 'glass', mirror: true, z: [winA, winC], y: [k.belt_y, 9] },
      { name: 'roof', z: [k.hood_end_z, k.trunk_start_z], y: [k.belt_y, 9], hinge: 'center' }, // the pillars
      { name: 'bumper_front', z: [zMin, k.bumper_front_z], y: [-9, k.bumper_front_y], hinge: 'center' },
      { name: 'bumper_rear', z: [k.bumper_rear_z, zMax], y: [-9, k.bumper_rear_y], hinge: 'center' },
      { name: 'hood', z: [zMin, k.hood_end_z], y: [k.bumper_front_y, 9], inside: 'hood_edge', facing: ['top', 'front'], hinge: 'rear' },
      { name: 'trunk', z: [k.trunk_start_z, zMax], y: [k.bumper_rear_y, 9], inside: 'trunk_edge', facing: ['top', 'rear'], hinge: 'front_top' },
      ...doors,
      { name: 'fender_front', mirror: true, z: [zMin, k.door_front_z], y: [-9, 9], facing: ['side', 'top', 'front', 'rear'], hinge: 'center' },
      { name: 'quarter_rear', mirror: true, z: [k.door_rear_z, zMax], y: [-9, 9], facing: ['side', 'top', 'front', 'rear'], hinge: 'center' },
    ],
    stations: [k.hood_end_z, k.roof_start_z, k.roof_end_z, k.trunk_start_z, k.bumper_front_z, k.bumper_rear_z, k.door_front_z, k.door_rear_z, winA, winC, ...(k.doors === 4 ? [k.b_pillar_z] : [])],
  };
}

/** Stations and implicit lines a panel list needs so its cuts lie on edges. */
export function panelNeeds(panels) {
  const z = [], lines = new Map();
  for (const p of panels) {
    if (p.z) for (const v of p.z) if (Math.abs(v) < 50) z.push(v);
    if (p.y && p.z) for (const v of p.y) if (Math.abs(v) < 8) {
      const key = 'y' + Math.round(v * 1000);
      const l = lines.get(key) || { name: 'cut_y_' + v.toFixed(3), view: 'side', points: [[Infinity, v], [-Infinity, v]], sharp: false };
      l.points[0][0] = Math.min(l.points[0][0], Math.max(-50, p.z[0])); l.points[1][0] = Math.max(l.points[1][0], Math.min(50, p.z[1]));
      lines.set(key, l);
    }
  }
  return { z, lines: [...lines.values()].filter((l) => l.points[0][0] < l.points[1][0]) };
}

const facingOf = (n) => {
  const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
  if (ax >= ay && ax >= az) return 'side';
  if (ay >= az) return n.y > 0 ? 'top' : 'bottom';
  return n.z < 0 ? 'front' : 'rear';
};

/**
 * Split a body mesh into panels. defs: [{ name, mirror, z, y, x, facing, inside (line name), side ('L'|'R') }].
 * lines: the character lines (for `inside`). Returns [{ name, mesh, def, side }] plus the leftover as name 'body'.
 */
export function splitPanels(mesh, defs, lines = []) {
  const byName = new Map(lines.map((l) => [l.name, l]));
  const groups = new Map();
  const c = new (mesh.faceCenter(0).constructor)(), nrm = c.clone();
  mesh.faces.forEach((f, fi) => {
    mesh.faceCenter(fi, c); mesh.faceNormal(fi, nrm);
    const fac = facingOf(nrm), side = c.x >= 0 ? 'R' : 'L';
    let hit = null;
    for (const p of defs) {
      if (p.z && (c.z < p.z[0] - 1e-4 || c.z > p.z[1] + 1e-4)) continue;
      if (p.y && (c.y < p.y[0] - 1e-4 || c.y > p.y[1] + 1e-4)) continue;
      if (p.x && (Math.abs(c.x) < p.x[0] - 1e-4 || Math.abs(c.x) > p.x[1] + 1e-4)) continue;
      if (p.facing && !p.facing.includes(fac)) continue;
      if (p.side && p.side !== side) continue;
      if (p.inside) { const l = byName.get(p.inside); if (l && Math.abs(c.x) > at(l.points, c.z) + 1e-3) continue; }
      hit = p; break;
    }
    const key = hit ? (hit.mirror ? `${hit.name}_${side}` : hit.name) : 'body';
    if (!groups.has(key)) groups.set(key, { name: key, def: hit, side: hit?.mirror ? side : null, faces: [] });
    groups.get(key).faces.push(fi);
  });
  return [...groups.values()].map((g) => ({ ...g, mesh: subMesh(mesh, g.faces) }));
}

export function subMesh(mesh, faces) {
  const map = new Map(), P = [], F = [];
  for (const fi of faces) F.push(mesh.faces[fi].map((v) => { if (!map.has(v)) { map.set(v, P.length); P.push(mesh.positions[v].slice()); } return map.get(v); }));
  const m = new EditMesh(P, F, faces.map((fi) => mesh.uvs[fi]?.map((u) => u.slice()) || null), faces.map((fi) => mesh.faceMat[fi] || 0));
  m.smooth = mesh.smooth; m.autoSmoothAngle = mesh.autoSmoothAngle;
  if (mesh.sharp) { const out = []; for (const [a, b] of mesh.sharp) if (map.has(a) && map.has(b)) out.push([map.get(a), map.get(b)]); m.sharp = out.length ? out : null; }
  return m;
}

/** Pull a panel's boundary vertices into the panel by `amount`, along the panel surface. */
export function shrinkBoundary(m, amount) {
  if (!(amount > 0)) return 0;
  const cnt = new Map(), key = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
  for (const f of m.faces) for (let i = 0; i < f.length; i++) { const k = key(f[i], f[(i + 1) % f.length]); cnt.set(k, (cnt.get(k) || 0) + 1); }
  const boundary = new Set(), nb = m.positions.map(() => new Set());
  for (const f of m.faces) for (let i = 0; i < f.length; i++) {
    const a = f[i], b = f[(i + 1) % f.length];
    nb[a].add(b); nb[b].add(a);
    if (cnt.get(key(a, b)) === 1) { boundary.add(a); boundary.add(b); }
  }
  const P = m.positions, move = new Map();
  const centroids = m.faces.map((f) => [0, 1, 2].map((k) => f.reduce((s, v) => s + P[v][k], 0) / f.length));
  const vf = m.positions.map(() => []);
  m.faces.forEach((f, fi) => f.forEach((v) => vf[v].push(fi)));
  for (const v of boundary) {
    // inward: along the edges that leave the boundary, else towards the middle of the faces around it
    const dirs = [...nb[v]].filter((w) => !boundary.has(w) || cnt.get(key(v, w)) === 2 && !isBoundaryEdge(cnt, key, v, w)).map((w) => sub(P[w], P[v]));
    let d = dirs.length ? dirs.reduce((s, x) => add(s, norm(x)), [0, 0, 0]) : vf[v].reduce((s, fi) => add(s, norm(sub(centroids[fi], P[v]))), [0, 0, 0]);
    const l = Math.hypot(...d);
    if (l < 1e-9) continue;
    d = d.map((x) => x / l);
    // never more than 40 % of the shortest edge it moves along
    const lim = Math.min(...[...nb[v]].map((w) => Math.hypot(...sub(P[w], P[v])))) * 0.4;
    move.set(v, d.map((x) => x * Math.min(amount, lim)));
  }
  for (const [v, d] of move) P[v] = add(P[v], d);
  return move.size;
}
const isBoundaryEdge = (cnt, key, a, b) => cnt.get(key(a, b)) === 1;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };

/** Pivot for a panel (car space): hinge 'front' | 'rear' | 'front_top' | 'center' | [x, y, z]. Doors hinge at their front edge, outside. */
export function pivotFor(m, hinge) {
  const bb = m.boundingBox(), mn = bb.min, mx = bb.max;
  if (Array.isArray(hinge)) return hinge;
  const cx = (mn.x + mx.x) / 2, cy = (mn.y + mx.y) / 2, cz = (mn.z + mx.z) / 2;
  const outer = Math.abs(mn.x) > Math.abs(mx.x) ? mn.x : mx.x;
  if (hinge === 'front') return [outer, cy, mn.z];                       // doors: front edge, outer skin
  if (hinge === 'rear') return [cx, mx.y, mx.z];                         // hood: rear (windscreen) edge, top
  if (hinge === 'front_top') return [cx, mx.y, mn.z];                    // trunk lid: front edge, top
  return [cx, cy, cz];
}
