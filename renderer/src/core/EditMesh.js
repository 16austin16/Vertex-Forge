// EditMesh — the app's editable polygon mesh (n-gons, like Blender).
// positions: Array<[x,y,z]>   faces: Array<int[]> (CCW winding = front)
// uvs: optional Array<Array<[u,v]>|null> parallel to faces (per face-corner)
// faceMat: Array<int> parallel to faces — index into the object's material slots
// colors: { [channel 0|1|2]: Array<Array<[r,g,b,a]>|null> } per face-corner (0-255)
// Every operation keeps these per-face attributes in step via face "records" (_rec/_setRecs).
// Rendering / export always goes through triangulation.
import * as THREE from 'three';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();

export class EditMesh {
  constructor(positions = [], faces = [], uvs = null, faceMat = null, colors = null) {
    this.positions = positions;
    this.faces = faces;
    this.uvs = uvs || faces.map(() => null);
    this.faceMat = faceMat || faces.map(() => 0);
    this.colors = colors || {};
    this.smooth = false;
    this.autoSmoothAngle = 30; // degrees, used when smooth = true
    this.weighted = 0;         // smooth: how much more large faces count (0 = by area)
    this.sharp = null;         // smooth: edges kept hard, [[a, b], ...] vertex pairs (car body creases); null = none
  }

  clone() {
    const m = new EditMesh(
      this.positions.map((p) => p.slice()),
      this.faces.map((f) => f.slice()),
      this.uvs.map((u) => (u ? u.map((x) => x.slice()) : null)),
      this.faceMat.slice(),
      cloneColors(this.colors),
    );
    m.smooth = this.smooth;
    m.autoSmoothAngle = this.autoSmoothAngle;
    m.weighted = this.weighted;
    if (this.sharp) m.sharp = this.sharp.map((e) => e.slice());
    return m;
  }

  toJSON() {
    this._sync();
    const j = { positions: this.positions, faces: this.faces, uvs: this.uvs, smooth: this.smooth, autoSmoothAngle: this.autoSmoothAngle };
    if (this.faceMat.some((m) => m)) j.faceMat = this.faceMat;
    if (this.weighted) j.weighted = this.weighted;
    if (this.sharp?.length) j.sharp = this.sharp;
    if (Object.keys(this.colors).length) j.colors = this.colors;
    return j;
  }

  static fromJSON(j) {
    const m = new EditMesh(j.positions || [], j.faces || [], j.uvs || null, j.faceMat || null, j.colors || null);
    m._sync();
    m.smooth = !!j.smooth;
    m.weighted = j.weighted || 0;
    if (j.sharp?.length) m.sharp = j.sharp.map((e) => [e[0] | 0, e[1] | 0]);
    if (j.autoSmoothAngle != null) m.autoSmoothAngle = j.autoSmoothAngle;
    return m;
  }

  get vertexCount() { return this.positions.length; }
  get faceCount() { return this.faces.length; }
  triangleCount() { let n = 0; for (const f of this.faces) n += Math.max(0, f.length - 2); return n; }

  // ---------- per-face attribute records ----------
  /** Make uvs / faceMat / colour arrays exactly as long as faces (tolerates code that pushed faces directly). */
  _sync() {
    const n = this.faces.length;
    const fit = (arr, fill) => { while (arr.length < n) arr.push(fill); if (arr.length > n) arr.length = n; return arr; };
    fit(this.uvs, null);
    fit(this.faceMat, 0);
    for (const ch in this.colors) fit(this.colors[ch], null);
  }
  _rec(fi) {
    const col = {};
    for (const ch in this.colors) col[ch] = this.colors[ch][fi] || null;
    return { f: this.faces[fi], mat: this.faceMat[fi] | 0, uv: this.uvs[fi] || null, col };
  }
  _newRec(f, mat = 0) { return { f, mat, uv: null, col: {} }; }
  /** Record with corners picked/reordered (corner = index into the face). */
  _pick(r, corners) {
    const col = {};
    for (const ch in r.col) col[ch] = r.col[ch] ? corners.map((c) => r.col[ch][c].slice()) : null;
    return { f: corners.map((c) => r.f[c]), mat: r.mat, uv: r.uv ? corners.map((c) => r.uv[c].slice()) : null, col };
  }
  _setRecs(recs) {
    this.faces = recs.map((r) => r.f);
    this.uvs = recs.map((r) => r.uv || null);
    this.faceMat = recs.map((r) => r.mat | 0);
    const chans = new Set(Object.keys(this.colors));
    for (const r of recs) for (const ch in r.col || {}) if (r.col[ch]) chans.add(ch);
    const colors = {};
    for (const ch of chans) colors[ch] = recs.map((r) => (r.col && r.col[ch]) || null);
    this.colors = colors;
  }
  _pushRec(r) {
    this._sync();
    for (const ch in r.col || {}) if (r.col[ch] && !this.colors[ch]) this.colors[ch] = this.faces.map(() => null);
    this.faces.push(r.f);
    this.uvs.push(r.uv || null);
    this.faceMat.push(r.mat | 0);
    for (const ch in this.colors) this.colors[ch].push((r.col && r.col[ch]) || null);
    return this.faces.length - 1;
  }
  setFaceMaterial(faceSet, mat) { this._sync(); for (const fi of faceSet) this.faceMat[fi] = mat; }
  /** Indices of material slots actually used. */
  usedMaterials() { return [...new Set(this.faceMat)].sort((a, b) => a - b); }
  /** After removing slot `idx` from the object: faces on it move to `fallback`, higher indices shift down. */
  removeMaterialSlot(idx, fallback = 0) {
    this.faceMat = this.faceMat.map((m) => (m === idx ? fallback : m > idx ? m - 1 : m));
  }

  // ---------- geometry queries ----------
  faceNormal(fi, out = new THREE.Vector3()) {
    // Newell's method — robust for n-gons and concave faces
    const f = this.faces[fi];
    out.set(0, 0, 0);
    for (let i = 0; i < f.length; i++) {
      const p = this.positions[f[i]], q = this.positions[f[(i + 1) % f.length]];
      out.x += (p[1] - q[1]) * (p[2] + q[2]);
      out.y += (p[2] - q[2]) * (p[0] + q[0]);
      out.z += (p[0] - q[0]) * (p[1] + q[1]);
    }
    const l = out.length();
    return l > 1e-12 ? out.divideScalar(l) : out.set(0, 1, 0);
  }

  faceArea(fi) {
    const f = this.faces[fi];
    let area = 0;
    const p0 = this.positions[f[0]];
    _a.fromArray(p0);
    for (let i = 1; i < f.length - 1; i++) {
      _b.fromArray(this.positions[f[i]]).sub(_a);
      _c.fromArray(this.positions[f[i + 1]]).sub(_a);
      area += _b.cross(_c).length() * 0.5;
    }
    return area;
  }

  faceCenter(fi, out = new THREE.Vector3()) {
    const f = this.faces[fi];
    out.set(0, 0, 0);
    for (const vi of f) { const p = this.positions[vi]; out.x += p[0]; out.y += p[1]; out.z += p[2]; }
    return out.divideScalar(f.length);
  }

  /** Triangulate one face; returns array of [cornerA, cornerB, cornerC] (corner = index into face array). */
  triangulateCorners(fi, faceNrm = null) {
    const f = this.faces[fi];
    const n = f.length;
    if (n < 3) return [];
    if (n === 3) return [[0, 1, 2]];
    const P = f.map((vi) => this.positions[vi]);
    if (n === 4) {
      // split along the shorter diagonal unless that produces a fold (concave quad)
      const d02 = dist2(P[0], P[2]), d13 = dist2(P[1], P[3]);
      const nrm = faceNrm || this.faceNormal(fi, new THREE.Vector3());
      const ok02 = triOk(P[0], P[1], P[2], nrm) && triOk(P[0], P[2], P[3], nrm);
      const ok13 = triOk(P[0], P[1], P[3], nrm) && triOk(P[1], P[2], P[3], nrm);
      if ((d02 <= d13 && ok02) || !ok13) return [[0, 1, 2], [0, 2, 3]];
      return [[0, 1, 3], [1, 2, 3]];
    }
    // General n-gon: project to the face plane and ear-clip.
    const nrm = faceNrm || this.faceNormal(fi, new THREE.Vector3());
    const ax = Math.abs(nrm.x), ay = Math.abs(nrm.y), az = Math.abs(nrm.z);
    let pts;
    if (az >= ax && az >= ay) pts = P.map((p) => new THREE.Vector2(p[0], p[1] * Math.sign(nrm.z || 1)));
    else if (ax >= ay) pts = P.map((p) => new THREE.Vector2(p[1], p[2] * Math.sign(nrm.x || 1)));
    else pts = P.map((p) => new THREE.Vector2(p[2], p[0] * Math.sign(nrm.y || 1)));
    // a copy: three.js takes the last point off the list when it lies on the first one (a collapsed face)
    let tris = THREE.ShapeUtils.triangulateShape(pts.slice(), []);
    if (!tris.length) { tris = []; for (let i = 1; i < n - 1; i++) tris.push([0, i, i + 1]); }
    // ear clipping may drop corners on a straight edge (cracks) or make zero-width triangles along it (stray lines,
    // removed on export); use every corner and no slivers
    const sliver = (t) => {
      const [a, b, d] = t.map((k) => pts[k]);
      const ar = Math.abs((b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x));
      return ar < 1e-4 * Math.max(a.distanceToSquared(b), b.distanceToSquared(d), d.distanceToSquared(a));
    };
    if (tris.length !== n - 2) tris = clipAllCorners(pts) || Array.from({ length: n - 2 }, (_, i) => [0, i + 1, i + 2]);
    else if (tris.some(sliver)) {
      const better = clipAllCorners(pts);
      if (better && better.filter(sliver).length < tris.filter(sliver).length) tris = better;
    }
    // ensure winding matches face normal
    return tris.map((t) => {
      _a.fromArray(P[t[0]]); _b.fromArray(P[t[1]]).sub(_a); _c.fromArray(P[t[2]]).sub(_a);
      return _b.cross(_c).dot(nrm) < -1e-10 ? [t[0], t[2], t[1]] : t;
    });
  }

  /**
   * UVs for a face. uvOpt = { mode: 'stored'|'box'|'world', scale (metres per tile) }, matrix = object world matrix.
   * 'stored' uses stored UVs (falls back to box); 'box' projects in local space; 'world' in world space so
   * textures line up across objects.
   */
  faceUVs(fi, uvOpt = null, matrix = null) {
    const mode = uvOpt?.mode || 'stored';
    if (mode === 'stored' && this.uvs[fi]) return this.uvs[fi];
    const scale = uvOpt?.scale > 0 ? uvOpt.scale : 1;
    const world = mode === 'world' && matrix;
    const nrm = this.faceNormal(fi, new THREE.Vector3());
    if (world) nrm.applyMatrix3(new THREE.Matrix3().getNormalMatrix(matrix)).normalize();
    const ax = Math.abs(nrm.x), ay = Math.abs(nrm.y), az = Math.abs(nrm.z);
    const w = new THREE.Vector3();
    return this.faces[fi].map((vi) => {
      const p = this.positions[vi];
      if (world) { w.fromArray(p).applyMatrix4(matrix); } else w.fromArray(p);
      let u, v;
      if (ax >= ay && ax >= az) { u = w.z * (nrm.x > 0 ? -1 : 1); v = w.y; }
      else if (ay >= ax && ay >= az) { u = w.x; v = w.z * (nrm.y > 0 ? -1 : 1); }
      else { u = w.x * (nrm.z > 0 ? 1 : -1); v = w.y; }
      return [u / scale, v / scale];
    });
  }

  /** Bake the current projected UVs of faces into stored UVs. */
  bakeUVs(faceSet, uvOpt, matrix) {
    this._sync();
    for (const fi of faceSet) this.uvs[fi] = this.faceUVs(fi, uvOpt, matrix).map((x) => x.slice());
  }

  /**
   * Build a non-indexed BufferGeometry (so flat shading & per-corner UVs work).
   * geometry.userData.triFace maps triangle index -> face index (for picking).
   */
  toBufferGeometry(opts = {}) {
    // opts: { uvOpts: [{mode, scale}] per material slot, matrix: object world matrix, colorChannel: 0|1|2|null }
    this._sync();
    // every face becomes (corners - 2) triangles, so the arrays can be made at their full size up front
    let corners = 0;
    for (const f of this.faces) if (f.length >= 3) corners += (f.length - 2) * 3;
    const pos = new Float32Array(corners * 3), nor = new Float32Array(corners * 3), uv = new Float32Array(corners * 2), col = [], triFace = [];
    const fn = this.faces.map((_, i) => this.faceNormal(i, new THREE.Vector3()));
    let vertexNormals = null;
    if (this.smooth) vertexNormals = this._smoothCornerNormals(fn);
    const ch = opts.colorChannel;
    const blendLayer = opts.blendChannel != null ? this.colors[opts.blendChannel] : null; // terrain layer weights
    const blend = [];
    const allCh = opts.allColors ? Object.keys(this.colors).map(Number) : [];
    const allCols = Object.fromEntries(allCh.map((c) => [c, []]));
    const colLayer = ch != null ? this.colors[ch] : null;
    const defCol = ch === 0 ? [255, 255, 255, 255] : [0, 0, 0, 255];
    // faces grouped by material slot so each slot is one draw group
    const order = this.faces.map((_, i) => i).sort((a, b) => (this.faceMat[a] - this.faceMat[b]) || (a - b));
    const groups = [];
    let vcount = 0;
    for (const fi of order) {
      const f = this.faces[fi];
      const m = this.faceMat[fi] | 0;
      const fuv = this.faceUVs(fi, opts.uvOpts?.[m], opts.matrix);
      const fcol = colLayer ? colLayer[fi] : null;
      const start = vcount;
      const nf = fn[fi], vo = vertexNormals ? vertexNormals.off[fi] : 0, vn = vertexNormals?.n;
      for (const t of this.triangulateCorners(fi, nf)) {
        for (const c of t) {
          const p = this.positions[f[c]], i3 = vcount * 3;
          pos[i3] = p[0]; pos[i3 + 1] = p[1]; pos[i3 + 2] = p[2];
          if (vn) { const o = (vo + c) * 3; nor[i3] = vn[o]; nor[i3 + 1] = vn[o + 1]; nor[i3 + 2] = vn[o + 2]; } else { nor[i3] = nf.x; nor[i3 + 1] = nf.y; nor[i3 + 2] = nf.z; }
          uv[vcount * 2] = fuv[c][0]; uv[vcount * 2 + 1] = fuv[c][1];
          if (ch != null) { const cc = fcol ? fcol[c] : defCol; col.push(cc[0] / 255, cc[1] / 255, cc[2] / 255); }
          if (blendLayer) { const cc = blendLayer[fi]?.[c]; blend.push(cc ? cc[1] / 255 : 0, cc ? cc[2] / 255 : 0); }
          for (const k of allCh) { const cs = this.colors[k][fi]; const cc = cs ? cs[c] : null; allCols[k].push(...(cc || [-1, -1, -1, -1])); }
          vcount++;
        }
        triFace.push(fi);
      }
      const last = groups[groups.length - 1];
      if (last && last.materialIndex === m) last.count += vcount - start;
      else groups.push({ start, count: vcount - start, materialIndex: m });
    }
    const g = new THREE.BufferGeometry();
    for (const gr of groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
    if (ch != null) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    if (blendLayer) g.setAttribute('vfblend', new THREE.Float32BufferAttribute(blend, 2));
    // -1 marks "unset" corners; the exporter fills them with the channel default
    for (const k of allCh) g.setAttribute('vfcolor' + k, new THREE.Int16BufferAttribute(allCols[k], 4));
    // (triangulation always gives corners - 2 triangles; if it ever gave fewer, use only what was filled)
    g.setAttribute('position', new THREE.BufferAttribute(vcount * 3 === pos.length ? pos : pos.slice(0, vcount * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(vcount * 3 === nor.length ? nor : nor.slice(0, vcount * 3), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(vcount * 2 === uv.length ? uv : uv.slice(0, vcount * 2), 2));
    g.userData.triFace = triFace;
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }

  // Auto-smooth: average normals of faces around a vertex whose angle is within threshold
  _smoothCornerNormals(fn) {
    const cosT = Math.cos(THREE.MathUtils.degToRad(this.autoSmoothAngle >= 180 ? 180 : this.autoSmoothAngle));
    const F = this.faces, nf = F.length, w = this.weighted > 0 ? this.weighted : 0, size = w ? F.map((_, i) => this._trueArea(i)) : null, top = w ? size.reduce((x, y) => Math.max(x, y), 1e-12) : 1;
    // each face's weight once, and flat arrays instead of a vector per corner: much faster on big meshes
    const wt = new Float64Array(nf), fx = new Float64Array(nf), fy = new Float64Array(nf), fz = new Float64Array(nf);
    for (let i = 0; i < nf; i++) { wt[i] = w ? (size[i] / top) ** (1 + w) + 1e-15 : this.faceArea(i) + 1e-9; fx[i] = fn[i].x; fy[i] = fn[i].y; fz[i] = fn[i].z; }
    // faces around each vertex, in face order
    const nv = this.positions.length, start = new Int32Array(nv + 1), off = new Int32Array(nf + 1);
    for (let fi = 0; fi < nf; fi++) { const f = F[fi]; off[fi + 1] = off[fi] + f.length; for (let c = 0; c < f.length; c++) start[f[c] + 1]++; }
    for (let v = 0; v < nv; v++) start[v + 1] += start[v];
    const adj = new Int32Array(start[nv]), at = start.slice(0, nv);
    for (let fi = 0; fi < nf; fi++) for (const vi of F[fi]) adj[at[vi]++] = fi;
    const lim = cosT - 1e-6, out = new Float64Array(off[nf] * 3);
    const fan = this._sharpFans(start, adj, nv);
    for (let fi = 0; fi < nf; fi++) {
      const f = F[fi], nx = fx[fi], ny = fy[fi], nz = fz[fi];
      for (let c = 0; c < f.length; c++) {
        const vi = f[c], side = fan?.get(vi), mine = side?.get(fi);
        let x = 0, y = 0, z = 0;
        for (let k = start[vi]; k < start[vi + 1]; k++) {
          const oj = adj[k];
          if (side && oj !== fi && side.get(oj) !== mine) continue; // on the other side of a sharp edge
          if (oj === fi || fx[oj] * nx + fy[oj] * ny + fz[oj] * nz >= lim) { const s = wt[oj]; x += fx[oj] * s; y += fy[oj] * s; z += fz[oj] * s; }
        }
        const o = (off[fi] + c) * 3, l2 = x * x + y * y + z * z;
        if (l2 > 0) { const r = 1 / Math.sqrt(l2); out[o] = x * r; out[o + 1] = y * r; out[o + 2] = z * r; } // like Vector3.normalize else { out[o] = nx; out[o + 1] = ny; out[o + 2] = nz; }
      }
    }
    return { off, n: out };
  }

  /** For vertices on sharp edges: vertex → Map(face → group); faces around a vertex are in one group when they meet across a non-sharp edge. */
  _sharpFans(start, adj, nv) {
    if (!this.sharp?.length) return null;
    const key = (a, b) => (a < b ? a + '_' + b : b + '_' + a), sharp = new Set(), touched = new Set();
    for (const [a, b] of this.sharp) if (a < nv && b < nv) { sharp.add(key(a, b)); touched.add(a); touched.add(b); }
    const out = new Map();
    for (const vi of touched) {
      const par = new Map(), find = (k) => { while (par.get(k) !== k) { par.set(k, par.get(par.get(k))); k = par.get(k); } return k; };
      const add = (k) => { if (!par.has(k)) par.set(k, k); }, join = (a, b) => { add(a); add(b); par.set(find(a), find(b)); };
      for (let k = start[vi]; k < start[vi + 1]; k++) {
        const fi = adj[k], f = this.faces[fi], c = f.indexOf(vi);
        add('f' + fi);
        for (const w of [f[(c + 1) % f.length], f[(c - 1 + f.length) % f.length]]) if (!sharp.has(key(vi, w))) join('f' + fi, 'v' + w);
      }
      const m = new Map();
      for (let k = start[vi]; k < start[vi + 1]; k++) m.set(adj[k], find('f' + adj[k]));
      out.set(vi, m);
    }
    return out;
  }

  _trueArea(fi) { // also right for concave faces
    const f = this.faces[fi];
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < f.length; i++) { const p = this.positions[f[i]], q = this.positions[f[(i + 1) % f.length]]; x += (p[1] - q[1]) * (p[2] + q[2]); y += (p[2] - q[2]) * (p[0] + q[0]); z += (p[0] - q[0]) * (p[1] + q[1]); }
    return Math.hypot(x, y, z) / 2;
  }

  vertexFaces() {
    const vf = this.positions.map(() => []);
    this.faces.forEach((f, fi) => f.forEach((vi) => vf[vi].push(fi)));
    return vf;
  }

  /** Unique undirected edges: [[a,b], ...] with a<b */
  edges() {
    const set = new Map();
    for (const f of this.faces) for (let i = 0; i < f.length; i++) {
      const a = f[i], b = f[(i + 1) % f.length];
      const k = a < b ? a + '_' + b : b + '_' + a;
      if (!set.has(k)) set.set(k, a < b ? [a, b] : [b, a]);
    }
    return [...set.values()];
  }

  boundingBox() {
    const b = new THREE.Box3();
    for (const p of this.positions) b.expandByPoint(_a.fromArray(p));
    return b;
  }

  // ---------- conversion ----------
  static fromBufferGeometry(geo, weld = 1e-5) {
    const posAttr = geo.getAttribute('position');
    const uvAttr = geo.getAttribute('uv');
    const index = geo.index ? geo.index.array : null;
    const count = index ? index.length : posAttr.count;
    const positions = [], map = new Map(), remap = new Int32Array(posAttr.count);
    const inv = 1 / weld;
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i), y = posAttr.getY(i), z = posAttr.getZ(i);
      const k = Math.round(x * inv) + ',' + Math.round(y * inv) + ',' + Math.round(z * inv);
      let id = map.get(k);
      if (id === undefined) { id = positions.length; positions.push([x, y, z]); map.set(k, id); }
      remap[i] = id;
    }
    const faces = [], uvs = [], mats = [], cols = [];
    const colAttr = geo.getAttribute('color');
    const groupOf = (i) => { for (const gr of geo.groups || []) if (i >= gr.start && i < gr.start + gr.count) return gr.materialIndex | 0; return 0; };
    const cc = (i) => { const sc = colAttr.normalized || colAttr.array instanceof Float32Array ? 255 : 1; return [Math.round(colAttr.getX(i) * sc), Math.round(colAttr.getY(i) * sc), Math.round(colAttr.getZ(i) * sc), colAttr.itemSize > 3 ? Math.round(colAttr.getW(i) * sc) : 255]; };
    for (let i = 0; i + 2 < count; i += 3) {
      const ia = index ? index[i] : i, ib = index ? index[i + 1] : i + 1, ic = index ? index[i + 2] : i + 2;
      const f = [remap[ia], remap[ib], remap[ic]];
      if (f[0] === f[1] || f[1] === f[2] || f[0] === f[2]) continue;
      faces.push(f);
      mats.push(groupOf(i));
      if (colAttr) cols.push([cc(ia), cc(ib), cc(ic)]);
      uvs.push(uvAttr ? [[uvAttr.getX(ia), uvAttr.getY(ia)], [uvAttr.getX(ib), uvAttr.getY(ib)], [uvAttr.getX(ic), uvAttr.getY(ic)]] : null);
    }
    return new EditMesh(positions, faces, uvs, mats, colAttr ? { 0: cols } : null);
  }

  // ---------- editing operations (all in local space) ----------
  translateVerts(indices, d) {
    for (const i of indices) { const p = this.positions[i]; p[0] += d[0]; p[1] += d[1]; p[2] += d[2]; }
  }

  applyMatrix(m4, indices = null) {
    const list = indices || this.positions.keys();
    for (const i of list) { _a.fromArray(this.positions[i]).applyMatrix4(m4); this.positions[i] = [_a.x, _a.y, _a.z]; }
    // a mirroring matrix flips winding
    if (!indices && m4.determinant() < 0) this.faces.forEach((f, i) => this._flipFace(i));
  }

  _flipFace(fi) {
    this.faces[fi].reverse();
    if (this.uvs[fi]) this.uvs[fi].reverse();
    for (const ch in this.colors) if (this.colors[ch][fi]) this.colors[ch][fi].reverse();
  }

  flipFaces(faceSet) { for (const fi of faceSet) this._flipFace(fi); }

  /** Remove faces, then unused vertices. Returns old->new vertex map. */
  deleteFaces(faceSet) {
    this._sync();
    this._setRecs(this.faces.map((_, i) => i).filter((i) => !faceSet.has(i)).map((i) => this._rec(i)));
    return this.removeUnusedVerts();
  }

  deleteVerts(vertSet) {
    const fs = new Set();
    this.faces.forEach((f, i) => { if (f.some((v) => vertSet.has(v))) fs.add(i); });
    this._sync();
    this._setRecs(this.faces.map((_, i) => i).filter((i) => !fs.has(i)).map((i) => this._rec(i)));
    const used = new Set(); this.faces.forEach((f) => f.forEach((v) => used.add(v)));
    // keep loose verts that were not deleted
    const remap = new Int32Array(this.positions.length).fill(-1);
    const np = [];
    this.positions.forEach((p, i) => { if (!vertSet.has(i)) { remap[i] = np.length; np.push(p); } });
    this.positions = np;
    this.faces = this.faces.map((f) => f.map((v) => remap[v]));
    this._moveSharp(remap);
    return remap;
  }

  /** Vertices got new numbers (remap[old] = new, or -1 when gone): the edges marked sharp follow. */
  _moveSharp(remap) {
    if (!this.sharp) return;
    const out = new Map();
    for (const [a, b] of this.sharp) { const x = remap[a] ?? -1, y = remap[b] ?? -1; if (x >= 0 && y >= 0 && x !== y) out.set(x < y ? x + '_' + y : y + '_' + x, [x, y]); }
    this.sharp = out.size ? [...out.values()] : null;
  }

  removeUnusedVerts() {
    const used = new Uint8Array(this.positions.length);
    this.faces.forEach((f) => f.forEach((v) => (used[v] = 1)));
    const remap = new Int32Array(this.positions.length).fill(-1);
    const np = [];
    this.positions.forEach((p, i) => { if (used[i]) { remap[i] = np.length; np.push(p); } });
    this.positions = np;
    this.faces = this.faces.map((f) => f.map((v) => remap[v]));
    this._moveSharp(remap);
    return remap;
  }

  /**
   * Region extrude of selected faces. Returns { verts:Set(new vertex ids), normal:[x,y,z] }.
   * Faces keep their indices (now pointing at the duplicated vertices).
   */
  extrudeFaces(faceSet) {
    if (!faceSet.size) return { verts: new Set(), normal: [0, 1, 0] };
    // count edge usage among the selected region (directed edges)
    const edgeUse = new Map();
    for (const fi of faceSet) {
      const f = this.faces[fi];
      for (let i = 0; i < f.length; i++) {
        const a = f[i], b = f[(i + 1) % f.length];
        const k = a < b ? a + '_' + b : b + '_' + a;
        edgeUse.set(k, (edgeUse.get(k) || 0) + 1);
      }
    }
    const dup = new Map();
    const dupOf = (v) => {
      if (!dup.has(v)) { dup.set(v, this.positions.length); this.positions.push(this.positions[v].slice()); }
      return dup.get(v);
    };
    const avgN = new THREE.Vector3();
    const sides = [];
    for (const fi of faceSet) {
      avgN.add(this.faceNormal(fi, new THREE.Vector3()));
      const f = this.faces[fi];
      for (let i = 0; i < f.length; i++) {
        const a = f[i], b = f[(i + 1) % f.length];
        const k = a < b ? a + '_' + b : b + '_' + a;
        if (edgeUse.get(k) === 1) sides.push([a, b, this.faceMat[fi] | 0]);
      }
    }
    for (const fi of faceSet) this.faces[fi] = this.faces[fi].map(dupOf);
    for (const [a, b, mt] of sides) this._pushRec(this._newRec([a, b, dupOf(b), dupOf(a)], mt));
    if (avgN.lengthSq() < 1e-12) avgN.set(0, 1, 0);
    avgN.normalize();
    return { verts: new Set(dup.values()), normal: [avgN.x, avgN.y, avgN.z] };
  }

  /** Individual inset. amount = 0..1 fraction toward face center. Returns new inner vertex set. */
  /**
   * Extrude edges [[a,b],...] into new quads (zero length: move the new vertices afterwards, then call
   * continueUVs). The new faces follow the neighbouring face's side, material and colours.
   * @returns {{ verts:Set<number>, map:Map<number,number>, faces:number[], from:Array }}
   */
  extrudeEdges(edges) {
    this._sync();
    const want = new Map(edges.map(([a, b]) => [a < b ? a + '_' + b : b + '_' + a, [a, b]]));
    const adj = new Map(); // edge -> first face using it
    this.faces.forEach((f, fi) => f.forEach((a, i) => {
      const b = f[(i + 1) % f.length], k = a < b ? a + '_' + b : b + '_' + a;
      if (want.has(k) && !adj.has(k)) adj.set(k, { fi, i, j: (i + 1) % f.length, a, b });
    }));
    const map = new Map();
    const dup = (v) => { if (!map.has(v)) { map.set(v, this.positions.length); this.positions.push(this.positions[v].slice()); } return map.get(v); };
    const faces = [], from = [];
    for (const [k, e] of want) {
      const s = adj.get(k) || null;
      const [a, b] = s ? [s.a, s.b] : e;
      const r = this._newRec([b, a, dup(a), dup(b)], s ? this.faceMat[s.fi] | 0 : 0);
      if (s) for (const ch in this.colors) {
        const c = this.colors[ch][s.fi];
        if (c) r.col[ch] = [c[s.j], c[s.i], c[s.i], c[s.j]].map((x) => x.slice());
      }
      faces.push(this._pushRec(r));
      from.push(s ? { fi: s.fi, i: s.i, j: s.j } : null);
    }
    return { verts: new Set(map.values()), map, faces, from };
  }

  /** Give extruded quads UVs that carry on from the face beside them at the same scale. */
  continueUVs({ faces, from }) {
    faces.forEach((fi, n) => {
      const s = from[n], U = s && this.uvs[s.fi];
      if (!U) return;
      const [vb, va, va2, vb2] = this.faces[fi];
      const P = (v) => new THREE.Vector3().fromArray(this.positions[v]);
      const A = P(va), edge = P(vb).sub(A), L = edge.length();
      const ua = U[s.i], ub = U[s.j], e = [ub[0] - ua[0], ub[1] - ua[1]], l = Math.hypot(...e);
      if (L < 1e-9 || l < 1e-9) { this.uvs[fi] = [ub.slice(), ua.slice(), ua.slice(), ub.slice()]; return; }
      edge.divideScalar(L);
      const dir = [e[0] / l, e[1] / l], c = U.reduce((m, u) => [m[0] + u[0] / U.length, m[1] + u[1] / U.length], [0, 0]);
      let out = [-dir[1], dir[0]]; // away from the neighbour
      if ((c[0] - ua[0]) * out[0] + (c[1] - ua[1]) * out[1] > 0) out = [-out[0], -out[1]];
      const k = l / L;
      const uvAt = (v, base, u) => {
        const d = P(v).sub(base), along = d.dot(edge), across = Math.sqrt(Math.max(0, d.lengthSq() - along * along));
        return [u[0] + (dir[0] * along + out[0] * across) * k, u[1] + (dir[1] * along + out[1] * across) * k];
      };
      this.uvs[fi] = [ub.slice(), ua.slice(), uvAt(va2, A, ua), uvAt(vb2, P(vb), ub)];
    });
  }

  insetFaces(faceSet, amount = 0.2) {
    const newVerts = new Set();
    for (const fi of faceSet) {
      const f = this.faces[fi];
      const c = this.faceCenter(fi);
      const inner = f.map((vi) => {
        const p = this.positions[vi];
        const id = this.positions.length;
        this.positions.push([p[0] + (c.x - p[0]) * amount, p[1] + (c.y - p[1]) * amount, p[2] + (c.z - p[2]) * amount]);
        newVerts.add(id);
        return id;
      });
      for (let i = 0; i < f.length; i++) {
        const j = (i + 1) % f.length;
        this._pushRec(this._newRec([f[i], f[j], inner[j], inner[i]], this.faceMat[fi] | 0));
      }
      this.faces[fi] = inner;
      this.uvs[fi] = null;
    }
    return newVerts;
  }

  /**
   * Create a face from vertices. The outline follows the open edges between them where there are any; otherwise
   * the vertices are ordered around their middle. It faces the same way as its neighbours.
   * @returns face index, or -1 if they can't make a face (fewer than 3, in a line, or the face already exists)
   */
  fillFromVerts(vertList) {
    vertList = [...new Set(vertList)];
    if (vertList.length < 3) return -1;
    const set = new Set(vertList);
    if (this.faces.some((f) => f.length === set.size && f.every((v) => set.has(v)))) return -1;
    const P = new Map(vertList.map((v) => [v, new THREE.Vector3().fromArray(this.positions[v])]));
    const c = [...P.values()].reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(vertList.length);
    // plane: the largest triangle with the middle, whatever order the vertices come in
    const n = new THREE.Vector3(), x = new THREE.Vector3();
    const rel = vertList.map((v) => P.get(v).clone().sub(c));
    for (let i = 0; i < rel.length; i++) for (let j = i + 1; j < rel.length; j++) { x.crossVectors(rel[i], rel[j]); if (x.lengthSq() > n.lengthSq()) n.copy(x); }
    const size = Math.max(...rel.map((r) => r.length()));
    if (n.length() < 1e-6 * size * size || !size) return -1;
    n.normalize();

    // open edges among the vertices, with the direction their face uses them in
    const use = new Map();
    for (const f of this.faces) f.forEach((v, i) => {
      const w = f[(i + 1) % f.length];
      if (!set.has(v) || !set.has(w)) return;
      const k = v < w ? v + '_' + w : w + '_' + v;
      use.set(k, use.has(k) ? null : [v, w]); // null = already between two faces
    });
    const open = [...use.values()].filter(Boolean);
    const adj = new Map(vertList.map((v) => [v, []]));
    for (const [v, w] of open) { adj.get(v).push(w); adj.get(w).push(v); }

    const angle = () => {
      const u = rel.reduce((m, r) => (r.lengthSq() > m.lengthSq() ? r : m)).clone().normalize(), w = new THREE.Vector3().crossVectors(n, u);
      return vertList.map((v, i) => ({ v, a: Math.atan2(rel[i].dot(w), rel[i].dot(u)) })).sort((p, q) => p.a - q.a).map((o) => o.v);
    };
    let order = null;
    if (open.length && [...adj.values()].every((l) => l.length <= 2)) {
      // chains of open edges, joined end to end by the shortest gaps
      const seen = new Set(), chains = [];
      const walk = (v) => { const out = []; for (let cur = v; cur !== undefined && !seen.has(cur); cur = adj.get(cur).find((y) => !seen.has(y))) { seen.add(cur); out.push(cur); } return out; };
      for (const v of vertList) if (!seen.has(v) && adj.get(v).length < 2) chains.push(walk(v));
      for (const v of vertList) if (!seen.has(v)) chains.push(walk(v)); // closed loops
      const d = (p, q) => P.get(p).distanceTo(P.get(q));
      if (chains.length === 1) order = chains[0];
      else if (chains.length === 2) { const [A, B] = chains, R = [...B].reverse(); order = d(A.at(-1), B[0]) + d(B.at(-1), A[0]) <= d(A.at(-1), R[0]) + d(R.at(-1), A[0]) ? [...A, ...B] : [...A, ...R]; }
      else if (chains.some((h) => h.length > 1)) {
        order = chains.shift();
        while (chains.length) {
          let best = null;
          chains.forEach((h, i) => { for (const rev of [false, true]) { const dd = d(order.at(-1), rev ? h.at(-1) : h[0]); if (!best || dd < best.dd) best = { i, rev, dd }; } });
          const h = chains.splice(best.i, 1)[0];
          order = [...order, ...(best.rev ? h.reverse() : h)];
        }
      }
      if (order && this._crosses(order, n)) order = null;
    }
    order ||= angle();

    // face the same way as the neighbours: each shared edge runs the opposite way
    const dir = new Set(open.map(([v, w]) => v + '_' + w));
    let same = 0, opp = 0;
    order.forEach((v, i) => { const w = order[(i + 1) % order.length]; if (dir.has(v + '_' + w)) same++; else if (dir.has(w + '_' + v)) opp++; });
    if (same > opp) order.reverse();

    // new face takes the most common material of faces touching its vertices
    const vf = new Map();
    this.faces.forEach((f, fi) => { if (f.some((v) => vertList.includes(v))) { const m = this.faceMat[fi] | 0; vf.set(m, (vf.get(m) || 0) + 1); } });
    const mat = [...vf].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
    return this._pushRec(this._newRec(order, mat));
  }

  /** Does a closed outline cross itself, seen along n? */
  _crosses(order, n) {
    const u = new THREE.Vector3(Math.abs(n.x) < 0.9 ? 1 : 0, Math.abs(n.x) < 0.9 ? 0 : 1, 0).cross(n).normalize(), w = new THREE.Vector3().crossVectors(n, u);
    const Q = order.map((v) => { const p = new THREE.Vector3().fromArray(this.positions[v]); return [p.dot(u), p.dot(w)]; });
    const side = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const L = Q.length;
    for (let i = 0; i < L; i++) for (let j = i + 2; j < L; j++) {
      if (i === 0 && j === L - 1) continue;
      const a = Q[i], b = Q[(i + 1) % L], p = Q[j], q = Q[(j + 1) % L];
      if (side(a, b, p) * side(a, b, q) < -1e-14 && side(p, q, a) * side(p, q, b) < -1e-14) return true;
    }
    return false;
  }

  /** Merge vertices into their centroid. */
  mergeVerts(vertSet) {
    if (vertSet.size < 2) return;
    const list = [...vertSet];
    const c = [0, 0, 0];
    for (const v of list) { const p = this.positions[v]; c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
    c[0] /= list.length; c[1] /= list.length; c[2] /= list.length;
    const target = list[0];
    this.positions[target] = c;
    const map = new Map(list.map((v) => [v, target]));
    this._collapseWithMap(map);
  }

  /** Merge vertices closer than dist. Returns number removed. */
  mergeByDistance(dist = 0.0001, vertSet = null) {
    const before = this.positions.length;
    const inv = 1 / Math.max(dist, 1e-9);
    const grid = new Map(), map = new Map();
    const cand = vertSet ? [...vertSet] : [...this.positions.keys()];
    for (const i of cand) {
      const p = this.positions[i];
      const kx = Math.floor(p[0] * inv), ky = Math.floor(p[1] * inv), kz = Math.floor(p[2] * inv);
      let found = -1;
      outer: for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const cell = grid.get((kx + dx) + ',' + (ky + dy) + ',' + (kz + dz));
        if (!cell) continue;
        for (const j of cell) if (dist2(p, this.positions[j]) <= dist * dist) { found = j; break outer; }
      }
      if (found >= 0) map.set(i, found);
      else { const k = kx + ',' + ky + ',' + kz; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); }
    }
    this._collapseWithMap(map);
    return before - this.positions.length;
  }

  /**
   * Make vertices that lie on an edge (within dist) part of it, so faces meet without a T-junction.
   * vertSet limits which vertices are joined. @returns {{ joined:number, origin:number[] }}
   */
  joinVertsToEdges(dist = 0.001, vertSet = null) {
    this._sync();
    const P = this.positions;
    const V = [...(vertSet || P.keys())].sort((a, b) => P[a][0] - P[b][0]);
    const xs = V.map((v) => P[v][0]);
    const first = (x) => { let a = 0, b = xs.length; while (a < b) { const m = (a + b) >> 1; if (xs[m] < x) a = m + 1; else b = m; } return a; };
    const lerp = (p, q, t) => p.map((x, i) => x + (q[i] - x) * t);
    const cache = new Map();
    const on = (a, b) => { // [vertex, position along a->b], in order
      if (a > b) return on(b, a).map(([v, t]) => [v, 1 - t]).reverse();
      const k = a + '_' + b;
      if (cache.has(k)) return cache.get(k);
      const p = P[a], q = P[b], e = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], L2 = e[0] ** 2 + e[1] ** 2 + e[2] ** 2, L = Math.sqrt(L2), out = [];
      if (L > 2 * dist) for (let i = first(Math.min(p[0], q[0]) - dist); i < V.length && xs[i] <= Math.max(p[0], q[0]) + dist; i++) {
        const v = V[i], w = P[v];
        if (v === a || v === b) continue;
        const t = ((w[0] - p[0]) * e[0] + (w[1] - p[1]) * e[1] + (w[2] - p[2]) * e[2]) / L2;
        if (t * L <= dist || (1 - t) * L <= dist) continue;
        if (Math.hypot(w[0] - p[0] - e[0] * t, w[1] - p[1] - e[1] * t, w[2] - p[2] - e[2] * t) <= dist) out.push([v, t]);
      }
      out.sort((x, y) => x[1] - y[1]);
      cache.set(k, out);
      return out;
    };
    const recs = [], origin = [], joined = new Set();
    this.faces.forEach((f, fi) => {
      const src = this._rec(fi), len = f.length;
      const r = { f: [], mat: src.mat, uv: src.uv ? [] : null, col: {} }, at = [];
      for (const ch in src.col) r.col[ch] = src.col[ch] ? [] : null;
      for (let i = 0; i < len; i++) {
        const j = (i + 1) % len;
        r.f.push(f[i]); r.uv?.push(src.uv[i].slice());
        for (const ch in r.col) r.col[ch]?.push(src.col[ch][i].slice());
        for (const [v, t] of on(f[i], f[j])) {
          if (f.includes(v) || r.f.includes(v)) continue;
          at.push(r.f.length); joined.add(v);
          r.f.push(v); r.uv?.push(lerp(src.uv[i], src.uv[j], t));
          for (const ch in r.col) r.col[ch]?.push(lerp(src.col[ch][i], src.col[ch][j], t).map(Math.round));
        }
      }
      const add = (c) => { recs.push(c ? this._pick(r, c) : at.length ? r : src); origin.push(fi); };
      if (len === 3 && at.length === 1) { const i = at[0], op = (i + 2) % 4; add([i, (i + 1) % 4, op]); add([op, (i + 3) % 4, i]); } // triangles stay triangles
      else add(null);
    });
    if (joined.size) this._setRecs(recs);
    return { joined: joined.size, origin };
  }

  _collapseWithMap(map) {
    this._sync();
    const recs = [];
    this.faces.forEach((f, fi) => {
      const g = [], corners = [];
      f.forEach((v, ci) => {
        const t = map.has(v) ? map.get(v) : v;
        if (g.length && g[g.length - 1] === t) return;
        g.push(t); corners.push(ci);
      });
      while (g.length > 1 && g[0] === g[g.length - 1]) { g.pop(); corners.pop(); }
      if (new Set(g).size >= (f.length === 2 ? 2 : 3)) { const r = this._pick(this._rec(fi), corners); r.f = g; recs.push(r); }
    });
    this._setRecs(recs);
    if (this.sharp) this._moveSharp(Object.fromEntries(this.sharp.flat().map((v) => [v, map.has(v) ? map.get(v) : v])));
    this.removeUnusedVerts();
  }

  /** Simple subdivision (quad split, no smoothing). */
  subdivideFaces(faceSet = null) {
    const sel = faceSet || new Set(this.faces.keys());
    const mid = new Map();
    const midpoint = (a, b) => {
      const k = a < b ? a + '_' + b : b + '_' + a;
      if (!mid.has(k)) {
        const p = this.positions[a], q = this.positions[b];
        mid.set(k, this.positions.length);
        this.positions.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]);
      }
      return mid.get(k);
    };
    this._sync();
    const recs = [];
    this.faces.forEach((f, fi) => {
      if (!sel.has(fi)) { recs.push(this._rec(fi)); return; }
      const c = this.faceCenter(fi);
      const ci = this.positions.length; this.positions.push([c.x, c.y, c.z]);
      const n = f.length;
      for (let i = 0; i < n; i++) {
        const prev = f[(i - 1 + n) % n], cur = f[i], next = f[(i + 1) % n];
        recs.push(this._newRec([cur, midpoint(cur, next), ci, midpoint(prev, cur)], this.faceMat[fi] | 0));
      }
    });
    // Faces not selected but sharing a split edge now have T-junctions: insert midpoints into them.
    for (const r of recs) {
      const f = r.f;
      const g = [];
      let changed = false;
      for (let i = 0; i < f.length; i++) {
        const a = f[i], b = f[(i + 1) % f.length];
        g.push(a);
        const k = a < b ? a + '_' + b : b + '_' + a;
        if (mid.has(k) && !f.includes(mid.get(k))) { g.push(mid.get(k)); changed = true; }
      }
      if (changed) { r.f = g; r.uv = null; r.col = {}; }
    }
    this._setRecs(recs);
  }

  /** Make face windings consistent and pointing outward (for closed meshes). */
  recalcNormalsOutside() {
    const n = this.faces.length;
    if (!n) return;
    const edgeFaces = new Map();
    this.faces.forEach((f, fi) => f.forEach((a, i) => {
      const b = f[(i + 1) % f.length];
      const k = a < b ? a + '_' + b : b + '_' + a;
      if (!edgeFaces.has(k)) edgeFaces.set(k, []);
      edgeFaces.get(k).push(fi);
    }));
    const visited = new Uint8Array(n);
    const center = this.boundingBox().getCenter(new THREE.Vector3());
    for (let seed = 0; seed < n; seed++) {
      if (visited[seed]) continue;
      const comp = [];
      const stack = [seed]; visited[seed] = 1;
      while (stack.length) {
        const fi = stack.pop(); comp.push(fi);
        const f = this.faces[fi];
        for (let i = 0; i < f.length; i++) {
          const a = f[i], b = f[(i + 1) % f.length];
          const k = a < b ? a + '_' + b : b + '_' + a;
          for (const oj of edgeFaces.get(k)) {
            if (visited[oj]) continue;
            // neighbour must traverse b->a; if it traverses a->b, flip it
            const g = this.faces[oj];
            const ia = g.indexOf(a);
            if (g[(ia + 1) % g.length] === b) this._flipFace(oj);
            visited[oj] = 1; stack.push(oj);
          }
        }
      }
      // signed volume test for the component
      let vol = 0;
      for (const fi of comp) for (const t of this.triangulateCorners(fi)) {
        const f = this.faces[fi];
        _a.fromArray(this.positions[f[t[0]]]).sub(center);
        _b.fromArray(this.positions[f[t[1]]]).sub(center);
        _c.fromArray(this.positions[f[t[2]]]).sub(center);
        vol += _a.dot(_b.cross(_c));
      }
      if (vol < 0) for (const fi of comp) this._flipFace(fi);
    }
  }

  /**
   * Merge (dissolve) selected faces: every connected region of selected faces whose
   * outline is a single closed loop becomes one n-gon. Returns { merged, skipped, faces:Set(new face indices) }.
   */
  dissolveFaces(faceSet, { maxAngle = 5, force = false } = {}) {
    const sel = [...faceSet].filter((fi) => fi >= 0 && fi < this.faces.length);
    const selSet = new Set(sel);
    // edge -> faces map (selected only) to find connected regions
    const ek = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
    const edgeFaces = new Map();
    for (const fi of sel) {
      const f = this.faces[fi];
      for (let i = 0; i < f.length; i++) {
        const k = ek(f[i], f[(i + 1) % f.length]);
        if (!edgeFaces.has(k)) edgeFaces.set(k, []);
        edgeFaces.get(k).push(fi);
      }
    }
    const seen = new Set(), regions = [];
    for (const s of sel) {
      if (seen.has(s)) continue;
      const comp = [], stack = [s]; seen.add(s);
      while (stack.length) {
        const fi = stack.pop(); comp.push(fi);
        const f = this.faces[fi];
        for (let i = 0; i < f.length; i++) for (const o of edgeFaces.get(ek(f[i], f[(i + 1) % f.length]))) if (!seen.has(o)) { seen.add(o); stack.push(o); }
      }
      regions.push(comp);
    }
    const remove = new Set(), added = [];
    let merged = 0, skipped = 0, nonPlanar = 0;
    const cosMax = Math.cos(THREE.MathUtils.degToRad(maxAngle));
    for (const comp of regions) {
      if (comp.length < 2) continue;
      if (!force) {
        // refuse to build bent n-gons: all faces must face (almost) the same way
        const avg = new THREE.Vector3(), n = new THREE.Vector3();
        for (const fi of comp) avg.addScaledVector(this.faceNormal(fi, n), this.faceArea(fi) + 1e-12);
        avg.normalize();
        if (comp.some((fi) => this.faceNormal(fi, n).dot(avg) < cosMax)) { nonPlanar++; continue; }
      }
      // directed boundary edges: edges whose reverse is not in the region
      const dir = new Set();
      for (const fi of comp) { const f = this.faces[fi]; for (let i = 0; i < f.length; i++) dir.add(f[i] + '>' + f[(i + 1) % f.length]); }
      const next = new Map();
      let ok = true;
      for (const d of dir) {
        const [a, b] = d.split('>').map(Number);
        if (dir.has(b + '>' + a)) continue; // interior edge
        if (next.has(a)) { ok = false; break; } // pinched outline
        next.set(a, b);
      }
      if (!ok || next.size < 3) { skipped++; continue; }
      const start = next.keys().next().value;
      const loop = [start];
      let cur = next.get(start), guard = 0;
      while (cur !== start && guard++ < next.size + 1) { loop.push(cur); cur = next.get(cur); }
      if (cur !== start || loop.length !== next.size) { skipped++; continue; } // holes / several loops
      // drop collinear points so straight edges stay clean
      const clean = loop.filter((v, i) => {
        const p = this.positions[loop[(i - 1 + loop.length) % loop.length]], q = this.positions[v], r = this.positions[loop[(i + 1) % loop.length]];
        _a.set(q[0] - p[0], q[1] - p[1], q[2] - p[2]); _b.set(r[0] - q[0], r[1] - q[1], r[2] - q[2]);
        const la = _a.length(), lb = _b.length();
        return !(la > 1e-9 && lb > 1e-9 && _a.cross(_b).length() / (la * lb) < 1e-5 && _a.dot(_b) > 0 && !this._usedOutside(v, comp));
      });
      comp.forEach((fi) => remove.add(fi));
      added.push(this._newRec(clean.length >= 3 ? clean : loop, this.faceMat[comp[0]] | 0));
      merged++;
    }
    if (!merged) return { merged, skipped, nonPlanar, faces: new Set() };
    this._sync();
    const recs = this.faces.map((_, i) => i).filter((i) => !remove.has(i)).map((i) => this._rec(i));
    const first = recs.length;
    recs.push(...added);
    this._setRecs(recs);
    // removeUnusedVerts keeps face order, so the new faces are still at the end
    this.removeUnusedVerts();
    return { merged, skipped, nonPlanar, faces: new Set(added.map((_, i) => first + i)) };
  }

  _usedOutside(v, comp) {
    const c = new Set(comp);
    return this.faces.some((f, i) => !c.has(i) && f.includes(v));
  }

  /** Split selected faces (or all) into triangles. Returns Set of resulting face indices. */
  triangulateFaces(faceSet = null) {
    const sel = faceSet || new Set(this.faces.keys());
    this._sync();
    const recs = [], out = new Set();
    this.faces.forEach((f, fi) => {
      if (!sel.has(fi) || f.length <= 3) { if (sel.has(fi)) out.add(recs.length); recs.push(this._rec(fi)); return; }
      const r = this._rec(fi);
      for (const t of this.triangulateCorners(fi)) { out.add(recs.length); recs.push(this._pick(r, t)); }
    });
    this._setRecs(recs);
    return out;
  }

  /**
   * Split faces along a plane (local space: n·p = d). accept(faceIndex, p0, p1) chooses faces by the line the
   * plane draws across them (null = all). UVs and vertex colours are interpolated; a neighbour that isn't cut gets
   * the new vertex too, so no cracks appear.
   * @returns {{ cut:number, newVerts:Set<number>, origin:number[] }} origin[newFace] = old face index
   */
  slicePlane(n, d, accept = null, eps = 1e-5) {
    this._sync();
    const l = Math.hypot(...n) || 1;
    n = n.map((x) => x / l); d /= l;
    const EPS = eps;
    const side = this.positions.map((p) => { const s = p[0] * n[0] + p[1] * n[1] + p[2] * n[2] - d; return Math.abs(s) < EPS ? 0 : s; });
    const key = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
    const lerp = (p, q, t) => p.map((x, i) => x + (q[i] - x) * t);
    // places where the plane crosses a face outline: at a vertex, or on the edge from corner i to i+1
    const crossings = (f) => {
      const out = [];
      f.forEach((a, i) => {
        const b = f[(i + 1) % f.length];
        if (side[a] === 0) out.push({ p: this.positions[a] });
        else if (side[a] * side[b] < 0) out.push({ p: lerp(this.positions[a], this.positions[b], side[a] / (side[a] - side[b])), edge: [a, b] });
      });
      return out;
    };
    const bothSides = (f) => f.some((v) => side[v] > 0) && f.some((v) => side[v] < 0);
    const test = (f, fi) => {
      if (!bothSides(f)) return null;
      const c = crossings(f);
      return c.length >= 2 && (!accept || accept(fi, c[0].p, c[c.length - 1].p)) ? c : null;
    };

    // 1. choose faces
    let work = [];
    this.faces.forEach((f, fi) => {
      const c = test(f, fi), r = this._rec(fi);
      work.push({ r, o: fi, cut: !!c });
    });

    // 2. new vertices on the crossed edges
    const mid = new Map(); // edge -> { v, a, t } (t measured from a)
    const newVerts = new Set();
    for (const w of work) if (w.cut) for (const c of crossings(w.r.f)) {
      if (!c.edge) continue;
      const [a, b] = c.edge, k = key(a, b);
      if (mid.has(k)) continue;
      const v = this.positions.length;
      this.positions.push(c.p.slice());
      side.push(0);
      newVerts.add(v);
      mid.set(k, { v, a, t: side[a] / (side[a] - side[b]) });
    }
    if (!work.some((w) => w.cut)) return { cut: 0, newVerts, origin: this.faces.map((_, i) => i) };
    return { ...this._applyCuts(work, mid, (v) => side[v] === 0), newVerts };
  }

  /**
   * Split faces at new edge vertices. work: [{ r: record, o: old face, cut }], mid: edge key -> { v, a, t },
   * isOn(v): v lies on the cut. Uncut neighbours get the new vertices too.
   */
  _applyCuts(work, mid, isOn) {
    const key = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
    const lerp = (p, q, t) => p.map((x, i) => x + (q[i] - x) * t);
    // rebuild: insert the new vertices in every face using a crossed edge, then split the chosen faces
    const recs = [], origin = [];
    let cut = 0;
    for (const w of work) {
      const src = w.r, len = src.f.length;
      const r = { f: [], mat: src.mat, uv: src.uv ? [] : null, col: {} };
      for (const ch in src.col) r.col[ch] = src.col[ch] ? [] : null;
      const inserted = [];
      for (let i = 0; i < len; i++) {
        const j = (i + 1) % len, a = src.f[i], b = src.f[j];
        r.f.push(a);
        if (r.uv) r.uv.push(src.uv[i].slice());
        for (const ch in r.col) if (r.col[ch]) r.col[ch].push(src.col[ch][i].slice());
        const m = mid.get(key(a, b));
        if (!m) continue;
        const t = m.a === a ? m.t : 1 - m.t;
        inserted.push(r.f.length);
        r.f.push(m.v);
        if (r.uv) r.uv.push(lerp(src.uv[i], src.uv[j], t));
        for (const ch in r.col) if (r.col[ch]) r.col[ch].push(lerp(src.col[ch][i], src.col[ch][j], t).map(Math.round));
      }
      const add = (corners) => { recs.push(this._pick(r, corners)); origin.push(w.o); };
      if (w.cut) {
        const parts = this._splitLoop(r.f, r.f.map((_, i) => i), isOn);
        if (parts.length > 1) { parts.forEach(add); cut++; continue; }
      } else if (len === 3 && inserted.length === 1) { // the end of the cut: keep the neighbour as clean triangles
        const i = inserted[0], op = (i + 2) % 4;
        add([i, (i + 1) % 4, op]); add([op, (i + 3) % 4, i]);
        continue;
      }
      add(r.f.map((_, i) => i));
    }
    this._setRecs(recs);
    return { cut, origin };
  }

  /** Split a face outline (corner list) along the line through its on-cut corners; concave outlines may give 3+ pieces. */
  _splitLoop(f, corners, isOn) {
    const L = corners.length;
    const on = [];
    for (let k = 0; k < L; k++) if (isOn(f[corners[k]])) on.push(k);
    if (on.length < 2 || L < 4) return [corners];
    const P = (k) => this.positions[f[corners[k]]];
    const cutAt = (i, j) => { const take = (a, b) => { const o = [corners[a]]; for (let k = a; k !== b;) { k = (k + 1) % L; o.push(corners[k]); } return o; }; return [take(i, j), take(j, i)]; };
    const apart = (i, j) => { const g = (j - i + L) % L; return g > 1 && g < L - 1; };
    let pair = null;
    if (on.length === 2) pair = apart(on[0], on[1]) ? [on[0], on[1]] : null;
    else {
      // along the cut line, a stretch between neighbouring points is cut when its middle is inside the face
      let far = [0, 0, -1];
      for (const i of on) for (const j of on) { const d = dist2(P(i), P(j)); if (d > far[2]) far = [i, j, d]; }
      const o = P(far[0]), q = P(far[1]), u = [q[0] - o[0], q[1] - o[1], q[2] - o[2]];
      const s = (k) => { const p = P(k); return (p[0] - o[0]) * u[0] + (p[1] - o[1]) * u[1] + (p[2] - o[2]) * u[2]; };
      const sorted = [...on].sort((a, b) => s(a) - s(b));
      const n = [0, 0, 0];
      for (let k = 0; k < L; k++) { const a = P(k), b = P((k + 1) % L); n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); }
      const ax = n.map(Math.abs), drop = ax[0] >= ax[1] && ax[0] >= ax[2] ? 0 : ax[1] >= ax[2] ? 1 : 2, X = (drop + 1) % 3, Y = (drop + 2) % 3;
      const inside = (m) => {
        let w = false;
        for (let k = 0; k < L; k++) { const a = P(k), b = P((k + 1) % L); if ((a[Y] > m[Y]) !== (b[Y] > m[Y]) && m[X] < (b[X] - a[X]) * (m[Y] - a[Y]) / (b[Y] - a[Y]) + a[X]) w = !w; }
        return w;
      };
      for (let k = 0; k + 1 < sorted.length && !pair; k++) {
        const [i, j] = [sorted[k], sorted[k + 1]];
        if (!apart(i, j) || s(j) - s(i) < 1e-10) continue;
        const a = P(i), b = P(j);
        if (inside([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2])) pair = [i, j];
      }
    }
    if (!pair) return [corners];
    const [A, B] = cutAt(...pair);
    return [...this._splitLoop(f, A, isOn), ...this._splitLoop(f, B, isOn)];
  }

  /**
   * Faces a plane (local n·p = d) goes through, connected to edge a-b: the straight loop right round a shape, whatever
   * kind of faces it is made of. @returns {{ faces:Set<number>, segments:[p,p][], verts:Set<number>, closed:boolean }}
   */
  planeLoop(n, d, a, b, eps = 1e-4) {
    const l = Math.hypot(...n) || 1;
    n = n.map((x) => x / l); d /= l;
    const side = this.positions.map((p) => { const s = p[0] * n[0] + p[1] * n[1] + p[2] * n[2] - d; return Math.abs(s) < eps ? 0 : s; });
    const key = (p, q) => (p < q ? p + '_' + q : q + '_' + p);
    const byNode = new Map(), faceNodes = new Map(), at = new Map(), flat = new Map();
    const link = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
    this.faces.forEach((f, fi) => {
      let pos = false, neg = false;
      for (const v of f) { if (side[v] > 0) pos = true; else if (side[v] < 0) neg = true; }
      const nodes = [];
      f.forEach((v, i) => {
        const w = f[(i + 1) % f.length];
        if (side[v] === 0) {
          nodes.push('v' + v); at.set('v' + v, this.positions[v]);
          if (side[w] === 0) { link(flat, 'v' + v, 'v' + w); link(flat, 'v' + w, 'v' + v); } // already cut here
        } else if (side[v] * side[w] < 0) {
          const k = 'e' + key(v, w), t = side[v] / (side[v] - side[w]), p = this.positions[v], q = this.positions[w];
          nodes.push(k); at.set(k, p.map((x, j) => x + (q[j] - x) * t));
        }
      });
      if (!pos || !neg || nodes.length < 2) return;
      faceNodes.set(fi, nodes);
      for (const k of nodes) link(byNode, k, fi);
    });
    const start = side[a] === 0 ? 'v' + a : side[b] === 0 ? 'v' + b : 'e' + key(a, b);
    const seen = new Set([start]), stack = [start], faces = new Set(), verts = new Set();
    while (stack.length) {
      const k = stack.pop();
      if (k[0] === 'v') verts.add(+k.slice(1));
      const next = [...(flat.get(k) || [])];
      for (const fi of byNode.get(k) || []) { faces.add(fi); next.push(...faceNodes.get(fi)); }
      for (const x of next) if (!seen.has(x)) { seen.add(x); stack.push(x); }
    }
    const segments = [];
    for (const fi of faces) {
      const pts = faceNodes.get(fi).map((k) => at.get(k));
      let far = [pts[0], pts[1], -1];
      for (const p of pts) for (const q of pts) { const dd = dist2(p, q); if (dd > far[2]) far = [p, q, dd]; }
      const s = (p) => p.reduce((m, x, j) => m + (x - far[0][j]) * (far[1][j] - far[0][j]), 0);
      pts.sort((p, q) => s(p) - s(q));
      for (let i = 0; i + 1 < pts.length; i += 2) segments.push([pts[i], pts[i + 1]]);
    }
    return { faces, segments, verts };
  }

  /**
   * The run of four-sided faces through edge a-b, as Blender's edge ring: { edges:[[a,b]…] all pointing the same
   * way, faces:[…], closed }. null if no four-sided face uses the edge.
   */
  edgeRing(a, b) {
    const key = (x, y) => (x < y ? x + '_' + y : y + '_' + x);
    const uses = new Map();
    this.faces.forEach((f, fi) => f.forEach((v, i) => { const k = key(v, f[(i + 1) % f.length]); if (!uses.has(k)) uses.set(k, []); uses.get(k).push(fi); }));
    const seen = new Set();
    const walk = (p, q) => {
      const edges = [], faces = [];
      for (;;) {
        const fi = (uses.get(key(p, q)) || []).find((x) => !seen.has(x) && this.faces[x].length === 4);
        if (fi === undefined) return { edges, faces, closed: false };
        seen.add(fi);
        faces.push(fi);
        const f = this.faces[fi], i = f.indexOf(p), next = f[(i + 1) % 4] === q;
        [p, q] = next ? [f[(i + 3) % 4], f[(i + 2) % 4]] : [f[(i + 1) % 4], f[(i + 2) % 4]];
        if (key(p, q) === key(a, b)) return { edges, faces, closed: true };
        edges.push([p, q]);
      }
    };
    const fwd = walk(a, b);
    if (!fwd.faces.length) return null;
    if (fwd.closed) return { edges: [[a, b], ...fwd.edges], faces: fwd.faces, closed: true };
    const back = walk(a, b);
    return { edges: [...back.edges.reverse(), [a, b], ...fwd.edges], faces: [...back.faces.reverse(), ...fwd.faces], closed: false };
  }

  /** Cut a ring (edgeRing) with one line; ts[i] = position along ring.edges[i], 0..1. */
  loopCut(ring, ts) {
    this._sync();
    const key = (x, y) => (x < y ? x + '_' + y : y + '_' + x);
    const mid = new Map(), newVerts = new Set();
    ring.edges.forEach(([a, b], i) => {
      const k = key(a, b);
      if (mid.has(k)) return;
      const t = ts[i], p = this.positions[a], q = this.positions[b], v = this.positions.length;
      this.positions.push(p.map((x, j) => x + (q[j] - x) * t));
      newVerts.add(v);
      mid.set(k, { v, a, t });
    });
    const cut = new Set(ring.faces);
    const work = this.faces.map((_, fi) => ({ r: this._rec(fi), o: fi, cut: cut.has(fi) }));
    return { ...this._applyCuts(work, mid, (v) => newVerts.has(v)), newVerts };
  }

  /** Copy selected faces into a new EditMesh (vertices compacted). */
  extractFaces(faceSet) {
    this._sync();
    const remap = new Map(), pos = [], recs = [];
    for (const fi of [...faceSet].sort((a, b) => a - b)) {
      const r = this._pick(this._rec(fi), this.faces[fi].map((_, c) => c));
      r.f = this.faces[fi].map((v) => { if (!remap.has(v)) { remap.set(v, pos.length); pos.push(this.positions[v].slice()); } return remap.get(v); });
      recs.push(r);
    }
    const m = new EditMesh(pos, []);
    m._setRecs(recs);
    m.smooth = this.smooth; m.autoSmoothAngle = this.autoSmoothAngle; m.weighted = this.weighted;
    if (this.sharp) { m.sharp = this.sharp; m._moveSharp(Object.fromEntries(remap)); }
    return m;
  }

  /** Append another mesh (with an optional transform). */
  append(other, m4 = null, matOffset = 0) {
    this._sync(); other._sync();
    const off = this.positions.length;
    for (const p of other.positions) {
      if (m4) { _a.fromArray(p).applyMatrix4(m4); this.positions.push([_a.x, _a.y, _a.z]); }
      else this.positions.push(p.slice());
    }
    other.faces.forEach((f, i) => {
      const r = other._pick(other._rec(i), f.map((_, c) => c));
      r.f = f.map((v) => v + off);
      r.mat = (r.mat | 0) + matOffset;
      this._pushRec(r);
    });
    if (other.sharp) this.sharp = [...(this.sharp || []), ...other.sharp.map(([a, b]) => [a + off, b + off])];
    if (m4 && m4.determinant() < 0) for (let i = this.faces.length - other.faces.length; i < this.faces.length; i++) this._flipFace(i);
  }
}

function dist2(p, q) { const dx = p[0] - q[0], dy = p[1] - q[1], dz = p[2] - q[2]; return dx * dx + dy * dy + dz * dz; }
/** Triangulate a simple polygon using every corner, including those on straight edges. null if it can't. */
function clipAllCorners(pts) {
  const area = (a, b, c) => (pts[b].x - pts[a].x) * (pts[c].y - pts[a].y) - (pts[b].y - pts[a].y) * (pts[c].x - pts[a].x);
  let total = 0;
  pts.forEach((p, i) => { const q = pts[(i + 1) % pts.length]; total += p.x * q.y - q.x * p.y; });
  const s = total < 0 ? -1 : 1, eps = Math.abs(total) * 1e-9;
  const left = pts.map((_, i) => i), out = [];
  while (left.length > 3) {
    let best = -1, bestQ = 0;
    for (let i = 0; i < left.length; i++) {
      const a = left[(i + left.length - 1) % left.length], b = left[i], c = left[(i + 1) % left.length];
      const ar = area(a, b, c) * s;
      if (ar <= eps) continue;
      if (left.some((v) => v !== a && v !== b && v !== c && area(a, b, v) * s >= -eps && area(b, c, v) * s >= -eps && area(c, a, v) * s > eps)) continue;
      // what remains must not collapse to a line
      let rest = 0;
      const r = left.filter((_, k) => k !== i);
      r.forEach((v, k) => { const w = r[(k + 1) % r.length]; rest += pts[v].x * pts[w].y - pts[w].x * pts[v].y; });
      if (rest * s <= eps) continue;
      const L = Math.max(pts[a].distanceToSquared(pts[b]), pts[b].distanceToSquared(pts[c]), pts[c].distanceToSquared(pts[a]));
      const q = ar / L;
      if (q > bestQ) { bestQ = q; best = i; }
    }
    if (best < 0) return null;
    out.push([left[(best + left.length - 1) % left.length], left[best], left[(best + 1) % left.length]]);
    left.splice(best, 1);
  }
  out.push([...left]);
  return out;
}

function triOk(p, q, r, n) {
  _a.fromArray(p); _b.fromArray(q).sub(_a); _c.fromArray(r).sub(_a);
  return _b.cross(_c).dot(n) > 1e-12;
}

function cloneColors(colors) {
  const out = {};
  for (const ch in colors) out[ch] = colors[ch].map((c) => (c ? c.map((x) => x.slice()) : null));
  return out;
}
