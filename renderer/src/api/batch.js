// batch: many modelling commands in one call, for agents (MCP). One undo step, results of earlier steps can be used later.
import { toJSONSafe } from './rpc.js';

// Only commands that work on the open scene. Everything else (files, network, settings, undo, scripts, other people)
// stays a call of its own, so hiding such a tool from an agent cannot be got round through a batch.
// A new command is not allowed until it is added here.
const ALLOWED = new Set(`get_scene_info get_object get_mesh_data check_mesh find_faces raycast raycast_down
  create_primitive create_box create_mesh create_light set_light list_lights make_decal
  delete_objects duplicate_object set_transform rename_object set_visibility set_material set_props select join_objects
  apply_transforms origin_to_geometry set_shading mesh_edit boolean nudge_coplanar snap_boundary recompute_normals_region
  uv_place uv_bake vertex_color_paint add_modifier apply_modifiers list_modifiers make_lattice_cage move_modifier remove_modifier set_modifier
  material_add material_assign material_library_apply material_list material_remove material_set material_types
  collection_create collection_delete collection_list collection_move collection_set link_objects unlink_objects list_links
  car_character_line car_curve_get car_curve_set car_cut_panels car_info car_loft car_setup
  roblox_check roblox_set_accessory roblox_check_accessory roblox_set_collision roblox_set_material
  fivem_assign_rooms fivem_check_mesh fivem_create_portal fivem_create_room fivem_fix_names fivem_fix_portals fivem_generate_lod
  fivem_get_object fivem_info fivem_list_mlo fivem_make_collision fivem_make_exterior_shell fivem_raycast_down
  fivem_set_collision_material fivem_set_scene fivem_set_transform fivem_set_type fivem_validate fivem_wall_with_openings
  measure check_model mark_intended check_views lay_patch check_patch reduce_mesh edit_vertices smooth_area mirror_half view_save view_list view_delete
  get_camera set_camera frame set_mode render_view render_views`.split(/\s+/));
const EXTRA = { create_primitive: 'size radius height segments rings tube sides width depth x z subdivisions points smooth steps'.split(' ') }; // options its parameter list leaves out
const FILE = /(^|_)(path|dir|url|file)$/i;
const MAX_STEPS = 500, MAX_IMAGES = 4;
const ANSWER_MS = 90000, MAX_MS = 20 * 60000; // the caller gives up after 120 s: a longer batch goes on by itself and is asked for again
const LAST = 5; // finished batches that can still be asked for

const REF = /^\$(\w+)((?:\.\w+|\[\d*\])*)$/;
/** "$1.name", "$body.newVerts[0]", "$faces[].face" (that field of every item) → the value from an earlier step. */
function lookup(text, results) {
  const [, key, path] = text.match(REF);
  if (!results.has(key)) throw new Error(`${text}: there is no earlier step "${key}" (steps count from 1, or give a step an id)`);
  let v = results.get(key), many = false;
  for (const p of path.match(/\.\w+|\[\d*\]/g) || []) {
    if (p === '[]') { if (!Array.isArray(v)) throw new Error(`${text}: [] needs a list`); if (many) v = v.flat(); many = true; continue; }
    const k = p[0] === '.' ? p.slice(1) : +p.slice(1, -1), get = (x) => (x != null && Object.hasOwn(Object(x), k) ? x[k] : undefined);
    v = many ? v.map(get) : get(v);
    if (v === undefined || (many && v.includes(undefined))) throw new Error(`${text}: the result of step "${key}" has no ${p}`);
  }
  return structuredClone(v);
}
function fill(v, results) {
  if (typeof v === 'string') return REF.test(v) ? lookup(v, results) : v;
  if (Array.isArray(v)) return v.map((x) => fill(x, results));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, results)]));
  return v;
}

const DETAIL = new Set(['id', 'kind', 'visible', 'collection', 'position', 'rotation', 'quaternion_wxyz', 'scale', 'verts', 'tris', 'modifiers']);
const LIST = 60;
/** What an agent needs to go on: names, new vertices and faces, bounds; not what it just typed. */
function short(r) {
  if (Array.isArray(r)) return r.length > LIST ? [...r.slice(0, LIST), `… ${r.length - LIST} more (results: "full")`] : r;
  if (!r || typeof r !== 'object') return r;
  return Object.fromEntries(Object.entries(r).filter(([k]) => !('bounds' in r) || !DETAIL.has(k)).map(([k, v]) => [k, Array.isArray(v) ? short(v) : v]));
}

/** Everything that can be checked before the first step runs, so a typing mistake leaves nothing half done. */
function check(app, steps) {
  if (!Array.isArray(steps) || !steps.length) throw new Error('batch needs steps: [{tool, params}, …]');
  if (steps.length > MAX_STEPS) throw new Error(`At most ${MAX_STEPS} steps in one batch`);
  const seen = new Set();
  let images = 0;
  steps.forEach((s, i) => {
    const at = `Step ${i + 1}${s?.tool ? ` (${s.tool})` : ''}: `, c = app.commands.map.get(s?.tool);
    if (!s || typeof s !== 'object' || !s.tool) throw new Error(at + 'needs {tool, params}');
    if (!ALLOWED.has(s.tool)) throw new Error(at + (c ? 'not allowed in a batch, call it on its own' : 'no such tool'));
    if (!c) throw new Error(at + 'no such tool');
    if (s.params != null && (typeof s.params !== 'object' || Array.isArray(s.params))) throw new Error(at + 'params must be an object');
    const known = [...Object.keys(c.params || {}), ...(EXTRA[s.tool] || [])];
    for (const k of Object.keys(s.params || {})) {
      if (FILE.test(k)) throw new Error(at + `"${k}" uses a file, which a batch does not do: call ${s.tool} on its own for that`);
      if (!known.includes(k)) throw new Error(at + `unknown parameter "${k}". It has: ${known.filter((x) => !FILE.test(x)).join(', ') || 'none'}`);
    }
    if (/^render_views?$/.test(s.tool) && ++images > MAX_IMAGES) throw new Error(at + `at most ${MAX_IMAGES} picture steps in one batch`);
    const refs = (v) => { if (typeof v === 'string') { const m = v.match(REF); if (m && !seen.has(m[1])) throw new Error(at + `${v} is not an earlier step`); } else if (v && typeof v === 'object') Object.values(v).forEach(refs); };
    refs(s.params);
    seen.add(String(i + 1));
    if (s.id != null) {
      if (!/^[a-z_]\w*$/i.test(s.id) || seen.has(s.id)) throw new Error(at + `id "${s.id}" must be a new name (letters, digits, _)`);
      seen.add(s.id);
    }
  });
}

const nap = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const jobs = new Map();
let count = 0;

/** The answer: the result when it is ready in time, or how far it is. */
async function answer(job) {
  await Promise.race([job.promise, nap(ANSWER_MS)]);
  if (job.result) return job.result;
  return { ok: true, running: true, job: job.id, done: job.done, of: job.of, seconds: Math.round((performance.now() - job.t0) / 1000), next: `Still working on step ${job.done + 1} (${job.tool}). Call batch {job: "${job.id}"} to wait for it; other tools in this tab wait until it is done.` };
}

/** Run steps, or ({job}) wait for a batch that is still going. app.batchJob: the one running now. */
export async function runBatch(app, p) {
  if (p.job != null) {
    const job = jobs.get(p.job);
    if (!job) throw new Error(`No batch ${p.job}${jobs.size ? `. There are: ${[...jobs.keys()].join(', ')}` : ' in this tab'}`);
    if (p.cancel) job.cancel = true;
    return answer(job);
  }
  if (app.batchJob) throw new Error(`Batch ${app.batchJob.id} is still running`);
  const job = { id: 'b' + (++count), t0: performance.now(), done: 0, of: p.steps?.length || 0, tool: '', result: null };
  job.promise = execute(app, p, job).then((r) => { job.result = r; });
  app.batchJob = job;
  job.promise = job.promise.finally(() => { app.batchJob = null; });
  jobs.set(job.id, job);
  job.promise.catch(() => jobs.delete(job.id)); // refused before the first step
  for (const [id, j] of jobs) if (jobs.size > LAST && j !== job) jobs.delete(id);
  return answer(job);
}

async function execute(app, p, job) {
  const { steps } = p, mode = p.results || 'short';
  if (!['short', 'full', 'none'].includes(mode)) throw new Error('results: short | full | none');
  check(app, steps);
  const results = new Map(), out = [], t0 = performance.now();
  let breath = t0;
  const group = app.beginGroup();
  if (!group) throw new Error('Another batch is still running');
  let done = 0, error = null, failed = null;
  try {
    for (const [i, s] of steps.entries()) {
      failed = { step: i + 1, tool: s.tool };
      if (job.cancel) throw new Error('Cancelled');
      if (performance.now() - t0 > MAX_MS) throw new Error(`Out of time after ${MAX_MS / 60000} minutes: send the remaining steps in another batch`);
      job.tool = s.tool;
      if (performance.now() - breath > 200) { await nap(); breath = performance.now(); } // so questions about it are answered, and the app stays usable
      const r = toJSONSafe(await app.commands.run(s.tool, fill(s.params || {}, results)));
      results.set(String(i + 1), r);
      if (s.id) results.set(s.id, r);
      done++; job.done = done;
      if (mode !== 'none' || /^render_views?$/.test(s.tool)) out.push({ step: i + 1, ...(s.id && { id: s.id }), tool: s.tool, result: mode === 'full' || r?.base64 || r?.images ? r : short(r) });
    }
  } catch (e) { error = String(e?.message || e); }
  const undone = !!error && !!p.undo_on_error;
  app.endGroup(group, p.label || `Batch (${done} step${done === 1 ? '' : 's'})`, undone);
  return { ok: !error, done, of: steps.length, ...(error && { failed: { ...failed, error }, kept: undone ? 'nothing: all steps were undone' : `steps 1-${done} were kept (undo takes them back)`.replace('steps 1-0 were kept (undo takes them back)', 'nothing') }), results: out };
}

export function registerBatchCommand(app) {
  app.commands.register({
    name: 'batch',
    description: `Run many modelling tools in one call, in order, as one undo step: much faster than one call per step. steps: [{tool, params, id?}]. A param can use an earlier step's result: "$1.name" (step 1), "$body.newVerts" (the step with id "body"), "$top[].face" (that field of every item, e.g. find_faces → faces). All steps are checked first; if one fails while running, the batch stops there, keeps what was done (undo_on_error: true takes it all back) and tells which step. results: short (default) | full | none. End with render_view to get a picture back. A batch that needs more than 90 seconds goes on by itself: the answer then has running: true and a job name, and batch {job} waits for the result (cancel: true stops it). Not in a batch: files (also texture_path), import/export, downloads, settings, undo, scripts. Tools: ${[...ALLOWED].join(', ')}.`,
    params: { steps: 'object[]? {tool, params, id?}', job: 'string? wait for a batch that is still running', cancel: 'bool? with job: stop it after the current step', label: 'string? undo label', undo_on_error: 'bool?', results: 'string? short|full|none' },
    run: (a, p) => runBatch(a, p),
  });
}
