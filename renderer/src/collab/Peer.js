// One connection to another Vertex Forge copy: WebRTC data channel, set up by exchanging two codes
// (no server of our own; public STUN servers only tell each side its internet address).
import { encode, decode, toCode, fromCode } from './codec.js';

const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const CHUNK = 60000;
const HEAD = 12; // message id, chunk index, chunk count (uint32 each)
const MAX_CHUNKS = 40000; // 2.4 GB: more is a broken or hostile message

function gathered(pc, ms = 6000) {
  return new Promise((res) => {
    if (pc.iceGatheringState === 'complete') return res();
    const t = setTimeout(res, ms); // use what was found so far
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
  });
}

export class Peer {
  constructor() {
    this.pc = new RTCPeerConnection({ iceServers: ICE });
    this.known = new Set(); // textures the other side has
    this.store = new Map(); // textures received
    this.sentMeshes = new Map(); // object id -> mesh last sent (unchanged ones are not sent again)
    this.gotMeshes = new Map(); // object id -> mesh last received
    this.onMessage = () => {};
    this.onOpen = () => {};
    this.onClose = () => {};
    this.onProgress = null; // (sent, total) while a large message goes out
    this._parts = new Map();
    this._next = 1;
    this._queue = Promise.resolve();
    this.closed = false;
    this.pc.addEventListener('connectionstatechange', () => { if (['failed', 'closed'].includes(this.pc.connectionState)) this._lost(); });
  }

  _wire(ch) {
    this.ch = ch;
    ch.binaryType = 'arraybuffer';
    ch.bufferedAmountLowThreshold = 1 << 20;
    ch.onopen = () => this.onOpen();
    ch.onclose = () => this._lost();
    ch.onmessage = (e) => this._chunk(new Uint8Array(e.data));
  }
  _lost() { if (this.closed) return; this.closed = true; this.onClose(); }

  /** Host: the invite code for a friend. */
  async invite(info) {
    this._wire(this.pc.createDataChannel('vf', { ordered: true }));
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await gathered(this.pc);
    return toCode({ ...info, sdp: this.pc.localDescription.sdp });
  }
  /** Host: the friend's reply code. */
  async accept(code) {
    const r = await fromCode(code);
    if (r.kind !== 'reply') throw new Error('Paste the reply code your friend sent back (it starts with VF1-)');
    await this.pc.setRemoteDescription({ type: 'answer', sdp: r.sdp });
    return r;
  }
  /** Friend: the invite code; returns the reply code to send back. */
  async join(code, info) {
    const r = await fromCode(code);
    if (r.kind !== 'invite') throw new Error('Paste the invite code from the person who hosts');
    this.pc.addEventListener('datachannel', (e) => this._wire(e.channel));
    await this.pc.setRemoteDescription({ type: 'offer', sdp: r.sdp });
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await gathered(this.pc);
    return { invite: r, reply: await toCode({ ...info, kind: 'reply', sdp: this.pc.localDescription.sdp }) };
  }

  /** Messages go out one after another, in order. */
  send(msg) {
    const p = this._queue.then(() => this._send(msg));
    this._queue = p.catch(() => {});
    return p;
  }
  async _send(msg) {
    if (this.closed || this.ch?.readyState !== 'open') return;
    const bytes = await encode(msg, this.known, this.sentMeshes), id = this._next++, n = Math.max(1, Math.ceil(bytes.length / CHUNK));
    for (let i = 0; i < n; i++) {
      if (this.ch.bufferedAmount > 8 << 20) await new Promise((r) => { this.ch.onbufferedamountlow = () => { this.ch.onbufferedamountlow = null; r(); }; });
      if (this.closed || this.ch.readyState !== 'open') return;
      const part = bytes.subarray(i * CHUNK, (i + 1) * CHUNK), f = new Uint8Array(HEAD + part.length), dv = new DataView(f.buffer);
      dv.setUint32(0, id); dv.setUint32(4, i); dv.setUint32(8, n);
      f.set(part, HEAD);
      this.ch.send(f);
      if (n > 20) this.onProgress?.(i + 1, n);
    }
  }
  _chunk(f) {
    if (f.length < HEAD) return;
    const dv = new DataView(f.buffer, f.byteOffset), id = dv.getUint32(0), i = dv.getUint32(4), n = dv.getUint32(8);
    if (!n || n > MAX_CHUNKS || i >= n) return console.warn('[collab] bad chunk', { id, i, n });
    let p = this._parts.get(id);
    if (!p) { p = { list: new Array(n), got: 0 }; this._parts.set(id, p); }
    if (p.list.length !== n || p.list[i]) return console.warn('[collab] repeated or mismatched chunk', { id, i, n }); // each part counts once
    p.list[i] = f.slice(HEAD);
    p.got++;
    if (n > 20) this.onReceiving?.(p.got, n);
    if (p.got < n) return;
    this._parts.delete(id);
    const all = new Uint8Array(p.list.reduce((s, x) => s + x.length, 0));
    let o = 0;
    for (const x of p.list) { all.set(x, o); o += x.length; }
    // decode in order: a later small message must not overtake a big one
    this._rx = (this._rx || Promise.resolve()).then(() => decode(all, this.store, this.gotMeshes)).then((m) => this.onMessage(m)).catch((e) => console.error('[collab] message', e));
  }

  close() { this.closed = true; try { this.ch?.close(); } catch {} try { this.pc.close(); } catch {} }
}
