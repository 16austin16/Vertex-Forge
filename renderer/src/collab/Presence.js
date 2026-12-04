// Where the others are: a camera marker with their name, boxes around what they selected,
// and a lock on the object they edit.
import * as THREE from 'three';

function label(text, color) {
  const cv = document.createElement('canvas'), g = cv.getContext('2d'), f = 'bold 28px system-ui, sans-serif';
  g.font = f;
  cv.width = Math.ceil(g.measureText(text).width) + 24; cv.height = 44;
  g.font = f;
  g.fillStyle = color; g.beginPath(); g.roundRect(0, 0, cv.width, cv.height, 10); g.fill();
  g.fillStyle = '#111'; g.textBaseline = 'middle'; g.fillText(text, 12, 23);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true, sizeAttenuation: false }));
  s.scale.set(cv.width / cv.height * 0.035, 0.035, 1);
  s.center.set(0.5, -0.6);
  s.renderOrder = 10;
  return s;
}

export class Presence {
  constructor(app, collab) {
    this.app = app; this.collab = collab;
    this.map = new Map(); // id -> { name, color, pose, sel, editing, marker, boxes }
    this.group = null;
  }
  _root() {
    if (!this.group) { this.group = new THREE.Group(); this.group.name = '__collab__'; this.app.viewport.overlays.add(this.group); }
    return this.group;
  }
  ids() { return this.map.keys(); }
  get(id) { return this.map.get(id); }
  lockOf(objId) { for (const p of this.map.values()) if (p.editing === objId) return p.name; return null; }

  update(id, m) {
    let p = this.map.get(id);
    if (!p) { p = { boxes: [] }; this.map.set(id, p); }
    const named = p.name !== m.name || p.color !== m.color, was = JSON.stringify([p.sel, p.editing]);
    Object.assign(p, { name: m.name || p.name || 'Friend', color: m.color || p.color || '#ff9f1c', pose: m.pose, sel: m.sel || [], editing: m.editing || null });
    if (named && p.marker) { p.marker.parent?.remove(p.marker); p.marker = null; }
    if (!p.marker) p.marker = this._marker(p);
    const q = p.pose;
    if (q) {
      p.marker.position.fromArray(q.position);
      p.marker.rotation.set(THREE.MathUtils.degToRad(q.pitch), THREE.MathUtils.degToRad(q.yaw), 0, 'YXZ');
    }
    if (named || was !== JSON.stringify([p.sel, p.editing])) this.refresh(true);
    else this.app.viewport.requestRender();
  }
  _marker(p) {
    const g = new THREE.Group(), c = new THREE.Color(p.color);
    // a small camera: box with a lens pointing where they look (-Z)
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.22, 0.22), new THREE.MeshBasicMaterial({ color: c }));
    const lens = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.25, 12), new THREE.MeshBasicMaterial({ color: c }));
    lens.rotation.x = Math.PI / 2; lens.position.z = -0.22;
    g.add(body, lens, label(p.name, p.color));
    g.traverse((x) => { x.raycast = () => {}; });
    this._root().add(g);
    return g;
  }

  /** Boxes, locks and the outliner after selections or objects changed. */
  refresh(lists = false) {
    const sm = this.app.sm;
    for (const o of sm.objects) delete o.userData.vf.peerLock;
    for (const p of this.map.values()) {
      for (const b of p.boxes) { b.parent?.remove(b); b.geometry.dispose(); }
      p.boxes = [];
      for (const id of p.sel || []) {
        const o = sm.getById(id);
        if (!o || !o.visible) continue;
        const box = new THREE.Box3().setFromObject(o);
        if (box.isEmpty()) continue;
        box.expandByScalar(0.03);
        const h = new THREE.Box3Helper(box, new THREE.Color(p.color));
        h.raycast = () => {};
        this._root().add(h);
        p.boxes.push(h);
      }
      const e = p.editing && sm.getById(p.editing);
      if (e) {
        e.userData.vf.peerLock = p.name;
        if (this.app.mode === 'edit' && this.app.edit.obj === e && !this._warned) { this._warned = true; this.app.toast(`${p.name} is editing ${e.name} too: only one of you should`, 'warn', 6000); }
      }
    }
    if (!this.lockedEditing()) this._warned = false;
    if (sm.active?.userData.vf.peerLock) this.app._attachGizmo();
    if (lists) this.app.events.emit('scene'); // outliner marks
    this.app.viewport.requestRender();
  }
  lockedEditing() { return this.app.mode === 'edit' && !!this.app.edit.obj?.userData.vf.peerLock; }

  drop(id) {
    const p = this.map.get(id);
    if (!p) return;
    p.marker?.parent?.remove(p.marker);
    for (const b of p.boxes) b.parent?.remove(b);
    this.map.delete(id);
    this.refresh(true);
  }
  clear() { for (const id of [...this.map.keys()]) this.drop(id); }
  /** Who has this object selected: [{ name, color }]. */
  selecting(objId) { return [...this.map.values()].filter((p) => p.sel?.includes(objId) || p.editing === objId); }
}
