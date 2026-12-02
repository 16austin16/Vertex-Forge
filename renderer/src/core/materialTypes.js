// Built-in material types ("material keys"). Picking a type sets shader, tile size and look in one go.
// Tile sizes come from a real FiveM MLO build (Border PD): UV = metres / uvScale.
// collision = default GTA collision material when a collision mesh is generated from faces of this type.
export const MATERIAL_TYPES = [
  { key: 'wall', label: 'Interior wall', shader: 'default', uvScale: 2, color: '#d9d4c7', roughness: 0.8, collision: 'PLASTER_SOLID' },
  { key: 'ext_wall', label: 'Exterior wall', shader: 'default', uvScale: 2.2, color: '#c9bfae', roughness: 0.85, collision: 'CONCRETE' },
  { key: 'ext_base', label: 'Exterior base / plinth', shader: 'default', uvScale: 2, color: '#8f8a82', roughness: 0.9, collision: 'CONCRETE' },
  { key: 'brick', label: 'Brick', shader: 'default', uvScale: 2, color: '#9c5a43', roughness: 0.9, collision: 'BRICK' },
  { key: 'concrete', label: 'Concrete', shader: 'default', uvScale: 3, color: '#a3a39e', roughness: 0.9, collision: 'CONCRETE' },
  { key: 'floor', label: 'Floor', shader: 'default', uvScale: 2, color: '#b8b2a7', roughness: 0.7, collision: 'CONCRETE' },
  { key: 'tile', label: 'Tile floor', shader: 'default', uvScale: 1, color: '#d6d6d0', roughness: 0.4, collision: 'CERAMIC' },
  { key: 'carpet', label: 'Carpet', shader: 'default', uvScale: 2, color: '#5b6170', roughness: 1, collision: 'CARPET_SOLID' },
  { key: 'ceiling', label: 'Ceiling', shader: 'default', uvScale: 1.2, color: '#e8e6e0', roughness: 0.9, collision: 'PLASTER_SOLID' },
  { key: 'garage_ceiling', label: 'Garage ceiling', shader: 'default', uvScale: 3, color: '#9a9a96', roughness: 0.9, collision: 'CONCRETE' },
  { key: 'lot', label: 'Parking lot / asphalt', shader: 'default', uvScale: 5, color: '#4a4a4c', roughness: 0.95, collision: 'TARMAC' },
  { key: 'pavement', label: 'Pavement', shader: 'default', uvScale: 2, color: '#a8a49c', roughness: 0.9, collision: 'CONCRETE_PAVEMENT' },
  { key: 'roof', label: 'Roof', shader: 'default', uvScale: 4, color: '#6c6a66', roughness: 0.9, collision: 'ROOF_FELT' },
  { key: 'stair', label: 'Stairs', shader: 'default', uvScale: 2, color: '#a6a39b', roughness: 0.85, collision: 'CONCRETE' },
  { key: 'wood', label: 'Wood / trim', shader: 'default', uvScale: 1, color: '#7a5434', roughness: 0.6, collision: 'WOOD_SOLID_MEDIUM' },
  { key: 'frame', label: 'Window / door frame (aluminium)', shader: 'default', uvScale: 1, color: '#b9bcc0', roughness: 0.35, metalness: 0.7, collision: 'METAL_SOLID_SMALL' },
  { key: 'metal', label: 'Metal', shader: 'default', uvScale: 1, color: '#8d9196', roughness: 0.4, metalness: 0.8, collision: 'METAL_SOLID_MEDIUM' },
  { key: 'glass', label: 'Glass', shader: 'glass_env', uvScale: 1, color: '#9fc4d6', roughness: 0.05, opacity: 0.35, collision: 'GLASS_SHOOT_THROUGH' },
  { key: 'grime', label: 'Grime / dirt decal (alpha)', shader: 'decal', uvScale: 2, color: '#ffffff', roughness: 1, collision: null, decal: true },
  { key: 'shadow', label: 'Shadow mesh (decal_dirt)', shader: 'decal_dirt', uvScale: 1, color: '#000000', roughness: 1, opacity: 0.6, collision: null, decal: true },
  { key: 'signlit', label: 'Lit sign letters (emissive)', shader: 'emissivenight', uvScale: 1, color: '#ffffff', roughness: 0.5, emissive: 2, collision: 'PLASTIC' },
  { key: 'terrain', label: 'Terrain (4-layer blend)', shader: 'terrain_cb_w_4lyr', uvScale: 4, color: '#6b6a4e', roughness: 1, collision: 'DIRT_TRACK' },
];

export const SHADERS = [
  ['default', 'default — standard opaque'],
  ['alpha', 'alpha — transparent'],
  ['decal', 'decal — alpha overlay'],
  ['decal_dirt', 'decal_dirt — shadow mesh'],
  ['glass_env', 'glass_env — glass'],
  ['emissivenight', 'emissivenight — lit at night'],
  ['terrain_cb_w_4lyr', 'terrain_cb_w_4lyr — terrain blend'],
];

export const UV_MODES = [
  ['stored', 'Stored UVs (from import / bake)'],
  ['world', 'World-aligned (seamless across objects)'],
  ['box', 'Box projection (moves with object)'],
];

/** Material-slot patch for a type. */
export function typePatch(t) {
  return {
    key: t.key, name: t.key, shader: t.shader, color: t.color, roughness: t.roughness ?? 0.7, metalness: t.metalness ?? 0,
    opacity: t.opacity ?? 1, emissive: t.emissive ?? 0, uv: { mode: 'world', scale: t.uvScale ?? 1 },
    doubleSided: !!t.decal,
  };
}
