// Updates from GitHub Releases. check() finds a newer release, download() fetches and unpacks it beside the app,
// apply() hands over to a small script that swaps the files once the app has closed and starts the new version.
// The old version is put back when the swap fails (a file in use, no permission).
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const net = () => require('electron').net; // Chromium's network stack: follows proxies, and Node's fetch can crash on a closed connection

const REPO = '16austin16/Vertex-Forge';
const EXE = 'Vertex Forge.exe';
// tests serve a release list from this PC; nothing else may replace GitHub
const testFeed = () => (/^http:\/\/127\.0\.0\.1:\d+\//.test(process.env.VF_UPDATE_FEED || '') ? process.env.VF_UPDATE_FEED : null);
const trusted = (url) => url.startsWith(`https://github.com/${REPO}/releases/download/`) || (testFeed() && url.startsWith(new URL(testFeed()).origin + '/'));

/** -1, 0, 1: semantic version order (1.0.0-beta.2 < 1.0.0-beta.10 < 1.0.0). */
function compare(a, b) {
  const parse = (v) => { const [main, ...pre] = String(v).replace(/^v/, '').split('+')[0].split('-'); return { n: main.split('.').map(Number), pre: pre.length ? pre.join('-').split('.') : [] }; };
  const A = parse(a), B = parse(b);
  for (let i = 0; i < 3; i++) { const d = (A.n[i] || 0) - (B.n[i] || 0); if (d) return Math.sign(d); }
  if (!A.pre.length || !B.pre.length) return Math.sign(B.pre.length - A.pre.length);
  for (let i = 0; i < Math.max(A.pre.length, B.pre.length); i++) {
    const x = A.pre[i], y = B.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) return Math.sign(x - y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

const SCRIPT = `
$ErrorActionPreference = 'Stop'
$app = $env:VF_APP; $work = Join-Path $app '.vf-update'; $new = Join-Path $work 'new'; $old = Join-Path $work 'old'
$done = New-Object System.Collections.ArrayList
$result = 'ok'
function Move-Entry($from, $to) {
  if ([IO.Directory]::Exists($from)) { [IO.Directory]::Move($from, $to) } else { [IO.File]::Move($from, $to) }
}
try {
  for ($i = 0; $i -lt 120 -and (Get-Process -Id ([int]$env:VF_PID) -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 250 }
  # the converter may still be closing
  Get-Process -Name 'vf-gtatex' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($app + '\\', 'OrdinalIgnoreCase') } | Stop-Process -Force
  if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
  [void][IO.Directory]::CreateDirectory($old)
  foreach ($e in [IO.Directory]::GetFileSystemEntries($new)) {
    $n = [IO.Path]::GetFileName($e); $cur = Join-Path $app $n; $keep = Join-Path $old $n
    for ($try = 0; ; $try++) {
      try {
        if ((Test-Path -LiteralPath $cur) -and -not (Test-Path -LiteralPath $keep)) { Move-Entry $cur $keep; [void]$done.Add(@($n, 'old')) }
        Move-Entry $e $cur; [void]$done.Add(@($n, 'new'))
        break
      } catch { if ($try -ge 40) { throw }; Start-Sleep -Milliseconds 250 }
    }
  }
} catch {
  $result = 'failed: ' + $_.Exception.Message
  for ($i = $done.Count - 1; $i -ge 0; $i--) {
    $n = $done[$i][0]
    try { if ($done[$i][1] -eq 'new') { Move-Entry (Join-Path $app $n) (Join-Path $new $n) } else { Move-Entry (Join-Path $old $n) (Join-Path $app $n) } } catch { $result += ' / ' + $_.Exception.Message }
  }
}
[IO.File]::WriteAllText($env:VF_RESULT, $result)
$a = @(); if ($env:VF_ARGS) { $a = ConvertFrom-Json $env:VF_ARGS }
$s = @{ FilePath = (Join-Path $app '${EXE}'); WorkingDirectory = $app }
if ($a.Count) { $s.ArgumentList = @($a | ForEach-Object { '"' + $_ + '"' }) }
foreach ($v in 'VF_SCRIPT','VF_APP','VF_PID','VF_RESULT','VF_ARGS') { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
Start-Process @s
`;

/** onChecked(r): after every check that reached GitHub. Returns { check, current, canInstall, ready() → version that is downloaded }. */
function register(ipcMain, app, { getWin, mayQuit, quit, onChecked = () => {} }) {
  const appDir = path.dirname(app.getPath('exe'));
  const work = path.join(appDir, '.vf-update');
  const resultFile = path.join(app.getPath('userData'), 'update-result.txt');
  const current = app.getVersion();
  const canInstall = process.platform === 'win32' && app.isPackaged;
  let found = null, busy = null, abort = null, ready = null;

  async function check() { const r = await look(); onChecked(r); return r; }
  async function look() {
    const res = await net().fetch(testFeed() || `https://api.github.com/repos/${REPO}/releases?per_page=30`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Vertex-Forge' }, signal: AbortSignal.timeout(20000), cache: 'no-store' });
    if (!res.ok) throw new Error(res.status === 403 || res.status === 429 ? 'GitHub is busy. Try again later.' : `GitHub answered ${res.status}`);
    const list = (await res.json())
      .filter((r) => !r.draft && /^v\d+\.\d+\.\d+/.test(r.tag_name))
      .map((r) => ({ version: r.tag_name.slice(1), name: r.name || r.tag_name, notes: r.body || '', page: r.html_url, asset: (r.assets || []).find((x) => /win-x64\.zip$/i.test(x.name)) }))
      .filter((r) => r.asset)
      .sort((a, b) => compare(b.version, a.version));
    const r = list[0];
    if (!r || compare(r.version, current) <= 0) { found = null; return { current, update: null, canInstall }; }
    found = r;
    return { current, canInstall, update: { version: r.version, name: r.name, notes: r.notes, page: r.page, size: r.asset.size } };
  }

  async function download() {
    if (!found) throw new Error('No update to download');
    if (!canInstall) throw new Error('This copy runs from source: update it with git');
    if (ready === found.version) return { version: ready };
    const { asset, version } = found;
    const m = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '');
    if (!m) throw new Error('The release has no checksum, so the download cannot be verified');
    if (!trusted(asset.browser_download_url)) throw new Error('Unexpected download address');
    await fs.promises.rm(work, { recursive: true, force: true });
    try { await fs.promises.mkdir(work, { recursive: true }); } catch { throw new Error(`Vertex Forge can't write to its folder (${appDir}). Move it somewhere else, like Documents, or download the update from GitHub.`); }
    const zip = path.join(work, 'update.zip');
    abort = new AbortController();
    try {
      const res = await net().fetch(asset.browser_download_url, { headers: { 'User-Agent': 'Vertex-Forge' }, signal: abort.signal });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const hash = crypto.createHash('sha256'), out = await fs.promises.open(zip, 'w');
      let got = 0, told = 0;
      try {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          hash.update(chunk);
          await out.writeFile(chunk);
          got += chunk.length;
          if (Date.now() - told > 200) { told = Date.now(); getWin()?.webContents.send('update:progress', { got, total: asset.size }); }
        }
      } finally { await out.close(); }
      if (hash.digest('hex') !== m[1].toLowerCase()) throw new Error('The download is damaged. Try again.');
      getWin()?.webContents.send('update:progress', { got, total: asset.size, unpacking: true });
      const raw = path.join(work, 'raw');
      await fs.promises.mkdir(raw);
      await new Promise((ok, fail) => {
        const p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-x', '-f', zip, '-C', raw], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        p.stderr.on('data', (d) => { err += d; });
        p.on('error', fail);
        p.on('close', (c) => (c === 0 ? ok() : fail(new Error('Could not unpack the update. ' + err.slice(0, 200)))));
      });
      const tops = await fs.promises.readdir(raw);
      const root = tops.includes(EXE) ? raw : path.join(raw, tops.length === 1 ? tops[0] : '');
      const pkg = JSON.parse(await fs.promises.readFile(path.join(root, 'resources', 'app', 'package.json'), 'utf8'));
      if (pkg.version !== version || !fs.existsSync(path.join(root, EXE))) throw new Error('The update does not contain the expected version');
      await fs.promises.rename(root, path.join(work, 'new'));
      await fs.promises.rm(zip, { force: true });
      ready = version;
      return { version };
    } catch (e) {
      await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
      throw abort.signal.aborted ? new Error('Cancelled') : e;
    } finally { abort = null; }
  }

  ipcMain.handle('update:check', check);
  ipcMain.handle('update:download', () => (busy ||= download().finally(() => { busy = null; })));
  ipcMain.handle('update:cancel', () => { abort?.abort(); });
  ipcMain.handle('update:apply', async (_e, openFile) => {
    if (!ready) throw new Error('The update is not downloaded yet');
    if (!(await mayQuit())) return false;
    const script = path.join(app.getPath('userData'), 'update-apply.ps1');
    await fs.promises.writeFile(script, '\ufeff' + SCRIPT, 'utf8');
    await fs.promises.rm(resultFile, { force: true });
    const args = [...process.argv.slice(1).filter((x) => x.startsWith('--user-data-dir=')), ...(openFile ? [openFile] : [])];
    // PowerShell runs nothing when spawned detached, and a plain child dies with the app: a launcher starts it on its own
    const launch = "Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',([char]34 + $env:VF_SCRIPT + [char]34)";
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', launch], {
      stdio: 'ignore', windowsHide: true, cwd: app.getPath('userData'),
      env: { ...process.env, VF_SCRIPT: script, VF_APP: appDir, VF_PID: String(process.pid), VF_RESULT: resultFile, VF_ARGS: args.length ? JSON.stringify(args) : '' },
    });
    const code = await new Promise((ok, fail) => { child.once('close', ok); child.once('error', fail); });
    if (code !== 0) throw new Error('Could not start the installer');
    setTimeout(quit, 200);
    return true;
  });
  /** How the last update ended ('ok', 'failed: …'), once. Clears what it left behind. */
  ipcMain.handle('update:result', async () => {
    const r = await fs.promises.readFile(resultFile, 'utf8').catch(() => null);
    if (r !== null) await fs.promises.rm(resultFile, { force: true });
    if (canInstall && !busy && !ready) fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
    return r;
  });
  return { check, current, canInstall, ready: () => ready };
}

module.exports = { register, compare };
