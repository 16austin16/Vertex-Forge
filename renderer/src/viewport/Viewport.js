// Viewport — WebGL renderer, grid, lights, picking, selection overlays, gizmo.
import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { FlyCamera } from './FlyCamera.js';
import { STUD } from '../io/exporters.js';

const SEL_COLOR = 0xf29a1f, ACTIVE_COLOR = 0xffd27a;

export class Viewport {
  constructor(app, container) {
    this.app = app;
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = false;
    container.appendChild(this.renderer.domElement);
    this.dom = this.renderer.domElement;
    this.dom.tabIndex = 0;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x2b2b2b);
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.02, 5000);
    this.helpers = new THREE.Group(); this.helpers.name = '__helpers__';
    this.scene.add(this.helpers);
    this.overlays = new THREE.Group(); this.overlays.name = '__overlays__';
    this.scene.add(this.overlays);

    this._setupLights();
    this._setupGrid();

    this.fly = new FlyCamera(this.camera, this.dom, app.settings);
    this.fly.setPose([7, 5, 9], 37, -22);
    this.fly.onChange = () => this.requestRender();

    this.raycaster = new THREE.Raycaster();
    this.raycaster.params.Line.threshold = 0.05;

    // transform gizmo
    this.gizmo = new TransformControls(this.camera, this.dom);
    this.gizmo.setSize(0.9);
    this.gizmoHelper = this.gizmo.getHelper();
    this.scene.add(this.gizmoHelper);
    this.gizmo.addEventListener('change', () => this.requestRender());

    this._needsRender = true;
    this._clock = new THREE.Timer();
    this._selectionLines = new Map();

    this._setupResize();
    this._setupPointer();
    this._loop();
  }

  _setupLights() {
    const hemi = new THREE.HemisphereLight(0xdfe8ff, 0x3a3530, 1.4);
    this.scene.add(hemi);
    this.hemi = hemi;
    const sun = new THREE.DirectionalLight(0xffffff, 2.0);
    sun.position.set(6, 12, 8);
    this.scene.add(sun);
    this.sun = sun;
    // headlight-style fill that follows the camera so back faces are never pitch black
    this.fill = new THREE.DirectionalLight(0xffffff, 0.6);
    this.scene.add(this.fill);
    this.scene.add(this.fill.target);
  }

  _setupGrid() {
    // The grid follows the camera (snapped to its major cells, so lines stay fixed in the world) and
    // scales by powers of 10 with height, like Blender: it's always there, even at GTA map coordinates.
    this.grid = new THREE.Group();
    this.grid.name = '__grid__';
    this.gridMove = new THREE.Group();
    const minor = new THREE.GridHelper(400, 400, 0x3a3a3a, 0x353535);
    minor.material.depthWrite = false;
    const major = new THREE.GridHelper(400, 40, 0x4a4a4a, 0x474747);
    major.material.depthWrite = false;
    this.gridMove.add(minor, major);
    // world axes stay at the true origin (red = X, blue = Z), long enough to be seen from anywhere
    const L = 100000;
    const axes = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-L, 0, 0), new THREE.Vector3(L, 0, 0), new THREE.Vector3(0, 0, -L), new THREE.Vector3(0, 0, L)]),
      new THREE.LineBasicMaterial({ vertexColors: true, depthWrite: false }),
    );
    axes.geometry.setAttribute('color', new THREE.Float32BufferAttribute([0.85, 0.25, 0.3, 0.85, 0.25, 0.3, 0.3, 0.5, 0.95, 0.3, 0.5, 0.95], 3));
    axes.position.y = 0.0005;
    axes.frustumCulled = false;
    this.gridAxes = axes;
    this.grid.add(this.gridMove, axes);
    this.grid.renderOrder = -1;
    this.scene.add(this.grid);
    this.grid.visible = this.app.settings.get('showGrid');
    this.app.settings.on('change:showGrid', (v) => { this.grid.visible = v; this.requestRender(); });
    this.app.settings.on('change:gridHeight', () => this.requestRender());
    this.app.settings.on('change:gridUnit', () => { this._updateGrid(); this.requestRender(); });
  }

  /** Ground plane at the grid height (for placing objects). */
  groundPlane() { return new THREE.Plane(new THREE.Vector3(0, 1, 0), -(+this.app.settings.get('gridHeight') || 0)); }

  /** Grid square size in metres: 1 m, or 1 stud (0.28 m) for Roblox. */
  gridUnit() { return this.app.settings.get('gridUnit') === 'stud' ? STUD : 1; }

  /** Keep the grid under the camera; cell size 1 unit (m or stud) near the ground, 10 / 100 … higher up. */
  _updateGrid() {
    const c = this.camera.position;
    const gy = +this.app.settings.get('gridHeight') || 0;
    const h = Math.abs(c.y - gy), u = this.gridUnit();
    const scale = u * Math.pow(10, Math.max(0, Math.floor(Math.log10(Math.max(1, h / 25 / u)))));
    const step = 10 * scale; // major cell
    this.gridMove.scale.setScalar(scale);
    this.gridMove.position.set(Math.round(c.x / step) * step, gy, Math.round(c.z / step) * step);
    this.gridAxes.position.y = gy + 0.0005;
  }

  _setupResize() {
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(this.container);
    this.resize();
  }

  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.dom.style.width = w + 'px';
    this.dom.style.height = h + 'px';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  requestRender() { this._needsRender = true; }

  _loop() {
    requestAnimationFrame(() => this._loop());
    this._clock.update(); const dt = Math.min(this._clock.getDelta(), 0.1);
    const moved = this.fly.update(dt);
    if (moved) this.app.events.emit('camera');
    if (!this._needsRender && !moved) return;
    this._needsRender = false;
    this.render();
  }

  render() {
    this._updateGrid();
    this.fill.position.copy(this.camera.position);
    this.fill.target.position.copy(this.camera.position).add(this.fly.forward());
    this.app.events.emit('beforeRender');
    this.renderer.render(this.scene, this.camera);
  }

  /** PNG data URL of the viewport (optionally at a given size). */
  screenshot({ width, height } = {}) {
    const oldSize = this.renderer.getSize(new THREE.Vector2());
    if (width && height) {
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }
    this.render();
    const url = this.dom.toDataURL('image/png');
    if (width && height) {
      this.renderer.setSize(oldSize.x, oldSize.y, false);
      this.camera.aspect = oldSize.x / oldSize.y;
      this.camera.updateProjectionMatrix();
      this.render();
    }
    return url;
  }

  /** Square PNG thumbnail of just these objects, from a 3/4 angle. */
  renderThumbnail(objects, size = 192) {
    const box = new THREE.Box3();
    objects.forEach((o) => box.expandByObject(o));
    if (box.isEmpty()) return null;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const cam = new THREE.PerspectiveCamera(35, 1, 0.01, 10000);
    const dist = Math.max(sphere.radius, 0.05) / Math.sin(THREE.MathUtils.degToRad(35 / 2)) * 1.05;
    cam.position.copy(sphere.center).add(new THREE.Vector3(1, 0.75, 1.2).normalize().multiplyScalar(dist));
    cam.lookAt(sphere.center);
    cam.updateMatrixWorld();
    const keep = new Set(objects);
    const hidden = [];
    const hide = (o) => { if (o.visible) { o.visible = false; hidden.push(o); } };
    this.app.sm.objects.forEach((o) => { if (!keep.has(o)) hide(o); });
    objects.forEach((o) => o.children.forEach(hide)); // selection outlines, wireframes, edit overlays
    [this.grid, this.gizmoHelper, this.overlays].forEach(hide);
    const oldBg = this.scene.background;
    this.scene.background = new THREE.Color(0x3a3a3c);
    const oldSize = this.renderer.getSize(new THREE.Vector2());
    const oldRatio = this.renderer.getPixelRatio();
    this.fill.position.copy(cam.position);
    this.fill.target.position.copy(sphere.center);
    try {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(size, size, false);
      this.renderer.render(this.scene, cam);
      return this.dom.toDataURL('image/png');
    } finally {
      this.scene.background = oldBg;
      hidden.forEach((o) => (o.visible = true));
      this.renderer.setPixelRatio(oldRatio);
      this.renderer.setSize(oldSize.x, oldSize.y, false);
      this.render();
    }
  }

  /**
   * Square PNG preview of a material on a sphere (1 m across, textures tiled at the material's tile size)
   * in front of a checker backdrop, so transparency (glass, decals) reads. Async: waits for textures.
   */
  async renderMaterialPreview(mat, size = 128) {
    if (!this._matPrev) {
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x2e2e30);
      scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x3a3530, 1.3));
      const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(2, 3, 3); scene.add(sun);
      const rim = new THREE.DirectionalLight(0x9fc4ff, 0.8); rim.position.set(-3, 1, -2); scene.add(rim);
      // checker backdrop
      const cv = document.createElement('canvas'); cv.width = cv.height = 64;
      const g = cv.getContext('2d');
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { g.fillStyle = (x + y) % 2 ? '#3b3b3e' : '#4a4a4e'; g.fillRect(x * 8, y * 8, 8, 8); }
      const ct = new THREE.CanvasTexture(cv); ct.colorSpace = THREE.SRGBColorSpace; ct.magFilter = THREE.NearestFilter;
      const back = new THREE.Mesh(new THREE.PlaneGeometry(3, 3), new THREE.MeshBasicMaterial({ map: ct }));
      back.position.z = -1.2; scene.add(back);
      const geo = new THREE.SphereGeometry(0.5, 48, 32);
      const sphere = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
      scene.add(sphere);
      const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
      cam.position.set(0, 0.35, 2.3); cam.lookAt(0, 0, 0);
      this._matPrev = { scene, sphere, cam, uvBase: geo.getAttribute('uv').array.slice() };
    }
    const P = this._matPrev;
    // tile like in the viewport: sphere circumference ~3.14 m, height ~1.57 m
    const tile = mat?.uv?.scale > 0 ? mat.uv.scale : 1;
    const uv = P.sphere.geometry.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) { uv.array[2 * i] = P.uvBase[2 * i] * (Math.PI / tile); uv.array[2 * i + 1] = P.uvBase[2 * i + 1] * (Math.PI / 2 / tile); }
    uv.needsUpdate = true;
    const m = this.app.sm._makeMaterial(mat || {});
    const load = async (url, srgb) => {
      if (!url) return null;
      const t = await new THREE.TextureLoader().loadAsync(url);
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      return t;
    };
    try {
      const [map, nrm] = await Promise.all([load(mat?.map, true), load(mat?.normalMap, false)]);
      if (map) { m.map = map; if (m.emissiveMap) m.emissiveMap = map; }
      if (nrm) m.normalMap = nrm;
      m.side = THREE.FrontSide;
      m.needsUpdate = true;
      P.sphere.material = m;
      const oldSize = this.renderer.getSize(new THREE.Vector2()), oldRatio = this.renderer.getPixelRatio();
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(size, size, false);
      this.renderer.render(P.scene, P.cam);
      const url = this.dom.toDataURL('image/png');
      this.renderer.setPixelRatio(oldRatio);
      this.renderer.setSize(oldSize.x, oldSize.y, false);
      this.render();
      map?.dispose(); nrm?.dispose();
      return url;
    } finally {
      m.dispose();
    }
  }

  /** Square PNG of any Object3D (not part of the scene) from a 3/4 angle, in a small studio setup. */
  renderObjectPreview(object, size = 160) {
    if (!this._objPrev) {
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x3a3a3c);
      scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x3a3530, 1.5));
      const sun = new THREE.DirectionalLight(0xffffff, 2.0); sun.position.set(3, 5, 4); scene.add(sun);
      const fill = new THREE.DirectionalLight(0xbcd4ff, 0.7); fill.position.set(-4, 2, -3); scene.add(fill);
      this._objPrev = { scene, cam: new THREE.PerspectiveCamera(32, 1, 0.01, 5000) };
    }
    const P = this._objPrev;
    P.scene.add(object);
    object.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(object);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 0.05);
    const dist = r / Math.sin(THREE.MathUtils.degToRad(32 / 2)) * 1.08;
    P.cam.position.copy(sphere.center).add(new THREE.Vector3(1, 0.7, 1.25).normalize().multiplyScalar(dist));
    P.cam.near = Math.max(0.01, dist - r * 2); P.cam.far = dist + r * 2;
    P.cam.updateProjectionMatrix();
    P.cam.lookAt(sphere.center);
    const oldSize = this.renderer.getSize(new THREE.Vector2()), oldRatio = this.renderer.getPixelRatio();
    try {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(size, size, false);
      this.renderer.render(P.scene, P.cam);
      return this.dom.toDataURL('image/png');
    } finally {
      P.scene.remove(object);
      this.renderer.setPixelRatio(oldRatio);
      this.renderer.setSize(oldSize.x, oldSize.y, false);
      this.render();
    }
  }

  // ---------- picking ----------
  ndc(e) {
    const r = this.dom.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  pickObject(e, objects = this.app.sm.objects.filter((o) => o.visible && !o.userData.vf.locked && !o.userData.vf.peerLock)) {
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const hits = this.raycaster.intersectObjects(objects, false);
    return hits[0] || null;
  }

  /** World→screen pixel coords (relative to canvas). */
  toScreen(v, out = new THREE.Vector2()) {
    const p = v.clone().project(this.camera);
    const r = this.dom.getBoundingClientRect();
    return out.set((p.x + 1) / 2 * r.width, (1 - p.y) / 2 * r.height);
  }

  _setupPointer() {
    const dom = this.dom;
    this.boxEl = document.createElement('div');
    this.boxEl.className = 'box-select';
    this.container.appendChild(this.boxEl);
    let down = null;
    dom.addEventListener('pointerdown', (e) => {
      dom.focus();
      if (e.button !== 0 || e.altKey) return;
      if (this.gizmo.dragging || this.gizmo.axis) return; // gizmo handles it
      const r = dom.getBoundingClientRect();
      down = { x: e.clientX - r.left, y: e.clientY - r.top, e };
    });
    window.addEventListener('pointermove', (e) => {
      if (!down) return;
      const r = dom.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if (Math.abs(x - down.x) + Math.abs(y - down.y) > 5) {
        down.box = true;
        Object.assign(this.boxEl.style, {
          display: 'block', left: Math.min(x, down.x) + 'px', top: Math.min(y, down.y) + 'px',
          width: Math.abs(x - down.x) + 'px', height: Math.abs(y - down.y) + 'px',
        });
      }
    });
    window.addEventListener('pointerup', (e) => {
      if (!down || e.button !== 0) return;
      const r = dom.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      const mode = e.shiftKey ? 'toggle' : e.ctrlKey ? 'remove' : 'replace';
      if (down.box) {
        this.boxEl.style.display = 'none';
        const rect = { x0: Math.min(x, down.x), y0: Math.min(y, down.y), x1: Math.max(x, down.x), y1: Math.max(y, down.y) };
        this.app.handleBoxSelect(rect, mode === 'toggle' ? 'add' : mode);
      } else {
        this.app.handleClick(e, mode);
      }
      down = null;
    });
  }

  // ---------- selection overlays (object mode) ----------
  refreshSelectionOverlay() {
    for (const [, l] of this._selectionLines) { l.parent?.remove(l); l.geometry.dispose(); l.material.dispose(); }
    this._selectionLines.clear();
    const sm = this.app.sm;
    if (this.app.mode !== 'object') { this.requestRender(); return; }
    for (const o of sm.selection) {
      const eg = new THREE.EdgesGeometry(o.geometry, 25);
      const line = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: o === sm.active ? ACTIVE_COLOR : SEL_COLOR, depthTest: true, transparent: true, opacity: 0.95 }));
      line.name = '__sel__';
      line.renderOrder = 2;
      line.raycast = () => {};
      o.add(line);
      this._selectionLines.set(o, line);
    }
    this.requestRender();
  }

  setWireframeOverlay(on) {
    for (const o of this.app.sm.objects) {
      const old = o.children.find((c) => c.name === '__wire__');
      if (old) { o.remove(old); old.geometry.dispose(); old.material.dispose(); }
      if (on) {
        const w = new THREE.LineSegments(new THREE.WireframeGeometry(o.geometry), new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35 }));
        w.name = '__wire__'; w.raycast = () => {};
        o.add(w);
      }
    }
    this.requestRender();
  }
}
