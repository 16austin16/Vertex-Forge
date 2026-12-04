// FiveM properties panel + dialogs (plain DOM, app stylesheet classes).
import { finalMesh } from '../core/modifiers.js';
import { lightSection, isLight } from './lights.js';
import { portalCorners, polygonNormal } from './geometry.js';
import { canShowModels } from './realModels.js';
import { DEFAULT_ROOM_TIMECYCLE, RECOMMENDED_TIMECYCLES, ROOM_TIMECYCLES } from './timecycles.js';
import { getFivem, setFivem, sceneData, FIVEM_TYPES, SHADER_PRESETS, COLLISION_MATERIALS, ENTITY_FLAGS, LOD_LEVELS, BUDGETS, fivemType, isExteriorRoom } from './model.js';
import { objectPosGta, objectQuatGta, quatToHeading, toGta } from './coords.js';
import { rooms, portalInfo, worldBoxGta, roomAt } from './mlo.js';
import { objectIssues, validate } from './validate.js';
import { doorOf, previewDoor, DOOR_KINDS, DOOR_MATERIALS } from './doors.js';

// ───────── tiny DOM helpers ─────────
export function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else if (k === 'checked') e.checked = !!v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}
const section = (title, ...kids) => h('div', { class: 'vf-section' }, h('h4', {}, title), ...kids);
const row = (label, ctl) => h('div', { class: 'vf-row' }, h('label', {}, label), ctl);
const btn = (label, fn, cls = '') => h('button', { class: 'vf-btn' + (cls ? ' ' + cls : ''), onclick: fn }, label);
const btns = (...b) => h('div', { class: 'vf-btns' }, ...b);
const hint = (t) => h('div', { class: 'vf-hint' }, t);
function select(options, value, onChange) {
  const s = h('select', { class: 'vf-select' }, ...options.map((o) => {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    const opt = h('option', { value: v }, l);
    if (v === value) opt.selected = true;
    return opt;
  }));
  s.addEventListener('change', () => onChange(s.value));
  return s;
}
function input(value, onChange, type = 'text', attrs = {}) {
  const i = h('input', { class: 'vf-input', type, value: value ?? '', ...attrs });
  i.addEventListener('change', () => onChange(type === 'number' ? (i.value === '' ? null : +i.value) : i.value));
  i.addEventListener('keydown', (e) => e.stopPropagation());
  return i;
}
let timecycleList = null;
/** Every timecycle to pick from: Rockstar's recommended ones first, then the others rooms use. */
function timecycles() {
  if (!timecycleList) {
    const known = new Set(RECOMMENDED_TIMECYCLES.map(([n]) => n));
    timecycleList = [...RECOMMENDED_TIMECYCLES.map(([n, d]) => [n, d]),
      ...ROOM_TIMECYCLES.filter(([n]) => !known.has(n)).map(([n, c]) => [n, `used by ${c} GTA room${c > 1 ? 's' : ''}`])];
  }
  return timecycleList;
}
/**
 * Text box with the game's interior timecycles to pick from (any name can be typed). Its own list, not a <datalist>:
 * the browser's list of several hundred names could not be scrolled.
 */
function timecycleInput(value, placeholder, onChange) {
  const i = input(value, (v) => onChange(String(v).trim()), 'text', { placeholder, spellcheck: 'false', autocomplete: 'off' });
  let pop = null, items = [], active = -1;
  const close = () => { pop?.remove(); pop = null; active = -1; };
  const pick = (n) => { i.value = n; close(); i.dispatchEvent(new Event('change')); i.blur(); };
  const mark = (k) => {
    items[active]?.classList.remove('active');
    active = Math.max(0, Math.min(items.length - 1, k));
    items[active]?.classList.add('active');
    items[active]?.scrollIntoView({ block: 'nearest' });
  };
  const open = (all) => {
    close();
    const q = all ? '' : i.value.trim().toLowerCase();
    const list = timecycles().filter(([n, d]) => !q || n.toLowerCase().includes(q) || d.toLowerCase().includes(q));
    if (!list.length) return;
    const r = i.getBoundingClientRect(), below = window.innerHeight - r.bottom - 8, above = r.top - 8;
    const up = below < 200 && above > below;
    pop = h('div', { class: 'vf-tc-pop' });
    const w = Math.min(Math.max(r.width, 300), window.innerWidth - 8); // kept inside the window
    Object.assign(pop.style, { left: Math.max(4, Math.min(r.left, window.innerWidth - w - 4)) + 'px', width: w + 'px', maxHeight: Math.min(320, up ? above : below) + 'px', [up ? 'bottom' : 'top']: (up ? window.innerHeight - r.top + 2 : r.bottom + 2) + 'px' });
    items = list.map(([n, d]) => {
      const it = h('div', { class: 'vf-tc-item' + (n === i.value ? ' current' : '') }, h('span', { class: 'n' }, n), h('span', { class: 'd' }, d));
      it.addEventListener('mousedown', (e) => { e.preventDefault(); pick(n); }); // before the box loses focus
      return it;
    });
    pop.append(...items);
    document.body.append(pop);
    const cur = items.findIndex((it) => it.classList.contains('current'));
    if (cur >= 0) items[cur].scrollIntoView({ block: 'center' });
  };
  i.addEventListener('focus', () => { i.select(); open(true); });
  i.addEventListener('input', () => open(false));
  i.addEventListener('blur', () => setTimeout(close, 0));
  i.addEventListener('keydown', (e) => {
    if (!pop && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { open(true); return; }
    if (!pop) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); mark(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); mark(active - 1); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(items[active].firstChild.textContent); }
    else if (e.key === 'Escape') close();
  });
  return i;
}
function vecInput(v, onChange, step = 0.1) {
  const wrap = h('div', { class: 'vf-vec' });
  const ins = ['x', 'y', 'z'].map((c, k) => {
    const i = h('input', { class: c, type: 'number', step, value: +(+v[k]).toFixed(4) });
    i.addEventListener('change', () => onChange(ins.map((x) => +x.value || 0)));
    i.addEventListener('keydown', (e) => e.stopPropagation());
    return i;
  });
  wrap.append(...ins);
  return wrap;
}
const fmt = (v) => v.map((x) => (+x).toFixed(3)).join(', ');

/** Run a command, toast errors / warnings; returns the result or null. */
export async function run(app, name, params = {}, okMsg = null) {
  try {
    const r = await app.commands.run(name, params);
    const warn = r?.warning || (Array.isArray(r) ? r.map((x) => x?.warning).filter(Boolean).join('; ') : null);
    if (warn) app.toast(warn, 'warn', 6000);
    else if (okMsg) app.toast(typeof okMsg === 'function' ? okMsg(r) : okMsg, 'ok');
    return r;
  } catch (e) {
    app.toast(String(e.message || e), 'error', 6000);
    return null;
  }
}

const BADGE = { light: 'LIGHT', room: 'ROOM', portal: 'PORTAL', collision: 'COL', entity: 'ENT', lod: 'LOD', exterior: 'EXT', exterior_col: 'EXT COL' };
export const badgeFor = (obj) => BADGE[getFivem(obj)?.type] || null;

// ───────── panel ─────────
export function renderPanel(app, el) {
  const o = app.sm.active;
  const sel = app.sm.selection;
  if (o && isLight(o)) el.append(lightPanel(app, o));
  else if (o) el.append(objectSection(app, o, sel));
  else el.append(section('Object', hint('Select an object to tag it as drawable, collision, room, portal, entity or LOD.')));
  el.append(toolsSection(app, sel));
  el.append(sceneSection(app));
  el.append(validationSection(app));
}

function lightPanel(app, o) {
  const s = lightSection(app, o, { h, section, row }), f = getFivem(o);
  s.append(tippedRow('The room it belongs to. Automatic uses the room it is in.', 'Room', select([['', '(automatic)'], ...rooms(app).map((r) => r.name)], f.room || '', (v) => run(app, 'fivem_set_type', { objects: app.sm.selection.filter(isLight).map((x) => x.name), room: v || null }))));
  for (const i of objectIssues(app, o)) s.append(hint('⚠ ' + i.message));
  return s;
}

function objectSection(app, o, sel) {
  const f = getFivem(o) || {};
  const type = fivemType(o);
  const names = sel.map((x) => x.name);
  const setType = (patch) => run(app, 'fivem_set_type', { objects: names, ...patch });
  const tris = finalMesh(o).triangleCount();
  const s = section(`FiveM — ${o.name}${sel.length > 1 ? ` (+${sel.length - 1})` : ''}`);
  const typeOpts = [['', getFivem(o) ? '(clear)' : '(untagged)'], ...FIVEM_TYPES];
  s.append(row('Type', select(typeOpts, getFivem(o) ? type : '', (v) => (v ? setType({ type: v }) : run(app, 'fivem_clear', { objects: names })))));
  const roomNames = rooms(app).map((r) => r.name);
  const roomSel = () => row('Room', select([['', '(none / auto)'], ...roomNames], f.room || '', (v) => setType({ room: v || null })));

  if (type === 'exterior') {
    s.append(hint('Exterior shell: rendered from outside the building (interior rooms only draw through portals). Exported to its own ytyp/ymap, placed with the MLO origin and heading.'));
    s.append(row('Shader', select(Object.keys(SHADER_PRESETS), f.shader || 'default', (v) => setType({ shader: v }))));
    s.append(row('LOD dist', input(f.lodDist ?? '', (v) => setType({ lod_dist: v }), 'number', { step: 5, placeholder: 'auto' })));
    s.append(budgetRow(tris, BUDGETS.drawableTris));
  } else if (type === 'drawable' || type === 'lod') {
    s.append(row('Shader', select(Object.keys(SHADER_PRESETS), f.shader || 'default', (v) => setType({ shader: v }))));
    if (f.shader === 'emissivenight') s.append(row('Emissive ×', input(f.emissiveMultiplier ?? 1, (v) => setType({ emissive_multiplier: v }), 'number', { step: 0.1 })));
    if (f.shader) s.append(hint(SHADER_PRESETS[f.shader]?.description || ''));
    s.append(roomSel());
    s.append(row('LOD dist', input(f.lodDist ?? '', (v) => setType({ lod_dist: v }), 'number', { step: 5, placeholder: 'auto' })));
    if (type === 'drawable') {
      const d = doorOf(o), setDoor = (patch) => run(app, 'fivem_door', { objects: names, kind: d?.kind || 'hinged', ...patch });
      s.append(tippedRow('Make this object a door that opens in game, like the game\'s own doors. It is exported as its own model with a box collision inside and the turning point GTA needs, worked out for you. Model it closed, in the doorway, as wide as it is (along its X when not rotated). Leave the doorway out of the room collision.', 'Door',
        select([['', 'No'], ...Object.entries(DOOR_KINDS).map(([k, v]) => [k, v.label])], d?.kind || '', (v) => run(app, 'fivem_door', { objects: names, kind: v || 'none' }))));
      if (d) {
        if (d.kind === 'hinged' || d.kind === 'sliding') s.append(tippedRow(d.kind === 'hinged' ? 'The edge with the hinges, seen from the front of the object. Preview shows how it opens.' : 'Which edge it is placed from. Preview shows which way it slides; switch if it is the wrong way.', d.kind === 'hinged' ? 'Hinge' : 'Side',
          select([['left', 'Left'], ['right', 'Right']], d.hinge, (v) => setDoor({ hinge: v }))));
        s.append(tippedRow('What the door is made of for the game: sound and bullet holes when hit.', 'Collision', select(DOOR_MATERIALS, d.material, (v) => setDoor({ material: v }))));
        s.append(btns(tipped('Shows how the door opens in game (nothing is changed).', btn('Preview', () => previewDoor(app, o)))));
        s.append(hint('Exported with archetype flags 604110848, special attribute ' + DOOR_KINDS[d.kind].special + ' and entity flags 0, like the game\'s own doors. Locking and auto-opening are done by door-lock scripts on your server.'));
      }
    }
    if (type === 'lod') {
      s.append(row('LOD level', select(LOD_LEVELS, f.lodLevel || 'MED', (v) => setType({ lod_level: v }))));
      s.append(row('LOD of', h('span', { class: 'grow' }, f.lodOf || '?')));
    }
    s.append(budgetRow(tris, BUDGETS.drawableTris));
  } else if (type === 'collision' || type === 'exterior_col') {
    if (type === 'exterior_col') s.append(hint('Exterior collision: static world-space .ybn for outside parts (steps, ledges, roof edges). Interior walls already collide through the MLO collision.'));
    s.append(row('Material', select(COLLISION_MATERIALS, f.collisionMaterial || 'DEFAULT', (v) => run(app, 'fivem_set_collision_material', { object: o.name, material: v }))));
    const nFace = Object.keys(f.faceCollisionMaterials || {}).length;
    if (nFace) {
      const counts = {};
      for (const m of Object.values(f.faceCollisionMaterials)) counts[m] = (counts[m] || 0) + 1;
      s.append(hint(`Per-face: ${Object.entries(counts).map(([m, c]) => `${c}× ${m}`).join(', ')}`));
    }
    if (app.mode === 'edit' && app.edit?.obj === o && app.edit.selFaces?.size) {
      const faces = [...app.edit.selFaces];
      let mat = COLLISION_MATERIALS[1];
      s.append(row(`${faces.length} faces`, h('div', { class: 'vf-vec' },
        select(COLLISION_MATERIALS, mat, (v) => { mat = v; }),
        btn('Apply', () => run(app, 'fivem_set_collision_material', { object: o.name, material: mat, faces }, `Set ${faces.length} faces to ${mat}`)))));
    } else s.append(hint('Per-face materials: select faces in Edit Mode (Tab), then apply here.'));
    s.append(roomSel());
    s.append(budgetRow(tris, BUDGETS.collisionTris));
  } else if (type === 'room') {
    const b = worldBoxGta(o);
    s.append(row('Min (GTA)', h('span', { class: 'grow' }, fmt(b.min))), row('Max (GTA)', h('span', { class: 'grow' }, fmt(b.max))));
    const members = app.sm.objects.filter((x) => getFivem(x)?.room === o.name);
    const def = sceneData(app).roomTimecycle || DEFAULT_ROOM_TIMECYCLE;
    s.append(tippedRow('Lighting of the room in game (a GTA timecycle modifier): how bright peds and vehicles are, the ambient light and its colour. Without one they get daylight and look too bright. Click to choose from the ones Rockstar uses, or type a name. Empty: the MLO default.', 'Timecycle',
      timecycleInput(f.timecycle || '', `MLO default: ${def}`, (v) => setType({ timecycle: v || null }))));
    s.append(hint(`${members.length} objects assigned.`));
    s.append(btns(btn('Select contents', () => app.sm.select(members.length ? members : [o]))));
  } else if (type === 'portal') {
    const pd = f.portal || {};
    const setPortal = (patch) => { setFivem(o, { portal: { fromRoom: '', toRoom: 'exterior', flags: 0, opacity: 0, ...pd, ...patch } }); app.events.emit('scene'); app.commit('Portal'); };
    s.append(row('From room', select(['', 'exterior', ...roomNames], pd.fromRoom || '', (v) => { if (v !== 'exterior') { setPortal({ fromRoom: v }); return; } if (isExteriorRoom(pd.toRoom)) { app.toast('Choose a room on at least one side', 'warn'); app.events.emit('scene'); return; } setPortal({ fromRoom: pd.toRoom, toRoom: 'exterior' }); run(app, 'fivem_fix_portals', {}, () => `Stored as ${pd.toRoom} → exterior, which works in both directions`); })));
    s.append(row('To room', select([['exterior', 'exterior (exit)'], ...roomNames], isExteriorRoom(pd.toRoom) ? 'exterior' : pd.toRoom, (v) => setPortal({ toRoom: v }))));
    s.append(row('Flags', input(pd.flags ?? 0, (v) => setPortal({ flags: v | 0 }), 'number')));
    s.append(row('Opacity', input(pd.opacity ?? 0, (v) => setPortal({ opacity: +v || 0 }), 'number')));
    const pi = portalInfo(app, o);
    s.append(row('Winding', h('span', { class: 'vf-badge ' + (pi.winding_ok === false ? 'err' : pi.winding_ok ? 'ok' : 'warn') }, pi.winding_ok === false ? 'FLIPPED' : pi.winding_ok ? 'OK' : '?')));
    for (const p of pi.problems) s.append(hint('⚠ ' + p));
    if (pi.winding_ok === false) s.append(btns(btn('Fix winding', () => run(app, 'fivem_fix_portals', {}, 'Portal winding fixed'), 'primary')));
  } else if (type === 'entity') {
    s.append(row('Archetype', input(f.archetype || '', (v) => setType({ archetype: v.trim() }))));
    s.append(row('Flags', input(f.flags ?? ENTITY_FLAGS.STATIC, (v) => setType({ flags: v | 0 }), 'number')));
    s.append(btns(btn('Static (1572896)', () => setType({ flags: ENTITY_FLAGS.STATIC })), btn('Door (0)', () => setType({ flags: ENTITY_FLAGS.DOOR }))));
    s.append(row('LOD dist', input(f.lodDist ?? '', (v) => setType({ lod_dist: v }), 'number', { step: 5, placeholder: 'auto' })));
    s.append(roomSel());
    const pos = objectPosGta(o), q = objectQuatGta(o);
    s.append(row('Pos (GTA)', vecInput(pos, (v) => run(app, 'fivem_set_transform', { object: o.name, position: v }))));
    s.append(row('Heading', input(+quatToHeading(q).toFixed(2), (v) => run(app, 'fivem_set_transform', { object: o.name, heading: v }), 'number', { step: 15 })));
    s.append(hint(`quat wxyz (GTA): ${q.map((x) => x.toFixed(4)).join(', ')}`));
    s.append(btns(btn('Snap to ground', () => snapEntity(app, o)), btn(o.userData.vf.props.realModel ? 'Reload model' : 'Show real model', () => { delete o.userData.vf.props.realModel; return run(app, 'fivem_show_models', { objects: [o.name] }, (r) => (r.shown.length ? `Showing ${r.shown[0]}` : `Could not show it: ${r.failed[0]?.[1] || 'no archetype'}`)); })));
  }
  const gx = o.userData.vf.props;
  if ((type === 'drawable' && /\.ydr\.xml$/i.test(gx.gtaXml?.path || '')) || (type === 'collision' && gx.gtaYbn)) {
    const file = (gx.gtaXml?.path || gx.gtaYbn?.path).replace(/^.*[\\/]/, '').replace(/\.xml$/i, '');
    s.append(tippedRow('Replace: the export writes your edited version of this GTA file under its original name, so it takes the place of the game\'s. Own model: it is exported as a new model of yours, as part of the MLO.', 'GTA file',
      select([['yes', `Replace ${file}`], ['no', 'Own model']], gx.gtaReplace === false ? 'no' : 'yes', (v) => { if (v === 'no') gx.gtaReplace = false; else delete gx.gtaReplace; app.commit('GTA file'); app.events.emit('scene'); })));
  }
  if (!getFivem(o)) s.append(hint(`${tris} tris · untagged objects export as drawables.`));
  // object issues
  const iss = objectIssues(app, o);
  if (iss.length) s.append(h('ul', { class: 'vf-list' }, ...iss.map((i) => h('li', {}, h('span', { class: 'vf-badge ' + lvl(i.level) }, i.level.toUpperCase()), ' ', i.message))));
  return s;
}

async function snapEntity(app, o) {
  const p = objectPosGta(o);
  const hit = await app.commands.run('fivem_raycast_down', { x: p[0], y: p[1], from_z: p[2] + 1, ignore: [o.name] }).catch((e) => ({ hit: false, error: e.message }));
  if (!hit.hit) { app.toast('No surface below', 'warn'); return; }
  // the model's lowest point goes on the ground (a door's origin is often half way up)
  const low = o.userData.vf.props.realModel ? Math.min(0, o.geometry.boundingBox.min.y * o.scale.y) : 0;
  await run(app, 'fivem_set_transform', { object: o.name, position: [p[0], p[1], hit.z - low] }, `Snapped to ${hit.object} at z ${hit.z}`);
}

const lvl = (l) => (l === 'error' ? 'err' : l === 'warn' ? 'warn' : 'ok');

function budgetRow(tris, budget) {
  const over = tris > budget;
  return row('Tris', h('span', { class: 'grow' }, `${tris.toLocaleString()} / ${budget.toLocaleString()} `, h('span', { class: 'vf-badge ' + (over ? 'err' : tris > budget * 0.8 ? 'warn' : 'ok') }, over ? 'OVER' : 'OK')));
}

function toolsSection(app, sel) {
  const names = sel.map((o) => o.name);
  const s = section('Tools');
  const needSel = (fn) => () => (names.length ? fn() : app.toast('Select objects first', 'warn'));
  s.append(btns(
    tipped("Creates an MLO room. In Edit mode: select two opposite corners (e.g. a floor corner and the ceiling corner diagonally across) and the room fills the space between them. In Object mode: the box fits around the selected objects and they are assigned to it. Every interior needs at least one room.", btn('Room from selection', needSel(() => createRoomDialog(app, names)))),
    tipped("Makes a collision (.ybn) copy of the selected objects, joined into one mesh so door and window holes stay open. Set its material (CONCRETE, METAL\u2026) afterwards, per object or per face.", btn('Collision from selection', needSel(() => run(app, 'fivem_make_collision', { objects: names }, (r) => `Collision: ${r.map((x) => x.name).join(', ')}`)))),
    tipped("Makes a portal between two rooms, or a room and the outside. In Edit mode: select the opening's corners (two opposite ones are enough), its edges, or a face. In Object mode: a 4-corner object. The rooms on each side are filled in and the winding is fixed for you.", btn('Portal from selection', needSel(() => portalFromQuadDialog(app, app.sm.active)))),
    tipped("Places a prop marker (e.g. prop_chair_01a) with archetype name, heading and flags. Can snap to the ground. Static furniture uses flags 1572896, doors must be 0.", btn('Place entity…', () => placeEntityDialog(app))),
    tipped("Builds a solid wall from start/end, height and thickness, with rectangular holes for doors and windows. All quads, no T-junctions, with world-aligned UVs.", btn('Wall with openings…', () => wallDialog(app))),
    tipped("Builds the outside shell of the MLO: copies every face that faces out of the rooms (outer walls, roof) from the selected objects, or all MLO drawables, into one 'exterior' object 2 mm outward. It's exported as a normal map so the building looks solid from the street.", btn('Exterior shell from rooms', () => run(app, 'fivem_make_exterior_shell', { objects: names.length ? names : undefined }, (r) => `Exterior shell "${r.name}": ${r.faces} faces from ${r.sources} object(s)`))),
    tipped("Creates simplified copies of the selected object (MED / LOW / VLOW detail) for distance rendering. They are hidden by default and folded into the same .ydr on export.", btn('Generate LODs', needSel(() => lodDialog(app, app.sm.active)))),
    tipped("Fills in textures that an imported GTA model is missing: first from the .dds files next to its XML, then from your linked GTA V. Works on the selected objects, or on everything when nothing is selected. Textures already there are kept.", btn('Pull textures', () => app.pullTexturesDialog())),
    tipped("Scans the selected object for problems that show up in game: open edges, T-junction cracks, flipped faces, degenerate triangles, duplicate vertices and z-fighting. Results use GTA coordinates.", btn('Check mesh (GTA)', needSel(() => checkMeshDialog(app, app.sm.active)))),
    tipped("Finds faces that overlap another face on the same plane (flickering in game) and pushes the smaller one out by 2 mm along its normal.", btn('Nudge z-fighting', needSel(() => run(app, 'nudge_coplanar', { object: app.sm.active.name }, (r) => `Moved ${r.moved_faces} faces (${r.pairs} coplanar pairs)`)))),
  ));
  return s;
}

function sceneSection(app) {
  const d = sceneData(app);
  const set = (patch) => run(app, 'fivem_set_scene', patch);
  const s = section('MLO / Scene');
  s.append(tippedRow("Short lowercase resource prefix (e.g. bpd). The underscore is added for you. Used to name every exported file: <prefix>_milo_, <prefix>_col, \u2026 Avoids clashes with vanilla names.", 'Prefix', input(d.prefix, (v) => set({ prefix: v.trim() }))));
  s.append(tippedRow("Archetype name of the interior (MLO) in the .ytyp. Convention: <prefix>_milo_.", 'MLO name', input(d.mloName, (v) => set({ mlo_name: v.trim() }))));
  s.append(tippedRow("Name of the .ymap that places the interior in the world. Convention: same as the MLO name.", 'Ymap name', input(d.ymapName, (v) => set({ ymap_name: v.trim() }))));
  s.append(tippedRow("World position (GTA X, Y, Z) of the MLO origin. All interior geometry and collision is exported relative to this point, and the ymap places the MLO here.", 'Origin (GTA)', vecInput(d.originGta, (v) => set({ origin: v }))));
  s.append(btns(tipped("Edits your server's interiorproxies.meta: the list of added interiors. Add this MLO to it so the game numbers it the same for everyone.", btn('Interior proxies…', () => import('./interiorProxies.js').then((m) => m.interiorProxiesDialog(app))))));
  s.append(btns(tipped("Sets the MLO origin to the centre-bottom of all rooms. Use this once the rooms are built, before exporting.", btn('Origin from rooms', () => set({ origin_from: 'rooms' })))));
  const qh = Array.isArray(d.mloRotation) ? quatToHeadingLocal(d.mloRotation) : 0;
  s.append(tippedRow('Heading (°)', 'Rotation of the whole interior in the world (MLO instance heading, degrees about Z). The interior is exported as modelled and turned by this amount in game; entities and collision rotate with it.', input(+qh.toFixed(2), (v) => set({ heading: +v || 0 }), 'number', { step: 15 })));
  s.append(tippedRow(`Lighting (GTA timecycle) of every room that has no timecycle of its own. Decides how bright peds and vehicles are inside. Empty: ${DEFAULT_ROOM_TIMECYCLE}, an interior without daylight.`, 'Room timecycle', timecycleInput(d.roomTimecycle || '', DEFAULT_ROOM_TIMECYCLE, (v) => { set({ room_timecycle: v || null }); app.commit('Room timecycle'); })));
  s.append(tippedRow("Extra .ytyp names to load with the interior, separated by commas. The ones your placed GTA props need are added for you on export; use this for props from other resources.", 'ityp deps', input(d.itypDeps.join(', '), (v) => set({ ityp_deps: v.split(',').map((x) => x.trim()).filter(Boolean) }))));
  return s;
}

function validationSection(app) {
  const r = validate(app);
  const s = section('Validation');
  s.append(h('div', {}, h('span', { class: 'vf-badge ' + (r.counts.error ? 'err' : 'ok') }, `${r.counts.error} errors`), ' ',
    h('span', { class: 'vf-badge ' + (r.counts.warn ? 'warn' : 'ok') }, `${r.counts.warn} warnings`), ' ',
    hint(`${r.rooms} rooms · ${r.portals} portals · ${r.entities} entities`)));
  const shown = r.issues.filter((i) => i.level !== 'info' || r.issues.length < 10).slice(0, 40);
  const ul = h('ul', { class: 'vf-list' });
  for (const i of shown) {
    const li = h('li', { style: i.object ? 'cursor:pointer' : '' }, h('span', { class: 'vf-badge ' + lvl(i.level) }, i.level.toUpperCase()), ' ', i.object ? h('b', {}, i.object + ': ') : '', i.message);
    if (i.object) li.addEventListener('click', () => { const o = app.sm.resolve(i.object); if (o) app.sm.select([o]); });
    ul.append(li);
  }
  if (r.issues.length > shown.length) ul.append(h('li', {}, hint(`… ${r.issues.length - shown.length} more (fivem_validate)`)));
  s.append(ul);
  s.append(btns(tipped("Renames objects to lowercase with the resource prefix (e.g. Cube -> bpd_cube). GTA asset names must be lowercase and unique.", btn('Fix names', () => run(app, 'fivem_fix_names', {}, (x) => `Renamed ${x.renamed.length}`))), tipped("Assigns every drawable, collision and entity to the room whose box contains it. Objects outside all rooms go to limbo (exterior).", btn('Assign rooms', () => run(app, 'fivem_assign_rooms', {}, (r) => `Assigned ${r.assigned.length}, unassigned ${r.unassigned.length}${r.skipped_shells.length ? `; left in limbo: ${r.skipped_shells.map((x) => x.name + (x.room ? ` (still set to ${x.room})` : '')).join(', ')}` : ''}`))), tipped("Re-checks every portal and flips any whose winding points the wrong way between its from/to rooms.", btn('Fix portals', () => run(app, 'fivem_fix_portals', {}, (x) => `Fixed ${x.fixed.length} portals`)))));
  return s;
}

// ───────── dialogs ─────────
function form(fields) {
  const body = h('div', {});
  const vals = {};
  for (const [key, label, def, type = 'text', opts] of fields) {
    let ctl;
    if (type === 'select') { vals[key] = def; ctl = select(opts, def, (v) => { vals[key] = v; }); }
    else if (type === 'check') { vals[key] = !!def; ctl = h('input', { type: 'checkbox', class: 'vf-check', checked: !!def }); ctl.addEventListener('change', () => { vals[key] = ctl.checked; }); }
    else { vals[key] = def; ctl = h('input', { class: 'vf-input', type, value: def ?? '' }); ctl.addEventListener('input', () => { vals[key] = type === 'number' ? +ctl.value : ctl.value; }); ctl.addEventListener('keydown', (e) => e.stopPropagation()); }
    body.append(row(label, ctl));
  }
  return { body, vals };
}
const okCancel = [{ label: 'Cancel', value: false }, { label: 'OK', value: true, primary: true }];

/** Edit mode: a room whose corners are the selected vertices (two opposite corners are enough). */
async function roomFromVertsDialog(app) {
  const ed = app.edit, o = ed.obj;
  o.updateMatrixWorld();
  const pts = [...ed.selectedVertSet()].map((v) => toGta(o.localToWorld(new app.THREE.Vector3().fromArray(ed.mesh.positions[v]))));
  const lo = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k]))), hi = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])));
  const size = hi.map((v, k) => v - lo[k]);
  if (size[0] < 0.05 || size[1] < 0.05) { app.toast('Those vertices are in line. Pick two that are diagonally opposite: across the room from each other, ideally one at the floor and one at the ceiling.', 'warn', 7000); return; }
  const flat = size[2] < 0.05; // both on the floor (or both on the ceiling)
  const fields = [['name', 'Room name', 'room_' + (rooms(app).length + 1)], ['padding', 'Padding (m)', 0, 'number']];
  if (flat) fields.push(['height', 'Height (m)', 3, 'number']);
  const { body, vals } = form(fields);
  body.append(hint(`${size[0].toFixed(2)} × ${size[1].toFixed(2)} m${flat ? '. The vertices are level, so enter the height (measured up from them).' : ` × ${size[2].toFixed(2)} m high.`} The box follows the GTA axes. You stay in Edit mode, so you can pick the next room's corners straight away.`));
  if (!(await app.ui.dialog({ title: 'Create room from vertices', body, buttons: okCancel }))) return;
  if (flat) { if (!(vals.height > 0)) { app.toast('Enter a height above 0', 'warn'); return; } hi[2] = lo[2] + vals.height; }
  const name = String(vals.name || '').trim();
  if (!name) { app.toast('Enter a room name', 'warn'); return; }
  await run(app, 'fivem_create_room', { name, min: lo, max: hi, padding: +vals.padding || 0, select: false }, (r) => `Room ${r.name} created (${r.bbox_max.map((v, k) => (v - r.bbox_min[k]).toFixed(2)).join(' × ')} m)`);
}

/** Vertices selected in Edit mode → their box; otherwise the selected objects. */
export async function createRoomDialog(app, names) {
  if (app.mode === 'edit' && app.edit?.obj && app.edit.selectedVertSet().size > 1) return roomFromVertsDialog(app);
  const { body, vals } = form([['name', 'Room name', 'room_' + (rooms(app).length + 1)], ['padding', 'Padding (m)', 0, 'number']]);
  body.append(hint(`Box fitted to: ${names.join(', ')}`));
  if (!(await app.ui.dialog({ title: 'Create room', body, buttons: okCancel }))) return;
  await run(app, 'fivem_create_room', { name: vals.name, fit_to: names, padding: +vals.padding || 0 }, (r) => `Room ${r.name} created`);
}

/** Rooms on each side of an opening: [from, to] ('exterior' when one side is outside every room). */
function roomsBeside(app, corners) {
  const c = [0, 1, 2].map((k) => corners.reduce((m, p) => m + p[k], 0) / corners.length);
  const n = polygonNormal(corners);
  const side = (s) => { for (const d of [0.15, 0.4, 0.8]) { const r = roomAt(app, c.map((v, k) => v + n[k] * d * s), 0); if (r) return r; } return null; };
  let f = side(-1), t = side(1);
  if (f && f === t) t = null; // inside one room
  if (!f) { f = t; t = null; }
  return [f, t || 'exterior'];
}

/**
 * Portal from the selection. Edit mode: the selected vertices / edges / face (two opposite corners are enough).
 * Object mode: a 4-corner object.
 */
export async function portalFromQuadDialog(app, o) {
  if (!o) return;
  const em = o.userData.vf.editMesh;
  const editing = app.mode === 'edit' && app.edit?.obj === o;
  let idx = null;
  if (editing) idx = app.edit.selectMode === 'face' && app.edit.selFaces.size === 1 ? em.faces[[...app.edit.selFaces][0]] : [...app.edit.selectedVertSet()];
  else if (em.positions.length === 4) idx = em.faces[0] || [0, 1, 2, 3];
  if (!idx || idx.length < 2) { app.toast(editing ? 'Select the corners of the opening: two opposite ones, all four, or its edges or face' : 'Select a 4-corner object, or in Edit mode select the corners of the opening', 'warn', 6000); return; }
  const rn = rooms(app).map((r) => r.name);
  if (!rn.length) { app.toast('Create rooms first', 'warn'); return; }
  o.updateMatrixWorld();
  const V = new app.THREE.Vector3();
  const pts = idx.map((i) => toGta(V.fromArray(em.positions[i]).applyMatrix4(o.matrixWorld)));
  let got = portalCorners(pts);
  if (got.error) { app.toast(got.error, 'warn', 6000); return; }
  const level = !!got.level;
  if (level) got = portalCorners(pts, got.line ? { height: 2.1 } : { flat: true });
  if (got.error) { app.toast(got.error, 'warn', 6000); return; }
  const [f0, t0] = roomsBeside(app, got.corners);
  const fields = [];
  if (level) fields.push(['kind', 'Opening', got.kind === 'flat' ? 'flat' : 'upright', 'select', ['upright', 'flat']], ['height', 'Height (m)', 2.1, 'number']);
  fields.push(['from', 'From room', f0 || rn[0], 'select', ['exterior', ...rn]], ['to', 'To room', t0, 'select', ['exterior', ...rn]]);
  if (!editing) fields.push(['del', 'Delete source quad', getFivem(o)?.type !== 'portal', 'check']);
  const { body, vals } = form(fields);
  const len = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  body.append(hint(level ? 'The corners are level: "upright" makes a doorway of that height above them, "flat" a hole in the floor (a stairwell).' : `${len(got.corners[0], got.corners[1]).toFixed(2)} × ${len(got.corners[1], got.corners[2]).toFixed(2)} m, ${got.kind === 'flat' ? 'flat' : 'upright'}.`),
    hint(f0 ? 'Rooms filled in from what is on each side. Use exterior on either side for doors and windows to the outside.' : 'No room was found beside this opening, so check both rooms.'));
  if (!(await app.ui.dialog({ title: 'Create portal', body, buttons: okCancel }))) return;
  if (level) got = portalCorners(pts, vals.kind === 'flat' ? { flat: true } : { height: +vals.height });
  if (got.error || got.level) { app.toast(got.error || 'Enter a height above 0', 'warn', 6000); return; }
  if (vals.from === vals.to) { app.toast(vals.from === 'exterior' ? 'Choose a room on at least one side' : 'From room and To room are the same', 'warn'); return; }
  const r = await run(app, 'fivem_create_portal', { corners: got.corners, from_room: vals.from, to_room: vals.to, select: !editing }, (x) => `Portal ${x.name} created (${x.exit_portal_count} exit portals)${x.turned_round ? `. Stored as ${x.from_room} → exterior, which works in both directions` : ''}`);
  if (r && vals.del) { app.sm.remove(o); app.commit('Remove portal source'); }
}

export async function placeEntityDialog(app) {
  // default position: where the camera looks (ground hit), in GTA coords
  const vp = app.viewport;
  const T = app.THREE;
  const rc = new T.Raycaster(vp.camera.position.clone(), vp.fly.forward());
  const hit = rc.intersectObjects(app.sm.objects.filter((o) => o.visible && !['room', 'portal', 'entity'].includes(fivemType(o))), false)[0];
  const p = toGta(hit ? hit.point : vp.camera.position.clone().addScaledVector(vp.fly.forward(), 5));
  const { body, vals } = form([['archetype', 'Archetype', ''], ['x', 'X', +p[0].toFixed(3), 'number'], ['y', 'Y', +p[1].toFixed(3), 'number'], ['z', 'Z', +p[2].toFixed(3), 'number'], ['heading', 'Heading°', 0, 'number'], ['flags', 'Flags (blank = auto)', ''], ['snap', 'Snap to ground', true, 'check']]);
  body.append(hint('Flags auto: 1572896 for static props, 0 for doors.'));
  if (!(await app.ui.dialog({ title: 'Place entity (GTA coords)', body, buttons: okCancel }))) return;
  if (!vals.archetype) { app.toast('Archetype required', 'warn'); return; }
  await run(app, 'fivem_place_entity', { archetype: vals.archetype.trim(), position: [+vals.x, +vals.y, +vals.z], heading: +vals.heading || 0, snap_to_ground: vals.snap, ...(String(vals.flags).trim() !== '' ? { flags: +vals.flags } : {}) }, (r) => { if (canShowModels(app)) run(app, 'fivem_show_models', { objects: [r.name], sit_on_floor: !!vals.snap }); return `Placed ${r.archetype}${r.room ? ' in ' + r.room : ''}`; });
}

export async function wallDialog(app) {
  const { body, vals } = form([['axis', 'Axis', 'x', 'select', ['x', 'y']], ['c', 'Centre line (y or x)', 0, 'number'], ['a0', 'Start', 0, 'number'], ['a1', 'End', 5, 'number'], ['z0', 'Bottom z', 0, 'number'], ['z1', 'Top z', 3, 'number'], ['thick', 'Thickness', 0.2, 'number'], ['openings', 'Openings', '1,2,0,2.1'], ['uv', 'UV per metre', 1, 'number'], ['name', 'Name', `${sceneData(app).prefix}_wall`]]);
  body.append(hint('Openings: "a0,a1,z0,z1; a0,a1,z0,z1" along the wall axis (GTA coords).'));
  if (!(await app.ui.dialog({ title: 'Wall with openings (GTA)', body, buttons: okCancel }))) return;
  const openings = String(vals.openings || '').split(';').map((s) => s.split(',').map(Number)).filter((a) => a.length === 4 && a.every(Number.isFinite)).map(([a0, a1, z0, z1]) => ({ a0, a1, z0, z1 }));
  await run(app, 'fivem_wall_with_openings', { axis: vals.axis, c: +vals.c, a0: +vals.a0, a1: +vals.a1, z0: +vals.z0, z1: +vals.z1, thick: +vals.thick, openings, uv_scale: +vals.uv || 1, name: vals.name }, (r) => `Wall ${r.name}: ${r.quads} quads`);
}

export async function lodDialog(app, o) {
  if (!o) return;
  const { body, vals } = form([['levels', 'Ratios (MED,LOW,VLOW)', '0.5, 0.25, 0.1']]);
  body.append(hint(`${o.name}: ${finalMesh(o).triangleCount()} tris. Each ratio = fraction of triangles kept.`));
  if (!(await app.ui.dialog({ title: 'Generate LODs', body, buttons: okCancel }))) return;
  const levels = String(vals.levels).split(',').map(Number).filter((x) => x > 0 && x <= 1);
  if (!levels.length) return;
  await run(app, 'fivem_generate_lod', { object: o.name, levels }, (r) => r.lods.map((l) => `${l.level}: ${l.tris_after} tris`).join(' · '));
}

export async function checkMeshDialog(app, o) {
  if (!o) return;
  const r = await run(app, 'fivem_check_mesh', { object: o.name, against_scene: true, max_results: 50 });
  if (!r) return;
  const body = h('div', { style: 'max-height:60vh;overflow:auto;min-width:420px' });
  const c = r.counts;
  body.append(h('div', { class: 'vf-stat' }, ...Object.entries(c).flatMap(([k, v]) => [h('span', {}, k.replace(/_/g, ' ')), h('span', { class: 'vf-badge ' + (v ? 'warn' : 'ok') }, String(v))])));
  body.append(hint(`${r.faces} faces · ${r.ms} ms · coordinates GTA (Z-up)${r.others_checked.length ? ' · compared with ' + r.others_checked.join(', ') : ''}`));
  const ul = h('ul', { class: 'vf-list' });
  const add = (k, fmtItem) => (r[k] || []).slice(0, 15).forEach((it) => ul.append(h('li', {}, h('b', {}, k.replace(/_/g, ' ') + ': '), fmtItem(it))));
  add('open_edges', (e) => `${fmt(e.a)} → ${fmt(e.b)}`);
  add('t_junctions', (e) => `${fmt(e.point)}${e.vertex_object ? ' (' + e.vertex_object + ')' : ''}`);
  add('flipped', (e) => `${fmt(e.point)} faces ${e.faces.join('/')}`);
  add('coplanar', (e) => `${fmt(e.center)} faces ${e.faces.join('/')} ${e.other_object ? 'vs ' + e.other_object : ''} (${e.overlap_area} m², gap ${e.separation})`);
  add('degenerate', (e) => `face ${e.face} at ${fmt(e.center)} (${e.reason})`);
  add('duplicate_vertices', (e) => `${fmt(e.point)}`);
  add('non_manifold_edges', (e) => `${fmt(e.a)} → ${fmt(e.b)}`);
  body.append(ul);
  const buttons = [{ label: 'Close', value: null }];
  if (c.coplanar) buttons.push({ label: 'Nudge coplanar', value: 'nudge' });
  if (c.flipped || c.duplicate_vertices) buttons.push({ label: 'Re-weld & fix normals', value: 'normals' });
  if (c.open_edges || c.t_junctions) buttons.push({ label: 'Snap boundary to neighbours', value: 'snap' });
  const v = await app.ui.dialog({ title: `Check mesh — ${o.name}`, body, buttons });
  if (v === 'nudge') await run(app, 'nudge_coplanar', { object: o.name }, (x) => `Moved ${x.moved_faces} faces`);
  if (v === 'normals') await run(app, 'recompute_normals_region', { object: o.name }, (x) => `Welded ${x.welded}, flipped ${x.flipped}`);
  if (v === 'snap') await run(app, 'snap_boundary', { object: o.name }, (x) => `Snapped ${x.snapped_to_vertex}, split ${x.split_edges}, projected ${x.projected_to_edge}`);
}

export async function validateDialog(app) {
  const r = validate(app);
  const body = h('div', { style: 'max-height:60vh;overflow:auto;min-width:460px' });
  body.append(hint(`${r.counts.error} errors · ${r.counts.warn} warnings · ${r.counts.info} info`));
  body.append(h('ul', { class: 'vf-list' }, ...r.issues.map((i) => h('li', {}, h('span', { class: 'vf-badge ' + lvl(i.level) }, i.level.toUpperCase()), ' ', i.object ? h('b', {}, i.object + ': ') : '', i.message))));
  await app.ui.dialog({ title: 'FiveM validation', body, buttons: [{ label: 'Close', value: true, primary: true }] });
}

export async function sceneDialog(app) {
  const d = sceneData(app);
  const { body, vals } = form([['prefix', 'Prefix', d.prefix], ['mlo', 'MLO name', d.mloName], ['ymap', 'Ymap name', d.ymapName], ['ox', 'Origin X', d.originGta[0], 'number'], ['oy', 'Origin Y', d.originGta[1], 'number'], ['oz', 'Origin Z', d.originGta[2], 'number']]);
  if (!(await app.ui.dialog({ title: 'FiveM scene settings', body, buttons: okCancel }))) return;
  await run(app, 'fivem_set_scene', { prefix: vals.prefix, mlo_name: vals.mlo, ymap_name: vals.ymap, origin: [+vals.ox, +vals.oy, +vals.oz] }, 'Scene settings saved');
}

export async function exportDialog(app) {
  app.status('Checking which GTA files were edited…');
  const { buildReplacements } = await import('./gtaReplace.js');
  const live = app.sm.objects.filter((ob) => !ob.userData.vf.props?.noExport);
  const rep = await buildReplacements(app, live).catch((e) => ({ report: [], warnings: [String(e.message || e)] }));
  app.status('');
  const sd = sceneData(app);
  const S = app.settings;
  const { body, vals } = form([['folder', 'Resource folder', S.get('fivemExportFolder') || sd.prefix || 'resource']]);
  body.style.minWidth = '520px';
  let parent = S.get('fivemExportDir') || '';
  const where = h('input', { class: 'vf-input', value: parent, placeholder: 'Choose where to put it…', readonly: true });
  body.append(row('Inside', h('div', { class: 'vf-vec', style: 'display:flex;gap:6px' }, where, btn('Browse…', async () => {
    const res = await app.native?.openDialog?.({ title: 'Put the resource folder in…', defaultPath: parent || undefined, properties: ['openDirectory', 'createDirectory'] });
    const d = Array.isArray(res) ? res[0] : res?.filePaths?.[0] || (typeof res === 'string' ? res : null);
    if (d) { parent = d; where.value = d; }
  }))));
  body.append(hint('A folder with this name is made there and everything goes inside it. Exporting again updates the same folder.'));
  const checks = new Map();
  if (rep.report.length) {
    const s = section('GTA files in this scene');
    for (const r of rep.report) {
      const cb = h('input', { type: 'checkbox', class: 'vf-check', checked: r.status === 'edited' });
      cb.disabled = r.status !== 'edited';
      checks.set(r.file, cb);
      s.append(row(r.file, h('label', { style: 'display:flex;gap:8px;align-items:center' }, cb, r.status === 'edited' ? `Edited: replaces the game's file (+${r.added} / −${r.removed} triangles)` : r.status === 'unchanged' ? 'Not edited: not exported' : r.status)));
    }
    s.append(hint('These keep their original names and replace the game\'s own files. They are not part of the MLO.'));
    body.append(s);
  }
  body.append(hint('Nothing in your scene is renamed or changed.'));
  if (!(await app.ui.dialog({ title: 'Export FiveM resource', body, buttons: [{ label: 'Cancel', value: false }, { label: 'Export', value: true, primary: true }] }))) return;
  if (!parent) { app.toast('Choose where to put the resource folder', 'warn'); return; }
  const folder = String(vals.folder || '').trim();
  if (!folder) { app.toast('Enter a name for the resource folder', 'warn'); return; }
  S.set('fivemExportDir', parent); S.set('fivemExportFolder', folder);
  app.toast('Exporting FiveM resource…', 'info', 2500);
  const r = await run(app, 'fivem_export_resource', { dir: parent, folder, replaceOnly: [...checks].filter(([, c]) => c.checked).map(([f]) => f) });
  if (!r) return;
  const c = r.conversion;
  const lines = [];
  if (r.binary) lines.push(`✔ Binary files ready for FiveM: ${c.count} converted with CodeWalker (XML kept in xml_source/).`);
  else if (c?.skipped) lines.push('⚠ Exported as XML only — the converter is not installed. Install it in Settings → GTA tools, or convert the stream/*.xml files in CodeWalker.');
  else if (c) lines.push(`⚠ Conversion problems: ${c.error || (c.failed || []).map((f) => f.in.replace(/^.*[\\/]/, '') + ': ' + f.error).join('\n')}`);
  if (r.itypDeps?.length) lines.push(`✔ Prop definitions loaded with the interior: ${r.itypDeps.join(', ')}`);
  for (const n of (r.notes || []).filter((x) => /DLC/.test(x))) lines.push('• ' + n);
  for (const x of (r.replacements || []).filter((y) => y.status === 'edited')) lines.push(`✔ ${x.file} replaces the game's file`);
  for (const w of (r.warnings || []).slice(0, 12)) lines.push('• ' + w);
  const pre = h('pre', { style: 'white-space:pre-wrap;user-select:text;max-height:50vh;overflow:auto' }, `${r.dir}\n\n` + lines.join('\n'));
  app.ui.dialog({ title: r.binary ? 'FiveM resource exported (binary)' : 'FiveM resource exported', body: pre, buttons: [{ label: 'Open folder', value: () => app.native.openPath?.(r.dir) }, { label: 'OK', value: true, primary: true }] });
}

/** Hover description (styled tooltip, see UI.js data-tip). */
function tipped(text, node) { node.dataset.tip = text; return node; }
function tippedRow(text, label, ...controls) { const r = row(label, ...controls); r.dataset.tip = text; return r; }

function quatToHeadingLocal(q) { return (2 * Math.atan2(q[3], q[0]) * 180) / Math.PI; }
