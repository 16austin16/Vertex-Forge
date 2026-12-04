// EditMode — vertex / edge / face editing of one object's EditMesh.
import { startLoopCut } from './loopCut.js';
import { grabVerts } from './grab.js';
import { EditMesh } from '../core/EditMesh.js';
import { cloneShared } from '../core/snapshot.js';
import * as THREE from 'three';

const C_VERT = new THREE.Color(0x111111), C_SEL = new THREE.Color(0xff9a1f);

export class EditMode {
  constructor(app) {
    this.app = app;
    this.obj = null;
    this.selectMode = 'vertex'; // 'vertex' | 'edge' | 'face'
    this.selVerts = new Set();
    this.selEdges = null; // edge mode: Set of 'a_b' keys; null = derived from selVerts
    this.selFaces = new Set();
    this.xray = false;
    this.group = new THREE.Group();
    this.group.name = '__editmode__';
    this.pivot = new THREE.Object3D();
    this.pivot.name = '__edit_pivot__';
    this.modal = null;
    // lines and cages have no faces
    const both = ['inset', 'mergeFaces', 'triangulate', 'loopCut', 'knife', 'knifeCut', 'separate', 'duplicateFaces', 'flip', 'recalcNormals', 'mergeByDistance', 'edgesToLine'], cage = ['extrude', 'deleteSelected', 'subdivide', 'fill', 'merge'];
    for (const k of [...both, ...cage]) {
      const fn = this[k];
      this[k] = (...a) => {
        const p = this.obj?.userData.vf.props;
        if (p?.lattice) { this.app.toast('The points of a cage can only be moved', 'warn'); return; }
        if (p?.lines && both.includes(k)) { this.app.toast('Not for lines: they have points and edges only', 'warn'); return; }
        if (p?.lines && this.lineOps[k]) return this.lineOps[k](...a);
        return fn.apply(this, a);
      };
    }
    this.lineOps = { extrude: () => this._lineExtrude(), deleteSelected: () => this._lineDelete(), subdivide: () => this._lineSplit(), fill: () => this._lineJoin() };
  }

  // ---------- lines ----------
  /** E: a new point joined to every selected one, moved with the mouse. */
  _lineExtrude() {
    const vs = [...this.selectedVertSet()], m = this.mesh;
    if (!vs.length) { this.app.toast('Select a point to continue from', 'warn'); return; }
    const before = m.clone(), news = new Set(vs.map((v) => { const n = m.positions.push(m.positions[v].slice()) - 1; m.faces.push([v, n]); return n; }));
    m._sync();
    this._afterTopologyChange(null, { keepFaces: new Set(), keepVerts: news });
    grabVerts(this.app, news, {
      label: 'Add point',
      onEnd: () => { this._autoMerge(news); this._afterTopologyChange('Add point'); },
      onCancel: () => { this.obj.userData.vf.editMesh = before; this._afterTopologyChange(null, { keepFaces: new Set(), keepVerts: new Set(vs) }); },
    });
  }
  _lineDelete() {
    const m = this.mesh;
    if (this.selectMode === 'edge') {
      const es = new Set(this.selectedEdges().map(([a, b]) => this._ek(a, b)));
      if (!es.size) return;
      if (es.size >= m.faces.length) { this.app.toast('A line needs at least one edge. Delete the object in Object mode instead', 'warn'); return; }
      m.deleteFaces(new Set(m.faces.flatMap((f, i) => (es.has(this._ek(...f)) ? [i] : []))));
    } else {
      const vs = this.selectedVertSet();
      if (!vs.size) return;
      let E = m.faces.map((f) => f.slice());
      for (const v of vs) {
        const nb = [...new Set(E.filter((f) => f.includes(v)).map(([a, b]) => (a === v ? b : a)))];
        E = E.filter((f) => !f.includes(v));
        if (nb.length === 2 && !E.some((f) => f.includes(nb[0]) && f.includes(nb[1]))) E.push(nb); // stays connected
      }
      if (!E.length) { this.app.toast('A line needs at least 2 points. Delete the object in Object mode instead', 'warn'); return; }
      m.faces = E; m.uvs = E.map(() => null); m.faceMat = E.map(() => 0); m.colors = {};
      m.removeUnusedVerts();
    }
    this._afterTopologyChange('Delete', { keepFaces: new Set(), keepVerts: new Set() });
  }
  _lineSplit() {
    const m = this.mesh, sel = this.selectedEdges(), es = new Set((sel.length ? sel : m.edges()).map(([a, b]) => this._ek(a, b))), keep = new Set(this.selectedVertSet()), F = [];
    for (const [a, b] of m.faces) {
      if (!es.has(this._ek(a, b))) { F.push([a, b]); continue; }
      const n = m.positions.push(m.positions[a].map((x, i) => (x + m.positions[b][i]) / 2)) - 1;
      keep.add(n); F.push([a, n], [n, b]);
    }
    m.faces = F; m.uvs = F.map(() => null); m.faceMat = F.map(() => 0); m.colors = {};
    this._afterTopologyChange('Subdivide', { keepFaces: new Set(), keepVerts: keep });
  }
  _lineJoin() {
    const vs = [...this.selectedVertSet()], m = this.mesh;
    if (vs.length !== 2) { this.app.toast('Select 2 points to join', 'warn'); return; }
    if (m.faces.some((f) => f.includes(vs[0]) && f.includes(vs[1]))) { this.app.toast('These points are already joined', 'warn'); return; }
    m.faces.push(vs); m._sync();
    this._afterTopologyChange('Join points', { keepFaces: new Set(), keepVerts: new Set(vs) });
  }
  /** Selected edges as a new line object. */
  edgesToLine() {
    const es = this.selectedEdges();
    if (!es.length) { this.app.toast('Select edges first', 'warn'); return null; }
    const id = new Map(), P = [], at = (v) => { if (!id.has(v)) { id.set(v, P.length); P.push(this.mesh.positions[v].slice()); } return id.get(v); };
    const F = es.map(([a, b]) => [at(a), at(b)]), o = this.obj;
    const n = this.app.addPrimitive('line', { name: o.name + '_line', position: o.position.toArray(), points: [[0, 0, 0], [1, 0, 0]] }, false); // leaves Edit mode
    n.quaternion.copy(o.quaternion); n.scale.copy(o.scale);
    n.userData.vf.editMesh = new EditMesh(P, F);
    this.app.sm.updateGeometry(n);
    this.app.sm.emit('selection', this.app.sm.selection);
    this.app.commit('Edges to line');
    this.app.toast(`Made ${n.name} from ${es.length} edge${es.length > 1 ? 's' : ''}`);
    return n;
  }

  get mesh() { return this.obj?.userData.vf.editMesh; }

  enter(obj) {
    this.obj = obj;
    this._snapFaceData();
    this.selVerts.clear(); this.selFaces.clear();
    this._faceAfter = !!obj.userData.vf.props.lines && this.selectMode === 'face'; // lines have no faces
    if (this._faceAfter) this.selectMode = 'vertex';
    obj.add(this.group);
    this.app.viewport.overlays.add(this.pivot);
    this.rebuildOverlay();
  }

  exit() {
    this.cancelModal();
    this.obj?.remove(this.group);
    this.app.viewport.overlays.remove(this.pivot);
    this.clearOverlay();
    if (this._faceAfter) { this.selectMode = 'face'; this._faceAfter = false; }
    this.obj = null;
  }

  setSelectMode(m) {
    if (m === 'face' && this.obj?.userData.vf.props.lines) { this.app.toast('Not for lines: they have points and edges only', 'warn'); return; }
    if (m === 'face') this._openOnly = false;
    if (m === this.selectMode) return;
    // convert selection
    if (m === 'face') this.selFaces = this.selectedFaceSet();
    else if (this.selectMode === 'face') {
      this.selVerts = this.selectedVertSet();
      this.selEdges = new Set([...this.selFaces].flatMap((fi) => { const f = this.mesh.faces[fi]; return f.map((v, i) => this._ek(v, f[(i + 1) % f.length])); }));
    } else if (m === 'edge' && this.selectMode === 'vertex') this.selEdges = null;
    this.selectMode = m;
    this.rebuildOverlay();
    this.app.events.emit('editSelection');
  }

  selectedVertSet() {
    if (this.selectMode !== 'face') return new Set(this.selVerts);
    const s = new Set();
    for (const fi of this.selFaces) for (const v of this.mesh.faces[fi]) s.add(v);
    return s;
  }

  selectedFaceSet() {
    if (this.selectMode === 'face') return new Set(this.selFaces);
    const s = new Set(), es = this._edgeSet();
    if (es) { this.mesh.faces.forEach((f, i) => { if (f.every((v, k) => es.has(this._ek(v, f[(k + 1) % f.length])))) s.add(i); }); return s; }
    this.mesh.faces.forEach((f, i) => { if (f.every((v) => this.selVerts.has(v))) s.add(i); });
    return s;
  }

  selectedEdges() {
    const es = this._edgeSet();
    if (es) return this.mesh.edges().filter(([a, b]) => es.has(this._ek(a, b)));
    const vs = this.selectedVertSet();
    return this.mesh.edges().filter(([a, b]) => vs.has(a) && vs.has(b));
  }

  // ---------- overlays ----------
  clearOverlay() {
    for (const c of [...this.group.children]) { this.group.remove(c); c.geometry?.dispose(); c.material?.dispose(); }
  }

  rebuildOverlay() {
    if (!this.obj) return;
    this.clearOverlay();
    const m = this.mesh;
    const vs = this.selectedVertSet();
    const depthTest = !this.xray;

    // edges
    const edges = m.edges();
    const ep = new Float32Array(edges.length * 6), ec = new Float32Array(edges.length * 6);
    const es = this._edgeSet();
    edges.forEach(([a, b], i) => {
      ep.set(m.positions[a], i * 6); ep.set(m.positions[b], i * 6 + 3);
      const sel = es ? es.has(this._ek(a, b)) : vs.has(a) && vs.has(b);
      const c = sel ? C_SEL : C_VERT;
      ec.set([c.r, c.g, c.b, c.r, c.g, c.b], i * 6);
    });
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(ep, 3));
    eg.setAttribute('color', new THREE.BufferAttribute(ec, 3));
    const lines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ vertexColors: true, depthTest, transparent: true, opacity: 0.9 }));
    lines.renderOrder = 3; lines.raycast = () => {};
    this.group.add(lines);

    // vertices
    if (this.selectMode !== 'face') {
      const pp = new Float32Array(m.positions.length * 3), pc = new Float32Array(m.positions.length * 3);
      m.positions.forEach((p, i) => { pp.set(p, i * 3); const c = vs.has(i) ? C_SEL : C_VERT; pc.set([c.r, c.g, c.b], i * 3); });
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(pp, 3));
      pg.setAttribute('color', new THREE.BufferAttribute(pc, 3));
      const pts = new THREE.Points(pg, new THREE.PointsMaterial({ size: 6, sizeAttenuation: false, vertexColors: true, depthTest, transparent: true }));
      pts.renderOrder = 4; pts.raycast = () => {};
      this.group.add(pts);
    } else {
      // face dots
      const fd = new Float32Array(m.faces.length * 3), fc = new Float32Array(m.faces.length * 3);
      const c = new THREE.Vector3();
      m.faces.forEach((_, i) => { m.faceCenter(i, c); fd.set([c.x, c.y, c.z], i * 3); const col = this.selFaces.has(i) ? C_SEL : C_VERT; fc.set([col.r, col.g, col.b], i * 3); });
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(fd, 3));
      pg.setAttribute('color', new THREE.BufferAttribute(fc, 3));
      const pts = new THREE.Points(pg, new THREE.PointsMaterial({ size: 5, sizeAttenuation: false, vertexColors: true, depthTest, transparent: true }));
      pts.renderOrder = 4; pts.raycast = () => {};
      this.group.add(pts);
    }

    // selected faces highlight
    const fs = this.selectedFaceSet();
    if (fs.size) {
      const pos = [];
      for (const fi of fs) {
        const f = m.faces[fi];
        for (const t of m.triangulateCorners(fi)) for (const c of t) pos.push(...m.positions[f[c]]);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const hl = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xff9a1f, transparent: true, opacity: 0.28, depthTest, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
      hl.renderOrder = 2; hl.raycast = () => {};
      this.group.add(hl);
    }

    this.updatePivot();
    this.app.viewport.requestRender();
  }

  updatePivot() {
    const vs = this.selectedVertSet();
    const gizmo = this.app.viewport.gizmo;
    this.app.events.emit('transform'); // Location fields follow the selection
    if (!vs.size) { if (gizmo.object === this.pivot) gizmo.detach(); return; }
    const c = new THREE.Vector3();
    for (const v of vs) c.add(new THREE.Vector3().fromArray(this.mesh.positions[v]));
    c.divideScalar(vs.size);
    this.obj.updateMatrixWorld();
    c.applyMatrix4(this.obj.matrixWorld);
    this.pivot.position.copy(c);
    this.pivot.quaternion.copy(this.obj.getWorldQuaternion(new THREE.Quaternion()));
    this.pivot.scale.set(1, 1, 1);
    this.pivot.updateMatrixWorld();
    if (this.app.tool !== 'select') gizmo.attach(this.pivot);
  }

  /** What is selected and where (world, middle of its vertices): { label, position, count, detail } or null. */
  selectionInfo() {
    if (!this.obj) return null;
    const vs = [...this.selectedVertSet()];
    if (!vs.length) return null;
    this.obj.updateMatrixWorld();
    const P = new Map(vs.map((v) => [v, new THREE.Vector3().fromArray(this.mesh.positions[v]).applyMatrix4(this.obj.matrixWorld)]));
    const position = [...P.values()].reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(vs.length);
    let label = `${vs.length} vertices`, detail = '';
    if (vs.length === 1) label = 'Vertex';
    else if (this.selectMode === 'face') {
      label = this.selFaces.size === 1 ? 'Face' : `${this.selFaces.size} faces`;
      let area = 0;
      for (const fi of this.selFaces) { const f = this.mesh.faces[fi]; for (const t of this.mesh.triangulateCorners(fi)) { const [a, b, c] = t.map((k) => P.get(f[k])); area += b.clone().sub(a).cross(c.clone().sub(a)).length() / 2; } }
      detail = `area ${area.toFixed(3)} m²`;
    } else if (vs.length === 2) {
      const [a, b] = [...P.values()];
      if (this.selectMode === 'edge') label = 'Edge';
      detail = `${this.selectMode === 'edge' ? 'length' : 'distance'} ${a.distanceTo(b).toFixed(3)} m`;
    } else if (this.selectMode === 'edge') label = 'Edges';
    return { label, position: position.toArray(), count: vs.length, detail };
  }

  /** Move the selection so its middle is at a world position. */
  setSelectionPosition(pos) {
    const info = this.selectionInfo();
    if (!info || !pos.every(Number.isFinite)) return;
    const d = new THREE.Vector3().fromArray(pos).sub(new THREE.Vector3().fromArray(info.position));
    const inv = this.obj.matrixWorld.clone().invert(), p = new THREE.Vector3();
    for (const v of this.selectedVertSet()) { p.fromArray(this.mesh.positions[v]).applyMatrix4(this.obj.matrixWorld).add(d).applyMatrix4(inv); this.mesh.positions[v] = p.toArray(); }
    this.app.sm.updateGeometry(this.obj);
    this.rebuildOverlay();
    this.app.commit('Move vertices');
  }

  // ---------- gizmo-driven transform ----------
  beginTransform() {
    const vs = this.selectedVertSet();
    this.obj.updateMatrixWorld();
    this._xf = {
      verts: [...vs],
      startWorld: [...vs].map((v) => new THREE.Vector3().fromArray(this.mesh.positions[v]).applyMatrix4(this.obj.matrixWorld)),
      pivotInv: this.pivot.matrixWorld.clone().invert(),
      objInv: this.obj.matrixWorld.clone().invert(),
    };
  }

  applyTransform() {
    if (!this._xf) return;
    this.pivot.updateMatrixWorld();
    const M = new THREE.Matrix4().multiplyMatrices(this.pivot.matrixWorld, this._xf.pivotInv);
    const v = new THREE.Vector3();
    this._xf.verts.forEach((vi, i) => {
      const each = this.app.snap.drag?.each; // snapping each corner by itself
      if (each) v.copy(this._xf.startWorld[i]).add(each[i]).applyMatrix4(this._xf.objInv);
      else v.copy(this._xf.startWorld[i]).applyMatrix4(M).applyMatrix4(this._xf.objInv);
      this.mesh.positions[vi] = [v.x, v.y, v.z];
    });
    this.app.sm.updateGeometry(this.obj);
    this.rebuildOverlay();
  }

  endTransform() {
    if (!this._xf) return;
    const moved = this._xf.verts;
    this._xf = null;
    this._autoMerge(moved);
    this.app.commit('Move vertices');
  }

  // ---------- picking ----------
  _visible(worldPos) {
    if (this.xray) return true;
    const vp = this.app.viewport;
    const dir = worldPos.clone().sub(vp.camera.position);
    const d = dir.length();
    vp.raycaster.set(vp.camera.position, dir.normalize());
    const hit = vp.raycaster.intersectObject(this.obj, false)[0];
    return !hit || hit.distance >= d - Math.max(1e-3, d * 1e-3);
  }

  /** Screen x, y and clip-space w of every vertex (w <= near: behind the camera). */
  _screen() {
    const vp = this.app.viewport, cam = vp.camera, r = vp.dom.getBoundingClientRect();
    cam.updateMatrixWorld();
    this.obj.updateMatrixWorld();
    const e = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).multiply(this.obj.matrixWorld).elements;
    const P = this.mesh.positions, S = new Float64Array(P.length * 3);
    for (let i = 0; i < P.length; i++) {
      const [x, y, z] = P[i], w = e[3] * x + e[7] * y + e[11] * z + e[15];
      S[i * 3] = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w + 1) / 2 * r.width;
      S[i * 3 + 1] = (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w) / 2 * r.height;
      S[i * 3 + 2] = w;
    }
    const at = (p) => { const [x, y, z] = p, w = e[3] * x + e[7] * y + e[11] * z + e[15]; return { x: ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w + 1) / 2 * r.width, y: (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w) / 2 * r.height, w }; };
    return { S, near: cam.near, at };
  }

  /** Can this point be seen? Other solid objects hide it too, as they do on screen. */
  _seen(worldPos) {
    if (this.xray) return true;
    if (!this._visible(worldPos)) return false;
    const vp = this.app.viewport, dir = worldPos.clone().sub(vp.camera.position), d = dir.length();
    vp.raycaster.set(vp.camera.position, dir.divideScalar(d || 1));
    const solid = this.app.sm.objects.filter((o) => o !== this.obj && o.visible && ![].concat(o.material).some((m) => m?.transparent));
    const hit = vp.raycaster.intersectObjects(solid, false)[0];
    return !hit || hit.distance >= d - Math.max(5e-3, d * 2e-3);
  }

  /** The candidate nearest the mouse that can be seen there; among equally near ones, the closest to the camera. */
  _nearest(list, mw) {
    list.sort((p, q) => p.d - q.d);
    for (let i = 0; i < list.length && i < 40;) {
      const tier = list.slice(i).filter((x) => x.d <= list[i].d + 1.5).sort((p, q) => p.w - q.w);
      for (const x of tier) if (this._seen(x.p.applyMatrix4(mw))) return x;
      i += tier.length;
    }
    return null;
  }

  pickVertexAt(mx, my, radius = 14) {
    const { S, near } = this._screen(), list = [];
    this.mesh.positions.forEach((p, i) => {
      if (S[i * 3 + 2] <= near) return;
      const d = Math.hypot(S[i * 3] - mx, S[i * 3 + 1] - my);
      if (d < radius) list.push({ d, w: S[i * 3 + 2], p: new THREE.Vector3().fromArray(p), i });
    });
    return this._nearest(list, this.obj.matrixWorld)?.i ?? -1;
  }

  pickEdgeAt(mx, my, radius = 12) {
    const { S, near, at } = this._screen(), P = this.mesh.positions, list = [];
    for (const [i, j] of this.mesh.edges()) {
      let wa = S[i * 3 + 2], wb = S[j * 3 + 2];
      if (wa <= near && wb <= near) continue;
      let ax = S[i * 3], ay = S[i * 3 + 1], bx = S[j * 3], by = S[j * 3 + 1], u0 = 0, u1 = 1;
      if (wa <= near || wb <= near) { // runs past the camera: use the part in front of it
        const c = (near * 1.01 - wa) / (wb - wa), q = at(P[i].map((x, k) => x + (P[j][k] - x) * c));
        if (wa <= near) { u0 = c; wa = q.w; ax = q.x; ay = q.y; } else { u1 = c; wb = q.w; bx = q.x; by = q.y; }
      }
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((mx - ax) * dx + (my - ay) * dy) / l2)) : 0;
      const d = Math.hypot(ax + t * dx - mx, ay + t * dy - my);
      if (d >= radius) continue;
      const u = u0 + (u1 - u0) * (t * wa / (wb + t * (wa - wb))); // the spot under the mouse, perspective-correct
      list.push({ d, w: wa * wb / (wb + t * (wa - wb)), p: new THREE.Vector3().fromArray(P[i].map((x, k) => x + (P[j][k] - x) * u)), e: [i, j] });
    }
    return this._nearest(list, this.obj.matrixWorld)?.e || null;
  }

  click(e, mode) {
    const vp = this.app.viewport;
    const r = vp.dom.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    let changed = false;
    if (this.selectMode === 'vertex') {
      const v = this.pickVertexAt(mx, my);
      changed = this._applySel(this.selVerts, v >= 0 ? [v] : [], mode);
    } else if (this.selectMode === 'edge') {
      const hit = this.pickEdgeAt(mx, my);
      changed = this._applyEdges(hit ? [hit] : [], mode);
    } else {
      const hit = vp.pickObject(e, [this.obj]);
      const fi = hit ? this.obj.geometry.userData.triFace[hit.faceIndex] : -1;
      changed = this._applySel(this.selFaces, fi >= 0 ? [fi] : [], mode);
    }
    if (changed) { this.rebuildOverlay(); this.app.events.emit('editSelection'); }
  }

  boxSelect(rect, mode) {
    const m = this.mesh;
    const { S, near, at } = this._screen();
    const mw = this.obj.matrixWorld;
    const inBox = (x, y, w) => w > near && x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1;
    const occlusion = m.positions.length < 20000;
    const c = new THREE.Vector3();
    if (this.selectMode === 'face') {
      const hits = [];
      m.faces.forEach((_, i) => { m.faceCenter(i, c); const q = at(c.toArray()); if (inBox(q.x, q.y, q.w) && (!occlusion || this._visible(c.clone().applyMatrix4(mw)))) hits.push(i); });
      this._applySel(this.selFaces, hits, mode);
    } else {
      const hits = [];
      m.positions.forEach((p, i) => { if (inBox(S[i * 3], S[i * 3 + 1], S[i * 3 + 2]) && (!occlusion || this._visible(c.fromArray(p).applyMatrix4(mw).clone()))) hits.push(i); });
      if (this.selectMode === 'edge') { const set = new Set(hits); this._applyEdges(m.edges().filter(([a, b]) => set.has(a) && set.has(b)), mode); }
      else this._applySel(this.selVerts, hits, mode);
    }
    this.rebuildOverlay();
    this.app.events.emit('editSelection');
  }

  // ---------- edge selection: real edges, so two opposite edges of a face don't select the whole face ----------
  _ek(a, b) { return a < b ? a + '_' + b : b + '_' + a; }

  /** Selected edge keys, or null when the selection came from vertices (then: edges with both ends selected). */
  _edgeSet() {
    if (this.selectMode !== 'edge' || !this.selEdges) return null;
    const vs = new Set();
    for (const k of this.selEdges) for (const v of k.split('_')) vs.add(+v);
    if (vs.size !== this.selVerts.size || [...vs].some((v) => !this.selVerts.has(v))) { this.selEdges = null; return null; } // changed elsewhere
    return this.selEdges;
  }

  setEdges(list) {
    this.selEdges = new Set(list.map(([a, b]) => this._ek(a, b)));
    this.selVerts = new Set(list.flat());
  }

  _applyEdges(list, mode) {
    this._openOnly = false;
    const cur = new Set(mode === 'replace' ? [] : this.selectedEdges().map(([a, b]) => this._ek(a, b)));
    const all = list.length > 0 && list.every(([a, b]) => cur.has(this._ek(a, b)));
    for (const [a, b] of list) { const k = this._ek(a, b); if (mode === 'remove' || (mode === 'toggle' && all)) cur.delete(k); else cur.add(k); }
    this.setEdges([...cur].map((k) => k.split('_').map(Number)));
    return true;
  }

  _applySel(set, items, mode, group = false) {
    this._openOnly = false;
    const before = set.size;
    if (mode === 'replace') { set.clear(); items.forEach((i) => set.add(i)); return true; }
    if (mode === 'add') { items.forEach((i) => set.add(i)); return set.size !== before; }
    if (mode === 'remove') { items.forEach((i) => set.delete(i)); return true; }
    if (mode === 'toggle') {
      if (group && items.length && items.every((i) => set.has(i))) items.forEach((i) => set.delete(i));
      else if (group) items.forEach((i) => set.add(i));
      else items.forEach((i) => (set.has(i) ? set.delete(i) : set.add(i)));
      return true;
    }
    return false;
  }

  selectAll() {
    this._openOnly = false;
    this.selEdges = null;
    if (this.selectMode === 'face') {
      if (this.selFaces.size === this.mesh.faces.length) this.selFaces.clear();
      else this.mesh.faces.forEach((_, i) => this.selFaces.add(i));
    } else {
      if (this.selVerts.size === this.mesh.positions.length) this.selVerts.clear();
      else this.mesh.positions.forEach((_, i) => this.selVerts.add(i));
    }
    this.rebuildOverlay();
    this.app.events.emit('editSelection');
  }

  /** Edges used by exactly one face: [[a,b],...]. */
  openEdges() {
    const c = new Map();
    for (const f of this.mesh.faces) f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = a < b ? a + '_' + b : b + '_' + a; c.set(k, (c.get(k) || 0) + 1); });
    return [...c].filter(([, n]) => n === 1).map(([k]) => k.split('_').map(Number));
  }

  /**
   * Select everything like the selection.
   * kind: 'y' | 'x' | 'z' = level with it on that world axis (vertices / edges), 'plane' = faces on the same plane,
   * 'facing' = faces facing the same way, 'open' = every open edge. From open edges, only open edges are added.
   */
  selectSimilar(kind, tol = 0.001) {
    const m = this.mesh, done = (n, what) => {
      this.rebuildOverlay();
      this.app.events.emit('editSelection');
      this.app.toast(n ? `Selected ${n} ${what}` : `No ${what} found`, n ? 'ok' : 'warn');
      return n;
    };
    this.obj.updateMatrixWorld();
    const W = m.positions.map((p) => new THREE.Vector3().fromArray(p).applyMatrix4(this.obj.matrixWorld));
    if (kind === 'open') {
      const open = this.openEdges();
      if (this.selectMode !== 'edge') this.setSelectMode('edge');
      this.setEdges(open);
      this._openOnly = true;
      return done(open.length, 'open edges');
    }
    if (kind === 'plane' || kind === 'facing') {
      const fs = [...this.selectedFaceSet()];
      if (!fs.length) { this.app.toast('Select a face first', 'warn'); return 0; }
      const nm = new THREE.Matrix3().getNormalMatrix(this.obj.matrixWorld), N = (fi) => m.faceNormal(fi, new THREE.Vector3()).applyMatrix3(nm).normalize();
      const planes = fs.map((fi) => { const n = N(fi); return { n, d: n.dot(W[m.faces[fi][0]]) }; });
      const out = new Set();
      m.faces.forEach((f, fi) => {
        const n = N(fi);
        if (planes.some((p) => n.dot(p.n) > 0.9998 && (kind === 'facing' || f.every((v) => Math.abs(p.n.dot(W[v]) - p.d) <= tol)))) out.add(fi);
      });
      if (this.selectMode !== 'face') this.setSelectMode('face');
      this.selFaces = out;
      return done(out.size, 'faces');
    }
    const vs = this.selectedVertSet();
    if (!vs.size) { this.app.toast('Select a vertex or an edge first', 'warn'); return 0; }
    const levels = [...new Set([...vs].map((v) => W[v][kind]))];
    const level = (v) => levels.some((l) => Math.abs(W[v][kind] - l) <= tol);
    if (this.selectMode === 'vertex') {
      this.selVerts = new Set(W.map((_, v) => v).filter(level));
      return done(this.selVerts.size, 'vertices');
    }
    // edges: both ends on the same level
    const flat = ([a, b]) => Math.abs(W[a][kind] - W[b][kind]) <= tol && level(a);
    const key = ([a, b]) => (a < b ? a + '_' + b : b + '_' + a);
    const open = this.openEdges(), openKeys = new Set(open.map(key));
    const picked = this.selectedEdges();
    const onlyOpen = this.selectMode === 'edge' && picked.length > 0 && picked.every((e) => openKeys.has(key(e)));
    const list = (onlyOpen ? open : m.edges()).filter(flat);
    if (this.selectMode !== 'edge') this.setSelectMode('edge');
    this.setEdges(list);
    this._openOnly = onlyOpen;
    return done(list.length, `${onlyOpen ? 'open ' : ''}edges`);
  }

  /** Menu of selectSimilar choices. */
  similarItems() {
    const it = (label, kind) => ({ label, action: () => this.selectSimilar(kind) });
    return [it('Same Height (Y)', 'y'), it('Same X', 'x'), it('Same Z', 'z'), { separator: true }, it('Faces on the Same Plane', 'plane'), it('Faces Facing the Same Way', 'facing'), { separator: true }, it('All Open Edges', 'open')];
  }

  selectLinked() {
    const m = this.mesh;
    const vs = this.selectedVertSet();
    const vf = m.vertexFaces();
    const stack = [...vs];
    while (stack.length) {
      const v = stack.pop();
      for (const fi of vf[v]) for (const w of m.faces[fi]) if (!vs.has(w)) { vs.add(w); stack.push(w); }
    }
    if (this.selectMode === 'face') m.faces.forEach((f, i) => { if (f.every((v) => vs.has(v))) this.selFaces.add(i); });
    else { this.selVerts = vs; this.selEdges = null; }
    this.rebuildOverlay();
    this.app.events.emit('editSelection');
  }

  // ---------- operations ----------
  /** Remember which face has which collision material, so any operation that renumbers faces can put them back. */
  _snapFaceData() {
    const f = this.obj?.userData.vf.props.fivem;
    this._faceData = f?.faceCollisionMaterials ? { mesh: this.mesh, main: f.collisionMaterial, list: this.mesh.faces.map((face, i) => ({ face, mat: f.faceCollisionMaterials[i] ?? f.collisionMaterial, c: this.mesh.faceCenter(i).clone(), n: this.mesh.faceNormal(i).clone() })) } : null;
  }

  /** Faces kept by an operation keep their material; new ones take that of the nearest old face pointing the same way. */
  _restoreFaceData() {
    const f = this.obj.userData.vf.props.fivem, d = this._faceData;
    if (d && f?.faceCollisionMaterials && _remapped !== this.obj) {
      const byRef = new Map(d.list.map((x) => [x.face, x.mat])), out = {};
      this.mesh.faces.forEach((face, i) => {
        let mat = byRef.get(face);
        if (mat === undefined) {
          const c = this.mesh.faceCenter(i), n = this.mesh.faceNormal(i);
          let best = Infinity;
          for (const x of d.list) { const s = x.c.distanceToSquared(c) + (1 - x.n.dot(n)) * 4; if (s < best) { best = s; mat = x.mat; } }
        }
        if (mat !== undefined && mat !== f.collisionMaterial) out[i] = mat;
      });
      f.faceCollisionMaterials = out;
    }
    _remapped = null;
    this._snapFaceData();
  }

  _afterTopologyChange(label, { keepFaces = null, keepVerts = null } = {}) {
    this._restoreFaceData();
    this.app.sm.updateGeometry(this.obj);
    if (keepFaces) this.selFaces = keepFaces;
    if (keepVerts) { this.selVerts = keepVerts; this.selEdges = null; }
    this.rebuildOverlay();
    this.app.events.emit('editSelection');
    if (label) this.app.commit(label);
  }

  deleteSelected() {
    const before = this.mesh.faces.length, gone = new Set();
    if (this.selectMode === 'face') { for (const fi of this.selectedFaceSet()) gone.add(fi); this.mesh.deleteFaces(gone); }
    else if (this.selectMode === 'edge') {
      // delete faces that use a selected edge, then loose verts
      const es = new Set(this.selectedEdges().map(([a, b]) => a + '_' + b));
      const fs = new Set();
      this.mesh.faces.forEach((f, fi) => f.forEach((a, i) => { const b = f[(i + 1) % f.length]; if (es.has(a < b ? a + '_' + b : b + '_' + a)) fs.add(fi); }));
      for (const fi of fs) gone.add(fi);
      this.mesh.deleteFaces(fs);
    } else {
      const vs = this.selectedVertSet();
      this.mesh.faces.forEach((f, fi) => { if (f.some((v) => vs.has(v))) gone.add(fi); });
      this.mesh.deleteVerts(vs);
    }
    if (before - gone.size === this.mesh.faces.length) remapFaceData(this.obj, [...Array(before).keys()].filter((i) => !gone.has(i)));
    this._afterTopologyChange('Delete', { keepFaces: new Set(), keepVerts: new Set() });
  }

  extrude(distance = null) {
    const fs = this._openOnly ? new Set() : this.selectedFaceSet(); // open edges picked by Select Similar stay edges
    if (!fs.size) { this.extrudeEdges(); return; }
    const res = this.mesh.extrudeFaces(fs);
    if (this.selectMode === 'face') this.selFaces = fs; else this.selVerts = res.verts;
    if (distance != null) {
      this.mesh.translateVerts(res.verts, res.normal.map((n) => n * distance));
      this._afterTopologyChange('Extrude');
      return;
    }
    this._afterTopologyChange(null);
    this.startNormalDrag(res.verts, new THREE.Vector3().fromArray(res.normal), 'Extrude');
  }

  /** Pull selected edges out into new faces; the mouse moves the new edge. */
  extrudeEdges() {
    let edges = this.selectedEdges();
    if (this._openOnly) { const open = new Set(this.openEdges().map(([a, b]) => (a < b ? a + '_' + b : b + '_' + a))); edges = edges.filter(([a, b]) => open.has(a < b ? a + '_' + b : b + '_' + a)); }
    if (!edges.length) { this.app.toast('Select an edge (or faces) to extrude', 'warn'); return; }
    const before = this.mesh.clone(), selV = new Set(this.selVerts);
    const r = this.mesh.extrudeEdges(edges);
    this._afterTopologyChange(null, { keepFaces: new Set(), keepVerts: new Set(r.verts) });
    if (this.selectMode === 'edge') this.setEdges(edges.map(([a, b]) => [r.map.get(a), r.map.get(b)]));
    grabVerts(this.app, r.verts, {
      label: 'Extrude edge',
      onEnd: () => { this.mesh.continueUVs(r); this._autoMerge(r.verts); this._afterTopologyChange('Extrude edge'); },
      onCancel: () => { this.obj.userData.vf.editMesh = before; this._afterTopologyChange(null, { keepFaces: new Set(), keepVerts: selV }); },
    });
  }

  /** G: move the selection with the mouse. */
  grab() {
    const vs = this.selectedVertSet();
    if (!vs.size) { this.app.toast('Select something to move', 'warn'); return; }
    grabVerts(this.app, vs, { onEnd: () => { this._autoMerge(vs); this.rebuildOverlay(); this.app.commit('Move vertices'); } });
  }

  inset(amount = 0.2) {
    const fs = this.selectedFaceSet();
    if (!fs.size) { this.app.toast('Inset needs selected faces', 'warn'); return; }
    const nv = this.mesh.insetFaces(fs, amount);
    this._afterTopologyChange('Inset', { keepFaces: fs, keepVerts: nv });
  }

  fill() {
    const vs = [...this.selectedVertSet()];
    if (vs.length < 3) { this.app.toast('Select 3+ vertices to fill', 'warn'); return; }
    const fi = this.mesh.fillFromVerts(vs);
    if (fi < 0) { this.app.toast('Could not fill: the vertices are in a line, or they already have a face', 'warn', 5000); return; }
    this._afterTopologyChange('Fill', { keepFaces: new Set([fi]) });
  }

  merge() {
    const vs = this.selectedVertSet();
    if (vs.size < 2) return;
    this.mesh.mergeVerts(vs);
    this._afterTopologyChange('Merge', { keepFaces: new Set(), keepVerts: new Set() });
  }

  /** Selected vertices plus any that lie on an edge between two selected ones. */
  _vertsOnSelection(dist, vs) {
    const P = this.mesh.positions, out = new Set(vs), a = new THREE.Vector3(), b = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Vector3(), l = new THREE.Line3(a, b);
    for (const [i, j] of this.selectedEdges()) {
      a.fromArray(P[i]); b.fromArray(P[j]);
      P.forEach((q, v) => { if (!out.has(v)) { l.closestPointToPoint(p.fromArray(q), true, c); if (c.distanceTo(p) <= dist) out.add(v); } });
    }
    return out;
  }

  _joinAfterMerge(dist, vs) { return this.mesh.joinVertsToEdges(dist, null); } // merging renumbers vertices, so check them all

  /** Auto-merge: after moving or extruding, weld the moved vertices onto vertices and edges they now touch. */
  _autoMerge(verts) {
    if (!this.app.settings.get('autoMerge') || this.obj.userData.vf.props.lattice) return;
    const P = this.mesh.positions, dist = 0.001, moved = new Set(verts), map = new Map();
    for (const v of moved) {
      const p = P[v];
      for (let i = 0; i < P.length; i++) {
        if (i === v || (moved.has(i) && i > v) || map.has(i)) continue;
        if (Math.hypot(p[0] - P[i][0], p[1] - P[i][1], p[2] - P[i][2]) <= dist) { map.set(v, i); break; }
      }
    }
    const r = this.obj.userData.vf.props.lines ? { joined: 0, origin: this.mesh.faces.map((_, i) => i) } : this.mesh.joinVertsToEdges(dist, new Set([...moved].filter((v) => !map.has(v))));
    remapFaceData(this.obj, r.origin);
    if (map.size) this.mesh._collapseWithMap(map);
    if (!map.size && !r.joined) return;
    this._afterTopologyChange(null, map.size ? { keepFaces: new Set(), keepVerts: new Set() } : { keepFaces: new Set() });
    this.app.toast(`Auto-merge: ${[map.size && `${map.size} merged`, r.joined && `${r.joined} joined to edges`].filter(Boolean).join(', ')}`);
  }

  mergeByDistance(dist = 0.001) {
    const vs = this.selectedVertSet();
    const n = this.mesh.mergeByDistance(dist, vs.size ? vs : null);
    // vertices lying on an edge are joined to it. With a selection: those, or any on the selected edges.
    const r = n ? this._joinAfterMerge(dist, vs) : this.mesh.joinVertsToEdges(dist, vs.size ? this._vertsOnSelection(dist, vs) : null);
    remapFaceData(this.obj, r.origin);
    const parts = [n && `merged ${n} duplicate${n === 1 ? '' : 's'}`, r.joined && `joined ${r.joined} ${r.joined === 1 ? 'vertex' : 'vertices'} to the edge${r.joined === 1 ? '' : 's'} under ${r.joined === 1 ? 'it' : 'them'}`].filter(Boolean);
    const text = parts.join(', ');
    this.app.toast(text ? text[0].toUpperCase() + text.slice(1) : `Nothing to merge: no ${vs.size ? 'selected ' : ''}vertices are within ${dist * 1000} mm of each other or of an edge. Use Merge (M) to join the selected ones anyway.`, text ? 'ok' : 'warn', 5000);
    if (!text) return;
    this._afterTopologyChange('Merge by distance', { keepFaces: new Set(), keepVerts: new Set() });
  }

  subdivide() {
    const fs = this.selectedFaceSet();
    this.mesh.subdivideFaces(fs.size ? fs : null);
    this._afterTopologyChange('Subdivide', { keepFaces: new Set(), keepVerts: new Set() });
  }

  mergeFaces() {
    const fs = this.selectedFaceSet();
    if (fs.size < 2) { this.app.toast('Select 2+ connected faces to merge', 'warn'); return; }
    const r = this.mesh.dissolveFaces(fs);
    const why = [r.nonPlanar && `${r.nonPlanar} not flat (faces point different ways)`, r.skipped && `${r.skipped} with holes or a pinched outline`].filter(Boolean).join(', ');
    if (!r.merged) { this.app.toast('Could not merge: ' + (why || 'selection must be connected') + '. Only flat, connected faces with one outline can be merged.', 'warn', 6000); return; }
    if (why) this.app.toast(`Merged ${r.merged} region(s); skipped ${why}`, 'warn', 5000);
    else this.app.toast(`Merged into ${r.merged} face${r.merged > 1 ? 's' : ''}`);
    this._afterTopologyChange('Merge faces', { keepFaces: r.faces, keepVerts: new Set(r.faces.size ? [...r.faces].flatMap((fi) => this.mesh.faces[fi]) : []) });
  }

  triangulate() {
    const fs = this.selectedFaceSet();
    const out = this.mesh.triangulateFaces(fs.size ? fs : null);
    this._afterTopologyChange('Triangulate', { keepFaces: out, keepVerts: this.selectedVertSet() });
  }

  /** Move selected faces into a new object (like Blender's Separate → Selection). */
  separate() {
    const fs = this.selectedFaceSet();
    if (!fs.size) { this.app.toast('Select faces to separate', 'warn'); return; }
    const obj = this.obj;
    const part = this.mesh.extractFaces(fs);
    this.mesh.deleteFaces(fs);
    this.app.sm.updateGeometry(obj);
    const vf = obj.userData.vf;
    const n = this.app.sm.addMesh(part, { name: obj.name + '_part', mats: cloneShared(vf.mats), props: vf.props });
    n.position.copy(obj.position); n.quaternion.copy(obj.quaternion); n.scale.copy(obj.scale);
    this._afterTopologyChange(null, { keepFaces: new Set(), keepVerts: new Set() });
    this.app.commit('Separate');
    this.app.toast(`Separated ${fs.size} face(s) into "${n.name}"`);
  }

  duplicateFaces() {
    const fs = this.selectedFaceSet();
    if (!fs.size) return;
    const part = this.mesh.extractFaces(fs);
    const off = this.mesh.positions.length, first = this.mesh.faces.length;
    this.mesh.append(part);
    const newFaces = new Set(part.faces.map((_, i) => first + i));
    const newVerts = new Set(part.positions.map((_, i) => off + i));
    this.selectMode === 'face' ? (this.selFaces = newFaces) : (this.selVerts = newVerts);
    this._afterTopologyChange(null);
    this.app.toast('Duplicated faces — move them with the gizmo');
    this.app.commit('Duplicate faces');
  }

  selectFacing(tolDeg = 5) {
    // select faces facing the same way as the current selection (coplanar-ish helper)
    const fs = this.selectedFaceSet();
    if (!fs.size) return;
    const ref = this.mesh.faceNormal([...fs][0]);
    const cos = Math.cos(THREE.MathUtils.degToRad(tolDeg));
    const n = new THREE.Vector3();
    this.mesh.faces.forEach((_, i) => { if (this.mesh.faceNormal(i, n).dot(ref) >= cos) fs.add(i); });
    if (this.selectMode === 'face') this.selFaces = fs;
    else { this.selVerts = new Set(); for (const fi of fs) this.mesh.faces[fi].forEach((v) => this.selVerts.add(v)); }
    this.rebuildOverlay();
    this.app.events.emit('editSelection');
  }

  flip() {
    const fs = this.selectedFaceSet();
    this.mesh.flipFaces(fs.size ? fs : new Set(this.mesh.faces.keys()));
    this._afterTopologyChange('Flip normals');
  }

  recalcNormals() {
    this.mesh.recalcNormalsOutside();
    this._afterTopologyChange('Recalculate normals');
  }

  // ---------- modal drag along a normal (used by extrude) ----------
  startNormalDrag(verts, localNormal, label) {
    this.cancelModal();
    const vp = this.app.viewport;
    this.obj.updateMatrixWorld();
    const nWorld = localNormal.clone().transformDirection(this.obj.matrixWorld);
    const start = [...verts].map((v) => this.mesh.positions[v].slice());
    const c = new THREE.Vector3();
    for (const v of verts) c.add(new THREE.Vector3().fromArray(this.mesh.positions[v]));
    c.divideScalar(Math.max(1, verts.size)).applyMatrix4(this.obj.matrixWorld);
    const s0 = vp.toScreen(c), s1 = vp.toScreen(c.clone().add(nWorld));
    const axis = new THREE.Vector2().subVectors(s1, s0);
    const pxPerUnit = Math.max(axis.length(), 1e-3);
    axis.normalize();
    const scaleLocal = 1 / this.obj.getWorldScale(new THREE.Vector3()).length() * Math.sqrt(3);
    let dist = 0, acc = 0;
    const snap = () => this.app.settings.get('gridSize');
    const apply = () => {
      [...verts].forEach((v, i) => {
        const p = start[i];
        this.mesh.positions[v] = [p[0] + localNormal.x * dist * scaleLocal, p[1] + localNormal.y * dist * scaleLocal, p[2] + localNormal.z * dist * scaleLocal];
      });
      this.app.sm.updateGeometry(this.obj);
      this.rebuildOverlay();
      this.app.status(`${label}: ${dist.toFixed(3)} m  (click/Enter = confirm, Esc/right-click = cancel, Ctrl = snap)`);
    };
    const onMove = (e) => {
      acc += (e.movementX * axis.x + e.movementY * axis.y) / pxPerUnit;
      dist = e.ctrlKey ? Math.round(acc / snap()) * snap() : acc;
      apply();
    };
    const finish = (ok) => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      this.modal = null;
      if (!ok) { dist = 0; apply(); }
      this.app.status('');
      this.app.commit(label);
    };
    const onDown = (e) => { e.preventDefault(); e.stopImmediatePropagation(); finish(e.button === 0); };
    const onKey = (e) => {
      if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(false); }
      else if (e.code === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); e.stopImmediatePropagation(); finish(true); }
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    this.modal = { finish };
    apply();
  }

  // ---------- loop cut ----------
  loopCut() { if (this.modal?.loop) this.modal.finish(false); else startLoopCut(this.app); }

  /** plane: { n, d, faces, verts } (local) for a straight cut, instead of a ring. */
  applyLoopCut(ring, ts, plane = null) {
    const r = plane ? this.mesh.slicePlane(plane.n, plane.d, (fi) => plane.faces.has(fi), 1e-4) : this.mesh.loopCut(ring, ts);
    if (plane) for (const v of plane.verts) r.newVerts.add(v); // corners the line already ran through
    remapFaceData(this.obj, r.origin);
    this._afterTopologyChange('Loop cut', { keepFaces: new Set(), keepVerts: r.newVerts });
    if (this.selectMode === 'face') this.setSelectMode('edge'); // the new line stays selected, ready to move
    this.selVerts = r.newVerts;
    this.rebuildOverlay();
    this.app.events.emit('editSelection');
    this.app.toast(`Cut ${r.cut} face${r.cut === 1 ? '' : 's'}`);
  }

  // ---------- knife ----------
  /** Slice by a plane given in world space; keeps the selection and per-face data on the resulting pieces. */
  _slice(nWorld, pointWorld, accept, label = 'Knife') {
    this.obj.updateMatrixWorld();
    const n = nWorld.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(this.obj.matrixWorld).transpose());
    const p = pointWorld.clone().applyMatrix4(this.obj.matrixWorld.clone().invert());
    const limit = this.selectedFaceSet();
    const r = this.mesh.slicePlane(n.toArray(), n.dot(p), (fi, a, b) => (!limit.size || limit.has(fi)) && (!accept || accept(fi, a, b)));
    if (!r.cut) return 0;
    remapFaceData(this.obj, r.origin);
    const keepFaces = new Set();
    if (limit.size) r.origin.forEach((o, i) => { if (limit.has(o)) keepFaces.add(i); });
    const keepVerts = new Set(this.selVerts);
    if (limit.size) r.newVerts.forEach((v) => keepVerts.add(v));
    this._afterTopologyChange(label, { keepFaces, keepVerts });
    return r.cut;
  }

  /**
   * Cut along the line between two viewport points (px). Only faces you can see are cut unless through=true;
   * with faces selected, only those.
   */
  knifeCut(a, b, { through = this.xray } = {}) {
    const vp = this.app.viewport, cam = vp.camera, r = vp.dom.getBoundingClientRect();
    cam.updateMatrixWorld();
    this.obj.updateMatrixWorld();
    const mw = this.obj.matrixWorld, eye = cam.position.clone();
    const dir = (s) => new THREE.Vector3(s.x / r.width * 2 - 1, 1 - s.y / r.height * 2, 0.5).unproject(cam).sub(eye).normalize();
    const n = dir(a).cross(dir(b));
    if (n.length() < 1e-7) return 0;
    n.normalize();
    const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const vpm = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const proj = (w) => { const v = new THREE.Vector4(w.x, w.y, w.z, 1).applyMatrix4(vpm); return { w: v.w, x: (v.x / v.w + 1) / 2 * r.width, y: (1 - v.y / v.w) / 2 * r.height }; };
    const along = (s) => ((s.x - a.x) * (b.x - a.x) + (s.y - a.y) * (b.y - a.y)) / len2;
    const normal = new THREE.Vector3(), nm = new THREE.Matrix3().getNormalMatrix(mw);
    const mats = this.obj.userData.vf.mats;
    const accept = (fi, p0, p1) => {
      let A = new THREE.Vector3().fromArray(p0).applyMatrix4(mw), B = new THREE.Vector3().fromArray(p1).applyMatrix4(mw);
      let sa = proj(A), sb = proj(B);
      const near = cam.near;
      if (sa.w < near && sb.w < near) return false; // behind the camera
      if (sa.w < near) { A = A.lerp(B, (near - sa.w) / (sb.w - sa.w) + 1e-6); sa = proj(A); }
      if (sb.w < near) { B = B.lerp(A, (near - sb.w) / (sa.w - sb.w) + 1e-6); sb = proj(B); }
      const ta = along(sa), tb = along(sb);
      const lo = Math.max(0, Math.min(ta, tb)), hi = Math.min(1, Math.max(ta, tb));
      if (hi - lo < 1e-4) return false; // the drawn line doesn't reach this face
      if (through) return true;
      this.mesh.faceNormal(fi, normal).applyMatrix3(nm);
      if (normal.dot(A.clone().sub(eye)) >= 0 && !mats[this.mesh.faceMat[fi]]?.doubleSided) return false;
      for (const f of [0.5, 0.1, 0.9]) { // visible anywhere along the drawn part?
        const tau = (lo + (hi - lo) * f - ta) / (tb - ta || 1e-9);
        const u = tau * sa.w / (sb.w + tau * (sa.w - sb.w)); // perspective-correct
        if (this._visible(A.clone().lerp(B, u))) return true;
      }
      return false;
    };
    return this._slice(n, eye, accept);
  }

  /** Knife tool: drag (or click twice) to draw a cut line; stays active until Esc / Enter / K. */
  knife() {
    if (this.modal?.knife) { this.modal.finish(true); return; }
    this.cancelModal();
    const vp = this.app.viewport, dom = vp.dom;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:5';
    const line = document.createElementNS(NS, 'line');
    line.setAttribute('stroke', '#ff3b30'); line.setAttribute('stroke-width', '2');
    const dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('r', '5'); dot.setAttribute('fill', 'none'); dot.setAttribute('stroke', '#ff9a1f'); dot.setAttribute('stroke-width', '2');
    svg.append(line, dot);
    vp.container.appendChild(svg);
    const cursor = dom.style.cursor;
    dom.style.cursor = 'crosshair';
    vp.gizmo.detach();
    const HINT = 'Knife: drag a line across the faces (or click start and end).  Shift = cut through hidden faces too, Ctrl = snap angle to 15°, 🧲 Snap = snap the ends, Esc/Enter = done';
    let start = null, down = null; // start: world point, so the line stays put when the camera moves
    const at = (e) => { const r = dom.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const worldAt = (s) => {
      const r = dom.getBoundingClientRect(), cam = vp.camera;
      return new THREE.Vector3(s.x / r.width * 2 - 1, 1 - s.y / r.height * 2, 0.5).unproject(cam).sub(cam.position).normalize().multiplyScalar(5).add(cam.position);
    };
    /** Snap to a visible vertex within 10 px. */
    const snapper = this.app.snap;
    const arm = () => snapper.begin({ src: [], objects: this.app.sm.objects.filter((o) => o.visible), start: new THREE.Vector3() }); // again after every cut: the mesh changed
    arm();
    const snap = (s) => {
      if (snapper.on && snapper.mode !== 'grid') { // the magnet: vertex, edge, midpoint or face of any object
        const hit = snapper.target();
        if (!hit) return null;
        const q = vp.toScreen(hit.point);
        return { x: q.x, y: q.y, w: hit.point.clone() };
      }
      const w = new THREE.Vector3(), q = new THREE.Vector2(), fwd = vp.camera.getWorldDirection(new THREE.Vector3());
      this.obj.updateMatrixWorld();
      const near = [];
      for (const p of this.mesh.positions) {
        w.fromArray(p).applyMatrix4(this.obj.matrixWorld);
        if (w.clone().sub(vp.camera.position).dot(fwd) <= 0) continue;
        vp.toScreen(w, q);
        const d = (q.x - s.x) ** 2 + (q.y - s.y) ** 2;
        if (d < 100) near.push({ d, w: w.clone(), x: q.x, y: q.y });
      }
      near.sort((m, k) => m.d - k.d);
      for (const c of near.slice(0, 4)) if (this._visible(c.w)) return { x: c.x, y: c.y, w: c.w };
      return null;
    };
    const point = (e) => {
      const s = at(e);
      if (start && e.ctrlKey) {
        const o = vp.toScreen(start), L = Math.hypot(s.x - o.x, s.y - o.y), st = Math.PI / 12, g = Math.round(Math.atan2(s.y - o.y, s.x - o.x) / st) * st;
        return { x: o.x + L * Math.cos(g), y: o.y + L * Math.sin(g) };
      }
      return snap(s) || s;
    };
    const draw = (p) => {
      dot.style.display = p.w && !snapper.on ? '' : 'none'; // the magnet has its own marker
      if (p.w) { dot.setAttribute('cx', p.x); dot.setAttribute('cy', p.y); }
      line.style.display = start ? '' : 'none';
      if (start) { const o = vp.toScreen(start); for (const [k, v] of [['x1', o.x], ['y1', o.y], ['x2', p.x], ['y2', p.y]]) line.setAttribute(k, v); }
    };
    const onMove = (e) => { if (!vp.fly.looking && !vp.fly.orbiting) draw(point(e)); };
    const onDown = (e) => {
      if (e.target !== dom || e.button !== 0 || e.altKey) return; // look / orbit / buttons keep working
      e.preventDefault(); e.stopImmediatePropagation();
      dom.focus();
      const p = point(e);
      down = { ...at(e), second: !!start };
      if (!start) start = p.w || worldAt(p);
      draw(p);
    };
    const onUp = (e) => {
      if (!down || e.button !== 0) return;
      e.stopImmediatePropagation();
      const s = at(e), moved = Math.hypot(s.x - down.x, s.y - down.y) > 5, second = down.second;
      down = null;
      if (!moved && !second) return; // a click: wait for the end point
      const p = point(e), o = vp.toScreen(start);
      start = null;
      draw(p);
      const n = this.knifeCut({ x: o.x, y: o.y }, p, { through: e.shiftKey || this.xray });
      vp.gizmo.detach();
      arm();
      if (n) this.app.toast(`Cut ${n} face${n > 1 ? 's' : ''}`);
      else this.app.toast(this.selectedFaceSet().size ? 'Nothing to cut: the line misses the selected faces' : 'Nothing to cut under that line', 'warn');
      this.app.status(HINT);
    };
    const onKey = (e) => {
      if (e.target.closest?.('input, textarea, select')) return;
      const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
      if (e.code === 'Escape' && start) { stop(); start = null; down = null; line.style.display = 'none'; }
      else if (['Escape', 'Enter', 'NumpadEnter'].includes(e.code) || (e.code === 'KeyK' && !e.ctrlKey)) { stop(); finish(); }
      else if (e.ctrlKey && e.code === 'KeyZ' && !e.shiftKey) { stop(); finish(); this.app.undo(); if (this.obj) this.knife(); }
      else if (e.code === 'Tab') finish();
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('keydown', onKey, true);
      svg.remove();
      snapper.end();
      dom.style.cursor = cursor;
      this.modal = null;
      this.app.status('');
      if (this.obj) this.updatePivot();
      this.app.events.emit('editSelection');
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('keydown', onKey, true);
    this.modal = { finish, knife: true };
    this.app.status(HINT);
    this.app.events.emit('editSelection');
    line.style.display = dot.style.display = 'none';
  }

  cancelModal() { if (this.modal) this.modal.finish(false); }
}

/** Per-face collision materials follow the faces through a cut. origin[newFace] = old face. */
let _remapped = null; // object whose face data an operation has already put in order

export function remapFaceData(obj, origin) {
  _remapped = obj;
  const f = obj.userData.vf.props.fivem, old = f?.faceCollisionMaterials;
  if (!old) return;
  const out = {};
  origin.forEach((o, i) => { if (old[o] != null) out[i] = old[o]; });
  f.faceCollisionMaterials = out;
}
