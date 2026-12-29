// Starts Vertex Forge in the background (no window) when a tool needs it and it isn't running.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '..');
const home = join(homedir(), '.vertex-forge');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What the app wrote at its last start: its settings, and which copy it was. */
function saved(port) { try { return JSON.parse(readFileSync(join(home, `app-${port}.json`), 'utf8')); } catch { return {}; } }

function findApp(port) {
  const s = saved(port);
  if (s.exe && existsSync(s.exe) && (s.args || []).every((a) => a.startsWith('--') || existsSync(a))) return { exe: s.exe, args: s.args || [] };
  const EXE = 'Vertex Forge.exe';
  for (const exe of [join(root, '..', '..', EXE), join(root, 'dist', 'Vertex Forge-win32-x64', EXE)]) if (existsSync(exe)) return { exe, args: [] };
  const dev = join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
  return existsSync(dev) ? { exe: dev, args: [root] } : null;
}

const q = (a) => `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;

/** Through Windows' own process service: a program started by a packaged app (such as the Claude desktop app) would get a
 *  private copy of AppData, so settings and recovery files would not be the user's, and it would close along with it. */
function startDetached(exe, args) {
  const plain = () => { const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; const p = spawn(exe, args, { detached: true, stdio: 'ignore', env, cwd: dirname(exe) }); p.on('error', () => {}); p.unref(); };
  if (process.platform !== 'win32') { plain(); return Promise.resolve(); }
  return new Promise((ok) => {
    const ps = "$r = Invoke-CimMethod Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:VF_CMD; CurrentDirectory = $env:VF_CWD }; exit [int]$r.ReturnValue";
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore', windowsHide: true, env: { ...process.env, VF_CMD: [exe, ...args].map(q).join(' '), VF_CWD: dirname(exe) } });
    p.on('error', () => { plain(); ok(); });
    p.on('close', (code) => { if (code !== 0) plain(); ok(); });
  });
}

const alive = async (port) => { try { return (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } };
const waitFor = async (port, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) if (await alive(port)) return true; return false; };

let starting = null;
/** Resolves to null once the app answers, or to the reason it was not started. Calls made meanwhile share one start. */
export function ensureApp(port, log = () => {}) {
  return (starting ||= (async () => {
    // an update is swapping the files; it starts the app itself when done
    let age = Infinity;
    try { age = Date.now() - statSync(join(home, `updating-${port}`)).mtimeMs; } catch {}
    if (age < 120000 && await waitFor(port, 120000 - age)) return null;
    if (process.env.VF_AUTOSTART === '0' || saved(port).autoStart === false) return 'Starting it automatically is turned off (Settings → AI agents). Ask the user to open Vertex Forge.';
    const a = findApp(port);
    if (!a) return 'The app was not found. Ask the user to open Vertex Forge once.';
    log(`starting ${a.exe} in the background`);
    await startDetached(a.exe, [...a.args, '--background', `--bridge-port=${port}`]);
    return (await waitFor(port, 45000)) ? null : `It was started (${a.exe}) but did not answer within 45 seconds.`;
  })().finally(() => { starting = null; }));
}
