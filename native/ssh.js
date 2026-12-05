// Projects on another computer over SSH: uses the system's own OpenSSH (sftp in batch mode), so
// everything in ~/.ssh/config works as in a terminal (HostName, User, Port, IdentityFile, ProxyJump,
// ssh-agent). Remote files are addressed as ssh://<Host from the config>/<path as sftp shows it>.
// Sign-in must work without typing (a key or the agent): there is no password prompt.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const isRemote = (p) => typeof p === 'string' && p.startsWith('ssh://');

// Line breaks or other control characters would start new sftp batch commands (! runs a local program).
const clean = (s, what) => { if (/[\x00-\x1f\x7f]/.test(String(s))) throw new Error(`The ${what} contains a control character`); return s; };

function parseUrl(u) {
  const m = /^ssh:\/\/([^/]+)(\/.*)?$/.exec(u);
  if (!m) throw new Error('Not a remote path: ' + u);
  const host = clean(decodeURIComponent(m[1]), 'computer name');
  if (!hosts().some((h) => h.name === host)) throw new Error(`${host} is not a Host in ~/.ssh/config`);
  return { host, path: clean(m[2] || '', 'path') };
}
const makeUrl = (host, p) => `ssh://${encodeURIComponent(host)}${p.startsWith('/') ? '' : '/'}${p}`;

function exe(name) {
  if (process.platform === 'win32') {
    const p = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', name + '.exe');
    if (fs.existsSync(p)) return p;
  }
  return name;
}

/** Hosts from ~/.ssh/config (and the files it Includes), without wildcard patterns. */
function hosts() {
  const seen = new Map();
  const read = (file, depth = 0) => {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
    let cur = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, '').trim();
      const m = /^(\S+)\s*=?\s*(.*)$/.exec(line);
      if (!m) continue;
      const key = m[1].toLowerCase(), val = m[2].replace(/^"(.*)"$/, '$1');
      if (key === 'host') {
        cur = val.split(/\s+/).filter((h) => h && !/[*?!]/.test(h));
        for (const h of cur) if (!seen.has(h)) seen.set(h, { name: h });
      } else if (key === 'match') cur = [];
      else if (key === 'include' && depth < 4) {
        for (const pat of val.split(/\s+/)) {
          const f = pat.replace(/^~/, os.homedir());
          const full = path.isAbsolute(f) ? f : path.join(os.homedir(), '.ssh', f);
          if (/[*?]/.test(path.basename(full))) {
            const re = new RegExp('^' + path.basename(full).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
            try { for (const n of fs.readdirSync(path.dirname(full))) if (re.test(n)) read(path.join(path.dirname(full), n), depth + 1); } catch {}
          } else read(full, depth + 1);
        }
      } else if (key === 'hostname' || key === 'user' || key === 'port') {
        for (const h of cur) { const e = seen.get(h); if (e[key] === undefined) e[key] = val; }
      }
    }
  };
  read(path.join(os.homedir(), '.ssh', 'config'));
  return [...seen.values()].map((h) => ({ name: h.name, hostName: h.hostname || h.name, user: h.user || '', port: h.port || '' }));
}

const q = (s) => '"' + String(clean(s, 'path')).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
const localArg = (p) => q(p.replace(/\\/g, '/'));

/** Run sftp commands on a host; resolves with stdout. */
function sftp(host, commands, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const args = ['-q', '-b', '-', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', '--', host];
    let child;
    try { child = spawn(exe('sftp'), args, { windowsHide: true }); } catch (e) { return reject(new Error('Could not start sftp (OpenSSH): ' + e.message)); }
    let out = '', err = '';
    const t = setTimeout(() => { child.kill(); reject(new Error(`${host} did not answer in time`)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(t); reject(new Error(e.code === 'ENOENT' ? 'OpenSSH is not installed (Windows: Settings → Optional features → OpenSSH Client)' : e.message)); });
    child.on('close', (code) => {
      clearTimeout(t);
      if (code === 0) return resolve(out);
      reject(new Error(friendly(err || out, host)));
    });
    child.stdin.end(commands.join('\n') + '\n');
  });
}

function friendly(text, host) {
  const t = String(text).trim();
  if (/Permission denied/i.test(t)) return `${host} refused the sign-in. It must work without a password: give it an IdentityFile in ~/.ssh/config or add the key to ssh-agent.`;
  if (/Could not resolve hostname/i.test(t)) return `${host}: the computer's name could not be found. Check HostName in ~/.ssh/config.`;
  if (/timed out|No route|Connection refused/i.test(t)) return `${host} could not be reached (${t.split('\n').pop()}).`;
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(t)) return `${host}: its host key changed since last time. Check it in a terminal (ssh ${host}) before trying again.`;
  if (/No such file|not found/i.test(t)) return 'Not found on ' + host + ': ' + (t.split('\n').filter((l) => !l.startsWith('sftp>')).pop() || t);
  return t.split('\n').filter((l) => !l.startsWith('sftp>')).join(' ').slice(0, 400) || `sftp to ${host} failed`;
}

/** One folder: { dir, entries: [{ name, dir, size, time }] }. Empty dir = the sign-in folder. */
async function list(host, dir = '') {
  clean(host, 'computer name');
  if (!hosts().some((h) => h.name === host)) throw new Error(`${host} is not a Host in ~/.ssh/config`);
  const out = await sftp(host, [...(dir ? ['cd ' + q(dir)] : []), 'pwd', 'ls -la']);
  let cwd = '';
  const entries = [];
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('sftp>')) continue;
    const w = /^Remote working directory: (.*)$/.exec(line);
    if (w) { cwd = w[1]; continue; }
    const m = /^([dl-])\S*\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\w{3}\s+\d+\s+[\d:]+)\s(.+)$/.exec(line);
    if (!m || m[4] === '.' || m[4] === '..') continue;
    entries.push({ name: m[4], dir: m[1] === 'd', link: m[1] === 'l', size: +m[2], time: m[3] });
  }
  entries.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { dir: cwd || dir, entries };
}

const tmpFile = () => path.join(os.tmpdir(), 'vforge-ssh-' + crypto.randomBytes(6).toString('hex'));

async function readUrl(u) {
  const { host, path: p } = parseUrl(u), local = tmpFile();
  try {
    await sftp(host, ['get ' + q(p) + ' ' + localArg(local)], 10 * 60000);
    return await fs.promises.readFile(local);
  } finally { fs.promises.rm(local, { force: true }).catch(() => {}); }
}

/** Upload next to the file first, then swap it in: the old file is kept as .bak until the new one has its name,
 *  so a broken connection leaves either the old or the new project under its name (or the old one as .bak). */
async function writeUrl(u, buf) {
  const { host, path: p } = parseUrl(u), local = tmpFile(), part = p + '.part', bak = p + '.bak';
  await fs.promises.writeFile(local, buf);
  try {
    await sftp(host, ['put ' + localArg(local) + ' ' + q(part), '-rm ' + q(bak), '-rename ' + q(p) + ' ' + q(bak), 'rename ' + q(part) + ' ' + q(p), '-rm ' + q(bak)], 10 * 60000);
  } finally { fs.promises.rm(local, { force: true }).catch(() => {}); }
}

async function existsUrl(u) {
  const { host, path: p } = parseUrl(u);
  try { await sftp(host, ['ls -l ' + q(p)], 20000); return true; } catch { return false; }
}

module.exports = { isRemote, parseUrl, makeUrl, hosts, list, readUrl, writeUrl, existsUrl };
