// DDS -> RGBA decoder for previews (top mip level only).
// Supports DXT1/BC1, DXT3/BC2, DXT5/BC3, BC4 (ATI1), BC5 (ATI2), BC7 and uncompressed
// RGB(A) masks (A8R8G8B8, X8R8G8B8, A8B8G8R8, R5G6B5, A1R5G5B5, A4R4G4B4, L8, A8, R8G8B8),
// including DX10 headers. Pure JS, no DOM: works in node and the renderer.

const FOURCC_FMT = { DXT1: 'DXT1', DXT2: 'DXT3', DXT3: 'DXT3', DXT4: 'DXT5', DXT5: 'DXT5', ATI1: 'BC4', BC4U: 'BC4', ATI2: 'BC5', BC5U: 'BC5' };
const DXGI_FMT = {
  71: 'DXT1', 72: 'DXT1', 74: 'DXT3', 75: 'DXT3', 77: 'DXT5', 78: 'DXT5', 80: 'BC4', 81: 'BC4', 83: 'BC5', 84: 'BC5', 98: 'BC7', 99: 'BC7',
  28: 'RGBA8', 29: 'RGBA8', 87: 'BGRA8', 91: 'BGRA8', 88: 'BGRX8', 93: 'BGRX8', 61: 'R8', 65: 'A8',
};
const BLOCK_BYTES = { DXT1: 8, BC4: 8, DXT3: 16, DXT5: 16, BC5: 16, BC7: 16 };

/** Parse the header only. */
export function readDDSHeader(buf) {
  const b = toU8(buf);
  if (b.length < 128 || b[0] !== 0x44 || b[1] !== 0x44 || b[2] !== 0x53 || b[3] !== 0x20) throw new Error('Not a DDS file');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u32 = (o) => dv.getUint32(o, true);
  const height = u32(12), width = u32(16), mips = u32(28) || 1;
  const pf = { flags: u32(80), fourCC: String.fromCharCode(b[84], b[85], b[86], b[87]), bits: u32(88), r: u32(92), g: u32(96), b: u32(100), a: u32(104) };
  let format, offset = 128, dxgi = null;
  if (pf.flags & 0x4) {
    if (pf.fourCC === 'DX10') {
      if (b.length < 148) throw new Error('Truncated DX10 header');
      dxgi = u32(128); offset = 148;
      format = DXGI_FMT[dxgi];
      if (!format) throw new Error('Unsupported DXGI format ' + dxgi);
    } else {
      format = FOURCC_FMT[pf.fourCC];
      if (!format) throw new Error('Unsupported DDS FourCC ' + JSON.stringify(pf.fourCC));
    }
  } else format = 'MASK';
  return { width, height, mips, format, dxgi, pf, offset };
}

/** Human-readable format name for badges. */
export function ddsFormatName(h) {
  if (h.format !== 'MASK') return h.format;
  const { bits, r, a } = h.pf;
  if (bits === 32) return a ? (r === 0xff0000 ? 'A8R8G8B8' : 'A8B8G8R8') : 'X8R8G8B8';
  if (bits === 24) return 'R8G8B8';
  if (bits === 16) return a ? (a === 0x8000 ? 'A1R5G5B5' : 'A4R4G4B4') : 'R5G6B5';
  if (bits === 8) return h.pf.flags & 0x20000 ? 'L8' : 'A8';
  return 'RGB' + bits;
}

/** Decode the top mip to RGBA8. Returns {width, height, format, data: Uint8ClampedArray, hasAlpha}. */
export function decodeDDS(buf) {
  const b = toU8(buf);
  const h = readDDSHeader(b);
  const { width: w, height: hgt, offset } = h;
  if (!w || !hgt || w > 16384 || hgt > 16384) throw new Error(`Bad DDS size ${w}x${hgt}`);
  const out = new Uint8ClampedArray(w * hgt * 4);
  const f = h.format;
  if (BLOCK_BYTES[f]) {
    const bw = Math.ceil(w / 4), bh = Math.ceil(hgt / 4), bs = BLOCK_BYTES[f];
    if (b.length < offset + bw * bh * bs) throw new Error('DDS data is truncated');
    const px = new Uint8Array(64);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        const o = offset + (by * bw + bx) * bs;
        decodeBlock(f, b, o, px);
        for (let y = 0; y < 4; y++) {
          const yy = by * 4 + y; if (yy >= hgt) break;
          for (let x = 0; x < 4; x++) {
            const xx = bx * 4 + x; if (xx >= w) break;
            const d = (yy * w + xx) * 4, s = (y * 4 + x) * 4;
            out[d] = px[s]; out[d + 1] = px[s + 1]; out[d + 2] = px[s + 2]; out[d + 3] = px[s + 3];
          }
        }
      }
    }
  } else decodeUncompressed(h, b, out);
  let hasAlpha = false;
  for (let i = 3; i < out.length; i += 4) if (out[i] !== 255) { hasAlpha = true; break; }
  return { width: w, height: hgt, format: ddsFormatName(h), data: out, hasAlpha };
}

function toU8(buf) {
  if (buf instanceof Uint8Array) return buf;
  if (buf instanceof ArrayBuffer) return new Uint8Array(buf);
  if (ArrayBuffer.isView(buf)) return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  throw new Error('Expected bytes');
}

function decodeBlock(f, b, o, px) {
  switch (f) {
    case 'DXT1': return colorBlock(b, o, px, true);
    case 'DXT3': colorBlock(b, o + 8, px, false); for (let i = 0; i < 16; i++) { const v = (b[o + (i >> 1)] >> ((i & 1) * 4)) & 15; px[i * 4 + 3] = v * 17; } return;
    case 'DXT5': colorBlock(b, o + 8, px, false); return alphaBlock(b, o, px, 3);
    case 'BC4': alphaBlock(b, o, px, 0); for (let i = 0; i < 16; i++) { px[i * 4 + 1] = px[i * 4 + 2] = px[i * 4]; px[i * 4 + 3] = 255; } return;
    case 'BC5': {
      alphaBlock(b, o, px, 0); alphaBlock(b, o + 8, px, 1);
      for (let i = 0; i < 16; i++) { // reconstruct Z for a readable normal-map preview
        const x = px[i * 4] / 127.5 - 1, y = px[i * 4 + 1] / 127.5 - 1;
        px[i * 4 + 2] = Math.round((Math.sqrt(Math.max(0, 1 - x * x - y * y)) * 0.5 + 0.5) * 255); px[i * 4 + 3] = 255;
      }
      return;
    }
    case 'BC7': return bc7Block(b, o, px);
  }
}

const c5 = (v) => (v << 3) | (v >> 2), c6 = (v) => (v << 2) | (v >> 4);

/** BC1 colour block. `allowPunch` = DXT1 3-colour + transparent mode when c0 <= c1. */
function colorBlock(b, o, px, allowPunch) {
  const c0 = b[o] | (b[o + 1] << 8), c1 = b[o + 2] | (b[o + 3] << 8);
  const pal = new Array(4);
  pal[0] = [c5(c0 >> 11), c6((c0 >> 5) & 63), c5(c0 & 31), 255];
  pal[1] = [c5(c1 >> 11), c6((c1 >> 5) & 63), c5(c1 & 31), 255];
  if (c0 > c1 || !allowPunch) {
    pal[2] = [0, 1, 2].map((k) => ((2 * pal[0][k] + pal[1][k] + 1) / 3) | 0).concat(255);
    pal[3] = [0, 1, 2].map((k) => ((pal[0][k] + 2 * pal[1][k] + 1) / 3) | 0).concat(255);
  } else {
    pal[2] = [0, 1, 2].map((k) => ((pal[0][k] + pal[1][k]) / 2) | 0).concat(255);
    pal[3] = [0, 0, 0, 0];
  }
  for (let i = 0; i < 16; i++) {
    const idx = (b[o + 4 + (i >> 2)] >> ((i & 3) * 2)) & 3;
    const c = pal[idx];
    px[i * 4] = c[0]; px[i * 4 + 1] = c[1]; px[i * 4 + 2] = c[2]; px[i * 4 + 3] = c[3];
  }
}

/** BC3/BC4 8-byte interpolated block written into channel `ch`. */
function alphaBlock(b, o, px, ch) {
  const a0 = b[o], a1 = b[o + 1];
  const pal = [a0, a1];
  if (a0 > a1) for (let i = 1; i < 7; i++) pal.push((((7 - i) * a0 + i * a1) / 7 + 0.5) | 0);
  else { for (let i = 1; i < 5; i++) pal.push((((5 - i) * a0 + i * a1) / 5 + 0.5) | 0); pal.push(0, 255); }
  // 48 bits of 3-bit indices, little endian
  let lo = b[o + 2] | (b[o + 3] << 8) | (b[o + 4] << 16), hi = b[o + 5] | (b[o + 6] << 8) | (b[o + 7] << 16);
  for (let i = 0; i < 16; i++) {
    let idx;
    if (i < 8) { idx = lo & 7; lo >>= 3; } else { idx = hi & 7; hi >>= 3; }
    px[i * 4 + ch] = pal[idx];
  }
}

function decodeUncompressed(h, b, out) {
  const { width: w, height: hgt, offset, format } = h;
  let bits, masks, lum = false, alphaOnly = false;
  if (format === 'RGBA8') { bits = 32; masks = [0xff, 0xff00, 0xff0000, 0xff000000]; }
  else if (format === 'BGRA8') { bits = 32; masks = [0xff0000, 0xff00, 0xff, 0xff000000]; }
  else if (format === 'BGRX8') { bits = 32; masks = [0xff0000, 0xff00, 0xff, 0]; }
  else if (format === 'R8') { bits = 8; masks = [0xff, 0, 0, 0]; lum = true; }
  else if (format === 'A8') { bits = 8; masks = [0, 0, 0, 0xff]; alphaOnly = true; }
  else {
    const pf = h.pf;
    bits = pf.bits;
    const hasA = (pf.flags & 0x1) || (pf.flags & 0x2);
    masks = [pf.r, pf.g, pf.b, hasA ? pf.a : 0];
    lum = !!(pf.flags & 0x20000);
    alphaOnly = !!(pf.flags & 0x2) && !lum && !(pf.flags & 0x40);
    if (alphaOnly && !masks[3]) masks[3] = bits === 8 ? 0xff : masks[3];
  }
  if (![8, 16, 24, 32].includes(bits)) throw new Error('Unsupported bit depth ' + bits);
  const bpp = bits / 8;
  if (b.length < offset + w * hgt * bpp) throw new Error('DDS data is truncated');
  const sh = masks.map((m) => (m ? ctz(m) : 0));
  const mx = masks.map((m, i) => (m ? (m >>> sh[i]) : 0));
  for (let i = 0, p = offset; i < w * hgt; i++, p += bpp) {
    let v = b[p];
    if (bpp > 1) v |= b[p + 1] << 8;
    if (bpp > 2) v |= b[p + 2] << 16;
    if (bpp > 3) v = (v | (b[p + 3] << 24)) >>> 0;
    const ch = (k) => (mx[k] ? Math.round((((v >>> sh[k]) & mx[k]) * 255) / mx[k]) : null);
    const d = i * 4;
    if (alphaOnly) { const a = ch(3) ?? 255; out[d] = out[d + 1] = out[d + 2] = a; out[d + 3] = 255; continue; }
    if (lum) { const l = ch(0) ?? 0; out[d] = out[d + 1] = out[d + 2] = l; out[d + 3] = ch(3) ?? 255; continue; }
    out[d] = ch(0) ?? 0; out[d + 1] = ch(1) ?? 0; out[d + 2] = ch(2) ?? 0; out[d + 3] = ch(3) ?? 255;
  }
}
function ctz(m) { let n = 0; m >>>= 0; while (m && !(m & 1)) { m >>>= 1; n++; } return n; }

// ---------------------------------------------------------------- BC7
// Mode table: [subsets, partitionBits, rotationBits, indexSelBits, colorBits, alphaBits, endpointPBits, sharedPBits, indexBits, index2Bits]
const BC7_MODES = [
  [3, 4, 0, 0, 4, 0, 1, 0, 3, 0],
  [2, 6, 0, 0, 6, 0, 0, 1, 3, 0],
  [3, 6, 0, 0, 5, 0, 0, 0, 2, 0],
  [2, 6, 0, 0, 7, 0, 1, 0, 2, 0],
  [1, 0, 2, 1, 5, 6, 0, 0, 2, 3],
  [1, 0, 2, 0, 7, 8, 0, 0, 2, 2],
  [1, 0, 0, 0, 7, 7, 1, 0, 4, 0],
  [2, 6, 0, 0, 5, 5, 1, 0, 2, 0],
];
const W2 = [0, 21, 43, 64], W3 = [0, 9, 18, 27, 37, 46, 55, 64], W4 = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];
const WTS = { 2: W2, 3: W3, 4: W4 };
const P2 = [
  '0011001100110011', '0001000100010001', '0111011101110111', '0001001100110111', '0000000100010011', '0011011101111111', '0001001101111111', '0000000100110111',
  '0000000000010011', '0011011111111111', '0000000101111111', '0000000000010111', '0001011111111111', '0000000011111111', '0000111111111111', '0000000000001111',
  '0000100011101111', '0111000100000000', '0000000010001110', '0111001100010000', '0011000100000000', '0000100011001110', '0000000010001100', '0111001100110001',
  '0011000100010000', '0000100010001100', '0110011001100110', '0011011001101100', '0001011111101000', '0000111111110000', '0111000110001110', '0011100110011100',
  '0101010101010101', '0000111100001111', '0101101001011010', '0011001111001100', '0011110000111100', '0101010110101010', '0110100101101001', '0101101010100101',
  '0111001111001110', '0001001111001000', '0011001001001100', '0011101111011100', '0110100110010110', '0011110011000011', '0110011010011001', '0000011001100000',
  '0100111001000000', '0010011100100000', '0000001001110010', '0000010011100100', '0110110010010011', '0011011011001001', '0110001110011100', '0011100111000110',
  '0110110011001001', '0110001100111001', '0111111010000001', '0001100011100111', '0000111100110011', '0011001111110000', '0010001011101110', '0100010001110111',
].map((s) => s.split('').map(Number));
const P3 = [
  '0011001102212222', '0001001122112221', '0000200122112211', '0222002200110111', '0000000011221122', '0011001100220022', '0022002211111111', '0011001122112211',
  '0000000011112222', '0000111111112222', '0000111122222222', '0012001200120012', '0112011201120112', '0122012201220122', '0011011211221222', '0011200122002220',
  '0001001101121122', '0111001120012200', '0000112211221122', '0022002200221111', '0111011102220222', '0001000122212221', '0000001101220122', '0000110022102210',
  '0122012200110000', '0012001211222222', '0110122112210110', '0000011012211221', '0022110211020022', '0110011020022222', '0011012201220011', '0000200022112221',
  '0000000211221222', '0222002200120011', '0011001200220222', '0120012001200120', '0000111122220000', '0120120120120120', '0120201212010120', '0011220011220011',
  '0011112222000011', '0101010122222222', '0000000021212121', '0022112200221122', '0022001100220011', '0220122102201221', '0101222222220101', '0000212121212121',
  '0101010101012222', '0222011102220111', '0002111200021112', '0000211221122112', '0222011101110222', '0002111211120002', '0110011001102222', '0000000021122112',
  '0110011022222222', '0022001100110022', '0022112211220022', '0000000000002112', '0002000100020001', '0222122202221222', '0101222222222222', '0111201122012220',
].map((s) => s.split('').map(Number));
const A2 = [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2,
  15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2, 2, 15, 15, 15, 15, 15, 2, 2, 15];
const A3a = [3, 3, 15, 15, 8, 3, 15, 15, 8, 8, 6, 6, 6, 5, 3, 3, 3, 3, 8, 15, 3, 3, 6, 10, 5, 8, 8, 6, 8, 5, 15, 15,
  8, 15, 3, 5, 6, 10, 8, 15, 15, 3, 15, 5, 15, 15, 15, 15, 3, 15, 5, 5, 5, 8, 5, 10, 5, 10, 8, 13, 15, 12, 3, 3];
const A3b = [15, 8, 8, 3, 15, 15, 3, 8, 15, 15, 15, 15, 15, 15, 15, 8, 15, 8, 15, 3, 15, 8, 15, 8, 3, 15, 6, 10, 15, 15, 10, 8,
  15, 3, 15, 10, 10, 8, 9, 10, 6, 15, 8, 15, 3, 6, 6, 8, 15, 3, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 3, 15, 15, 8];
export const _bc7Tables = { P2, P3, A2, A3a, A3b };

function bc7Block(b, o, px) {
  let pos = 0;
  const bit = (n) => { let v = 0; for (let i = 0; i < n; i++, pos++) v |= ((b[o + (pos >> 3)] >> (pos & 7)) & 1) << i; return v; };
  let mode = 0;
  while (mode < 8 && !bit(1)) mode++;
  if (mode === 8) { for (let i = 0; i < 64; i++) px[i] = 0; return; } // reserved: transparent black
  const [ns, pb, rb, isb, cb, ab, epb, spb, ib, ib2] = BC7_MODES[mode];
  const part = bit(pb), rot = bit(rb), isel = bit(isb);
  const ne = ns * 2;
  const ep = Array.from({ length: ne }, () => [0, 0, 0, 255]);
  for (let c = 0; c < 3; c++) for (let e = 0; e < ne; e++) ep[e][c] = bit(cb);
  if (ab) for (let e = 0; e < ne; e++) ep[e][3] = bit(ab);
  const pbits = [];
  if (epb) for (let e = 0; e < ne; e++) pbits.push(bit(1));
  if (spb) for (let s = 0; s < ns; s++) { const p = bit(1); pbits.push(p, p); }
  const hasP = epb || spb;
  for (let e = 0; e < ne; e++) {
    for (let c = 0; c < 4; c++) {
      if (c === 3 && !ab) { ep[e][3] = 255; continue; }
      let v = ep[e][c], n = c === 3 ? ab : cb;
      if (hasP) { v = (v << 1) | pbits[e]; n++; }
      v <<= 8 - n; v |= v >> n;
      ep[e][c] = v & 255;
    }
  }
  const subsetOf = (i) => (ns === 1 ? 0 : ns === 2 ? P2[part][i] : P3[part][i]);
  const isAnchor = (i) => i === 0 || (ns === 2 && i === A2[part]) || (ns === 3 && (i === A3a[part] || i === A3b[part]));
  const idx1 = new Array(16), idx2 = new Array(16);
  for (let i = 0; i < 16; i++) idx1[i] = bit(ib - (isAnchor(i) ? 1 : 0));
  if (ib2) for (let i = 0; i < 16; i++) idx2[i] = bit(ib2 - (i === 0 ? 1 : 0));
  const lerp = (a, z, w) => ((64 - w) * a + w * z + 32) >> 6;
  for (let i = 0; i < 16; i++) {
    const s = subsetOf(i), e0 = ep[s * 2], e1 = ep[s * 2 + 1];
    let cw, aw;
    if (!ib2) { cw = WTS[ib][idx1[i]]; aw = cw; }
    else if (isel) { cw = WTS[ib2][idx2[i]]; aw = WTS[ib][idx1[i]]; }
    else { cw = WTS[ib][idx1[i]]; aw = WTS[ib2][idx2[i]]; }
    let r = lerp(e0[0], e1[0], cw), g = lerp(e0[1], e1[1], cw), bl = lerp(e0[2], e1[2], cw), a = lerp(e0[3], e1[3], aw);
    if (rot === 1) [r, a] = [a, r]; else if (rot === 2) [g, a] = [a, g]; else if (rot === 3) [bl, a] = [a, bl];
    px[i * 4] = r; px[i * 4 + 1] = g; px[i * 4 + 2] = bl; px[i * 4 + 3] = a;
  }
}

// ---------------------------------------------------------------- canvas helpers (renderer only)
/** RGBA -> PNG data URL via a canvas. Optional `maxSize` downscales (keeps aspect). */
export function rgbaToPngDataURL(rgba, width, height, { maxSize = 0, type = 'image/png', quality } = {}) {
  const c = document.createElement('canvas');
  c.width = width; c.height = height;
  const ctx = c.getContext('2d');
  ctx.putImageData(new ImageData(rgba instanceof Uint8ClampedArray ? rgba : new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength), width, height), 0, 0);
  if (maxSize && Math.max(width, height) > maxSize) {
    const s = maxSize / Math.max(width, height);
    const d = document.createElement('canvas');
    d.width = Math.max(1, Math.round(width * s)); d.height = Math.max(1, Math.round(height * s));
    const dctx = d.getContext('2d');
    dctx.imageSmoothingQuality = 'high';
    dctx.drawImage(c, 0, 0, d.width, d.height);
    return d.toDataURL(type, quality);
  }
  return c.toDataURL(type, quality);
}

export function ddsToPngDataURL(buf, opts) {
  const d = decodeDDS(buf);
  return { dataURL: rgbaToPngDataURL(d.data, d.width, d.height, opts), width: d.width, height: d.height, format: d.format, hasAlpha: d.hasAlpha };
}
