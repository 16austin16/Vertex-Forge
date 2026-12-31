// Texture placement: the selected faces drawn on their texture. Move, scale and rotate them, or fit
// them into a part of the texture (atlases: a grid of cells, or an area you draw).
import * as THREE from 'three';
import { el, btn } from '../ui/dom.js';
import { cloneShared } from '../core/snapshot.js';

const HANDLE = 6;
const deg = THREE.MathUtils.degToRad;

export class UVEditor {
  constructor(app) {
    this.app = app;
    this.dom = null;
    this.view = { cu: 0.5, cv: 0.5, z: 300 }; // centre of the view (UV) and pixels per UV unit (vertically)
    this.grid = { cols: 1, rows: 1 };
    this.keep = true;
    this.img = null; this.imgSrc = null;
    this.pictures = new Map(); this._holds = 0; // texture → loaded Image
    app.events.on('editSelection', () => this._retarget());
    app.events.on('mode', () => { this._retarget(); setTimeout(() => { if (app.mode !== 'edit' && this.isOpen) this.close(); }); }); // undo passes through Object mode
    app.sm.on('history', () => this._retarget());
    app.sm.on('material', () => this._retarget());
  }

  get isOpen() { return !!this.dom?.isConnected; }
  toggle() { if (this.isOpen) this.close(); else this.open(); }

  open() {
    const a = this.app;
    if (a.mode !== 'edit') {
      const o = a.sm.active;
      if (!o) { a.toast('Select an object first', 'warn'); return; }
      a.setMode('edit');
      if (a.mode !== 'edit') return;
    }
    if (!this.dom) this._build();
    document.getElementById('viewport').append(this.dom);
    this._resize();
    this._retarget(true);
    a.events.emit('scene');
  }
  close() { this.dom?.remove(); this.app.events.emit('scene'); }
  /** Material tab: open on the faces of one slot of an object (the selected ones of it, if any). */
  openSlot(o, slot) {
    const a = this.app;
    if (a.mode === 'edit' && a.edit.obj !== o) a.setMode('object');
    if (a.mode !== 'edit') { a.sm.select(o); a.setMode('edit'); if (a.mode !== 'edit') return; }
    const e = a.edit, m = e.mesh, sel = [...e.selectedFaceSet()].filter((fi) => m.faceMat[fi] === slot);
    if (!sel.length) {
      if (e.selectMode !== 'face') e.setSelectMode('face');
      e.selFaces.clear();
      m.faceMat.forEach((s, fi) => { if (s === slot) e.selFaces.add(fi); });
      e.rebuildOverlay(); a.events.emit('editSelection');
    }
    this.open();
  }

  // ---------------------------------------------------------------- what is edited
  _retarget(frame = false) {
    if (!this.isOpen) return;
    const a = this.app, e = a.edit;
    this.obj = a.mode === 'edit' ? e.obj : null;
    this.faces = [];
    if (this.obj) {
      const m = e.mesh, sel = [...e.selectedFaceSet()].filter((fi) => m.faces[fi]?.length > 2);
      let list = sel.length ? sel : m.faces.map((_, i) => i).filter((i) => m.faces[i].length > 2);
      // one material slot at a time: the one most of them use
      const count = new Map();
      for (const fi of list) count.set(m.faceMat[fi], (count.get(m.faceMat[fi]) || 0) + 1);
      this.slot = [...count].sort((x, y) => y[1] - x[1])[0]?.[0] ?? 0;
      this.other = list.length - (count.get(this.slot) || 0);
      this.faces = list.filter((fi) => m.faceMat[fi] === this.slot);
      this.all = !sel.length;
    }
    this._loadImage();
    if (frame) this.frame();
    this._info();
    this.draw();
  }
  get mesh() { return this.app.edit.mesh; }
  get mat() { return this.obj?.userData.vf.mats[this.slot]; }
  /** UVs as shown now (projected ones for world / box slots). */
  _uvs() {
    const m = this.mesh, mat = this.mat;
    this.obj.updateMatrixWorld(true);
    return this.faces.map((fi) => m.faceUVs(fi, mat.uv, this.obj.matrixWorld));
  }
  /** Before the first change: the faces get stored UVs (and their own slot if others share a projected one). */
  _prepare() {
    const vf = this.obj.userData.vf, m = this.mesh, mat = this.mat;
    this.obj.updateMatrixWorld(true);
    const proj = (fi) => m.faceUVs(fi, mat.uv, this.obj.matrixWorld).map((x) => x.slice());
    if (mat.uv.mode !== 'stored') {
      const mine = new Set(this.faces), others = m.faceMat.some((s, fi) => s === this.slot && !mine.has(fi));
      if (others) {
        let ns = vf.mats.findIndex((x) => x.name === mat.name + ' placed' && x.map === mat.map && x.uv.mode === 'stored'); // from an earlier time
        if (ns < 0) {
          const copy = cloneShared(mat);
          copy.uv = { ...mat.uv, mode: 'stored' };
          copy.name = mat.name + ' placed';
          vf.mats.push(copy);
          ns = vf.mats.length - 1;
          this.app.toast(`These faces got their own material slot (${copy.name}), so the other faces keep their world-aligned texture`, 'ok', 6000);
        }
        for (const fi of this.faces) { m.uvs[fi] = proj(fi); m.faceMat[fi] = ns; }
        this.slot = ns;
      } else {
        m.faceMat.forEach((s, fi) => { if (s === this.slot) m.uvs[fi] = proj(fi); });
        mat.uv = { ...mat.uv, mode: 'stored' };
      }
      this.app.sm._rebuildMaterials(this.obj);
    } else for (const fi of this.faces) if (!m.uvs[fi]) m.uvs[fi] = proj(fi);
  }
  _write(list) {
    const m = this.mesh;
    this.faces.forEach((fi, k) => { m.uvs[fi] = list[k].map((c) => c.slice()); });
    this.app.sm.updateGeometry(this.obj);
  }
  _commit(label) { this.app.commit(label); }

  // ---------------------------------------------------------------- image
  _loadImage() {
    const src = this.mat?.map || null;
    if (src === this.imgSrc) return;
    this.imgSrc = src;
    this.img = null;
    if (!src) return;
    const known = this.pictures.get(src);
    if (known) { this.img = known; return; }
    const im = new Image();
    im.onload = () => { this.pictures.set(src, im); this._trimPictures(); if (this.imgSrc === src) { this.img = im; this._info(); this.draw(); } };
    im.src = src;
  }
  /** Load these pictures now, so that placing on them needs no waiting. Call release() on the result when done. */
  async loadPictures(srcs) {
    this._holds++;
    await Promise.all([...srcs].filter((s) => !this.pictures.has(s)).map((s) => new Promise((ok) => {
      const im = new Image();
      im.onload = () => { this.pictures.set(s, im); ok(); };
      im.onerror = ok;
      setTimeout(ok, 15000);
      im.src = s;
    })));
    return { release: () => { this._holds--; this._trimPictures(); } };
  }
  /** Loaded pictures are big: keep the last few only. */
  _trimPictures() { if (!this._holds) for (const k of this.pictures.keys()) { if (this.pictures.size <= 4) break; this.pictures.delete(k); } }
  get ar() { return this.img ? this.img.width / this.img.height : 1; }

  // ---------------------------------------------------------------- view
  toScreen(u, v) { const c = this.canvas; return [c.width / 2 + (u - this.view.cu) * this.view.z * this.ar, c.height / 2 - (v - this.view.cv) * this.view.z]; }
  toUV(x, y) { const c = this.canvas; return [this.view.cu + (x - c.width / 2) / (this.view.z * this.ar), this.view.cv - (y - c.height / 2) / this.view.z]; }
  frame() {
    if (!this.canvas) return;
    const b = this.faces.length && this.obj ? this._box(this._uvs()) : null;
    const lo = [Math.min(0, b?.[0] ?? 0), Math.min(0, b?.[1] ?? 0)], hi = [Math.max(1, b?.[2] ?? 1), Math.max(1, b?.[3] ?? 1)];
    this.view.cu = (lo[0] + hi[0]) / 2; this.view.cv = (lo[1] + hi[1]) / 2;
    const c = this.canvas;
    this.view.z = Math.max(10, Math.min((c.width - 40) / ((hi[0] - lo[0]) * this.ar), (c.height - 40) / (hi[1] - lo[1])));
    this.draw();
  }
  _box(list) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const f of list) for (const [u, v] of f) { x0 = Math.min(x0, u); y0 = Math.min(y0, v); x1 = Math.max(x1, u); y1 = Math.max(y1, v); }
    return x0 <= x1 ? [x0, y0, x1, y1] : null;
  }

  draw() {
    const c = this.canvas;
    if (!c || !this.isOpen) return;
    const g = c.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#1b1b1d'; g.fillRect(0, 0, c.width, c.height);
    // the texture, repeated (dimmer outside 0..1)
    const [u0, v1] = this.toUV(0, 0), [u1, v0] = this.toUV(c.width, c.height);
    const tw = this.view.z * this.ar, th = this.view.z;
    for (let i = Math.floor(u0); i < Math.ceil(u1) && i - u0 < 60; i++) for (let j = Math.floor(v0); j < Math.ceil(v1) && j - v0 < 60; j++) {
      const [x, y] = this.toScreen(i, j + 1);
      g.globalAlpha = i === 0 && j === 0 ? 1 : 0.35;
      if (this.img) g.drawImage(this.img, x, y, tw, th);
      else { g.fillStyle = (i + j) % 2 ? '#3a3a3e' : '#45454a'; g.fillRect(x, y, tw, th); }
    }
    g.globalAlpha = 1;
    // atlas grid inside 0..1
    const [fx, fy] = this.toScreen(0, 1);
    g.strokeStyle = 'rgba(255,255,255,0.8)'; g.lineWidth = 1; g.strokeRect(fx + 0.5, fy + 0.5, tw, th);
    if (this.grid.cols > 1 || this.grid.rows > 1) {
      g.strokeStyle = 'rgba(80,200,255,0.9)'; g.setLineDash([4, 3]); g.beginPath();
      for (let i = 1; i < this.grid.cols; i++) { const x = fx + tw * i / this.grid.cols; g.moveTo(x, fy); g.lineTo(x, fy + th); }
      for (let j = 1; j < this.grid.rows; j++) { const y = fy + th * j / this.grid.rows; g.moveTo(fx, y); g.lineTo(fx + tw, y); }
      g.stroke(); g.setLineDash([]);
      if (this.hoverCell) { const [cx, cy, cw, ch] = this._cellRect(this.hoverCell); g.fillStyle = 'rgba(80,200,255,0.18)'; g.fillRect(cx, cy, cw, ch); }
    }
    if (!this.obj || !this.faces.length) { this._msg(g, this.obj ? 'Select faces in the 3D view' : 'Edit mode: select the faces to place a texture on'); return; }
    // the faces
    const list = this._uvs();
    g.fillStyle = 'rgba(255,200,60,0.14)'; g.strokeStyle = '#ffc83c'; g.lineWidth = 1.2;
    for (const f of list) {
      g.beginPath();
      f.forEach(([u, v], k) => { const [x, y] = this.toScreen(u, v); if (k) g.lineTo(x, y); else g.moveTo(x, y); });
      g.closePath(); g.fill(); g.stroke();
    }
    // box, handles
    const h = this._handles(list);
    if (h) {
      g.strokeStyle = '#fff'; g.setLineDash([5, 4]); g.strokeRect(h.x0, h.y0, h.x1 - h.x0, h.y1 - h.y0); g.setLineDash([]);
      g.beginPath(); g.moveTo((h.x0 + h.x1) / 2, h.y0); g.lineTo(h.rot[0], h.rot[1]); g.stroke();
      g.fillStyle = '#fff';
      for (const [, x, y] of h.list) g.fillRect(x - HANDLE / 2, y - HANDLE / 2, HANDLE, HANDLE);
      g.beginPath(); g.arc(h.rot[0], h.rot[1], 5, 0, Math.PI * 2); g.fill();
    }
    if (this.area) { const [a, b] = this.area; g.strokeStyle = '#50c8ff'; g.lineWidth = 1.5; g.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])); }
  }
  _msg(g, t) { g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(0, 0, this.canvas.width, 26); g.fillStyle = '#ddd'; g.font = '12px system-ui'; g.fillText(t, 10, 17); }
  _handles(list) {
    const b = this._box(list);
    if (!b) return null;
    const [ax, ay] = this.toScreen(b[0], b[3]), [bx, by] = this.toScreen(b[2], b[1]);
    const x0 = ax, y0 = ay, x1 = bx, y1 = by, mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    return { x0, y0, x1, y1, rot: [mx, y0 - 22], list: [['nw', x0, y0], ['n', mx, y0], ['ne', x1, y0], ['e', x1, my], ['se', x1, y1], ['s', mx, y1], ['sw', x0, y1], ['w', x0, my]] };
  }
  _cellRect([i, j]) {
    const [fx, fy] = this.toScreen(0, 1), tw = this.view.z * this.ar, th = this.view.z;
    return [fx + tw * i / this.grid.cols, fy + th * j / this.grid.rows, tw / this.grid.cols, th / this.grid.rows];
  }
  _cellAt(x, y) {
    if (this.grid.cols < 2 && this.grid.rows < 2) return null;
    const [u, v] = this.toUV(x, y);
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    return [Math.min(this.grid.cols - 1, Math.floor(u * this.grid.cols)), Math.min(this.grid.rows - 1, Math.floor((1 - v) * this.grid.rows))];
  }

  // ---------------------------------------------------------------- changes
  /** Change every corner: fn(x, y) in screen-like units where the texture is not stretched. */
  _transform(fn, label, base = null) {
    if (!this.obj || !this.faces.length) return;
    if (!base) this._prepare();
    const src = base || this._uvs().map((f) => f.map((c) => c.slice())), ar = this.ar;
    this._write(src.map((f) => f.map(([u, v]) => { const [x, y] = fn(u * ar, v); return [x / ar, y]; })));
    if (label) this._commit(label);
    this.draw(); this._info();
  }
  /** Fit the faces into [u0, v0, u1, v1]. */
  fitTo(r, label = 'Fit texture') {
    if (!this.obj || !this.faces.length) return;
    this._prepare();
    const list = this._uvs(), b = this._box(list), ar = this.ar;
    const bw = (b[2] - b[0]) * ar, bh = b[3] - b[1], rw = (r[2] - r[0]) * ar, rh = r[3] - r[1];
    let sx = bw > 1e-9 ? rw / bw : 1, sy = bh > 1e-9 ? rh / bh : 1;
    if (this.keep) sx = sy = Math.min(sx, sy);
    const cb = [(b[0] + b[2]) / 2 * ar, (b[1] + b[3]) / 2], cr = [(r[0] + r[2]) / 2 * ar, (r[1] + r[3]) / 2];
    this._transform((x, y) => [cr[0] + (x - cb[0]) * sx, cr[1] + (y - cb[1]) * sy], label, list);
  }
  fitCell([i, j]) {
    const pad = this.img ? 0.5 / this.img.width : 0.001, padV = this.img ? 0.5 / this.img.height : 0.001; // half a pixel in, so neighbours don't bleed
    this.fitTo([i / this.grid.cols + pad, 1 - (j + 1) / this.grid.rows + padV, (i + 1) / this.grid.cols - pad, 1 - j / this.grid.rows - padV], 'Fit texture to part');
  }
  rotate(a) {
    const b = this._box(this._uvs()), ar = this.ar, c = [(b[0] + b[2]) / 2 * ar, (b[1] + b[3]) / 2], s = Math.sin(deg(a)), k = Math.cos(deg(a));
    this._transform((x, y) => [c[0] + (x - c[0]) * k - (y - c[1]) * s, c[1] + (x - c[0]) * s + (y - c[1]) * k], 'Rotate texture');
  }
  flip(axis) {
    const b = this._box(this._uvs()), ar = this.ar, c = [(b[0] + b[2]) / 2 * ar, (b[1] + b[3]) / 2];
    this._transform((x, y) => (axis === 'u' ? [2 * c[0] - x, y] : [x, 2 * c[1] - y]), 'Flip texture');
  }
  /** Lay the texture flat over the faces, as if projected straight onto them (keeps the size per metre). */
  flatten() {
    if (!this.obj || !this.faces.length) return;
    this._prepare();
    const m = this.mesh, M = this.obj.matrixWorld, n = new THREE.Vector3(), t = new THREE.Vector3();
    for (const fi of this.faces) n.add(m.faceNormal(fi, t).transformDirection(M).multiplyScalar(m.faceArea(fi)));
    if (n.lengthSq() < 1e-12) n.set(0, 0, 1);
    n.normalize();
    const up = Math.abs(n.y) > 0.9 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
    const U = new THREE.Vector3().crossVectors(up, n).normalize(), V = new THREE.Vector3().crossVectors(n, U);
    const scale = this.mat.uv.scale > 0 ? this.mat.uv.scale : 1, p = new THREE.Vector3(), b0 = this._box(this._uvs());
    const list = this.faces.map((fi) => m.faces[fi].map((v) => { p.fromArray(m.positions[v]).applyMatrix4(M); return [p.dot(U) / scale, p.dot(V) / scale]; }));
    const b1 = this._box(list), d = [(b0[0] + b0[2] - b1[0] - b1[2]) / 2, (b0[1] + b0[3] - b1[1] - b1[3]) / 2];
    this._write(list.map((f) => f.map(([u, v]) => [u + d[0], v + d[1]])));
    this._commit('Flatten texture');
    this.draw(); this._info();
  }

  // ---------------------------------------------------------------- mouse
  _down(e) {
    const c = this.canvas, r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    c.setPointerCapture(e.pointerId);
    if (e.button === 1 || e.button === 2) { this.drag = { kind: 'pan', x, y, cu: this.view.cu, cv: this.view.cv }; return; }
    if (!this.obj || !this.faces.length) return;
    if (this.drawArea || e.shiftKey) { this.drag = { kind: 'area', a: [x, y] }; this.area = [[x, y], [x, y]]; return; }
    const list = this._uvs(), h = this._handles(list);
    if (!h) return;
    const hit = h.list.find(([, hx, hy]) => Math.abs(hx - x) <= HANDLE && Math.abs(hy - y) <= HANDLE)?.[0] || (Math.hypot(h.rot[0] - x, h.rot[1] - y) < 8 ? 'rot' : x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1 ? 'move' : null);
    if (!hit) { const cell = this._cellAt(x, y); if (cell) this.fitCell(cell); return; }
    this._prepare();
    this.drag = { kind: hit, x, y, base: this._uvs().map((f) => f.map((q) => q.slice())), h, cell: hit === 'move' ? this._cellAt(x, y) : null };
  }
  _move(e) {
    const c = this.canvas, r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, d = this.drag;
    if (!d) {
      const cell = this._cellAt(x, y), k = JSON.stringify(cell);
      if (k !== JSON.stringify(this.hoverCell)) { this.hoverCell = cell; this.draw(); }
      const [u, v] = this.toUV(x, y);
      this._status(this.img ? `pixel ${Math.floor(u * this.img.width)}, ${Math.floor((1 - v) * this.img.height)}` : `UV ${u.toFixed(3)}, ${v.toFixed(3)}`);
      return;
    }
    if (Math.abs(x - d.x) + Math.abs(y - d.y) > 2) d.moved = true;
    if (!d.moved && d.kind === 'move') return;
    if (d.kind === 'pan') { this.view.cu = d.cu - (x - d.x) / (this.view.z * this.ar); this.view.cv = d.cv + (y - d.y) / this.view.z; this.draw(); return; }
    if (d.kind === 'area') { this.area[1] = [x, y]; this.draw(); return; }
    const z = this.view.z, h = d.h, snap = e.ctrlKey ? (q, n) => Math.round(q * n) / n : (q) => q;
    if (d.kind === 'move') {
      let dx = (x - d.x) / z, dy = -(y - d.y) / z;
      if (e.ctrlKey && this.img) { dx = snap(dx / this.ar, this.img.width) * this.ar; dy = snap(dy, this.img.height); }
      this._transform((px, py) => [px + dx, py + dy], null, d.base);
      return;
    }
    const cx = (h.x0 + h.x1) / 2, cy = (h.y0 + h.y1) / 2;
    if (d.kind === 'rot') {
      let a = Math.atan2(x - cx, -(y - cy)) * 180 / Math.PI;
      if (e.shiftKey || e.ctrlKey) a = Math.round(a / 15) * 15;
      const [ou, ov] = this.toUV(cx, cy), o = [ou * this.ar, ov], s = Math.sin(deg(-a)), k = Math.cos(deg(-a));
      this._transform((px, py) => [o[0] + (px - o[0]) * k - (py - o[1]) * s, o[1] + (px - o[0]) * s + (py - o[1]) * k], null, d.base);
      this._status(`${Math.round(a)}°`);
      return;
    }
    // scale from the opposite side
    const k = d.kind, ox = k.includes('w') ? h.x1 : k.includes('e') ? h.x0 : cx, oy = k.includes('n') ? h.y1 : k.includes('s') ? h.y0 : cy;
    let sx = k === 'n' || k === 's' ? 1 : (x - ox) / ((k.includes('w') ? h.x0 : h.x1) - ox || 1);
    let sy = k === 'e' || k === 'w' ? 1 : (y - oy) / ((k.includes('n') ? h.y0 : h.y1) - oy || 1);
    if (k.length === 2 && !e.altKey) sx = sy = Math.abs(sx) > Math.abs(sy) ? sx : sy; // corners keep proportions (Alt: free)
    const [ou, ov] = this.toUV(ox, oy), o = [ou * this.ar, ov];
    this._transform((px, py) => [o[0] + (px - o[0]) * sx, o[1] + (py - o[1]) * sy], null, d.base);
  }
  _up(e) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === 'move' && !d.moved) { // a click, not a drag: on an atlas grid it picks that part
      if (d.cell) this.fitCell(d.cell);
      return;
    }
    if (d.kind === 'area') {
      const [a, b] = this.area, [u0, v1] = this.toUV(Math.min(a[0], b[0]), Math.min(a[1], b[1])), [u1, v0] = this.toUV(Math.max(a[0], b[0]), Math.max(a[1], b[1]));
      this.area = null;
      this._setDrawArea(false);
      if (Math.abs(a[0] - b[0]) > 3 && Math.abs(a[1] - b[1]) > 3) this.fitTo([u0, v0, u1, v1], 'Fit texture to area'); else this.draw();
      return;
    }
    if (d.kind !== 'pan') this._commit({ move: 'Move texture', rot: 'Rotate texture' }[d.kind] || 'Scale texture');
  }
  _wheel(e) {
    e.preventDefault();
    const c = this.canvas, r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, before = this.toUV(x, y);
    this.view.z = Math.max(5, Math.min(50000, this.view.z * Math.exp(-e.deltaY * 0.0015)));
    const after = this.toUV(x, y);
    this.view.cu += before[0] - after[0]; this.view.cv += before[1] - after[1];
    this.draw();
  }

  // ---------------------------------------------------------------- panel
  _build() {
    const a = this.app, stop = (e) => e.stopPropagation();
    this.canvas = el('canvas', { class: 'uv-canvas' });
    this.canvas.addEventListener('pointerdown', (e) => this._down(e));
    this.canvas.addEventListener('pointermove', (e) => this._move(e));
    this.canvas.addEventListener('pointerup', () => this._up());
    this.canvas.addEventListener('pointercancel', () => this._up());
    this.canvas.addEventListener('wheel', (e) => this._wheel(e), { passive: false });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('dblclick', () => {});
    const T = (label, tip, fn, kind = '') => { const b = btn(label, fn, kind); b.dataset.tip = tip; return b; };
    const num = (v, fn, tip) => { const i = el('input', { class: 'vf-input uv-num', type: 'number', min: 1, max: 64, value: v }); i.dataset.tip = tip; i.addEventListener('change', () => fn(Math.max(1, Math.min(64, Math.round(+i.value) || 1)))); return i; };
    this.areaBtn = T('Draw area', 'Draw a rectangle on the texture: the faces are fitted into it. Shift+drag does the same.', () => this._setDrawArea(!this.drawArea));
    const keep = el('input', { type: 'checkbox', class: 'vf-check', checked: this.keep });
    keep.addEventListener('change', () => { this.keep = keep.checked; });
    this.infoEl = el('div', { class: 'uv-info' });
    this.statusEl = el('span', { class: 'uv-status' });
    const head = el('div', { class: 'uv-head' }, el('b', {}, 'Texture placement'), el('span', { style: 'flex:1' }), T('Frame', 'Show the whole texture and the faces.', () => this.frame()), T('✕', 'Close (U)', () => this.close()));
    const tools = el('div', { class: 'uv-tools' },
      T('Fit whole', 'Fits the faces into the whole texture.', () => this.fitTo([0, 0, 1, 1])),
      this.areaBtn,
      el('label', { class: 'uv-lbl', 'data-tip': 'For textures with several pictures in one file (an atlas): split it into a grid, then click a part to put the faces on it.' }, 'Parts', num(this.grid.cols, (v) => { this.grid.cols = v; this.draw(); }, 'Columns of the atlas grid'), '×', num(this.grid.rows, (v) => { this.grid.rows = v; this.draw(); }, 'Rows of the atlas grid')),
      el('label', { class: 'uv-lbl', 'data-tip': 'When fitting: keep the proportions of the faces. Off: stretch to fill the part.' }, keep, 'Keep shape'));
    const tools2 = el('div', { class: 'uv-tools' },
      T('⟲ 90°', 'Rotates the texture on the faces by 90°.', () => this.rotate(90)),
      T('Flip ↔', 'Mirrors the texture left to right.', () => this.flip('u')),
      T('Flip ↕', 'Mirrors the texture top to bottom.', () => this.flip('v')),
      T('Flatten', 'Lays the texture flat over the faces as if projected straight onto them, without stretching. Good start for curved or uneven faces.', () => this.flatten()),
      T('World-aligned', 'Back to the slot\'s seamless world texture (undoes placing for these faces).', () => this._reset()));
    this.dom = el('div', { class: 'uv-editor' }, head, tools, tools2, el('div', { class: 'uv-wrap' }, this.canvas), el('div', { class: 'uv-foot' }, this.infoEl, el('span', { style: 'flex:1' }), this.statusEl),
      el('div', { class: 'uv-hint' }, 'Drag the faces to move, corners to scale (Alt: free), the dot to rotate (Shift: 15° steps). Ctrl snaps to pixels. Right-drag pans, wheel zooms. Click a part of the grid to put the faces on it.'));
    [this.colsIn, this.rowsIn] = this.dom.querySelectorAll('.uv-num');
    this.dom.addEventListener('keydown', stop);
    this.dom.addEventListener('pointerdown', stop);
    this.dom.addEventListener('wheel', stop);
    new ResizeObserver(() => this._resize()).observe(this.dom);
  }
  setGrid(cols, rows) {
    this.grid = { cols: Math.max(1, cols | 0), rows: Math.max(1, rows | 0) };
    if (this.colsIn) { this.colsIn.value = this.grid.cols; this.rowsIn.value = this.grid.rows; }
    this.draw();
  }
  _setDrawArea(on) { this.drawArea = on; this.areaBtn?.classList.toggle('primary', on); this.canvas.style.cursor = on ? 'crosshair' : ''; }
  _reset() {
    if (!this.obj || !this.faces.length) return;
    const vf = this.obj.userData.vf, m = this.mesh;
    // back to a world-aligned slot like the one it came from
    const base = vf.mats.findIndex((x, i) => i !== this.slot && x.uv.mode === 'world' && x.map === this.mat.map && this.mat.name.startsWith(x.name));
    if (base >= 0) for (const fi of this.faces) { m.faceMat[fi] = base; m.uvs[fi] = null; }
    else { for (const fi of this.faces) m.uvs[fi] = null; this.mat.uv = { ...this.mat.uv, mode: 'world' }; this.app.sm._rebuildMaterials(this.obj); }
    this.app.sm.updateGeometry(this.obj);
    this._commit('World-aligned texture');
    this._retarget();
  }
  _resize() {
    const w = this.canvas?.parentElement;
    if (!w) return;
    const W = Math.max(50, w.clientWidth), H = Math.max(50, w.clientHeight);
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; this.draw(); }
  }
  _info() {
    if (!this.infoEl) return;
    const m = this.mat;
    this.infoEl.textContent = !this.obj ? '' : `${this.faces.length} face${this.faces.length === 1 ? '' : 's'}${this.all ? ' (all: none selected)' : ''} · slot ${this.slot}: ${m?.name || ''}${this.img ? ` · ${this.img.width}×${this.img.height}` : m?.map ? '' : ' · no texture'}${this.other ? ` · ${this.other} other face(s) use another slot and are left out` : ''}`;
  }
  _status(t) { if (this.statusEl) this.statusEl.textContent = t; }
}

const PLACE = ['faces', 'slot', 'grid', 'cell', 'rect', 'fit_whole', 'flatten', 'rotate', 'flip', 'move', 'scale', 'keep'];

/** One placement. Nothing in here waits, so two calls at the same time can't mix up their objects. */
function place(a, o, p) {
  const U = a.uvEditor, e = a.edit;
  if (a.mode === 'edit' && e.obj !== o) a.setMode('object');
  if (a.mode !== 'edit') { a.sm.select(o); a.setMode('edit'); }
  if (a.mode !== 'edit' || e.obj !== o) throw new Error(`${o.name} can't be edited now`);
  if (e.selectMode !== 'face') e.setSelectMode('face');
  e.selFaces.clear();
  for (const fi of facesOf(o, p)) e.selFaces.add(fi);
  e.rebuildOverlay();
  a.events.emit('editSelection'); // the open texture editor follows
  if (!U.isOpen) U.open();
  U.keep = p.keep !== false;
  if (p.grid) U.setGrid(p.grid[0], p.grid[1]);
  if (p.cell) U.fitCell(p.cell);
  if (p.rect) U.fitTo(p.rect);
  if (p.fit_whole) U.fitTo([0, 0, 1, 1]);
  if (p.flatten) U.flatten();
  if (p.rotate) U.rotate(p.rotate);
  if (p.flip) U.flip(p.flip);
  if (p.move || p.scale) {
    const b = U._box(U._uvs()), ar = U.ar, c = [(b[0] + b[2]) / 2 * ar, (b[1] + b[3]) / 2], d = p.move || [0, 0], s = p.scale || [1, 1];
    U._transform((x, y) => [c[0] + (x - c[0]) * s[0] + d[0] * ar, c[1] + (y - c[1]) * s[1] + d[1]], 'Move texture');
  }
  const b = U.faces.length ? U._box(U._uvs()) : null;
  return { faces: U.faces.length, slot: U.slot, material: U.mat?.name, uv_box: b && b.map((x) => +x.toFixed(4)), texture: U.img ? [U.img.width, U.img.height] : null, ...(U.other && { left_out: U.other }) };
}
/** The faces a placement is for; a wrong list is an error, not "all faces". */
function facesOf(o, p) {
  const m = o.userData.vf.editMesh;
  if (p.faces) {
    if (!p.faces.length) throw new Error('faces is empty');
    const bad = p.faces.filter((fi) => !m.faces[fi]);
    if (bad.length) throw new Error(`${o.name} has no face ${bad.slice(0, 5).join(', ')} (it has ${m.faces.length}, counted from 0)`);
    return p.faces;
  }
  const list = m.faces.map((_, i) => i).filter((i) => p.slot == null || m.faceMat[i] === p.slot);
  if (!list.length) throw new Error(`${o.name} has no faces on slot ${p.slot}`);
  return list;
}

/** For Claude: place a texture on faces without the mouse. */
export function registerUVCommands(app) {
  app.commands.register({
    name: 'uv_place',
    description: 'Texture placement on faces (opens the texture editor in Edit mode). Faces: indices, else the faces of `slot`, else all. Then, in order: grid+cell (atlas part, cell [col,row] from the top left), rect [u0,v0,u1,v1] (v up), fit_whole, flatten, rotate (degrees), flip ("u"|"v"), move [du,dv], scale [su,sv]. keep: keep proportions when fitting (default true). Several face groups or objects: give them all at once in placements: [{faces, cell|rect|…, object?}, …] (one undo step, much faster than a call each; what is given next to placements is the default for all of them). Returns the UV box of the faces (a list with placements).',
    params: { object: 'string?', faces: 'int[]?', slot: 'number|string? slot number or material name', grid: '[cols,rows]?', cell: '[col,row]?', rect: '[u0,v0,u1,v1]?', fit_whole: 'bool?', flatten: 'bool?', rotate: 'number?', flip: 'string?', move: '[du,dv]?', scale: '[su,sv]?', keep: 'bool?', placements: 'object[]? [{object?, faces?, slot?, grid?, cell?, rect?, …}]' },
    run: async (a, p) => {
      const { placements, ...base } = p;
      if (placements && !(Array.isArray(placements) && placements.length)) throw new Error('placements must be a list with at least one placement');
      const list = placements ? placements.map((q) => ({ ...base, ...q })) : [base];
      const at = (i) => (placements ? `Placement ${i + 1}: ` : '');
      const find = (q, i) => { const o = q.object != null && a.sm.resolve(q.object); if (!o) throw new Error(`${at(i)}Object not found: ${q.object}`); return o; };
      // check everything and load the pictures first: from there on nothing waits
      const maps = new Set();
      list.forEach((q, i) => {
        const o = find(q, i), bad = Object.keys(q).find((k) => k !== 'object' && !PLACE.includes(k));
        if (bad) throw new Error(`${at(i)}unknown parameter "${bad}"`);
        try { for (const fi of facesOf(o, q)) { const src = o.userData.vf.mats[o.userData.vf.editMesh.faceMat[fi]]?.map; if (src) maps.add(src); } } catch (e) { throw new Error(at(i) + e.message); }
      });
      const U = a.uvEditor, hold = await U.loadPictures(maps);
      const group = a.beginGroup();
      try {
        const out = list.map((q, i) => { try { return place(a, find(q, i), q); } catch (e) { throw new Error(at(i) + e.message); } });
        return placements ? out : out[0];
      } finally { a.endGroup(group, placements ? `Place textures (${list.length})` : 'Place texture'); hold.release(); }
    },
  });
}
