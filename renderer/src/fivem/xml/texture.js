// Texture helpers for the FiveM export (pure JS, no DOM): data-URL parsing, PNG header inspection,
// a tiny solid-colour PNG encoder (for untextured materials), and a .ytd.xml writer.
//
// DDS encoding lives in renderer/src/io/dds.js. `writeTextureItems` writes the CodeWalker texture
// <Item>s shared by the embedded ydr <ShaderGroup><TextureDictionary> and the .ytd.xml stubs.
//
// The .ytd.xml written here (legacy textureMode 'png-stubs') references <name>.dds files in a folder named like
// the ytd (CodeWalker's XML import looks for textures in "<file name without .ytd.xml>/"; when the DDS
// exists, CodeWalker takes width/height/mips/format from the DDS header — Texture.cs ReadXml). Verified
// against CodeWalker Texture.cs and Sollumz tests/assets/cwxml/txd.ytd.xml.

import { XmlWriter } from './xmlUtil.js';

const b64decode = (s) => {
  if (typeof atob === 'function') { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
  // eslint-disable-next-line no-undef
  return new Uint8Array(Buffer.from(s, 'base64'));
};
export const bytesToBase64 = (u8) => b64encode(u8);
const b64encode = (u8) => {
  if (typeof btoa === 'function') { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  // eslint-disable-next-line no-undef
  return Buffer.from(u8).toString('base64');
};

/** 'data:image/png;base64,....' → { mime, ext, base64 } or null. */
export function parseDataUrl(url) {
  const m = /^data:([\w/+.-]+);base64,(.*)$/s.exec(String(url || ''));
  if (!m) return null;
  const mime = m[1].toLowerCase();
  const ext = mime === 'image/jpeg' ? 'jpg' : (mime.split('/')[1] || 'bin').replace(/[^a-z0-9]/g, '');
  return { mime, ext, base64: m[2] };
}

/**
 * Inspect a PNG (base64). Returns { width, height, hasAlpha } or null if not a PNG.
 * hasAlpha = colour type 4/6 (alpha channel) or a tRNS chunk.
 */
export function pngInfo(base64) {
  let u;
  try { u = b64decode(base64.slice(0, 1 << 20)); } catch { return null; }
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (u.length < 33 || sig.some((b, i) => u[i] !== b)) return null;
  const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  const width = dv.getUint32(16), height = dv.getUint32(20), colourType = u[25];
  let hasAlpha = colourType === 4 || colourType === 6;
  let off = 8;
  while (!hasAlpha && off + 8 <= u.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(u[off + 4], u[off + 5], u[off + 6], u[off + 7]);
    if (type === 'tRNS') hasAlpha = true;
    if (type === 'IDAT' || type === 'IEND') break;
    off += 12 + len;
  }
  return { width, height, hasAlpha };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function adler32(u8) { let a = 1, b = 0; for (let i = 0; i < u8.length; i++) { a = (a + u8[i]) % 65521; b = (b + a) % 65521; } return ((b << 16) | a) >>> 0; }

/** Encode an RGBA8 image (Uint8Array w*h*4) as PNG (zlib "stored" blocks, no compression). Returns base64. */
export function encodePngRGBA(width, height, rgba) {
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) { raw[y * (1 + width * 4)] = 0; raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (1 + width * 4) + 1); }
  const blocks = [];
  for (let i = 0; i < raw.length || i === 0; i += 65535) {
    const chunk = raw.subarray(i, Math.min(raw.length, i + 65535));
    const last = i + 65535 >= raw.length ? 1 : 0;
    const h = new Uint8Array([last, chunk.length & 0xFF, chunk.length >>> 8, ~chunk.length & 0xFF, (~chunk.length >>> 8) & 0xFF]);
    blocks.push(h, chunk);
    if (last) break;
  }
  const ad = adler32(raw);
  const zlen = 2 + blocks.reduce((n, b) => n + b.length, 0) + 4;
  const z = new Uint8Array(zlen);
  z[0] = 0x78; z[1] = 0x01;
  let o = 2;
  for (const b of blocks) { z.set(b, o); o += b.length; }
  z[o++] = ad >>> 24; z[o++] = (ad >>> 16) & 0xFF; z[o++] = (ad >>> 8) & 0xFF; z[o++] = ad & 0xFF;
  const chunk = (type, data) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width); hv.setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))];
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let p = 0;
  for (const part of parts) { png.set(part, p); p += part.length; }
  return b64encode(png);
}

/** Solid colour PNG ('#rrggbb', alpha 0..1). size must be a power of two (GTA textures should be). */
export function solidColourPng(hex, alpha = 1, size = 8) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '#bfbfbf').trim()) || [null, 'bfbfbf'];
  const n = parseInt(m[1], 16);
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) rgba.set([(n >> 16) & 255, (n >> 8) & 255, n & 255, Math.round(Math.max(0, Math.min(1, alpha)) * 255)], i * 4);
  return encodePngRGBA(size, size, rgba);
}

/** CodeWalker TextureFormat name for a dds.js / parseDDSHeader format ('DXT1' → 'D3DFMT_DXT1'). */
export const d3dFormat = (fmt) => `D3DFMT_${String(fmt || 'DXT1').replace(/^D3DFMT_/, '')}`;

/**
 * Write texture <Item>s in the order CodeWalker's Texture.WriteXml uses (TextureBase: Name, Unk32, Usage,
 * UsageFlags, ExtraFlags; Texture: Width, Height, MipLevels, Format, FileName). On import CodeWalker
 * replaces Width/Height/MipLevels/Format with the values from the DDS file (Texture.ReadXml).
 * @param {XmlWriter} w
 * @param {Array<{name:string, width?:number, height?:number, mipLevels?:number, format?:string, alpha?:boolean,
 *   usage?:string, usageFlags?:string}>} textures  format: 'DXT1'|'DXT5'|'A8R8G8B8'|... (default from alpha)
 */
export function writeTextureItems(w, textures) {
  for (const t of textures) {
    w.open('Item');
    w.text('Name', t.name);
    w.ivalue('Unk32', 0);
    w.text('Usage', t.usage || 'UNKNOWN');
    w.text('UsageFlags', t.usageFlags || '0');
    w.ivalue('ExtraFlags', 0);
    w.ivalue('Width', t.width || 256);
    w.ivalue('Height', t.height || 256);
    w.ivalue('MipLevels', t.mipLevels || 1);
    w.text('Format', d3dFormat(t.format || (t.alpha ? 'A8R8G8B8' : 'DXT1')));
    w.text('FileName', `${t.name}.dds`);
    w.close('Item');
  }
}

/**
 * .ytd.xml for a texture dictionary.
 * @param {Array<{name:string, width?:number, height?:number, alpha?:boolean, mipLevels?:number, format?:string}>} textures
 *   Each expects `<name>.dds` in the folder next to the xml named like the ytd.
 *   Format is informative only (CodeWalker reads the real one from the DDS): DXT1 for opaque,
 *   A8R8G8B8 for alpha (DXT1 drops alpha — wishlist convention).
 */
export function buildYtdXml(textures) {
  const w = new XmlWriter();
  if (!textures.length) { w.leaf('TextureDictionary'); return w.toString(); }
  w.open('TextureDictionary');
  writeTextureItems(w, textures);
  w.close('TextureDictionary');
  return w.toString();
}
