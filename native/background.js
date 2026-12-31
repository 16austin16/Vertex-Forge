// Running without a window, for MCP clients: started with --background (by the MCP server) or hidden into the tray.
// The renderer keeps the two settings and sends them here; the MCP server reads them from ~/.vertex-forge/app-<port>.json,
// which also says which copy of the app to start.
const { app, Tray, Menu, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').slice(name.length + 3);
const IDLE_MS = (parseFloat(arg('idle-minutes')) || 30) * 60000;

/** ctx: port, getWin(), openUpdate(), onOptions(), dirty() → tabs with unsaved work, busy() → a call is running, saveRecovery(), tabCount(), onShown(), quit() */
function create(ctx) {
  const dir = path.join(os.homedir(), '.vertex-forge');
  const file = path.join(dir, `app-${ctx.port}.json`), updating = path.join(dir, `updating-${ctx.port}`);
  const bg = {
    hidden: process.argv.includes('--background'),
    idleQuit: process.argv.includes('--background'), // closes by itself when no agent has called for a while
    lastCall: Date.now(),
    opts: { autoStart: true, keepOnClose: false, autoUpdate: true },
    skipUpdate: null, // version the user does not want to hear about
  };
  let tray = null, told = false, savedFor = 0, update = null, balloon = null;
  try { const o = JSON.parse(fs.readFileSync(file, 'utf8')); for (const k of Object.keys(bg.opts)) if (typeof o[k] === 'boolean') bg.opts[k] = o[k]; } catch {}

  const write = () => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const args = [...(app.isPackaged ? [] : [app.getAppPath()]), ...process.argv.filter((a) => /^--(user-data-dir|idle-minutes)=/.test(a))];
      fs.writeFileSync(file, JSON.stringify({ ...bg.opts, exe: process.execPath, args }, null, 1));
    } catch (e) { console.warn('[background]', e.message); }
  };

  const news = () => (update && update !== bg.skipUpdate ? update : null);
  const tip = () => { const n = ctx.tabCount(); tray?.setToolTip(`Vertex Forge is running in the background${n > 1 ? ` (${n} tabs)` : ''}${news() ? `. Version ${news()} is available` : ''}`); };
  const makeTray = () => {
    if (tray) return;
    tray = new Tray(path.join(__dirname, '..', 'assets', 'icon.ico'));
    tray.on('click', () => bg.show());
    tray.on('balloon-click', () => (balloon === 'update' ? ctx.openUpdate() : bg.show()));
    menu();
  };
  const menu = () => {
    if (!tray) return;
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Vertex Forge', click: () => bg.show() },
      ...(news() ? [{ label: `Update to ${news()}…`, click: () => ctx.openUpdate() }] : []),
      { type: 'separator' },
      { label: 'Quit', click: () => ctx.quit() },
    ]));
    tip();
  };
  /** A newer version (or null) was found: say so at the tray icon, with a notice at most once a day per version. */
  bg.setUpdate = (version) => {
    update = version || null;
    menu();
    if (!tray || !news()) return;
    const seen = path.join(app.getPath('userData'), 'update-notice.json');
    let last = {};
    try { last = JSON.parse(fs.readFileSync(seen, 'utf8')) || {}; } catch {}
    if (last.version === update && Date.now() - last.time < 24 * 3600e3) return;
    try { fs.writeFileSync(seen, JSON.stringify({ version: update, time: Date.now() })); } catch {}
    balloon = 'update';
    tray.displayBalloon({ title: `Vertex Forge ${update} is available`, content: 'Click to see what is new. Nothing is installed until you choose Update.', iconType: 'info' });
  };

  bg.touch = () => { bg.lastCall = Date.now(); if (tray) tip(); };
  bg.recent = () => ctx.busy() || Date.now() - bg.lastCall < IDLE_MS;
  bg.show = () => {
    const win = ctx.getWin();
    if (!win) return;
    const was = bg.hidden;
    bg.hidden = bg.idleQuit = false;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    tray?.destroy(); tray = null;
    if (was) ctx.onShown();
  };
  bg.hide = (idleQuit) => {
    const win = ctx.getWin();
    if (!win) return;
    bg.hidden = true; bg.idleQuit = idleQuit; bg.lastCall = Date.now();
    makeTray();
    win.hide();
    if (!told) { told = true; balloon = 'hidden'; tray.displayBalloon({ title: 'Vertex Forge is still running', content: 'It works in the background for AI agents. Click this icon to open it, right-click to quit.', iconType: 'info' }); }
  };
  /** The app is about to be replaced by an update: the MCP server must not start it now. */
  bg.markUpdating = () => { try { fs.writeFileSync(updating, ''); } catch {} };

  bg.start = () => {
    fs.rmSync(updating, { force: true });
    write();
    if (bg.hidden) makeTray();
    setInterval(() => {
      if (!bg.hidden || !bg.idleQuit || bg.recent()) return;
      if (!ctx.dirty().length) return ctx.quit();
      // unsaved work: stay open, but have a recovery copy of it
      if (savedFor !== bg.lastCall) { savedFor = bg.lastCall; ctx.saveRecovery(); }
    }, Math.min(60000, IDLE_MS / 4));
  };

  ipcMain.handle('bg:hidden', () => bg.hidden);
  ipcMain.handle('bg:hide', () => { bg.hide(false); }); // asked for by the user: stays until they quit it
  ipcMain.handle('bg:options', (_e, o) => {
    for (const k of Object.keys(bg.opts)) if (typeof o?.[k] === 'boolean') bg.opts[k] = o[k];
    if (o && 'skipUpdate' in o) bg.skipUpdate = typeof o.skipUpdate === 'string' ? o.skipUpdate : null;
    menu();
    write();
    ctx.onOptions();
  });
  return bg;
}

module.exports = { create, arg };
