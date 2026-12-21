// Car blueprints: loading images, finding the views on a sheet, mapping pixels to car space, and reading
// the outline of the line art (threshold → largest connected drawing → outermost pixel per column/row).
//
// Car space (every car tool): metres, Y up, front = −Z (like Roblox), +X = the car's right side, X = 0 the centre
// line, ground at y = 0, z = 0 halfway along the overall length (nose at z = −L/2, tail at +L/2).
//
// A view's 2D coordinates (a, b):  side: a = z, b = y · top: a = z, b = x · front / rear: a = x, b = y.
// A view's mapping is affine per axis: a = a0 + u·ka, b = b0 + v·kb (u, v = pixel coordinates in the cropped view,
// v down). The side view is seen from +X (from the car's right), the front from −Z, the rear from +Z, the top from +Y.

export const VIEWS = ['side', 'top', 'front', 'rear'];

/** Load an image from a data URL or a local file path. Returns an <img>, decoded. */
export async function loadImage(app, src) {
  let url = src;
  if (!/^data:image\//.test(src)) {
    if (!app.native?.readFile) throw new Error('Reading image files needs the desktop app.');
    const ext = (src.split('.').pop() || '').toLowerCase();
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : ext === 'bmp' ? 'image/bmp' : ext === 'gif' ? 'image/gif' : 'image/png';
    url = `data:${mime};base64,` + (await app.native.readFile(src, 'base64'));
  }
  return imageFrom(url, String(src).slice(0, 120));
}

/** An <img> for a URL once loaded. (Not img.decode(): in a window that is not being drawn it can wait forever.) */
export function imageFrom(url, label = 'image') {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const done = () => (img.naturalWidth ? resolve(img) : reject(new Error('Could not read the image: ' + label)));
    img.onload = done;
    img.onerror = () => reject(new Error('Could not decode the image: ' + label));
    img.src = url;
    if (img.complete) done();
  });
}

export function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}

/** Crop rect [x, y, w, h] (pixels of the source) into a canvas. */
export function cropCanvas(img, rect) {
  const [x, y, w, h] = rect.map((v) => Math.round(v));
  const c = canvasOf(w, h), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  g.drawImage(img, x, y, w, h, 0, 0, w, h);
  return c;
}

export function pixels(src) {
  const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
  let c = src;
  if (!(src instanceof HTMLCanvasElement)) { c = canvasOf(w, h); c.getContext('2d').drawImage(src, 0, 0); }
  return { w, h, data: c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data };
}

/** Line-art mask: 1 where a pixel is darker than threshold (0-255 luminance; transparent pixels count as white). */
export function darkMask({ w, h, data }, threshold = 140) {
  const m = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < m.length; i++, p += 4) {
    const a = data[p + 3] / 255;
    const lum = (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) * a + 255 * (1 - a);
    m[i] = lum < threshold ? 1 : 0;
  }
  return m;
}

function dilate(m, w, h, r) {
  if (r <= 0) return m;
  // separable box dilation
  const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = -1e9;
    for (let x = 0; x < w; x++) { if (m[y * w + x]) run = x; if (x - run <= r) t[y * w + x] = 1; }
    run = 1e9;
    for (let x = w - 1; x >= 0; x--) { if (m[y * w + x]) run = x; if (run - x <= r) t[y * w + x] = 1; }
  }
  for (let x = 0; x < w; x++) {
    let run = -1e9;
    for (let y = 0; y < h; y++) { if (t[y * w + x]) run = y; if (y - run <= r) o[y * w + x] = 1; }
    run = 1e9;
    for (let y = h - 1; y >= 0; y--) { if (t[y * w + x]) run = y; if (run - y <= r) o[y * w + x] = 1; }
  }
  return o;
}

/** Connected components (8-neighbour) of a mask: [{ label, count, box: [x0, y0, x1, y1] }], largest first, and the label image. */
export function components(m, w, h) {
  const lab = new Int32Array(w * h), out = [], stack = [];
  let next = 0;
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || lab[i]) continue;
    next++;
    let count = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
    stack.push(i); lab[i] = next;
    while (stack.length) {
      const j = stack.pop(), x = j % w, y = (j - x) / w;
      count++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const k = Y * w + X;
        if (m[k] && !lab[k]) { lab[k] = next; stack.push(k); }
      }
    }
    out.push({ label: next, count, box: [x0, y0, x1, y1] });
  }
  out.sort((a, b) => (b.box[2] - b.box[0] + 1) * (b.box[3] - b.box[1] + 1) - (a.box[2] - a.box[0] + 1) * (a.box[3] - a.box[1] + 1));
  return { list: out, lab };
}

/**
 * The car's own drawing inside a view: dark pixels of the biggest connected drawing (after joining gaps of `join` px),
 * so labels, dimension lines and specks next to it are ignored. Returns { mask, box: [x0, y0, x1, y1] } or null.
 */
export function carMask(px, { threshold = 140, join = 2 } = {}) {
  const { w, h } = px, raw = darkMask(px, threshold);
  const grown = dilate(raw, w, h, join);
  const { list, lab } = components(grown, w, h);
  if (!list.length) return null;
  const keep = list[0].label, mask = new Uint8Array(w * h);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < mask.length; i++) {
    if (raw[i] && lab[i] === keep) { mask[i] = 1; const x = i % w, y = (i - x) / w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  return x1 < 0 ? null : { mask, w, h, box: [x0, y0, x1, y1] };
}

/**
 * Drawings on a sheet: bounding boxes of the large connected drawings, and a guess which is which view
 * (aspect ratio vs the car's length/width/height: widest two = side and top, the squarer two = front and rear,
 * front first in reading order). Rects are [x, y, w, h] with a small margin.
 */
export function detectViews(img, dims, { threshold = 140 } = {}) {
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  // threshold at full size, then shrink by keeping any dark pixel (averaging would wash thin lines out)
  const full = pixels(img), dm = darkMask(full, threshold);
  const k = Math.min(1, 700 / Math.max(W, H)), w = Math.max(1, Math.ceil(W * k)), h = Math.max(1, Math.ceil(H * k));
  const small = new Uint8Array(w * h);
  for (let y = 0; y < H; y++) { const sy = Math.min(h - 1, Math.floor(y * k)) * w; for (let x = 0; x < W; x++) if (dm[y * W + x]) small[sy + Math.min(w - 1, Math.floor(x * k))] = 1; }
  const px = { w, h }, m = dilate(small, w, h, 3);
  const { list } = components(m, px.w, px.h);
  const minArea = px.w * px.h * 0.01;
  const blobs = list.filter((b) => (b.box[2] - b.box[0] + 1) * (b.box[3] - b.box[1] + 1) >= minArea).slice(0, 8).map((b) => {
    const [x0, y0, x1, y1] = b.box, pad = 4;
    const rect = [Math.max(0, (x0 - pad) / k), Math.max(0, (y0 - pad) / k), 0, 0];
    rect[2] = Math.min(W, (x1 + 1 + pad) / k) - rect[0]; rect[3] = Math.min(H, (y1 + 1 + pad) / k) - rect[1];
    return { rect: rect.map((v) => Math.round(v)), aspect: +((x1 - x0 + 1) / (y1 - y0 + 1)).toFixed(3) };
  });
  const guess = {};
  const four = blobs.slice(0, 4);
  const wide = four.filter((b) => b.aspect > 1.7).sort((a, b) => b.aspect - a.aspect);
  const square = four.filter((b) => b.aspect <= 1.7).sort((a, b) => (a.rect[1] - b.rect[1]) * 4 + (a.rect[0] - b.rect[0]) > 0 ? 1 : -1);
  if (dims && wide.length >= 2) {
    // side aspect L/H > top aspect L/W for any car
    guess.side = wide[0].rect.slice(); guess.top = wide[1].rect.slice();
  } else if (wide.length === 1) guess.side = wide[0].rect.slice();
  if (square[0]) guess.front = square[0].rect.slice();
  if (square[1]) guess.rear = square[1].rect.slice();
  return { size: [W, H], blobs, guess };
}

// ---------------------------------------------------------------- mapping
export const AXES = { side: ['z', 'y'], top: ['z', 'x'], front: ['x', 'y'], rear: ['x', 'y'] };
export const toCar = (v, u, vv) => [v.a0 + u * v.ka, v.b0 + vv * v.kb];
export const toPx = (v, a, b) => [(a - v.a0) / v.ka, (b - v.b0) / v.kb];

/**
 * Work out a view's mapping.
 * fit 'bbox' (default): the drawing's bounding box spans the car's real size: side = length × height (separate x/y scale,
 * so a slightly stretched scan still fits), top = length (width follows at the same scale, centred: mirrors don't matter),
 * front/rear = height (centred across).
 * fit 'axles' (side only): axle_px [[u, v] front wheel centre, [u, v] rear wheel centre] → scale from the wheelbase.
 * fit 'manual': scale (px per metre) and origin_px [u, v] = the pixel of car point a = 0, b = 0 (side/front/rear: on the ground).
 * nose: 'left' | 'right' (side and top: which way the car points in the picture). offset [da, db] metres, added last.
 */
export function fitView(name, box, dims, o = {}) {
  const L = dims.length, H = dims.height;
  const fit = o.fit || 'bbox', nose = o.nose || 'left', dir = nose === 'right' ? -1 : 1;
  let v;
  if (fit === 'manual') {
    if (!(o.scale > 0) || !o.origin_px) throw new Error('fit "manual" needs scale (pixels per metre) and origin_px [u, v]');
    const s = o.scale, [u0, v0] = o.origin_px;
    const ka = name === 'front' ? -1 / s : name === 'rear' ? 1 / s : dir / s;
    const kb = name === 'top' ? 1 / s : -1 / s;
    v = { ka, a0: -u0 * ka, kb, b0: -v0 * kb };
  } else if (fit === 'axles') {
    if (name !== 'side') throw new Error('fit "axles" is for the side view');
    const [[uf, vf], [ur, vr]] = o.axle_px || [];
    if (uf == null || ur == null) throw new Error('fit "axles" needs axle_px [[u, v] front wheel centre, [u, v] rear wheel centre]');
    const s = Math.hypot(ur - uf, vr - vf) / dims.wheelbase, ka = Math.sign(ur - uf) / s, kb = -1 / s;
    const zf = frontAxleZ(dims);
    v = { ka, a0: zf - uf * ka, kb, b0: dims.wheel_radius - ((vf + vr) / 2) * kb };
  } else {
    if (!box) throw new Error(`No drawing found in the ${name} view (lower threshold or check the crop)`);
    const [x0, y0, x1, y1] = box, bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (name === 'side' || name === 'top') {
      const sx = bw / L, ka = dir / sx, uFront = dir > 0 ? x0 : x1 + 1;
      const a0 = -L / 2 - uFront * ka;
      if (name === 'side') { const sy = bh / H; v = { ka, a0, kb: -1 / sy, b0: (y1 + 1) / sy }; }
      else { const kb = 1 / sx; v = { ka, a0, kb, b0: -((y0 + y1 + 1) / 2) * kb }; }
    } else {
      const s = bh / H, ka = (name === 'front' ? -1 : 1) / s;
      v = { ka, a0: -((x0 + x1 + 1) / 2) * ka, kb: -1 / s, b0: (y1 + 1) / s };
    }
  }
  if (o.offset) { v.a0 += o.offset[0] || 0; v.b0 += o.offset[1] || 0; }
  return { ...v, fit, nose };
}

export const frontAxleZ = (d) => -d.length / 2 + d.front_overhang;
export const rearAxleZ = (d) => frontAxleZ(d) + d.wheelbase;

// ---------------------------------------------------------------- outline reading
/**
 * Outline samples of a view's drawing, in car space.
 * side → { top: [[z, y]], bottom: [[z, y]] } · top → { half: [[z, halfWidth]] } · front / rear → { half: [[y, halfWidth]] }
 * The side bottom line skips the wheels (axle ± wheel radius × 1.08) so the tyres are not read as body.
 */
export function readOutline(name, cm, v, dims) {
  const { mask, w, h } = cm;
  const out = {};
  if (name === 'side' || name === 'top') {
    const top = [], bot = [], half = [];
    const skip = name === 'side' ? [frontAxleZ(dims), rearAxleZ(dims)].map((z) => [z - dims.wheel_radius * 1.08, z + dims.wheel_radius * 1.08]) : [];
    for (let u = 0; u < w; u++) {
      let lo = -1, hi = -1;
      for (let y = 0; y < h; y++) if (mask[y * w + u]) { lo = y; break; }
      if (lo < 0) continue;
      for (let y = h - 1; y >= lo; y--) if (mask[y * w + u]) { hi = y + 1; break; }
      const a = v.a0 + (u + 0.5) * v.ka;
      if (name === 'side') {
        top.push([a, v.b0 + lo * v.kb]);
        if (!skip.some(([p, q]) => a > p && a < q)) bot.push([a, v.b0 + hi * v.kb]);
      } else half.push([a, Math.abs((hi - lo) * v.kb) / 2]);
    }
    const sortA = (l) => l.sort((p, q) => p[0] - q[0]);
    if (name === 'side') { out.top = sortA(top); out.bottom = sortA(bot); } else out.half = sortA(half);
  } else {
    const half = [];
    for (let y = 0; y < h; y++) {
      let lo = -1, hi = -1;
      for (let u = 0; u < w; u++) if (mask[y * w + u]) { lo = u; break; }
      if (lo < 0) continue;
      for (let u = w - 1; u >= lo; u--) if (mask[y * w + u]) { hi = u + 1; break; }
      half.push([v.b0 + (y + 0.5) * v.kb, Math.abs((hi - lo) * v.ka) / 2]);
    }
    out.half = half.sort((p, q) => p[0] - q[0]);
  }
  return out;
}

/**
 * Removes narrow outward bumps (mirrors, antennas) from [a, b] width samples: where the value stands more than `tol` (8 mm)
 * above points on both sides that are less than `len` metres apart, it is bridged straight across between them.
 * Shoulders (lower on one side only) and broad bulges are left alone.
 */
export function despike(pts, len = 0.3, tol = 0.008) {
  if (pts.length < 5) return pts;
  const out = pts.map((p) => p.slice());
  for (let i = 0; i < pts.length; i++) {
    const [a, v] = pts[i];
    let j = -1, k = -1;
    for (let q = i - 1; q >= 0 && a - pts[q][0] <= len; q--) if (pts[q][1] < v - tol) { j = q; break; }
    if (j < 0) continue;
    for (let q = i + 1; q < pts.length && pts[q][0] - pts[j][0] <= len; q++) if (pts[q][1] < v - tol) { k = q; break; }
    if (k < 0) continue;
    // bridge from the base of the bump on each side
    while (j > 0 && pts[j - 1][1] < pts[j][1] - 1e-4 && a - pts[j - 1][0] <= len) j--;
    while (k < pts.length - 1 && pts[k + 1][1] < pts[k][1] - 1e-4 && pts[k + 1][0] - a <= len) k++;
    const [aj, vj] = pts[j], [ak, vk] = pts[k];
    out[i][1] = Math.min(v, vj + ((a - aj) / (ak - aj || 1)) * (vk - vj));
  }
  return out;
}

/** Ramer–Douglas–Peucker on 2D points (tolerance in metres). */
export function simplify(pts, tol = 0.008) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [i, j] = st.pop();
    const [ax, ay] = pts[i], [bx, by] = pts[j], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-12;
    let best = -1, bi = -1;
    for (let k = i + 1; k < j; k++) { const d = Math.abs((pts[k][0] - ax) * dy - (pts[k][1] - ay) * dx) / L; if (d > best) { best = d; bi = k; } }
    if (best > tol) { keep[bi] = 1; st.push([i, bi], [bi, j]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Value of a polyline [[a, b]] (sorted by a) at a, clamped at the ends. */
export function at(pts, a) {
  if (!pts?.length) return NaN;
  if (a <= pts[0][0]) return pts[0][1];
  const n = pts.length;
  if (a >= pts[n - 1][0]) return pts[n - 1][1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m][0] <= a) lo = m; else hi = m; }
  const [a0, b0] = pts[lo], [a1, b1] = pts[hi];
  return a1 === a0 ? b1 : b0 + ((a - a0) / (a1 - a0)) * (b1 - b0);
}
