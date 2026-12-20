// FiveM / GTA V mode — optional extension (enabled by the `fivemMode` setting).
// Commands work in GTA coordinates (Z-up). See model.js for the per-object / scene data schema.
import { LightPreview, registerLightCommands, lightMenu } from './lights.js';
import { PortalArrows } from './portalArrows.js';
import { getFivem, HELPER_TYPES, COLLISION_MATERIALS, sceneData, resetSceneData, fivemType } from './model.js';
import { registerFivemCommands } from './commands.js';
import { interiorProxiesDialog } from './interiorProxies.js';
import { styleAll, refreshStyles } from './style.js';
import {
  renderPanel, badgeFor, run, createRoomDialog, portalFromQuadDialog, placeEntityDialog, wallDialog, lodDialog,
  checkMeshDialog, validateDialog, sceneDialog, exportDialog,
} from './panel.js';

const state = { savedGrid: null, unsub: [] };

function safeToast(app, msg, kind) { try { app.toast(msg, kind); } catch { /* UI not built yet (startup) */ } }

function enabled(app) { return !!app.settings.get('fivemMode'); }

function toggleVisible(app, types) {
  const objs = app.sm.objects.filter((o) => types.includes(fivemType(o)) && getFivem(o));
  if (!objs.length) { app.toast('Nothing to toggle', 'warn'); return; }
  const show = objs.some((o) => !o.visible);
  objs.forEach((o) => (o.visible = show));
  app.events.emit('scene');
  app.viewport.requestRender();
}

const sel = (app) => app.sm.selection.map((o) => o.name);
const needSel = (app, fn) => () => (app.sm.selection.length ? fn() : app.toast('Select objects first', 'warn'));
const COMMON_MATERIALS = ['CONCRETE', 'BRICK', 'TARMAC', 'METAL_SOLID_SMALL', 'METAL_SOLID_MEDIUM', 'WOOD_SOLID_MEDIUM', 'GLASS_SHOOT_THROUGH', 'GLASS_BULLETPROOF', 'CARPET_SOLID', 'LINOLEUM', 'CERAMIC', 'PLASTER_SOLID', 'GRASS', 'DIRT_TRACK'];

export default {
  id: 'fivem',
  name: 'FiveM / GTA V',
  menuLabel: 'FiveM',
  settingKey: 'fivemMode',

  init(app) {
    registerFivemCommands(app);
    app.portalArrows = new PortalArrows(app);
    app.lights = new LightPreview(app);
    app.lightMenu = () => lightMenu(app);
    registerLightCommands(app);
    // keep helper looks applied after undo / load (materials are rebuilt then)
    state.unsub.push(app.events.on('scene', () => { if (enabled(app)) refreshStyles(app); }));
  },

  onEnable(app) {
    if (app.settings.get('robloxMode')) app.settings.set('robloxMode', false); // one game mode at a time
    const g = app.settings.get('gridSize');
    if (g !== 1) { state.savedGrid = g; app.settings.set('gridSize', 1); }
    sceneData(app);
    const n = styleAll(app);
    app.portalArrows?.queue();
    app.viewport?.requestRender?.();
    safeToast(app, `FiveM mode enabled — commands use GTA coordinates (Z-up)${n ? ` · styled ${n} helper objects` : ''}`, 'ok');
  },

  onDisable(app) {
    app.portalArrows?.queue();
    if (state.savedGrid != null) { app.settings.set('gridSize', state.savedGrid); state.savedGrid = null; }
    safeToast(app, 'FiveM mode disabled');
  },

  menu(app) {
    return [
      { label: 'Set Type', submenu: [
        ...['drawable', 'collision', 'room', 'portal', 'entity', 'lod', 'exterior', 'exterior_col'].map((t) => ({ label: t[0].toUpperCase() + t.slice(1), action: needSel(app, () => run(app, 'fivem_set_type', { objects: sel(app), type: t })) })),
        { separator: true },
        { label: 'Clear FiveM data', action: needSel(app, () => run(app, 'fivem_clear', { objects: sel(app) })) },
      ] },
      { separator: true },
      { label: 'Create Room from Selection…', action: needSel(app, () => createRoomDialog(app, sel(app))) },
      { label: 'Create Portal from Selection…', action: needSel(app, () => portalFromQuadDialog(app, app.sm.active)) },
      { label: 'Fix Portal Winding', action: () => run(app, 'fivem_fix_portals', {}, (r) => `Fixed ${r.fixed.length} portal(s)`) },
      { label: 'Assign Objects to Rooms', action: () => run(app, 'fivem_assign_rooms', {}, (r) => `Assigned ${r.assigned.length}, unassigned ${r.unassigned.length}${r.skipped_shells.length ? `; left in limbo: ${r.skipped_shells.map((x) => x.name + (x.room ? ` (still set to ${x.room})` : '')).join(', ')}` : ''}`) },
      { separator: true },
      { label: 'Add Light', submenu: lightMenu(app) },
      { label: 'Place Entity…', action: () => placeEntityDialog(app) },
      { label: 'Show Real Prop Models', action: () => run(app, 'fivem_show_models', {}, (r) => `Showing ${r.shown.length} model(s)${r.failed.length ? `; not found: ${r.failed.map((f) => f[0]).join(', ')}` : ''}`) },
      { label: 'Wall with Openings…', action: () => wallDialog(app) },
      { separator: true },
      { label: 'Make Collision from Selection', action: needSel(app, () => run(app, 'fivem_make_collision', { objects: sel(app) }, (r) => `Collision: ${r.map((x) => x.name).join(', ')}`)) },
      { label: 'Collision Material', submenu: [
        ...COMMON_MATERIALS.filter((m) => COLLISION_MATERIALS.includes(m)).map((m) => ({ label: m, action: needSel(app, () => Promise.all(sel(app).map((o) => run(app, 'fivem_set_collision_material', { object: o, material: m }))).then(() => app.toast(`Material ${m}`, 'ok'))) })),
      ] },
      { label: 'Generate LODs…', action: needSel(app, () => lodDialog(app, app.sm.active)) },
      { label: 'Exterior Shell from Rooms', action: () => run(app, 'fivem_make_exterior_shell', { objects: sel(app).length ? sel(app) : undefined }, (r) => `Exterior shell "${r.name}": ${r.faces} faces`) },
      { separator: true },
      { label: 'Check Mesh (GTA coords)…', action: needSel(app, () => checkMeshDialog(app, app.sm.active)) },
      { label: 'Nudge Z-fighting Faces', action: needSel(app, () => run(app, 'nudge_coplanar', { object: app.sm.active.name }, (r) => `Moved ${r.moved_faces} faces (${r.pairs} pairs)`)) },
      { label: 'Re-weld & Fix Normals', action: needSel(app, () => run(app, 'recompute_normals_region', { object: app.sm.active.name }, (r) => `Welded ${r.welded}, flipped ${r.flipped}`)) },
      { label: 'Snap Boundary to Neighbours', action: needSel(app, () => run(app, 'snap_boundary', { object: app.sm.active.name }, (r) => `Snapped ${r.snapped_to_vertex}, split ${r.split_edges}, projected ${r.projected_to_edge}`)) },
      { separator: true },
      { label: 'Show/Hide Rooms & Portals', action: () => toggleVisible(app, ['room', 'portal']) },
      { label: 'Show/Hide Collision', action: () => toggleVisible(app, ['collision', 'exterior_col']) },
      { label: 'Show/Hide Exterior Shell', action: () => toggleVisible(app, ['exterior']) },
      { label: 'Show/Hide Entity Markers', action: () => toggleVisible(app, ['entity']) },
      { label: 'Show/Hide LODs', action: () => toggleVisible(app, ['lod']) },
      { separator: true },
      { label: 'Fix Names (lowercase + prefix)', action: () => run(app, 'fivem_fix_names', {}, (r) => `Renamed ${r.renamed.length}`) },
      { label: 'Validate…', action: () => validateDialog(app) },
      { label: 'Scene Settings…', action: () => sceneDialog(app) },
      { label: 'Interior Proxies…', action: () => interiorProxiesDialog(app) },
      { label: 'Export FiveM Resource…', action: () => exportDialog(app) },
    ];
  },

  panel: {
    title: 'FiveM',
    render(app, el) { renderPanel(app, el); },
  },

  /** Rooms, portals, collision and entity markers stay out of generic OBJ/GLB/... exports. */
  filterExport(app, obj, opts = {}) {
    if (opts.includeFivemHelpers) return true;
    const t = getFivem(obj)?.type;
    return !(t && HELPER_TYPES.includes(t));
  },

  decorateOutliner(app, obj) { return badgeFor(obj); },

  serialize(app) { return { ...sceneData(app) }; },
  deserialize(app, json) { resetSceneData(app, json); if (enabled(app)) styleAll(app); },
};
