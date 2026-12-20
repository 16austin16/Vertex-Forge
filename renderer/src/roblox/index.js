// Roblox mode: optional extension (enabled by the `robloxMode` setting, chosen under Game Tools in the menu bar).
// While on: the floor grid is in studs (1 stud = 0.28 m), the Roblox Studio export preset is the default, and a
// Roblox menu offers the export and a triangle-budget check. FiveM mode and Roblox mode are never on together.
import * as THREE from 'three';
import { STUD } from '../io/exporters.js';
import { EditMesh } from '../core/EditMesh.js';
import { PRIMITIVES, box, cylinder, uvSphere } from '../core/primitives.js';
import { el } from '../ui/dom.js';
import { VIEW_HOOKS } from '../core/SceneManager.js';
import { ROBLOX_MATERIALS, TILE, applyRobloxMaterial } from './materials.js';
import { CollisionPreview, FIDELITIES } from './collision.js';
import { RobloxLink } from './link.js';
import { AvatarPreview, ACCESSORY_TYPES, BODY_SCALES, accessoryOf, checkAccessory, moveToAttachment } from './avatar.js';

// Roblox materials in the viewport (any mode: a slot keeps its Roblox material when Roblox mode is off)
const robloxLook = (m) => m.robloxMaterial && !m.map && ROBLOX_MATERIALS[m.robloxMaterial];
VIEW_HOOKS.material.push((mat, m) => { if (robloxLook(m)) applyRobloxMaterial(mat, m); });
VIEW_HOOKS.uv.push((m) => (robloxLook(m) ? { mode: 'world', scale: TILE } : null));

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
for (const [k, p] of Object.entries(ROBLOX_PARTS)) p.props = { robloxPart: k }; // the live link sends these as real Parts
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
    app.robloxLink = new RobloxLink(app, ROBLOX_PARTS);
    app.robloxCollision = new CollisionPreview(app);
    app.robloxAvatar = new AvatarPreview(app);
    if (app.settings.get('robloxShowBody')) setTimeout(() => app.robloxAvatar.refresh(), 0);
    if (app.settings.get('robloxShowCollision')) setTimeout(() => app.robloxCollision.refresh(), 0);
    const need = (name) => { const o = app.sm.resolve(name); if (!o) throw new Error('Object not found: ' + name); return o; };
    app.commands.register({
      name: 'roblox_set_material',
      description: `Give material slots a Roblox material (Enum.Material): ${Object.keys(ROBLOX_MATERIALS).join(', ')}. The viewport previews it (on slots without a texture) and the Studio live link sends it as the part's Material. material null removes it.`,
      params: { objects: 'string[]', material: 'string|null', slot: 'number|"all"? (default all)' },
      run: (a, p) => {
        if (p.material != null && !ROBLOX_MATERIALS[p.material]) throw new Error('Unknown Roblox material. Options: ' + Object.keys(ROBLOX_MATERIALS).join(', '));
        const objs = (p.objects || []).map(need);
        for (const o of objs) a.sm.setMaterial(o, { robloxMaterial: p.material || null }, p.slot ?? 'all');
        a.commit('Roblox material');
        return objs.map((o) => ({ name: o.name, materials: o.userData.vf.mats.map((m) => m.robloxMaterial || null) }));
      },
    });
    app.commands.register({
      name: 'roblox_set_collision',
      description: 'Set the Roblox CollisionFidelity the Studio live link uses for objects: Default | Hull | Box | PreciseConvexDecomposition. Roblox parts always use their own shape.',
      params: { objects: 'string[]', fidelity: 'string' },
      run: (a, p) => {
        if (!FIDELITIES.some(([v]) => v === p.fidelity)) throw new Error('fidelity: ' + FIDELITIES.map(([v]) => v).join(' | '));
        const objs = (p.objects || []).map(need);
        for (const o of objs) o.userData.vf.props.robloxCollision = p.fidelity;
        a.commit('Collision fidelity');
        a.robloxCollision.schedule();
        return objs.map((o) => ({ name: o.name, fidelity: p.fidelity }));
      },
    });
    app.commands.register({
      name: 'roblox_show_collision',
      description: 'Show or hide the Roblox collision preview (approximate shapes Studio builds for each object\'s CollisionFidelity). Returns the number of convex pieces per object.',
      params: { on: 'bool' },
      run: (a, p) => { a.robloxCollision.show(p.on !== false); return { on: a.robloxCollision.on, objects: a.robloxCollision.on ? a.robloxCollision.report() : [] }; },
    });
    const typeList = Object.keys(ACCESSORY_TYPES).join(', ');
    app.commands.register({
      name: 'roblox_avatar_body',
      description: `Show or hide the Roblox reference body (a blocky stand-in with R15 proportions, 5.2 studs tall, facing -Z) with its attachment points and each accessory's allowed bounding box (green: fits, red: sticks out). scale: ${BODY_SCALES.join(' | ')} picks which size limits apply.`,
      params: { on: 'bool', scale: 'string?' },
      run: (a, p) => {
        if (p.scale != null) { if (!BODY_SCALES.includes(p.scale)) throw new Error('scale: ' + BODY_SCALES.join(' | ')); a.settings.set('robloxBodyScale', p.scale); }
        a.robloxAvatar.show(p.on !== false);
        a.events.emit('extensions');
        return { on: a.robloxAvatar.on, scale: a.settings.get('robloxBodyScale') };
      },
    });
    app.commands.register({
      name: 'roblox_set_accessory',
      description: `Mark objects as Roblox rigid accessories: type ${typeList} (null clears it), attachment optional (e.g. FaceFrontAttachment, LeftShoulderAttachment; default: the type's main one). move: true centres them in their allowed box on the reference body.`,
      params: { objects: 'string[]', type: 'string|null', attachment: 'string?', move: 'bool?' },
      run: (a, p) => {
        if (p.type != null && !ACCESSORY_TYPES[p.type]) throw new Error('type: ' + typeList);
        if (p.type && p.attachment && !ACCESSORY_TYPES[p.type].at[p.attachment]) throw new Error(`${p.type} attachments: ${Object.keys(ACCESSORY_TYPES[p.type].at).join(', ')}`);
        const objs = (p.objects || []).map(need);
        for (const o of objs) {
          o.userData.vf.props.robloxAccessory = p.type ? { type: p.type, attachment: p.attachment || Object.keys(ACCESSORY_TYPES[p.type].at)[0] } : null;
          if (p.type && p.move) moveToAttachment(o, a.settings.get('robloxBodyScale') || 'Normal');
        }
        if (p.move) a.sm.transformsCommitted(objs);
        a.commit('Accessory type');
        a.robloxAvatar.schedule();
        return objs.map((o) => ({ name: o.name, accessory: accessoryOf(o) }));
      },
    });
    app.commands.register({
      name: 'roblox_check_accessory',
      description: 'Check accessories against Roblox\'s rigid-accessory rules: 4,000 triangles, one material, texture up to 2048 px, opaque, Plastic, watertight, size and position inside the allowed box at its attachment (on the reference body, at the chosen body scale). Default: every object with an accessory type.',
      params: { objects: 'string[]?' },
      run: (a, p) => {
        const objs = p.objects?.length ? p.objects.map(need) : a.sm.objects.filter((o) => accessoryOf(o));
        if (!objs.length) throw new Error('No accessories: set one with roblox_set_accessory (or Object tab → Roblox → Accessory).');
        return objs.map((o) => checkAccessory(a, o));
      },
    });
    app.commands.register({
      name: 'roblox_live_link',
      description: 'Turn the Roblox Studio live link on or off. While on, the Vertex Forge Link plugin in Studio (install with roblox_install_plugin) shows this scene live in Workspace.VertexForge. Returns { on, port, connected }.',
      params: { on: 'bool' },
      run: async (a, p) => ({ ...(await a.robloxLink.setActive(p.on !== false)), connected: a.robloxLink.connected }),
    });
    app.commands.register({
      name: 'roblox_install_plugin',
      description: 'Install (or update) the Vertex Forge Link plugin into Roblox Studio\'s local Plugins folder. Studio loads it at its next start.',
      run: async (a) => installPlugin(a),
    });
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
    if (app.robloxLink?.active) app.robloxLink.setActive(false).catch(() => {});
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
      { label: (app.robloxLink?.active ? '✓ ' : '') + 'Live Link to Studio', tip: 'Show this scene live in Roblox Studio through the Vertex Forge Link plugin. Turn it on here, then click Live Link on the Vertex Forge toolbar in Studio.', action: () => toggleLink(app) },
      { label: 'Install Studio Plugin…', tip: 'Put the Vertex Forge Link plugin into Roblox Studio\'s Plugins folder (restart Studio after).', action: async () => { try { const r = await installPlugin(app); app.ui.dialog({ title: 'Studio plugin installed', body: el('div', { style: 'max-width:460px' }, el('div', {}, 'Installed to:'), el('div', { class: 'vf-hint' }, r.file), el('ol', { class: 'vf-list' }, el('li', {}, 'Restart Roblox Studio (or open it) and open your place.'), el('li', {}, 'Here: Roblox → Live Link to Studio.'), el('li', {}, 'In Studio: Plugins tab → Vertex Forge → Live Link. Studio may ask to let the plugin connect to localhost: allow it.'), el('li', {}, 'Your scene shows up in Workspace → VertexForge and follows your changes. Roblox parts come in as real Parts and are saved with the place. Other meshes come in as a live preview, which Roblox does not save: select them and click Keep to upload them (and their textures) and keep them in the place. They stay linked: moves show straight away, shape and texture changes at the next Keep.'))) }); } catch (e) { app.toast('Could not install the plugin: ' + e.message, 'error'); } } },
      { separator: true },
      { label: (app.robloxCollision?.on ? '✓ ' : '') + 'Show Collision', tip: 'Draw roughly what Studio builds for each object\'s collision (set per object in the Object tab: Default, Hull, Box, Precise).', action: () => { app.robloxCollision.show(!app.robloxCollision.on); app.events.emit('extensions'); } },
      { label: 'Avatar', tip: 'Tools for Roblox avatar accessories (hats, hair, face, back items…).', submenu: [
        { label: (app.robloxAvatar?.on ? '✓ ' : '') + 'Show Reference Body', tip: 'A stand-in Roblox body with its attachment points, and each accessory\'s allowed box (green fits, red sticks out).', action: () => { try { app.robloxAvatar.show(!app.robloxAvatar.on); } catch (e) { app.toast(e.message, 'error'); } app.events.emit('extensions'); } },
        { label: 'Body Scale', tip: 'Which of Roblox\'s size limits apply: Normal, Slender or Classic.', submenu: BODY_SCALES.map((s) => ({ label: ((app.settings.get('robloxBodyScale') || 'Normal') === s ? '✓ ' : '') + s, action: () => { app.settings.set('robloxBodyScale', s); app.events.emit('extensions'); } })) },
        { separator: true },
        { label: 'Make Accessory', tip: 'Set the selected object\'s accessory type and move it to its attachment on the reference body.', submenu: Object.entries(ACCESSORY_TYPES).map(([k, t]) => ({ label: t.label, action: () => makeAccessory(app, k) })) },
        { label: 'Move to Attachment', tip: 'Centre the selected accessories in their allowed box on the reference body.', action: () => { const objs = app.sm.selection.filter((o) => accessoryOf(o)); if (!objs.length) return app.toast('Select an accessory first (Object tab → Roblox → Accessory).', 'error'); for (const o of objs) moveToAttachment(o, app.settings.get('robloxBodyScale') || 'Normal'); app.sm.transformsCommitted(objs); app.commit('Move to attachment'); app.robloxAvatar.schedule(); } },
        { label: 'Check Accessories…', tip: 'Check accessories against Roblox\'s rules: triangles, one material, texture size, watertight, size and position.', action: () => showAccessoryCheck(app) },
      ] },
      { label: 'Check Triangles & Sizes', tip: `Lists objects over ${TRI_LIMIT.toLocaleString()} triangles or 2048 studs.`, action: () => showCheck(app) },
      { separator: true },
      { label: (studs ? '✓ ' : '') + 'Grid in Studs', tip: 'Floor grid and grid snapping in studs (1 stud = 0.28 m).', action: () => { app.settings.set('gridUnit', studs ? 'm' : 'stud'); app.events.emit('extensions'); } },
    ];
  },
};

function makeAccessory(app, type) {
  const objs = app.sm.selection.filter((o) => o.isMesh);
  if (!objs.length) return app.toast('Select the mesh to make into an accessory first.', 'error');
  app.commands.run('roblox_set_accessory', { objects: objs.map((o) => o.userData.vf.id), type, move: true })
    .then(() => { if (!app.robloxAvatar.on) { app.robloxAvatar.show(true); app.events.emit('extensions'); } app.ui.renderProperties?.(); })
    .catch((e) => app.toast(e.message, 'error'));
}

function showAccessoryCheck(app) {
  const objs = app.sm.objects.filter((o) => accessoryOf(o));
  if (!objs.length) return app.toast('No accessories yet: select a mesh, then Roblox → Avatar → Make Accessory.', 'error');
  const rows = objs.map((o) => checkAccessory(app, o));
  const body = el('div', { style: 'min-width:460px;max-width:620px;max-height:60vh;overflow:auto' },
    ...rows.map((r) => el('div', { style: 'margin-bottom:10px' },
      el('b', {}, `${r.ok ? '✓' : '✗'} ${r.name}`, el('span', { class: 'vf-hint' }, ` · ${r.type} at ${r.attachment} · ${r.scale} body`)),
      el('ul', { class: 'vf-list' }, ...r.items.map((i) => el('li', { style: `color:${i.ok ? 'var(--ok)' : i.warn ? 'var(--accent)' : 'var(--danger)'}` }, (i.ok ? '✓ ' : i.warn ? '! ' : '✗ ') + i.text))))),
    el('div', { class: 'vf-hint' }, 'Roblox checks more when you upload (Studio\'s Accessory Fitting Tool and validation). The reference body is an approximation.'));
  app.ui.dialog({ title: 'Accessory check', body });
}

async function installPlugin(app) {
  if (!app.native?.robloxInstallPlugin) throw new Error('Installing the plugin needs the desktop app.');
  return app.native.robloxInstallPlugin();
}

async function toggleLink(app) {
  try {
    const r = await app.robloxLink.setActive(!app.robloxLink.active);
    app.toast(r.on ? `Studio live link on (port ${r.port}). In Studio click Vertex Forge → Live Link.` : 'Studio live link off', 'ok', 6000);
  } catch (e) { app.toast('Live link: ' + e.message, 'error'); }
}

function showCheck(app) {
  const r = robloxCheck(app);
  const line = (x) => el('li', {}, `${x.name}: ${x.tris.toLocaleString()} triangles, ${x.size.join(' × ')} studs${x.tris > TRI_LIMIT ? ` → exported as ${x.parts} parts` : ''}`);
  const body = el('div', { style: 'min-width:420px;max-height:60vh;overflow:auto' },
    el('div', {}, `${r.objects} object(s), ${r.triangles.toLocaleString()} triangles in all.`),
    r.over_limit.length ? el('div', { style: 'margin-top:8px' }, el('b', {}, `Over ${TRI_LIMIT.toLocaleString()} triangles (the Roblox export splits these)`), el('ul', { class: 'vf-list' }, ...r.over_limit.map(line))) : el('div', { class: 'vf-hint', style: 'margin-top:8px' }, `Every object is under ${TRI_LIMIT.toLocaleString()} triangles.`),
    r.over_2048_studs.length ? el('div', { style: 'margin-top:8px' }, el('b', {}, 'Bigger than 2048 studs (split these into smaller objects)'), el('ul', { class: 'vf-list' }, ...r.over_2048_studs.map(line))) : null);
  app.ui.dialog({ title: 'Roblox check', body });
}
