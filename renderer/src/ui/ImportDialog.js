// Import window: pick a file or a GTA V prop, choose where it goes (GTA world coordinates or where you're
// looking), and set the per-format options.
import { el, section, row } from './dom.js';
import { dirOf } from '../io/texturePull.js';
import { isGtaXml } from '../io/gtaXmlImport.js';
import { isYbnXml } from '../io/ybnImport.js';
import { isYmapXml, ymapContents } from '../io/ymapImport.js';

const EXTS = ['obj', 'glb', 'gltf', 'fbx', 'stl', 'ply', 'xml'];

function kindOf(path) {
  if (!path) return null;
  if (isYmapXml(path)) return 'ymap';
  if (isGtaXml(path)) return 'gtaxml';
  if (isYbnXml(path)) return 'ybn';
  if (/\.(ybn|ydr|yft|ydd|ymap|ytd|ytyp)$/i.test(path)) return 'binary';
  const ext = path.split('.').pop().toLowerCase();
  return EXTS.includes(ext) && ext !== 'xml' ? 'model' : null;
}

const KIND_LABEL = {
  occl: 'GTA occlusion map (.ymap.xml): occluder boxes and meshes, as see-through reference objects that are never exported',
  ymap: 'GTA map placement (.ymap.xml): places every object at its real position',
  gtaxml: 'GTA model (.ydr / .yft / .ydd .xml): mesh, materials and textures',
  ybn: 'GTA collision (.ybn.xml): collision shapes with their materials',
  binary: 'This is a binary GTA file. Export it as XML in CodeWalker (RPF Explorer → Export XML), then import the .xml file.',
  model: '3D model file',
};

export async function showImportDialog(ui, preset = {}) {
  const a = ui.app;
  const S = a.settings;
  const st = {
    source: preset.source || 'file',
    path: preset.path || '',
    prop: preset.prop || '',
    world: preset.world ?? S.get('importWorldCoords') ?? false,
  };

  const inp = (value, attrs = {}) => { const i = el('input', { class: 'vf-input', value, ...attrs }); i.addEventListener('keydown', (e) => { if (e.key !== 'Enter' && e.key !== 'Escape') e.stopPropagation(); }); return i; };
  const tip = (text, node) => { node.dataset.tip = text; return node; };

  // ---- source ----
  const path = inp(st.path, { placeholder: 'Choose a file…', style: 'flex:1' });
  const browse = el('button', { class: 'vf-btn', onclick: async () => {
    const p = (await a.native.openDialog({ title: 'Import', defaultPath: S.get('importDir') || undefined, filters: [{ name: 'All supported', extensions: EXTS }, { name: 'GTA XML (CodeWalker)', extensions: ['xml'] }, { name: 'All files', extensions: ['*'] }] }))?.[0];
    if (p) { S.set('importDir', dirOf(p)); path.value = p; refresh(); }
  } }, 'Browse…');
  const prop = inp(st.prop, { placeholder: 'e.g. prop_dumpster_01a' });
  const srcSel = el('select', { class: 'vf-select' }, el('option', { value: 'file' }, 'File'), el('option', { value: 'prop' }, 'GTA V prop (by name, from your game)'));
  srcSel.value = st.source;
  const kindInfo = el('div', { class: 'vf-hint' });

  // ---- placement ----
  const world = el('input', { type: 'checkbox', class: 'vf-check', checked: st.world });
  const worldHint = el('div', { class: 'vf-hint' });
  const x = inp('', { placeholder: 'X' }), y = inp('', { placeholder: 'Y' }), z = inp('', { placeholder: 'Z' }), heading = inp('0', { placeholder: 'heading °' });
  for (const i of [x, y, z]) i.className = 'vf-input';
  const posRow = el('div', { class: 'vf-vec' }, x, y, z);

  // ---- file options ----
  const up = el('select', { class: 'vf-select' }, el('option', { value: 'auto' }, 'Auto (Z up for OBJ/FBX/STL, Y up for glTF)'), el('option', { value: 'Y' }, 'Y up'), el('option', { value: 'Z' }, 'Z up'));
  const scale = inp('1');

  // ---- ymap options ----
  const radius = inp(String(S.get('importYmapRadius') ?? 100)), max = inp('150'), around = el('select', { class: 'vf-select' }, el('option', { value: 'camera' }, 'The camera'), el('option', { value: 'mlo' }, 'The MLO origin (FiveM scene)'), el('option', { value: 'all' }, 'Everything (no limit by distance)'));
  const hires = el('input', { type: 'checkbox', class: 'vf-check', checked: false });

  const body = el('div', { style: 'min-width:520px' });
  const sect = {
    file: section('Source', row('From', srcSel), row('File', path, browse), kindInfo),
    prop: section('Source', row('From', srcSel.cloneNode(false)), row('Prop name', prop)),
    place: section('Placement',
      tip('On: use GTA world coordinates (the position entered below, or the positions stored in the file for a map). Off: drop it where the camera is looking.', row('Import at world coordinates', world)),
      worldHint,
      row('GTA position', posRow), row('Heading °', heading)),
    model: section('File options', row('Up axis', up), row('Scale', scale)),
    ymap: section('Map options', row('Around', around), row('Radius m', radius), row('Max objects', max), row('High-res textures', hires),
      el('div', { class: 'vf-hint' }, 'Reads the models from your linked GTA V install. Each model is loaded once and reused for every copy. Interior instances (MLOs) and LOD copies are skipped.')),
  };

  // what a ymap holds decides which options make sense (occlusion maps place no objects)
  const contents = new Map(); // path -> counts | null while reading
  const peek = (p) => {
    if (contents.has(p)) return contents.get(p);
    contents.set(p, null);
    a.native.readFile(p, 'utf8').then((x) => { contents.set(p, ymapContents(x)); if (path.value === p) refresh(); }).catch(() => {});
    return null;
  };

  const refresh = () => {
    st.source = srcSel.value;
    let kind = st.source === 'prop' ? 'prop' : kindOf(path.value);
    const info = kind === 'ymap' ? peek(path.value) : null;
    if (info && !info.entities && info.boxes + info.models) kind = 'occl';
    const ym = kind === 'ymap';
    body.innerHTML = '';
    body.append(st.source === 'prop' ? section('Source', row('From', srcSel), row('Prop name', prop), el('div', { class: 'vf-hint' }, 'Archetype name from your linked GTA V install (see Library → GTA V Props).')) : sect.file);
    kindInfo.textContent = path.value ? (KIND_LABEL[kind] || 'Unsupported file type') + (kind === 'occl' ? ` (${info.boxes} boxes, ${info.models} meshes)` : '') : '';
    // placement
    const on = world.checked;
    for (const i of [x, y, z, heading]) i.disabled = !on || ym || kind === 'occl';
    posRow.style.opacity = heading.style.opacity = on && !ym && kind !== 'occl' ? '' : '.45';
    worldHint.textContent = kind === 'occl'
      ? (on ? 'The occluders keep their real map positions.' : 'The whole group is moved so it sits where the camera is looking.')
      : ym
      ? (on ? 'Each object goes to its real map position and rotation from the file.' : 'The whole group is moved so it sits where the camera is looking.')
      : on ? (kind === 'gtaxml' || kind === 'prop'
        ? 'Leave the position blank to look up the model\'s real location in your GTA V map files (the first lookup indexes the whole map and takes about a minute). Or type a GTA position (Z is up).'
        : kind === 'ybn' ? 'Leave the position blank to keep the coordinates stored in the file (map collision is already in world coordinates).'
          : 'Leave the position blank to keep the coordinates stored in the file. Fill it in to put the model\'s origin at that GTA point (Z is up).')
        : 'Dropped where the camera is looking, sitting on the surface.';
    body.append(sect.place);
    if (kind === 'model') body.append(sect.model);
    if (ym) body.append(sect.ymap);
  };
  srcSel.addEventListener('change', refresh);
  path.addEventListener('input', refresh);
  world.addEventListener('change', refresh);
  refresh();

  const ok = await ui.dialog({ title: 'Import', body, buttons: [{ label: 'Cancel', value: false }, { label: 'Import', value: true, primary: true }], onOpen: () => { if (st.source === 'prop') prop.focus(); else if (!path.value) browse.focus(); } });
  if (!ok) return null;
  S.set('importWorldCoords', world.checked);
  S.set('importYmapRadius', +radius.value || 0);
  const coord = (i) => (i.value.trim() === '' ? null : +i.value);
  const pos = [coord(x), coord(y), coord(z)];
  const havePos = pos.every((v) => v != null && Number.isFinite(v));
  if (pos.some((v) => v != null) && !havePos) { ui.toast('Enter all three of X, Y and Z (or leave all blank)', 'warn'); return null; }
  return a.importWithOptions({
    source: srcSel.value, path: path.value.trim(), prop: prop.value.trim().toLowerCase(),
    worldCoords: world.checked, gtaPos: havePos ? pos : null, heading: +heading.value || 0,
    upAxis: up.value, scale: +scale.value || 1,
    ymap: { around: around.value, radius: +radius.value || 0, max: +max.value || 150, hires: hires.checked },
  });
}
