// Working together: one copy hosts, friends join with codes. Changes go out per object after every
// undo step; the host decides the order, so every copy ends with the same scene.
// Undo stays personal: changes from others are written into every undo step, so Ctrl+Z only takes
// back what you did yourself.
import * as THREE from 'three';
import { Peer } from './Peer.js';
import { Presence } from './Presence.js';
import { sameMesh } from './codec.js';
import { Room, newRoomCode, isRoomCode } from './Rendezvous.js';
import { normalizeMat } from '../core/SceneManager.js';
import { cloneShared } from '../core/snapshot.js';

const COLORS = ['#ff9f1c', '#2ec4b6', '#e71d36', '#a06cd5', '#3a86ff', '#8ac926'];
const COLL = '#coll';
const EXT = '#ext:';
const rid = () => Math.random().toString(36).slice(2, 10);

function deepEq(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || !a || !b || typeof a !== 'object') return false;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!deepEq(a[k], b[k])) return false;
  return true;
}
/** Same object, apart from whether it is shown (that is everyone's own choice). */
/** Collections as everyone shares them: hidden / folded open is each person's own. */
const sharedColls = (list) => (list || []).map(({ visible, open, ...c }) => c);
/** Shared collections with this person's own hidden / open state put back (new ones: shown, open). */
const withMine = (list, mine) => {
  const m = new Map((mine || []).map((c) => [c.id, c]));
  return sharedColls(list).map((c) => ({ ...c, visible: m.get(c.id)?.visible ?? true, open: m.get(c.id)?.open ?? true }));
};

const TRANSFORM = new Set(['position', 'quaternion', 'scale', 'visible', 'mesh']);
/** The same object apart from where it is (and whether it is shown). */
function onlyMoved(a, b, also = null) {
  if (!sameMesh(a.mesh, b.mesh)) return false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!TRANSFORM.has(k) && k !== also && !deepEq(a[k], b[k])) return false;
  return true;
}

function sameEntry(a, b) {
  if (a === b) return true;
  if (!sameMesh(a.mesh, b.mesh)) return false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (k !== 'mesh' && k !== 'visible' && !deepEq(a[k], b[k])) return false;
  return true;
}

export class Collab {
  constructor(app) {
    this.app = app;
    this.role = null; // 'host' | 'guest' | null
    this.id = rid();
    this.peers = new Map(); // host: peerId -> { peer, name, color }; guest: 'host' -> { peer }
    this.people = new Map(); // id -> { name, color, pose, sel, editing }
    this.synced = new Map();
    this.syncedText = new Map(); // '#coll' / '#ext:x' -> JSON
    this.pending = new Map(); // guest: key -> seq of a change not yet confirmed by the host
    this.seq = 0;
    this.presence = new Presence(app, this);
    this.events = new EventTarget();
    app.sm.on('history', () => this._changed());
    setInterval(() => this._tickPresence(), 150);
  }

  get active() { return !!this.role; }
  get name() { return (this.app.settings.get('collabName') || '').trim() || 'Me'; }
  _emit() { this.events.dispatchEvent(new Event('change')); this.app.ui?.updateCollabChip?.(); }

  // ---------------------------------------------------------------- starting
  /** Host: start (if needed) and make an invite code for one more friend. Returns { code, accept(reply) }. */
  async invite() {
    if (this.role === 'guest') throw new Error('Only the host can invite');
    this._startHosting();
    const peer = new Peer(), pid = rid();
    const code = await peer.invite({ kind: 'invite', name: this.name, id: this.id });
    const accept = async (reply) => {
      const r = await peer.accept(reply);
      const person = { peer, name: r.name || 'Friend', color: COLORS[(this.peers.size + 1) % COLORS.length], id: r.id || pid };
      peer.onOpen = () => this._welcome(person);
      peer.onMessage = (m) => this._fromGuest(person, m).catch((e) => console.error('[collab]', e));
      peer.onClose = () => this._guestLeft(person);
      return person.name;
    };
    return { code, accept, cancel: () => peer.close() };
  }

  _startHosting() {
    if (this.app.mode === 'edit') this.app.setMode('object');
    if (!this.role) { this.role = 'host'; this.app.commit('Start working together'); this._resync(); this._emit(); }
  }

  /** Host: the one code friends join with (made once, valid until you stop). The host does nothing more:
   *  a friend's copy knocks, gets an invite, sends its reply, all through the meeting servers. */
  host() {
    if (this.role === 'guest') return Promise.reject(new Error('Only the host can invite'));
    if (this.room) return Promise.resolve(this.room.code);
    // asked again while the room is starting (double click): the same room, not a second one left running
    return (this._hosting ||= this._openRoom().finally(() => { this._hosting = null; }));
  }
  async _openRoom() {
    const pending = new Map(); // friend's room id -> invite waiting for their reply
    const room = new Room(newRoomCode(), async (m, from, offerId) => {
      if (this.room !== room) return;
      if (m.t === 'knock') {
        if (pending.has(from)) return; // knocked again before our answer arrived
        pending.set(from, null); // making the invite takes seconds: later knocks must not make a second one
        let inv;
        try { inv = await this.invite(); } catch (e) { pending.delete(from); console.error('[collab] invite', e); return; }
        pending.set(from, inv);
        setTimeout(() => { if (pending.get(from) === inv) { pending.delete(from); inv.cancel(); } }, 90000);
        room.answer(from, offerId, { t: 'invite', code: inv.code });
      } else if (m.t === 'reply') {
        const inv = pending.get(from);
        if (!inv) return;
        pending.delete(from);
        inv.accept(m.code).catch((e) => console.error('[collab] reply', e));
      }
    });
    await room.start();
    this._startHosting();
    this.room = room;
    this._emit();
    return room.code;
  }

  /** Friend: join with the host's one code (VF-XXXX-XXXX-XXXX). Resolves when the scene has arrived. */
  async joinByCode(code, onStatus = () => {}) {
    if (!isRoomCode(code)) throw new Error('This is not a join code (it looks like VF-ABCD-EFGH-JKLM)');
    if (this.role) throw new Error('You are already working together');
    let j = null, hostPeer = null, fail;
    const failed = new Promise((_, rej) => { fail = rej; });
    const room = new Room(code, async (m, from) => {
      if (m.t !== 'invite' || j) return;
      hostPeer = from;
      try {
        onStatus('Found the host, connecting…');
        j = await this.join(m.code);
        j.joined.catch(fail);
        onStatus(`Connecting to ${j.hostName}…`);
        for (let i = 0; i < 6 && !this.role; i++) { room.send(hostPeer, { t: 'reply', code: j.reply }); /* straight to the host, however many are in the room */ await new Promise((r) => setTimeout(r, 4000)); }
      } catch (e) { fail(e); }
    });
    try {
      onStatus('Looking for the host…');
      await room.start();
      const knock = async () => { for (let i = 0; i < 10 && !j; i++) { await room.broadcast({ t: 'knock' }); await new Promise((r) => setTimeout(r, 3000)); } };
      knock();
      const found = new Promise((res) => { const t = setInterval(() => { if (j) { clearInterval(t); res(); } }, 200); setTimeout(() => clearInterval(t), 31000); });
      await Promise.race([found, failed, new Promise((_, rej) => setTimeout(() => !j && rej(new Error('No host answered this code. Check the code, and that the host still has Vertex Forge open')), 31000))]);
      const host = await Promise.race([j.joined, failed, new Promise((_, rej) => setTimeout(() => !this.role && rej(new Error('Could not connect to the host. On some strict networks this fails: try a VPN such as Tailscale on both computers')), 60000))]);
      return host;
    } catch (e) { j?.cancel(); throw e; } finally { room.stop(); }
  }

  /** Friend: from the host's invite code to the reply code. Resolves `joined` when the scene has arrived. */
  async join(code) {
    if (this.role) throw new Error('You are already working together');
    const peer = new Peer();
    const { invite, reply } = await peer.join(code, { name: this.name, id: this.id });
    const host = { peer, name: invite.name || 'Host', id: invite.id, color: COLORS[0] };
    let done, fail;
    const joined = new Promise((res, rej) => { done = res; fail = rej; });
    peer.onReceiving = (got, n) => this.app.status?.(`Receiving the scene… ${Math.round(got / n * 100)}%`);
    peer.onMessage = (m) => this._fromHost(host, m, done).catch((e) => { console.error('[collab]', e); fail(e); });
    peer.onClose = () => { fail(new Error('The connection closed')); this._hostLeft(host); };
    return { reply, hostName: host.name, joined, cancel: () => peer.close() };
  }

  async leave() {
    if (!this.role) return;
    const msg = { t: 'left', id: this.id };
    for (const p of this.peers.values()) { await p.peer.send(msg).catch(() => {}); p.peer.close(); }
    this._reset();
    this.app.toast('You stopped working together. The scene stays as it is');
  }
  _reset() {
    this.room?.stop(); this.room = null;
    this.role = null; this.peers.clear(); this.people.clear(); this.pending.clear();
    this.presence.clear();
    this._emit();
  }

  // ---------------------------------------------------------------- host side
  _state() {
    const h = this.app.sm.history;
    // hiding is each person's own: a friend who joins sees everything
    return { t: 'state', objects: h.current.objects.map((j) => (j.visible === false ? { ...j, visible: true } : j)), collections: withMine(h.current.collections, []), ext: this.app.extensions.serialize(), people: this._peopleList(), host: { id: this.id, name: this.name } };
  }
  _peopleList() {
    return [{ id: this.id, name: this.name, color: COLORS[0] }, ...[...this.peers.values()].map((p) => ({ id: p.id, name: p.name, color: p.color }))];
  }
  async _welcome(p) {
    this.peers.set(p.id, p);
    this.people.set(p.id, { name: p.name, color: p.color });
    this.app.toast(`${p.name} joined. Sending the scene…`);
    p.peer.onProgress = (i, n) => this.app.status?.(`Sending the scene to ${p.name}… ${Math.round(i / n * 100)}%`);
    await p.peer.send(this._state());
    p.peer.onProgress = null;
    this._toGuests({ t: 'people', people: this._peopleList() }, p);
    this._emit();
  }
  _guestLeft(p) {
    if (!this.peers.has(p.id)) return;
    this.peers.delete(p.id);
    this.people.delete(p.id);
    this.presence.drop(p.id);
    this.app.toast(`${p.name} left`);
    this._toGuests({ t: 'left', id: p.id });
    this._toGuests({ t: 'people', people: this._peopleList() });
    this._emit();
  }
  _toGuests(msg, except = null) { for (const p of this.peers.values()) if (p !== except) p.peer.send(msg).catch(() => {}); }

  async _fromGuest(p, m) {
    if (m.t === 'ops') {
      this._apply(m, false);
      p.peer.send({ t: 'ack', seq: m.seq });
      this._toGuests({ ...m, seq: undefined }, p);
    } else if (m.t === 'presence') {
      this.presence.update(p.id, { ...m, name: p.name, color: p.color });
      this._toGuests({ ...m, name: p.name, color: p.color }, p);
    } else if (m.t === 'left') p.peer.close();
  }

  // ---------------------------------------------------------------- guest side
  async _fromHost(host, m, joined) {
    if (m.t === 'state') {
      const a = this.app;
      if (a.mode === 'edit') a.setMode('object');
      a.sm.deserialize({ objects: m.objects, collections: m.collections, selection: [] });
      a.extensions.deserialize(m.ext || {});
      a.sm.history.reset();
      a.filePath = null;
      this.role = 'guest';
      this.peers.set('host', host);
      this._setPeople(m.people);
      this._resync();
      a.updateTitle();
      a.status?.('');
      a.frameSelection?.();
      this._emit();
      joined?.(host.name);
    } else if (m.t === 'ops') this._apply(m, true);
    else if (m.t === 'ack') { for (const [k, s] of this.pending) if (s <= m.seq) this.pending.delete(k); }
    else if (m.t === 'presence') this.presence.update(m.id, m);
    else if (m.t === 'people') { this._setPeople(m.people); this._emit(); }
    else if (m.t === 'left') {
      if (m.id === host.id) { host.peer.close(); return; }
      this.people.delete(m.id); this.presence.drop(m.id); this._emit();
    }
  }
  _setPeople(list) {
    this.people.clear();
    for (const x of list || []) if (x.id !== this.id) this.people.set(x.id, { name: x.name, color: x.color });
    for (const id of [...this.presence.ids()]) if (!this.people.has(id)) this.presence.drop(id);
  }
  _hostLeft(host) {
    if (this.role !== 'guest') return;
    this._reset();
    this.app.toast(`${host.name} stopped the session. You keep your copy: save it if you want it (Ctrl+S)`, 'warn', 9000);
  }

  // ---------------------------------------------------------------- sending changes
  _resync() {
    const h = this.app.sm.history;
    this.synced = new Map(h.current.objects.map((j) => [j.id, j]));
    this.syncedText = new Map([[COLL, JSON.stringify(sharedColls(h.current.collections))], ...Object.entries(this.app.extensions.serialize()).map(([k, v]) => [EXT + k, JSON.stringify(v ?? null)])]);
  }

  _changed() {
    if (!this.role || this._applying) return;
    const cur = this.app.sm.history.current;
    if (!cur) return;
    const upsert = [], remove = [], seen = new Set(), keys = [];
    for (const j of cur.objects) {
      seen.add(j.id);
      const s = this.synced.get(j.id);
      if (!s || !sameEntry(s, j)) { upsert.push(j); this.synced.set(j.id, j); keys.push(j.id); }
    }
    for (const id of [...this.synced.keys()]) if (!seen.has(id)) { remove.push(id); this.synced.delete(id); keys.push(id); }
    const msg = { t: 'ops', from: this.id, upsert, remove };
    const shared = sharedColls(cur.collections), c = JSON.stringify(shared); // hiding a collection stays on this computer
    if (c !== this.syncedText.get(COLL)) { msg.collections = shared; this.syncedText.set(COLL, c); keys.push(COLL); }
    for (const [k, v] of Object.entries(this.app.extensions.serialize())) {
      const s = JSON.stringify(v ?? null);
      if (s !== this.syncedText.get(EXT + k)) { (msg.ext ||= {})[k] = v ?? null; this.syncedText.set(EXT + k, s); keys.push(EXT + k); }
    }
    if (!keys.length) return;
    if (this.role === 'host') this._toGuests(msg);
    else {
      msg.seq = ++this.seq;
      for (const k of keys) this.pending.set(k, msg.seq);
      this.peers.get('host')?.peer.send(msg);
    }
  }

  // ---------------------------------------------------------------- receiving changes
  /** Write a change from someone else into the scene and into every undo step. */
  _apply(m, guest) {
    const a = this.app, sm = a.sm, h = sm.history;
    const skip = (k) => guest && this.pending.has(k); // our own newer change wins: the host will apply it after this one
    const states = [...h.undoStack.map((e) => e.state), ...h.redoStack.map((e) => e.state), h.current].filter(Boolean);
    const put = (id, j) => { for (const s of states) { const i = s.objects.findIndex((x) => x.id === id); if (j) { if (i >= 0) s.objects[i] = j; else s.objects.push(j); } else if (i >= 0) s.objects.splice(i, 1); } };
    this._applying = true;
    try {
      const ups = (m.upsert || []).filter((j) => !skip(j.id)), rem = (m.remove || []).filter((id) => !skip(id));
      const coll = m.collections && !skip(COLL);
      const moved = new Set(), recoloured = new Set(); // only moved / turned / scaled, or materials changed: no need to build the mesh again
      for (const j of ups) {
        const o = sm.getById(j.id), prev = this.synced.get(j.id);
        j.visible = o ? o.userData.vf.selfVisible !== false : !sm.isolated;
        if (o && prev && onlyMoved(prev, j)) moved.add(j.id);
        else if (o && prev && onlyMoved(prev, j, 'mats')) recoloured.add(j.id);
        put(j.id, j);
        this.synced.set(j.id, j);
      }
      for (const id of rem) { put(id, null); this.synced.delete(id); }
      if (coll) { for (const s of states) s.collections = withMine(m.collections, sm.collections); this.syncedText.set(COLL, JSON.stringify(sharedColls(m.collections))); }
      const touched = [...ups.map((j) => j.id), ...rem];
      if (a.mode === 'edit' && touched.includes(a.edit.obj?.userData.vf.id)) { a.setMode('object'); a.toast('Someone else changed the object you were editing', 'warn'); }
      if (coll) { // rebuild everything (rare)
        const sel = sm.selection.map((o) => o.userData.vf.id);
        sm.deserialize({ ...h.current, selection: sel }, { silent: true });
      } else {
        for (const id of rem) { const o = sm.getById(id); if (o) sm.remove(o); }
        for (const j of ups) {
          const o = moved.has(j.id) && sm.getById(j.id);
          const r = !o && recoloured.has(j.id) && sm.getById(j.id);
          if (o) { o.position.fromArray(j.position); o.quaternion.fromArray(j.quaternion); o.scale.fromArray(j.scale); o.updateMatrixWorld(true); if (sm.usesWorldUV(o)) sm.updateGeometry(o); }
          else if (r) {
            const uvOf = (ms) => JSON.stringify(ms.map((m) => m?.uv ?? null));
            const before = uvOf(r.userData.vf.mats);
            r.position.fromArray(j.position); r.quaternion.fromArray(j.quaternion); r.scale.fromArray(j.scale); r.updateMatrixWorld(true);
            r.userData.vf.mats = j.mats.map((m) => normalizeMat(cloneShared(m)));
            sm._rebuildMaterials(r);
            if (uvOf(r.userData.vf.mats) !== before || sm.usesWorldUV(r)) sm.updateGeometry(r);
            sm.emit('material', r);
          } else this._replace(j);
        }
      }
      for (const [k, v] of Object.entries(m.ext || {})) {
        if (skip(EXT + k)) continue;
        a.extensions.list.find((e) => e.id === k)?.deserialize?.(a, v);
        this.syncedText.set(EXT + k, JSON.stringify(v ?? null));
      }
      if (touched.length || coll || m.ext) {
        h.dirty = true;
        a.updateTitle();
        a.events.emit('scene');
        a.viewport.requestRender();
        this.presence.refresh();
      }
    } finally { this._applying = false; }
  }
  _replace(j) {
    const sm = this.app.sm, o = sm.getById(j.id);
    const at = o ? sm.objects.indexOf(o) : -1, sel = sm.selection.slice();
    if (o) sm.remove(o);
    const n = sm.addSerialized(j);
    if (at >= 0) { sm.objects.splice(sm.objects.indexOf(n), 1); sm.objects.splice(at, 0, n); }
    if (o && sel.includes(o)) { sm.selection = sel.map((x) => (x === o ? n : x)).filter((x) => sm.objects.includes(x)); sm.emit('selection', sm.selection); }
    const lock = this.presence.lockOf(j.id);
    if (lock) n.userData.vf.peerLock = lock;
    return n;
  }

  // ---------------------------------------------------------------- presence
  _tickPresence() {
    if (!this.role || !this.peers.size) return;
    const a = this.app, pose = a.viewport.fly.getPose();
    const p = { t: 'presence', id: this.id, name: this.name, pose: { position: pose.position.map((x) => +x.toFixed(3)), yaw: +pose.yaw.toFixed(2), pitch: +pose.pitch.toFixed(2) }, sel: a.sm.selection.map((o) => o.userData.vf.id), editing: a.mode === 'edit' ? a.edit.obj?.userData.vf.id || null : null };
    if (this.role === 'host') p.color = COLORS[0];
    const key = JSON.stringify(p);
    if (key === this._lastPresence && Date.now() - this._presenceAt < 3000) return;
    this._lastPresence = key; this._presenceAt = Date.now();
    if (this.role === 'host') this._toGuests(p); else this.peers.get('host')?.peer.send(p);
  }
  /** Fly to where someone is looking. */
  goTo(id) {
    const p = this.presence.get(id)?.pose;
    if (p) this.app.viewport.fly.setPose(p.position, p.yaw, p.pitch);
  }
}

export const lockedBy = (o) => o?.userData.vf.peerLock || null;
export { THREE };
