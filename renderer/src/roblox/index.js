// Roblox mode: optional extension (enabled by the `robloxMode` setting, chosen under Game Tools in the menu bar).
// While on: the floor grid is in studs (1 stud = 0.28 m), the Roblox Studio export preset is the default, and a
// Roblox menu offers the export and a triangle-budget check. FiveM mode and Roblox mode are never on together.
import * as THREE from 'three';
import { STUD } from '../io/exporters.js';
import { EditMesh } from '../core/EditMesh.js';
import { PRIMITIVES, box, cylinder, uvSphere } from '../core/primitives.js';
import { el } from '../ui/dom.js';

const TRI_LIMIT = 20000; // Studio simplifies a mesh over this many triangles on import

// ---------------------------------------------------------------- Roblox parts
// Roblox's basic parts, 1 × 1 × 1 stud, centred, in Roblox's own orientation (Y up, front = −Z):
// the Wedge slopes down to the front, the Corner Wedge's tall edge is at the back right, the Cylinder
// lies along X. Roblox's default grey. Faces have no stored UVs, so textures tile by size (box mapping).
const PART_GREY = '#a3a2a5';
function wedge(s) {
  const h = s / 2;
  const A = [-h, -h, -h], B = [h, -h, -h], C = [h, -h, h], D = [-h, -h, h], E = [-h, h, h], F = [h, h, h];
  const m = new EditMesh([A, B, C, D, E, F], [[0, 1, 2, 3], [3, 2, 5, 4], [4, 5, 1, 0], [2, 1, 5], [0, 3, 4]]);
  m.uvs = m.faces.map(() => null);
  return m;
}
function cornerWedge(s) {
  const h = s / 2;
  const A = [-h, -h, -h], B = [h, -h, -h], C = [h, -h, h], D = [-h, -h, h], T = [h, h, h];
  const m = new EditMesh([A, B, C, D, T], [[0, 1, 2, 3], [3, 2, 4], [2, 1, 4], [1, 0, 4], [0, 3, 4]]);
  m.uvs = m.faces.map(() => null);
  return m;
}
function sideways(m) { m.positions = m.positions.map(([x, y, z]) => [y, -x, z]); return m; } // Y axis → X axis
const part = (label, name, tip, make) => ({ label, name, tip, group: 'roblox', mat: { color: PART_GREY }, make: (o = {}) => make((o.size ?? 1) * STUD) });
export const ROBLOX_PARTS = {
  rb_block: part('Block', 'Part', '1 × 1 × 1 stud block', (s) => box(s, s, s)),
  rb_wedge: part('Wedge', 'Wedge', '1 × 1 × 1 stud wedge, sloping down to the front', wedge),
  rb_cornerwedge: part('Corner Wedge', 'CornerWedge', '1 × 1 × 1 stud corner wedge', cornerWedge),
  rb_cylinder: part('Cylinder', 'Cylinder', '1 × 1 × 1 stud cylinder, lying along X like Roblox\'s', (s) => { const m = sideways(cylinder(s / 2, s, 24)); return m; }),
  rb_sphere: part('Sphere', 'Ball', '1 stud ball', (s) => uvSphere(s / 2, 24, 12)),
};
Object.assign(PRIMITIVES, ROBLOX_PARTS); // create_primitive rb_block … and the Add menus (in Roblox mode)
const saved = { gridUnit: null, exportPreset: null };

function trianglesOf(o) {
  const m = o.userData?.vf?.editMesh;
  return m ? m.triangleCount() : 0;
}

/** Objects that will be exported, with their triangle counts and sizes in studs. */
export function robloxCheck(app) {
  const objs = app.sm.objects.filter((o) => o.visible && !o.userData.vf.props.noExport && app.extensions.filterExport(o, {}));
  const rows = objs.map((o) => {
    const b = new THREE.Box3().setFromObject(o), s = b.getSize(new THREE.Vector3());
    const tris = trianglesOf(o);
    return { name: o.name, tris, parts: Math.max(1, Math.ceil(tris / TRI_LIMIT)), size: [s.x, s.y, s.z].map((v) => +(v / STUD).toFixed(2)) };
  });
  return {
    objects: rows.length,
    triangles: rows.reduce((n, r) => n + r.tris, 0),
    over_limit: rows.filter((r) => r.tris > TRI_LIMIT),
    over_2048_studs: rows.filter((r) => Math.max(...r.size) > 2048),
    rows,
  };
}

export default {
  id: 'roblox',
  name: 'Roblox',
  menuLabel: 'Roblox',
  settingKey: 'robloxMode',

  init(app) {
    app.commands.register({
      name: 'roblox_check',
      description: `Roblox: every object that would be exported, with its triangle count (Studio simplifies meshes over ${TRI_LIMIT.toLocaleString()}; the Roblox export preset splits them) and size in studs (parts can't be bigger than 2048 studs).`,
      run: (a) => robloxCheck(a),
    });
  },

  onEnable(app) {
    if (app.settings.get('fivemMode')) app.settings.set('fivemMode', false);
    saved.gridUnit = app.settings.get('gridUnit');
    saved.exportPreset = app.settings.get('exportPreset');
    app.settings.set('gridUnit', 'stud');
    app.settings.set('exportPreset', 'roblox');
    app.toast?.('Roblox mode on: the grid is in studs (0.28 m) and Export uses the Roblox Studio preset', 'ok');
  },

  onDisable(app) {
    if (app.settings.get('gridUnit') === 'stud') app.settings.set('gridUnit', saved.gridUnit && saved.gridUnit !== 'stud' ? saved.gridUnit : 'm');
    if (app.settings.get('exportPreset') === 'roblox') app.settings.set('exportPreset', saved.exportPreset && saved.exportPreset !== 'roblox' ? saved.exportPreset : '');
    saved.gridUnit = saved.exportPreset = null;
    app.toast?.('Roblox mode off');
  },

  menu(app) {
    const studs = app.settings.get('gridUnit') === 'stud';
    return [
      { label: 'Add Part', submenu: Object.entries(ROBLOX_PARTS).map(([k, p]) => ({ label: p.label, tip: p.tip, action: () => app.addPrimitive(k) })) },
      { separator: true },
      { label: 'Export to Roblox Studio…', tip: 'Export with the Roblox Studio preset: studs, one MeshPart per object, big meshes split.', action: () => { app.settings.set('exportPreset', 'roblox'); app.ui.showExportDialog(); } },
      { label: 'Check Triangles & Sizes', tip: `Lists objects over ${TRI_LIMIT.toLocaleString()} triangles or 2048 studs.`, action: () => showCheck(app) },
      { separator: true },
      { label: (studs ? '✓ ' : '') + 'Grid in Studs', tip: 'Floor grid and grid snapping in studs (1 stud = 0.28 m).', action: () => { app.settings.set('gridUnit', studs ? 'm' : 'stud'); app.events.emit('extensions'); } },
    ];
  },
};

function showCheck(app) {
  const r = robloxCheck(app);
  const line = (x) => el('li', {}, `${x.name}: ${x.tris.toLocaleString()} triangles, ${x.size.join(' × ')} studs${x.tris > TRI_LIMIT ? ` → exported as ${x.parts} parts` : ''}`);
  const body = el('div', { style: 'min-width:420px;max-height:60vh;overflow:auto' },
    el('div', {}, `${r.objects} object(s), ${r.triangles.toLocaleString()} triangles in all.`),
    r.over_limit.length ? el('div', { style: 'margin-top:8px' }, el('b', {}, `Over ${TRI_LIMIT.toLocaleString()} triangles (the Roblox export splits these)`), el('ul', { class: 'vf-list' }, ...r.over_limit.map(line))) : el('div', { class: 'vf-hint', style: 'margin-top:8px' }, `Every object is under ${TRI_LIMIT.toLocaleString()} triangles.`),
    r.over_2048_studs.length ? el('div', { style: 'margin-top:8px' }, el('b', {}, 'Bigger than 2048 studs (split these into smaller objects)'), el('ul', { class: 'vf-list' }, ...r.over_2048_studs.map(line))) : null);
  app.ui.dialog({ title: 'Roblox check', body });
}
