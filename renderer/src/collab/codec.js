// Messages between Vertex Forge copies: JSON with typed arrays as base64 and textures sent
// once per peer (by hash), gzip-compressed.

const TA = { Float64Array, Float32Array, Uint32Array, Uint16Array, Uint8Array, Int32Array };
const TEX_MIN = 1024;

function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s) {
  const bin = atob(s), u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

const hashes = new Map(); // texture string -> hash
async function texHash(s) {
  let h = hashes.get(s);
  if (!h) {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s)));
    h = [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
    hashes.set(s, h);
  }
  return h;
}

/** Texture strings (data URLs) in value, replaced by { __tex: hash }. Returns the new value and the textures used. */
async function stripTextures(value) {
  const used = new Map();
  const walk = async (x) => {
    if (typeof x === 'string') {
      if (x.length >= TEX_MIN && x.startsWith('data:')) { const h = await texHash(x); used.set(h, x); return { __tex: h }; }
      return x;
    }
    if (!x || typeof x !== 'object') return x;
    if (ArrayBuffer.isView(x)) return x;
    if (Array.isArray(x)) { const o = new Array(x.length); for (let i = 0; i < x.length; i++) o[i] = await walk(x[i]); return o; }
    const o = {};
    for (const k in x) o[k] = await walk(x[k]);
    return o;
  };
  return { value: await walk(value), used };
}

async function gzip(bytes, how) {
  const s = new Blob([bytes]).stream().pipeThrough(how === 'in' ? new DecompressionStream('gzip') : new CompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

const sameArr = (a, b) => a === b;
/** Same packed mesh (unchanged parts of undo snapshots are shared, so comparing the arrays themselves is enough). */
export function sameMesh(a, b) {
  if (a === b) return true;
  if (!a?.packed || !b?.packed) return false;
  for (const k of ['pos', 'len', 'idx', 'mat']) if (!sameArr(a[k], b[k])) return false;
  if (a.smooth !== b.smooth || a.autoSmoothAngle !== b.autoSmoothAngle || a.weighted !== b.weighted) return false;
  if (a.uv.has !== b.uv.has || a.uv.val !== b.uv.val) return false;
  const ca = Object.keys(a.col), cb = Object.keys(b.col);
  if (ca.length !== cb.length) return false;
  for (const ch of ca) if (!b.col[ch] || a.col[ch].has !== b.col[ch].has || a.col[ch].val !== b.col[ch].val) return false;
  return true;
}

/**
 * A change to an object whose shape did not change since the last one sent to this peer goes without its mesh
 * (moving a big model sent all of it every time); the peer puts back the mesh it got from us last.
 * sent: Map object id -> mesh last sent to this peer (updated here).
 */
function skipSameMeshes(msg, sent) {
  if (!sent || msg?.t !== 'ops' || !msg.upsert?.length) return msg;
  const upsert = msg.upsert.map((j) => {
    if (!j.mesh) return j;
    const last = sent.get(j.id);
    sent.set(j.id, j.mesh);
    return last && sameMesh(last, j.mesh) ? { ...j, mesh: { sameAsLast: true } } : j;
  });
  for (const id of msg.remove || []) sent.delete(id);
  return { ...msg, upsert };
}
/** Puts back meshes left out by skipSameMeshes. got: Map object id -> mesh last received from this peer. */
function restoreMeshes(msg, got) {
  if (!got || msg?.t !== 'ops') return msg;
  for (const j of msg.upsert || []) {
    if (j.mesh?.sameAsLast) { const m = got.get(j.id); if (!m) throw new Error('missing mesh ' + j.id); j.mesh = m; } else if (j.mesh) got.set(j.id, j.mesh);
  }
  for (const id of msg.remove || []) got.delete(id);
  return msg;
}

/**
 * Encode a message for one peer. known: Set of texture hashes the peer already has (updated here).
 * sentMeshes: Map of the meshes last sent to this peer, so unchanged ones are left out.
 * @returns {Promise<Uint8Array>}
 */
export async function encode(msg, known = new Set(), sentMeshes = null) {
  const { value, used } = await stripTextures(skipSameMeshes(msg, sentMeshes));
  const textures = {};
  for (const [h, s] of used) if (!known.has(h)) { textures[h] = s; known.add(h); }
  const json = JSON.stringify({ m: value, textures }, (k, v) => (ArrayBuffer.isView(v) ? { __ta: [v.constructor.name, b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength))] } : v));
  return gzip(new TextEncoder().encode(json));
}

/** Decode a message. store: Map hash -> texture string kept for the connection; gotMeshes: meshes last received. */
export async function decode(bytes, store, gotMeshes = null) {
  const json = new TextDecoder().decode(await gzip(bytes, 'in'));
  const data = JSON.parse(json, (k, v) => {
    if (v && typeof v === 'object' && v.__ta) { const u8 = unb64(v.__ta[1]), T = TA[v.__ta[0]] || Uint8Array; return new T(u8.buffer, 0, u8.byteLength / T.BYTES_PER_ELEMENT); }
    return v;
  });
  for (const h in data.textures) store.set(h, data.textures[h]);
  const walk = (x) => {
    if (!x || typeof x !== 'object' || ArrayBuffer.isView(x)) return x;
    if (x.__tex) { const s = store.get(x.__tex); if (s == null) throw new Error('missing texture ' + x.__tex); return s; }
    if (Array.isArray(x)) { for (let i = 0; i < x.length; i++) x[i] = walk(x[i]); return x; }
    for (const k in x) x[k] = walk(x[k]);
    return x;
  };
  return restoreMeshes(walk(data.m), gotMeshes);
}

/** Short text codes (invite and reply): compressed JSON in base64url. */
export async function toCode(obj) {
  const z = await gzip(new TextEncoder().encode(JSON.stringify(obj)));
  return 'VF1-' + b64(z).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function fromCode(code) {
  const s = String(code).trim().replace(/\s+/g, '');
  if (!s.startsWith('VF1-')) throw new Error('This is not a Vertex Forge code');
  let t = s.slice(4).replace(/-/g, '+').replace(/_/g, '/');
  while (t.length % 4) t += '=';
  try { return JSON.parse(new TextDecoder().decode(await gzip(unb64(t), 'in'))); } catch { throw new Error('The code is incomplete: copy all of it'); }
}
