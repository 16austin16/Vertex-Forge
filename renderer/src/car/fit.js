// Fit check: the car's meshes projected into each orthographic view, their outline compared with the blueprint's
// outline (or with the curves where a view has no blueprint), and overlay pictures.
import { finalMesh } from '../core/modifiers.js';
import { at, toCar, canvasOf } from './blueprint.js';

const RES = 0.005; // raster cell, metres

/** World triangles of objects: [[ax, ay, az, bx, …, cz]], with face normals. */
export function worldTriangles(objs) {
  const tris = [];
  for (const o of objs) {
    o.updateMatrixWorld();
    const m = finalMesh(o), e = o.matrixWorld.elements;
    const W = m.positions.map((p) => [e[0] * p[0] + e[4] * p[1] + e[8] * p[2] + e[12], e[1] * p[0] + e[5] * p[1] + e[9] * p[2] + e[13], e[2] * p[0] + e[6] * p[1] + e[10] * p[2] + e[14]]);
    m.faces.forEach((f, fi) => {
      if (f.length < 3) return;
      for (const t of m.triangulateCorners(fi)) tris.push([W[f[t[0]]], W[f[t[1]]], W[f[t[2]]]]);
    });
  }
  return tris;
}

// view 2D coordinates of a world point, and the depth towards the viewer
const proj = {
  side: (p) => [p[2], p[1], p[0]],
  top: (p) => [p[2], p[0], p[1]],
  front: (p) => [p[0], p[1], -p[2]],
  rear: (p) => [p[0], p[1], p[2]],
};

/** Raster of the triangles seen in a view: { mask, a0, b0, na, nb, res }. */
export function silhouette(tris, view, res = RES) {
  const P = tris.map((t) => t.map(proj[view]));
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (const t of P) for (const [a, b] of t) { a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
  if (!Number.isFinite(a0)) return null;
  a0 -= res * 2; b0 -= res * 2;
  const na = Math.ceil((a1 - a0) / res) + 3, nb = Math.ceil((b1 - b0) / res) + 3, mask = new Uint8Array(na * nb);
  for (const t of P) {
    const [[ax, ay], [bx, by], [cx, cy]] = t.map(([a, b]) => [(a - a0) / res, (b - b0) / res]);
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    const i0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), i1 = Math.min(na - 1, Math.ceil(Math.max(ax, bx, cx)));
    const j0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), j1 = Math.min(nb - 1, Math.ceil(Math.max(ay, by, cy)));
    if (Math.abs(det) < 1e-9) { // edge-on triangle: draw its longest edge so thin parts still count
      for (const [p, q] of [[[ax, ay], [bx, by]], [[bx, by], [cx, cy]], [[cx, cy], [ax, ay]]]) {
        const n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1])) + 1;
        for (let k = 0; k <= n; k++) { const i = Math.round(p[0] + ((q[0] - p[0]) * k) / n - 0.5), j = Math.round(p[1] + ((q[1] - p[1]) * k) / n - 0.5); if (i >= 0 && j >= 0 && i < na && j < nb) mask[j * na + i] = 1; }
      }
      continue;
    }
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = i + 0.5, y = j + 0.5;
      const w0 = ((bx - x) * (cy - y) - (cx - x) * (by - y)) / det, w1 = ((cx - x) * (ay - y) - (ax - x) * (cy - y)) / det, w2 = 1 - w0 - w1;
      if (w0 >= -1e-6 && w1 >= -1e-6 && w2 >= -1e-6) mask[j * na + i] = 1;
    }
  }
  return { mask, a0, b0, na, nb, res };
}

/** Outline of a silhouette, in the same form as blueprint.readOutline. */
export function outlineOf(s, view) {
  const { mask, a0, b0, na, nb, res } = s, out = {};
  if (view === 'side' || view === 'top') {
    const top = [], bot = [], half = [];
    for (let i = 0; i < na; i++) {
      let lo = -1, hi = -1;
      for (let j = 0; j < nb; j++) if (mask[j * na + i]) { lo = j; break; }
      if (lo < 0) continue;
      for (let j = nb - 1; j >= lo; j--) if (mask[j * na + i]) { hi = j + 1; break; }
      const a = a0 + (i + 0.5) * res;
      if (view === 'side') { top.push([a, b0 + hi * res]); bot.push([a, b0 + lo * res]); } else half.push([a, ((hi - lo) * res) / 2]);
    }
    if (view === 'side') { out.top = top; out.bottom = bot; } else out.half = half;
  } else {
    const half = [];
    for (let j = 0; j < nb; j++) {
      let lo = -1, hi = -1;
      for (let i = 0; i < na; i++) if (mask[j * na + i]) { lo = i; break; }
      if (lo < 0) continue;
      for (let i = na - 1; i >= lo; i--) if (mask[j * na + i]) { hi = i + 1; break; }
      half.push([b0 + (j + 0.5) * res, ((hi - lo) * res) / 2]);
    }
    out.half = half;
  }
  return out;
}

/**
 * Compare two outline lines [[a, b]] (sorted). skip: [[a0, a1]] ranges left out (wheels).
 * Returns { max, mean, at, ref_range, mesh_range, end_error } with errors in metres; overlap only, plus how far the ends differ.
 */
export function compareLines(ref, mesh, skip = [], step = 0.01) {
  if (!ref?.length || !mesh?.length) return null;
  // the last centimetre at each end is left to end_error (a cap seen edge-on fills a whole raster cell)
  const lo = Math.max(ref[0][0], mesh[0][0]) + 0.01, hi = Math.min(ref.at(-1)[0], mesh.at(-1)[0]) - 0.01;
  let max = 0, sum = 0, n = 0, where = null, signed = 0;
  for (let a = lo; a <= hi; a += step) {
    if (skip.some(([p, q]) => a > p && a < q)) continue;
    const e = at(mesh, a) - at(ref, a);
    if (Math.abs(e) > max) { max = Math.abs(e); where = a; signed = e; }
    sum += Math.abs(e); n++;
  }
  const endErr = Math.max(Math.abs(ref[0][0] - mesh[0][0]), Math.abs(ref.at(-1)[0] - mesh.at(-1)[0]));
  return { max: r4(max), mean: r4(n ? sum / n : 0), at: where == null ? null : r4(where), worst_signed: r4(signed), end_error: r4(endErr), ref_range: [r4(ref[0][0]), r4(ref.at(-1)[0])], mesh_range: [r4(mesh[0][0]), r4(mesh.at(-1)[0])] };
}
const r4 = (x) => Math.round(x * 10000) / 10000;

/**
 * An outline as one polyline in its view's [a, b], each point tagged with its part:
 * side: top line nose → tail, then the bottom line back (closed through the ends); half: from (a0, 0) along the width
 * curve to (a1, 0), i.e. one half of the closed shape (the centre line closes it).
 */
export function closedOutline(o, kind) {
  const pts = [];
  if (kind === 'side') {
    if (!o.top?.length || !o.bottom?.length) return null;
    for (const p of o.top) pts.push([p[0], p[1], 'top']);
    for (let i = o.bottom.length - 1; i >= 0; i--) pts.push([o.bottom[i][0], o.bottom[i][1], 'bottom']);
    pts.push(pts[0].slice());
  } else {
    if (!o.half?.length) return null;
    pts.push([o.half[0][0], 0, 'end']);
    for (const p of o.half) pts.push([p[0], p[1], 'half']);
    pts.push([o.half.at(-1)[0], 0, 'end']);
  }
  return pts;
}

/** Points every `step` metres along a polyline (keeping the part tag of the segment's start). */
function resample(pl, step) {
  const out = [];
  for (let i = 0; i + 1 < pl.length; i++) {
    const [a0, b0, t] = pl[i], [a1, b1] = pl[i + 1], n = Math.max(1, Math.ceil(Math.hypot(a1 - a0, b1 - b0) / step));
    for (let k = 0; k < n; k++) out.push([a0 + ((a1 - a0) * k) / n, b0 + ((b1 - b0) * k) / n, t]);
  }
  return out;
}

function nearest(p, pl) {
  let best = Infinity, q = null;
  for (let i = 0; i + 1 < pl.length; i++) {
    const [ax, ay] = pl[i], [bx, by] = pl[i + 1], dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L2)) : 0;
    const x = ax + dx * t, y = ay + dy * t, d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
    if (d < best) { best = d; q = [x, y]; }
  }
  return { d: Math.sqrt(best), q };
}

function inside(p, pl, half) {
  // even-odd test; for a half outline the centre line (b = 0) closes it
  const poly = half ? [...pl, [pl[0][0], 0]] : pl;
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi || 1e-12) + xi) c = !c;
  }
  return c;
}

/**
 * Distance between two outlines (both ways), over the points of one part ('top' | 'bottom' | all) of the reference
 * and the mesh points nearest to them. skip(point) leaves points out. Returns { max, mean, at: [a, b], worst_signed }.
 */
export function compareOutlines(ref, mesh, { part = null, skip = null, step = 0.01 } = {}) {
  if (!ref || !mesh) return null;
  const half = ref[0][2] === 'end';
  const R = resample(ref, step).filter((p) => p[2] !== 'end' && (!part || p[2] === part) && !(skip && skip(p)));
  const M = resample(mesh, step).filter((p) => p[2] !== 'end' && (!part || p[2] === part) && !(skip && skip(p)));
  if (!R.length || !M.length) return null;
  let max = 0, sum = 0, n = 0, at = null, signed = 0;
  for (const p of R) { const { d } = nearest(p, mesh); sum += d; n++; if (d > max) { max = d; at = p; signed = inside(p, mesh, half) ? d : -d; } }
  for (const p of M) { const { d } = nearest(p, ref); sum += d; n++; if (d > max) { max = d; at = p; signed = inside(p, ref, half) ? -d : d; } }
  return { max: r4(max), mean: r4(sum / n), at: at && [r4(at[0]), r4(at[1])], worst_signed: r4(signed) };
}

// ---------------------------------------------------------------- pictures
const SIGN_A = { side: 1, top: 1, front: -1, rear: 1 }; // front view: the car's right (+X) is on the viewer's left

/**
 * Overlay picture of one view: blueprint (if any), the meshes shaded and see-through, the mesh outline (red), the
 * reference outline (cyan) and the worst error spot (yellow ring). Returns a canvas.
 */
export function overlayImage(view, { tris, sil, meshOut, refOut, bp, bounds, worst, label, ppm = 180 }) {
  const [amin, amax, bmin, bmax] = bounds, pad = 14;
  const Wd = Math.round((amax - amin) * ppm) + pad * 2, Hd = Math.round((bmax - bmin) * ppm) + pad * 2 + 18;
  const c = canvasOf(Wd, Hd), g = c.getContext('2d');
  const sA = SIGN_A[view];
  const X = (a) => pad + (sA > 0 ? a - amin : amax - a) * ppm, Y = (b) => pad + 18 + (bmax - b) * ppm;
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, Wd, Hd);
  if (bp?.img) {
    const v = bp.map;
    // pixel (u, v) → canvas: X = pad + sA·(a0 + u·ka − aRef)·ppm …
    g.save();
    g.globalAlpha = 0.85;
    const ox = sA > 0 ? pad + (v.a0 - amin) * ppm : pad + (amax - v.a0) * ppm;
    g.setTransform(sA * v.ka * ppm, 0, 0, -v.kb * ppm, ox, pad + 18 + (bmax - v.b0) * ppm);
    g.drawImage(bp.img, 0, 0);
    g.restore();
  }
  // shaded triangles, back to front
  const p = proj[view];
  const L = view === 'side' ? [0.55, 0.65, 0.5] : view === 'top' ? [0.3, 0.9, 0.3] : view === 'front' ? [0.4, 0.6, -0.7] : [0.4, 0.6, 0.7];
  const list = tris.map((t) => {
    const P = t.map(p), [A, B, Cc] = t;
    const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], w = [Cc[0] - A[0], Cc[1] - A[1], Cc[2] - A[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
    const sh = 0.35 + 0.65 * Math.abs((n[0] * L[0] + n[1] * L[1] + n[2] * L[2]) / l / Math.hypot(...L));
    return { P, depth: (P[0][2] + P[1][2] + P[2][2]) / 3, sh };
  }).sort((x, y) => x.depth - y.depth);
  g.globalAlpha = 0.5;
  for (const t of list) {
    const k = Math.round(60 + 150 * t.sh);
    g.fillStyle = `rgb(${k * 0.55 | 0},${k * 0.7 | 0},${k})`;
    g.beginPath(); t.P.forEach(([a, b], i) => (i ? g.lineTo(X(a), Y(b)) : g.moveTo(X(a), Y(b)))); g.closePath(); g.fill();
  }
  g.globalAlpha = 1;
  const draw = (pts, colour, mirror = false, swap = false) => {
    if (!pts?.length) return;
    g.strokeStyle = colour; g.lineWidth = 2; g.beginPath();
    pts.forEach(([a, b], i) => { const [A, B] = swap ? [b, a] : [a, b]; i ? g.lineTo(X(A), Y(B)) : g.moveTo(X(A), Y(B)); });
    g.stroke();
    if (mirror) { g.beginPath(); pts.forEach(([a, b], i) => { const [A, B] = swap ? [-b, a] : [a, -b]; i ? g.lineTo(X(A), Y(B)) : g.moveTo(X(A), Y(B)); }); g.stroke(); }
  };
  const lines = (o, col) => {
    if (!o) return;
    if (view === 'side') { draw(o.top, col); draw(o.bottom, col); } else if (view === 'top') draw(o.half, col, true); else draw(o.half, col, true, true);
  };
  lines(refOut, '#00b8d4');
  lines(meshOut, '#e53935');
  if (worst) {
    g.strokeStyle = '#ffb300'; g.lineWidth = 3;
    g.beginPath(); g.arc(X(worst[0]), Y(worst[1]), 9, 0, Math.PI * 2); g.stroke();
  }
  g.fillStyle = '#222'; g.font = '13px sans-serif';
  g.fillText(label, pad, 14);
  return c;
}

/** Several canvases stacked into one sheet (side and top full width, front and rear side by side). */
export function sheetOf(cs) {
  const rows = [];
  const wide = cs.filter((c) => c.wide), small = cs.filter((c) => !c.wide);
  for (const c of wide) rows.push([c.canvas]);
  if (small.length) rows.push(small.map((c) => c.canvas));
  const W = Math.max(...rows.map((r) => r.reduce((s, c) => s + c.width + 8, -8)), 10);
  const H = rows.reduce((s, r) => s + Math.max(...r.map((c) => c.height)) + 8, -8);
  const out = canvasOf(W, Math.max(10, H)), g = out.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, out.width, out.height);
  let y = 0;
  for (const r of rows) { let x = 0; for (const c of r) { g.drawImage(c, x, y); x += c.width + 8; } y += Math.max(...r.map((c) => c.height)) + 8; }
  return out;
}

export { toCar };
