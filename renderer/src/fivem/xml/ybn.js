// Static collision (.ybn.xml) writer — CodeWalker XML format.
//
// Verified against:
//  - CodeWalker.Core/GameFiles/Resources/Bounds.cs: Bounds.WriteXml/ReadXml (base fields, the
//    CompositeTransform / CompositeFlags1/2 that children of a composite must carry),
//    BoundGeometry.WriteXml (GeometryCenter, UnkFloat1/2, Materials, Vertices "x, y, z" rows,
//    Polygons), BoundPolygonTriangle (<Triangle m v1 v2 v3 f1 f2 f3 />, vertex indices are 15-bit
//    → max 32767 vertices per geometry), BoundMaterial_s (<Type value=index into materials.dat>),
//    CalculateQuantum ((BoxMax-BoxMin)/2/32767 → vertices are stored relative to GeometryCenter and
//    must lie inside the box), EBoundCompositeFlags / EBoundMaterialFlags names.
//  - CodeWalker FileTypes/YbnFile.cs: root element <BoundsFile>.
//  - Sollumz/szio tests/data/gta5/test_bounds.ybn.xml (complete composite + GeometryBVH sample).
//  - Sollumz ybn/ybnexport.py: BVH margin 0.04 and box grown by the margin, BVH volume 1 / inertia 1,
//    composite margin 0; Sollumz ybn/collision_materials.py: material order (= materials.dat index);
//    Sollumz ybn/gta5/presets/flag_presets.json "General (Default)" composite flags.
//
// Unsure (flagged):
//  - UnkFloat1/UnkFloat2 are copied from the szio sample (0 / 0.0025); meaning unknown.
//  - Per-material RoomID: GTA uses it to know which MLO room a ped stands in; we set it from the
//    collision object's room when known. Verified only that the field exists.
//  - BVH (octree) data is rebuilt by CodeWalker on import, as is the shrunk-vertex data, so we only
//    write vertices/polygons/materials.

import { XmlWriter, num, aabb, aabbUnion } from './xmlUtil.js';

/** GTA V collision materials in materials.dat order (Sollumz collision_materials.py). Index = <Type value>. */
export const COLLISION_MATERIAL_LIST = ('DEFAULT CONCRETE CONCRETE_POTHOLE CONCRETE_DUSTY TARMAC TARMAC_PAINTED TARMAC_POTHOLE RUMBLE_STRIP '
  + 'BREEZE_BLOCK ROCK ROCK_MOSSY STONE COBBLESTONE BRICK MARBLE PAVING_SLAB SANDSTONE_SOLID SANDSTONE_BRITTLE SAND_LOOSE '
  + 'SAND_COMPACT SAND_WET SAND_TRACK SAND_UNDERWATER SAND_DRY_DEEP SAND_WET_DEEP ICE ICE_TARMAC SNOW_LOOSE SNOW_COMPACT '
  + 'SNOW_DEEP SNOW_TARMAC GRAVEL_SMALL GRAVEL_LARGE GRAVEL_DEEP GRAVEL_TRAIN_TRACK DIRT_TRACK MUD_HARD MUD_POTHOLE MUD_SOFT '
  + 'MUD_UNDERWATER MUD_DEEP MARSH MARSH_DEEP SOIL CLAY_HARD CLAY_SOFT GRASS_LONG GRASS GRASS_SHORT HAY BUSHES TWIGS LEAVES '
  + 'WOODCHIPS TREE_BARK METAL_SOLID_SMALL METAL_SOLID_MEDIUM METAL_SOLID_LARGE METAL_HOLLOW_SMALL METAL_HOLLOW_MEDIUM '
  + 'METAL_HOLLOW_LARGE METAL_CHAINLINK_SMALL METAL_CHAINLINK_LARGE METAL_CORRUGATED_IRON METAL_GRILLE METAL_RAILING '
  + 'METAL_DUCT METAL_GARAGE_DOOR METAL_MANHOLE WOOD_SOLID_SMALL WOOD_SOLID_MEDIUM WOOD_SOLID_LARGE WOOD_SOLID_POLISHED '
  + 'WOOD_FLOOR_DUSTY WOOD_HOLLOW_SMALL WOOD_HOLLOW_MEDIUM WOOD_HOLLOW_LARGE WOOD_CHIPBOARD WOOD_OLD_CREAKY '
  + 'WOOD_HIGH_DENSITY WOOD_LATTICE CERAMIC ROOF_TILE ROOF_FELT FIBREGLASS TARPAULIN PLASTIC PLASTIC_HOLLOW '
  + 'PLASTIC_HIGH_DENSITY PLASTIC_CLEAR PLASTIC_HOLLOW_CLEAR PLASTIC_HIGH_DENSITY_CLEAR FIBREGLASS_HOLLOW RUBBER '
  + 'RUBBER_HOLLOW LINOLEUM LAMINATE CARPET_SOLID CARPET_SOLID_DUSTY CARPET_FLOORBOARD CLOTH PLASTER_SOLID PLASTER_BRITTLE '
  + 'CARDBOARD_SHEET CARDBOARD_BOX PAPER FOAM FEATHER_PILLOW POLYSTYRENE LEATHER TVSCREEN SLATTED_BLINDS '
  + 'GLASS_SHOOT_THROUGH GLASS_BULLETPROOF GLASS_OPAQUE PERSPEX CAR_METAL CAR_PLASTIC CAR_SOFTTOP CAR_SOFTTOP_CLEAR '
  + 'CAR_GLASS_WEAK CAR_GLASS_MEDIUM CAR_GLASS_STRONG CAR_GLASS_BULLETPROOF CAR_GLASS_OPAQUE WATER BLOOD OIL PETROL '
  + 'FRESH_MEAT DRIED_MEAT EMISSIVE_GLASS EMISSIVE_PLASTIC VFX_METAL_ELECTRIFIED VFX_METAL_WATER_TOWER VFX_METAL_STEAM '
  + 'VFX_METAL_FLAME PHYS_NO_FRICTION PHYS_GOLF_BALL PHYS_TENNIS_BALL PHYS_CASTER PHYS_CASTER_RUSTY PHYS_CAR_VOID '
  + 'PHYS_PED_CAPSULE PHYS_ELECTRIC_FENCE PHYS_ELECTRIC_METAL PHYS_BARBED_WIRE PHYS_POOLTABLE_SURFACE '
  + 'PHYS_POOLTABLE_CUSHION PHYS_POOLTABLE_BALL BUTTOCKS THIGH_LEFT SHIN_LEFT FOOT_LEFT THIGH_RIGHT SHIN_RIGHT FOOT_RIGHT '
  + 'SPINE0 SPINE1 SPINE2 SPINE3 CLAVICLE_LEFT UPPER_ARM_LEFT LOWER_ARM_LEFT HAND_LEFT CLAVICLE_RIGHT UPPER_ARM_RIGHT '
  + 'LOWER_ARM_RIGHT HAND_RIGHT NECK HEAD ANIMAL_DEFAULT CAR_ENGINE PUDDLE CONCRETE_PAVEMENT BRICK_PAVEMENT '
  + 'PHYS_DYNAMIC_COVER_BOUND VFX_WOOD_BEER_BARREL WOOD_HIGH_FRICTION ROCK_NOINST BUSHES_NOINST METAL_SOLID_ROAD_SURFACE '
  + 'STUNT_RAMP_SURFACE TEMP_01 TEMP_02').split(' ');

const MAT_INDEX = new Map(COLLISION_MATERIAL_LIST.map((n, i) => [n, i]));
/** Aliases for names used elsewhere in the app (model.js uses RUMBLE_STRIPS). */
const MAT_ALIASES = { RUMBLE_STRIPS: 'RUMBLE_STRIP', GLASS: 'GLASS_OPAQUE', METAL: 'METAL_SOLID_MEDIUM', WOOD: 'WOOD_SOLID_MEDIUM' };

/** Material name (or numeric index) → materials.dat index; unknown → null. */
export function collisionMaterialIndex(name) {
  if (typeof name === 'number' && Number.isInteger(name) && name >= 0 && name < COLLISION_MATERIAL_LIST.length) return name;
  const n = String(name ?? '').trim().toUpperCase();
  if (MAT_INDEX.has(n)) return MAT_INDEX.get(n);
  if (MAT_ALIASES[n]) return MAT_INDEX.get(MAT_ALIASES[n]);
  return null;
}

/** Sollumz "General (Default)" static collision preset. */
export const DEFAULT_COMPOSITE_FLAGS1 = 'MAP_WEAPON, MAP_DYNAMIC, MAP_ANIMAL, MAP_COVER, MAP_VEHICLE';
export const DEFAULT_COMPOSITE_FLAGS2 = 'VEHICLE_NOT_BVH, VEHICLE_BVH, PED, RAGDOLL, ANIMAL, ANIMAL_RAGDOLL, OBJECT, PLANT, '
  + 'PROJECTILE, EXPLOSION, FORKLIFT_FORKS, TEST_WEAPON, TEST_CAMERA, TEST_AI, TEST_SCRIPT, TEST_VEHICLE_WHEEL, GLASS';

export const MAX_BOUND_VERTS = 32767;
export const MAX_BOUND_MATERIALS = 255;
const BVH_MARGIN = 0.04;

const toFlat = (p) => (p && p.length && typeof p[0] !== 'number' ? p.flat() : p);

/**
 * Split one collision mesh into GeometryBVH children (≤ 32767 vertices, ≤ 255 materials each).
 * Drops degenerate triangles. Returns [{ verts:number[] flat, tris:[[a,b,c,mat]], materials:[{type,roomId,flags}] }]
 */
function splitCollisionMesh(mesh, warnings) {
  const P = toFlat(mesh.positions) || [];
  const I = mesh.indices || [];
  const fm = mesh.faceMaterials || [];
  const flags = mesh.materialFlags || 'NONE';
  const children = [];
  let cur = null;
  const start = () => { cur = { remap: new Map(), verts: [], tris: [], matKey: new Map(), materials: [] }; children.push(cur); };
  start();
  const unknown = new Set();
  let degenerate = 0;
  for (let t = 0, ti = 0; t + 2 < I.length; t += 3, ti++) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    if (a === b || b === c || a === c) { degenerate++; continue; }
    // zero-area check
    const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2];
    const vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * cx + cy * cy + cz * cz < 1e-14) { degenerate++; continue; }
    const mname = fm[ti] ?? mesh.material ?? 'DEFAULT';
    let type = collisionMaterialIndex(mname);
    if (type === null) { unknown.add(String(mname)); type = 0; }
    const roomId = mesh.faceRooms?.[ti] ?? mesh.roomId ?? 0;
    const mk = `${type}|${roomId}|${flags}`;
    let need = 0;
    for (const v of [a, b, c]) if (!cur.remap.has(v)) need++;
    if (cur.verts.length / 3 + need > MAX_BOUND_VERTS || (!cur.matKey.has(mk) && cur.materials.length >= MAX_BOUND_MATERIALS)) start();
    let mi = cur.matKey.get(mk);
    if (mi === undefined) { mi = cur.materials.length; cur.matKey.set(mk, mi); cur.materials.push({ type, roomId, flags }); }
    const tri = [];
    for (const v of [a, b, c]) {
      let n = cur.remap.get(v);
      if (n === undefined) { n = cur.verts.length / 3; cur.remap.set(v, n); cur.verts.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]); }
      tri.push(n);
    }
    tri.push(mi);
    cur.tris.push(tri);
  }
  if (unknown.size) warnings.push(`${mesh.name || 'collision'}: unknown collision material(s) ${[...unknown].join(', ')} → DEFAULT`);
  if (degenerate) warnings.push(`${mesh.name || 'collision'}: skipped ${degenerate} degenerate collision triangle(s)`);
  return children.filter((c) => c.tris.length);
}

function writeBaseFields(w, b) {
  w.vec3('BoxMin', b.boxMin);
  w.vec3('BoxMax', b.boxMax);
  w.vec3('BoxCenter', b.boxCenter);
  w.vec3('SphereCenter', b.sphereCenter);
  w.value('SphereRadius', b.sphereRadius);
  w.value('Margin', b.margin);
  w.value('Volume', b.volume);
  w.vec3('Inertia', b.inertia || [1, 1, 1]);
  w.ivalue('MaterialIndex', 0);
  w.ivalue('MaterialColourIndex', 0);
  w.ivalue('ProceduralID', 0);
  w.ivalue('RoomID', 0);
  w.ivalue('PedDensity', 0);
  w.ivalue('UnkFlags', 0);
  w.ivalue('PolyFlags', 0);
  w.ivalue('UnkType', 1);
}

/**
 * One box as the whole collision of a drawable (how Rockstar's simple door props are made, e.g. p_mp_door_01).
 * Volume and inertia are those of a solid box (inertia per unit mass), the margin an eighth of the thinnest side.
 */
export function writeBoxBound(w, box, material = 'DEFAULT', tag = 'Bounds') {
  const { min, max } = box, d = [0, 1, 2].map((k) => Math.max(1e-3, max[k] - min[k])), c = [0, 1, 2].map((k) => (min[k] + max[k]) / 2);
  w.open(tag, { type: 'Box' });
  w.vec3('BoxMin', min);
  w.vec3('BoxMax', max);
  w.vec3('BoxCenter', c);
  w.vec3('SphereCenter', c);
  w.value('SphereRadius', Math.hypot(...d) / 2);
  w.value('Margin', Math.min(...d) / 8);
  w.value('Volume', d[0] * d[1] * d[2]);
  w.vec3('Inertia', [(d[1] ** 2 + d[2] ** 2) / 12, (d[0] ** 2 + d[2] ** 2) / 12, (d[0] ** 2 + d[1] ** 2) / 12]);
  w.ivalue('MaterialIndex', collisionMaterialIndex(material) ?? collisionMaterialIndex('WOOD_SOLID_MEDIUM'));
  w.ivalue('MaterialColourIndex', 0);
  w.ivalue('ProceduralID', 0);
  w.ivalue('RoomID', 0);
  w.ivalue('PedDensity', 0);
  w.ivalue('UnkFlags', 0);
  w.ivalue('PolyFlags', 0);
  w.ivalue('UnkType', 1);
  w.close(tag);
}

/**
 * Write a <Bounds type="Composite"> node (or <tag ...>) into an XmlWriter. Usable for .ybn.xml and for
 * embedding into a Drawable. Returns { bbox, childCount, triCount, warnings }.
 */
export function writeBoundsComposite(w, meshes, opts = {}, tag = 'Bounds') {
  const warnings = [];
  const flags1 = opts.compositeFlags1 || DEFAULT_COMPOSITE_FLAGS1;
  const flags2 = opts.compositeFlags2 || DEFAULT_COMPOSITE_FLAGS2;
  const children = [];
  for (const m of meshes || []) for (const c of splitCollisionMesh(m, warnings)) children.push(c);

  const childInfo = children.map((c) => {
    const box = aabb(c.verts);
    const min = box.min.map((v) => v - BVH_MARGIN), max = box.max.map((v) => v + BVH_MARGIN);
    const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    let r2 = 0;
    for (let i = 0; i < c.verts.length; i += 3) {
      const dx = c.verts[i] - center[0], dy = c.verts[i + 1] - center[1], dz = c.verts[i + 2] - center[2];
      r2 = Math.max(r2, dx * dx + dy * dy + dz * dz);
    }
    return { ...c, min, max, center, radius: Math.sqrt(r2) + BVH_MARGIN };
  });
  const bbox = aabbUnion(childInfo.map((c) => ({ min: c.min, max: c.max }))) || { min: [0, 0, 0], max: [0, 0, 0] };
  const cc = [(bbox.min[0] + bbox.max[0]) / 2, (bbox.min[1] + bbox.max[1]) / 2, (bbox.min[2] + bbox.max[2]) / 2];
  let cr = 0;
  for (const c of childInfo) cr = Math.max(cr, Math.hypot(c.center[0] - cc[0], c.center[1] - cc[1], c.center[2] - cc[2]) + c.radius);

  w.open(tag, { type: 'Composite' });
  writeBaseFields(w, { boxMin: bbox.min, boxMax: bbox.max, boxCenter: cc, sphereCenter: cc, sphereRadius: cr, margin: 0, volume: Math.max(1, childInfo.length) });
  if (!childInfo.length) w.leaf('Children');
  else {
    w.open('Children');
    for (const c of childInfo) {
      w.open('Item', { type: 'GeometryBVH' });
      writeBaseFields(w, { boxMin: c.min, boxMax: c.max, boxCenter: c.center, sphereCenter: c.center, sphereRadius: c.radius, margin: BVH_MARGIN, volume: 1 });
      w.block('CompositeTransform', ['1 0 0 0', '0 1 0 0', '0 0 1 0', '0 0 0 1']);
      w.text('CompositeFlags1', flags1);
      w.text('CompositeFlags2', flags2);
      w.vec3('GeometryCenter', c.center);
      w.value('UnkFloat1', 0);
      w.value('UnkFloat2', 0.0025);
      w.open('Materials');
      for (const m of c.materials) {
        w.open('Item');
        w.ivalue('Type', m.type);
        w.ivalue('ProceduralID', 0);
        w.ivalue('RoomID', m.roomId);
        w.ivalue('PedDensity', 0);
        w.text('Flags', m.flags);
        w.ivalue('MaterialColourIndex', 0);
        w.ivalue('Unk', 0);
        w.close('Item');
      }
      w.close('Materials');
      const rows = [];
      for (let i = 0; i < c.verts.length; i += 3) {
        rows.push(`${num(c.verts[i] - c.center[0])}, ${num(c.verts[i + 1] - c.center[1])}, ${num(c.verts[i + 2] - c.center[2])}`);
      }
      w.block('Vertices', rows);
      w.open('Polygons');
      for (const t of c.tris) w.leaf('Triangle', { m: t[3], v1: t[0], v2: t[1], v3: t[2], f1: 0, f2: 0, f3: 0 });
      w.close('Polygons');
      w.close('Item');
    }
    w.close('Children');
  }
  w.close(tag);
  return { bbox, childCount: childInfo.length, triCount: childInfo.reduce((n, c) => n + c.tris.length, 0), warnings };
}

/**
 * Build a .ybn.xml.
 * @param {Object} p
 * @param {string} p.name   (informational; the ybn file name is what GTA uses)
 * @param {Array} p.meshes  [{ name?, positions: flat GTA coords or [[x,y,z]], indices: flat, faceMaterials: string[] per triangle,
 *                            material?: default name, roomId?: number, faceRooms?: number[] per triangle, materialFlags?: 'NONE' | 'FLAG_..., FLAG_...' }]
 * @param {string} [p.compositeFlags1] [p.compositeFlags2]
 * @returns {{ xml:string, bbox, childCount:number, triCount:number, warnings:string[] }}
 */
export function buildYbn(p) {
  const w = new XmlWriter();
  w.open('BoundsFile');
  const info = writeBoundsComposite(w, p.meshes, p);
  w.close('BoundsFile');
  return { xml: w.toString(), ...info };
}

export function buildYbnXml(p) { return buildYbn(p).xml; }
