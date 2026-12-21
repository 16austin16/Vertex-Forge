// Loft: one closed, mirror-symmetric car body from the silhouette curves.
//
// Each station (a z position) gets a half section: the front/rear section curve (half width per height, blended from
// the front axle to the rear axle) between the side bottom and top lines, scaled so its widest point matches the plan
// half width there. The half section runs from the bottom centre round the outside to the top centre and is resampled
// by arc length at the same fractions on every station, so rows of vertices run the length of the car (quads). The
// right half is mirrored; the centre vertices are shared, the ends are capped: closed and watertight.
// Stations and section fractions are placed where they cut the error most (adaptive) unless spacing is 'uniform'.
// Character lines pull one row of vertices onto a line (side view: a height along z; top view: a half width along z)
// and mark those edges sharp. Wheel arches are cut with a boolean subtract of one cylinder per wheel.
import { EditMesh } from '../core/EditMesh.js';
import { booleanMesh } from '../core/boolean.js';
import { at } from './blueprint.js';

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a || 1))); return t * t * (3 - 2 * t); };

export function sectionAt(C, d, z, K = 40) {
  const yT = at(C.side_top, z), yB0 = at(C.side_bottom, z);
  const yB = Math.min(yB0, yT - 0.02);
  const w = Math.max(0.005, at(C.plan_half, z));
  const t = smoothstep(d.front_axle_z, d.rear_axle_z, z);
  const F = C.front_half?.length ? C.front_half : C.rear_half, R = C.rear_half?.length ? C.rear_half : C.front_half;
  const sec = (y) => (F ? at(F, y) * (1 - t) + at(R, y) * t : 1);
  const side = [];
  for (let k = 0; k <= K; k++) { const y = yB + ((yT - yB) * k) / K; side.push([Math.max(0.001, sec(y)), y]); }
  const mx = Math.max(...side.map((p) => p[0]));
  const s = w / mx;
  const pts = [[0, yB], ...side.map(([x, y]) => [Math.max(0.002, x * s), y]), [0, yT]];
  // arc length
  const len = [0];
  for (let i = 1; i < pts.length; i++) len.push(len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = len[len.length - 1] || 1;
  return { z, yT, yB, w, pts, s: len.map((l) => l / total), total };
}

/** Half width where the roof turns into the side at length z: walking down from the top centre, the first outline corner
 * steeper than `angle` degrees (the roof rail). */
export function railX(C, d, z, angle = 40) {
  const { pts } = sectionAt(C, d, z), tan = Math.tan((angle * Math.PI) / 180);
  for (let i = pts.length - 2; i >= 1; i--) {
    const dx = Math.abs(pts[i][0] - pts[i - 1][0]), dy = Math.abs(pts[i][1] - pts[i - 1][1]);
    if (dy > dx * tan) return pts[i][0];
  }
  return pts[pts.length - 2][0];
}

/** Point of a section outline at arc fraction f. */
export function pointAt(sec, f) {
  const { pts, s } = sec;
  if (f <= 0) return pts[0].slice();
  if (f >= 1) return pts[pts.length - 1].slice();
  let lo = 0, hi = s.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] <= f) lo = m; else hi = m; }
  const t = (f - s[lo]) / (s[hi] - s[lo] || 1);
  return [pts[lo][0] + (pts[hi][0] - pts[lo][0]) * t, pts[lo][1] + (pts[hi][1] - pts[lo][1]) * t];
}

/** Arc fraction where the outer side reaches height y (largest x), or the top reaches half width x (largest y). */
function fractionFor(sec, kind, val) {
  const { pts, s } = sec;
  let best = null;
  for (let i = 1; i < pts.length - 2; i++) { // skip the two centre segments for heights, keep them for widths
    const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
    const a = kind === 'y' ? y0 : x0, b = kind === 'y' ? y1 : x1;
    if ((val - a) * (val - b) > 0 || a === b) continue;
    const t = (val - a) / (b - a), x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
    const score = kind === 'y' ? x : y;
    if (!best || score > best.score) best = { f: s[i] + (s[i + 1] - s[i]) * t, score };
  }
  if (kind === 'x') { // the top segment to the centre
    const i = pts.length - 2, [x0, y0] = pts[i], [x1] = pts[i + 1];
    if ((val - x0) * (val - x1) <= 0 && x0 !== x1) { const t = (val - x0) / (x1 - x0), y = y0; if (!best || y >= best.score) best = { f: s[i] + (s[i + 1] - s[i]) * t, score: y }; }
  }
  return best?.f ?? null;
}

function chooseStations(C, d, z0, z1, n, required, uniform) {
  const minGap = Math.max(0.01, (z1 - z0) / (n * 6));
  let Z = [z0, z1];
  const add = (z) => { if (z <= z0 + minGap / 2 || z >= z1 - minGap / 2) return; if (Z.some((q) => Math.abs(q - z) < minGap)) return; Z.push(z); Z.sort((a, b) => a - b); };
  for (const z of required) add(z);
  if (uniform) {
    for (let i = 1; i < n - 1; i++) add(z0 + ((z1 - z0) * i) / (n - 1));
    return Z;
  }
  const S = 400, sample = Array.from({ length: S + 1 }, (_, i) => z0 + ((z1 - z0) * i) / S);
  const curves = [C.side_top, C.side_bottom, C.plan_half];
  const truth = sample.map((z) => curves.map((c) => at(c, z)));
  for (let guard = 0; Z.length < n && guard < n * 4; guard++) {
    let worst = -1, wz = null, j = 0;
    for (let i = 0; i < sample.length; i++) {
      const z = sample[i];
      while (j < Z.length - 2 && Z[j + 1] < z) j++;
      const za = Z[j], zb = Z[j + 1], t = (z - za) / (zb - za || 1);
      let e = 0;
      curves.forEach((c, k) => { const va = at(c, za), vb = at(c, zb); e = Math.max(e, Math.abs(truth[i][k] - (va + (vb - va) * t))); });
      if (e > worst && !Z.some((q) => Math.abs(q - z) < minGap)) { worst = e; wz = z; }
    }
    if (wz == null) break;
    add(wz);
  }
  return Z;
}

function chooseFractions(secs, m) {
  // greedy: add the fraction where the coarse ring is furthest from the true outline, over a few reference sections
  const F = [0, 1];
  const refs = secs.filter((_, i) => i % Math.max(1, Math.floor(secs.length / 7)) === 0);
  const grid = Array.from({ length: 241 }, (_, i) => i / 240);
  // the outer corners (bottom and top edge of the side) are good rows on every car
  const add = (f) => { if (!F.some((q) => Math.abs(q - f) < 0.01)) { F.push(f); F.sort((a, b) => a - b); } };
  if (m >= 4) { add(avg(refs.map((s) => s.s[1]))); add(avg(refs.map((s) => s.s[s.s.length - 2]))); }
  while (F.length < m) {
    let worst = -1, wf = null, j = 0;
    for (const f of grid) {
      while (j < F.length - 2 && F[j + 1] < f) j++;
      const fa = F[j], fb = F[j + 1], t = (f - fa) / (fb - fa || 1);
      let e = 0;
      for (const s of refs) { const p = pointAt(s, f), a = pointAt(s, fa), b = pointAt(s, fb); e = Math.max(e, Math.hypot(p[0] - (a[0] + (b[0] - a[0]) * t), p[1] - (a[1] + (b[1] - a[1]) * t))); }
      if (e > worst && !F.some((q) => Math.abs(q - f) < 0.01)) { worst = e; wf = f; }
    }
    if (wf == null) break;
    add(wf);
  }
  return F;
}
/** Greedy: the free rows between ja and jb at the spots of largest chord error on this section, in order. */
function placeBetween(sec, f, ja, jb) {
  const lo = f[ja], hi = f[jb], need = jb - ja - 1, pts = [lo, hi];
  const grid = [];
  for (let k = 1; k < 120; k++) grid.push(lo + ((hi - lo) * k) / 120);
  const minGap = (hi - lo) / (need * 4 + 4);
  while (pts.length < need + 2) {
    let worst = -1, wf = null, j = 0;
    for (const g of grid) {
      while (j < pts.length - 2 && pts[j + 1] < g) j++;
      const fa = pts[j], fb = pts[j + 1], t = (g - fa) / (fb - fa || 1);
      const p = pointAt(sec, g), a = pointAt(sec, fa), b = pointAt(sec, fb);
      const e = Math.hypot(p[0] - (a[0] + (b[0] - a[0]) * t), p[1] - (a[1] + (b[1] - a[1]) * t));
      if (e > worst && !pts.some((q) => Math.abs(q - g) < minGap)) { worst = e; wf = g; }
    }
    if (wf == null || worst < 1e-4) { // straight here: spread the rest evenly
      while (pts.length < need + 2) { pts.sort((a, b) => a - b); let bi = 0; for (let k = 1; k + 1 < pts.length; k++) if (pts[k + 1] - pts[k] > pts[bi + 1] - pts[bi]) bi = k; pts.push((pts[bi] + pts[bi + 1]) / 2); }
      break;
    }
    pts.push(wf); pts.sort((a, b) => a - b);
  }
  pts.sort((a, b) => a - b);
  for (let j = 1; j <= need; j++) f[ja + j] = pts[j];
}
const avg = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);

/**
 * Loft the body.
 * opts: stations (default 22), ring (points on a half section, centre points included; default 12), spacing 'adaptive' | 'uniform',
 * lines [{ name, view: 'side'|'top', points: [[z, value]], sharp }], extraZ [z…] (stations that must exist, e.g. panel cuts),
 * arches (bool), arch_clearance (m), arch_depth (m), arch_segments, shading 'flat' | 'smooth'.
 * Returns { mesh, info } in car space.
 */
export function loftBody(C, d, o = {}) {
  for (const id of ['side_top', 'side_bottom', 'plan_half']) if (!(C[id]?.length >= 2)) throw new Error(`The loft needs the ${id} curve (car_curves_extract or car_curve_set).`);
  const n = Math.max(4, Math.min(200, Math.round(o.stations ?? 22)));
  const lines0 = (o.lines || []).filter((l) => l.points?.length >= 2);
  // every line pins a row: keep at least 6 free rows besides them
  const m = Math.max(4, Math.min(64, Math.max(Math.round(o.ring ?? 12), lines0.length + 8)));
  const zMin = Math.max(C.side_top[0][0], C.side_bottom[0][0], C.plan_half[0][0]);
  const zMax = Math.min(C.side_top.at(-1)[0], C.side_bottom.at(-1)[0], C.plan_half.at(-1)[0]);
  if (!(zMax - zMin > 0.2)) throw new Error('The side and top curves do not overlap along the length.');
  const inset = (zMax - zMin) * 0.004;
  const z0 = zMin + inset, z1 = zMax - inset;
  const lines = (o.lines || []).filter((l) => l.points?.length >= 2);
  const req = [...(o.extraZ || [])];
  const archR = d.wheel_radius + (o.arch_clearance ?? 0.04);
  if (o.arches !== false) for (const z of [d.front_axle_z, d.rear_axle_z]) req.push(z - archR * 1.04, z + archR * 1.04, z); // just outside the arch: a station where the cylinder grazes makes slivers
  for (const l of lines) req.push(l.points[0][0], l.points.at(-1)[0]);
  // stations a panel cut needs come on top of the ones asked for, so the shape keeps its detail
  const extra = [];
  for (const z of o.extraZ || []) if (z > z0 + 0.01 && z < z1 - 0.01 && !extra.some((q) => Math.abs(q - z) < 0.01)) extra.push(z);
  const Z = chooseStations(C, d, z0, z1, n + extra.length, req, o.spacing === 'uniform');
  const secs = Z.map((z) => sectionAt(C, d, z));
  const F = chooseFractions(secs, m);
  // per station fractions, then character lines snap one row each
  const S = secs.map(() => F.slice());
  const usedRows = new Set([0, F.length - 1]);
  const sharpRows = []; // { row, from, to } station index ranges
  const lineInfo = [];
  for (const l of lines) {
    const kind = l.view === 'top' ? 'x' : 'y';
    const lo = l.points[0][0], hi = l.points.at(-1)[0];
    const hits = secs.map((sec, i) => (sec.z >= lo - 1e-6 && sec.z <= hi + 1e-6 ? fractionFor(sec, kind, at(l.points, sec.z)) : null));
    const fs = hits.filter((f) => f != null);
    if (!fs.length) { lineInfo.push({ name: l.name, row: null, stations: 0, note: 'the line does not cross the body' }); continue; }
    const med = fs.slice().sort((a, b) => a - b)[fs.length >> 1];
    let row = -1, bd = Infinity;
    F.forEach((f, j) => { if (!usedRows.has(j) && Math.abs(f - med) < bd) { bd = Math.abs(f - med); row = j; } });
    if (row < 0) { lineInfo.push({ name: l.name, row: null, stations: 0, note: 'no free row (raise ring)' }); continue; }
    usedRows.add(row);
    let first = -1, last = -1;
    hits.forEach((f, i) => { if (f != null) { S[i][row] = f; S[i].anchor = S[i].anchor || new Set([0, F.length - 1]); S[i].anchor.add(row); if (first < 0) first = i; last = i; } });
    if (l.sharp !== false) sharpRows.push({ row, from: first, to: last });
    lineInfo.push({ name: l.name, row, stations: fs.length });
  }
  // re-spread the free rows between anchors, keep order
  S.forEach((f) => {
    const A = [...(f.anchor || new Set([0, F.length - 1]))].sort((a, b) => a - b);
    for (let k = 1; k < A.length; k++) if (f[A[k]] <= f[A[k - 1]] + 1e-4) f[A[k]] = Math.min(1, f[A[k - 1]] + 1e-3);
    for (let k = 0; k + 1 < A.length; k++) {
      const ja = A[k], jb = A[k + 1];
      for (let j = ja + 1; j < jb; j++) f[j] = f[ja] + ((F[j] - F[ja]) / (F[jb] - F[ja])) * (f[jb] - f[ja]);
    }
  });
  // on stations where lines pinned rows, the free rows between two pinned ones go where this station's outline needs them
  S.forEach((f, i) => {
    if (!f.anchor || f.anchor.size <= 2) return;
    const A = [...f.anchor].sort((a, b) => a - b);
    for (let k = 0; k + 1 < A.length; k++) {
      const ja = A[k], jb = A[k + 1], free = jb - ja - 1;
      if (free > 0) placeBetween(secs[i], f, ja, jb);
    }
  });
  // vertices
  const P = [], idx = [];
  secs.forEach((sec, i) => {
    const row = [];
    for (let j = 0; j < F.length; j++) {
      const [x, y] = pointAt(sec, S[i][j]);
      if (j === 0 || j === F.length - 1) { row.push([P.length, P.length]); P.push([0, y, sec.z]); }
      else { row.push([P.length, P.length + 1]); P.push([x, y, sec.z], [-x, y, sec.z]); }
    }
    idx.push(row);
  });
  const ring = (i) => { const r = idx[i], out = []; for (let j = 0; j < r.length; j++) out.push(r[j][0]); for (let j = r.length - 2; j >= 1; j--) out.push(r[j][1]); return out; };
  const faces = [];
  for (let i = 0; i + 1 < secs.length; i++) {
    const A = ring(i), B = ring(i + 1), R = A.length;
    for (let k = 0; k < R; k++) faces.push([A[k], A[(k + 1) % R], B[(k + 1) % R], B[k]]);
  }
  faces.push(ring(0).slice().reverse(), ring(secs.length - 1));
  let mesh = new EditMesh(P, faces);
  if (signedVolume(mesh) < 0) mesh.faces.forEach((f) => f.reverse());
  mesh.uvs = mesh.faces.map(() => null);
  // sharp edges (by position, so they survive the arch boolean)
  const sharpPos = [];
  for (const { row, from, to } of sharpRows) for (let i = from; i < to; i++) for (const sd of [0, 1]) sharpPos.push([P[idx[i][row][sd]], P[idx[i + 1][row][sd]]]);
  let arches = null;
  if (o.arches !== false) {
    const depth = o.arch_depth ?? d.wheel_width + 0.06, seg = Math.max(6, Math.round(o.arch_segments ?? 14));
    // our boolean can leave a few open edges where the cylinder grazes a body edge: clean up, and if that is not
    // enough try again with the cylinder turned a little or a hair bigger; keep the first watertight result
    let best = null;
    for (const [phase, grow] of [[0, 0], [0.37, 0], [0.71, 0.0007], [0.19, 0.0015], [0.53, -0.0008], [0.88, 0.002]]) {
      const cut = archCutters(d, archR + grow, [d.front_axle_z, d.rear_axle_z].map((z) => ({ z, x0: Math.max(0.05, at(C.plan_half, z) - depth), x1: at(C.plan_half, z) + 0.5 })), seg, phase);
      let res = booleanMesh(mesh, cut, 'subtract').mesh;
      res.mergeByDistance(2e-4);
      for (let pass = 0; pass < 3 && openEdges(res); pass++) { fixTJunctions(res); res = dropSlivers(despikeFaces(res)); }
      const open = openEdges(res);
      if (!best || open < best.open) best = { mesh: res, open };
      if (!open) break;
    }
    mesh = best.mesh;
    arches = { radius: +archR.toFixed(4), depth: +depth.toFixed(4), segments: seg };
  }
  mesh.uvs = mesh.faces.map(() => null);
  mesh.faceMat = mesh.faces.map(() => 0);
  setSharp(mesh, sharpPos);
  if (o.shading === 'smooth') { mesh.smooth = true; mesh.autoSmoothAngle = o.smooth_angle ?? 35; }
  return { mesh, info: { stations: Z.length, ring_rows: F.length, station_z: Z.map((z) => +z.toFixed(4)), lines: lineInfo, arches, sharp_edges: mesh.sharp?.length || 0, verts: mesh.vertexCount, faces: mesh.faceCount, tris: mesh.triangleCount() } };
}

function archCutters(d, r, wheels, seg, phase = 0) {
  const P = [], F = [];
  for (const { z, x0, x1 } of wheels) for (const s of [1, -1]) {
    const base = P.length;
    for (let k = 0; k < seg; k++) {
      const t = ((k + 0.5 + phase) / seg) * Math.PI * 2, y = d.wheel_radius + Math.sin(t) * r, zz = z + Math.cos(t) * r;
      P.push([s * x0, y, zz], [s * x1, y, zz]);
    }
    const own = [];
    for (let k = 0; k < seg; k++) { const a = base + 2 * k, b = base + 2 * ((k + 1) % seg); own.push([a, b, b + 1, a + 1]); }
    own.push(Array.from({ length: seg }, (_, k) => base + 2 * k).reverse(), Array.from({ length: seg }, (_, k) => base + 2 * k + 1));
    if (signedVolume({ positions: P, faces: own }) < 0) own.forEach((f) => f.reverse()); // each cylinder outward (the mirrored ones flip)
    F.push(...own);
  }
  return new EditMesh(P, F);
}

/**
 * Remove faces with no area (a vertex lying on the opposite edge, under 0.1 mm high): what leaves a boolean result with
 * open edges. A sliver goes only when that leaves each of its edges with exactly 2 faces (or none); repeated until stable.
 */
function dropSlivers(m) {
  const key = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
  const cnt = new Map();
  for (const f of m.faces) for (let i = 0; i < f.length; i++) { const k = key(f[i], f[(i + 1) % f.length]); cnt.set(k, (cnt.get(k) || 0) + 1); }
  const sliver = (fi) => {
    const f = m.faces[fi];
    let longest = 0;
    for (let i = 0; i < f.length; i++) { const p = m.positions[f[i]], q = m.positions[f[(i + 1) % f.length]]; longest = Math.max(longest, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])); }
    return !(longest > 0 && (2 * m._trueArea(fi)) / longest > 1e-4);
  };
  const cand = new Set(m.faces.map((_, i) => i).filter(sliver)), gone = new Set();
  for (let changed = true; changed;) {
    changed = false;
    for (const fi of cand) {
      const f = m.faces[fi], ks = f.map((v, i) => key(v, f[(i + 1) % f.length]));
      // every edge either closes (3 → 2), disappears (1 → 0), or the sliver was a duplicate (2 → 1 is not allowed)
      if (!ks.every((k) => cnt.get(k) === 3 || cnt.get(k) === 1)) continue;
      for (const k of ks) cnt.set(k, cnt.get(k) - 1);
      cand.delete(fi); gone.add(fi); changed = true;
    }
  }
  if (!gone.size) return m;
  const keep = m.faces.map((_, i) => i).filter((i) => !gone.has(i));
  return new EditMesh(m.positions, keep.map((fi) => m.faces[fi]), keep.map((fi) => m.uvs[fi] || null), keep.map((fi) => m.faceMat[fi] || 0));
}

/** Take out repeated corners and back-and-forth spikes (… a, b, a …) from faces; faces left with < 3 corners go. */
function despikeFaces(m) {
  let touched = false;
  const faces = [], keep = [];
  m.faces.forEach((f0, fi) => {
    let f = f0.slice();
    for (let changed = true; changed && f.length >= 3;) {
      changed = false;
      for (let i = 0; i < f.length; i++) {
        const n = f.length, a = f[i], b = f[(i + 1) % n], c = f[(i + 2) % n];
        if (a === b) { f.splice((i + 1) % n, 1); changed = true; break; }
        if (a === c) { const j = (i + 1) % n, k = (i + 2) % n; f = f.filter((_, x) => x !== j && x !== k); changed = true; break; }
      }
    }
    if (f.length !== f0.length) touched = true;
    if (f.length >= 3) { faces.push(f); keep.push(fi); }
  });
  if (!touched) return m;
  return new EditMesh(m.positions, faces, keep.map((fi) => m.uvs[fi] || null), keep.map((fi) => m.faceMat[fi] || 0));
}

/** A vertex lying on an open edge (within 0.1 mm) but not part of that face: put it into the face there. */
function fixTJunctions(m) {
  const key = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
  const cnt = new Map();
  for (const f of m.faces) for (let i = 0; i < f.length; i++) { const k = key(f[i], f[(i + 1) % f.length]); cnt.set(k, (cnt.get(k) || 0) + 1); }
  const P = m.positions, near = P.map((_, i) => i); // any vertex (there are only a few open edges to test)
  m.faces = m.faces.map((f) => {
    const out = [];
    for (let i = 0; i < f.length; i++) {
      const a = f[i], b = f[(i + 1) % f.length];
      out.push(a);
      if (cnt.get(key(a, b)) !== 1) continue;
      const A = P[a], B = P[b], d = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], L2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
      if (!L2) continue;
      const on = [];
      for (const v of near) {
        if (v === a || v === b || f.includes(v)) continue;
        const p = P[v], t = ((p[0] - A[0]) * d[0] + (p[1] - A[1]) * d[1] + (p[2] - A[2]) * d[2]) / L2;
        if (t <= 1e-6 || t >= 1 - 1e-6) continue;
        const e = Math.hypot(A[0] + d[0] * t - p[0], A[1] + d[1] * t - p[1], A[2] + d[2] * t - p[2]);
        if (e < 1e-4) on.push([t, v]);
      }
      on.sort((x, y) => x[0] - y[0]).forEach(([, v]) => out.push(v));
    }
    return out;
  });
  m.uvs = m.faces.map(() => null);
}

export function signedVolume(m) {
  let v = 0;
  for (const f of m.faces) {
    const a = m.positions[f[0]];
    for (let i = 1; i + 1 < f.length; i++) {
      const b = m.positions[f[i]], c = m.positions[f[i + 1]];
      v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
  }
  return v;
}

/** Mark sharp the mesh edges whose ends are at these position pairs (1 mm). */
export function setSharp(mesh, pairs) {
  if (!pairs.length) { mesh.sharp = null; return; }
  const key = (p) => p.map((x) => Math.round(x * 1000)).join(',');
  const at = new Map();
  mesh.positions.forEach((p, i) => at.set(key(p), i));
  const edges = new Set();
  for (const f of mesh.faces) for (let i = 0; i < f.length; i++) { const a = f[i], b = f[(i + 1) % f.length]; edges.add(a < b ? a + '_' + b : b + '_' + a); }
  const out = [];
  for (const [p, q] of pairs) {
    const a = at.get(key(p)), b = at.get(key(q));
    if (a == null || b == null || a === b) continue;
    if (edges.has(a < b ? a + '_' + b : b + '_' + a)) out.push([a, b]);
  }
  mesh.sharp = out.length ? out : null;
}

/** Open (boundary) edge count after the mesh's own faces: 0 = closed. */
export function openEdges(m) {
  const c = new Map();
  for (const f of m.faces) for (let i = 0; i < f.length; i++) { const a = f[i], b = f[(i + 1) % f.length], k = a < b ? a + '_' + b : b + '_' + a; c.set(k, (c.get(k) || 0) + 1); }
  let n = 0;
  for (const v of c.values()) if (v !== 2) n++;
  return n;
}
