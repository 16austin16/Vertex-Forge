// Vertex Forge — Electron main process.
// Responsibilities: window, native file dialogs / fs for the renderer, and the
// local HTTP RPC bridge (127.0.0.1) that the MCP server uses to drive the app.
const { app, BrowserWindow, WebContentsView, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const os = require('os');
const gtaTextures = require('./native/gtaTextures.js');
const updater = require('./native/updater.js');
const ssh = require('./native/ssh.js');
const background = require('./native/background.js');

const BRIDGE_PORT = parseInt(background.arg('bridge-port') || process.env.VF_BRIDGE_PORT || '7878', 10);
let win = null;
const pending = new Map(); // rpc id -> {resolve, reject, timer, inst}

// ---------- tabs: independent copies of the editor in one window ----------
// Each tab is its own renderer (scene, undo, camera, project). The first one is the user's ("main"); MCP clients
// open more with instance_create and pick one with instance_id. All share one session (HTTP cache, localStorage).
const DEFAULT_ID = 'main';
const TAB_H = 30; // the tab strip, shown only while there is more than one tab
const instances = new Map(); // id -> {id, name, view, isDefault, ready, waiters, title, dirty, file, busy, lastCrash}
let activeId = DEFAULT_ID;
let allowClose = false;
let quitting = false; // Quit was chosen: close even if closing the window keeps the app in the tray
const byContents = (wc) => { for (const i of instances.values()) if (i.view.webContents === wc) return i; return null; };
const instOf = (e) => byContents(e.sender) || instances.get(DEFAULT_ID);
const active = () => instances.get(activeId) || instances.get(DEFAULT_ID);
const baseName = (f) => (f ? String(f).replace(/^.*[\\/]/, '') : '');
const tabLabel = (i) => (i.isDefault ? baseName(i.file) || 'Untitled' : i.name);

// ---------- running without a window (native/background.js) ----------
const bg = background.create({
  port: BRIDGE_PORT,
  getWin: () => win,
  tabCount: () => instances.size,
  openUpdate: () => openUpdate(),
  onOptions: () => writeUpdate(),
  dirty: () => [...instances.values()].filter((i) => i.dirty),
  busy: () => [...instances.values()].some((i) => i.busy > 0),
  saveRecovery: () => { for (const i of instances.values()) if (i.dirty) callRenderer('execute_js', { code: 'await app._autosave()' }, 60000, i.id).catch((e) => console.warn('[background]', e.message)); },
  onShown: () => {
    // nothing is drawn while the window is hidden: draw every tab once under the active one, so it can be captured
    for (const i of instances.values()) i.warm = i.id !== activeId;
    layout();
    setTimeout(() => { for (const i of instances.values()) if (i.ready) i.warm = false; layout(); }, 1000);
    instances.get(DEFAULT_ID)?.view.webContents.send('bg:shown');
  },
  quit: () => {
    quitting = true;
    if ([...instances.values()].some((i) => i.dirty)) bg.show(); // the question about unsaved work needs the window
    win?.close();
  },
});
// A native file window can't be answered while nobody sees the app.
const needWindow = () => { if (bg.hidden) throw new Error('Vertex Forge is running in the background, so it cannot ask for a file. Give the full path.'); };

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 950,
    show: !bg.hidden,
    backgroundColor: '#1d1d1d',
    title: 'Vertex Forge',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'tabs-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  Menu.setApplicationMenu(null); // the renderer draws its own menubar
  win.loadFile(path.join(__dirname, 'renderer', 'tabs.html')); // the window's own page is only the tab strip
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('resize', layout);
  win.on('close', (e) => {
    if (allowClose) return;
    if (!quitting && bg.opts.keepOnClose && bg.recent()) { e.preventDefault(); bg.hide(true); return; } // agents are using it
    const dirty = [...instances.values()].filter((i) => i.dirty);
    if (!dirty.length) return;
    e.preventDefault();
    dialog.showMessageBox(win, {
      type: 'warning', title: 'Vertex Forge', buttons: ['Cancel', 'Quit without saving'], defaultId: 0, cancelId: 0,
      message: dirty.length === 1 ? `"${tabLabel(dirty[0])}" has unsaved changes.` : `${dirty.length} tabs have unsaved changes: ${dirty.map((i) => `"${tabLabel(i)}"`).join(', ')}.`,
      detail: dirty.some((i) => i.isDefault) ? 'Quit anyway? Your own tab can be brought back from its last auto-save with File → Recover Last Session.' : 'Quit anyway? Their changes are lost.',
    }).then(({ response }) => {
      quitting = false;
      if (response !== 1) { if (dirty[0] && instances.has(dirty[0].id)) activate(dirty[0].id); return; }
      allowClose = true;
      win?.close();
    });
  });
  win.on('session-end', () => { allowClose = true; });
  win.on('closed', () => { win = null; });
  createInstance({ id: DEFAULT_ID, name: 'My scene', isDefault: true });
}

function createInstance({ id, name, isDefault = false }) {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false, // tabs in the background keep working for MCP clients
      additionalArguments: [`--vf-instance=${id}`, ...(isDefault ? ['--vf-default'] : [])],
    },
  });
  view.setBackgroundColor('#1d1d1d');
  const inst = { id, name, view, isDefault, ready: false, waiters: [], title: 'Vertex Forge', dirty: false, file: null, busy: 0, lastCrash: 0 };
  instances.set(id, inst);
  // drawn once, under the active tab, while it starts: a tab that has never been drawn cannot be captured later
  inst.warm = id !== activeId;
  if (inst.warm) win.contentView.addChildView(view, 1); else win.contentView.addChildView(view);
  layout();
  const wc = view.webContents;
  // A tab only ever shows the app: a dropped file or link, or a link in a page, must not replace it
  // (any page loaded here would get the file and program access of the preload).
  wc.on('will-navigate', (e, url) => { if (url !== wc.getURL()) e.preventDefault(); });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('before-input-event', (e, input) => { // Ctrl+Tab / Ctrl+Shift+Tab: next / previous tab
    if (input.type === 'keyDown' && input.control && input.key === 'Tab' && instances.size > 1) { e.preventDefault(); cycle(input.shift ? -1 : 1); }
  });
  if (process.env.VF_DEVTOOLS) wc.openDevTools({ mode: 'detach' });
  wc.on('render-process-gone', async (_e, d) => {
    if (d.reason === 'clean-exit' || !win || !instances.has(id)) return;
    inst.ready = false;
    for (const [rid, p] of pending) if (p.inst === id) { clearTimeout(p.timer); pending.delete(rid); p.reject(new Error(isDefault ? 'The window crashed' : `The tab "${name}" crashed`)); }
    if (studioOwner === id) closeStudio();
    const again = Date.now() - inst.lastCrash < 30000; // don't loop if it can't start
    inst.lastCrash = Date.now();
    if (again) bg.show();
    if (again) await dialog.showMessageBox(win, { type: 'error', title: 'Vertex Forge', message: d.reason === 'oom' ? `Vertex Forge${isDefault ? '' : ` (tab "${name}")`} ran out of memory.` : `${isDefault ? 'The window' : `The tab "${name}"`} stopped working.`, detail: `It will restart now. ${isDefault ? 'Unsaved work can be brought back with File → Recover Last Session.' : 'Its unsaved work is in its auto-save file (tabs folder of the app data).'}`, buttons: ['Restart'] });
    if (win && instances.has(id)) wc.reload();
  });
  wc.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  pushTabs();
  return inst;
}

function layout() {
  if (!win) return;
  const [w, h] = win.getContentSize();
  const top = instances.size > 1 ? TAB_H : 0;
  for (const i of instances.values()) { i.view.setBounds({ x: 0, y: top, width: w, height: Math.max(0, h - top) }); i.view.setVisible(i.id === activeId || !!i.warm); }
}

function pushTabs() {
  if (!win) return;
  win.webContents.send('tabs:state', {
    active: activeId,
    tabs: [...instances.values()].map((i) => ({ id: i.id, label: tabLabel(i), title: i.title, dirty: i.dirty, busy: i.busy > 0, closable: !i.isDefault })),
  });
}

function activate(id) {
  const inst = instances.get(id);
  if (!inst || !win) return;
  activeId = id;
  win.contentView.addChildView(inst.view); // on top of any tab still being drawn for the first time
  layout();
  win.setTitle(inst.title);
  if (!bg.hidden) inst.view.webContents.focus();
  pushTabs();
}
function cycle(step) {
  const ids = [...instances.keys()];
  activate(ids[(ids.indexOf(activeId) + step + ids.length) % ids.length]);
}

function whenReady(inst, ms = 60000) {
  if (inst.ready) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { inst.waiters = inst.waiters.filter((w) => w !== done); reject(new Error(`The tab "${inst.name}" did not start in time`)); }, ms);
    const done = (err) => { clearTimeout(t); if (err) reject(err); else resolve(); };
    inst.waiters.push(done);
  });
}

// Agent tabs that were open when the app ended (update, quit, crash) are remembered, so an agent that still uses its
// instance_id gets the tab back with its last auto-save or saved project instead of "no such tab".
const tabsFile = () => path.join(app.getPath('userData'), 'tabs', 'tabs.json');
let knownTabs = null;
function tabBook() {
  if (!knownTabs) {
    try { knownTabs = JSON.parse(fs.readFileSync(tabsFile(), 'utf8')); } catch { knownTabs = {}; }
    if (!knownTabs || typeof knownTabs !== 'object' || Array.isArray(knownTabs)) knownTabs = {};
    for (const [id, t] of Object.entries(knownTabs)) if (!/^t[0-9a-f]{6}$/.test(id) || !(Date.now() - t?.time < 7 * 864e5)) { delete knownTabs[id]; if (/^t[0-9a-f]{6}$/.test(id)) fs.promises.rm(tabRecovery(id), { force: true }).catch(() => {}); }
  }
  return knownTabs;
}
function saveTabBook() {
  try { fs.mkdirSync(path.dirname(tabsFile()), { recursive: true }); fs.writeFileSync(tabsFile(), JSON.stringify(tabBook())); } catch (e) { console.warn('[tabs]', e.message); }
}
function rememberTab(inst) {
  if (inst.isDefault) return;
  const t = tabBook()[inst.id], file = inst.file && !/^ssh:/.test(inst.file) ? inst.file : null;
  if (t && t.name === inst.name && t.file === file && Date.now() - t.time < 36e5) return;
  tabBook()[inst.id] = { name: inst.name, file, time: Date.now() };
  saveTabBook();
}
const reopening = new Map();
/** Brings a remembered tab back; always throws, because the agent must look at what is in it before going on. */
async function reopenTab(id) {
  const t = tabBook()[id];
  if (!t || !win || instances.size >= 12) return;
  if (!reopening.has(id)) reopening.set(id, (async () => {
    const inst = createInstance({ id, name: t.name });
    layout();
    try {
      await whenReady(inst, 90000);
      const r = await callRenderer('restore_tab', { recovery: tabRecovery(id), file: t.file }, 120000, id);
      return `Vertex Forge was restarted, so the tab "${t.name}" was opened again with ${r.from === 'recovery' ? `its last auto-save (${r.age}, ${r.objects} objects)` : r.from === 'file' ? `its saved project ${t.file} (${r.objects} objects)` : 'an empty scene: nothing of it had been saved'}. Anything done after that is missing. Look at the scene (get_scene_info), then go on with the same instance_id. This call was not carried out.`;
    } catch (e) { if (instances.has(id)) closeInstance(inst, { keep: true }); throw e; }
  })().finally(() => reopening.delete(id)));
  throw new Error(await reopening.get(id));
}

const tabRecovery = (id) => path.join(app.getPath('userData'), 'tabs', `recovery-${id}.vforge`);
function closeInstance(inst, { keep = false } = {}) {
  if (inst.isDefault) return;
  instances.delete(inst.id);
  if (!keep && tabBook()[inst.id]) { delete tabBook()[inst.id]; saveTabBook(); }
  for (const [rid, p] of pending) if (p.inst === inst.id) { clearTimeout(p.timer); pending.delete(rid); p.reject(new Error(`The tab "${inst.name}" was closed`)); }
  for (const w of inst.waiters) w(new Error(`The tab "${inst.name}" was closed`));
  if (studioOwner === inst.id) closeStudio();
  if (win) win.contentView.removeChildView(inst.view);
  inst.view.webContents.close();
  if (!keep) fs.promises.rm(tabRecovery(inst.id), { force: true }).catch(() => {});
  if (activeId === inst.id) activate(DEFAULT_ID); else { layout(); pushTabs(); }
}

// the tab strip (the window's own page)
const fromStrip = (e) => win && e.sender === win.webContents;
ipcMain.on('tabs:ready', (e) => { if (fromStrip(e)) pushTabs(); });
ipcMain.on('tabs:select', (e, id) => { if (fromStrip(e)) activate(id); });
ipcMain.on('tabs:close', async (e, id) => {
  const inst = instances.get(id);
  if (!fromStrip(e) || !inst || inst.isDefault) return;
  if (inst.dirty) {
    const { response } = await dialog.showMessageBox(win, { type: 'warning', title: 'Vertex Forge', buttons: ['Cancel', 'Close without saving'], defaultId: 0, cancelId: 0, message: `"${tabLabel(inst)}" has unsaved changes.`, detail: 'Close the tab anyway?' });
    if (response !== 1) return;
  }
  if (instances.has(id)) closeInstance(inst);
});

// ---------- native helpers for the renderer ----------
ipcMain.handle('dialog:save', async (_e, opts) => {
  needWindow();
  const r = await dialog.showSaveDialog(win, opts || {});
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('dialog:open', async (_e, opts) => {
  needWindow();
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], ...(opts || {}) });
  return r.canceled ? null : r.filePaths;
});
// Remote files (ssh://Host/path) only when the user picked them in the SSH dialog: paths stored in
// projects or sent by others must never start an SSH connection.
const allowedRemote = new Set();
const remoteOk = (p) => { if (!allowedRemote.has(p)) throw new Error('This remote file was not chosen in File → Open / Save to Another Computer'); return p; };
ipcMain.handle('ssh:allow', async (_e, url) => { ssh.parseUrl(url); allowedRemote.add(url); return true; });
ipcMain.handle('fs:write', async (_e, filePath, data, encoding) => {
  if (ssh.isRemote(filePath)) { remoteOk(filePath); // a project on another computer (ssh://Host/path)
    await ssh.writeUrl(filePath, encoding === 'base64' ? Buffer.from(data, 'base64') : typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data));
    return true;
  }
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  if (/\.vforge$/i.test(filePath) && typeof data === 'string') { // never leave a half-written project behind
    await fs.promises.writeFile(filePath + '.tmp', data, 'utf8');
    await fs.promises.rename(filePath + '.tmp', filePath);
    return true;
  }
  if (encoding === 'base64') await fs.promises.writeFile(filePath, Buffer.from(data, 'base64'));
  else if (data instanceof Uint8Array || data instanceof ArrayBuffer) await fs.promises.writeFile(filePath, Buffer.from(data));
  else await fs.promises.writeFile(filePath, data, 'utf8');
  return true;
});
ipcMain.handle('fs:read', async (_e, filePath, encoding) => {
  const buf = ssh.isRemote(filePath) ? await ssh.readUrl(remoteOk(filePath)) : await fs.promises.readFile(filePath);
  return encoding === 'utf8' ? buf.toString('utf8') : buf.toString('base64');
});
ipcMain.handle('fs:exists', async (_e, filePath) => (ssh.isRemote(filePath) ? allowedRemote.has(filePath) && ssh.existsUrl(filePath) : fs.existsSync(filePath)));
ipcMain.handle('ssh:hosts', async () => ssh.hosts());
ipcMain.handle('ssh:list', async (_e, host, dir) => ssh.list(host, dir));
ipcMain.handle('fs:list', async (_e, dir, suffix) => {
  try {
    const names = await fs.promises.readdir(dir);
    return names.filter((n) => !suffix || n.endsWith(suffix));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
});
ipcMain.handle('fs:delete', async (_e, filePath) => { await fs.promises.rm(filePath, { force: true }); return true; });
ipcMain.handle('fs:mkdir', async (_e, dir) => { await fs.promises.mkdir(dir, { recursive: true }); return true; });
ipcMain.handle('shell:open', async (_e, p) => shell.openPath(p));
ipcMain.handle('dialog:folder', async (_e, opts) => {
  needWindow();
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], ...(opts || {}) });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('app:info', async () => ({
  bridgePort: BRIDGE_PORT,
  userData: app.getPath('userData'),
  documents: app.getPath('documents'),
  version: app.getVersion(),
}));
gtaTextures.register(ipcMain, app); // GTA texture tool + external library IPC
require('./native/onlineTextures.js').register(ipcMain, app); // Poly Haven + ambientCG texture libraries

// ---------- Roblox Studio live link (read-only, only while the user has it on) ----------
const STUDIO_PORT = BRIDGE_PORT + 1;
let studioServers = null;
let studioOwner = null; // the tab whose scene Studio sees (one at a time: the port is fixed)
function closeStudio() { if (studioServers) { for (const s of studioServers) s.close(); studioServers = null; } studioOwner = null; }
ipcMain.handle('roblox:link', async (e, on) => {
  const inst = instOf(e);
  if (!on) { if (studioOwner === inst.id || !studioOwner) closeStudio(); return { on: false, port: STUDIO_PORT }; }
  if (studioServers && studioOwner !== inst.id) throw new Error(`The Studio live link is already on in the tab "${tabLabel(instances.get(studioOwner))}". Turn it off there first.`);
  if (studioServers) return { on: true, port: STUDIO_PORT };
  studioOwner = inst.id;
  const handler = (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
    // Studio sends no Origin; web pages do, so they cannot read the scene.
    if (req.headers.origin || req.method !== 'GET') return send(403, { error: 'forbidden' });
    // and only under a local name (a web page using DNS tricks would send its own host name)
    if (!/^(localhost|127\.0\.0\.1|\[::1\]):\d+$/i.test(req.headers.host || '')) return send(403, { error: 'forbidden host' });
    const u = new URL(req.url, 'http://127.0.0.1');
    if (!['/vf/hello', '/vf/state', '/vf/mesh', '/vf/image'].includes(u.pathname)) return send(404, { error: 'not found' });
    bg.touch(); // Studio is reading the scene: in use
    const query = {};
    for (const k of ['rev', 'key', 'size']) { const v = u.searchParams.get(k); if (v != null) query[k] = String(v).slice(0, 200); }
    callRenderer('roblox_link', { path: u.pathname, query }, 60000, studioOwner || DEFAULT_ID)
      .then((result) => send(200, result), (err) => send(200, { error: String(err?.message || err).split('\n')[0].replace(/^Error: (Error: )?/, '') }));
  };
  // the plugin asks for "localhost", which may be the IPv4 or the IPv6 loopback: answer on both (never on the network)
  const listen = (host) => new Promise((resolve, reject) => { const s = http.createServer(handler); s.once('error', reject); s.listen(STUDIO_PORT, host, () => resolve(s)); });
  let servers;
  try { servers = [await listen('127.0.0.1')]; } catch (err) { studioOwner = null; throw err; }
  try { servers.push(await listen('::1')); } catch (e) { console.warn('[studio link] no IPv6 loopback:', e.message); }
  studioServers = servers;
  installStudioIcons().catch(() => {});
  return { on: true, port: STUDIO_PORT };
});
// Put the Studio plugin into Roblox's local Plugins folder (Studio loads it at its next start).
// Toolbar icons: a plugin saved as a local file can't carry images, so they go into each installed
// Studio's content folder (rbxasset://textures/VertexForge/…). A Studio update makes a new version
// folder, so turning the live link on copies them again.
async function installStudioIcons() {
  const versions = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Roblox', 'Versions');
  const src = path.join(__dirname, 'native', 'roblox', 'icons');
  let n = 0;
  for (const v of await fs.promises.readdir(versions).catch(() => [])) {
    const root = path.join(versions, v);
    if (!fs.existsSync(path.join(root, 'RobloxStudioBeta.exe'))) continue;
    try {
      const dst = path.join(root, 'content', 'textures', 'VertexForge');
      await fs.promises.mkdir(dst, { recursive: true });
      for (const f of ['LiveLink.png', 'Keep.png', 'FlipFaces.png']) await fs.promises.copyFile(path.join(src, f), path.join(dst, f));
      n++;
    } catch (e) { console.warn('[studio icons]', v, e.message); }
  }
  return n;
}
ipcMain.handle('roblox:installPlugin', async () => {
  const dir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Roblox', 'Plugins');
  const src = fs.readFileSync(path.join(__dirname, 'native', 'roblox', 'VertexForgeLink.lua'), 'utf8').replace(/\{\{PORT\}\}/g, String(STUDIO_PORT));
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'VertexForgeLink.lua');
  await fs.promises.writeFile(file, src, 'utf8');
  const icons = await installStudioIcons();
  return { file, port: STUDIO_PORT, icons };
});
const updates = updater.register(ipcMain, app, {
  onChecked: (r) => { found = r.update && { version: r.update.version, name: r.update.name, page: r.update.page, size: r.update.size, notes: String(r.update.notes).slice(0, 6000) }; checkedAt = Date.now(); writeUpdate(); bg.setUpdate(found?.version); },
  getWin: () => instances.get(DEFAULT_ID)?.view, // updates are the user's tab's business
  // The user's own tab has asked about its changes already; other tabs are asked about here, before the installer starts.
  mayQuit: async () => {
    const names = (l) => l.map((i) => `"${tabLabel(i)}"`).join(', ');
    const dirty = [...instances.values()].filter((i) => i.dirty && !i.isDefault), active = activeTabs();
    if (!dirty.length && !active.length) return true;
    // a last recovery copy, so the agents' tabs can come back with everything after the restart
    const kept = await Promise.all(dirty.map(async (i) => {
      const from = Date.now();
      try { await callRenderer('execute_js', { code: 'app._recoveryState = null; await app._autosave()' }, 20000, i.id); return (await fs.promises.stat(tabRecovery(i.id))).mtimeMs >= from - 2000; } catch { return false; }
    }));
    const lost = dirty.filter((_, n) => !kept[n]), safe = dirty.filter((_, n) => kept[n]);
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', title: 'Vertex Forge', buttons: ['Not now', 'Update anyway'], defaultId: 0, cancelId: 0,
      message: active.length ? `AI agents used Vertex Forge in the last ${AGENT_MIN} minutes, in ${names(active)}.` : `Tabs of AI agents have unsaved changes: ${names(dirty)}.`,
      detail: ['Vertex Forge restarts to install the update.' + (active.length ? ' An agent that is working now is interrupted.' : ''),
        safe.length ? `A recovery copy was made of the unsaved changes in ${names(safe)}. These tabs open again when their agent goes on.` : '',
        lost.length ? `The unsaved changes in ${names(lost)} could not be copied and would be lost.` : ''].filter(Boolean).join('\n\n'),
    });
    return response === 1;
  },
  quit: () => { allowClose = true; bg.markUpdating(); app.quit(); }, // no second question: the installer is already waiting for the app to close
});
// ---------- update news: for the tray icon, and for programs that work with Vertex Forge (app_update) ----------
const AGENT_MIN = 5, CHECK_EVERY = 4 * 3600e3;
const updateFile = path.join(os.homedir(), '.vertex-forge', `update-${BRIDGE_PORT}.json`); // read by the MCP server while the app is closed
let found = null, checkedAt = null, triedAt = 0;
try { // what the last session found
  const o = JSON.parse(fs.readFileSync(updateFile, 'utf8'));
  if (typeof o.update?.version === 'string' && updater.compare(o.update.version, updates.current) > 0) { found = o.update; if (found.skipped) bg.skipUpdate = found.version; }
  checkedAt = Date.parse(o.checked_at) || null;
} catch {}
const updateNews = () => ({ version: updates.current, update: found && { ...found, skipped: found.version === bg.skipUpdate }, can_install: updates.canInstall, checked_at: checkedAt ? new Date(checkedAt).toISOString() : null, check_automatically: bg.opts.autoUpdate });
function writeUpdate() { try { fs.mkdirSync(path.dirname(updateFile), { recursive: true }); fs.writeFileSync(updateFile, JSON.stringify(updateNews(), null, 1)); } catch (e) { console.warn('[update]', e.message); } }
const startedAt = Date.now() - process.uptime() * 1000;
/** The app's files were replaced after it started (a new version copied in): the old code runs until a restart. */
function filesChanged() {
  const newer = (p) => {
    try {
      const s = fs.statSync(p);
      return s.isDirectory() ? fs.readdirSync(p).some((n) => newer(path.join(p, n))) : s.mtimeMs > startedAt;
    } catch { return false; }
  };
  return ['package.json', 'main.js', 'preload.js', 'tabs-preload.js', 'native', 'renderer'].some((n) => newer(path.join(__dirname, n)));
}
const activeTabs = () => [...instances.values()].filter((i) => i.busy > 0 || Date.now() - (i.agentCall || 0) < AGENT_MIN * 60000);
/** Opens the window with the update's description; installing stays the user's click. */
function openUpdate() {
  bg.show();
  activate(DEFAULT_ID);
  instances.get(DEFAULT_ID)?.view.webContents.send('update:offer');
}
/** With a window its own tab looks for updates (ui/updates.js); without one nobody would, so it is done here. */
function watchUpdates() {
  writeUpdate();
  bg.setUpdate(found?.version);
  const look = () => {
    if (!bg.hidden || !bg.opts.autoUpdate || Date.now() - Math.max(triedAt, checkedAt || 0) < CHECK_EVERY) return;
    triedAt = Date.now();
    updates.check().catch((e) => console.warn('[update]', e.message));
  };
  setTimeout(look, 10000);
  setInterval(look, 10 * 60000);
}

ipcMain.handle('win:title', async (e, t, meta) => {
  const inst = byContents(e.sender);
  if (!inst) return;
  inst.title = inst.isDefault || instances.size < 2 ? String(t) : `[${inst.name}] ${t}`;
  if (meta && typeof meta === 'object') { inst.dirty = !!meta.dirty; inst.file = meta.file || null; if (!reopening.has(inst.id) && tabBook()[inst.id]) rememberTab(inst); }
  if (win && inst.id === activeId) win.setTitle(inst.title);
  pushTabs();
});

// Renderer answers RPC calls with this.
ipcMain.on('rpc:result', (_e, msg) => {
  const p = pending.get(msg.id);
  if (!p) return;
  clearTimeout(p.timer);
  pending.delete(msg.id);
  if (msg.error) p.reject(new Error(msg.error));
  else p.resolve(msg.result);
});

async function callRenderer(method, params, timeoutMs = 120000, instId = DEFAULT_ID) {
  const inst = getInstance(instId);
  await whenReady(inst);
  return new Promise((resolve, reject) => {
    if (!win || !instances.has(inst.id)) return reject(new Error('Vertex Forge window is not open'));
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`RPC timeout: ${method}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer, inst: inst.id });
    inst.view.webContents.send('rpc:call', { id, method, params: params || {} });
  });
}

function getInstance(id) {
  const inst = instances.get(id == null || id === '' ? DEFAULT_ID : String(id));
  if (!inst) throw new Error(`There is no Vertex Forge tab with instance_id "${id}". instance_list shows the open ones.`);
  return inst;
}

// A tab in the background can be captured once it has been drawn: new tabs are drawn under the active one while
// they start (see createInstance), so a tab that was never shown still has a picture.
async function captureTab(inst) {
  if (bg.hidden) throw new Error('Vertex Forge is running in the background: its window cannot be captured. render_view and screenshot work.');
  for (let i = 0; ; i++) {
    try { const img = await inst.view.webContents.capturePage(); if (!img.isEmpty() || i >= 10) return img; } catch (err) { if (i >= 10) throw err; }
    await new Promise((r) => setTimeout(r, 200)); // still starting
  }
}

// Bridge methods handled here rather than in a renderer.
async function instanceMethod(method, params) {
  if (method === 'instance_list') {
    return [...instances.values()].map((i) => ({ instance_id: i.id, name: tabLabel(i), default: i.isDefault, active: i.id === activeId, busy: i.busy > 0, file: i.file, dirty: i.dirty, ready: i.ready }));
  }
  if (method === 'instance_create') {
    if (!win) throw new Error('Vertex Forge window is not open');
    if (instances.size >= 12) throw new Error('There are 12 tabs open already; close some with instance_close.');
    const name = String(params.name || `Tab ${instances.size + 1}`).replace(/[\r\n\t]+/g, ' ').slice(0, 60);
    const id = 't' + crypto.randomBytes(3).toString('hex');
    const inst = createInstance({ id, name });
    layout(); // the tab strip appears with the second tab
    await whenReady(inst, 90000);
    rememberTab(inst);
    if (params.show) activate(id);
    return { instance_id: id, name };
  }
  if (method === 'instance_close') {
    const inst = getInstance(params.instance_id);
    if (inst.isDefault) throw new Error("The user's own tab cannot be closed.");
    if (inst.busy > 0) throw new Error(`The tab "${inst.name}" is still running a call.`);
    if (inst.dirty) {
      if (bg.hidden) throw new Error(`The tab "${inst.name}" has unsaved changes and Vertex Forge runs in the background, so nobody can be asked. Save it with save_project first.`);
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', title: 'Vertex Forge', buttons: ['Keep it open', 'Close without saving'], defaultId: 0, cancelId: 0,
        message: `An MCP client wants to close the tab "${inst.name}", which has unsaved changes.`, detail: 'Close it and lose them?',
      });
      if (response !== 1) throw new Error(`The user kept the tab "${inst.name}" open because it has unsaved changes. Save it with save_project first, or ask the user.`);
    }
    if (instances.has(inst.id)) closeInstance(inst);
    return { closed: inst.id };
  }
  if (method === 'instance_show') { const inst = getInstance(params.instance_id); activate(inst.id); return { active: inst.id, window_visible: !bg.hidden }; }
  if (method === 'app_window') {
    if (params.show === true) bg.show(); else if (params.show === false && !bg.hidden) bg.hide(true);
    return { visible: !bg.hidden };
  }
  if (method === 'app_update') { // never installs
    let error;
    if (params.check === true && !(Date.now() - checkedAt < 5 * 60000)) await updates.check().catch((e) => { error = e.message; });
    if (params.open === true && found) openUpdate();
    return { ...updateNews(), downloaded: !!found && updates.ready() === found.version, running: true, restart_needed: filesChanged(), window_visible: !bg.hidden, agents_active: activeTabs().length, ...(error && { check_error: error }) };
  }
  return undefined;
}

// ---------- HTTP bridge (localhost only) ----------
// Only callers that can read this user's token file may drive the app (other programs or other
// Windows users on the PC cannot). The MCP server reads it from the same place.
const BRIDGE_TOKEN = crypto.randomBytes(32).toString('hex');
const tokenFile = path.join(os.homedir(), '.vertex-forge', `bridge-${BRIDGE_PORT}.token`);
function writeToken() {
  try {
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
    fs.writeFileSync(tokenFile, BRIDGE_TOKEN, { mode: 0o600 });
  } catch (e) { console.error('[bridge] could not write the token file:', e.message); }
}
const tokenOk = (t) => typeof t === 'string' && t.length === BRIDGE_TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(BRIDGE_TOKEN));

function startBridge() {
  writeToken();
  app.on('will-quit', () => { try { if (fs.readFileSync(tokenFile, 'utf8') === BRIDGE_TOKEN) fs.rmSync(tokenFile); } catch {} });
  const server = http.createServer((req, res) => {
    const send = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true, app: 'vertex-forge' });
    if (req.method !== 'POST' || req.url !== '/rpc') return send(404, { error: 'not found' });
    // Reject browser-originated requests (simple CSRF guard): MCP server sends no Origin.
    if (req.headers.origin) return send(403, { error: 'forbidden origin' });
    if (!tokenOk(req.headers['x-vf-token'])) return send(401, { error: `missing or wrong token (read it from ${tokenFile})` });
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 64 * 1024 * 1024) req.destroy();
    });
    req.on('end', async () => {
      try {
        const { method, params, instance_id: instanceId } = JSON.parse(body || '{}');
        if (!method) return send(400, { error: 'missing method' });
        let result;
        if (method !== 'app_update') bg.touch(); // asking for updates is not work: it must not keep the app running
        if (/^(instance_|app_(window|update)$)/.test(method)) { result = await instanceMethod(method, params || {}); return send(200, { result: result ?? null }); }
        if (!win) throw new Error('Vertex Forge window is not open');
        if (instanceId && (reopening.has(String(instanceId)) || !instances.has(String(instanceId)))) await reopenTab(String(instanceId));
        const inst = getInstance(instanceId); // without instance_id: the user's own tab, as before tabs existed
        inst.busy++; inst.agentCall = Date.now(); pushTabs();
        try {
          if (method === 'capture_window') {
            // The tab's whole page (UI included), handled in the main process. Works for tabs in the background too.
            const img = await captureTab(inst);
            if (img.isEmpty()) throw new Error('The tab could not be captured (is the window minimised?)');
            result = { mimeType: 'image/png', base64: img.toPNG().toString('base64') };
          } else if (method === 'reload_window') {
            inst.ready = false;
            inst.view.webContents.reloadIgnoringCache();
            result = { ok: true };
          } else result = await callRenderer(method, params, 120000, inst.id);
        } finally { inst.busy--; inst.agentCall = Date.now(); bg.touch(); pushTabs(); }
        send(200, { result });
      } catch (err) {
        send(200, { error: String(err && err.message ? err.message : err) });
      }
    });
  });
  server.on('error', (e) => console.error('[bridge] failed to start:', e.message));
  server.listen(BRIDGE_PORT, '127.0.0.1', () => console.log(`[bridge] listening on 127.0.0.1:${BRIDGE_PORT}`));
}

// ---------- opening a .vforge file from Windows (double-click / Open with / drag onto the exe) ----------
const projectArg = (argv, cwd) => {
  const a = argv.slice(1).find((x) => !x.startsWith('-') && /\.vforge$/i.test(x));
  return a ? path.resolve(cwd || process.cwd(), a) : null;
};
let openOnStart = projectArg(process.argv);
// Each tab's renderer asks once it has started (this also marks it ready for MCP calls); files that arrive
// later are pushed to the user's own tab.
ipcMain.handle('file:startup', async (e) => {
  const inst = byContents(e.sender);
  if (!inst) return null;
  inst.ready = true;
  for (const w of inst.waiters.splice(0)) w();
  if (inst.warm) setTimeout(() => { inst.warm = false; layout(); }, 1000);
  if (!inst.isDefault) return null;
  const p = openOnStart; openOnStart = null; return p;
});

// One copy at a time: a second launch brings the open window to the front (and opens the file it was given).
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_e, argv, cwd) => {
    const file = projectArg(argv, cwd);
    const main = instances.get(DEFAULT_ID);
    if (file) { if (win && main?.ready) { main.view.webContents.send('file:open', file); activate(DEFAULT_ID); } else openOnStart = file; }
    if (!argv.includes('--background')) bg.show(); // two MCP servers may start it at the same moment
  });
  app.whenReady().then(() => {
    createWindow();
    startBridge();
    bg.start();
    watchUpdates();
    // auto-saves of tabs that were never closed (app crashed): kept a week, then removed
    const tabsDir = path.dirname(tabRecovery('x'));
    fs.promises.readdir(tabsDir).then((names) => Promise.all(names.map(async (n) => { const p = path.join(tabsDir, n); if (Date.now() - (await fs.promises.stat(p)).mtimeMs > 7 * 864e5) await fs.promises.rm(p, { force: true }); }))).catch(() => {});
  });
}
app.on('window-all-closed', () => app.quit());
