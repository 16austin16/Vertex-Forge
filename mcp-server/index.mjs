#!/usr/bin/env node
// Vertex Forge MCP server (stdio).
// Bridges MCP tool calls to the running Vertex Forge Electron app via its local
// HTTP bridge (main.js): POST http://127.0.0.1:${VF_BRIDGE_PORT||7878}/rpc  {method, params}.
// NOTE: stdout is the MCP transport — never write to it. Diagnostics go to stderr.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ensureApp } from './launch.mjs';

const PORT = parseInt(process.env.VF_BRIDGE_PORT || '7878', 10);
const BRIDGE = `http://127.0.0.1:${PORT}`;
const TIMEOUT_MS = 130_000;
// the app writes a new token at every start; only this Windows user can read it
const TOKEN_FILE = join(homedir(), '.vertex-forge', `bridge-${PORT}.token`);
const token = () => { try { return readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { return ''; } };

const log = (...a) => console.error('[vertex-forge-mcp]', ...a);

class BridgeUnreachable extends Error {}

// The tab (editor instance) the current tool call goes to: set from each tool's optional instance_id
// by the registerTool wrapper below; none = the user's own tab, as before tabs existed.
const CALL = new AsyncLocalStorage();

// ---------------------------------------------------------------- bridge
async function rpc(method, params = {}, started = false) { // started: true = don't start the app
  let res;
  try {
    // No Origin header is sent by Node's fetch; the bridge rejects requests that carry one.
    res = await fetch(`${BRIDGE}/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-VF-Token': token() },
      body: JSON.stringify({ method, params, ...(CALL.getStore()?.instance_id ? { instance_id: CALL.getStore().instance_id } : {}) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new Error(`Vertex Forge did not answer "${method}" within ${TIMEOUT_MS / 1000}s.`);
    }
    let why = err?.cause?.code || err?.message || err;
    if (err?.cause?.code === 'ECONNREFUSED' && !started) { // not running: start it without a window, then try again
      const problem = await ensureApp(PORT, log);
      if (!problem) return rpc(method, params, true);
      why = problem;
    }
    throw new BridgeUnreachable(
      `Cannot reach the Vertex Forge app at ${BRIDGE}. ${why} ` +
      `(If the app uses a different bridge port, set VF_BRIDGE_PORT for this MCP server.)`);
  }
  let body;
  const text = await res.text();
  try { body = JSON.parse(text); } catch { throw new Error(`Bridge returned non-JSON (HTTP ${res.status}): ${text.slice(0, 500)}`); }
  if (body.error) throw new Error(String(body.error));
  if (!res.ok) throw new Error(`Bridge HTTP ${res.status}: ${text.slice(0, 500)}`);
  return body.result;
}

/** Drop undefined keys so the app sees only the params the caller supplied. */
const clean = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== undefined));

const textResult = (value) => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2) }],
});
const errorResult = (err) => ({
  content: [{ type: 'text', text: err instanceof BridgeUnreachable ? err.message : `Error: ${err?.message || err}` }],
  isError: true,
});

const isImage = (r) => r && typeof r === 'object' && typeof r.base64 === 'string' && /^image\//.test(r.mimeType || '');
/** A result as MCP content: pictures anywhere in it (render_views, batch) become images, the rest compact text. */
function resultWithImages(value) {
  const images = [];
  const strip = (v) => {
    if (Array.isArray(v)) return v.map(strip);
    if (!v || typeof v !== 'object') return v;
    if (isImage(v)) { const { base64, mimeType, ...rest } = v; images.push({ type: 'image', data: base64, mimeType }); return { ...rest, picture: images.length }; }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(x)]));
  };
  const rest = strip(value);
  return { content: [...images, { type: 'text', text: JSON.stringify(rest) }] };
}
const COMPACT = new Set(['batch', 'measure', 'check_model', 'render_views', 'check_patch', 'lay_patch', 'check_views']); // long results: no line per number

async function guarded(fn) {
  try { return await fn(); } catch (err) { log(err?.message || err); return errorResult(err); }
}

function imageResult(r, label) {
  if (!r || typeof r.base64 !== 'string' || !r.base64) throw new Error('render_view returned no image data: ' + JSON.stringify(r).slice(0, 300));
  const bytes = Math.floor((r.base64.length * 3) / 4);
  const { base64, mimeType, ...rest } = r; // anything else (e.g. car_check_fit's report) goes along as JSON
  return {
    content: [
      { type: 'image', data: base64, mimeType: mimeType || 'image/png' },
      { type: 'text', text: `${label} (${mimeType || 'image/png'}, ~${Math.round(bytes / 1024)} KB)` + (Object.keys(rest).length ? '\n' + JSON.stringify(rest, null, 1) : '') },
    ],
  };
}

// ---------------------------------------------------------------- schemas
const vec3 = z.array(z.number()).length(3);
const Vec3 = (d) => vec3.describe(d);
const ObjRef = z.string().describe('Object name or id');
const ObjRefs = z.array(z.string()).describe('Object names or ids');
const SlotRef = z.union([z.number().int(), z.string()]).describe('Material slot number, or the material name');
const Color = z.string().describe('CSS hex colour, e.g. "#88aaff"');
const Scale = z.union([z.number(), vec3]).describe('Uniform number or [x,y,z]');

// ---------------------------------------------------------------- app command list
// commands.json is the app's own command list (refresh it with sync-commands.mjs). Every command in it
// becomes a tool: hand-written below where a richer schema helps, generated from it otherwise.
let APP_COMMANDS = [];
try { APP_COMMANDS = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'commands.json'), 'utf8')); }
catch (e) { log('commands.json not read, only the hand-written tools are offered:', e.message); }
const APP_BY_NAME = new Map(APP_COMMANDS.map((c) => [c.name, c]));

/** The app writes parameter types as short text ("string?", "[x,y,z]?", "number? (default 1)", "string|null").
 *  Turn one into a zod schema; anything unusual is accepted as is and checked by the app. */
function specToZod(spec) {
  const text = typeof spec === 'string' ? spec : JSON.stringify(spec);
  const head = (text.trim().match(/^(\[[^\]]*\]\]?\??|\S+)/) || [''])[0]; // '[deg x,y,z]?' is one type
  const optional = /\?/.test(head) || /\bdefault\b/i.test(text) || /^\?|^extra options/.test(text);
  const t = head.replace(/\?$/, '');
  let z0;
  if (/\|/.test(t)) z0 = z.any();
  else if (t === 'string' || t === '#hex') z0 = z.string();
  else if (t === 'number' || t === 'int') z0 = z.number();
  else if (t === 'bool') z0 = z.boolean();
  else if (t === 'string[]') z0 = z.array(z.string());
  else if (t === 'number[]' || t === 'int[]') z0 = z.array(z.number());
  else if (/^\[(deg )?[xX],[yY],[zZ]\]$|^\[r,g,b,a\]$|^\[w,x,y,z\]$|^\[[a-z]+,[a-z]+(,[a-z0-9]+)*\]$/.test(t)) z0 = z.array(z.number());
  else if (t === 'object') z0 = z.record(z.string(), z.any());
  else if (t === 'object[]') z0 = z.array(z.record(z.string(), z.any()));
  else if (t === 'array') z0 = z.array(z.any());
  else z0 = z.any();
  z0 = z0.describe(text);
  return optional ? z0.optional() : z0;
}
const shapeFromApp = (name) => Object.fromEntries(Object.entries(APP_BY_NAME.get(name)?.params || {}).map(([k, v]) => [k, specToZod(v)]));
const REGISTERED = new Set();

const server = new McpServer({ name: 'vertex-forge', version: '0.1.0' });

// Every tool (hand-written and generated) gets an optional instance_id and runs in that tab.
const InstanceId = z.string().optional().describe('Tab (editor instance) to run in, from instance_create or instance_list. Leave out for the user\'s own tab. Use your own tab so parallel agents do not share one scene.');
const NO_INSTANCE = new Set(['instance_create', 'instance_list', 'app_window', 'app_update']);
{
  const register = server.registerTool.bind(server);
  server.registerTool = (name, config, handler) => {
    if (NO_INSTANCE.has(name)) return register(name, config, handler);
    const inputSchema = { ...(config.inputSchema || {}), instance_id: InstanceId };
    return register(name, { ...config, inputSchema }, (args, extra) => {
      const { instance_id, ...rest } = args || {};
      return CALL.run({ instance_id }, () => handler(rest, extra));
    });
  };
}

const RO = { readOnlyHint: true, destructiveHint: false };

/** Register a typed tool that runs a core app command with the given params. */
function command(name, description, shape = {}, { annotations, map } = {}) {
  // parameters the app has gained since this tool was written are added from commands.json
  const extra = Object.fromEntries(Object.entries(shapeFromApp(name)).filter(([k]) => !(k in shape)));
  REGISTERED.add(name);
  server.registerTool(name, { description, inputSchema: { ...shape, ...extra }, annotations }, async (args) =>
    guarded(async () => {
      const a = args || {};
      const params = clean(map ? { ...Object.fromEntries(Object.keys(extra).map((k) => [k, a[k]])), ...map(a) } : a);
      return textResult(await rpc('run', { command: name, params }));
    }));
}

// ----- scene queries
command('get_scene_info',
  'List every object in the Vertex Forge scene with id, name, transform (position, rotation in degrees XYZ, quaternion_wxyz, scale), world bounds and vert/face/tri counts, plus mode, open file, selection, active object, camera pose and whether FiveM mode is on. Coordinates are Y-up metres. Start here.',
  {}, { annotations: RO });
command('get_object',
  'Detailed info for one object (by name or id): transform, bounds, poly counts, material, custom props and smooth flag.',
  { object: ObjRef }, { annotations: RO });
command('get_mesh_data',
  'Raw local-space mesh of an object: vertices [[x,y,z]] and faces [[i,j,k,...]] (polygons, CCW = front). Returns at most `max` vertices (default 5000) and 2*max faces; `truncated` tells you if it was cut.',
  { object: ObjRef, max: z.number().int().positive().optional().describe('Max vertices to return (default 5000)') },
  { annotations: RO });
command('check_mesh',
  'Analyse an object\'s mesh for problems (e.g. non-manifold / open edges, degenerate or duplicate faces, coplanar overlaps, flipped normals) and return a report.',
  {
    object: ObjRef,
    coplanar_tolerance: z.number().optional().describe('Distance tolerance for coplanar / overlapping-face checks (metres)'),
    max_results: z.number().int().nonnegative().optional().describe('Max issues listed per category; 0 = counts only'),
  }, { annotations: RO });

// ----- creation
command('create_primitive',
  'Add a primitive mesh. type: cube | plane | grid | cylinder | cone | sphere | torus | line, or a Roblox part: rb_block | rb_wedge | rb_cornerwedge | rb_cylinder | rb_sphere (1 × 1 × 1 stud, Roblox grey and orientation; size = studs). Shape options (all optional, metres): size (cube/plane, default 2), subdivisions (plane), width/depth/x/z (grid size and cell counts), radius/height/segments (cylinder, cone, sphere, torus), rings (sphere), tube/sides (torus), points (line: [[x,y,z],...], not exported; for the skin or curve modifier). Without position the shape is placed in front of the camera with its corner on the grid. Returns the new object info.',
  {
    type: z.enum(['cube', 'plane', 'grid', 'cylinder', 'cone', 'sphere', 'torus', 'line', 'rb_block', 'rb_wedge', 'rb_cornerwedge', 'rb_cylinder', 'rb_sphere']),
    points: z.array(vec3).optional().describe('line: [[x,y,z],...] points'),
    name: z.string().optional(),
    position: Vec3('[x,y,z] world position (default origin)').optional(),
    rotation: Vec3('[x,y,z] Euler rotation in degrees').optional(),
    scale: Scale.optional(),
    color: Color.optional(),
    size: z.number().optional(), subdivisions: z.number().int().optional(),
    width: z.number().optional(), depth: z.number().optional(),
    x: z.number().int().optional().describe('grid: cells along X'), z: z.number().int().optional().describe('grid: cells along Z'),
    radius: z.number().optional(), height: z.number().optional(),
    segments: z.number().int().optional(), rings: z.number().int().optional(),
    tube: z.number().optional(), sides: z.number().int().optional(),
  });
command('create_box',
  'Add an axis-aligned box spanning world-space min/max corners (Y-up metres). The object origin is placed at the box centre. Handy for walls, floors, blocks.',
  { min: Vec3('[x,y,z] minimum corner'), max: Vec3('[x,y,z] maximum corner'), name: z.string().optional(), color: Color.optional() });
command('create_mesh',
  'Create a mesh object from raw vertices [[x,y,z],...] and polygon faces [[i,j,k(,l...)],...] (counter-clockwise winding = front face). Optional per-face corner uvs [[[u,v],...],...].',
  {
    name: z.string(),
    vertices: z.array(z.array(z.number()).min(3)).describe('[[x,y,z], ...] local-space vertex positions'),
    faces: z.array(z.array(z.number().int()).min(3)).describe('[[i,j,k,...], ...] vertex indices per face, CCW = front'),
    uvs: z.array(z.array(z.array(z.number()).length(2)).nullable()).optional().describe('Per-face corner UVs, same shape as faces'),
    position: Vec3('[x,y,z] object position').optional(),
    rotation: Vec3('[x,y,z] rotation in degrees').optional(),
    scale: Scale.optional(),
    smooth: z.boolean().optional().describe('Smooth shading'),
    color: Color.optional(),
    props: z.record(z.string(), z.any()).optional().describe('Custom properties bag'),
  });

// ----- object edits
command('delete_objects', 'Delete objects by name or id.', { objects: ObjRefs }, { annotations: { destructiveHint: true } });
command('duplicate_object', 'Duplicate an object, optionally renaming it and giving it a new transform.', {
  object: ObjRef, name: z.string().optional(),
  position: Vec3('[x,y,z]').optional(), rotation: Vec3('[x,y,z] degrees').optional(),
  quaternion_wxyz: z.array(z.number()).length(4).optional(), scale: Scale.optional(),
});
command('set_transform',
  'Set an object\'s position, rotation (degrees XYZ Euler) or quaternion_wxyz (takes precedence over rotation), and/or scale. Omitted fields are unchanged.',
  {
    object: ObjRef,
    position: Vec3('[x,y,z] metres').optional(),
    rotation: Vec3('[x,y,z] degrees').optional(),
    quaternion_wxyz: z.array(z.number()).length(4).optional().describe('[w,x,y,z]'),
    scale: Scale.optional(),
  });
command('rename_object', 'Rename an object.', { object: ObjRef, name: z.string() });
command('set_visibility', 'Show or hide objects.', { objects: ObjRefs, visible: z.boolean() });
command('set_material',
  'Set material properties on one or more objects: color, roughness (0-1), metalness (0-1), opacity (0-1), double_sided, material name, texture_path (local image file, embedded into the project).',
  {
    object: z.union([z.string(), z.array(z.string())]).describe('Object name/id or list of them'),
    color: Color.optional(), roughness: z.number().min(0).max(1).optional(), metalness: z.number().min(0).max(1).optional(),
    opacity: z.number().min(0).max(1).optional(), double_sided: z.boolean().optional(), name: z.string().optional(),
    texture_path: z.string().optional().describe('Absolute path to a png/jpg texture'),
  });
command('set_props',
  'Merge custom key/values into an object\'s props bag (used by extensions such as FiveM mode; exported as glTF extras).',
  { object: ObjRef, props: z.record(z.string(), z.any()) });
command('select', 'Select objects. mode: replace (default) | add | remove | toggle. An empty list with replace clears the selection.', {
  objects: ObjRefs, mode: z.enum(['replace', 'add', 'remove', 'toggle']).optional(),
});
command('join_objects', 'Merge several objects into a single mesh object (into `target`, or the first listed).', {
  objects: ObjRefs, target: ObjRef.optional(),
});
command('apply_transforms', 'Bake position/rotation/scale into the mesh vertices (object transform becomes identity).', { objects: ObjRefs });
command('origin_to_geometry', 'Move object origins to the geometry centre or bottom-centre.', {
  objects: ObjRefs, where: z.enum(['center', 'bottom']).optional().describe('default center'),
});
command('set_shading', 'Flat or smooth shading, with optional auto-smooth angle in degrees.', {
  object: ObjRef, smooth: z.boolean(), angle: z.number().optional().describe('Auto-smooth angle (degrees)'),
});

// ----- mesh editing
command('mesh_edit',
  'Structured mesh operation on face/vertex indices (no edit mode needed). op: extrude(faces, distance) | inset(faces, amount) | delete_faces(faces) | delete_verts(verts) | subdivide(faces? — all if omitted) | flip(faces? — all if omitted) | recalc_normals | merge_by_distance(distance, verts?) | fill(verts — creates a face) | merge(verts) | translate(verts, offset) | merge_faces(faces — dissolve connected faces into one n-gon) | triangulate(faces? — all if omitted) | separate(faces → new object) | loop_cut(edges: [[a,b]] one edge, amount 0..1 — cuts the ring of quads through it) | extrude_edges(edges, offset — pulls edges out into new faces, local offset) | slice(point, normal, faces? — splits faces along a world-space plane). Use find_faces / get_mesh_data to get indices. Indices may change after topology edits.',
  {
    object: ObjRef,
    op: z.enum(['extrude', 'inset', 'delete_faces', 'delete_verts', 'subdivide', 'flip', 'recalc_normals', 'merge_by_distance', 'fill', 'merge', 'translate', 'merge_faces', 'triangulate', 'separate', 'loop_cut', 'extrude_edges', 'slice']),
    edges: z.array(z.array(z.number().int()).length(2)).optional().describe('loop_cut / extrude_edges: [[a,b],...] vertex index pairs'),
    point: Vec3('slice: a world point on the cutting plane (Y-up)').optional(),
    normal: Vec3('slice: the cutting plane normal').optional(),
    faces: z.array(z.number().int()).optional(),
    verts: z.array(z.number().int()).optional(),
    distance: z.number().optional().describe('extrude distance (default 1) / merge distance (default 0.0001)'),
    amount: z.number().optional().describe('inset amount (default 0.2)'),
    force: z.boolean().optional().describe('merge_faces: allow merging faces that are not flat'),
    max_angle: z.number().optional().describe('merge_faces: max normal deviation in degrees (default 5)'),
    offset: Vec3('[x,y,z] local-space offset for translate').optional(),
  });
command('find_faces',
  'Find faces of an object by world-space facing direction and/or face-centre height. Returns [{face, center, normal}] (max 2000). e.g. normal [0,1,0] = top faces.',
  {
    object: ObjRef,
    normal: Vec3('[x,y,z] wanted world normal').optional(),
    tolerance_deg: z.number().optional().describe('Angle tolerance (default 10)'),
    above_y: z.number().optional(), below_y: z.number().optional(),
  }, { annotations: RO });

// ----- spatial queries
command('raycast', 'Cast a world-space ray against visible objects. Returns the first hit: object, point, y, distance, normal, face index (or {hit:false}).', {
  origin: Vec3('[x,y,z] ray origin'), direction: Vec3('[x,y,z] direction (normalised for you)'),
  ignore: ObjRefs.optional(),
}, { annotations: RO });
command('raycast_down', 'Drop a ray straight down at (x, z) from from_y (default 1000). Returns surface height y and the hit object — use it to place things on the ground.', {
  x: z.number(), z: z.number(), from_y: z.number().optional(), ignore: ObjRefs.optional(),
}, { annotations: RO });

// ----- camera & images
command('get_camera', 'Viewport camera pose: position, yaw/pitch (degrees), forward vector, fly speed.', {}, { annotations: RO });
command('set_camera', 'Place the viewport camera: position and a look-at target, or yaw/pitch in degrees. speed sets fly speed (m/s).', {
  position: Vec3('[x,y,z]').optional(), target: Vec3('[x,y,z] point to look at').optional(),
  yaw: z.number().optional(), pitch: z.number().optional(), speed: z.number().positive().optional(),
});
command('frame', 'Frame objects in the viewport (defaults to the selection, or the whole scene).', { objects: ObjRefs.optional() });

const renderShape = {
  position: Vec3('[x,y,z] temporary camera position').optional(),
  target: Vec3('[x,y,z] temporary look-at target').optional(),
  hide_except: ObjRefs.optional().describe('Only these objects are visible in the render'),
  width: z.number().int().positive().optional(), height: z.number().int().positive().optional(),
  show_grid: z.boolean().optional(), hide_overlays: z.boolean().optional().describe('Hide gizmo and overlays'),
};
server.registerTool('render_view', {
  description: 'Render the viewport to a PNG image and return it. Optional temporary camera position+target, hide_except (isolate objects), width/height, show_grid, hide_overlays. Camera and visibility are restored afterwards.',
  inputSchema: renderShape, annotations: RO,
}, async (args) => guarded(async () => imageResult(await rpc('run', { command: 'render_view', params: clean(args) }), 'Rendered viewport')));

server.registerTool('screenshot', {
  description: 'Quick look: capture the viewport exactly as the camera currently sees it (overlays hidden by default) and return it as an image. Use render_view for custom camera angles or isolation.',
  inputSchema: {
    width: z.number().int().positive().optional(), height: z.number().int().positive().optional(),
    hide_overlays: z.boolean().optional().describe('default true'),
  },
  annotations: RO,
}, async (args) => guarded(async () => {
  const p = clean({ hide_overlays: true, ...clean(args) });
  return imageResult(await rpc('run', { command: 'render_view', params: p }), 'Viewport screenshot');
}));

// ----- files
command('export',
  'Export to a file (always triangulated + optimised: weld, remove degenerate/duplicate faces, vertex-cache order). format: obj | glb | gltf | stl | ply (defaults to the path extension). up_axis Y|Z (OBJ/STL/PLY). origin: world point mapped to 0,0,0. preset roblox = Roblox Studio export.',
  {
    path: z.string().describe('Absolute output file path'),
    format: z.enum(['obj', 'glb', 'gltf', 'stl', 'ply']).optional(),
    objects: ObjRefs.optional(), selected_only: z.boolean().optional(),
    up_axis: z.enum(['Y', 'Z']).optional(), apply_transforms: z.boolean().optional(),
    origin: Vec3('[x,y,z]').optional(), weld_distance: z.number().optional(), scale: z.number().optional(),
    preset: z.enum(['roblox']).optional().describe('roblox: Roblox Studio (studs, Y up, .glb or .obj, meshes split at 20,000 triangles, textures at most 1024 px, tints baked into colour textures, opaque textures as JPEG, warning over 20 MB); other parameters override it'),
    split_tris: z.number().int().optional().describe('Split meshes over this many triangles into parts (0 = never)'),
    surface_maps: z.boolean().optional().describe('Roblox: also write SurfaceAppearance PNGs (color, normal, roughness, metalness) per material (default off; the .glb already holds them)'),
    flip_normal_green: z.boolean().optional().describe('Invert the green channel of those normal maps (if bumps look like dents)'),
    own_folder: z.boolean().optional().describe('roblox preset: put the model in a new folder named after it inside the given folder, textures in its textures subfolder (default on; false = write to path as given)'),
    max_texture_size: z.number().int().optional().describe('Shrink textures to at most this many px on the longest side (roblox default 1024; 512 gives much smaller files)'),
    jpeg_textures: z.boolean().optional().describe('Store opaque textures as JPEG; see-through ones stay PNG (roblox default on)'),
  });
command('import', 'Import a model file (obj, glb, gltf, fbx, stl, ply), GTA model XML (.ydr/.yft/.ydd .xml) or a GTA map (.ymap.xml). up_axis is the SOURCE file\'s up axis (Z for Blender / GTA OBJ exports; default Y).', {
  path: z.string().describe('Absolute file path'), up_axis: z.enum(['Y', 'Z']).optional(), scale: z.number().optional(),
  world_coords: z.boolean().optional().describe('Import at GTA world coordinates (default: file coordinates). false: drop where the camera aims'),
  gta_position: Vec3('[X,Y,Z] GTA world point for the model origin (Z up)').optional(), heading: z.number().optional().describe('degrees about Z'),
  radius: z.number().optional().describe('ymap: only objects within this many metres of the camera'), max: z.number().int().optional().describe('ymap: max objects (default 150)'),
});
command('save_project', 'Save the scene as a .vforge project (path optional if already saved).', { path: z.string().optional() });

// ----- GTA V game models
command('gta_prop_import', 'Import a vanilla GTA V prop (archetype name, e.g. prop_chair_01a) from the linked game as an editable mesh with its textures. Needs the GTA V folder linked and converter 1.2+.', {
  name: z.string(), position: Vec3('[x,y,z] world point (Y-up)').optional(),
  gta_position: Vec3('[X,Y,Z] GTA world coordinates (Z up)').optional(), heading: z.number().optional().describe('degrees about Z'),
});

command('gta_locate', "Find where GTA V's map files place a model (archetype name): GTA position, rotation, scale and ymap. The first call indexes the whole map (minutes), then it's cached.", { name: z.string() });
command('gta_place_at_map_location', 'Move an imported GTA model to where the game map places it (nearest placement to the camera, or the given index from gta_locate sorted by distance).', {
  object: z.string(), name: z.string().optional(), index: z.number().int().optional(),
});

// ----- material library
command('material_library_list', 'List library materials: built-in presets (wall, glass, grime…) and saved materials (shared by all projects).', {
  search: z.string().optional(),
});
command('material_library_save', "Save an object's material slot to the material library (with a rendered preview).", {
  object: z.string(), slot: SlotRef.optional(), name: z.string().optional(), category: z.string().optional(),
});
command('material_library_apply', 'Apply a library material (saved name/id or preset key like "ext_wall") to an object: to faces (indices) as a new or reused slot, or replacing a slot.', {
  material: z.string(), object: z.string(), slot: SlotRef.optional(), faces: z.array(z.number().int()).optional(),
});

// ----- collections (outliner folders)
command('collection_list', 'List collections (outliner folders) with parent, visibility and their objects.', {});
command('collection_create', 'Create a collection, optionally inside a parent, and optionally move objects into it.', {
  name: z.string(), parent: z.string().optional(), objects: z.array(z.string()).optional(),
});
command('collection_move', 'Move objects into a collection (name or id). Omit collection to move them to the scene root.', {
  objects: z.array(z.string()).min(1), collection: z.string().optional(),
});
command('collection_set', 'Rename, show/hide or re-parent a collection.', {
  collection: z.string(), name: z.string().optional(), visible: z.boolean().optional(), parent: z.string().nullable().optional(),
});
command('collection_delete', 'Delete a collection; objects move to its parent unless delete_objects is true.', {
  collection: z.string(), delete_objects: z.boolean().optional(),
});

// ----- asset library (reusable meshes shared by every project)
command('library_list', 'List assets in the mesh library (shared across projects): name, category, tags, tris, size.', {
  search: z.string().optional().describe('Filter by name or tag'), category: z.string().optional(),
});
command('library_save', 'Save objects to the library as one reusable asset (stored relative to their bottom-centre, with a thumbnail).', {
  objects: z.array(z.string()).min(1), name: z.string(), category: z.string().optional().describe('default "General"'),
  tags: z.array(z.string()).optional(), overwrite: z.boolean().optional().describe('Replace an existing asset with the same name'),
});
command('library_insert', 'Insert a library asset into the scene. position = world point (Y-up) where its bottom-centre lands; default = where the camera aims.', {
  asset: z.string().describe('Asset name or id'), position: Vec3('[x,y,z] world point (Y-up)').optional(),
});
command('library_delete', 'Delete an asset from the library folder.', { asset: z.string() });
command('nudge_coplanar', 'Fix z-fighting: move the smaller face of each coplanar overlapping pair out along its normal.', {
  object: z.string(), distance: z.number().optional().describe('metres, default 0.002'), against_scene: z.boolean().optional(),
});
command('open_project', 'Open a .vforge project file.', { path: z.string() }, { annotations: { destructiveHint: true } });
command('new_scene', 'Clear the scene WITHOUT a save prompt. with_cube adds the default cube.', { with_cube: z.boolean().optional() },
  { annotations: { destructiveHint: true } });

// ----- app state
command('undo', 'Undo the last change.');
command('redo', 'Redo the last undone change.');
command('get_settings', 'All app settings (flySpeed, gridSize, fivemMode, exportUpAxis, ...).', {}, { annotations: RO });
command('set_setting', 'Change an app setting, e.g. key "fivemMode" value true, "flySpeed", "exportUpAxis", "gridSize". Returns all settings.', {
  key: z.string(), value: z.any().describe('New value (JSON)'),
});
command('set_mode', 'Switch mode: object | edit (edit mode on the given or active object).', {
  mode: z.enum(['object', 'edit']), object: ObjRef.optional(),
});

// ---------------------------------------------------------------- generated
// every other app command, typed from its own parameter list
for (const n of ['render_view', 'screenshot', 'list_commands', 'run_command', 'execute_js', 'instance_create', 'instance_list', 'instance_close', 'instance_show', 'app_window', 'app_update']) REGISTERED.add(n);
for (const c of APP_COMMANDS) {
  if (REGISTERED.has(c.name)) continue;
  REGISTERED.add(c.name);
  const ro = /^(get|list|find|check)_|_(list|status|info|search|check|types)$|^raycast|^measure$/.test(c.name);
  const desc = (c.description || c.name) + (c.extension ? ` (Needs ${c.extension === 'fivem' ? 'FiveM' : c.extension} mode on: set_setting ${c.extension}Mode true.)` : '');
  server.registerTool(c.name, { description: desc, inputSchema: shapeFromApp(c.name), annotations: ro ? RO : undefined }, async (args) => guarded(async () => {
    const r = await rpc('run', { command: c.name, params: clean(args) });
    if (COMPACT.has(c.name)) { const out = resultWithImages(r); if (c.name === 'batch' && r?.ok === false) out.isError = true; return out; }
    if (isImage(r)) return imageResult(r, `${c.name} image`);
    return textResult(r);
  }));
}

// ---------------------------------------------------------------- tabs (editor instances)
server.registerTool('instance_create', {
  description: 'Open a new tab in Vertex Forge: a separate copy of the editor with its own empty scene, undo, camera and project, so several agents can build in parallel without touching each other or the user\'s scene. Returns {instance_id}; pass it as instance_id to every other tool. The tab opens in the background (the user can click it to watch) unless show is true. Close it with instance_close when done.',
  inputSchema: { name: z.string().optional().describe('Tab name shown to the user, e.g. "Car body"'), show: z.boolean().optional().describe('Bring the tab to the front (default false: do not take the user\'s view)') },
}, async (args) => guarded(async () => textResult(await rpc('instance_create', clean(args)))));
server.registerTool('instance_list', {
  description: 'List the open tabs (editor instances): instance_id, name, default (the user\'s own tab), active (shown now), busy (a call is running), file (open project), dirty (unsaved changes).',
  inputSchema: {}, annotations: RO,
}, async () => guarded(async () => textResult(await rpc('instance_list', {}))));
server.registerTool('instance_close', {
  description: 'Close a tab opened with instance_create (the user\'s own tab cannot be closed). If it has unsaved changes the user is asked first; save it with save_project before closing to avoid that.',
  inputSchema: {}, annotations: { destructiveHint: true },
}, async (_args) => guarded(async () => {
  const id = CALL.getStore()?.instance_id;
  if (!id) throw new Error('instance_id is required');
  return textResult(await CALL.run({}, () => rpc('instance_close', { instance_id: id })));
}));
server.registerTool('instance_show', {
  description: 'Bring a tab to the front so the user sees it (only when the user asked to watch it: it changes what they are looking at).',
  inputSchema: {},
}, async () => guarded(async () => {
  const id = CALL.getStore()?.instance_id;
  if (!id) throw new Error('instance_id is required');
  return textResult(await CALL.run({}, () => rpc('instance_show', { instance_id: id })));
}));

server.registerTool('app_window', {
  description: 'Vertex Forge can run in the background without a window (it starts that way by itself when a tool is called and it is not open). Without show: tells whether the window is visible. show true opens the window for the user, show false hides it into the tray: only when the user asked for it. All tools, screenshots included, work without a window.',
  inputSchema: { show: z.boolean().optional().describe('true = open the window, false = hide it; leave out to only ask') },
}, async ({ show }) => guarded(async () => textResult(await rpc('app_window', clean({ show })))));

const serverStart = Date.now() - process.uptime() * 1000;
/** This server's own files were replaced after it started. */
const serverOld = () => ['index.mjs', 'launch.mjs', 'commands.json'].some((f) => { try { return statSync(new URL(f, import.meta.url)).mtimeMs > serverStart; } catch { return false; } });
server.registerTool('app_update', {
  description: 'Is a newer Vertex Forge out? Never installs anything. Answers {version (installed), update: {version, name, page, size, notes, skipped} or null, can_install, downloaded, restart_needed (its files were replaced, but the running app still uses the old ones), mcp_restart_needed (the same for this MCP server), checked_at, check_automatically, running, window_visible, agents_active (tabs used in the last 5 minutes)}. Vertex Forge looks by itself every 4 hours while it runs. Does not start the app: while it is closed, the answer is what it last knew (running: false). open true shows the user the update window (starting the app if needed), where they choose to install: only when the user asked for it, because installing restarts Vertex Forge.',
  inputSchema: { check: z.boolean().optional().describe('look on GitHub now (at most every 5 minutes; only while the app runs)'), open: z.boolean().optional().describe('open the update window for the user') },
  annotations: { readOnlyHint: false, destructiveHint: false },
}, async ({ check, open }) => guarded(async () => {
  try { return textResult({ ...(await rpc('app_update', clean({ check, open }), open !== true)), mcp_restart_needed: serverOld() }); } catch (e) {
    if (!(e instanceof BridgeUnreachable) || open) throw e;
    let last = null;
    try { last = JSON.parse(readFileSync(join(homedir(), '.vertex-forge', `update-${PORT}.json`), 'utf8')); } catch {}
    return textResult({ version: null, update: null, checked_at: null, ...last, running: false, mcp_restart_needed: serverOld() });
  }
}));

// ---------------------------------------------------------------- generic
server.registerTool('list_commands', {
  description: 'List every command the app currently exposes (core + extensions such as FiveM mode, prefixed fivem_), with descriptions and params. Use with run_command.',
  inputSchema: {}, annotations: RO,
}, async () => guarded(async () => textResult(await rpc('list_commands', {}))));

server.registerTool('run_command', {
  description: 'Run any app command by name (e.g. extension commands like fivem_*) with a params object. See list_commands for names and params.',
  inputSchema: { command: z.string(), params: z.record(z.string(), z.any()).optional() },
}, async ({ command: name, params }) => guarded(async () => {
  const r = await rpc('run', { command: name, params: params || {} });
  if (COMPACT.has(name)) return resultWithImages(r);
  if (isImage(r)) return imageResult(r, `${name} image`);
  return textResult(r);
}));

server.registerTool('execute_js', {
  description: 'Escape hatch: run an async JavaScript function body inside the app renderer with `app`, `THREE` and `log` in scope. `return` a JSON-able value. Returns {value, logs}. Call app.commit("label") after scene changes to make them undoable.',
  inputSchema: { code: z.string() },
}, async ({ code }) => guarded(async () => textResult(await rpc('execute_js', { code }))));

// ---------------------------------------------------------------- start
const transport = new StdioServerTransport();
await server.connect(transport);
log(`ready (bridge ${BRIDGE})`);
