// Drawable (.ydr.xml) writer — CodeWalker XML format.
//
// Verified against:
//  - CodeWalker.Core/GameFiles/Resources/Drawable.cs (DrawableBase/Drawable/ShaderGroup/ShaderFX/
//    ShaderParametersBlock/DrawableModel/DrawableGeometry/VertexBuffer/VertexData/VertexDeclaration
//    WriteXml/ReadXml) and VertexType.cs (VertexSemantics bit order, GTAV1 component types).
//  - Sollumz test assets tests/assets/sollumz_cube.ydr.xml and cwxml/model_with_simple_bounds.ydr.xml.
//  - Sollumz/szio src/szio/gta5/Shaders.xml (per-shader vertex layouts, parameter lists & defaults).
//
// Format notes (from the CodeWalker source):
//  - <Layout type="GTAV1"> children are VertexSemantics names; CodeWalker ORs (1 << semantic) into the
//    declaration flags, and reads each <Data> row by walking semantics in bit order 0..15 (Position,
//    BlendWeights, BlendIndices, Normal, Colour0, Colour1, TexCoord0..7, Tangent, Binormal). So the
//    row must list components in that order, whatever order the Layout children are in.
//  - GTAV1 component types: Position/Normal = float3, Colour0/1 = 4 x ubyte (written as 4 ints),
//    TexCoordN = float2, Tangent = float4. Columns are whitespace separated (CodeWalker writes 3
//    spaces between components; any whitespace parses).
//  - Index buffers are 16-bit, so a geometry can address at most 65535 vertices: meshes are split.
//  - Shader <Name>/<FileName> are hashed by CodeWalker; parameter names are lower-cased & hashed.
//    CodeWalker does NOT fill in missing parameters, so we emit the full list per shader
//    (taken from szio Shaders.xml) in the same order Sollumz writes them.
//
// Unsure / unverified (flagged):
//  - UV V flip: we write v' = 1 - v (three.js/Blender bottom-left origin → DirectX top-left), which
//    is what Sollumz does on export to our knowledge; set flipV:false to disable.
//  - Tangent .w handedness sign convention for glass_env / terrain is the usual MikkTSpace-like
//    sign; GTA might expect the opposite sign. Only affects normal-mapped shaders.
//  - Unused texture samplers (e.g. BumpSampler on glass_env when no texture is given) are written
//    as self-closing <Item name=".." type="Texture" /> (CodeWalker accepts this → null texture).
//    In game a null sampler should fall back to a default texture, but this is not verified.
//  - Embedded textures: <ShaderGroup><TextureDictionary><Item>…</Item></TextureDictionary><Shaders>… —
//    TextureDictionary BEFORE Shaders, as ShaderGroup.WriteXml writes it (Drawable.cs) and as in Sollumz
//    tests/assets/sollumz_cube.ydr.xml. The DDS files must be in "<ydr name>/" next to the .ydr.xml
//    (CodeWalker import passes "<dir>/<file name without .ydr.xml>" as ddsfolder; Texture.ReadXml throws
//    "Texture file not found" if a FileName is missing there).
//  - Shader 'alpha' = Sollumz writes <Name>default</Name><FileName>alpha.sps</FileName> bucket 1 (sollumz_cube).
//  - Vertex colours: GTAV1 layouts only have Colour0 and Colour1 (no Colour2 semantic in VertexSemantics);
//    terrain_cb_w_4lyr's layout is Position Normal Colour0 Colour1 TexCoord0 Tangent (szio Shaders.xml).
//  - FlagsHigh/Med/Low/Vlow: CodeWalker recomputes the render-mask flags on import
//    (BuildRenderMasks), we write 1 for present LOD levels like the Sollumz samples.

import { XmlWriter, num, aabb, aabbUnion, boundingSphere } from './xmlUtil.js';
import { writeTextureItems } from './texture.js';

const T = (name) => ({ name, type: 'Texture' });
const V = (name, x = 0, y = 0, z = 0, w = 0) => ({ name, type: 'Vector', v: [x, y, z, w] });

/**
 * Shader definitions (subset of szio Shaders.xml). `layout` = vertex semantics (in bit order).
 * `files` = [ [fileName, renderBucket], ... ], first = default; `alpha` = variant for transparent use.
 * Parameter defaults: Sollumz 'float' → x only, 'float3' → w = 0.
 */
export const SHADER_DEFS = {
  default: {
    files: [['default.sps', 0]], alpha: ['alpha.sps', 1], cutout: ['cutout.sps', 3],
    layout: ['Position', 'Normal', 'Colour0', 'TexCoord0'],
    diffuse: 'DiffuseSampler',
    params: [T('DiffuseSampler'), V('matMaterialColorScale', 1, 0, 0, 1), V('HardAlphaBlend', 1), V('useTessellation', 0),
      V('wetnessMultiplier', 1), V('globalAnimUV1', 0, 1, 0), V('globalAnimUV0', 1, 0, 0)],
  },
  decal: {
    files: [['decal.sps', 2]],
    layout: ['Position', 'Normal', 'Colour0', 'TexCoord0'],
    diffuse: 'DiffuseSampler',
    params: [T('DiffuseSampler'), V('useTessellation', 0), V('wetnessMultiplier', 1), V('specularIntensityMult', 0),
      V('specularFalloffMult', 100), V('specularFresnel', 0.97)],
  },
  decal_dirt: {
    files: [['decal_dirt.sps', 2]],
    layout: ['Position', 'Normal', 'Colour0', 'TexCoord0'],
    diffuse: 'DiffuseSampler',
    params: [T('DiffuseSampler'), V('useTessellation', 0), V('specularIntensityMult', 0), V('specularFalloffMult', 100),
      V('specularFresnel', 0.97), V('DirtDecalMask', 1, 0, 0)],
  },
  glass_env: {
    files: [['glass_env.sps', 1]],
    layout: ['Position', 'Normal', 'Colour0', 'TexCoord0', 'Tangent'],
    diffuse: 'DiffuseSampler', normal: 'BumpSampler', spec: 'SpecSampler',
    params: [T('DiffuseSampler'), T('BumpSampler'), T('SpecSampler'), V('useTessellation', 0), V('bumpiness', 0.1),
      V('specMapIntMask', 1, 0, 0), V('specularIntensityMult', 1), V('specularFalloffMult', 400), V('specularFresnel', 0.96),
      V('globalAnimUV1', 0, 1, 0), V('globalAnimUV0', 1, 0, 0)],
  },
  emissivenight: {
    files: [['emissivenight.sps', 0]], alpha: ['emissivenight_alpha.sps', 1],
    layout: ['Position', 'Normal', 'Colour0', 'TexCoord0'],
    diffuse: 'DiffuseSampler',
    params: [T('DiffuseSampler'), V('matMaterialColorScale', 1, 0, 0, 1), V('HardAlphaBlend', 1), V('useTessellation', 0),
      V('emissiveMultiplier', 1)],
  },
  normal_spec: {
    files: [['normal_spec.sps', 0]], alpha: ['normal_spec_alpha.sps', 1], cutout: ['normal_spec_cutout.sps', 3],
    layout: ['Position', 'Normal', 'Colour0', 'TexCoord0', 'Tangent'],
    diffuse: 'DiffuseSampler', normal: 'BumpSampler', spec: 'SpecSampler',
    params: [T('DiffuseSampler'), T('BumpSampler'), T('SpecSampler'), V('HardAlphaBlend', 1), V('useTessellation', 0),
      V('wetnessMultiplier', 1), V('bumpiness', 1), V('specMapIntMask', 1, 0, 0), V('specularIntensityMult', 1),
      V('specularFalloffMult', 100), V('specularFresnel', 0.75)],
  },
  terrain_cb_w_4lyr: {
    files: [['terrain_cb_w_4lyr.sps', 0]],
    layout: ['Position', 'Normal', 'Colour0', 'Colour1', 'TexCoord0', 'Tangent'],
    diffuse: 'TextureSampler_layer0', normal: 'BumpSampler_layer0',
    params: [T('TextureSampler_layer0'), T('BumpSampler_layer0'), T('TextureSampler_layer1'), T('BumpSampler_layer1'),
      T('TextureSampler_layer2'), T('BumpSampler_layer2'), T('TextureSampler_layer3'), T('BumpSampler_layer3'),
      V('materialWetnessMultiplier', 0.5, 0.7, 0.8, 0.6), V('bumpSelfShadowAmount', 0.3), V('bumpiness', 1),
      V('specularIntensityMult', 0.01), V('specularFalloffMult', 32)],
  },
};

/** Vertex semantics in CodeWalker bit order (VertexSemantics enum). */
const SEMANTIC_ORDER = ['Position', 'BlendWeights', 'BlendIndices', 'Normal', 'Colour0', 'Colour1',
  'TexCoord0', 'TexCoord1', 'TexCoord2', 'TexCoord3', 'TexCoord4', 'TexCoord5', 'TexCoord6', 'TexCoord7', 'Tangent', 'Binormal'];

export const MAX_GEOMETRY_VERTS = 65535;

/** Default interior ambient vertex colour (wishlist: Colour0 = (0,140,0)). */
export const INTERIOR_COLOUR0 = [0, 140, 0, 255];
/**
 * Default exterior Colour0. UNSURE: R = natural (sky) ambient, G = artificial ambient is the
 * common reading of GTA's vertex colour channels; full white renders full-bright at night.
 */
export const EXTERIOR_COLOUR0 = [255, 0, 0, 255];

/**
 * Split an indexed triangle mesh into chunks of <= maxVerts vertices (16-bit index buffers).
 * Returns [{ map: Int32Array oldIndex→newIndex (per chunk), verts: number[] (old indices), indices: number[] }]
 */
export function splitByVertexLimit(indices, maxVerts = MAX_GEOMETRY_VERTS) {
  const chunks = [];
  let cur = null;
  const start = () => { cur = { remap: new Map(), verts: [], indices: [] }; chunks.push(cur); };
  start();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const tri = [indices[t], indices[t + 1], indices[t + 2]];
    let need = 0;
    for (const v of tri) if (!cur.remap.has(v)) need++;
    if (cur.verts.length + need > maxVerts) start();
    for (const v of tri) {
      let n = cur.remap.get(v);
      if (n === undefined) { n = cur.verts.length; cur.remap.set(v, n); cur.verts.push(v); }
      cur.indices.push(n);
    }
  }
  return chunks.filter((c) => c.indices.length);
}

/** Per-vertex tangents (float4, w = handedness) from positions/normals/uvs (flat arrays). */
export function computeTangents(positions, normals, uvs, indices) {
  const n = positions.length / 3;
  const tan = new Float64Array(n * 3), bit = new Float64Array(n * 3);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    const x1 = positions[3 * b] - positions[3 * a], y1 = positions[3 * b + 1] - positions[3 * a + 1], z1 = positions[3 * b + 2] - positions[3 * a + 2];
    const x2 = positions[3 * c] - positions[3 * a], y2 = positions[3 * c + 1] - positions[3 * a + 1], z2 = positions[3 * c + 2] - positions[3 * a + 2];
    const s1 = uvs[2 * b] - uvs[2 * a], t1 = uvs[2 * b + 1] - uvs[2 * a + 1];
    const s2 = uvs[2 * c] - uvs[2 * a], t2 = uvs[2 * c + 1] - uvs[2 * a + 1];
    const d = s1 * t2 - s2 * t1;
    if (Math.abs(d) < 1e-20) continue;
    const r = 1 / d;
    const sx = (t2 * x1 - t1 * x2) * r, sy = (t2 * y1 - t1 * y2) * r, sz = (t2 * z1 - t1 * z2) * r;
    const tx = (s1 * x2 - s2 * x1) * r, ty = (s1 * y2 - s2 * y1) * r, tz = (s1 * z2 - s2 * z1) * r;
    for (const v of [a, b, c]) {
      tan[3 * v] += sx; tan[3 * v + 1] += sy; tan[3 * v + 2] += sz;
      bit[3 * v] += tx; bit[3 * v + 1] += ty; bit[3 * v + 2] += tz;
    }
  }
  const out = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) {
    const nx = normals[3 * v], ny = normals[3 * v + 1], nz = normals[3 * v + 2];
    let tx = tan[3 * v], ty = tan[3 * v + 1], tz = tan[3 * v + 2];
    const dn = nx * tx + ny * ty + nz * tz; // Gram-Schmidt
    tx -= nx * dn; ty -= ny * dn; tz -= nz * dn;
    let l = Math.hypot(tx, ty, tz);
    if (l < 1e-12) { // arbitrary perpendicular
      if (Math.abs(nx) < 0.9) { tx = 0; ty = -nz; tz = ny; } else { tx = nz; ty = 0; tz = -nx; }
      l = Math.hypot(tx, ty, tz) || 1;
    }
    tx /= l; ty /= l; tz /= l;
    const cx = ny * tz - nz * ty, cy = nz * tx - nx * tz, cz = nx * ty - ny * tx;
    const w = (cx * bit[3 * v] + cy * bit[3 * v + 1] + cz * bit[3 * v + 2]) < 0 ? -1 : 1;
    out.set([tx, ty, tz, w], 4 * v);
  }
  return out;
}

function shaderKey(m) {
  return JSON.stringify([m.shader || 'default', m.textureName || '', m.textures || null, m.emissiveMultiplier ?? null,
    !!m.alpha, m.params || null, m.fileName || null]);
}

/** Shader preset names accepted by buildYdr (SHADER_DEFS keys + 'alpha' = default/alpha.sps). */
export const SHADER_NAMES = [...Object.keys(SHADER_DEFS), 'alpha'];

function resolveShader(m) {
  const isAlphaPreset = m.shader === 'alpha';
  const name = SHADER_DEFS[m.shader] ? m.shader : 'default';
  const def = SHADER_DEFS[name];
  let [fileName, bucket] = def.files[0];
  if ((m.alpha || isAlphaPreset) && def.alpha) [fileName, bucket] = def.alpha;
  if (m.fileName) fileName = m.fileName;
  if (m.renderBucket != null) bucket = m.renderBucket;
  const tex = { ...(m.textures || {}) };
  if (m.textureName && !tex[def.diffuse]) tex[def.diffuse] = m.textureName;
  const params = def.params.map((p) => {
    if (p.type === 'Texture') return { name: p.name, type: 'Texture', texture: tex[p.name] || null };
    let v = p.v.slice();
    if (p.name === 'emissiveMultiplier' && m.emissiveMultiplier != null) v = [Number(m.emissiveMultiplier), 0, 0, 0];
    const o = m.params?.[p.name];
    if (o != null) v = (Array.isArray(o) ? [...o, 0, 0, 0, 0] : [Number(o), 0, 0, 0]).slice(0, 4);
    return { name: p.name, type: 'Vector', v };
  });
  return { name, fileName, bucket, layout: def.layout, params };
}

/** Normalise a per-vertex RGBA colour source to a function i → [r,g,b,a]. */
function colourSource(src, fallback) {
  if (src && src.length && typeof src[0] === 'number' && src.length > 4) {
    return (i) => [src[4 * i], src[4 * i + 1], src[4 * i + 2], src[4 * i + 3] ?? 255];
  }
  const c = (src && src.length >= 3 ? [...src, 255].slice(0, 4) : fallback);
  return () => c;
}

const clampByte = (x) => Math.max(0, Math.min(255, Math.round(Number(x) || 0)));

/**
 * Build geometries for one LOD level. Returns { geometries:[{shaderIndex, bbox, layout, rows, indexRows}], bbox, positionsAll }
 */
function buildLevel(meshes, shaderList, shaderIndexByKey, opts) {
  const geoms = [];
  const allBoxes = [];
  const allPos = [];
  for (const m of meshes) {
    if (!m || !m.positions || !m.indices || m.indices.length < 3) continue;
    const key = shaderKey(m);
    let si = shaderIndexByKey.get(key);
    if (si === undefined) {
      si = shaderList.length;
      shaderList.push(resolveShader(m));
      shaderIndexByKey.set(key, si);
    }
    const sh = shaderList[si];
    const layout = SEMANTIC_ORDER.filter((s) => sh.layout.includes(s));
    const needTan = layout.includes('Tangent');
    const nv = m.positions.length / 3;
    const uvs = m.uvs && m.uvs.length >= nv * 2 ? m.uvs : new Float32Array(nv * 2);
    const normals = m.normals && m.normals.length >= nv * 3 ? m.normals : new Float32Array(nv * 3).map((_, i) => (i % 3 === 2 ? 1 : 0));
    const tangents = needTan ? computeTangents(m.positions, normals, uvs, m.indices) : null;
    const c0 = colourSource(m.colours0, opts.defaultColour0);
    const c1 = colourSource(m.colours1, opts.defaultColour1);
    for (const chunk of splitByVertexLimit(m.indices, opts.maxVerts)) {
      const rows = [];
      const pos = [];
      for (const v of chunk.verts) {
        const cols = [];
        for (const s of layout) {
          switch (s) {
            case 'Position': cols.push(`${num(m.positions[3 * v])} ${num(m.positions[3 * v + 1])} ${num(m.positions[3 * v + 2])}`); break;
            case 'Normal': cols.push(`${num(normals[3 * v])} ${num(normals[3 * v + 1])} ${num(normals[3 * v + 2])}`); break;
            case 'Colour0': cols.push(c0(v).map(clampByte).join(' ')); break;
            case 'Colour1': cols.push(c1(v).map(clampByte).join(' ')); break;
            case 'TexCoord0': {
              const u = uvs[2 * v], vv = uvs[2 * v + 1];
              cols.push(`${num(u)} ${num(opts.flipV ? 1 - vv : vv)}`);
              break;
            }
            case 'Tangent': cols.push(`${num(tangents[4 * v])} ${num(tangents[4 * v + 1])} ${num(tangents[4 * v + 2])} ${num(tangents[4 * v + 3])}`); break;
            default: break;
          }
        }
        rows.push(cols.join('   '));
        pos.push(m.positions[3 * v], m.positions[3 * v + 1], m.positions[3 * v + 2]);
      }
      const indexRows = [];
      for (let i = 0; i < chunk.indices.length; i += 24) indexRows.push(chunk.indices.slice(i, i + 24).join(' '));
      const bbox = aabb(pos);
      allBoxes.push(bbox);
      for (const p of pos) allPos.push(p);
      geoms.push({ shaderIndex: si, bbox, layout, rows, indexRows, vertexCount: chunk.verts.length, triCount: chunk.indices.length / 3 });
    }
  }
  return { geometries: geoms, bbox: aabbUnion(allBoxes), positions: allPos };
}

function writeLights(w, lights) {
  w.open('Lights');
  for (const l of lights) {
    w.open('Item');
    w.vec3('Position', l.position);
    w.leaf('Colour', { r: l.colour[0], g: l.colour[1], b: l.colour[2] });
    w.ivalue('Flashiness', 0);
    w.value('Intensity', l.intensity);
    w.ivalue('Flags', l.flags);
    w.ivalue('BoneId', 0);
    w.text('Type', l.type);
    w.ivalue('GroupId', 0);
    w.ivalue('TimeFlags', l.timeFlags);
    w.value('Falloff', l.falloff);
    w.value('FalloffExponent', l.exponent);
    w.vec3('CullingPlaneNormal', [0, 0, 0]);
    w.value('CullingPlaneOffset', 0);
    w.value('VolumeIntensity', 1);
    w.value('VolumeSizeScale', 1);
    w.leaf('VolumeOuterColour', { r: 255, g: 255, b: 255 });
    w.ivalue('LightHash', 0);
    w.value('VolumeOuterIntensity', 1);
    w.value('CoronaSize', 0);
    w.value('VolumeOuterExponent', 1);
    for (const k of ['LightFadeDistance', 'ShadowFadeDistance', 'SpecularFadeDistance', 'VolumetricFadeDistance']) w.ivalue(k, 0);
    w.value('ShadowNearClip', 0.05);
    w.value('CoronaIntensity', 1);
    w.value('CoronaZBias', 0.1);
    w.vec3('Direction', l.direction);
    w.vec3('Tangent', l.tangent);
    w.value('ConeInnerAngle', l.inner);
    w.value('ConeOuterAngle', l.outer);
    w.vec3('Extent', [l.extent, 1, 1]);
    w.ivalue('ShadowBlur', 0);
    w.close('Item');
  }
  w.close('Lights');
}

function writeModels(w, tag, level) {
  if (!level || !level.geometries.length) return;
  w.open(tag);
  w.open('Item');
  w.ivalue('RenderMask', 255);
  w.ivalue('Flags', 0);
  w.ivalue('HasSkin', 0);
  w.ivalue('BoneIndex', 0);
  w.ivalue('Unknown1', 0);
  w.open('Geometries');
  for (const g of level.geometries) {
    w.open('Item');
    w.ivalue('ShaderIndex', g.shaderIndex);
    w.vec3('BoundingBoxMin', g.bbox.min);
    w.vec3('BoundingBoxMax', g.bbox.max);
    w.open('VertexBuffer');
    w.ivalue('Flags', 0);
    w.open('Layout', { type: 'GTAV1' });
    for (const s of g.layout) w.leaf(s);
    w.close('Layout');
    w.block('Data', g.rows);
    w.close('VertexBuffer');
    w.open('IndexBuffer');
    w.block('Data', g.indexRows);
    w.close('IndexBuffer');
    w.close('Item');
  }
  w.close('Geometries');
  w.close('Item');
  w.close(tag);
}

/**
 * Build a drawable.
 * @param {Object} p
 * @param {string} p.name
 * @param {Array} p.meshes  HIGH LOD meshes: [{ positions:Float32Array (GTA, Z-up), normals, uvs, colours0?, colours1?,
 *        indices, shader:'default'|..., textureName?, textures?:{Sampler:name}, emissiveMultiplier?, alpha?, params? }]
 * @param {{med?:Array, low?:Array, vlow?:Array}} [p.lods]  lower LOD meshes (same shape)
 * @param {{high?:number, med?:number, low?:number, vlow?:number}} [p.lodDist]
 * @param {{min:number[],max:number[],center?:number[],radius?:number}} [p.bounds]  override bounding volumes
 * @param {Array<{name,width,height,mipLevels,format,usage?,usageFlags?}>} [p.embeddedTextures]  written as
 *        <ShaderGroup><TextureDictionary>; the caller writes "<name>/<texture>.dds" next to the .ydr.xml
 * @param {number[]} [p.defaultColour0=INTERIOR_COLOUR0]  used where a mesh has no colours0
 * @param {boolean} [p.flipV=true]
 * @returns {{ xml:string, bbox, sphere, shaders, textures:string[], geometryCount:number, vertexCount:number, triCount:number }}
 */
export function buildYdr(p) {
  const opts = {
    defaultColour0: p.defaultColour0 || INTERIOR_COLOUR0,
    defaultColour1: p.defaultColour1 || [0, 0, 0, 255],
    flipV: p.flipV !== false,
    maxVerts: p.maxVerts || MAX_GEOMETRY_VERTS,
  };
  const shaders = [];
  const byKey = new Map();
  const high = buildLevel(p.meshes || [], shaders, byKey, opts);
  const med = buildLevel(p.lods?.med || [], shaders, byKey, opts);
  const low = buildLevel(p.lods?.low || [], shaders, byKey, opts);
  const vlow = buildLevel(p.lods?.vlow || [], shaders, byKey, opts);
  const levels = [high, med, low, vlow];

  const bbox = p.bounds?.min && p.bounds?.max ? { min: p.bounds.min, max: p.bounds.max }
    : aabbUnion(levels.map((l) => l.bbox)) || { min: [0, 0, 0], max: [0, 0, 0] };
  let sphere;
  if (p.bounds?.center && p.bounds?.radius != null) sphere = { center: p.bounds.center, radius: p.bounds.radius };
  else sphere = boundingSphere(levels.flatMap((l) => l.positions), bbox);

  // LOD distances: 9998 = "unused" (Sollumz default). Each present level's distance is the max
  // distance at which it renders. With only a HIGH level the drawable is culled by the entity's
  // lodDist instead, so LodDistHigh stays 9998.
  const hasLevel = levels.map((l) => l.geometries.length > 0);
  const ld = p.lodDist || {};
  const onlyHigh = !hasLevel[1] && !hasLevel[2] && !hasLevel[3];
  const dist = [ld.high, ld.med, ld.low, ld.vlow].map((d, i) => (hasLevel[i] && d != null && !onlyHigh ? Number(d) : 9998));

  const w = new XmlWriter();
  w.open('Drawable');
  w.text('Name', p.name);
  w.vec3('BoundingSphereCenter', sphere.center);
  w.value('BoundingSphereRadius', sphere.radius);
  w.vec3('BoundingBoxMin', bbox.min);
  w.vec3('BoundingBoxMax', bbox.max);
  w.value('LodDistHigh', dist[0]);
  w.value('LodDistMed', dist[1]);
  w.value('LodDistLow', dist[2]);
  w.value('LodDistVlow', dist[3]);
  w.ivalue('FlagsHigh', hasLevel[0] ? 1 : 0);
  w.ivalue('FlagsMed', hasLevel[1] ? 1 : 0);
  w.ivalue('FlagsLow', hasLevel[2] ? 1 : 0);
  w.ivalue('FlagsVlow', hasLevel[3] ? 1 : 0);
  w.open('ShaderGroup');
  const emb = p.embeddedTextures || [];
  if (emb.length) {
    w.open('TextureDictionary');
    writeTextureItems(w, emb);
    w.close('TextureDictionary');
  }
  w.open('Shaders');
  for (const s of shaders) {
    w.open('Item');
    w.text('Name', s.name);
    w.text('FileName', s.fileName);
    w.ivalue('RenderBucket', s.bucket);
    w.open('Parameters');
    for (const prm of s.params) {
      if (prm.type === 'Texture') {
        if (prm.texture) {
          w.open('Item', { name: prm.name, type: 'Texture' });
          w.text('Name', prm.texture);
          w.close('Item');
        } else w.leaf('Item', { name: prm.name, type: 'Texture' });
      } else {
        w.leaf('Item', { name: prm.name, type: 'Vector', x: num(prm.v[0]), y: num(prm.v[1]), z: num(prm.v[2]), w: num(prm.v[3]) });
      }
    }
    w.close('Parameters');
    w.close('Item');
  }
  w.close('Shaders');
  w.close('ShaderGroup');
  writeModels(w, 'DrawableModelsHigh', high);
  writeModels(w, 'DrawableModelsMedium', med);
  writeModels(w, 'DrawableModelsLow', low);
  writeModels(w, 'DrawableModelsVeryLow', vlow);
  if (p.writeBounds) p.writeBounds(w); // embedded collision (custom doors)
  if (p.lights?.length) writeLights(w, p.lights);
  w.close('Drawable');

  const textures = [...new Set(shaders.flatMap((s) => s.params.filter((x) => x.type === 'Texture' && x.texture).map((x) => x.texture)))];
  const all = levels.flatMap((l) => l.geometries);
  return {
    xml: w.toString(), bbox, sphere, shaders, textures, embeddedTextures: emb.map((t) => t.name),
    geometryCount: all.length,
    vertexCount: all.reduce((n, g) => n + g.vertexCount, 0),
    triCount: all.reduce((n, g) => n + g.triCount, 0),
  };
}

/** Convenience: XML string only. */
export function buildYdrXml(p) { return buildYdr(p).xml; }
