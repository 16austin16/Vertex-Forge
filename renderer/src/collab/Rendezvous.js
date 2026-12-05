// Meeting by one short code (VF-XXXX-XXXX-XXXX). Two public WebTorrent trackers pass the connection
// codes between the host and a friend, so only the friend types anything. Everything sent through
// them is sealed with a key made from the code (AES-GCM): the trackers see only a hash of the code.
const TRACKERS = ['wss://tracker.openwebtorrent.com', 'wss://tracker.webtorrent.dev'];
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const OFFERS = 5; // a friend's message reaches up to this many in the room (the host and other friends)

export function newRoomCode() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return 'VF-' + [...b].map((x) => ALPHA[x % 32]).join('').replace(/(.{4})(?=.)/g, '$1-');
}
export const isRoomCode = (s) => /^VF-?[A-Z2-9]{4}-?[A-Z2-9]{4}-?[A-Z2-9]{4}$/i.test(String(s).trim());
const norm = (s) => String(s).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

const bin = (u8) => { let s = ''; for (const x of u8) s += String.fromCharCode(x); return s; };
const rnd = (n) => bin(crypto.getRandomValues(new Uint8Array(n)));

async function roomKeys(code) {
  const enc = new TextEncoder(), c = norm(code);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', enc.encode('vertex-forge-room:' + c)));
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('vertex-forge-key:' + c));
  return { infoHash: bin(hash), key: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']) };
}
async function seal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj))));
  const all = new Uint8Array(12 + c.length); all.set(iv); all.set(c, 12);
  return btoa(bin(all));
}
async function unseal(key, s) {
  try {
    const a = Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: a.subarray(0, 12) }, key, a.subarray(12))));
  } catch { return null; } // not ours (wrong code) or damaged
}

/** A room on the trackers. onMessage(msg, fromPeerId, offerId) for every message sealed with this code. */
export class Room {
  constructor(code, onMessage) {
    this.code = code;
    this.onMessage = onMessage;
    this.peerId = rnd(20);
    this.sockets = [];
    this.seen = new Set();
    this.stopped = false;
  }

  /** Connect; resolves when at least one tracker answers. */
  async start() {
    const { infoHash, key } = await roomKeys(this.code);
    this.infoHash = infoHash; this.key = key;
    const opened = TRACKERS.map((url) => new Promise((res) => this._connect(url, res)));
    const ok = await Promise.race([Promise.any(opened.map((p) => p.then((s) => (s ? s : Promise.reject())))).catch(() => null), new Promise((r) => setTimeout(() => r(null), 10000))]);
    if (!ok) { this.stop(); throw new Error('Could not reach the meeting servers (WebTorrent trackers). Check the internet connection, or use two codes instead'); }
    this._timer = setInterval(() => this._announce(), 50000); // stay in the room (trackers forget after ~2 minutes)
  }
  _connect(url, opened, wait = 2000) {
    if (this.stopped) return opened?.(null);
    let ws;
    try { ws = new WebSocket(url); } catch { return opened?.(null); }
    const s = { url, ws, open: false };
    this.sockets.push(s);
    ws.onopen = () => { s.open = true; this._announce(s, 'started'); opened?.(s); opened = null; wait = 2000; };
    ws.onmessage = (e) => this._got(e.data);
    ws.onclose = () => {
      s.open = false;
      this.sockets = this.sockets.filter((x) => x !== s);
      opened?.(null); opened = null;
      if (!this.stopped) setTimeout(() => this._connect(url, null, Math.min(wait * 2, 60000)), wait);
    };
    ws.onerror = () => {};
  }
  _send(s, o) { if (s.open) try { s.ws.send(JSON.stringify({ info_hash: this.infoHash, peer_id: this.peerId, ...o })); } catch {} }
  _announce(only = null, event) {
    for (const s of only ? [only] : this.sockets) this._send(s, { action: 'announce', numwant: 0, uploaded: 0, downloaded: 0, left: 0, offers: [], ...(event ? { event } : {}) });
  }

  async _got(data) {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    const box = m.offer || m.answer;
    if (!box?.sdp || m.peer_id === this.peerId) return;
    const msg = await unseal(this.key, box.sdp);
    if (!msg || this.seen.has(msg.n)) return; // both trackers deliver the same message
    this.seen.add(msg.n);
    if (msg.to && msg.to !== btoa(this.peerId)) return;
    this.onMessage(msg, m.peer_id, m.offer_id);
  }

  /** To everyone in the room (up to OFFERS of them); `to` limits it to one peer. */
  async broadcast(msg, to = null) {
    const sdp = await seal(this.key, { ...msg, n: rnd(8), ...(to ? { to: btoa(to) } : {}) });
    const offers = Array.from({ length: OFFERS }, () => ({ offer_id: rnd(20), offer: { type: 'offer', sdp } }));
    for (const s of this.sockets) this._send(s, { action: 'announce', numwant: OFFERS, uploaded: 0, downloaded: 0, left: 0, offers });
  }
  /** Reply to one message. */
  async answer(peerId, offerId, msg) {
    const sdp = await seal(this.key, { ...msg, n: rnd(8) });
    for (const s of this.sockets) this._send(s, { action: 'announce', to_peer_id: peerId, offer_id: offerId, answer: { type: 'answer', sdp } });
  }

  /** To one peer of the room (trackers pass an answer to the peer it names, whatever the offer id). */
  send(peerId, msg) { return this.answer(peerId, rnd(20), msg); }

  stop() {
    this.stopped = true;
    clearInterval(this._timer);
    for (const s of this.sockets) { this._send(s, { action: 'announce', event: 'stopped', numwant: 0, uploaded: 0, downloaded: 0, left: 0 }); try { s.ws.close(); } catch {} }
    this.sockets = [];
  }
}
