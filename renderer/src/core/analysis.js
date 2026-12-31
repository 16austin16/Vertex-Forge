// Mesh analysis — finds the problems that only show up in game: open edges, T-junctions,
// non-manifold edges, flipped neighbours, degenerate faces, duplicate vertices and coplanar
// overlapping faces (z-fighting). Results carry WORLD coordinates (app space, Y-up, metres,
// unless opts.mapPoint converts them, e.g. to GTA Z-up).
//
// Exports: analyzeMesh, registerAnalysisCommands, nudgeCoplanar, recomputeNormalsRegion, snapBoundary
import { finalMesh, modsOf } from './modifiers.js';
import * as THREE from 'three';

const r6 = (x) => Math.round(x * 1e6) / 1e6;

// ───────────────────────────── helpers ─────────────────────────────

const noModifiers = (o) => { if (o.userData && modsOf(o).length) throw new Error(`${o.name} has modifiers: apply them first (Modifiers tab)`); };

/** Normalise an analysis target: a scene object (THREE.Mesh with userData.vf) or a bare EditMesh. */
function meshData(obj) {
  let em, M = null, name = null;
  if (obj?.userData?.vf?.editMesh) {
    em = finalMesh(obj);
    obj.updateMatrixWorld?.();
    M = obj.matrixWorld;
    name = obj.name;
  } else if (obj?.positions && obj?.faces) em = obj;
  else throw new Error('analyzeMesh: expected a scene object or an EditMesh');
  const n = em.positions.length;
  const P = new Float64Array(n * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const p = em.positions[i];
    if (M) { v.set(p[0], p[1], p[2]).applyMatrix4(M); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; }
    else { P[i * 3] = p[0]; P[i * 3 + 1] = p[1]; P[i * 3 + 2] = p[2]; }
  }
  return { obj, em, M, name, P, n };
}

/** Analysis layer: 'render' for normal geometry, else the FiveM helper type (collision, room, portal, entity, lod). */
export function layerOf(o) {
  const p = o?.userData?.vf?.props;
  const t = p?.analysisLayer || p?.fivem?.type;
  return t && t !== 'drawable' ? t : 'render';
}

const pt = (P, i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];

/** Newell normal + centroid + area of a face from world positions. */
function faceGeom(P, f) {
  let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < f.length; i++) {
    const a = f[i] * 3, b = f[(i + 1) % f.length] * 3;
    nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
    ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
    nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
    cx += P[a]; cy += P[a + 1]; cz += P[a + 2];
  }
  const l = Math.hypot(nx, ny, nz);
  const k = f.length || 1;
  return { n: l > 1e-15 ? [nx / l, ny / l, nz / l] : [0, 0, 0], area: l / 2, c: [cx / k, cy / k, cz / k] };
}

/** Undirected edge map: key -> list of [faceIndex, forward(bool: a<b traversed a->b)]. */
function buildEdges(em) {
  const N = em.positions.length + 1;
  const map = new Map();
  em.faces.forEach((f, fi) => {
    for (let i = 0; i < f.length; i++) {
      const a = f[i], b = f[(i + 1) % f.length];
      if (a === b) continue;
      const lo = a < b ? a : b, hi = a < b ? b : a;
      const k = lo * N + hi;
      let e = map.get(k);
      if (!e) { e = { a: lo, b: hi, uses: [] }; map.set(k, e); }
      e.uses.push([fi, a === lo]);
    }
  });
  return map;
}

/** Uniform-grid spatial hash for points. */
class PointHash {
  constructor(cell) { this.cell = cell; this.inv = 1 / cell; this.map = new Map(); }
  key(ix, iy, iz) { return ix + ',' + iy + ',' + iz; }
  add(id, x, y, z) {
    const k = this.key(Math.floor(x * this.inv), Math.floor(y * this.inv), Math.floor(z * this.inv));
    let c = this.map.get(k); if (!c) { c = []; this.map.set(k, c); } c.push(id);
  }
  /** Call fn(id) for every point in the 27 cells around (x,y,z). */
  near(x, y, z, fn) {
    const ix = Math.floor(x * this.inv), iy = Math.floor(y * this.inv), iz = Math.floor(z * this.inv);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const c = this.map.get(this.key(ix + dx, iy + dy, iz + dz));
      if (c) for (const id of c) fn(id);
    }
  }
}

/** Squared distance from point p to segment ab; also returns parameter t. */
function segDist2(px, py, pz, ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const l2 = dx * dx + dy * dy + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = ax + dx * t - px, qy = ay + dy * t - py, qz = az + dz * t - pz;
  return { d2: qx * qx + qy * qy + qz * qz, t };
}

/** Walk sample points along segment a-b every `step` and call fn(x,y,z). */
function walkSegment(ax, ay, az, bx, by, bz, step, fn) {
  const L = Math.hypot(bx - ax, by - ay, bz - az);
  const n = Math.max(1, Math.ceil(L / step));
  for (let i = 0; i <= n; i++) { const t = i / n; fn(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t); }
}

// 2D convex clipping (Sutherland–Hodgman) of polygon `poly` by CCW convex polygon `clip`.
function clipPoly(poly, clip) {
  let out = poly;
  for (let i = 0; i < clip.length && out.length; i++) {
    const [ax, ay] = clip[i], [bx, by] = clip[(i + 1) % clip.length];
    const inside = (p) => (bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax) >= -1e-12;
    const inp = out; out = [];
    for (let j = 0; j < inp.length; j++) {
      const P = inp[j], Q = inp[(j + 1) % inp.length];
      const pi = inside(P), qi = inside(Q);
      if (pi) out.push(P);
      if (pi !== qi) {
        const ex = bx - ax, ey = by - ay;
        const dp = ex * (P[1] - ay) - ey * (P[0] - ax), dq = ex * (Q[1] - ay) - ey * (Q[0] - ax);
        const t = dp / (dp - dq);
        out.push([P[0] + (Q[0] - P[0]) * t, P[1] + (Q[1] - P[1]) * t]);
      }
    }
  }
  return out;
}
function polyAreaCentroid(poly) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
    const cr = x0 * y1 - x1 * y0;
    a += cr; cx += (x0 + x1) * cr; cy += (y0 + y1) * cr;
  }
  a /= 2;
  if (Math.abs(a) < 1e-14) return { area: 0, cx: 0, cy: 0 };
  return { area: Math.abs(a), cx: cx / (6 * a), cy: cy / (6 * a) };
}
const ccw2 = (t) => ((t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0]) < 0 ? [t[0], t[2], t[1]] : t);

/** Boundary (open) edges and their vertices of a mesh, in world coords. */
function boundaryOf(md, edges) {
  const bEdges = [], bVerts = new Set();
  for (const e of edges.values()) if (e.uses.length === 1) { bEdges.push(e); bVerts.add(e.a); bVerts.add(e.b); }
  return { bEdges, bVerts };
}

function bboxOf(P, n) {
  const b = new THREE.Box3();
  for (let i = 0; i < n; i++) b.expandByPoint(new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]));
  return b;
}

// ───────────────────────────── analyzeMesh ─────────────────────────────

/**
 * Analyse an object's mesh.
 * @param {THREE.Mesh|EditMesh} obj
 * @param {Object} [opts]
 * @param {number} [opts.weldDistance=0.0001]       duplicate-vertex distance
 * @param {number} [opts.tjunctionTolerance=0.001]  vertex-to-edge distance for T-junctions
 * @param {number} [opts.coplanarTolerance=0.002]   max plane separation for z-fighting
 * @param {number} [opts.coplanarAngle=1]           max angle between normals (deg)
 * @param {number} [opts.minOverlapArea=0.0001]     m²
 * @param {boolean} [opts.includeOpposite=false]    also report back-to-back coplanar faces
 * @param {number} [opts.maxResults=200]            per category
 * @param {Array} [opts.others]                     other scene objects to test against (coplanar + T-junctions)
 * @param {Function} [opts.mapPoint]                world app point [x,y,z] -> output coords
 * @param {string[]} [opts.checks]                  subset of: open_edges, non_manifold, t_junctions, flipped, degenerate, duplicates, coplanar
 */
export function analyzeMesh(obj, opts = {}) {
  const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
  const weld = opts.weldDistance ?? 1e-4;
  const tjTol = opts.tjunctionTolerance ?? 1e-3;
  const cpTol = opts.coplanarTolerance ?? 0.002;
  const cosAng = Math.cos(THREE.MathUtils.degToRad(opts.coplanarAngle ?? 1));
  const minArea = opts.minOverlapArea ?? 1e-4, tiny = Math.min(1e-8, minArea / 10);
  const maxR = opts.maxResults ?? 200;
  const map = opts.mapPoint || ((p) => p);
  const out = (p) => map(p).map(r6);
  const want = new Set(opts.checks || ['open_edges', 'non_manifold', 't_junctions', 'flipped', 'degenerate', 'duplicates', 'coplanar']);

  const md = meshData(obj);
  const { em, P } = md;
  const edges = buildEdges(em);
  const counts = {}; const res = {};
  const push = (cat, item) => { counts[cat] = (counts[cat] || 0) + 1; if (!res[cat]) res[cat] = []; if (res[cat].length < maxR) res[cat].push(item); };

  // ----- edges: open / non-manifold / flipped -----
  for (const e of edges.values()) {
    const u = e.uses.length;
    const mid = () => out([(P[e.a * 3] + P[e.b * 3]) / 2, (P[e.a * 3 + 1] + P[e.b * 3 + 1]) / 2, (P[e.a * 3 + 2] + P[e.b * 3 + 2]) / 2]);
    if (u === 1 && want.has('open_edges')) push('open_edges', { a: out(pt(P, e.a)), b: out(pt(P, e.b)), verts: [e.a, e.b], face: e.uses[0][0] });
    else if (u > 2 && want.has('non_manifold')) push('non_manifold_edges', { a: out(pt(P, e.a)), b: out(pt(P, e.b)), verts: [e.a, e.b], faces: e.uses.map((x) => x[0]) });
    else if (u === 2 && want.has('flipped') && e.uses[0][1] === e.uses[1][1]) push('flipped', { point: mid(), a: out(pt(P, e.a)), b: out(pt(P, e.b)), faces: [e.uses[0][0], e.uses[1][0]] });
  }

  // ----- face geometry, degenerate -----
  const FG = em.faces.map((f) => faceGeom(P, f));
  if (want.has('degenerate')) {
    em.faces.forEach((f, fi) => {
      const uniq = new Set(f).size;
      let reason = null;
      if (f.length < 3 || uniq < 3) reason = 'repeated vertex';
      else if (FG[fi].area < 1e-8) reason = 'zero area';
      else {
        // sliver: shortest edge (or collapsed edge) much smaller than the weld distance
        for (let i = 0; i < f.length; i++) {
          const a = f[i], b = f[(i + 1) % f.length];
          if (Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]) < weld) { reason = 'collapsed edge'; break; }
        }
      }
      if (reason) push('degenerate', { face: fi, center: out(FG[fi].c), area: r6(FG[fi].area), reason });
    });
  }

  // ----- duplicate vertices -----
  if (want.has('duplicates') && md.n) {
    const h = new PointHash(Math.max(weld, 1e-7));
    const w2 = weld * weld;
    for (let i = 0; i < md.n; i++) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
      h.near(x, y, z, (j) => {
        const d2 = (P[j * 3] - x) ** 2 + (P[j * 3 + 1] - y) ** 2 + (P[j * 3 + 2] - z) ** 2;
        if (d2 <= w2) push('duplicate_vertices', { point: out([x, y, z]), verts: [j, i], distance: r6(Math.sqrt(d2)) });
      });
      h.add(i, x, y, z);
    }
  }

  // ----- other objects (against scene) -----
  const tBox = bboxOf(P, md.n).expandByScalar(Math.max(cpTol, tjTol) * 2);
  // only compare against objects on the same "layer" (render geometry vs collision / FiveM helpers / LODs),
  // so e.g. a collision copy doesn't report z-fighting with the drawable it was made from
  const layer = layerOf(obj);
  const others = (opts.others || []).filter((o) => o !== obj && o?.userData?.vf?.editMesh && (opts.anyLayer || layerOf(o) === layer)).map((o) => {
    const bb = new THREE.Box3().setFromObject(o);
    return bb.intersectsBox(tBox) ? meshData(o) : null;
  }).filter(Boolean);

  // ----- T-junctions (vertex lying on the interior of a boundary edge) -----
  if (want.has('t_junctions')) {
    // sources: [mesh index 0 = target, 1.. = others]
    const meshes = [md, ...others];
    const B = meshes.map((m, i) => boundaryOf(m, i === 0 ? edges : buildEdges(m.em)));
    let totalLen = 0, nE = 0;
    B.forEach((b, mi) => b.bEdges.forEach((e) => { const Pm = meshes[mi].P; totalLen += Math.hypot(Pm[e.a * 3] - Pm[e.b * 3], Pm[e.a * 3 + 1] - Pm[e.b * 3 + 1], Pm[e.a * 3 + 2] - Pm[e.b * 3 + 2]); nE++; }));
    if (nE) {
      const cell = Math.max(totalLen / nE, tjTol * 4, 1e-4);
      const h = new PointHash(cell);
      const vids = []; // [meshIndex, vert]
      B.forEach((b, mi) => {
        const Pm = meshes[mi].P;
        for (const v of b.bVerts) {
          if (mi > 0 && !tBox.containsPoint(new THREE.Vector3(Pm[v * 3], Pm[v * 3 + 1], Pm[v * 3 + 2]))) continue;
          h.add(vids.length, Pm[v * 3], Pm[v * 3 + 1], Pm[v * 3 + 2]); vids.push([mi, v]);
        }
      });
      const stamp = new Int32Array(vids.length).fill(-1);
      const tol2 = tjTol * tjTol;
      let stampId = 0;
      B.forEach((b, mi) => {
        const Pm = meshes[mi].P;
        for (const e of b.bEdges) {
          stampId++;
          const ax = Pm[e.a * 3], ay = Pm[e.a * 3 + 1], az = Pm[e.a * 3 + 2], bx = Pm[e.b * 3], by = Pm[e.b * 3 + 1], bz = Pm[e.b * 3 + 2];
          if (mi > 0 && !new THREE.Box3().setFromPoints([new THREE.Vector3(ax, ay, az), new THREE.Vector3(bx, by, bz)]).intersectsBox(tBox)) continue;
          walkSegment(ax, ay, az, bx, by, bz, cell, (x, y, z) => h.near(x, y, z, (id) => {
            if (stamp[id] === stampId) return;
            stamp[id] = stampId;
            const [vm, v] = vids[id];
            if (vm === 0 && mi === 0 && (v === e.a || v === e.b)) return;
            if (vm !== 0 && mi !== 0) return; // only report issues involving the target
            const Pv = meshes[vm].P;
            const px = Pv[v * 3], py = Pv[v * 3 + 1], pz = Pv[v * 3 + 2];
            if ((px - ax) ** 2 + (py - ay) ** 2 + (pz - az) ** 2 <= tol2) return;
            if ((px - bx) ** 2 + (py - by) ** 2 + (pz - bz) ** 2 <= tol2) return;
            const { d2, t } = segDist2(px, py, pz, ax, ay, az, bx, by, bz);
            if (d2 <= tol2 && t > 0 && t < 1) {
              const item = { point: out([px, py, pz]), vertex: v, edge: [e.a, e.b], edge_points: [out([ax, ay, az]), out([bx, by, bz])], distance: r6(Math.sqrt(d2)) };
              if (vm !== 0) item.vertex_object = meshes[vm].name;
              if (mi !== 0) item.edge_object = meshes[mi].name;
              push('t_junctions', item);
            }
          }));
        }
      });
    }
  }

  // ----- coplanar overlapping faces (z-fighting) -----
  if (want.has('coplanar')) {
    const items = []; // { m (mesh index), fi, g }
    const meshes = [md, ...others];
    meshes.forEach((m, mi) => {
      const fg = mi === 0 ? FG : null;
      m.em.faces.forEach((f, fi) => {
        if (f.length < 3) return;
        const g = fg ? fg[fi] : faceGeom(m.P, f);
        if (g.area < tiny) return;
        const box = new THREE.Box3();
        for (const v of f) box.expandByPoint(new THREE.Vector3(m.P[v * 3], m.P[v * 3 + 1], m.P[v * 3 + 2]));
        if (mi > 0 && !box.intersectsBox(tBox)) return;
        items.push({ mi, fi, g, box });
      });
    });
    // reference point keeps plane offsets small (GTA coordinates can be in the thousands)
    const ref = tBox.getCenter(new THREE.Vector3());
    const B = Math.max(cpTol * 2, 0.05);
    const buckets = new Map();
    const add = (k, idx) => { let b = buckets.get(k); if (!b) { b = []; buckets.set(k, b); } b.push(idx); };
    items.forEach((it, idx) => {
      const n = it.g.n;
      const abs = n.map(Math.abs);
      const order = [0, 1, 2].sort((a, b) => abs[b] - abs[a]);
      const axes = [order[0]];
      if (abs[order[1]] > abs[order[0]] - 0.03) axes.push(order[1]);
      for (const ax of axes) {
        const s = n[ax] < 0 ? -1 : 1;
        const d = s * (n[0] * (it.g.c[0] - ref.x) + n[1] * (it.g.c[1] - ref.y) + n[2] * (it.g.c[2] - ref.z));
        const b = Math.floor(d / B);
        add(ax + ':' + b, idx);
        if (d - b * B < cpTol) add(ax + ':' + (b - 1), idx);
        if ((b + 1) * B - d < cpTol) add(ax + ':' + (b + 1), idx);
      }
    });
    const seen = new Set();
    const NI = items.length + 1;
    const triCache = new Map();
    const tris3 = (it) => {
      const k = it.mi * 1e9 + it.fi;
      let t = triCache.get(k);
      if (!t) {
        const m = meshes[it.mi], f = m.em.faces[it.fi];
        t = m.em.triangulateCorners(it.fi).map((c) => c.map((ci) => pt(m.P, f[ci])));
        triCache.set(k, t);
      }
      return t;
    };
    const XYZ = ['x', 'y', 'z'];
    // boxes are raw (unexpanded): along the bucket's dominant axis allow cpTol, in-plane they must truly overlap
    const boxesOverlap = (A, Bx, ax) => {
      for (let k = 0; k < 3; k++) {
        const c = XYZ[k];
        const ov = Math.min(A.box.max[c], Bx.box.max[c]) - Math.max(A.box.min[c], Bx.box.min[c]);
        if (k === ax ? ov < -cpTol : ov <= 1e-6) {
          // a face lying (almost) flat in this axis has zero extent: allow touching
          const flat = (A.box.max[c] - A.box.min[c] < 1e-6) || (Bx.box.max[c] - Bx.box.min[c] < 1e-6);
          if (!(flat && ov > -cpTol)) return false;
        }
      }
      return true;
    };
    const testPair = (idx, jdx, ax) => {
      const A = items[idx], Bf = items[jdx];
      if (A.mi !== 0 && Bf.mi !== 0) return;
      if (A.mi === Bf.mi && A.fi === Bf.fi) return;
      if (!boxesOverlap(A, Bf, ax)) return;
      const pk = Math.min(idx, jdx) * NI + Math.max(idx, jdx);
      if (seen.has(pk)) return;
      seen.add(pk);
      const dot = A.g.n[0] * Bf.g.n[0] + A.g.n[1] * Bf.g.n[1] + A.g.n[2] * Bf.g.n[2];
      if (Math.abs(dot) < cosAng) return;
      if (dot < 0 && !opts.includeOpposite) return;
      // quick plane-distance reject
      const nA = A.g.n, nB = Bf.g.n;
      const dA = nA[0] * A.g.c[0] + nA[1] * A.g.c[1] + nA[2] * A.g.c[2];
      const sepQuick = Math.abs(nA[0] * Bf.g.c[0] + nA[1] * Bf.g.c[1] + nA[2] * Bf.g.c[2] - dA);
      const ext = Math.max(Bf.box.max.x - Bf.box.min.x, Bf.box.max.y - Bf.box.min.y, Bf.box.max.z - Bf.box.min.z);
      if (sepQuick > cpTol + ext * Math.sqrt(Math.max(0, 1 - dot * dot)) + 1e-9) return;
      const ov = overlap(A, Bf, tris3(A), tris3(Bf));
      if (ov.area < minArea) return;
      const sep = Math.abs(nB[0] * ov.c[0] + nB[1] * ov.c[1] + nB[2] * ov.c[2] - (nB[0] * Bf.g.c[0] + nB[1] * Bf.g.c[1] + nB[2] * Bf.g.c[2]));
      if (sep > cpTol) return;
      const first = A.mi === 0 ? A : Bf, second = first === A ? Bf : A;
      const item = { faces: [first.fi, second.fi], center: out(ov.c), overlap_area: r6(ov.area), separation: r6(sep), facing: dot > 0 ? 'same' : 'opposite', normal: out0(map, first.g.n) };
      item.areas = [r6(first.g.area), r6(second.g.area)];
      if (second.mi !== 0) item.other_object = meshes[second.mi].name;
      push('coplanar', item);
    };
    for (const [key, list] of buckets) {
      if (list.length < 2) continue;
      const ax = +key.split(':')[0];
      const ua = XYZ[(ax + 1) % 3], va = XYZ[(ax + 2) % 3];
      if (list.length < 24) {
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) testPair(list[i], list[j], ax);
        continue;
      }
      // 2D grid over the two in-plane axes; cell = ~2x median face extent
      const ext = list.map((i) => Math.max(items[i].box.max[ua] - items[i].box.min[ua], items[i].box.max[va] - items[i].box.min[va])).sort((a, b) => a - b);
      const cell = Math.max(ext[ext.length >> 1] * 2, cpTol * 4, 1e-3);
      const inv = 1 / cell;
      const grid = new Map(), big = [];
      for (const idx of list) {
        const b = items[idx].box;
        const x0 = Math.floor(b.min[ua] * inv), x1 = Math.floor(b.max[ua] * inv), y0 = Math.floor(b.min[va] * inv), y1 = Math.floor(b.max[va] * inv);
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) { big.push(idx); continue; }
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
          const k = x + ',' + y; let c = grid.get(k); if (!c) { c = []; grid.set(k, c); } c.push(idx);
        }
      }
      for (const c of grid.values()) for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) testPair(c[i], c[j], ax);
      for (const b of big) for (const idx of list) if (idx !== b) testPair(b, idx, ax);
    }
  }

  const keys = ['open_edges', 'non_manifold_edges', 't_junctions', 'flipped', 'degenerate', 'duplicate_vertices', 'coplanar'];
  const summary = {};
  for (const k of keys) summary[k] = counts[k] || 0;
  const result = {
    object: md.name, verts: md.n, faces: em.faces.length, tris: em.triangleCount(),
    counts: summary, ok: Object.values(summary).every((c) => c === 0),
    closed: summary.open_edges === 0 && summary.non_manifold_edges === 0,
  };
  for (const k of keys) if (res[k]) result[k] = res[k];
  result.truncated = keys.some((k) => (counts[k] || 0) > maxR);
  result.others_checked = others.map((m) => m.name);
  result.ms = Math.round((typeof performance !== 'undefined' ? performance : Date).now() - t0);
  return result;
}

// map a direction: mapPoint of origin-relative vector (works for linear maps like app->gta)
function out0(map, n) {
  const a = map([n[0], n[1], n[2]]), o = map([0, 0, 0]);
  return [a[0] - o[0], a[1] - o[1], a[2] - o[2]].map(r6);
}

/** Overlap area (and centroid in world coords, on A's plane) of two near-coplanar faces. */
function overlap(A, B, trisA, trisB) {
  const n = new THREE.Vector3(...A.g.n);
  const u = new THREE.Vector3();
  if (Math.abs(n.x) < 0.9) u.set(1, 0, 0).cross(n).normalize(); else u.set(0, 1, 0).cross(n).normalize();
  const v = new THREE.Vector3().crossVectors(n, u);
  const o = A.g.c;
  const to2 = (p) => { const dx = p[0] - o[0], dy = p[1] - o[1], dz = p[2] - o[2]; return [dx * u.x + dy * u.y + dz * u.z, dx * v.x + dy * v.y + dz * v.z]; };
  const tA = trisA.map((t) => ccw2(t.map(to2)));
  const tB = trisB.map((t) => ccw2(t.map(to2)));
  let area = 0, cx = 0, cy = 0;
  for (const a of tA) for (const b of tB) {
    const poly = clipPoly(b, a);
    if (poly.length < 3) continue;
    const r = polyAreaCentroid(poly);
    area += r.area; cx += r.cx * r.area; cy += r.cy * r.area;
  }
  if (area <= 0) return { area: 0, c: o };
  cx /= area; cy /= area;
  return { area, c: [o[0] + u.x * cx + v.x * cy, o[1] + u.y * cx + v.y * cy, o[2] + u.z * cx + v.z * cy] };
}

// ───────────────────────────── fixes ─────────────────────────────

/** Connected components (by shared vertices) -> Int32Array face -> island id. */
function islands(em) {
  const parent = new Int32Array(em.positions.length).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (const f of em.faces) for (let i = 1; i < f.length; i++) { const a = find(f[0]), b = find(f[i]); if (a !== b) parent[a] = b; }
  return em.faces.map((f) => (f.length ? find(f[0]) : -1));
}

function worldDirToLocal(obj, d) {
  if (!obj?.matrixWorld) return d;
  obj.updateMatrixWorld();
  const inv = obj.matrixWorld.clone().invert();
  const a = new THREE.Vector3(0, 0, 0).applyMatrix4(inv);
  const b = new THREE.Vector3(...d).applyMatrix4(inv);
  return [b.x - a.x, b.y - a.y, b.z - a.z];
}

/**
 * Push this object's z-fighting faces apart. For each coplanar pair, the smaller face moves out along its
 * normal (in front); when the smaller face belongs to another object, this object's face moves back.
 * mode 'auto' moves a whole loose part (island) when it's a separate piece (trim/decal), otherwise only the face.
 * @returns {{moved_faces:number, moved_verts:number, pairs:number}}
 */
export function nudgeCoplanar(app, obj, distance = 0.002, opts = {}) {
  obj = app?.sm?.resolve ? app.sm.resolve(obj) : obj;
  if (!obj) throw new Error('nudgeCoplanar: object not found');
  noModifiers(obj);
  const others = opts.againstScene === false ? [] : (opts.others || app?.sm?.objects?.filter((o) => o.visible && o !== obj) || []);
  const an = analyzeMesh(obj, { checks: ['coplanar'], others, maxResults: Infinity, coplanarTolerance: opts.tolerance ?? Math.max(0.002, distance), includeOpposite: true });
  const em = obj.userData?.vf?.editMesh || obj;
  const isl = opts.mode === 'faces' ? null : islands(em);
  const md = meshData(obj);
  const FG = em.faces.map((f) => faceGeom(md.P, f));
  const moves = new Map(); // vertex -> Map(dirKey -> [dx,dy,dz] world)
  const movedFaces = new Set();
  const addMove = (fi, sign, wholeIsland) => {
    const n = FG[fi].n;
    const d = [n[0] * distance * sign, n[1] * distance * sign, n[2] * distance * sign];
    const key = n.map((x) => Math.round(x * 1000)).join(',') + ':' + sign;
    const vs = new Set();
    if (wholeIsland) em.faces.forEach((f, j) => { if (isl[j] === isl[fi]) f.forEach((v) => vs.add(v)); });
    else em.faces[fi].forEach((v) => vs.add(v));
    for (const v of vs) { let m = moves.get(v); if (!m) { m = new Map(); moves.set(v, m); } m.set(wholeIsland ? 'island' + isl[fi] + key : key, d); }
    movedFaces.add(fi);
  };
  const islandMoved = new Set();
  for (const c of an.coplanar || []) {
    const [fa, fb] = c.faces;
    const [areaA, areaB] = c.areas;
    if (c.facing === 'opposite') { addMove(fa, 1, false); continue; }
    if (c.other_object) {
      if (areaA <= areaB) {
        const whole = isl && opts.mode !== 'faces';
        if (whole && islandMoved.has(isl[fa])) continue;
        if (whole) islandMoved.add(isl[fa]);
        addMove(fa, 1, whole);
      } else addMove(fa, -1, false);
    } else {
      const small = areaA <= areaB ? fa : fb, big = small === fa ? fb : fa;
      const whole = isl && opts.mode !== 'faces' && isl[small] !== isl[big];
      if (whole && islandMoved.has(isl[small])) continue;
      if (whole) islandMoved.add(isl[small]);
      addMove(small, 1, whole);
    }
  }
  for (const [v, m] of moves) {
    const d = [0, 0, 0];
    for (const x of m.values()) { d[0] += x[0]; d[1] += x[1]; d[2] += x[2]; }
    const l = worldDirToLocal(obj, d);
    const p = em.positions[v];
    p[0] += l[0]; p[1] += l[1]; p[2] += l[2];
  }
  if (moves.size && app?.sm) app.sm.updateGeometry(obj);
  return { pairs: (an.coplanar || []).length, moved_faces: movedFaces.size, moved_verts: moves.size };
}

/**
 * Re-weld and re-orient a region of a mesh (fixes dark spots from split/flipped normals on edited terrain).
 * Region: { center:[x,y,z] world (app), radius } or { faces:[...] } or nothing (whole mesh).
 * @returns {{welded:number, flipped:number, region_verts:number}}
 */
export function recomputeNormalsRegion(app, obj, region = {}) {
  obj = app?.sm?.resolve ? app.sm.resolve(obj) : obj;
  if (!obj) throw new Error('recomputeNormalsRegion: object not found');
  noModifiers(obj);
  const em = obj.userData?.vf?.editMesh || obj;
  const weld = region.weld ?? 1e-3;
  let verts = null;
  if (region.faces?.length) { verts = new Set(); for (const fi of region.faces) em.faces[fi]?.forEach((v) => verts.add(v)); }
  else if (region.center) {
    const md = meshData(obj);
    const r2 = (region.radius ?? 5) ** 2, c = region.center;
    verts = new Set();
    for (let i = 0; i < md.n; i++) if ((md.P[i * 3] - c[0]) ** 2 + (md.P[i * 3 + 1] - c[1]) ** 2 + (md.P[i * 3 + 2] - c[2]) ** 2 <= r2) verts.add(i);
  }
  const regionVerts = verts ? verts.size : em.positions.length;
  // remember region by position (indices change after welding)
  const keyOf = (p) => p.map((x) => Math.round(x / weld)).join(',');
  const regionKeys = verts ? new Set([...verts].map((v) => keyOf(em.positions[v]))) : null;
  const welded = em.mergeByDistance(weld, verts);
  const inRegion = (v) => !regionKeys || regionKeys.has(keyOf(em.positions[v]));
  // fix winding: flip faces that disagree with most of their neighbours
  let flipped = 0;
  for (let pass = 0; pass < 6; pass++) {
    const edges = buildEdges(em);
    const score = new Map();
    for (const e of edges.values()) {
      if (e.uses.length !== 2) continue;
      const [[f1, d1], [f2, d2]] = e.uses;
      const bad = d1 === d2 ? 1 : -1;
      score.set(f1, (score.get(f1) || 0) + bad); score.set(f2, (score.get(f2) || 0) + bad);
    }
    // greedy: worst faces first, never flip two neighbours in the same pass (avoids oscillation)
    let n = 0;
    const touched = new Set();
    const cand = [...score].filter(([fi, s]) => s > 0 && em.faces[fi].every(inRegion)).sort((x, y) => y[1] - x[1]);
    for (const [fi] of cand) {
      if (em.faces[fi].some((v) => touched.has(v))) continue;
      em._flipFace(fi); n++;
      em.faces[fi].forEach((v) => touched.add(v));
    }
    flipped += n;
    if (!n) break;
  }
  if (app?.sm) app.sm.updateGeometry(obj);
  return { welded, flipped, region_verts: regionVerts };
}

/**
 * Close seams against neighbouring meshes: snap this object's boundary vertices onto the neighbours' boundary
 * vertices (within maxDistance), split this object's boundary edges where a neighbour boundary vertex lies on
 * them (removes T-junctions on this side), and project leftover boundary vertices onto the nearest neighbour
 * boundary edge.
 */
export function snapBoundary(app, obj, opts = {}) {
  obj = app?.sm?.resolve ? app.sm.resolve(obj) : obj;
  if (!obj) throw new Error('snapBoundary: object not found');
  noModifiers(obj);
  const maxD = opts.maxDistance ?? 0.05;
  const em = obj.userData.vf.editMesh;
  obj.updateMatrixWorld();
  const tBox = new THREE.Box3().setFromObject(obj).expandByScalar(maxD * 2);
  const others = (opts.others || app.sm.objects.filter((o) => o.visible && o !== obj))
    .filter((o) => o !== obj && o.userData?.vf?.editMesh && layerOf(o) === layerOf(obj) && new THREE.Box3().setFromObject(o).intersectsBox(tBox)).map(meshData);
  // neighbour boundary verts & edges (world)
  const nv = [], ne = [];
  for (const m of others) {
    const { bEdges, bVerts } = boundaryOf(m, buildEdges(m.em));
    for (const v of bVerts) nv.push(pt(m.P, v));
    for (const e of bEdges) ne.push([pt(m.P, e.a), pt(m.P, e.b)]);
  }
  if (!nv.length) return { snapped_to_vertex: 0, split_edges: 0, projected_to_edge: 0, neighbours: [] };
  const cell = Math.max(maxD * 2, 1e-3);
  const vh = new PointHash(cell);
  nv.forEach((p, i) => vh.add(i, ...p));
  const inv = obj.matrixWorld.clone().invert();
  const toLocal = (p) => new THREE.Vector3(...p).applyMatrix4(inv).toArray();
  const md = meshData(obj);
  const { bVerts } = boundaryOf(md, buildEdges(em));
  const max2 = maxD * maxD;
  let snapped = 0;
  const done = new Set();
  for (const v of bVerts) {
    const p = pt(md.P, v);
    let best = -1, bd = max2;
    vh.near(...p, (i) => { const q = nv[i]; const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2; if (d <= bd) { bd = d; best = i; } });
    if (best >= 0) { if (bd > 1e-14) { em.positions[v] = toLocal(nv[best]); snapped++; } done.add(v); }
  }
  // split our boundary edges at neighbour vertices lying on them
  const md2 = meshData(obj);
  const edges2 = buildEdges(em);
  let split = 0;
  const tol = opts.edgeTolerance ?? Math.min(maxD, 0.01);
  for (const e of edges2.values()) {
    if (e.uses.length !== 1) continue;
    const a = pt(md2.P, e.a), b = pt(md2.P, e.b);
    const hits = [];
    const seenI = new Set();
    walkSegment(...a, ...b, cell, (x, y, z) => vh.near(x, y, z, (i) => {
      if (seenI.has(i)) return; seenI.add(i);
      const q = nv[i];
      const { d2, t } = segDist2(...q, ...a, ...b);
      if (d2 <= tol * tol && t > 1e-6 && t < 1 - 1e-6 && Math.hypot(q[0] - a[0], q[1] - a[1], q[2] - a[2]) > tol && Math.hypot(q[0] - b[0], q[1] - b[1], q[2] - b[2]) > tol) hits.push({ t, q });
    }));
    if (!hits.length) continue;
    hits.sort((x, y) => x.t - y.t);
    const [fi, fwd] = e.uses[0];
    const f = em.faces[fi];
    const from = fwd ? e.a : e.b, to = fwd ? e.b : e.a;
    const at = f.findIndex((vv, i) => vv === from && f[(i + 1) % f.length] === to);
    if (at < 0) continue;
    const ordered = fwd ? hits : hits.slice().reverse();
    const ids = ordered.map((h) => { em.positions.push(toLocal(h.q)); return em.positions.length - 1; });
    f.splice(at + 1, 0, ...ids);
    if (em.uvs[fi]) em.uvs[fi] = null;
    split += ids.length;
  }
  // project leftover boundary verts onto nearest neighbour edge
  let projected = 0;
  if (opts.projectToEdges !== false) {
    const md3 = meshData(obj);
    for (const v of bVerts) {
      if (done.has(v)) continue;
      const p = pt(md3.P, v);
      let best = null, bd = max2;
      for (const [a, b] of ne) {
        const { d2, t } = segDist2(...p, ...a, ...b);
        if (d2 < bd) { bd = d2; best = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
      }
      if (best && bd > 1e-14) { em.positions[v] = toLocal(best); projected++; }
    }
  }
  app.sm.updateGeometry(obj);
  return { snapped_to_vertex: snapped, split_edges: split, projected_to_edge: projected, neighbours: others.map((m) => m.name) };
}

// ───────────────────────────── commands ─────────────────────────────

export function registerAnalysisCommands(app) {
  const need = (ref) => { const o = app.sm.resolve(ref); if (!o) throw new Error(`Object not found: ${ref}`); return o; };
  const R = (c) => app.commands.register(c);
  R({
    name: 'check_mesh',
    description: 'Mesh problems with WORLD coordinates (Y-up): open/boundary edges, non-manifold edges, T-junctions, flipped neighbours (inconsistent winding), degenerate faces, duplicate vertices and coplanar overlapping faces (z-fighting, also between parts inside the one object). against_scene also tests coplanar overlaps / T-junctions against other visible objects.',
    params: { object: 'string', coplanar_tolerance: 'number? (m, default 0.002)', max_results: 'number? per category (default 200; 0 = counts only)', against_scene: 'bool?', min_overlap_area: 'number? m²: smallest coplanar overlap to report (default 0.0001 = 1 cm²; 0.000001 = 1 mm² for small parts such as engines)', weld_distance: 'number? (default 0.0001)', tjunction_tolerance: 'number? (default 0.001)', include_opposite: 'bool? report back-to-back coplanar faces', checks: 'string[]? subset of open_edges|non_manifold|t_junctions|flipped|degenerate|duplicates|coplanar' },
    run: (a, p) => {
      const o = need(p.object);
      return analyzeMesh(o, {
        coplanarTolerance: p.coplanar_tolerance, maxResults: p.max_results, weldDistance: p.weld_distance, tjunctionTolerance: p.tjunction_tolerance,
        includeOpposite: p.include_opposite, checks: p.checks, minOverlapArea: p.min_overlap_area,
        others: p.against_scene ? a.sm.objects.filter((x) => x.visible && x !== o) : [],
      });
    },
  });
  R({
    name: 'nudge_coplanar',
    description: 'Fix z-fighting on an object: the smaller face of each coplanar pair moves out along its normal by distance (default 0.002 m); separate loose parts (trims/decals) move as a whole. mode: auto|faces.',
    params: { object: 'string', distance: 'number?', against_scene: 'bool? (default true)', mode: 'string?' },
    run: (a, p) => { const r = nudgeCoplanar(a, need(p.object), p.distance ?? 0.002, { againstScene: p.against_scene !== false, mode: p.mode }); a.commit('Nudge coplanar'); return r; },
  });
  R({
    name: 'recompute_normals_region',
    description: 'Re-weld vertices and make face winding consistent in a region (center [x,y,z] world Y-up + radius, or faces[]), or the whole mesh.',
    params: { object: 'string', center: '[x,y,z]?', radius: 'number?', faces: 'int[]?', weld: 'number? (default 0.001)' },
    run: (a, p) => { const r = recomputeNormalsRegion(a, need(p.object), p); a.commit('Recompute normals'); return r; },
  });
  R({
    name: 'snap_boundary',
    description: 'Close seams: snap the object\'s open-edge vertices to neighbouring meshes\' open-edge vertices within max_distance, split edges at neighbour vertices (removes T-junctions) and project leftovers onto neighbour edges.',
    params: { object: 'string', neighbours: 'string[]? (default: visible objects nearby)', max_distance: 'number? (default 0.05)' },
    run: (a, p) => {
      const r = snapBoundary(a, need(p.object), { maxDistance: p.max_distance, others: p.neighbours?.map(need) });
      a.commit('Snap boundary');
      return r;
    },
  });
}
