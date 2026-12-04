// FiveM data model — shared by the FiveM extension (panel, commands) and the CodeWalker XML writers.
//
// ─── Per-object data ─────────────────────────────────────────────────────────────────────────
// Stored in obj.userData.vf.props.fivem (serialised with the project, survives undo):
/**
 * @typedef {Object} FivemPortal
 * @property {string} fromRoom  room object name
 * @property {string} toRoom    room object name, or '' / 'exterior' for outside (limbo, room index 0)
 * @property {number} flags     CMloPortalDef flags (0 = normal)
 * @property {number} opacity   0..100 (CodeWalker "opacity")
 */
/**
 * @typedef {Object} FivemObjectData
 * @property {'drawable'|'collision'|'room'|'portal'|'entity'|'lod'|'exterior'|'exterior_col'} type
 * @property {string} [room]                 room object name this drawable/entity belongs to
 * @property {'default'|'decal'|'decal_dirt'|'glass_env'|'emissivenight'|'terrain_cb_w_4lyr'} [shader]
 * @property {number} [emissiveMultiplier]   for emissivenight
 * @property {string} [collisionMaterial]    default material for collision faces (see COLLISION_MATERIALS)
 * @property {Object<string,string>} [faceCollisionMaterials]  per-face override: { [faceIndex]: material }
 * @property {string} [archetype]            entity archetype name (type 'entity')
 * @property {number} [flags]                entity flags (1572896 static furniture, 0 doors)
 * @property {number} [lodDist]              LOD distance (m)
 * @property {'HIGH'|'MED'|'LOW'|'VLOW'} [lodLevel]  for type 'lod'
 * @property {string} [lodOf]                object name of the HIGH drawable this LOD belongs to
 * @property {FivemPortal} [portal]          for type 'portal'
 */
//
// Geometry conventions (read with coords.js → objectMeshGta(obj, originGta)):
//  - room:   any closed mesh; its world AABB (GTA) is the room bbox.
//  - portal: a 4-vertex quad. Its face normal (CCW corners, right-hand rule, GTA space) points
//            from `fromRoom` toward `toRoom` (for exit portals: away from the interior).
//            Corner order = editMesh.faces[0].
//  - entity: a proxy marker; the object's origin = entity position (at the base), object rotation =
//            entity rotation. ytyp MLO entity rotations are written INVERTED (confirmed in game); ymap
//            entity rotations are inverted (conjugate quaternion).
//
// ─── Scene-level data ────────────────────────────────────────────────────────────────────────
/**
 * @typedef {Object} FivemSceneData
 * @property {string} prefix          resource prefix, e.g. 'bpd' (names become 'bpd_...')
 * @property {string} mloName         archetype / interior name, default `${prefix}_milo_`
 * @property {number[]} originGta     MLO origin in GTA world coords [x,y,z]
 * @property {string} ymapName        default `${prefix}_milo_`
 * @property {string[]} itypDeps      extra ityp dependencies for _manifest.ymf
 */

// exterior / exterior_col: the outside shell of an MLO (own ytyp + ymap + world-space ybn), see exportResource.js
export const FIVEM_TYPES = ['drawable', 'collision', 'room', 'portal', 'entity', 'lod', 'exterior', 'exterior_col'];
/** Types that are editor helpers and never go into generic OBJ/GLB exports. */
export const HELPER_TYPES = ['light', 'room', 'portal', 'collision', 'entity', 'exterior_col'];
export const LOD_LEVELS = ['HIGH', 'MED', 'LOW', 'VLOW'];

/** GTA V collision (bounds) material names. */
export const COLLISION_MATERIALS = [
  'DEFAULT', 'CONCRETE', 'CONCRETE_POTHOLE', 'CONCRETE_DUSTY', 'TARMAC', 'TARMAC_PAINTED', 'TARMAC_POTHOLE',
  'RUMBLE_STRIPS', 'BREEZE_BLOCK', 'ROCK', 'ROCK_MOSSY', 'STONE', 'COBBLESTONE', 'BRICK', 'MARBLE', 'PAVING_SLAB',
  'SANDSTONE_SOLID', 'SANDSTONE_BRITTLE', 'SAND_LOOSE', 'SAND_COMPACT', 'SAND_WET', 'SAND_TRACK',
  'GRAVEL_SMALL', 'GRAVEL_LARGE', 'GRAVEL_DEEP', 'GRAVEL_TRAIN_TRACK', 'DIRT_TRACK', 'MUD_HARD', 'MUD_SOFT',
  'SOIL', 'CLAY_HARD', 'CLAY_SOFT', 'GRASS_LONG', 'GRASS', 'GRASS_SHORT', 'HAY', 'BUSHES', 'LEAVES', 'WOODCHIPS',
  'METAL_SOLID_SMALL', 'METAL_SOLID_MEDIUM', 'METAL_SOLID_LARGE', 'METAL_HOLLOW_SMALL', 'METAL_HOLLOW_MEDIUM',
  'METAL_HOLLOW_LARGE', 'METAL_CHAINLINK_SMALL', 'METAL_CHAINLINK_LARGE', 'METAL_CORRUGATED_IRON', 'METAL_GRILLE',
  'METAL_RAILING', 'METAL_DUCT', 'METAL_GARAGE_DOOR', 'METAL_MANHOLE',
  'WOOD_SOLID_SMALL', 'WOOD_SOLID_MEDIUM', 'WOOD_SOLID_LARGE', 'WOOD_SOLID_POLISHED', 'WOOD_FLOOR_DUSTY',
  'WOOD_HOLLOW_SMALL', 'WOOD_HOLLOW_MEDIUM', 'WOOD_HOLLOW_LARGE', 'WOOD_CHIPBOARD', 'WOOD_OLD_CREAKY',
  'WOOD_HIGH_DENSITY', 'WOOD_LATTICE', 'CERAMIC', 'ROOF_TILE', 'ROOF_FELT', 'FIBREGLASS', 'TARPAULIN',
  'PLASTIC', 'PLASTIC_HOLLOW', 'PLASTIC_HIGH_DENSITY', 'PLASTIC_CLEAR', 'RUBBER', 'LINOLEUM', 'LAMINATE',
  'CARPET_SOLID', 'CARPET_SOLID_DUSTY', 'CARPET_FLOORBOARD', 'CLOTH', 'PLASTER_SOLID', 'PLASTER_BRITTLE',
  'CARDBOARD_SHEET', 'CARDBOARD_BOX', 'PAPER', 'FOAM', 'LEATHER', 'TVSCREEN', 'SLATTED_BLINDS',
  'GLASS_SHOOT_THROUGH', 'GLASS_BULLETPROOF', 'GLASS_OPAQUE', 'PERSPEX',
];

/**
 * Shader presets per material key. `shader` is the .sps name for the ydr; renderBucket 0 = opaque,
 * 1 = alpha, 2 = decal. `params` lists the shader parameters the writer should emit (with defaults).
 */
export const SHADER_PRESETS = {
  default: { shader: 'default.sps', renderBucket: 0, params: {}, description: 'Opaque diffuse' },
  decal: { shader: 'decal.sps', renderBucket: 2, params: {}, description: 'Alpha decal (A8R8G8B8 texture with mips; DXT1 drops alpha)' },
  decal_dirt: { shader: 'decal_dirt.sps', renderBucket: 2, params: {}, description: 'Dirt / grime decal' },
  glass_env: { shader: 'glass_env.sps', renderBucket: 1, params: {}, description: 'Glass with env reflection' },
  emissivenight: { shader: 'emissivenight.sps', renderBucket: 0, params: { emissiveMultiplier: 1 }, description: 'Emissive at night (lights, signs)' },
  terrain_cb_w_4lyr: { shader: 'terrain_cb_w_4lyr.sps', renderBucket: 0, params: {}, description: 'Terrain 4-layer blend (vertex colour 2 = blend weights)' },
};

/** Entity flag presets. Doors must be 0 or they won't open. */
export const ENTITY_FLAGS = {
  STATIC: 1572896,   // static furniture
  DEFAULT: 1572896,
  DOOR: 0,
  DYNAMIC: 0,
};

/** Interior ambient vertex colour 0 (RGB 0..255). Full white renders full-bright. */
export const INTERIOR_AMBIENT_COLOR = [0, 140, 0];

/** Poly budgets used by validation / the panel. */
export const BUDGETS = { drawableTris: 25000, collisionTris: 4000, maxNameLength: 63 };

// ─── helpers ─────────────────────────────────────────────────────────────────────────────────

/** FiveM data of an object (or null). Do not mutate the result directly; use setFivem. */
export function getFivem(obj) {
  return obj?.userData?.vf?.props?.fivem || null;
}

/**
 * Merge a patch into the object's FiveM data. Keys set to null/undefined are removed.
 * Passing patch === null removes all FiveM data. Returns the new data (or null).
 */
export function setFivem(obj, patch) {
  const props = obj.userData.vf.props;
  if (patch === null) { delete props.fivem; return null; }
  const cur = { ...(props.fivem || {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined) delete cur[k];
    else cur[k] = v;
  }
  if (!cur.type) cur.type = 'drawable';
  props.fivem = cur;
  return cur;
}

/** Objects in the scene with the given FiveM type. type 'drawable' also includes objects without FiveM data. */
export function listByType(app, type) {
  return app.sm.objects.filter((o) => {
    const f = getFivem(o);
    if (!f) return type === 'drawable';
    return f.type === type;
  });
}

/** Effective FiveM type of an object ('drawable' when untagged). */
export function fivemType(obj) { return getFivem(obj)?.type || 'drawable'; }

const _scene = new WeakMap();

/** Default scene data. */
export function defaultSceneData(app) {
  const prefix = cleanPrefix(app?.settings?.get?.('fivemPrefix')) || 'mlo';
  return { prefix, mloName: `${prefix}_milo_`, originGta: [0, 0, 0], ymapName: `${prefix}_milo_`, itypDeps: [] };
}

/**
 * Scene-level FiveM data (live object; mutate via setSceneData). Created with defaults on first use.
 * @returns {FivemSceneData}
 */
/** The prefix is stored without its underscore: "usdol_" and "usdol" mean the same (names become usdol_…). */
const cleanPrefix = (p) => String(p ?? '').trim().toLowerCase().replace(/_+$/, '');

export function sceneData(app) {
  let d = _scene.get(app);
  if (!d) { d = defaultSceneData(app); _scene.set(app, d); }
  if (/_$/.test(d.prefix || '')) d.prefix = cleanPrefix(d.prefix); // projects saved with the underscore
  return d;
}

/** Patch scene data. When prefix changes and mloName/ymapName were the defaults, they follow it. */
export function setSceneData(app, patch) {
  const d = sceneData(app);
  if (patch.prefix != null) {
    const p = cleanPrefix(patch.prefix);
    if (d.mloName === `${d.prefix}_milo_` && patch.mloName == null) d.mloName = `${p}_milo_`;
    if (d.ymapName === `${d.prefix}_milo_` && patch.ymapName == null) d.ymapName = `${p}_milo_`;
    d.prefix = p;
  }
  if (patch.mloName != null) d.mloName = String(patch.mloName);
  if (patch.ymapName != null) d.ymapName = String(patch.ymapName);
  if (patch.originGta != null) d.originGta = patch.originGta.slice(0, 3).map(Number);
  if (patch.roomTimecycle !== undefined) { if (patch.roomTimecycle) d.roomTimecycle = String(patch.roomTimecycle).trim(); else delete d.roomTimecycle; }
  if (patch.itypDeps != null) d.itypDeps = [...patch.itypDeps].map(String);
  if (patch.mloRotation != null) d.mloRotation = patch.mloRotation.slice(0, 4).map(Number); // [w,x,y,z] GTA, raw in CMloInstanceDef
  return d;
}

/** Replace scene data wholesale (deserialize). null resets to defaults. */
export function resetSceneData(app, data = null) {
  const d = { ...defaultSceneData(app), ...(data || {}) };
  _scene.set(app, d);
  return d;
}

/** Is the given toRoom value the exterior / limbo? */
export function isExteriorRoom(name) { return !name || name === 'exterior' || name === 'limbo'; }
