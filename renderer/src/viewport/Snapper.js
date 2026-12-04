// Snapping while moving with the gizmo (like Blender's magnet): the moved geometry's closest corner jumps to a
// vertex, edge, edge midpoint or face under the mouse. Grid snapping is done by the gizmo itself.
import { finalMesh } from '../core/modifiers.js';
import * as THREE from 'three';

export const SNAP_MODES = [
  ['grid', 'Grid'], ['auto', 'Vertex + edge + face'], ['vertex', 'Vertex'], ['edge', 'Edge'], ['midpoint', 'Edge midpoint'], ['face', 'Face'],
];
const PX = 14;          // how near the mouse must be
const MAX_VERTS = 400000, MAX_SRC = 8000;

export class Snapper {
  constructor(app) {
    this.app = app;
    this.mouse = { x: 0, y: 0 };
    this.ctrl = false;
    this.drag = null;
    this.mark = document.createElement('div');
    this.mark.style.cssText = 'position:absolute;display:none;pointer-events:none;z-index:6;width:14px;height:14px;margin:-8px 0 0 -8px;border:2px solid #ff9a1f;border-radius:50%;color:#ff9a1f;font:11px sans-serif';
    this.mark.append(document.createElement('span'));
    this.mark.firstChild.style.cssText = 'position:absolute;left:18px;top:-1px;text-shadow:0 0 3px #000';
    app.viewport.container.appendChild(this.mark);
    const track = (e) => { const r = app.viewport.dom.getBoundingClientRect(); this.mouse = { x: e.clientX - r.left, y: e.clientY - r.top }; };
    window.addEventListener('pointermove', track, true);
    window.addEventListener('pointerdown', track, true);
  }

  get mode() { return this.app.settings.get('snapTo') || 'grid'; }
  /** Snapping right now? Ctrl flips the magnet. */
  get on() { return !!this.app.settings.get('snapOn') !== this.ctrl; }

  /** Start of a gizmo move. src = world points that may land on the target; skip(obj, vertexIndex) = moving geometry. */
  begin({ src, objects, movingVerts = null, editObj = null, start = null }) {
    const step = Math.max(1, Math.ceil(src.length / MAX_SRC));
    this.drag = { src: src.filter((_, i) => i % step === 0), objects, movingVerts, editObj, start: start || this.app.viewport.gizmo.object.getWorldPosition(new THREE.Vector3()), geo: null };
  }

  end() { this.drag = null; this.mark.style.display = 'none'; }

  /** Vertices and edges that can be snapped to, in world space (built on the first snapped move). */
  _geometry() {
    const d = this.drag;
    if (d.geo) return d.geo;
    const V = [], E = [], W = [], w = new THREE.Vector3(); // W: which object / local vertex, for the facing test
    for (const o of d.objects) {
      const m = o === d.editObj ? o.userData.vf.editMesh : finalMesh(o), moving = o === d.editObj ? d.movingVerts : null;
      if (V.length / 3 + m.positions.length > MAX_VERTS) continue;
      o.updateMatrixWorld();
      const base = V.length / 3;
      W.push({ o, m, base, vf: null, nm: new THREE.Matrix3().getNormalMatrix(o.matrixWorld) });
      for (const p of m.positions) { w.fromArray(p).applyMatrix4(o.matrixWorld); V.push(w.x, w.y, w.z); }
      const used = new Set();
      for (const [a, b] of m.edges()) if (!moving || (!moving.has(a) && !moving.has(b))) { E.push(base + a, base + b); }
      m.positions.forEach((_, i) => { if (!moving || !moving.has(i)) used.add(base + i); });
      (d.usable ||= []).push(...[...used]);
    }
    d.geo = { W, V: new Float64Array(V), E: new Uint32Array(E), P: Uint32Array.from(d.usable || []), S: new Float64Array(V.length / 3 * 3) };
    return d.geo;
  }

  _project(g) { // screen x, y and clip w of every vertex
    const vp = this.app.viewport, cam = vp.camera, r = vp.dom.getBoundingClientRect();
    cam.updateMatrixWorld();
    const e = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements;
    const { V, S } = g;
    for (let i = 0; i < V.length; i += 3) {
      const x = V[i], y = V[i + 1], z = V[i + 2], w = e[3] * x + e[7] * y + e[11] * z + e[15];
      S[i] = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w + 1) / 2 * r.width;
      S[i + 1] = (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w) / 2 * r.height;
      S[i + 2] = w;
    }
    this.near = cam.near;
  }

  /** Faces you can't see (turned away, so not drawn) can't be snapped to. verts: one or two vertices of an edge. */
  _faces(g, verts, eye) {
    let w = null;
    for (const x of g.W) if (x.base <= verts[0]) w = x; else break;
    w.vf ||= w.m.vertexFaces();
    const [a, b] = verts.map((v) => v - w.base), mats = w.o.userData.vf.mats;
    const p = new THREE.Vector3(g.V[verts[0] * 3], g.V[verts[0] * 3 + 1], g.V[verts[0] * 3 + 2]).sub(eye);
    let any = false;
    for (const fi of w.vf[a]) {
      if (b !== undefined && !w.m.faces[fi].includes(b)) continue;
      any = true;
      if (mats[w.m.faceMat[fi]]?.doubleSided || w.m.faceNormal(fi).applyMatrix3(w.nm).dot(p) < 0) return true;
    }
    return !any;
  }

  /** solid (distance of the target): pass through surfaces drawn see-through (collision, portals, glass): what is just behind them can be snapped to. */
  _hits(raycaster, solid = 0) {
    const d = this.drag;
    for (const h of raycaster.intersectObjects(d.objects, false)) {
      if (solid) { // solid = distance of the target: only surfaces within 1 m of it are passed
        const m = Array.isArray(h.object.material) ? h.object.material[h.face?.materialIndex || 0] : h.object.material;
        if (m?.transparent && m.opacity < 0.95 && h.distance >= solid - 1) continue;
      }
      if (h.object === d.editObj && d.movingVerts) {
        const fi = h.object.geometry.userData.triFace[h.faceIndex];
        if (h.object.userData.vf.editMesh.faces[fi]?.some((v) => d.movingVerts.has(v))) continue;
      }
      return h;
    }
    return null;
  }

  _visible(p) {
    const vp = this.app.viewport, dir = p.clone().sub(vp.camera.position), L = dir.length();
    vp.raycaster.set(vp.camera.position, dir.divideScalar(L || 1));
    const h = this._hits(vp.raycaster, L);
    return !h || h.distance >= L - Math.max(2e-3, L * 2e-3);
  }

  /** What is under the mouse: { point, kind } or null. */
  find() {
    const d = this.drag, mode = this.mode, vp = this.app.viewport;
    if (!d || mode === 'grid') return null;
    const { x: mx, y: my } = this.mouse;
    const xray = this.app.mode === 'edit' && this.app.edit.xray;
    const pick = (list) => {
      list.sort((a, b) => a.d - b.d || a.w - b.w);
      let tries = 0;
      for (const c of list) {
        if (xray) return c;
        if (!this._faces(this._geometry(), c.ids, vp.camera.position)) continue;
        if (this._visible(c.at || c.point)) return c;
        if (++tries >= 8) break;
      }
      return null;
    };
    if (mode !== 'face') {
      const g = this._geometry();
      this._project(g);
      const { V, E, P, S } = g, at = (i) => new THREE.Vector3(V[i * 3], V[i * 3 + 1], V[i * 3 + 2]);
      if (mode === 'vertex' || mode === 'auto') {
        const list = [];
        for (const i of P) {
          if (S[i * 3 + 2] < this.near) continue;
          const dd = Math.hypot(S[i * 3] - mx, S[i * 3 + 1] - my);
          if (dd < PX) list.push({ d: Math.round(dd / 3), w: S[i * 3 + 2], point: at(i), ids: [i], kind: 'Vertex' });
        }
        const c = pick(list);
        if (c) return c;
      }
      if (mode !== 'vertex') {
        const list = [];
        for (let k = 0; k < E.length; k += 2) {
          const a = E[k], b = E[k + 1];
          let wa = S[a * 3 + 2], wb = S[b * 3 + 2], ax = S[a * 3], ay = S[a * 3 + 1], x2 = S[b * 3], y2 = S[b * 3 + 1], u0 = 0, u1 = 1;
          if (wa < this.near && wb < this.near) continue;
          if (wa < this.near || wb < this.near) { // runs past the camera: use the part in front
            const c = (this.near - wa) / (wb - wa), q = this._screen(at(a).lerp(at(b), c));
            if (wa < this.near) { u0 = c; wa = q.w; ax = q.x; ay = q.y; } else { u1 = c; wb = q.w; x2 = q.x; y2 = q.y; }
          }
          const bx = x2 - ax, by = y2 - ay;
          const px = mx - ax, py = my - ay, l2 = bx * bx + by * by;
          let t = l2 > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / l2)) : 0;
          if (Math.hypot(t * bx - px, t * by - py) >= PX) continue;
          let u = t * wa / (wb + t * (wa - wb)), kind = 'Edge', dd = Math.hypot(t * bx - px, t * by - py); // perspective-correct
          u = u0 + (u1 - u0) * u;
          const A = at(a), B = at(b), hit = A.clone().lerp(B, u);
          if (mode === 'midpoint') { u = 0.5; kind = 'Midpoint'; }
          list.push({ d: Math.round(dd / 3), w: wa + (wb - wa) * t, point: A.clone().lerp(B, u), at: hit, ids: [a, b], kind, line: kind === 'Edge' ? [A, B] : null });
        }
        const c = pick(list);
        if (c) return c;
      }
      if (mode !== 'auto') return null;
    }
    const r = vp.dom.getBoundingClientRect();
    vp.raycaster.setFromCamera(new THREE.Vector2(mx / r.width * 2 - 1, 1 - my / r.height * 2), vp.camera);
    const h = this._hits(vp.raycaster);
    if (!h) return null;
    const n = h.face.normal.clone().transformDirection(h.object.matrixWorld);
    return { point: h.point.clone(), kind: 'Face', plane: n };
  }

  /** The snap target under the mouse, shown with the marker; null if snapping is off or nothing is there. */
  target() {
    const hit = this.drag && this.on && this.mode !== 'grid' ? this.find() : null;
    if (!hit) { this.mark.style.display = 'none'; return null; }
    const s = this.app.viewport.toScreen(hit.point);
    this.mark.style.display = '';
    this.mark.style.left = s.x + 'px'; this.mark.style.top = s.y + 'px';
    this.mark.firstChild.textContent = hit.kind;
    return hit;
  }

  _screen(p) {
    const r = this.app.viewport.dom.getBoundingClientRect(), cam = this.app.viewport.camera;
    const v = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);
    return { w: v.w, x: (v.x / v.w + 1) / 2 * r.width, y: (1 - v.y / v.w) / 2 * r.height };
  }

  /** How far along axis a point must slide to line up with the target (the edge as a whole line, not just the spot under the mouse). */
  _slide(p, axis, hit) {
    if (hit.line) { // closest approach of the two lines
      const e = hit.line[1].clone().sub(hit.line[0]), len = e.length();
      if (len > 1e-9) {
        e.divideScalar(len);
        const b = axis.dot(e), den = 1 - b * b;
        if (den > 1e-4) { const w = p.clone().sub(hit.line[0]); return (b * e.dot(w) - axis.dot(w)) / den; }
      }
    } else if (hit.plane) {
      const k = axis.dot(hit.plane);
      if (Math.abs(k) > 1e-3) return hit.point.clone().sub(p).dot(hit.plane) / k;
    }
    return hit.point.clone().sub(p).dot(axis);
  }

  /** Locked to one axis: the nearest moved corner (ignoring the axis) lines up. Each: every corner lines up by itself. */
  _axisMove(axis, hit) {
    const d = this.drag;
    let best = null, bestD = Infinity;
    const p = new THREE.Vector3();
    for (const s of d.src) {
      p.copy(hit.point).sub(s); p.addScaledVector(axis, -p.dot(axis));
      const k = this._slide(s, axis, hit); // of equally near corners, the one with the shortest way to go
      const dd = p.lengthSq() + 0.01 * k * k;
      if (dd < bestD - 1e-9) { bestD = dd; best = s; }
    }
    if (!best) return null;
    const per = !!this.app.settings.get('snapEach') && d.movingVerts && d.src.length === d.movingVerts.size;
    d.each = per ? d.src.map((s) => axis.clone().multiplyScalar(this._slide(s, axis, hit))) : null;
    return axis.clone().multiplyScalar(this._slide(best, axis, hit));
  }

  /** Move (world vector) that puts the closest moved point on the target; null if nothing to snap to. */
  snapDelta(free, axis = null) {
    this.drag.each = null;
    const hit = this.on && this.mode !== 'grid' ? this.find() : null;
    if (!hit) { this.mark.style.display = 'none'; return null; }
    let best = null, bestD = Infinity;
    const p = new THREE.Vector3();
    for (const s of this.drag.src) { const dd = p.copy(s).add(free).distanceToSquared(hit.point); if (dd < bestD) { bestD = dd; best = s; } }
    const s = this.app.viewport.toScreen(hit.point);
    this.mark.style.display = '';
    this.mark.style.left = s.x + 'px'; this.mark.style.top = s.y + 'px';
    this.mark.firstChild.textContent = hit.kind;
    if (axis) return this._axisMove(axis, hit);
    return best ? hit.point.clone().sub(best) : null;
  }

  /** Adjust the gizmo's object during a move. Returns true if it snapped. */
  apply() {
    const d = this.drag, g = this.app.viewport.gizmo;
    if (d) d.each = null;
    if (!d || g.mode !== 'translate' || !this.on || this.mode === 'grid') { this.mark.style.display = 'none'; return false; }
    const hit = this.find();
    if (!hit) { this.mark.style.display = 'none'; return false; }
    const o = g.object;
    const free = o.getWorldPosition(new THREE.Vector3()).sub(d.start);
    let best = d.start, bestD = Infinity; // closest moved point to the target
    const p = new THREE.Vector3();
    for (const s of d.src) { const dd = p.copy(s).add(free).distanceToSquared(hit.point); if (dd < bestD) { bestD = dd; best = s; } }
    const want = hit.point.clone().sub(best);
    // dragging an arrow or a plane handle keeps that constraint
    if (g.axis && g.axis !== 'XYZ') {
      const q = g.space === 'local' ? o.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
      const l = want.applyQuaternion(q.clone().invert());
      for (const k of ['x', 'y', 'z']) if (!g.axis.includes(k.toUpperCase())) l[k] = 0;
      l.applyQuaternion(q);
      if (/^[XYZ]$/.test(g.axis)) {
        const a = new THREE.Vector3(+(g.axis === 'X'), +(g.axis === 'Y'), +(g.axis === 'Z')).applyQuaternion(q);
        const m = this._axisMove(a, hit);
        if (m) want.copy(m);
      }
    }
    const world = d.start.clone().add(want);
    o.position.copy(o.parent ? o.parent.worldToLocal(world) : world);
    o.updateMatrixWorld();
    const s = this.app.viewport.toScreen(hit.point);
    this.mark.style.display = '';
    this.mark.style.left = s.x + 'px'; this.mark.style.top = s.y + 'px';
    this.mark.firstChild.textContent = hit.kind;
    return true;
  }
}
