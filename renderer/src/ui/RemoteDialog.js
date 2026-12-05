// File → Open / Save on another computer over SSH. The computers are the Host entries of ~/.ssh/config;
// files are read and written with the system's OpenSSH (native/ssh.js), as ssh://Host/path.
import { el, btn, KEEP_OPEN } from './dom.js';

const EXT = '.vforge';
const join = (dir, name) => (dir.endsWith('/') ? dir : dir + '/') + name;
const up = (dir) => { const d = dir.replace(/\/+$/, ''); const i = d.lastIndexOf('/'); return i <= 0 ? '/' : d.slice(0, i); };

/** Pick a remote project. save: also a file name box. Resolves with ssh://Host/path or null. */
export async function pickRemote(app, { save = false, name = 'scene.vforge' } = {}) {
  const ssh = app.native?.ssh;
  if (!ssh) { app.toast('Remote files need the desktop app', 'warn'); return null; }
  let hosts = [];
  try { hosts = await ssh.hosts(); } catch (e) { app.toast('Could not read ~/.ssh/config: ' + (e.message || e), 'error'); return null; }
  if (!hosts.length) { app.toast('No computers in ~/.ssh/config. Add a Host entry (HostName, User, IdentityFile) first.', 'warn', 9000); return null; }

  const last = app.settings.get('remoteLast') || {};
  let host = hosts.some((h) => h.name === last.host) ? last.host : hosts[0].name;
  let dir = host === last.host ? last.dir || '' : '';
  let chosen = null, busy = 0;

  const hostSel = el('select', { class: 'vf-input' }, ...hosts.map((h) => el('option', { value: h.name }, `${h.name}  (${h.user ? h.user + '@' : ''}${h.hostName})`)));
  hostSel.value = host;
  const pathInp = el('input', { class: 'vf-input remote-path', spellcheck: 'false', 'data-own-enter': '' });
  const list = el('div', { class: 'remote-list' });
  const status = el('div', { class: 'vf-hint' });
  const nameInp = el('input', { class: 'vf-input', value: name, spellcheck: 'false' });
  for (const i of [pathInp, nameInp]) i.addEventListener('keydown', (e) => e.stopPropagation());
  pathInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); load(pathInp.value.trim()); } });

  const load = async (d) => {
    const my = ++busy;
    status.textContent = `Connecting to ${host}…`;
    list.classList.add('loading');
    try {
      const r = await ssh.list(host, d);
      if (my !== busy) return;
      dir = r.dir; pathInp.value = dir;
      list.innerHTML = '';
      if (dir !== '/') list.append(item('..', true, () => load(up(dir))));
      const shown = r.entries.filter((e) => e.dir || e.link || e.name.toLowerCase().endsWith(EXT));
      for (const e of shown) {
        if (e.dir || e.link) list.append(item(e.name, true, () => load(join(dir, e.name))));
        else list.append(item(e.name, false, () => pick(e.name), () => { nameInp.value = e.name; mark(e.name); }, e));
      }
      status.textContent = shown.some((e) => !e.dir && !e.link) ? '' : `No ${EXT} files in this folder`;
      app.settings.set('remoteLast', { host, dir });
    } catch (e) {
      if (my !== busy) return;
      status.textContent = e.message?.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || String(e);
    } finally { if (my === busy) list.classList.remove('loading'); }
  };
  const mark = (n) => { for (const r of list.children) r.classList.toggle('sel', r.dataset.name === n); };
  const item = (label, isDir, open, select = null, info = null) => {
    const r = el('div', { class: 'remote-item' + (isDir ? ' dir' : '') }, el('span', { class: 'ic' }, isDir ? '📁' : '📄'), el('span', { class: 'nm' }, label),
      info ? el('span', { class: 'sz' }, `${info.size >= 1048576 ? (info.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(info.size / 1024)) + ' KB'} · ${info.time}`) : '');
    r.dataset.name = label;
    r.addEventListener('click', () => (isDir ? open() : select?.()));
    r.addEventListener('dblclick', () => open());
    return r;
  };
  let closeModal = () => {};
  const pick = (n) => {
    n = (n || '').trim();
    if (!n || !dir) return;
    if (!n.toLowerCase().endsWith(EXT)) n += EXT;
    chosen = `ssh://${encodeURIComponent(host)}${join(dir, n).startsWith('/') ? '' : '/'}${join(dir, n)}`;
    closeModal();
  };
  hostSel.addEventListener('change', () => { host = hostSel.value; dir = ''; load(''); });

  const body = el('div', { class: 'remote' },
    el('div', { class: 'vf-row' }, el('label', {}, 'Computer'), hostSel),
    el('div', { class: 'vf-row' }, el('label', {}, 'Folder'), pathInp, btn('Up', () => load(up(dir)))),
    list,
    ...(save ? [el('div', { class: 'vf-row' }, el('label', {}, 'File name'), nameInp)] : []),
    status,
    el('div', { class: 'vf-hint' }, 'Computers come from your SSH config (~/.ssh/config). Sign-in must work without typing a password: a key (IdentityFile) or ssh-agent.'));

  const v0 = await app.ui.dialog({
    title: save ? 'Save to another computer (SSH)' : 'Open from another computer (SSH)', body,
    buttons: [{ label: 'Cancel', value: null }, { label: save ? 'Save' : 'Open', primary: true, value: () => {
      pick(save ? nameInp.value : list.querySelector('.sel')?.dataset.name);
      if (!chosen) { status.textContent = save ? 'Type a file name' : 'Pick a .vforge file first'; return KEEP_OPEN; }
      return chosen;
    } }],
    onOpen: (m) => { closeModal = () => m.closest('.modal-bg')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); load(dir); },
  });
  const v = v0 || chosen;
  if (v) await ssh.allow(v); // only files picked here may be read or written over SSH
  return v;
}
