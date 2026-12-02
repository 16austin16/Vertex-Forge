// Small, dependency-free XML helpers for the CodeWalker XML writers (pure: no DOM, runs in node).
//
// Output style follows CodeWalker's own XML (MetaXmlBase): 1-space indentation, self-closing
// `<Tag value="..." />` for scalars, `<Tag x="" y="" z="" />` for vectors, header
// `<?xml version="1.0" encoding="UTF-8"?>`.

export const XML_HEADER = '<?xml version="1.0" encoding="UTF-8"?>';

/** Escape text / attribute content. */
export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Format a float for XML. Fixed-point (never exponent notation, which CodeWalker's FloatUtil.Parse
 * handles but other tools may not), at most `digits` decimals, trailing zeros trimmed, no "-0".
 * digits must be <= 6 to guarantee no exponent from Number#toString (1e-7 would print as "1e-7").
 */
export function num(x, digits = 6) {
  let v = Number(x);
  if (!Number.isFinite(v)) v = 0;
  const s = Number(v.toFixed(digits)).toString();
  return s === '-0' ? '0' : s;
}

/** Integer formatting (rounds; clamps NaN to 0). */
export function int(x) {
  const v = Math.round(Number(x));
  return Number.isFinite(v) ? String(v) : '0';
}

/** Unsigned 32-bit integer formatting. */
export function uint(x) {
  const v = Number(x);
  return Number.isFinite(v) ? String(Math.round(v) >>> 0) : '0';
}

/** `x="" y="" z=""` attribute string for a [x,y,z] array. */
export function vec3Attrs(v) {
  return { x: num(v?.[0] ?? 0), y: num(v?.[1] ?? 0), z: num(v?.[2] ?? 0) };
}
/** `x y z w` attributes for [x,y,z,w]. */
export function vec4Attrs(v) {
  return { x: num(v?.[0] ?? 0), y: num(v?.[1] ?? 0), z: num(v?.[2] ?? 0), w: num(v?.[3] ?? 0) };
}

function attrString(attrs) {
  if (!attrs) return '';
  let s = '';
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    s += ` ${k}="${esc(v)}"`;
  }
  return s;
}

/**
 * Indenting XML builder.
 *   const w = new XmlWriter();
 *   w.open('Drawable'); w.text('Name', 'foo'); w.value('LodDistHigh', 9998); w.close();
 *   w.toString()
 */
export class XmlWriter {
  constructor({ indent = ' ', header = true } = {}) {
    this.ind = indent;
    this.lines = header ? [XML_HEADER] : [];
    this.stack = [];
  }
  get depth() { return this.stack.length; }
  _pad(extra = 0) { return this.ind.repeat(this.stack.length + extra); }
  /** Open an element: <tag a="..">. */
  open(tag, attrs) {
    this.lines.push(`${this._pad()}<${tag}${attrString(attrs)}>`);
    this.stack.push(tag);
    return this;
  }
  /** Close the innermost open element (optionally asserting its name). */
  close(tag) {
    const t = this.stack.pop();
    if (t === undefined) throw new Error('XmlWriter: close() with nothing open');
    if (tag && tag !== t) throw new Error(`XmlWriter: closing <${tag}> but <${t}> is open`);
    this.lines.push(`${this._pad()}</${t}>`);
    return this;
  }
  /** Self-closing element: <tag a=".." />. */
  leaf(tag, attrs) {
    this.lines.push(`${this._pad()}<${tag}${attrString(attrs)} />`);
    return this;
  }
  /** <tag>text</tag> (escaped). Empty text gives a self-closing tag, as CodeWalker does. */
  text(tag, text, attrs) {
    const t = text === undefined || text === null ? '' : String(text);
    if (t === '') return this.leaf(tag, attrs);
    this.lines.push(`${this._pad()}<${tag}${attrString(attrs)}>${esc(t)}</${tag}>`);
    return this;
  }
  /** <tag value="v" /> — v is written as-is when a string, else as a float. */
  value(tag, v) { return this.leaf(tag, { value: typeof v === 'string' ? v : num(v) }); }
  /** <tag value="int" /> */
  ivalue(tag, v) { return this.leaf(tag, { value: int(v) }); }
  /** <tag value="uint" /> */
  uvalue(tag, v) { return this.leaf(tag, { value: uint(v) }); }
  /** <tag x y z /> */
  vec3(tag, v, extra) { return this.leaf(tag, { ...vec3Attrs(v), ...(extra || {}) }); }
  /** <tag x y z w /> */
  vec4(tag, v) { return this.leaf(tag, vec4Attrs(v)); }
  /**
   * Multi-line raw content block:
   *   <tag>
   *    row
   *    row
   *   </tag>
   * rows are written unescaped (callers pass numbers only). Empty → self-closing.
   */
  block(tag, rows, attrs) {
    if (!rows || rows.length === 0) return this.leaf(tag, attrs);
    this.open(tag, attrs);
    const pad = this._pad();
    for (const r of rows) this.lines.push(pad + r);
    return this.close(tag);
  }
  /** Inline raw content <tag>a b c</tag> (unescaped numbers). Empty → self-closing. */
  inline(tag, content, attrs) {
    if (content === '' || content == null) return this.leaf(tag, attrs);
    this.lines.push(`${this._pad()}<${tag}${attrString(attrs)}>${content}</${tag}>`);
    return this;
  }
  /** Add a comment line. */
  comment(c) { this.lines.push(`${this._pad()}<!-- ${String(c).replace(/--/g, '- -')} -->`); return this; }
  toString() {
    if (this.stack.length) throw new Error('XmlWriter: unclosed elements: ' + this.stack.join(' > '));
    return this.lines.join('\n') + '\n';
  }
}

/** Jenkins one-at-a-time hash (GTA "joaat"), lower-cased input. Used for deterministic GUIDs. */
export function joaat(str) {
  const s = String(str).toLowerCase();
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h + s.charCodeAt(i)) >>> 0;
    h = (h + (h << 10)) >>> 0;
    h = (h ^ (h >>> 6)) >>> 0;
  }
  h = (h + (h << 3)) >>> 0;
  h = (h ^ (h >>> 11)) >>> 0;
  h = (h + (h << 15)) >>> 0;
  return h >>> 0;
}

/** GTA-safe asset name: lowercase, [a-z0-9_], max 63 chars. Trailing "_" is kept (e.g. "bpd_milo_"). */
export function sanitizeName(s, max = 63) {
  let n = String(s ?? '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_+/, '');
  if (!n) n = 'unnamed';
  return n.slice(0, max);
}

/** Conjugate of a [w,x,y,z] quaternion (inverse for unit quaternions). */
export function quatConj(q) { return [q[0], -q[1], -q[2], -q[3]]; }

/** Normalise a [w,x,y,z] quaternion; null/zero → identity. */
export function quatNorm(q) {
  if (!q) return [1, 0, 0, 0];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!(l > 1e-12)) return [1, 0, 0, 0];
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** Rotate vector v by unit quaternion q ([w,x,y,z]). */
export function quatRotate(q, v) {
  const [w, x, y, z] = q;
  const [vx, vy, vz] = v;
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

/** AABB of a flat [x,y,z,...] array (or array of [x,y,z]). Returns {min,max} or null if empty. */
export function aabb(points) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let n = 0;
  const add = (x, y, z) => {
    if (x < min[0]) min[0] = x; if (y < min[1]) min[1] = y; if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x; if (y > max[1]) max[1] = y; if (z > max[2]) max[2] = z;
    n++;
  };
  if (points && typeof points[0] === 'number') for (let i = 0; i + 2 < points.length; i += 3) add(points[i], points[i + 1], points[i + 2]);
  else if (points) for (const p of points) add(p[0], p[1], p[2]);
  return n ? { min, max } : null;
}

/** Union of {min,max} boxes (nulls ignored). */
export function aabbUnion(boxes) {
  let r = null;
  for (const b of boxes) {
    if (!b) continue;
    if (!r) { r = { min: b.min.slice(), max: b.max.slice() }; continue; }
    for (let k = 0; k < 3; k++) { r.min[k] = Math.min(r.min[k], b.min[k]); r.max[k] = Math.max(r.max[k], b.max[k]); }
  }
  return r;
}

/** Bounding sphere around the AABB centre that contains all points (flat array). */
export function boundingSphere(flat, box = aabb(flat)) {
  if (!box) return { center: [0, 0, 0], radius: 0 };
  const c = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
  let r2 = 0;
  for (let i = 0; i + 2 < flat.length; i += 3) {
    const dx = flat[i] - c[0], dy = flat[i + 1] - c[1], dz = flat[i + 2] - c[2];
    const d = dx * dx + dy * dy + dz * dz;
    if (d > r2) r2 = d;
  }
  return { center: c, radius: Math.sqrt(r2) };
}

/** AABB of a local box {min,max} transformed by position + rotation [w,x,y,z]. */
export function transformAabb(box, position, rotation) {
  const q = quatNorm(rotation);
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const c = [i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]];
    const r = quatRotate(q, c);
    pts.push([r[0] + position[0], r[1] + position[1], r[2] + position[2]]);
  }
  return aabb(pts);
}
