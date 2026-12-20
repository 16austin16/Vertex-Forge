// Vertex Forge — Electron main process.
// Responsibilities: window, native file dialogs / fs for the renderer, and the
// local HTTP RPC bridge (127.0.0.1) that the MCP server uses to drive the app.
const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const os = require('os');
const gtaTextures = require('./native/gtaTextures.js');
const updater = require('./native/updater.js');
const ssh = require('./native/ssh.js');

const BRIDGE_PORT = parseInt(process.env.VF_BRIDGE_PORT || '7878', 10);
let win = null;
let lastCrash = 0;
const pending = new Map(); // rpc id -> {resolve, reject, timer}

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 950,
    backgroundColor: '#1d1d1d',
    title: 'Vertex Forge',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  Menu.setApplicationMenu(null); // the renderer draws its own menubar
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // The window only ever shows the app: a dropped file or link, or a link in a page, must not replace it
  // (any page loaded here would get the file and program access of the preload).
  win.webContents.on('will-navigate', (e, url) => { if (url !== win.webContents.getURL()) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (process.env.VF_DEVTOOLS) win.webContents.openDevTools({ mode: 'detach' });
  win.webContents.on('render-process-gone', async (_e, d) => {
    if (d.reason === 'clean-exit' || !win) return;
    rendererReady = false;
    for (const [id, p] of pending) { clearTimeout(p.timer); pending.delete(id); p.reject(new Error('The window crashed')); }
    const again = Date.now() - lastCrash < 30000; // don't loop if it can't start
    lastCrash = Date.now();
    if (again) await dialog.showMessageBox(win, { type: 'error', title: 'Vertex Forge', message: d.reason === 'oom' ? 'Vertex Forge ran out of memory.' : 'The window stopped working.', detail: 'It will restart now. Unsaved work can be brought back with File → Recover Last Session.', buttons: ['Restart'] });
    if (win) win.webContents.reload();
  });
  win.on('closed', () => { win = null; });
}

// ---------- native helpers for the renderer ----------
ipcMain.handle('dialog:save', async (_e, opts) => {
  const r = await dialog.showSaveDialog(win, opts || {});
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('dialog:open', async (_e, opts) => {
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
ipcMain.handle('roblox:link', async (_e, on) => {
  if (!on) { if (studioServers) { for (const s of studioServers) s.close(); studioServers = null; } return { on: false, port: STUDIO_PORT }; }
  if (studioServers) return { on: true, port: STUDIO_PORT };
  const handler = (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
    // Studio sends no Origin; web pages do, so they cannot read the scene.
    if (req.headers.origin || req.method !== 'GET') return send(403, { error: 'forbidden' });
    // and only under a local name (a web page using DNS tricks would send its own host name)
    if (!/^(localhost|127\.0\.0\.1|\[::1\]):\d+$/i.test(req.headers.host || '')) return send(403, { error: 'forbidden host' });
    const u = new URL(req.url, 'http://127.0.0.1');
    if (!['/vf/hello', '/vf/state', '/vf/mesh', '/vf/image'].includes(u.pathname)) return send(404, { error: 'not found' });
    const query = {};
    for (const k of ['rev', 'key', 'size']) { const v = u.searchParams.get(k); if (v != null) query[k] = String(v).slice(0, 200); }
    callRenderer('roblox_link', { path: u.pathname, query }, 60000)
      .then((result) => send(200, result), (err) => send(200, { error: String(err?.message || err).split('\n')[0].replace(/^Error: (Error: )?/, '') }));
  };
  // the plugin asks for "localhost", which may be the IPv4 or the IPv6 loopback: answer on both (never on the network)
  const listen = (host) => new Promise((resolve, reject) => { const s = http.createServer(handler); s.once('error', reject); s.listen(STUDIO_PORT, host, () => resolve(s)); });
  const servers = [await listen('127.0.0.1')];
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
updater.register(ipcMain, app, () => win);
ipcMain.handle('win:title', async (_e, t) => { if (win) win.setTitle(t); });

// Renderer answers RPC calls with this.
ipcMain.on('rpc:result', (_e, msg) => {
  const p = pending.get(msg.id);
  if (!p) return;
  clearTimeout(p.timer);
  pending.delete(msg.id);
  if (msg.error) p.reject(new Error(msg.error));
  else p.resolve(msg.result);
});

function callRenderer(method, params, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    if (!win) return reject(new Error('Vertex Forge window is not open'));
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`RPC timeout: ${method}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    win.webContents.send('rpc:call', { id, method, params: params || {} });
  });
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
        const { method, params } = JSON.parse(body || '{}');
        if (!method) return send(400, { error: 'missing method' });
        let result;
        if (method === 'capture_window') {
          // Full window (UI included), handled in the main process.
          if (!win) throw new Error('Vertex Forge window is not open');
          const img = await win.webContents.capturePage();
          result = { mimeType: 'image/png', base64: img.toPNG().toString('base64') };
        } else if (method === 'reload_window') {
          if (!win) throw new Error('Vertex Forge window is not open');
          win.webContents.reloadIgnoringCache();
          result = { ok: true };
        } else result = await callRenderer(method, params);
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
let rendererReady = false;
// The renderer asks once it has started; files that arrive later are pushed to it.
ipcMain.handle('file:startup', async () => { rendererReady = true; const p = openOnStart; openOnStart = null; return p; });

// One copy at a time: a second launch brings the open window to the front (and opens the file it was given).
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_e, argv, cwd) => {
    const file = projectArg(argv, cwd);
    if (file) { if (win && rendererReady) win.webContents.send('file:open', file); else openOnStart = file; }
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    createWindow();
    startBridge();
  });
}
app.on('window-all-closed', () => app.quit());
