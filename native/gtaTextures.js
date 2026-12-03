// GTA V game textures: main-process side.
// Runs the helper tool `vf-gtatex.exe` (C#, CodeWalker.Core; source on the
// `gta-textures` branch) and keeps a disk cache of exported textures. Contract:
// docs/MATERIALS_SPEC.md section 4 and tools/gta-textures/README.md.
//
// IPC (all via ipcMain.handle):
//   gtatex:defaults()                               -> {toolPath, toolExists, cacheDir, appDir}
//   gtatex:check(gameDir, toolPath)                 -> {ok, toolFound, toolPath, gameValid, gameExe, version, keys, error}
//   gtatex:export(gameDir, toolPath, {ytd,name,format}) -> {ok, file, w, h, fmt, alpha, cached}
//   gtatex:exportBatch(gameDir, toolPath, items[{ytd,name}], format) -> {ok, files:[{ytd,name,file,...}], failed:[{ytd,name,error}]}
//   gtatex:index(gameDir, toolPath, outFile?)       -> {ok, file, count}
//   gtatex:findGame()                               -> {found, candidates:[{path, source, exe}]}
//   gtatex:readCatalog()                            -> catalog object | null (adds _source, _path)
//   gtatex:readSampleCatalog()                      -> sample catalog object | null
//   gtatex:scanFolder(dir)                          -> [{file, rel, name, ext, w, h, fmt, alpha, size}]
//   gtatex:clearCache()                             -> {ok, removed}
// Also registers the external-library IPC (native/externalLibraries.js).
//
// A tool path ending in `.js` is run with the current Node/Electron binary
// (ELECTRON_RUN_AS_NODE=1); used by tests and handy for prototyping.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const readline = require('readline');

const GAME_EXES = ['GTA5.exe', 'GTA5_Enhanced.exe'];
const TIMEOUTS = { check: 60e3, export: 120e3, batchBase: 120e3, batchPerItem: 5e3, index: 3600e3 };
const MAX_BUFFER = 256 * 1024 * 1024;
const MAX_TOOL_PROCS = 2;
const BATCH_CHUNK = 64;

// ---------------------------------------------------------------- persistent tool process
/**
 * `vf-gtatex serve` keeps the game archives loaded, so texture previews/exports don't re-scan the whole
 * game (tens of seconds) for every request. JSON lines in, one JSON line out per request (matched by id).
 */
class ServeClient {
  constructor(tool, gameDir) {
    this.key = (tool + '|' + gameDir).toLowerCase();
    this.pending = new Map();
    this.nextId = 1;
    this.dead = false;
    this.proc = spawn(tool, ['serve', '--game', gameDir], { windowsHide: true, cwd: path.dirname(tool), stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.on('error', (e) => this._die(e));
    this.proc.on('exit', (code) => this._die(new Error(`vf-gtatex serve exited (${code})`)));
    this.proc.stderr.on('data', () => {}); // CodeWalker chatter
    readline.createInterface({ input: this.proc.stdout }).on('line', (line) => {
      let j; try { j = JSON.parse(line); } catch { return; }
      const p = this.pending.get(j.id);
      if (!p) return;
      this.pending.delete(j.id);
      clearTimeout(p.timer);
      p.resolve(j);
    });
  }
  request(obj, timeout) {
    if (this.dead) return Promise.reject(new ToolError('vf-gtatex serve is not running', 'TOOL_FAILED'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new ToolError(`vf-gtatex ${obj.cmd} timed out after ${Math.round(timeout / 1000)} s`, 'TIMEOUT')); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ id, ...obj }) + '\n');
    });
  }
  _die(err) {
    if (this.dead) return;
    this.dead = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new ToolError(String(err.message || err), 'TOOL_FAILED')); }
    this.pending.clear();
  }
  kill() { try { this.proc.stdin.end(); this.proc.kill(); } catch { /* already gone */ } this._die(new Error('stopped')); }
}
const serveClients = new Map();
const killServeClients = () => { for (const c of serveClients.values()) c.kill(); serveClients.clear(); };

// ---------------------------------------------------------------- helpers
class ToolError extends Error {
  constructor(msg, code) { super(msg); this.code = code || 'TOOL_ERROR'; }
}

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
/** One path segment -> safe Windows file name. */
function safeSegment(s) {
  let t = String(s).replace(/[<>:"|?*\\/\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
  if (!t || t === '.' || t === '..') t = '_';
  if (RESERVED.test(t.split('.')[0])) t = '_' + t;
  return t.slice(0, 80);
}

/** "x64a.rpf\\levels/gta5/foo.ytd" -> relative folder path under the cache (lower case). */
function sanitiseYtd(ytd) {
  const segs = String(ytd || '').toLowerCase().split(/[\\/]+/).filter((x) => x && x !== '.' && x !== '..').map(safeSegment);
  if (!segs.length) return '_noytd';
  const joined = path.join(...segs);
  if (joined.length <= 150) return joined;
  const h = crypto.createHash('sha1').update(String(ytd).toLowerCase()).digest('hex').slice(0, 10);
  return path.join(segs[0], segs[segs.length - 1].slice(0, 60) + '_' + h);
}

function cachePathFor(cacheDir, ytd, name, format) {
  const ext = format === 'dds' ? 'dds' : 'png';
  return path.join(cacheDir, sanitiseYtd(ytd), safeSegment(String(name).toLowerCase()) + '.' + ext);
}

function normFormat(f) {
  const v = String(f || 'png').toLowerCase();
  if (v !== 'png' && v !== 'dds') throw new ToolError(`format must be "png" or "dds", got "${f}"`, 'BAD_ARGS');
  return v;
}

function checkItem(it) {
  if (!it || typeof it !== 'object') throw new ToolError('texture item must be an object {ytd, name}', 'BAD_ARGS');
  const name = String(it.name || '').trim();
  const ytd = String(it.ytd || '').trim();
  if (!name) throw new ToolError('texture name is required', 'BAD_ARGS');
  if (!ytd) throw new ToolError(`ytd path is required for "${name}"`, 'BAD_ARGS');
  if (/\0/.test(name + ytd)) throw new ToolError('invalid characters in texture reference', 'BAD_ARGS');
  return { ytd, name };
}

function gameExeIn(dir) {
  if (!dir) return null;
  for (const e of GAME_EXES) { try { if (fs.statSync(path.join(dir, e)).isFile()) return e; } catch { /* missing */ } }
  return null;
}

/** Parse the single JSON object the tool prints. Tolerates log lines before it. */
function parseToolOutput(stdout) {
  const s = String(stdout || '').trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch { /* fall through */ }
  const lines = s.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (l.startsWith('{')) { try { return JSON.parse(lines.slice(i).join('\n')); } catch { /* keep looking */ } }
  }
  return null;
}

async function exists(p) { try { await fs.promises.access(p); return true; } catch { return false; } }
async function nonEmptyFile(p) { try { const st = await fs.promises.stat(p); return st.isFile() && st.size > 0; } catch { return false; } }
async function readJson(p) { return JSON.parse((await fs.promises.readFile(p, 'utf8')).replace(/^\uFEFF/, '')); }

async function moveFile(from, to) {
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  try { await fs.promises.rename(from, to); } catch {
    await fs.promises.copyFile(from, to);
    await fs.promises.rm(from, { force: true });
  }
}

// ---------------------------------------------------------------- catalog
/** Load a catalog: single file, or split folder (index.json + category files). */
async function loadCatalogFrom(dataDir) {
  const single = path.join(dataDir, 'gta_texture_catalog.json');
  if (await exists(single)) {
    const c = await readJson(single);
    return Object.assign(c, { _source: 'file', _path: single });
  }
  const splitDir = path.join(dataDir, 'gta_texture_catalog');
  if (await exists(path.join(splitDir, 'index.json'))) return Object.assign(await loadSplitCatalog(splitDir), { _source: 'split', _path: splitDir });
  return null;
}

/**
 * Split catalog: index.json = {version, game, generated, categories?, files?:[...], textures?:[...]}.
 * Each category file is an array of textures or {category?, textures:[...]}; a texture
 * without a category gets the file's `category` (or its file stem).
 * Without `files`, every *.json in the folder except index.json is loaded (sorted).
 */
async function loadSplitCatalog(dir) {
  const index = await readJson(path.join(dir, 'index.json'));
  let files = Array.isArray(index.files) ? index.files.map((f) => (typeof f === 'string' ? f : f && f.file)).filter(Boolean)
    : (await fs.promises.readdir(dir)).filter((n) => /\.json$/i.test(n) && n.toLowerCase() !== 'index.json').sort();
  const textures = Array.isArray(index.textures) ? index.textures.slice() : [];
  const cats = [];
  for (const f of files) {
    const p = path.join(dir, path.basename(f)); // never escape the folder
    let part;
    try { part = await readJson(p); } catch (e) { throw new Error(`catalog part ${f}: ${e.message}`); }
    const list = Array.isArray(part) ? part : (part.textures || []);
    const cat = (!Array.isArray(part) && part.category) || path.basename(f, path.extname(f));
    if (!cats.includes(cat)) cats.push(cat);
    for (const t of list) textures.push(t.category ? t : { ...t, category: cat });
  }
  const { files: _f, textures: _t, ...meta } = index;
  return { ...meta, categories: Array.isArray(index.categories) && index.categories.length ? index.categories : cats, textures };
}

// ---------------------------------------------------------------- folder backend
function pngInfo(b) {
  if (b.length < 26 || b.readUInt32BE(0) !== 0x89504e47 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  const ct = b[25];
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), fmt: 'PNG', alpha: ct === 4 || ct === 6 ? true : null };
}

const DXGI = { 71: 'BC1', 72: 'BC1', 74: 'BC2', 75: 'BC2', 77: 'BC3', 78: 'BC3', 80: 'BC4', 81: 'BC4', 83: 'BC5', 84: 'BC5', 98: 'BC7', 99: 'BC7', 28: 'A8B8G8R8', 29: 'A8B8G8R8', 87: 'A8R8G8B8', 88: 'X8R8G8B8', 91: 'A8R8G8B8', 61: 'L8', 65: 'A8' };
function ddsInfo(b) {
  if (b.length < 128 || b.toString('latin1', 0, 4) !== 'DDS ') return null;
  const h = b.readUInt32LE(12), w = b.readUInt32LE(16);
  const pfFlags = b.readUInt32LE(80), four = b.toString('latin1', 84, 88);
  let fmt;
  if (pfFlags & 4) {
    if (four === 'DX10') fmt = b.length >= 148 ? (DXGI[b.readUInt32LE(128)] || 'DXGI' + b.readUInt32LE(128)) : 'DX10';
    else fmt = { DXT1: 'DXT1', DXT2: 'DXT3', DXT3: 'DXT3', DXT4: 'DXT5', DXT5: 'DXT5', ATI1: 'BC4', BC4U: 'BC4', ATI2: 'BC5', BC5U: 'BC5' }[four] || four.replace(/\0/g, '');
  } else {
    const bits = b.readUInt32LE(88), a = b.readUInt32LE(104), r = b.readUInt32LE(92);
    if (bits === 32) fmt = a ? (r === 0xff0000 ? 'A8R8G8B8' : 'A8B8G8R8') : 'X8R8G8B8';
    else if (bits === 16) fmt = a ? 'A1R5G5B5' : 'R5G6B5';
    else if (bits === 8) fmt = (pfFlags & 2) && !(pfFlags & 0x20000) ? 'A8' : 'L8';
    else fmt = 'RGB' + bits;
  }
  return { w, h, fmt, alpha: null };
}

/** Recursively list PNG/DDS files; reads only file headers (dimensions, format). */
async function scanFolder(dir, { maxFiles = 200000 } = {}) {
  if (!dir || !(await exists(dir))) throw new Error('Folder not found: ' + dir);
  const out = [];
  const stack = [dir];
  const head = Buffer.alloc(148);
  while (stack.length && out.length < maxFiles) {
    const d = stack.pop();
    let ents;
    try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { stack.push(p); continue; }
      const m = /^(.*)\.(png|dds)$/i.exec(e.name);
      if (!m || !e.isFile()) continue;
      const ext = m[2].toLowerCase();
      let info = null, size = 0;
      try {
        const fh = await fs.promises.open(p, 'r');
        try {
          size = (await fh.stat()).size;
          const { bytesRead } = await fh.read(head, 0, 148, 0);
          const b = head.subarray(0, bytesRead);
          info = ext === 'png' ? pngInfo(b) : ddsInfo(b);
        } finally { await fh.close(); }
      } catch { /* unreadable: list without info */ }
      out.push({ file: p, rel: path.relative(dir, p), name: m[1], ext, size, w: info?.w || 0, h: info?.h || 0, fmt: info?.fmt || ext.toUpperCase(), alpha: info?.alpha ?? null });
      if (out.length >= maxFiles) break;
    }
  }
  return out;
}

// ---------------------------------------------------------------- game detection
function regQuery(key, value) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(null);
    execFile('reg', ['query', key, '/v', value], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null);
      const m = new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+REG_(?:EXPAND_)?SZ\\s+(.+)', 'i').exec(String(stdout));
      resolve(m ? m[1].trim() : null);
    });
  });
}

/** Library paths from Steam's libraryfolders.vdf (old and new formats). */
function parseLibraryFoldersVdf(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*"(?:path|\d+)"\s+"([^"]+)"\s*$/i.exec(line);
    if (!m) continue;
    const p = m[1].replace(/\\\\/g, '\\');
    if (/[\\/]/.test(p) && !out.includes(p)) out.push(p);
  }
  return out;
}

async function findGame(opts = {}) {
  const candidates = [];
  const seen = new Set();
  const add = (p, source) => {
    if (!p) return;
    const norm = path.resolve(p);
    if (seen.has(norm.toLowerCase())) return;
    const exe = gameExeIn(norm);
    if (!exe) return;
    seen.add(norm.toLowerCase());
    candidates.push({ path: norm, source, exe });
  };
  const GAME_DIRS = ['Grand Theft Auto V', 'Grand Theft Auto V Enhanced'];
  const reg = opts.regQuery || regQuery;
  const drives = opts.drives || (process.platform === 'win32' ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => d + ':\\').filter((d) => { try { return fs.existsSync(d); } catch { return false; } }) : []);
  const pf = opts.programFiles || [process.env['ProgramFiles'], process.env['ProgramFiles(x86)']].filter(Boolean);

  // Steam
  const steamRoots = new Set();
  for (const [k, v] of [['HKCU\\Software\\Valve\\Steam', 'SteamPath'], ['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'], ['HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath']]) {
    const r = await reg(k, v); if (r) steamRoots.add(path.resolve(r));
  }
  for (const p of pf) steamRoots.add(path.join(p, 'Steam'));
  for (const d of drives) { steamRoots.add(path.join(d, 'Steam')); steamRoots.add(path.join(d, 'SteamLibrary')); steamRoots.add(path.join(d, 'Games', 'Steam')); steamRoots.add(path.join(d, 'Games', 'SteamLibrary')); }
  for (const s of opts.steamRoots || []) steamRoots.add(s);
  const libs = new Set();
  for (const root of steamRoots) {
    libs.add(root);
    for (const vdf of [path.join(root, 'steamapps', 'libraryfolders.vdf'), path.join(root, 'config', 'libraryfolders.vdf')]) {
      try { for (const l of parseLibraryFoldersVdf(await fs.promises.readFile(vdf, 'utf8'))) libs.add(l); } catch { /* none */ }
    }
  }
  for (const lib of libs) for (const g of GAME_DIRS) add(path.join(lib, 'steamapps', 'common', g), 'steam');
  for (const app of ['271590', '3240220']) add(await reg('HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Steam App ' + app, 'InstallLocation'), 'steam');

  // Epic: launcher manifests
  const manifestDir = opts.epicManifests || path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  try {
    for (const n of await fs.promises.readdir(manifestDir)) {
      if (!/\.item$/i.test(n)) continue;
      try { const j = await readJson(path.join(manifestDir, n)); if (/gta|grand theft auto/i.test(`${j.DisplayName} ${j.AppName} ${j.InstallLocation}`)) add(j.InstallLocation, 'epic'); } catch { /* bad manifest */ }
    }
  } catch { /* no epic */ }
  for (const p of pf) for (const g of ['GTAV', 'GTAV Enhanced', 'GTAVEnhanced']) add(path.join(p, 'Epic Games', g), 'epic');
  for (const d of drives) for (const g of ['GTAV', 'GTAV Enhanced']) add(path.join(d, 'Epic Games', g), 'epic');

  // Rockstar launcher
  for (const k of ['HKLM\\SOFTWARE\\WOW6432Node\\Rockstar Games\\Grand Theft Auto V', 'HKLM\\SOFTWARE\\WOW6432Node\\Rockstar Games\\Grand Theft Auto V Enhanced', 'HKLM\\SOFTWARE\\WOW6432Node\\Rockstar Games\\GTAV Enhanced']) add(await reg(k, 'InstallFolder'), 'rockstar');
  for (const p of pf) for (const g of GAME_DIRS) add(path.join(p, 'Rockstar Games', g), 'rockstar');
  for (const d of drives) for (const g of GAME_DIRS) { add(path.join(d, 'Rockstar Games', g), 'rockstar'); add(path.join(d, 'Games', g), 'other'); add(path.join(d, g), 'other'); }
  for (const p of opts.extra || []) add(p, 'other');

  return { found: candidates[0]?.path || null, candidates };
}

// ---------------------------------------------------------------- service
function createService({ userData, appDir, toolRunner, timeouts } = {}) {
  const T = { ...TIMEOUTS, ...(timeouts || {}) };
  const cacheDir = path.join(userData, 'gta-textures');
  const dataDir = path.join(appDir, 'data');
  const defaultToolPath = path.join(appDir, 'tools', 'gta-textures', 'bin', 'vf-gtatex.exe');
  const inflight = new Map();
  let running = 0;
  const waiters = [];
  const acquire = () => new Promise((r) => { if (running < MAX_TOOL_PROCS) { running++; r(); } else waiters.push(r); });
  const release = () => { const n = waiters.shift(); if (n) n(); else running--; };

  const resolveTool = (toolPath) => (toolPath && String(toolPath).trim()) || defaultToolPath;

  async function assertTool(toolPath) {
    const t = resolveTool(toolPath);
    if (!(await nonEmptyFile(t))) throw new ToolError(`GTA texture tool not found at ${t}. Build it from the gta-textures branch (tools/gta-textures) or set its location.`, 'TOOL_MISSING');
    if (!/\.(exe|js|cjs|mjs)$/i.test(t)) throw new ToolError(`Tool must be an .exe (or a .js script for testing): ${t}`, 'TOOL_MISSING');
    return t;
  }
  function assertGame(gameDir) {
    if (!gameDir) throw new ToolError('GTA V folder is not linked.', 'NO_GAME');
    if (!gameExeIn(gameDir)) throw new ToolError(`Not a GTA V folder (no ${GAME_EXES.join(' or ')}): ${gameDir}`, 'NO_GAME');
    return gameDir;
  }

  /** Run the tool; resolves with the parsed JSON object (ok:true) or rejects with ToolError. */
  const serveOk = new Map(); // tool path -> bool (tool has version/serve)
  async function viaServe(tool, args, timeout, partial) {
    if (!['export', 'export-batch', 'check', 'model', 'locate'].includes(args[0])) return null;
    if (/\.(js|cjs|mjs)$/i.test(tool)) return null;
    if (!serveOk.has(tool)) serveOk.set(tool, !!(await version(tool)));
    if (!serveOk.get(tool)) return null;
    const obj = { cmd: args[0] };
    for (let i = 1; i < args.length; i += 2) obj[String(args[i]).replace(/^--/, '')] = args[i + 1];
    const key = (tool + '|' + obj.game).toLowerCase();
    let c = serveClients.get(key);
    if (!c || c.dead) { c = new ServeClient(tool, obj.game); serveClients.set(key, c); }
    // the first request also pays for loading the game archives
    const j = await c.request(obj, timeout + (c.warm ? 0 : 5 * 60e3));
    c.warm = true;
    const hasPartial = partial && Array.isArray(j.files) && j.files.length > 0;
    if (j.ok === false && !hasPartial) throw new ToolError(`vf-gtatex ${args[0]}: ${j.error || 'failed'}`, 'TOOL_FAILED');
    return j;
  }

  async function run(toolPath, args, timeout, { partial = false } = {}) {
    const tool = await assertTool(toolPath);
    try {
      const served = await viaServe(tool, args, timeout, partial);
      if (served) return served;
    } catch (e) {
      if (e.code === 'TOOL_FAILED' && /not running|exited|stopped/.test(e.message)) { /* fall back to a one-off run */ } else throw e;
    }
    await acquire();
    try {
      const isJs = /\.(js|cjs|mjs)$/i.test(tool);
      const cmd = isJs ? process.execPath : tool;
      const argv = isJs ? [tool, ...args] : args;
      const runner = toolRunner || execFile;
      const { err, stdout, stderr } = await new Promise((resolve) => {
        runner(cmd, argv, {
          timeout, maxBuffer: MAX_BUFFER, windowsHide: true, cwd: path.dirname(tool),
          env: { ...process.env, ...(isJs ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
        }, (e, so, se) => resolve({ err: e, stdout: so, stderr: se }));
      });
      const json = parseToolOutput(stdout);
      const verb = args[0];
      const errText = (json && (json.error || json.message)) || String(stderr || '').trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 500);
      const hasPartial = partial && json && Array.isArray(json.files) && json.files.length > 0;
      if (err && !hasPartial) {
        if (err.code === 'ENOENT') throw new ToolError(`GTA texture tool could not be started: ${tool}`, 'TOOL_MISSING');
        if (err.killed || err.signal === 'SIGTERM') throw new ToolError(`vf-gtatex ${verb} timed out after ${Math.round(timeout / 1000)} s`, 'TIMEOUT');
        if (/maxBuffer/i.test(err.message || '')) throw new ToolError(`vf-gtatex ${verb} printed too much output`, 'TOOL_OUTPUT');
        throw new ToolError(`vf-gtatex ${verb} failed (exit ${err.code ?? '?'})${errText ? ': ' + errText : ''}`, 'TOOL_FAILED');
      }
      if (!json || typeof json !== 'object' || Array.isArray(json)) throw new ToolError(`vf-gtatex ${verb} did not print a JSON object${stdout ? ': ' + String(stdout).trim().slice(0, 200) : ''}`, 'TOOL_OUTPUT');
      if (json.ok === false && !hasPartial) throw new ToolError(`vf-gtatex ${verb}: ${errText || 'failed'}`, 'TOOL_FAILED');
      return json;
    } finally { release(); }
  }

  async function check(gameDir, toolPath) {
    const t = resolveTool(toolPath);
    const res = { ok: false, toolFound: await nonEmptyFile(t), toolPath: t, gameDir: gameDir || null, gameValid: false, gameExe: gameExeIn(gameDir), version: null, keys: false, error: null };
    res.gameValid = !!res.gameExe;
    if (!res.toolFound) { res.error = `Tool not found at ${t}`; return res; }
    if (!gameDir) { res.error = 'GTA V folder is not linked'; return res; }
    if (!res.gameValid) { res.error = `Not a GTA V folder (no ${GAME_EXES.join(' or ')})`; return res; }
    try {
      const j = await run(t, ['check', '--game', gameDir], T.check);
      res.version = j.version ?? null;
      res.keys = j.keys !== false;
      res.ok = j.ok !== false && res.keys;
      if (!res.keys) res.error = 'Tool could not load the GTA V encryption keys';
    } catch (e) { res.error = e.message; }
    return res;
  }

  const metaPath = (file) => file + '.json';
  async function readMeta(file) { try { return await readJson(metaPath(file)); } catch { return {}; } }
  async function writeMeta(file, j) {
    const m = { w: j.w ?? null, h: j.h ?? null, fmt: j.fmt ?? null, alpha: j.alpha ?? null };
    try { await fs.promises.writeFile(metaPath(file), JSON.stringify(m)); } catch { /* cache meta is optional */ }
    return m;
  }

  async function exportOne(gameDir, toolPath, opts = {}) {
    const { ytd, name } = checkItem(opts);
    const format = normFormat(opts.format);
    const target = cachePathFor(cacheDir, ytd, name, format);
    if (await nonEmptyFile(target)) return { ok: true, ytd, name, file: target, cached: true, ...(await readMeta(target)) };
    const key = target.toLowerCase();
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      assertGame(gameDir);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      const j = await run(toolPath, ['export', '--game', gameDir, '--ytd', ytd, '--name', name, '--out', target, '--format', format], T.export);
      if (!(await nonEmptyFile(target))) {
        if (j.file && (await nonEmptyFile(j.file))) await fs.promises.copyFile(j.file, target);
        else throw new ToolError(`vf-gtatex export reported success but wrote no file for ${name}`, 'TOOL_OUTPUT');
      }
      return { ok: true, ytd, name, file: target, cached: false, ...(await writeMeta(target, j)) };
    })();
    inflight.set(key, p);
    try { return await p; } finally { inflight.delete(key); }
  }

  async function exportBatch(gameDir, toolPath, items, format) {
    format = normFormat(format);
    if (!Array.isArray(items)) throw new ToolError('items must be an array of {ytd, name}', 'BAD_ARGS');
    const files = [], failed = [], todo = [];
    const seen = new Set();
    for (const raw of items) {
      let it;
      try { it = checkItem(raw); } catch (e) { failed.push({ ytd: raw?.ytd ?? null, name: raw?.name ?? null, error: e.message }); continue; }
      const target = cachePathFor(cacheDir, it.ytd, it.name, format);
      if (seen.has(target.toLowerCase())) continue;
      seen.add(target.toLowerCase());
      if (await nonEmptyFile(target)) files.push({ ...it, file: target, cached: true, ...(await readMeta(target)) });
      else todo.push({ ...it, target });
    }
    if (!todo.length) return { ok: true, files, failed };
    try { assertGame(gameDir); await assertTool(toolPath); } catch (e) {
      for (const t of todo) failed.push({ ytd: t.ytd, name: t.name, error: e.message });
      return { ok: files.length > 0, files, failed };
    }
    // chunks with unique (case-insensitive) names, so outputs can be matched by file name
    const chunks = [];
    for (const t of todo) {
      let c = chunks.find((ch) => ch.length < BATCH_CHUNK && !ch.some((x) => x.name.toLowerCase() === t.name.toLowerCase()));
      if (!c) chunks.push((c = []));
      c.push(t);
    }
    for (const chunk of chunks) {
      const tmp = path.join(cacheDir, '_tmp', crypto.randomUUID());
      const outdir = path.join(tmp, 'out');
      await fs.promises.mkdir(outdir, { recursive: true });
      const list = path.join(tmp, 'list.json');
      await fs.promises.writeFile(list, JSON.stringify(chunk.map(({ ytd, name }) => ({ ytd, name }))));
      try {
        let j;
        try {
          j = await run(toolPath, ['export-batch', '--game', gameDir, '--list', list, '--outdir', outdir, '--format', format], T.batchBase + T.batchPerItem * chunk.length, { partial: true });
        } catch (e) {
          // ok:false with partial results still counts; anything else fails the chunk
          for (const t of chunk) failed.push({ ytd: t.ytd, name: t.name, error: e.message });
          continue;
        }
        const byName = new Map(chunk.map((t) => [t.name.toLowerCase(), t]));
        const done = new Set();
        const failMsg = new Map();
        for (const f of Array.isArray(j.failed) ? j.failed : []) {
          const n = typeof f === 'string' ? f : f && f.name;
          if (n) failMsg.set(String(n).toLowerCase(), (f && f.error) || 'export failed');
        }
        const take = async (t, src, info) => {
          if (done.has(t) || !(await nonEmptyFile(src))) return;
          await moveFile(src, t.target);
          done.add(t);
          files.push({ ytd: t.ytd, name: t.name, file: t.target, cached: false, ...(await writeMeta(t.target, info || {})) });
        };
        for (const f of Array.isArray(j.files) ? j.files : []) {
          const fpath = typeof f === 'string' ? f : f && (f.file || f.path);
          if (!fpath) continue;
          const abs = path.isAbsolute(fpath) ? fpath : path.join(outdir, fpath);
          const stem = (typeof f === 'object' && f.name) || path.basename(abs).replace(/\.(png|dds)$/i, '');
          const t = byName.get(String(stem).toLowerCase());
          if (t) await take(t, abs, typeof f === 'object' ? f : null);
        }
        // anything the tool wrote but did not list (match by file stem)
        for (const t of chunk) {
          if (done.has(t)) continue;
          for (const ext of [format, format.toUpperCase()]) await take(t, path.join(outdir, t.name + '.' + ext));
        }
        for (const t of chunk) if (!done.has(t)) failed.push({ ytd: t.ytd, name: t.name, error: failMsg.get(t.name.toLowerCase()) || 'tool produced no file' });
      } finally {
        await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
      }
    }
    return { ok: failed.length === 0 || files.length > 0, files, failed };
  }

  /** Prop model (mesh + embedded textures) as JSON for previews; cached under userData/gta-models. */
  const modelInflight = new Map();
  async function model(gameDir, toolPath, { name, texsize = 256 } = {}) {
    if (!name) throw new ToolError('model needs a name', 'BAD_ARGS');
    const full = texsize > 256;
    // previews use small embedded textures; editable imports ask for full size (separate cache file)
    const target = path.join(path.dirname(cacheDir), 'gta-models', safeSegment(String(name).toLowerCase()) + (full ? '_full' : '') + '.json');
    // a newer tool may read more of the model (lights): read again what an older one cached
    if (await nonEmptyFile(target)) {
      const [c, t] = await Promise.all([fs.promises.stat(target), fs.promises.stat(toolPath).catch(() => null)]);
      if (!t || c.mtimeMs >= Math.max(t.mtimeMs, t.birthtimeMs)) return { ok: true, file: target, cached: true };
    }
    const key = target.toLowerCase();
    if (modelInflight.has(key)) return modelInflight.get(key);
    const p = (async () => {
      assertGame(gameDir);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      const j = await run(toolPath, ['model', '--game', gameDir, '--name', String(name).toLowerCase(), '--out', target, '--texsize', String(full ? 4096 : 256)], T.export);
      if (!(await nonEmptyFile(target))) throw new ToolError(`vf-gtatex model wrote no file for ${name}`, 'TOOL_OUTPUT');
      return { ok: true, file: target, cached: false, model: j.model, tris: j.tris };
    })();
    modelInflight.set(key, p);
    try { return await p; } finally { modelInflight.delete(key); }
  }

  /** Where the game's map files place a model. First call indexes every map file (minutes), then it's cached. */
  async function locate(gameDir, toolPath, { name } = {}) {
    if (!name) throw new ToolError('locate needs a name', 'BAD_ARGS');
    assertGame(gameDir);
    const cache = path.join(path.dirname(cacheDir), 'gta-cache', 'placements.bin');
    return run(toolPath, ['locate', '--game', gameDir, '--name', String(name).toLowerCase(), '--cache', cache], 30 * 60e3);
  }

  async function index(gameDir, toolPath, outFile) {
    assertGame(gameDir);
    const out = outFile || path.join(cacheDir, 'index.json');
    await fs.promises.mkdir(path.dirname(out), { recursive: true });
    const j = await run(toolPath, ['index', '--game', gameDir, '--out', out], T.index);
    if (!(await nonEmptyFile(out))) throw new ToolError('vf-gtatex index reported success but wrote no file', 'TOOL_OUTPUT');
    let count = j.count ?? j.textures ?? null;
    if (count == null) { try { const arr = await readJson(out); count = Array.isArray(arr) ? arr.length : (arr.textures || []).length; } catch { /* leave null */ } }
    return { ok: true, file: out, count };
  }

  async function readCatalog() { return loadCatalogFrom(dataDir); }
  async function readSampleCatalog() {
    const p = path.join(dataDir, 'gta_texture_catalog.sample.json');
    if (!(await exists(p))) return null;
    return Object.assign(await readJson(p), { _source: 'sample', _path: p, sample: true });
  }
  async function clearCache() {
    let removed = 0;
    try { removed = (await fs.promises.readdir(cacheDir)).length; } catch { /* none */ }
    await fs.promises.rm(cacheDir, { recursive: true, force: true });
    return { ok: true, removed };
  }
  async function defaults() {
    return { toolPath: defaultToolPath, toolExists: await nonEmptyFile(defaultToolPath), cacheDir, appDir, dataDir };
  }

  /** Tool version, or null if the tool is missing/too old (no `version` command = no `convert`). */
  async function version(toolPath) {
    try {
      const t = resolveTool(toolPath);
      if (!(await nonEmptyFile(t))) return null;
      const out = await new Promise((resolve) => execFile(t, ['version'], { windowsHide: true, timeout: 30000, cwd: path.dirname(t) }, (e, so) => resolve(e ? '' : so)));
      const j = parseToolOutput(out);
      return (j && j.ok !== false && j.version) || null;
    } catch { return null; }
  }

  /**
   * Convert a FiveM resource folder's XML (stream/*.ydr.xml …) to binary in place, then move the XML and
   * texture folders to <dir>/xml_source/ so stream/ only holds what FiveM loads.
   */
  async function convertResource(toolPath, dir, { keepXml = true } = {}) {
    const stream = path.join(dir, 'stream');
    if (!(await exists(stream))) throw new ToolError('No stream folder in ' + dir, 'NO_INPUT');
    const json = await run(toolPath, ['convert', '--in', stream, '--out', stream], 10 * 60 * 1000, { partial: true });
    const failedIn = new Set((json.failed || []).map((f) => path.resolve(f.in)));
    const moved = [];
    if (keepXml) {
      const src = path.join(dir, 'xml_source', 'stream');
      await fs.promises.mkdir(src, { recursive: true });
      for (const name of await fs.promises.readdir(stream)) {
        const full = path.join(stream, name);
        const st = await fs.promises.stat(full);
        const isXml = st.isFile() && /\.xml$/i.test(name);
        // texture folders: "<name>" next to "<name>.ydr.xml"
        const isTexDir = st.isDirectory() && (await exists(path.join(stream, name + '.ydr.xml')) || await exists(path.join(stream, name + '.ytd.xml')) || await exists(path.join(stream, name + '.yft.xml')));
        if ((isXml && !failedIn.has(path.resolve(full))) || isTexDir) {
          await fs.promises.rm(path.join(src, name), { recursive: true, force: true }); // from an earlier export
          await fs.promises.rename(full, path.join(src, name));
          moved.push(name);
        }
      }
    }
    return { ok: json.ok !== false && !(json.failed || []).length, count: json.count ?? (json.files || []).length, files: (json.files || []).map((f) => f.out), failed: json.failed || [], movedToXmlSource: moved.length };
  }

  /** Unpack a vf-gtatex zip (from the GitHub build) into the default tool folder. */
  async function installZip(zipPath) {
    const dest = path.dirname(defaultToolPath);
    await fs.promises.mkdir(dest, { recursive: true });
    // Use Windows' own bsdtar (reads zip) by full path: a GNU tar from Git/MSYS earlier on PATH treats "C:" as a host.
    const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    const unpack = (cmd, args) => new Promise((resolve, reject) => {
      execFile(cmd, args, { windowsHide: true, timeout: 180000 }, (e, so, se) => (e ? reject(new Error(String(se || e.message).trim())) : resolve()));
    });
    try {
      if (!(await exists(sysTar))) throw new Error('no System32 tar.exe');
      await unpack(sysTar, ['-xf', zipPath, '-C', dest]);
    } catch (e1) {
      try {
        // fallback: PowerShell Expand-Archive (paths passed as arguments, not interpolated into the script)
        await unpack('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          'param($z,$d) Expand-Archive -LiteralPath $z -DestinationPath $d -Force', zipPath, dest]);
      } catch (e2) {
        throw new ToolError(`Could not unpack ${zipPath}: ${e1.message}; ${e2.message}`, 'INSTALL_FAILED');
      }
    }
    if (!(await nonEmptyFile(defaultToolPath))) throw new ToolError('The zip did not contain vf-gtatex.exe', 'INSTALL_FAILED');
    return { ok: true, toolPath: defaultToolPath, version: await version(defaultToolPath) };
  }

  return { check, exportOne, exportBatch, model, locate, index, readCatalog, readSampleCatalog, scanFolder, findGame, clearCache, defaults, version, convertResource, installZip, cacheDir, dataDir, defaultToolPath };
}

// ---------------------------------------------------------------- IPC
function register(ipcMain, app) {
  const userData = app.getPath('userData');
  const appDir = app.getAppPath();
  const svc = createService({ userData, appDir });
  const h = (name, fn) => ipcMain.handle(name, async (_e, ...args) => fn(...args));
  h('gtatex:defaults', () => svc.defaults());
  h('gtatex:check', (gameDir, toolPath) => svc.check(gameDir, toolPath));
  h('gtatex:export', (gameDir, toolPath, opts) => svc.exportOne(gameDir, toolPath, opts));
  h('gtatex:exportBatch', (gameDir, toolPath, items, format) => svc.exportBatch(gameDir, toolPath, items, format));
  h('gtatex:index', (gameDir, toolPath, outFile) => svc.index(gameDir, toolPath, outFile));
  h('gtatex:findGame', () => svc.findGame());
  h('gtatex:readCatalog', () => svc.readCatalog());
  h('gtatex:readSampleCatalog', () => svc.readSampleCatalog());
  h('gtatex:scanFolder', (dir) => svc.scanFolder(dir));
  h('gtatex:clearCache', () => svc.clearCache());
  h('gtatex:version', (toolPath) => svc.version(toolPath));
  h('gtatex:locate', (gameDir, toolPath, opts) => svc.locate(gameDir, toolPath, opts));
  h('gtatex:model', (gameDir, toolPath, opts) => svc.model(gameDir, toolPath, opts));
  h('gtatex:convertResource', (toolPath, dir, opts) => svc.convertResource(toolPath, dir, opts));
  h('gtatex:installZip', (zipPath) => { killServeClients(); return svc.installZip(zipPath); });
  app.on('before-quit', killServeClients);
  require('./externalLibraries.js').register(ipcMain, app);
  return svc;
}

module.exports = {
  register, createService,
  _internals: { sanitiseYtd, safeSegment, cachePathFor, parseToolOutput, parseLibraryFoldersVdf, findGame, loadCatalogFrom, loadSplitCatalog, scanFolder, pngInfo, ddsInfo, gameExeIn, ToolError },
};
