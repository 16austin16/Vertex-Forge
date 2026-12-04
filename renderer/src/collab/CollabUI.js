// "Work Together" window, the menubar chip and the commands for Claude.
import { el, btn } from '../ui/dom.js';

const area = (value = '', ph = '') => el('textarea', { class: 'vf-input collab-code', rows: 4, readonly: value ? 'true' : undefined, placeholder: ph, spellcheck: 'false' }, value);
const copyBtn = (ta, app) => btn('Copy', async () => { ta.select(); try { await navigator.clipboard.writeText(ta.value); } catch { document.execCommand('copy'); } app.toast('Copied: send it to your friend (Discord, WhatsApp…)'); });
const p = (t) => el('div', { class: 'vf-hint collab-p' }, t);

export function showCollabDialog(app) {
  const c = app.collab, body = el('div', { class: 'collab' });
  let close = () => {};
  const done = app.ui.dialog({ title: 'Work together', body, buttons: [{ label: 'Close', value: null }], onOpen: (m) => { close = () => m.closest('.modal-bg')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); } });
  const nameRow = () => {
    const inp = el('input', { class: 'vf-input', value: app.settings.get('collabName') || '', placeholder: 'Your name' });
    inp.addEventListener('change', () => app.settings.set('collabName', inp.value.trim()));
    inp.addEventListener('keydown', (e) => e.stopPropagation());
    return el('div', { class: 'collab-row' }, el('label', {}, 'Your name'), inp);
  };
  const show = (...nodes) => { body.innerHTML = ''; body.append(...nodes); };

  const home = () => {
    if (c.active) return people();
    show(nameRow(),
      p('Work on the same scene at the same time. One of you hosts with the scene open; the other joins and gets a copy. Every change shows up for both of you. Ctrl+Z only undoes your own changes, and what you hide is hidden only for you. An object one of you edits in Edit mode is locked for the other.'),
      el('div', { class: 'collab-btns' }, btn('Host: invite a friend', hostStep, 'primary'), btn('Join a friend', joinStep)),
      p('You swap two codes, no account needed. The connection goes straight between your computers (public STUN servers of Google and Cloudflare only tell each side its internet address). On some strict networks it cannot connect; then install a VPN such as Tailscale on both computers and try again.'));
  };

  const hostStep = async () => {
    show(p('Making an invite…'));
    let inv;
    try { inv = await c.invite(); } catch (e) { show(p('Could not start: ' + e.message), btn('Back', home)); return; }
    const code = area(inv.code), reply = area('', 'Paste the reply code from your friend here'), status = p('');
    const connect = btn('Connect', async () => {
      try {
        status.textContent = 'Connecting…';
        const who = await inv.accept(reply.value);
        status.textContent = `Connecting to ${who}… When it works, they appear below.`;
      } catch (e) { status.textContent = e.message; }
    }, 'primary');
    show(el('b', {}, '1. Send this invite code to your friend'), code, el('div', { class: 'collab-btns' }, copyBtn(code, app)),
      el('b', {}, '2. They paste it in Work together → Join, and send you a reply code. Paste it here'), reply, el('div', { class: 'collab-btns' }, connect), status,
      p('Each code works once: invite more friends one after another.'));
    const ev = () => { if (c.peers.size && body.isConnected) { c.events.removeEventListener('change', ev); people(); } };
    c.events.addEventListener('change', ev);
  };

  const joinStep = () => {
    const inv = area('', 'Paste the invite code from the host'), status = p('');
    const go = btn('Make my reply code', async () => {
      try {
        status.textContent = 'Working…';
        const j = await c.join(inv.value);
        const r = area(j.reply);
        show(el('b', {}, `Send this reply code back to ${j.hostName}`), r, el('div', { class: 'collab-btns' }, copyBtn(r, app)), p(`Waiting for ${j.hostName} to paste it… Your current scene is replaced by theirs. Save it first if you need it.`));
        j.joined.then(() => { app.toast(`Joined ${j.hostName}: you are working together`); if (body.isConnected) people(); }, (e) => { if (body.isConnected) show(p('Could not connect: ' + e.message), btn('Back', home)); });
      } catch (e) { status.textContent = e.message; }
    }, 'primary');
    show(nameRow(), el('b', {}, 'Paste the invite code from the host'), inv, el('div', { class: 'collab-btns' }, go, btn('Back', home)), status);
  };

  const people = () => {
    const list = el('div', { class: 'collab-people' });
    const me = el('div', { class: 'collab-person' }, el('span', { class: 'dot', style: 'background:#888' }), `${c.name} (you${c.role === 'host' ? ', host' : ''})`);
    list.append(me);
    for (const [id, x] of c.people) {
      const pr = c.presence.get(id);
      list.append(el('div', { class: 'collab-person' }, el('span', { class: 'dot', style: `background:${x.color}` }), x.name + (pr?.editing ? ` (editing ${app.sm.getById(pr.editing)?.name || ''})` : ''),
        el('span', { style: 'flex:1' }), btn('Go to view', () => { c.goTo(id); close(); })));
    }
    const acts = el('div', { class: 'collab-btns' });
    if (c.role === 'host') acts.append(btn('Invite another friend', hostStep));
    acts.append(btn('Leave', async () => { await c.leave(); home(); }, 'danger'));
    show(list, acts, p(c.role === 'host' ? 'You host: Save keeps the project in your file as usual. When you leave, the others keep a copy.' : 'Save (Ctrl+S) keeps a copy of the scene on your computer. When the host stops, you keep your copy.'));
  };

  home();
  const upd = () => { if (body.isConnected && c.active && body.querySelector('.collab-people')) people(); };
  c.events.addEventListener('change', upd);
  done.then(() => c.events.removeEventListener('change', upd));
  return done;
}

/** The "Working together" chip in the menubar. */
export function collabChip(app) {
  const c = app.collab;
  const chip = el('div', { class: 'collab-chip', 'data-tip': 'Working together: click to see who is here, invite or leave' });
  chip.addEventListener('click', () => showCollabDialog(app));
  const upd = () => {
    chip.style.display = c.active ? '' : 'none';
    chip.innerHTML = '';
    chip.append(el('span', { class: 'dot' }), `Together (${c.people.size + 1})`);
    for (const x of c.people.values()) chip.append(el('span', { class: 'mini', style: `background:${x.color}`, title: x.name }, x.name.slice(0, 1).toUpperCase()));
  };
  c.events.addEventListener('change', upd);
  upd();
  return chip;
}

export function registerCollabCommands(app) {
  const R = (d) => app.commands.register(d);
  const c = app.collab;
  let inv = null;
  R({ name: 'collab_invite', description: 'Work together: host the scene and make an invite code for one friend. Then collab_accept with their reply code.', params: { name: 'string? your name' }, run: async (_, p) => { if (p.name) app.settings.set('collabName', p.name); inv = await c.invite(); return { code: inv.code }; } });
  R({ name: 'collab_accept', description: 'Host: connect with the reply code the friend sent back.', params: { reply: 'string' }, run: async (_, p) => { if (!inv) throw new Error('collab_invite first'); return { friend: await inv.accept(p.reply) }; } });
  let joining = null;
  R({ name: 'collab_join', description: 'Join a friend: from their invite code, returns the reply code to send back. The scene arrives once they accept it (collab_status).', params: { code: 'string', name: 'string? your name' }, run: async (_, p) => { if (p.name) app.settings.set('collabName', p.name); joining = await c.join(p.code); joining.joined.catch(() => {}); return { reply: joining.reply, host: joining.hostName }; } });
  R({ name: 'collab_status', description: 'Working together: role, people, what they select and edit.', params: {}, run: () => ({ role: c.role, me: c.name, people: [...c.people].map(([id, x]) => ({ name: x.name, selected: (c.presence.get(id)?.sel || []).map((i) => app.sm.getById(i)?.name), editing: app.sm.getById(c.presence.get(id)?.editing)?.name || null })) }) });
  R({ name: 'collab_leave', description: 'Stop working together (the scene stays).', params: {}, run: async () => { await c.leave(); return { ok: true }; } });
}
