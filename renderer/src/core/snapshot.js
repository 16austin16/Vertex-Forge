// Memory-light scene snapshots for undo, and texture sharing for save files.
// Texture data URLs are megabytes long: they are always shared by reference, never copied.

/** Deep copy of plain data that shares strings (structuredClone duplicates them). */
export function cloneShared(x) {
  if (Array.isArray(x)) return x.map(cloneShared);
  if (x && typeof x === 'object') { const o = {}; for (const k in x) o[k] = cloneShared(x[k]); return o; }
  return x;
}

const pool = new Map();
/** One shared instance per distinct texture string. */
export function intern(s) {
  if (typeof s !== 'string' || s.length < 1024) return s;
  const hit = pool.get(s);
  if (hit !== undefined) return hit;
  pool.set(s, s);
  return s;
}
const TEX = ['map', 'normalMap', 'specMap'];
export function internMat(m) {
  for (const k of TEX) if (m[k]) m[k] = intern(m[k]);
  m.layers?.forEach((l) => l && internMat(l));
  return m;
}

// ---- meshes as typed arrays -------------------------------------------------------------------
const same = (a, b) => { if (a === b) return true; if (!a || !b || a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

/** Pack an EditMesh. If it equals `prev` (a previous pack), prev's arrays are reused so unchanged meshes cost nothing. */
export function packMesh(m, prev = null) {
  m._sync();
  const nF = m.faces.length;
  let nC = 0;
  for (const f of m.faces) nC += f.length;
  const pos = new Float64Array(m.positions.length * 3), len = new Uint32Array(nF), idx = new Uint32Array(nC);
  m.positions.forEach((p, i) => { pos[3 * i] = p[0]; pos[3 * i + 1] = p[1]; pos[3 * i + 2] = p[2]; });
  let c = 0;
  m.faces.forEach((f, i) => { len[i] = f.length; for (const v of f) idx[c++] = v; });
  const layer = (list, w, T) => { // per-corner values with a "has data" flag per face
    const has = new Uint8Array(nF), val = new T(nC * w);
    let o = 0;
    for (let i = 0; i < nF; i++) {
      const l = list[i];
      if (l) { has[i] = 1; for (let k = 0; k < len[i]; k++) for (let j = 0; j < w; j++) val[o + k * w + j] = l[k]?.[j] ?? 0; }
      o += len[i] * w;
    }
    return { has, val };
  };
  const out = { packed: true, pos, len, idx, mat: Uint16Array.from(m.faceMat, (x) => x | 0), uv: layer(m.uvs, 2, Float64Array), col: {}, smooth: m.smooth, autoSmoothAngle: m.autoSmoothAngle, weighted: m.weighted || 0, ...(m.sharp?.length && { sharp: m.sharp.map((e) => e.slice()) }) };
  for (const ch in m.colors) out.col[ch] = layer(m.colors[ch], 4, Float32Array);
  if (!prev) return out;
  // keep whatever did not change
  for (const k of ['pos', 'len', 'idx', 'mat']) if (same(out[k], prev[k])) out[k] = prev[k];
  for (const [l, p] of [[out.uv, prev.uv], ...Object.keys(out.col).map((ch) => [out.col[ch], prev.col[ch]])]) {
    if (p && same(l.has, p.has)) l.has = p.has;
    if (p && same(l.val, p.val)) l.val = p.val;
  }
  return out;
}

/** Constructor arguments for an EditMesh from a pack. */
export function unpackMesh(p) {
  const positions = [], faces = [];
  for (let i = 0; i < p.pos.length; i += 3) positions.push([p.pos[i], p.pos[i + 1], p.pos[i + 2]]);
  let c = 0;
  for (const l of p.len) { faces.push(Array.from(p.idx.subarray(c, c + l))); c += l; }
  const layer = ({ has, val }, w) => {
    let o = 0;
    return Array.from(p.len, (l, i) => {
      const r = has[i] ? Array.from({ length: l }, (_, k) => Array.from(val.subarray(o + k * w, o + k * w + w))) : null;
      o += l * w;
      return r;
    });
  };
  const colors = {};
  for (const ch in p.col) colors[ch] = layer(p.col[ch], 4);
  return { positions, faces, uvs: layer(p.uv, 2), faceMat: Array.from(p.mat), colors, smooth: p.smooth, autoSmoothAngle: p.autoSmoothAngle, weighted: p.weighted, sharp: p.sharp };
}

/** Buffers used by a snapshot, for the undo memory limit. */
export function snapshotBuffers(snap) {
  const out = [];
  for (const o of snap.objects) {
    const m = o.mesh;
    if (!m?.packed) continue;
    out.push(m.pos, m.len, m.idx, m.mat, m.uv.has, m.uv.val);
    for (const ch in m.col) out.push(m.col[ch].has, m.col[ch].val);
  }
  return out;
}

// ---- save files: each texture once ------------------------------------------------------------
const REF = '@tex:';
const eachMat = (data, fn) => { for (const o of data.objects || []) for (const m of o.mats || []) { fn(m); (m.layers || []).forEach((l) => l && fn(l)); } };

/** Move textures into data.textures (each distinct one once). Changes data's materials (a serialised copy). */
export function packTextures(data) {
  const ids = new Map();
  eachMat(data, (m) => {
    for (const k of TEX) {
      if (typeof m[k] !== 'string' || !m[k].startsWith('data:')) continue;
      if (!ids.has(m[k])) ids.set(m[k], ids.size);
      m[k] = REF + ids.get(m[k]);
    }
  });
  data.textures = [...ids.keys()];
  return data;
}

export function unpackTextures(data) {
  if (!data.textures) return data;
  eachMat(data, (m) => { for (const k of TEX) if (typeof m[k] === 'string' && m[k].startsWith(REF)) m[k] = data.textures[+m[k].slice(REF.length)] ?? null; });
  delete data.textures;
  return data;
}
