// DDS texture encoding (pure JS, no DOM required: runs in the browser and in Node).
//
//   encodeDDS({ rgba, width, height, format: 'DXT1'|'DXT5'|'A8R8G8B8', mips: true, kind: 'srgb'|'linear'|'normal' })
//   parseDDSHeader(bytes)            → { w, h, fmt, mips, dataOffset, dx10 }
//   decodeDDS(bytes)                 → { width, height, fmt, levels: [{ width, height, rgba }] }  (DXT1/DXT5/A8R8G8B8/A8B8G8R8)
//   resizeToPowerOfTwo(rgba, w, h, { max: 2048 })  → { rgba, width, height, resized }
//   pickFormat({ hasAlpha, shader, alphaFormat })   → 'DXT1' | 'A8R8G8B8' | 'DXT5'
//   hasAlphaChannel(rgba)            → true if any pixel has alpha < 255
//   decodeImage(dataURL, env)        → Promise<{ rgba, width, height }>   (alias: decodePNGDataURL)
//   decodePNG(bytes, { inflate })    → Promise<{ rgba, width, height }>   (pure JS PNG decoder; inflate via DecompressionStream)
//
// Header layout: classic DX9 DDS (DDS_HEADER, 124 bytes). DXT1/DXT5 use DDPF_FOURCC; A8R8G8B8 is
// 32-bit uncompressed with DDPF_RGB|DDPF_ALPHAPIXELS and masks R=00ff0000 G=0000ff00 B=000000ff
// A=ff000000, i.e. BGRA byte order in memory (CodeWalker DDSIO maps this to D3DFMT_A8R8G8B8).
// Mip chains stop at 4x4: the last level is the one where min(w, h) == 4 (GTA convention).

const DDSD_CAPS = 0x1, DDSD_HEIGHT = 0x2, DDSD_WIDTH = 0x4, DDSD_PITCH = 0x8, DDSD_PIXELFORMAT = 0x1000,
  DDSD_MIPMAPCOUNT = 0x20000, DDSD_LINEARSIZE = 0x80000;
const DDPF_ALPHAPIXELS = 0x1, DDPF_ALPHA = 0x2, DDPF_FOURCC = 0x4, DDPF_RGB = 0x40, DDPF_LUMINANCE = 0x20000;
const DDSCAPS_COMPLEX = 0x8, DDSCAPS_TEXTURE = 0x1000, DDSCAPS_MIPMAP = 0x400000;

const fourCC = (s) => (s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24)) >>> 0;
const FOURCC_STR = (v) => String.fromCharCode(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255);

export const DDS_FORMATS = ['DXT1', 'DXT5', 'A8R8G8B8'];

/** Number of mip levels for a w×h image, stopping when min(w, h) reaches 4 (1 if already ≤ 4). */
export function mipCount(w, h) {
  let n = 1;
  while (Math.min(w, h) > 4) { w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); n++; }
  return n;
}

/** Byte size of one level. */
export function levelSize(w, h, fmt) {
  if (fmt === 'DXT1' || fmt === 'ATI1') return Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * 8;
  if (fmt === 'DXT3' || fmt === 'DXT5' || fmt === 'ATI2' || fmt === 'BC7') return Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * 16;
  if (fmt === 'A8' || fmt === 'L8') return w * h;
  if (fmt === 'A1R5G5B5') return w * h * 2;
  return w * h * 4;
}

/** Total data size (without the header) of a mip chain. */
export function ddsDataSize(w, h, fmt, mips) {
  let s = 0;
  for (let i = 0; i < mips; i++) { s += levelSize(w, h, fmt); w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
  return s;
}

// ---------------------------------------------------------------------------------------------
// colour helpers

const SRGB2LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; SRGB2LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
const LIN2SRGB_N = 4096;
const LIN2SRGB = new Uint8Array(LIN2SRGB_N + 1);
for (let i = 0; i <= LIN2SRGB_N; i++) { const l = i / LIN2SRGB_N; const c = l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055; LIN2SRGB[i] = Math.max(0, Math.min(255, Math.round(c * 255))); }
const linToSrgb8 = (l) => LIN2SRGB[Math.max(0, Math.min(LIN2SRGB_N, Math.round(l * LIN2SRGB_N)))];

/** True if any pixel has alpha below `threshold` (default 255, i.e. any non-opaque pixel). */
export function hasAlphaChannel(rgba, threshold = 255) {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < threshold) return true;
  return false;
}

/**
 * Half-size downsample (2×2 box filter; 1×2 / 2×1 for 1-pixel dimensions).
 * kind 'srgb': averaged in linear light (gamma-correct), colour weighted by alpha (no dark fringes on decals).
 * kind 'linear': plain averages (spec/masks), colour weighted by alpha.
 * kind 'normal': vectors averaged and renormalised.
 */
export function downsample2x(rgba, w, h, kind = 'srgb') {
  const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
  const out = new Uint8Array(nw * nh * 4);
  const sx = w > 1 ? 2 : 1, sy = h > 1 ? 2 : 1;
  const n = sx * sy;
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      let r = 0, g = 0, b = 0, a = 0, wr = 0, wg = 0, wb = 0;
      for (let dy = 0; dy < sy; dy++) {
        for (let dx = 0; dx < sx; dx++) {
          const i = (((y * sy + dy) * w) + (x * sx + dx)) * 4;
          const al = rgba[i + 3];
          a += al;
          if (kind === 'normal') { r += rgba[i] / 127.5 - 1; g += rgba[i + 1] / 127.5 - 1; b += rgba[i + 2] / 127.5 - 1; continue; }
          const cr = kind === 'srgb' ? SRGB2LIN[rgba[i]] : rgba[i] / 255;
          const cg = kind === 'srgb' ? SRGB2LIN[rgba[i + 1]] : rgba[i + 1] / 255;
          const cb = kind === 'srgb' ? SRGB2LIN[rgba[i + 2]] : rgba[i + 2] / 255;
          r += cr; g += cg; b += cb;
          wr += cr * al; wg += cg * al; wb += cb * al;
        }
      }
      const o = (y * nw + x) * 4;
      if (kind === 'normal') {
        const l = Math.hypot(r, g, b) || 1;
        out[o] = Math.round((r / l + 1) * 127.5); out[o + 1] = Math.round((g / l + 1) * 127.5); out[o + 2] = Math.round((b / l + 1) * 127.5);
      } else {
        if (a > 0) { r = wr / a; g = wg / a; b = wb / a; } else { r /= n; g /= n; b /= n; }
        if (kind === 'srgb') { out[o] = linToSrgb8(r); out[o + 1] = linToSrgb8(g); out[o + 2] = linToSrgb8(b); }
        else { out[o] = Math.round(r * 255); out[o + 1] = Math.round(g * 255); out[o + 2] = Math.round(b * 255); }
      }
      out[o + 3] = Math.round(a / n);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// resize

const nextPow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };
/** Nearest power of two in log space (1000 → 1024, 600 → 512, 700 → 512, 768 → 1024). */
export function nearestPow2(n) {
  const hi = nextPow2(Math.max(1, Math.round(n))), lo = Math.max(1, hi >> 1);
  return (n / lo) < (hi / n) ? lo : hi;
}
const isPow2 = (n) => n > 0 && (n & (n - 1)) === 0;

function resampleAxis(src, sw, sh, dw, horizontal) {
  // src: Float32Array premultiplied RGBA (4 ch); resample along one axis to dw samples
  const outW = horizontal ? dw : sw, outH = horizontal ? sh : dw;
  const out = new Float32Array(outW * outH * 4);
  const sLen = horizontal ? sw : sh;
  const scale = sLen / dw;
  const radius = Math.max(1, scale);
  // precompute weights per destination sample
  const taps = [];
  for (let d = 0; d < dw; d++) {
    const c = (d + 0.5) * scale - 0.5;
    const s0 = Math.floor(c - radius) + 1, s1 = Math.ceil(c + radius) - 1;
    const idx = [], wts = [];
    let sum = 0;
    for (let s = s0; s <= s1; s++) {
      const wgt = 1 - Math.abs(s - c) / radius;
      if (wgt <= 0) continue;
      idx.push(Math.max(0, Math.min(sLen - 1, s))); wts.push(wgt); sum += wgt;
    }
    if (!idx.length) { idx.push(Math.max(0, Math.min(sLen - 1, Math.round(c)))); wts.push(1); sum = 1; }
    taps.push({ idx, wts: wts.map((x) => x / sum) });
  }
  const lines = horizontal ? sh : sw;
  for (let l = 0; l < lines; l++) {
    for (let d = 0; d < dw; d++) {
      const { idx, wts } = taps[d];
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < idx.length; k++) {
        const si = (horizontal ? (l * sw + idx[k]) : (idx[k] * sw + l)) * 4;
        const wk = wts[k];
        r += src[si] * wk; g += src[si + 1] * wk; b += src[si + 2] * wk; a += src[si + 3] * wk;
      }
      const o = (horizontal ? (l * outW + d) : (d * outW + l)) * 4;
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
    }
  }
  return out;
}

/**
 * Resample to power-of-two dimensions (each axis to its nearest power of two, clamped to [min, max]).
 * Tent filter: bilinear when upscaling, area-weighted when downscaling. Colour is alpha-premultiplied
 * during filtering (no fringes around cut-outs).
 * @returns {{ rgba: Uint8Array, width: number, height: number, resized: boolean }}
 */
export function resizeToPowerOfTwo(rgba, w, h, { max = 2048, min = 4, width: forceW, height: forceH } = {}) {
  const clamp = (v) => Math.max(min, Math.min(max, v));
  const dw = forceW || clamp(nearestPow2(w)), dh = forceH || clamp(nearestPow2(h));
  if (dw === w && dh === h) return { rgba, width: w, height: h, resized: false };
  const f = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const a = rgba[4 * i + 3] / 255;
    f[4 * i] = rgba[4 * i] * a; f[4 * i + 1] = rgba[4 * i + 1] * a; f[4 * i + 2] = rgba[4 * i + 2] * a; f[4 * i + 3] = a;
  }
  const hpass = resampleAxis(f, w, h, dw, true);
  const vpass = resampleAxis(hpass, dw, h, dh, false);
  const out = new Uint8Array(dw * dh * 4);
  for (let i = 0; i < dw * dh; i++) {
    const a = vpass[4 * i + 3];
    const inv = a > 1e-6 ? 1 / a : 0;
    out[4 * i] = Math.max(0, Math.min(255, Math.round(vpass[4 * i] * inv)));
    out[4 * i + 1] = Math.max(0, Math.min(255, Math.round(vpass[4 * i + 1] * inv)));
    out[4 * i + 2] = Math.max(0, Math.min(255, Math.round(vpass[4 * i + 2] * inv)));
    out[4 * i + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
  }
  return { rgba: out, width: dw, height: dh, resized: true };
}
export { isPow2 };

// ---------------------------------------------------------------------------------------------
// format choice

const ALPHA_SHADERS = /decal|alpha|glass|cutout/i;

/**
 * Texture format for a diffuse texture.
 *  - alpha-using shaders (decal*, alpha, glass*, cutout) with real alpha → A8R8G8B8 (uncompressed,
 *    the FiveM builders' convention; set alphaFormat:'DXT5' to trade quality for size)
 *  - everything else → DXT1 (opaque; DXT1 drops alpha)
 */
export function pickFormat({ hasAlpha = false, shader = 'default', alphaFormat = 'A8R8G8B8' } = {}) {
  if (hasAlpha && ALPHA_SHADERS.test(String(shader || ''))) return alphaFormat === 'DXT5' ? 'DXT5' : 'A8R8G8B8';
  return 'DXT1';
}

// ---------------------------------------------------------------------------------------------
// BC1 / BC3 block compression

const to565 = (r, g, b) => {
  const R = Math.max(0, Math.min(31, Math.round(r * 31 / 255)));
  const G = Math.max(0, Math.min(63, Math.round(g * 63 / 255)));
  const B = Math.max(0, Math.min(31, Math.round(b * 31 / 255)));
  return (R << 11) | (G << 5) | B;
};
const exp565 = (c, out, o) => {
  const r = (c >> 11) & 31, g = (c >> 5) & 63, b = c & 31;
  out[o] = (r << 3) | (r >> 2); out[o + 1] = (g << 2) | (g >> 4); out[o + 2] = (b << 3) | (b >> 2);
};

// scratch buffers (single-threaded)
const PAL = new Int32Array(12);
const IDX_A = new Uint8Array(16), IDX_B = new Uint8Array(16);
const W0 = [1, 0, 2 / 3, 1 / 3], W1 = [0, 1, 1 / 3, 2 / 3];

/** Build the 4-colour palette for 565 endpoints (q0 > q1 → 4-colour; equal → all c0). */
function palette(q0, q1) {
  exp565(q0, PAL, 0); exp565(q1, PAL, 3);
  for (let k = 0; k < 3; k++) {
    const a = PAL[k], b = PAL[3 + k];
    PAL[6 + k] = ((2 * a + b) / 3) | 0;
    PAL[9 + k] = ((a + 2 * b) / 3) | 0;
  }
}
/** Assign indices; returns squared error. */
function assign(px, q0, q1, idx) {
  palette(q0, q1);
  let err = 0;
  const n = q0 === q1 ? 1 : 4;
  for (let i = 0; i < 16; i++) {
    const r = px[4 * i], g = px[4 * i + 1], b = px[4 * i + 2];
    let best = 0, bd = Infinity;
    for (let p = 0; p < n; p++) {
      const dr = r - PAL[3 * p], dg = g - PAL[3 * p + 1], db = b - PAL[3 * p + 2];
      const d = dr * dr + dg * dg + db * db;
      if (d < bd) { bd = d; best = p; }
    }
    idx[i] = best; err += bd;
  }
  return err;
}

/** Encode one 4×4 colour block (px: 64 bytes RGBA) into out[o..o+8] (always 4-colour mode). */
function encodeColourBlock(px, out, o, iterations = 2) {
  let mr = 0, mg = 0, mb = 0;
  let minR = 255, minG = 255, minB = 255, maxR = 0, maxG = 0, maxB = 0;
  for (let i = 0; i < 16; i++) {
    const r = px[4 * i], g = px[4 * i + 1], b = px[4 * i + 2];
    mr += r; mg += g; mb += b;
    if (r < minR) minR = r; if (r > maxR) maxR = r;
    if (g < minG) minG = g; if (g > maxG) maxG = g;
    if (b < minB) minB = b; if (b > maxB) maxB = b;
  }
  mr /= 16; mg /= 16; mb /= 16;
  let bestQ0, bestQ1, bestErr;
  const idx = IDX_A, tmp = IDX_B;
  const tryPair = (q0, q1) => {
    if (q0 < q1) { const t = q0; q0 = q1; q1 = t; }
    const e = assign(px, q0, q1, tmp);
    if (bestErr === undefined || e < bestErr) { bestErr = e; bestQ0 = q0; bestQ1 = q1; idx.set(tmp); }
    return e;
  };
  if (maxR === minR && maxG === minG && maxB === minB) {
    // uniform block: exact 565 or a neighbouring pair whose 1/3 interpolant lands closer
    const r = minR, g = minG, b = minB;
    tryPair(to565(r, g, b), to565(r, g, b));
    const fl = (v, bits) => { const m = (1 << bits) - 1; return Math.floor(v * m / 255); };
    const cl = (v, bits) => { const m = (1 << bits) - 1; return Math.min(m, Math.ceil(v * m / 255)); };
    const lo = (fl(r, 5) << 11) | (fl(g, 6) << 5) | fl(b, 5), hi = (cl(r, 5) << 11) | (cl(g, 6) << 5) | cl(b, 5);
    if (lo !== hi) tryPair(hi, lo);
  } else {
    // principal axis (power iteration on the covariance matrix)
    let cxx = 0, cxy = 0, cxz = 0, cyy = 0, cyz = 0, czz = 0;
    for (let i = 0; i < 16; i++) {
      const r = px[4 * i] - mr, g = px[4 * i + 1] - mg, b = px[4 * i + 2] - mb;
      cxx += r * r; cxy += r * g; cxz += r * b; cyy += g * g; cyz += g * b; czz += b * b;
    }
    let vx = maxR - minR, vy = maxG - minG, vz = maxB - minB;
    for (let it = 0; it < 6; it++) {
      const nx = cxx * vx + cxy * vy + cxz * vz, ny = cxy * vx + cyy * vy + cyz * vz, nz = cxz * vx + cyz * vy + czz * vz;
      const l = Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz));
      if (l < 1e-9) break;
      vx = nx / l; vy = ny / l; vz = nz / l;
    }
    const vl = Math.hypot(vx, vy, vz) || 1;
    vx /= vl; vy /= vl; vz /= vl;
    let tmin = Infinity, tmax = -Infinity;
    for (let i = 0; i < 16; i++) {
      const t = (px[4 * i] - mr) * vx + (px[4 * i + 1] - mg) * vy + (px[4 * i + 2] - mb) * vz;
      if (t < tmin) tmin = t; if (t > tmax) tmax = t;
    }
    tryPair(to565(mr + vx * tmax, mg + vy * tmax, mb + vz * tmax), to565(mr + vx * tmin, mg + vy * tmin, mb + vz * tmin));
    // bounding-box candidate (helps on axis-aligned blocks)
    tryPair(to565(maxR, maxG, maxB), to565(minR, minG, minB));
    // least-squares refinement of the endpoints for the current index assignment
    for (let it = 0; it < iterations; it++) {
      let aa = 0, ab = 0, bb = 0, ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
      for (let i = 0; i < 16; i++) {
        const k = idx[i], a = W0[k], b = W1[k];
        const r = px[4 * i], g = px[4 * i + 1], bl = px[4 * i + 2];
        aa += a * a; ab += a * b; bb += b * b;
        ax += a * r; ay += a * g; az += a * bl;
        bx += b * r; by += b * g; bz += b * bl;
      }
      const det = aa * bb - ab * ab;
      if (Math.abs(det) < 1e-9) break;
      const inv = 1 / det;
      const e0r = (ax * bb - bx * ab) * inv, e0g = (ay * bb - by * ab) * inv, e0b = (az * bb - bz * ab) * inv;
      const e1r = (bx * aa - ax * ab) * inv, e1g = (by * aa - ay * ab) * inv, e1b = (bz * aa - az * ab) * inv;
      const before = bestErr;
      tryPair(to565(e0r, e0g, e0b), to565(e1r, e1g, e1b));
      if (bestErr >= before) break;
    }
  }
  let q0 = bestQ0, q1 = bestQ1;
  let bits = 0;
  if (q0 === q1) bits = 0; // all index 0 (colour 0) — valid in both 3- and 4-colour decoding
  else for (let i = 15; i >= 0; i--) bits = (bits << 2) | idx[i];
  out[o] = q0 & 255; out[o + 1] = q0 >> 8; out[o + 2] = q1 & 255; out[o + 3] = q1 >> 8;
  out[o + 4] = bits & 255; out[o + 5] = (bits >>> 8) & 255; out[o + 6] = (bits >>> 16) & 255; out[o + 7] = (bits >>> 24) & 255;
}

const APAL = new Int32Array(8);
function alphaPalette(a0, a1) {
  APAL[0] = a0; APAL[1] = a1;
  if (a0 > a1) for (let i = 1; i < 7; i++) APAL[i + 1] = (((7 - i) * a0 + i * a1) / 7) | 0;
  else { for (let i = 1; i < 5; i++) APAL[i + 1] = (((5 - i) * a0 + i * a1) / 5) | 0; APAL[6] = 0; APAL[7] = 255; }
}
const AIDX = new Uint8Array(16), AIDX_T = new Uint8Array(16);
function alphaAssign(px, a0, a1, idx) {
  alphaPalette(a0, a1);
  let err = 0;
  for (let i = 0; i < 16; i++) {
    const a = px[4 * i + 3];
    let best = 0, bd = Infinity;
    for (let p = 0; p < 8; p++) { const d = Math.abs(a - APAL[p]); if (d < bd) { bd = d; best = p; } }
    idx[i] = best; err += bd * bd;
  }
  return err;
}
/** BC3 alpha block (8 bytes): tries 8-step (a0 > a1) and 6-step + 0/255 modes, keeps the better. */
function encodeAlphaBlock(px, out, o) {
  let mn = 255, mx = 0, mn6 = 255, mx6 = 0;
  for (let i = 0; i < 16; i++) {
    const a = px[4 * i + 3];
    if (a < mn) mn = a; if (a > mx) mx = a;
    if (a !== 0 && a !== 255) { if (a < mn6) mn6 = a; if (a > mx6) mx6 = a; }
  }
  let a0, a1;
  if (mn === mx) { a0 = a1 = mx; AIDX.fill(0); }
  else {
    let best = alphaAssign(px, mx, mn, AIDX); a0 = mx; a1 = mn;
    // small endpoint refinement for the 8-step mode
    for (const [d0, d1] of [[-1, 1], [-2, 2], [-1, 0], [0, 1]]) {
      const b0 = mx + d0, b1 = mn + d1;
      if (b0 <= b1) continue;
      const e = alphaAssign(px, b0, b1, AIDX_T);
      if (e < best) { best = e; a0 = b0; a1 = b1; AIDX.set(AIDX_T); }
    }
    if (mn6 <= mx6 || (mn === 0 || mx === 255)) {
      const l = mn6 <= mx6 ? mn6 : 0, h = mn6 <= mx6 ? mx6 : 0;
      const e = alphaAssign(px, l, h, AIDX_T);
      if (e < best) { best = e; a0 = l; a1 = h; AIDX.set(AIDX_T); }
    }
  }
  out[o] = a0; out[o + 1] = a1;
  // 48 bits of 3-bit indices, little endian
  let lo = 0, hi = 0; // two 24-bit halves
  for (let i = 0; i < 8; i++) lo |= AIDX[i] << (3 * i);
  for (let i = 0; i < 8; i++) hi |= AIDX[8 + i] << (3 * i);
  out[o + 2] = lo & 255; out[o + 3] = (lo >> 8) & 255; out[o + 4] = (lo >> 16) & 255;
  out[o + 5] = hi & 255; out[o + 6] = (hi >> 8) & 255; out[o + 7] = (hi >> 16) & 255;
}

const BLOCK = new Uint8Array(64);
function fetchBlock(rgba, w, h, bx, by) {
  for (let y = 0; y < 4; y++) {
    const sy = Math.min(h - 1, by * 4 + y);
    for (let x = 0; x < 4; x++) {
      const sx = Math.min(w - 1, bx * 4 + x);
      const s = (sy * w + sx) * 4, d = (y * 4 + x) * 4;
      BLOCK[d] = rgba[s]; BLOCK[d + 1] = rgba[s + 1]; BLOCK[d + 2] = rgba[s + 2]; BLOCK[d + 3] = rgba[s + 3];
    }
  }
  return BLOCK;
}

/** Compress one level. fmt: 'DXT1' | 'DXT5'. Returns Uint8Array. */
export function compressLevel(rgba, w, h, fmt, iterations = 2) {
  const bw = Math.max(1, Math.ceil(w / 4)), bh = Math.max(1, Math.ceil(h / 4));
  const bs = fmt === 'DXT1' ? 8 : 16;
  const out = new Uint8Array(bw * bh * bs);
  let o = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const px = fetchBlock(rgba, w, h, bx, by);
      if (fmt === 'DXT5') { encodeAlphaBlock(px, out, o); encodeColourBlock(px, out, o + 8, iterations); }
      else encodeColourBlock(px, out, o, iterations);
      o += bs;
    }
  }
  return out;
}

function toBGRA(rgba, w, h) {
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) { out[i] = rgba[i + 2]; out[i + 1] = rgba[i + 1]; out[i + 2] = rgba[i]; out[i + 3] = rgba[i + 3]; }
  return out;
}

/** 128-byte DX9 DDS header (magic + DDS_HEADER). */
export function buildDDSHeader({ width, height, format, mips }) {
  const hdr = new Uint8Array(128);
  const dv = new DataView(hdr.buffer);
  const compressed = format === 'DXT1' || format === 'DXT5';
  dv.setUint32(0, fourCC('DDS '), true);
  dv.setUint32(4, 124, true);
  let flags = DDSD_CAPS | DDSD_HEIGHT | DDSD_WIDTH | DDSD_PIXELFORMAT | (compressed ? DDSD_LINEARSIZE : DDSD_PITCH);
  if (mips > 1) flags |= DDSD_MIPMAPCOUNT;
  dv.setUint32(8, flags, true);
  dv.setUint32(12, height, true);
  dv.setUint32(16, width, true);
  dv.setUint32(20, compressed ? levelSize(width, height, format) : width * 4, true);
  dv.setUint32(24, 0, true);              // depth
  dv.setUint32(28, mips, true);           // mipMapCount
  // reserved1[11] (offsets 32..75) left 0
  dv.setUint32(76, 32, true);             // ddspf.size
  if (compressed) {
    dv.setUint32(80, DDPF_FOURCC, true);
    dv.setUint32(84, fourCC(format), true);
  } else { // A8R8G8B8: BGRA in memory
    dv.setUint32(80, DDPF_RGB | DDPF_ALPHAPIXELS, true);
    dv.setUint32(88, 32, true);
    dv.setUint32(92, 0x00ff0000, true);
    dv.setUint32(96, 0x0000ff00, true);
    dv.setUint32(100, 0x000000ff, true);
    dv.setUint32(104, 0xff000000, true);
  }
  dv.setUint32(108, DDSCAPS_TEXTURE | (mips > 1 ? DDSCAPS_COMPLEX | DDSCAPS_MIPMAP : 0), true);
  return hdr;
}

/**
 * Encode RGBA8 pixels as a DDS file.
 * @param {Object} p
 * @param {Uint8Array} p.rgba  width*height*4, row-major, top row first
 * @param {number} p.width
 * @param {number} p.height
 * @param {'DXT1'|'DXT5'|'A8R8G8B8'} [p.format='DXT1']
 * @param {boolean} [p.mips=true]  full chain down to min(w,h) = 4
 * @param {'srgb'|'linear'|'normal'} [p.kind='srgb']  mip filtering (gamma-correct / plain / renormalised)
 * @param {number} [p.iterations=2]  BC1 least-squares refinement passes
 * @returns {Uint8Array}
 */
export function encodeDDS({ rgba, width, height, format = 'DXT1', mips = true, kind = 'srgb', iterations = 2 }) {
  if (!DDS_FORMATS.includes(format)) throw new Error(`encodeDDS: unsupported format ${format}`);
  if (!rgba || rgba.length < width * height * 4) throw new Error('encodeDDS: rgba buffer too small');
  const levels = mips ? mipCount(width, height) : 1;
  const parts = [];
  let w = width, h = height, img = rgba;
  for (let l = 0; l < levels; l++) {
    if (l > 0) { img = downsample2x(img, w, h, kind); w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
    if (format === 'A8R8G8B8') parts.push(toBGRA(img, w, h));
    else parts.push(compressLevel(img, w, h, format, iterations));
  }
  const header = buildDDSHeader({ width, height, format, mips: levels });
  const total = 128 + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  out.set(header, 0);
  let o = 128;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---------------------------------------------------------------------------------------------
// parsing / decoding

const DXGI = {
  71: 'DXT1', 72: 'DXT1', 74: 'DXT3', 75: 'DXT3', 77: 'DXT5', 78: 'DXT5', 80: 'ATI1', 81: 'ATI1', 83: 'ATI2', 84: 'ATI2',
  98: 'BC7', 99: 'BC7', 87: 'A8R8G8B8', 91: 'A8R8G8B8', 88: 'X8R8G8B8', 28: 'A8B8G8R8', 29: 'A8B8G8R8', 65: 'A8', 61: 'L8', 86: 'A1R5G5B5',
};

/**
 * Read a DDS header. Returns { w, h, fmt, mips, dataOffset, dx10 } where fmt is the CodeWalker
 * TextureFormat name without the D3DFMT_ prefix (DXT1, DXT3, DXT5, ATI1, ATI2, BC7, A8R8G8B8,
 * X8R8G8B8, A8B8G8R8, A8, L8, A1R5G5B5) or 'UNKNOWN'. Throws if it is not a DDS file.
 */
export function parseDDSHeader(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < 128) throw new Error('parseDDSHeader: file too short');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0, true) !== fourCC('DDS ') || dv.getUint32(4, true) !== 124) throw new Error('parseDDSHeader: not a DDS file');
  const h = dv.getUint32(12, true), w = dv.getUint32(16, true);
  const mips = Math.max(1, dv.getUint32(28, true));
  const pfFlags = dv.getUint32(80, true), cc = dv.getUint32(84, true), bits = dv.getUint32(88, true);
  const rm = dv.getUint32(92, true), gm = dv.getUint32(96, true), bm = dv.getUint32(100, true), am = dv.getUint32(104, true);
  let fmt = 'UNKNOWN', dx10 = false, dataOffset = 128;
  if (pfFlags & DDPF_FOURCC) {
    const s = FOURCC_STR(cc);
    if (s === 'DX10') {
      dx10 = true; dataOffset = 148;
      if (u8.length >= 148) fmt = DXGI[dv.getUint32(128, true)] || 'UNKNOWN';
    } else if (s === 'DXT1' || s === 'DXT3' || s === 'DXT5' || s === 'ATI1' || s === 'ATI2') fmt = s;
    else if (s === 'BC4U') fmt = 'ATI1';
    else if (s === 'BC5U') fmt = 'ATI2';
    else if (s === 'DXT2') fmt = 'DXT3';
    else if (s === 'DXT4') fmt = 'DXT5';
  } else if (bits === 32 && rm === 0x00ff0000 && gm === 0x0000ff00 && bm === 0x000000ff) fmt = am ? 'A8R8G8B8' : 'X8R8G8B8';
  else if (bits === 32 && rm === 0x000000ff && gm === 0x0000ff00 && bm === 0x00ff0000) fmt = 'A8B8G8R8';
  else if (bits === 16 && rm === 0x7c00 && gm === 0x03e0 && bm === 0x001f) fmt = 'A1R5G5B5';
  else if (bits === 8 && (pfFlags & DDPF_ALPHA || (pfFlags & DDPF_ALPHAPIXELS && !rm))) fmt = 'A8';
  else if (bits === 8 && pfFlags & DDPF_LUMINANCE) fmt = 'L8';
  return { w, h, fmt, mips, dataOffset, dx10 };
}

function decodeColourBlock(src, o, out, bc1) {
  const c0 = src[o] | (src[o + 1] << 8), c1 = src[o + 2] | (src[o + 3] << 8);
  const p = new Int32Array(16);
  exp565(c0, p, 0); exp565(c1, p, 4);
  p[3] = 255; p[7] = 255;
  if (!bc1 || c0 > c1) {
    for (let k = 0; k < 3; k++) { p[8 + k] = ((2 * p[k] + p[4 + k]) / 3) | 0; p[12 + k] = ((p[k] + 2 * p[4 + k]) / 3) | 0; }
    p[11] = 255; p[15] = 255;
  } else {
    for (let k = 0; k < 3; k++) p[8 + k] = ((p[k] + p[4 + k]) / 2) | 0;
    p[11] = 255; p[12] = p[13] = p[14] = p[15] = 0;
  }
  const bits = (src[o + 4] | (src[o + 5] << 8) | (src[o + 6] << 16) | (src[o + 7] << 24)) >>> 0;
  for (let i = 0; i < 16; i++) { const k = (bits >>> (2 * i)) & 3; out.set(p.subarray(4 * k, 4 * k + 4), 4 * i); }
}
function decodeAlphaBlock(src, o, out) {
  alphaPalette(src[o], src[o + 1]);
  const lo = src[o + 2] | (src[o + 3] << 8) | (src[o + 4] << 16), hi = src[o + 5] | (src[o + 6] << 8) | (src[o + 7] << 16);
  for (let i = 0; i < 16; i++) out[4 * i + 3] = APAL[i < 8 ? (lo >> (3 * i)) & 7 : (hi >> (3 * (i - 8))) & 7];
}

/** Decode a DXT1 / DXT5 / A8R8G8B8 / A8B8G8R8 / X8R8G8B8 DDS into RGBA levels (for tests and previews). */
export function decodeDDS(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const hd = parseDDSHeader(u8);
  const levels = [];
  let w = hd.w, h = hd.h, o = hd.dataOffset;
  const blk = new Uint8Array(64);
  for (let l = 0; l < hd.mips; l++) {
    const rgba = new Uint8Array(w * h * 4);
    if (hd.fmt === 'DXT1' || hd.fmt === 'DXT5') {
      const bw = Math.max(1, Math.ceil(w / 4)), bh = Math.max(1, Math.ceil(h / 4));
      for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
        if (hd.fmt === 'DXT5') { decodeColourBlock(u8, o + 8, blk, false); decodeAlphaBlock(u8, o, blk); o += 16; }
        else { decodeColourBlock(u8, o, blk, true); o += 8; }
        for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
          const px = bx * 4 + x, py = by * 4 + y;
          if (px < w && py < h) rgba.set(blk.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4), (py * w + px) * 4);
        }
      }
    } else if (hd.fmt === 'A8R8G8B8' || hd.fmt === 'X8R8G8B8' || hd.fmt === 'A8B8G8R8') {
      for (let i = 0; i < w * h; i++, o += 4) {
        if (hd.fmt === 'A8B8G8R8') { rgba[4 * i] = u8[o]; rgba[4 * i + 2] = u8[o + 2]; }
        else { rgba[4 * i] = u8[o + 2]; rgba[4 * i + 2] = u8[o]; }
        rgba[4 * i + 1] = u8[o + 1]; rgba[4 * i + 3] = hd.fmt === 'X8R8G8B8' ? 255 : u8[o + 3];
      }
    } else throw new Error(`decodeDDS: format ${hd.fmt} not supported`);
    levels.push({ width: w, height: h, rgba });
    w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
  }
  return { width: hd.w, height: hd.h, fmt: hd.fmt, levels };
}

// ---------------------------------------------------------------------------------------------
// image decoding (data URL → RGBA)

function b64ToBytes(s) {
  if (typeof atob === 'function') { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
  // eslint-disable-next-line no-undef
  return new Uint8Array(Buffer.from(s, 'base64'));
}

/** Parse a data URL → { mime, bytes } (base64 or percent-encoded). */
export function dataURLToBytes(url) {
  const m = /^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,(.*)$/s.exec(String(url || ''));
  if (!m) throw new Error('not a data URL');
  const mime = (m[1] || 'text/plain').toLowerCase();
  const bytes = m[3] ? b64ToBytes(m[4]) : new TextEncoder().encode(decodeURIComponent(m[4]));
  return { mime, bytes };
}

/** zlib inflate via the standard DecompressionStream (browsers, Node ≥ 18). */
export async function inflateZlib(u8) {
  if (typeof DecompressionStream !== 'function') throw new Error('inflate: DecompressionStream not available; pass env.inflate');
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];
export const isPNG = (u8) => u8.length > 8 && PNG_SIG.every((b, i) => u8[i] === b);

/**
 * Minimal PNG decoder → RGBA8. Supports colour types 0/2/3/4/6, bit depths 1–16, tRNS, Adam7.
 * @param {Uint8Array} bytes
 * @param {{inflate?: (u8:Uint8Array)=>Promise<Uint8Array>|Uint8Array}} [opts]
 */
export async function decodePNG(bytes, { inflate = inflateZlib } = {}) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!isPNG(u8)) throw new Error('decodePNG: not a PNG');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 8, width = 0, height = 0, depth = 8, ctype = 6, interlace = 0, plte = null, trns = null;
  const idat = [];
  while (off + 8 <= u8.length) {
    const len = dv.getUint32(off), type = String.fromCharCode(u8[off + 4], u8[off + 5], u8[off + 6], u8[off + 7]);
    const data = u8.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = dv.getUint32(off + 8); height = dv.getUint32(off + 12); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const zlen = idat.reduce((n, d) => n + d.length, 0);
  const z = new Uint8Array(zlen);
  let zo = 0;
  for (const d of idat) { z.set(d, zo); zo += d.length; }
  const raw = await inflate(z);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!channels) throw new Error(`decodePNG: bad colour type ${ctype}`);
  const bitsPP = channels * depth;
  const bpp = Math.max(1, bitsPP >> 3);
  const out = new Uint8Array(width * height * 4);
  const maxv = (1 << depth) - 1;
  let rp = 0;
  const passes = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((width - x0) / dx), ph = Math.ceil((height - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil(pw * bitsPP / 8);
    let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
    for (let y = 0; y < ph; y++) {
      const ft = raw[rp++];
      cur.set(raw.subarray(rp, rp + stride)); rp += stride;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        let v = cur[i];
        if (ft === 1) v += a; else if (ft === 2) v += b; else if (ft === 3) v += (a + b) >> 1;
        else if (ft === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        cur[i] = v & 255;
      }
      const sample = (x, ch) => {
        if (depth === 8) return cur[x * channels + ch];
        if (depth === 16) { const i = (x * channels + ch) * 2; return (cur[i] << 8) | cur[i + 1]; }
        const bit = (x * channels + ch) * depth;
        return (cur[bit >> 3] >> (8 - depth - (bit & 7))) & maxv;
      };
      const to8 = (v) => (depth === 8 ? v : depth === 16 ? v >> 8 : Math.round(v * 255 / maxv));
      const oy = y0 + y * dy;
      for (let x = 0; x < pw; x++) {
        const o = (oy * width + x0 + x * dx) * 4;
        let r, g, b, al = 255;
        if (ctype === 3) {
          const i = sample(x, 0);
          r = plte ? plte[3 * i] : 0; g = plte ? plte[3 * i + 1] : 0; b = plte ? plte[3 * i + 2] : 0;
          if (trns && i < trns.length) al = trns[i];
        } else if (ctype === 0 || ctype === 4) {
          const v = sample(x, 0);
          r = g = b = to8(v);
          if (ctype === 4) al = to8(sample(x, 1));
          else if (trns && trns.length >= 2 && v === ((trns[0] << 8) | trns[1])) al = 0;
        } else {
          const vr = sample(x, 0), vg = sample(x, 1), vb = sample(x, 2);
          r = to8(vr); g = to8(vg); b = to8(vb);
          if (ctype === 6) al = to8(sample(x, 3));
          else if (trns && trns.length >= 6 && vr === ((trns[0] << 8) | trns[1]) && vg === ((trns[2] << 8) | trns[3]) && vb === ((trns[4] << 8) | trns[5])) al = 0;
        }
        out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = al;
      }
      const t = prev; prev = cur; cur = t;
    }
  }
  return { rgba: out, width, height };
}

/** Browser decode via createImageBitmap + (Offscreen)Canvas. */
async function decodeWithCanvas(bytes, mime) {
  const blob = new Blob([bytes], { type: mime });
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const { width, height } = bmp;
  let ctx;
  if (typeof OffscreenCanvas === 'function') ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  else { const c = document.createElement('canvas'); c.width = width; c.height = height; ctx = c.getContext('2d', { willReadFrequently: true }); }
  ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  const d = ctx.getImageData(0, 0, width, height);
  return { rgba: new Uint8Array(d.data.buffer, d.data.byteOffset, d.data.byteLength), width, height };
}

/**
 * Decode an image data URL to RGBA8.
 * @param {string} dataURL
 * @param {Object} [env]
 * @param {(bytes:Uint8Array, mime:string)=>Promise<{rgba,width,height}|null>} [env.decode]  injected decoder (tried first; return null to fall through)
 * @param {(u8:Uint8Array)=>Promise<Uint8Array>} [env.inflate]  zlib inflate for the built-in PNG decoder
 * Order: env.decode → built-in PNG decoder (exact, no premultiply loss) → createImageBitmap/canvas (JPEG/WebP… in the browser).
 * @returns {Promise<{rgba:Uint8Array, width:number, height:number}>}
 */
export async function decodeImage(dataURL, env = {}) {
  const { mime, bytes } = dataURLToBytes(dataURL);
  if (env.decode) { const r = await env.decode(bytes, mime); if (r) return r; }
  if (isPNG(bytes)) return decodePNG(bytes, env.inflate ? { inflate: env.inflate } : undefined);
  if (typeof createImageBitmap === 'function') return decodeWithCanvas(bytes, mime);
  throw new Error(`decodeImage: no decoder for ${mime} in this environment (pass env.decode)`);
}
export const decodePNGDataURL = decodeImage;
