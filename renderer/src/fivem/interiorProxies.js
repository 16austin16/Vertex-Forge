// interiorproxies.meta editor: the list of interior ymaps FiveM gives fixed proxy numbers, in order.
// Comments and everything outside <proxies> are kept as they were.
import { sceneData } from './model.js';
import { sanitizeName } from './xml/xmlUtil.js';
import { h } from './panel.js';

export const DEFAULT_START = 2525;
const NEW_FILE = `<?xml version="1.0" encoding="UTF-8"?>\n<SInteriorOrderData>\n\t<startFrom value="${DEFAULT_START}" />\n\t<proxies>\n\t</proxies>\n</SInteriorOrderData>\n`;
const FILE = 'interiorproxies.meta';
const DATA_LINE = `data_file 'INTERIOR_PROXY_ORDER_FILE' '${FILE}'`;
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const baseName = (p) => String(p).split(/[\\/]/).pop();
const dirName = (p) => String(p).replace(/[\\/][^\\/]*$/, '');
/** Ymap name as the meta wants it: no folder, no .ymap. */
export const proxyName = (s) => baseName(String(s).trim()).replace(/\.ymap(\.xml)?$/i, '').trim();
/** Name of the ymap this scene exports. */
export const sceneYmap = (app) => { const d = sceneData(app); return sanitizeName(d.ymapName || `${d.prefix}_milo_`); };

/** @returns {{ startFrom:number, list:Array<{name?:string, comment?:string}>, source:string }} */
export function parseProxies(text) {
  const doc = new DOMParser().parseFromString(text.replace(/^\uFEFF/, ''), 'application/xml');
  const err = doc.querySelector('parsererror');
  if (err) throw new Error('This file is not valid XML: ' + err.textContent.replace(/\s+/g, ' ').slice(0, 160));
  if (doc.documentElement.tagName !== 'SInteriorOrderData') throw new Error(`Not an interiorproxies.meta (it starts with <${doc.documentElement.tagName}>)`);
  const list = [];
  for (const n of doc.querySelector('proxies')?.childNodes || []) {
    if (n.nodeType === 8) list.push({ comment: n.nodeValue.trim() });
    else if (n.nodeType === 1 && n.textContent.trim()) list.push({ name: n.textContent.trim() });
  }
  return { startFrom: parseInt(doc.querySelector('startFrom')?.getAttribute('value'), 10), list, source: text };
}

export function writeProxies({ startFrom, list, source }) {
  let s = source || NEW_FILE;
  const nl = s.includes('\r\n') ? '\r\n' : '\n';
  const body = list.map((x) => `\t\t${x.comment !== undefined ? `<!-- ${x.comment.replace(/--/g, '—')} -->` : `<Item>${esc(x.name)}</Item>`}${nl}`).join('');
  const block = `<proxies>${nl}${body}\t</proxies>`;
  // a commented-out <proxies> must not be taken for the real one
  const put = (re, text, fallback) => {
    const safe = s.replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length)), m = re.exec(safe);
    if (m) s = s.slice(0, m.index) + text + s.slice(m.index + m[0].length);
    else s = s.replace(/<\/SInteriorOrderData>/, () => `\t${text}${nl}</SInteriorOrderData>`);
  };
  put(/<startFrom\b[^>]*?(\/>|>[\s\S]*?<\/startFrom>)/, `<startFrom value="${startFrom}" />`);
  put(/<proxies\s*\/>|<proxies\s*>[\s\S]*?<\/proxies>/, block);
  return s;
}

export function checkProxies({ startFrom, list }) {
  const out = [], seen = new Map();
  if (!Number.isInteger(startFrom) || startFrom < 0) out.push('Start from must be a whole number');
  for (const { name } of list) {
    if (name === undefined) continue;
    const k = name.toLowerCase();
    if (seen.has(k)) out.push(`"${name}" is listed more than once`);
    seen.set(k, 1);
    if (/\.ymap$/i.test(name)) out.push(`"${name}": leave out .ymap`);
    if (/\s/.test(name)) out.push(`"${name}" has a space in it`);
  }
  return out;
}

/** Add names not already there. @returns {{added:string[], already:string[]}} */
export function addProxies(data, names) {
  const have = new Set(data.list.filter((x) => x.name).map((x) => x.name.toLowerCase())), added = [], already = [];
  for (const raw of names) {
    const n = proxyName(raw);
    if (!n) continue;
    if (have.has(n.toLowerCase())) { already.push(n); continue; }
    have.add(n.toLowerCase()); data.list.push({ name: n }); added.push(n);
  }
  return { added, already };
}

const noComments = (lua) => lua.replace(/--\[\[[\s\S]*?\]\]/g, '').replace(/--[^\n]*/g, '');
/** Does the resource's manifest load the file? { path, ok, text } (path null = no manifest there). */
export async function checkManifest(app, metaPath) {
  for (const n of ['fxmanifest.lua', '__resource.lua']) {
    const path = `${dirName(metaPath)}/${n}`;
    if (!(await app.native.exists(path))) continue;
    const text = await app.native.readFile(path, 'utf8'), code = noComments(text), f = baseName(metaPath).replace(/[.]/g, '\\.');
    const data = new RegExp(`data_file\\s*\\(?\\s*['"]INTERIOR_PROXY_ORDER_FILE['"]\\s*\\)?\\s*\\(?\\s*['"](\\./)?${f}['"]`).test(code);
    const files = new RegExp(`\\bfiles?\\b\\s*\\(?\\s*(\\{[^}]*)?['"](\\./)?(${f}|\\*\\.meta|\\*\\*/\\*(\\.meta)?)['"]`).test(code);
    return { path, ok: data && files, data, files, text };
  }
  return { path: null, ok: false };
}
export async function fixManifest(app, metaPath) {
  const m = await checkManifest(app, metaPath);
  if (m.ok) return m;
  const name = baseName(metaPath), nl = m.text?.includes('\r\n') ? '\r\n' : '\n';
  if (!m.path) await app.native.writeFile(`${dirName(metaPath)}/fxmanifest.lua`, `fx_version 'cerulean'\ngame 'gta5'\n\nthis_is_a_map 'yes'\n\nfiles {\n  '${name}',\n}\n\n${DATA_LINE.replace(FILE, name)}\n`);
  else {
    await app.native.writeFile(m.path + '.bak', m.text);
    let t = m.text.replace(/\s*$/, '') + nl;
    if (!m.files) t += `${nl}files {${nl}  '${name}',${nl}}${nl}`;
    if (!m.data) t += `${nl}${DATA_LINE.replace(FILE, name)}${nl}`;
    await app.native.writeFile(m.path, t);
  }
  return checkManifest(app, metaPath);
}

async function load(app, path) {
  return (await app.native.exists(path)) ? parseProxies(await app.native.readFile(path, 'utf8')) : { startFrom: DEFAULT_START, list: [], source: '' };
}
async function store(app, path, data) {
  const text = writeProxies(data);
  parseProxies(text);
  if (await app.native.exists(path)) await app.native.writeFile(path + '.bak', await app.native.readFile(path, 'utf8'));
  await app.native.writeFile(path, text);
  data.source = text;
}

export function registerInteriorProxyCommands(app, R) {
  R({
    name: 'interior_proxies',
    description: 'Read or edit an interiorproxies.meta (FiveM INTERIOR_PROXY_ORDER_FILE). With only path it reads. add / remove take ymap names without .ymap; add_scene adds this scene\'s ymap. Edits keep a .bak and are written straight away. fix_manifest adds the lines that load it to the fxmanifest.lua beside it.',
    params: { path: 'string? default: the last file used', add: 'string[]?', add_scene: 'bool?', remove: 'string[]?', start_from: 'int?', fix_manifest: 'bool?' },
    run: async (a, p) => {
      const path = p.path || a.settings.get('interiorProxies');
      if (!path) throw new Error('path required');
      const edit = p.add?.length || p.add_scene || p.remove?.length || p.start_from != null;
      if (!edit && !p.fix_manifest && !(await a.native.exists(path))) throw new Error('File not found: ' + path);
      const d = await load(a, path);
      const r = {};
      if (edit) {
        if (p.remove?.length) { const gone = new Set(p.remove.map((n) => proxyName(n).toLowerCase())); const n = d.list.length; d.list = d.list.filter((x) => !x.name || !gone.has(x.name.toLowerCase())); r.removed = n - d.list.length; }
        Object.assign(r, addProxies(d, [...(p.add || []), ...(p.add_scene ? [sceneYmap(a)] : [])]));
        if (p.start_from != null) d.startFrom = +p.start_from;
        if (!Number.isInteger(d.startFrom) || d.startFrom < 0) throw new Error('start_from must be a whole number');
        await store(a, path, d);
        a.settings.set('interiorProxies', path);
      }
      const m = p.fix_manifest ? await fixManifest(a, path) : await checkManifest(a, path);
      return { path, start_from: d.startFrom, proxies: d.list.filter((x) => x.name).map((x) => x.name), problems: checkProxies(d), manifest: { path: m.path, loads_it: m.ok }, ...r };
    },
  });
}

/** All .ymap names under a folder. */
async function findYmaps(app, dir, depth = 5) {
  const out = [];
  let names = [];
  try { names = await app.native.list(dir); } catch { return out; }
  for (const n of names) {
    if (/\.ymap$/i.test(n)) out.push(n);
    else if (depth && n !== 'node_modules' && !/\.[a-z0-9]{1,5}$/i.test(n) && n[0] !== '.') out.push(...await findYmaps(app, `${dir}/${n}`, depth - 1));
  }
  return out;
}

export async function interiorProxiesDialog(app) {
  let path = app.settings.get('interiorProxies') || '', data = null, manifest = null, dirty = false;
  const tip = (t, n) => { n.dataset.tip = t; return n; };
  const btn = (l, fn, t) => tip(t, h('button', { class: 'vf-btn', onclick: fn }, l));
  const body = h('div', { style: 'min-width:560px' });
  const msg = h('div', { class: 'vf-hint' });
  const fail = (e) => app.toast(String(e.message || e), 'error', 7000);
  const mine = () => sceneYmap(app);
  const open = async (p) => {
    const d = await load(app, p);
    path = p; data = d; dirty = false;
    app.settings.set('interiorProxies', p);
    manifest = await checkManifest(app, p);
  };
  // replacing the dialog's contents is the only way unsaved edits could be lost while it is open
  const leave = async () => !dirty || window.confirm('Discard the changes that are not saved?');
  const note = (r) => { if (r.added.length) dirty = true; app.toast([r.added.length && `Added ${r.added.join(', ')}`, r.already.length && `Already there: ${r.already.join(', ')}`].filter(Boolean).join('. ') || 'Nothing to add', r.added.length ? 'ok' : 'warn', 4000); };
  let from = -1;

  const draw = () => {
    body.replaceChildren();
    body.append(h('div', { class: 'vf-hint' }, 'Lists the interiors your server adds, so the game numbers them the same for every player. Use one interiorproxies.meta for the whole server.'));
    body.append(h('div', { class: 'vf-row' }, h('label', {}, 'File'), h('div', { class: 'vf-vec', style: 'display:flex;gap:6px' },
      h('input', { class: 'vf-input', readonly: true, value: path, placeholder: 'Open your server\'s file, or make a new one' }),
      btn('Open…', async () => { if (!(await leave())) return; try { const p = (await app.native.openDialog({ title: 'Open interiorproxies.meta', defaultPath: path || undefined, filters: [{ name: 'Interior proxies', extensions: ['meta', 'xml'] }] }))?.[0]; if (p) { await open(p); draw(); } } catch (e) { fail(e); } }, 'Open an interiorproxies.meta, e.g. the one already on your server.'),
      btn('New…', async () => { if (!(await leave())) return; try { const p = await app.native.saveDialog({ title: 'New interiorproxies.meta', defaultPath: FILE, filters: [{ name: 'Interior proxies', extensions: ['meta'] }] }); if (p) { await open(p); draw(); } } catch (e) { fail(e); } }, 'Make a new file in a resource folder. Only if your server has none yet.'))));
    if (!data) return;
    const start = h('input', { class: 'vf-input', type: 'number', value: data.startFrom });
    start.addEventListener('input', () => { data.startFrom = start.value === '' ? NaN : +start.value; dirty = true; problems(); });
    body.append(tip('The number the first entry gets. It must come after the game\'s own interiors. Keep the value your file already has.', h('div', { class: 'vf-row' }, h('label', {}, 'Start from'), start)));
    const list = h('div', { style: 'max-height:38vh;overflow:auto;border:1px solid var(--border,#444);margin:6px 0' });
    let n = 0;
    data.list.forEach((x, i) => {
      const line = h('div', { draggable: 'true', style: 'display:flex;gap:6px;align-items:center;padding:2px 6px;cursor:grab' },
        h('span', { style: 'width:44px;opacity:.5;text-align:right' }, x.name ? String((data.startFrom || 0) + n++) : ''),
        h('span', { style: `flex:1;user-select:text;${x.name ? (x.name.toLowerCase() === mine().toLowerCase() ? 'color:#3ddc6f' : '') : 'opacity:.55;font-style:italic'}` }, x.name ?? `# ${x.comment}`),
        btn('✕', () => { data.list.splice(i, 1); dirty = true; draw(); }, 'Remove this entry.'));
      line.addEventListener('dragstart', () => { from = i; });
      line.addEventListener('dragover', (e) => e.preventDefault());
      line.addEventListener('drop', (e) => { e.preventDefault(); if (from < 0 || from === i) return; const [m] = data.list.splice(from, 1); data.list.splice(i, 0, m); from = -1; dirty = true; draw(); });
      list.append(line);
    });
    if (!data.list.length) list.append(h('div', { class: 'vf-hint', style: 'padding:6px' }, 'Empty'));
    body.append(list);
    const add = h('textarea', { class: 'vf-input', rows: 1, style: 'flex:1;resize:vertical', placeholder: 'ymap names, one per line' });
    const doAdd = () => { if (add.value.trim()) { note(addProxies(data, add.value.split(/[\n,;]+/))); draw(); } };
    add.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doAdd(); } });
    body.append(h('div', { style: 'display:flex;gap:6px' }, add, btn('Add', doAdd, 'Add the typed names (Enter). Leave out .ymap. Shift+Enter starts another line.')));
    body.append(h('div', { class: 'vf-btns' },
      btn(`Add this MLO (${mine()})`, () => { note(addProxies(data, [mine()])); draw(); }, 'Adds the ymap this scene exports.'),
      btn('Add from folder…', async () => {
        try {
          const dir = await app.native.folderDialog({ title: 'Folder with ymaps (a resource, or all of them)' });
          if (!dir) return;
          const have = new Set(data.list.map((x) => x.name?.toLowerCase())), names = [...new Set((await findYmaps(app, dir)).map(proxyName))].filter((x) => !have.has(x.toLowerCase())).sort();
          const pick = names.filter((x) => /milo|interior|mlo/i.test(x));
          if (!pick.length) { app.toast(names.length ? 'No new ymaps named like an interior. Type the names instead.' : 'No ymaps there that are not already listed', 'warn', 5000); return; }
          if (window.confirm(`Add ${pick.length} interior ymap(s)?\n\n${pick.slice(0, 40).join('\n')}`)) { note(addProxies(data, pick)); draw(); }
        } catch (e) { fail(e); }
      }, 'Finds the .ymap files in a folder and adds the ones named like interiors (milo, mlo, interior).'),
      btn('Remove duplicates', () => { const seen = new Set(), k = data.list.length; data.list = data.list.filter((x) => { if (!x.name) return true; const l = x.name.toLowerCase(); if (seen.has(l)) return false; seen.add(l); return true; }); if (k !== data.list.length) dirty = true; draw(); }, 'Keeps the first of every name that is listed more than once.')));
    const man = h('div', { class: 'vf-hint' });
    if (manifest?.ok) man.append('✔ The resource\'s manifest loads this file.');
    else man.append('⚠ ', manifest?.path ? 'The resource\'s manifest does not load this file. ' : 'There is no fxmanifest.lua beside this file. ', btn('Fix it', async () => { try { manifest = await fixManifest(app, path); draw(); } catch (e) { fail(e); } }, 'Adds the files and data_file lines (a .bak of the old manifest is kept). Makes a manifest if there is none.'));
    body.append(man, msg);
    problems();
  };
  const problems = () => { const p = checkProxies(data); msg.textContent = p.length ? '⚠ ' + p.slice(0, 6).join('. ') : ''; };
  if (path) { try { if (await app.native.exists(path)) await open(path); else path = ''; } catch (e) { fail(e); path = ''; } }
  draw();
  for (;;) {
    const ok = await app.ui.dialog({ title: 'Interior proxies', body, buttons: [{ label: 'Close', value: false }, { label: 'Save', value: true, primary: true }] });
    if (!ok) { if (dirty && !window.confirm('Close without saving the changes?')) continue; return; }
    if (!data) { app.toast('Open or make a file first', 'warn'); continue; }
    if (!Number.isInteger(data.startFrom) || data.startFrom < 0) { app.toast('Start from must be a whole number', 'warn'); continue; }
    try { await store(app, path, data); dirty = false; app.toast('Saved. Restart the server, and have players reopen FiveM.', 'ok', 6000); return; } catch (e) { fail(e); }
  }
}
