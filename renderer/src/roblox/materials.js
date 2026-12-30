// Roblox materials (Enum.Material) for the viewport: a generated greyscale pattern tinted by the slot's
// colour, with Roblox-like roughness / metalness. An approximation so a part looks roughly as it will in
// Studio; the live link sends the real Material. Textures are projected in world space and repeat every
// TILE metres (4 studs), like Roblox materials do on parts.
import * as THREE from 'three';

export const TILE = 1.12; // 4 studs

// name → [label, pattern, roughness, metalness, extra]
export const ROBLOX_MATERIALS = {
  Plastic: ['Plastic', 'plastic', 0.55, 0],
  SmoothPlastic: ['Smooth Plastic', 'flat', 0.3, 0],
  Neon: ['Neon', 'flat', 0.5, 0, { neon: true }],
  Glass: ['Glass', 'flat', 0.05, 0.1, { glass: true }],
  ForceField: ['Force Field', 'flat', 0.2, 0, { forcefield: true }],
  Wood: ['Wood', 'grain', 0.7, 0],
  WoodPlanks: ['Wood Planks', 'planks', 0.7, 0],
  Brick: ['Brick', 'bricks', 0.9, 0],
  Cobblestone: ['Cobblestone', 'stones', 0.9, 0],
  Concrete: ['Concrete', 'speckle', 0.9, 0],
  Pavement: ['Pavement', 'slabs', 0.9, 0],
  Granite: ['Granite', 'granite', 0.6, 0],
  Marble: ['Marble', 'veins', 0.3, 0],
  Slate: ['Slate', 'slate', 0.8, 0],
  Rock: ['Rock', 'rock', 0.9, 0],
  Sandstone: ['Sandstone', 'layers', 0.9, 0],
  Basalt: ['Basalt', 'rock', 0.85, 0],
  Pebble: ['Pebble', 'pebbles', 0.8, 0],
  Metal: ['Metal', 'brushed', 0.4, 0.8],
  DiamondPlate: ['Diamond Plate', 'diamond', 0.35, 0.9],
  CorrodedMetal: ['Corroded Metal', 'corroded', 0.8, 0.6],
  Foil: ['Foil', 'foil', 0.15, 1],
  Fabric: ['Fabric', 'weave', 0.95, 0],
  Leather: ['Leather', 'leather', 0.7, 0],
  Grass: ['Grass', 'grass', 0.95, 0],
  LeafyGrass: ['Leafy Grass', 'grass', 0.95, 0],
  Ground: ['Ground', 'rock', 0.95, 0],
  Mud: ['Mud', 'speckle', 0.6, 0],
  Sand: ['Sand', 'sand', 0.95, 0],
  Snow: ['Snow', 'sand', 0.8, 0],
  Ice: ['Ice', 'veins', 0.1, 0],
  Asphalt: ['Asphalt', 'sand', 0.9, 0],
  CeramicTiles: ['Ceramic Tiles', 'tiles', 0.3, 0],
  ClayRoofTiles: ['Clay Roof Tiles', 'rooftiles', 0.8, 0],
  RoofShingles: ['Roof Shingles', 'shingles', 0.9, 0],
  Plaster: ['Plaster', 'speckle', 0.9, 0],
  Cardboard: ['Cardboard', 'grain', 0.95, 0],
  Carpet: ['Carpet', 'sand', 1, 0],
  Rubber: ['Rubber', 'flat', 0.9, 0],
};

// ---------------------------------------------------------------- patterns
const N = 256;
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
/** Tileable value noise at cell count c. */
function noise(c, seed) {
  const r = rng(seed), g = Array.from({ length: c * c }, r);
  const at = (x, y) => g[((y % c + c) % c) * c + ((x % c + c) % c)];
  const sm = (t) => t * t * (3 - 2 * t);
  return (u, v) => { // u, v in 0..1
    const x = u * c, y = v * c, x0 = Math.floor(x), y0 = Math.floor(y), fx = sm(x - x0), fy = sm(y - y0);
    const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * fx, b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * fx;
    return a + (b - a) * fy;
  };
}
function fbm(seed, base = 4, oct = 4) { const ns = Array.from({ length: oct }, (_, i) => noise(base << i, seed + i * 17)); return (u, v) => { let s = 0, w = 0.5, t = 0; for (const n of ns) { s += n(u, v) * w; t += w; w *= 0.5; } return s / t; }; }
/** Tileable cellular: distance to nearest of k random points (and the second nearest). */
function cells(k, seed) {
  const r = rng(seed), pts = Array.from({ length: k }, () => [r(), r(), r()]);
  return (u, v) => {
    let d1 = 9, d2 = 9, id = 0;
    for (let i = 0; i < pts.length; i++) {
      const [px, py] = pts[i];
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
        const d = Math.hypot(u - px - ox, v - py - oy);
        if (d < d1) { d2 = d1; d1 = d; id = i; } else if (d < d2) d2 = d;
      }
    }
    return [d1, d2, pts[id][2]];
  };
}
const clamp = (x) => Math.max(0, Math.min(1, x));
/** Well-mixed random 0..1 for an integer pair (pixel noise without stripes). */
function hash2(x, y) { let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }

/** Brightness (0..1, around 0.85) at u,v in one tile. */
function pattern(name) {
  const f = fbm(7), f2 = fbm(31, 8, 3);
  switch (name) {
    case 'plastic': return (u, v) => 0.92 + 0.05 * f2(u, v);
    case 'flat': return () => 1;
    case 'grain': { const w = fbm(3, 2, 3); return (u, v) => 0.75 + 0.2 * Math.sin((v * 22 + w(u, v) * 6) * Math.PI) * 0.5 + 0.1 * f2(u, v); }
    case 'planks': { const w = fbm(5, 2, 3); return (u, v) => { const row = Math.floor(v * 4), off = (row * 0.37) % 1, x = (u + off) % 1; const seam = (v * 4) % 1 < 0.03 || (x * 2) % 1 < 0.012 ? 0.45 : 1; return seam * (0.72 + 0.12 * Math.sin((v * 40 + w(x, v) * 5) * Math.PI) + 0.1 * hash2(row, Math.floor(x * 2) + 200)); }; }
    case 'bricks': return (u, v) => { const rows = 8, row = Math.floor(v * rows), x = (u * 4 + (row % 2) * 0.5) % 4, mortar = (v * rows) % 1 < 0.12 || x % 1 < 0.06; return mortar ? 0.95 : 0.6 + 0.15 * hash2(row, Math.floor(x) + 100) + 0.12 * f2(u, v); };
    case 'tiles': return (u, v) => ((u * 4) % 1 < 0.04 || (v * 4) % 1 < 0.04 ? 0.6 : 0.97 + 0.03 * f2(u, v));
    case 'slabs': return (u, v) => ((u * 2) % 1 < 0.02 || (v * 2) % 1 < 0.02 ? 0.55 : 0.8 + 0.15 * f(u, v));
    case 'rooftiles': return (u, v) => { const row = Math.floor(v * 6), x = (u * 5 + (row % 2) * 0.5) % 1, y = (v * 6) % 1; return 0.55 + 0.35 * Math.sqrt(clamp(1 - Math.abs(x - 0.5) * 2)) * (0.6 + 0.4 * y); };
    case 'shingles': return (u, v) => { const row = Math.floor(v * 8), x = (u * 6 + (row % 2) * 0.5) % 1, y = (v * 8) % 1; return (x < 0.04 ? 0.5 : 0.7 + 0.2 * y) * (0.85 + 0.15 * f2(u, v)); };
    case 'stones': { const c = cells(14, 11); return (u, v) => { const [d1, d2, id] = c(u, v); return d2 - d1 < 0.025 ? 0.4 : 0.6 + 0.3 * id + 0.1 * f2(u, v); }; }
    case 'pebbles': { const c = cells(40, 13); return (u, v) => { const [d1, d2, id] = c(u, v); return d2 - d1 < 0.015 ? 0.45 : 0.65 + 0.3 * id; }; }
    case 'speckle': return (u, v) => 0.8 + 0.12 * f(u, v) + 0.1 * (hash2(u * N, v * N) - 0.5);
    case 'granite': return (u, v) => { const s = hash2(u * N + 7, v * N); return 0.75 + 0.15 * f(u, v) + (s > 0.92 ? -0.4 : s < 0.08 ? 0.2 : 0); };
    case 'veins': return (u, v) => 0.9 - 0.35 * Math.pow(1 - Math.abs(Math.sin((u * 3 + v * 2 + f(u, v) * 3) * Math.PI)), 8);
    case 'slate': return (u, v) => 0.65 + 0.3 * Math.floor(f(u, v) * 5) / 5;
    case 'rock': return (u, v) => 0.5 + 0.5 * f(u, v);
    case 'layers': return (u, v) => 0.75 + 0.15 * Math.sin((v * 10 + f(u, v) * 2) * Math.PI) + 0.08 * f2(u, v);
    case 'brushed': return (u, v) => 0.85 + 0.1 * hash2(0, v * N) + 0.03 * f2(u, v);
    case 'diamond': return (u, v) => { const x = (u * 8) % 1, y = (v * 8) % 1, r = (Math.floor(u * 8) + Math.floor(v * 8)) % 2; const d = r ? Math.abs(x - y) : Math.abs(x + y - 1); return d < 0.12 && Math.abs(x - 0.5) < 0.38 && Math.abs(y - 0.5) < 0.38 ? 1 : 0.75; };
    case 'corroded': return (u, v) => { const t = f(u, v); return t > 0.55 ? 0.55 + 0.2 * f2(u, v) : 0.85; };
    case 'foil': return (u, v) => 0.8 + 0.2 * f2(u, v);
    case 'weave': return (u, v) => { const x = (u * 32) % 1, y = (v * 32) % 1, over = (Math.floor(u * 32) + Math.floor(v * 32)) % 2; return 0.75 + 0.2 * (over ? Math.sin(x * Math.PI) : Math.sin(y * Math.PI)); };
    case 'leather': { const c = cells(60, 17); return (u, v) => { const [d1, d2] = c(u, v); return d2 - d1 < 0.01 ? 0.7 : 0.88 + 0.08 * f2(u, v); }; }
    case 'grass': return (u, v) => 0.6 + 0.4 * hash2(u * N + 3, v * N + 5) * (0.5 + 0.5 * f(u, v));
    case 'sand': return (u, v) => 0.85 + 0.1 * (hash2(u * N + 11, v * N) - 0.5) + 0.05 * f(u, v);
    default: return () => 1;
  }
}

const texCache = new Map();
/** Greyscale detail texture of a Roblox material (tinted by the material colour in the shader). */
export function robloxTexture(name) {
  const def = ROBLOX_MATERIALS[name];
  if (!def) return null;
  if (texCache.has(name)) return texCache.get(name);
  const c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d'), img = g.createImageData(N, N), p = pattern(def[1]);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const b = Math.round(clamp(p(x / N, y / N)) * 255), i = (y * N + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = b; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.anisotropy = 8;
  texCache.set(name, tex);
  return tex;
}

/** Viewport material hook: a slot with a Roblox material and no texture of its own looks like that material. */
export function applyRobloxMaterial(mat, m) {
  const def = ROBLOX_MATERIALS[m.robloxMaterial];
  if (!def || m.map) return;
  const [, , rough, metal, extra = {}] = def;
  mat.map = robloxTexture(m.robloxMaterial);
  mat.roughness = rough; mat.metalness = metal;
  if (extra.neon) { mat.emissive = new THREE.Color(m.color); mat.color.set(0x000000); mat.emissiveIntensity = 1; mat.toneMapped = false; mat.roughness = 1; mat.map = null; } // Roblox shows neon in its plain colour, whatever the light
  if (extra.glass) { mat.transparent = true; mat.opacity = Math.min(mat.opacity, 0.55); mat.depthWrite = false; }
  if (extra.forcefield) { mat.transparent = true; mat.opacity = Math.min(mat.opacity, 0.35); mat.emissive = new THREE.Color(m.color); mat.emissiveIntensity = 0.6; mat.depthWrite = false; }
  mat.needsUpdate = true;
}
