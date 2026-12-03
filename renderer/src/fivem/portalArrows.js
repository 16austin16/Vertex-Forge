// An arrow on every portal showing which way it points (From room → To room). Green = right way, red = flipped,
// yellow = can't tell. Drawn as an overlay: not part of the scene, never exported or picked.
import * as THREE from 'three';
import { getFivem } from './model.js';
import { portalInfo } from './mlo.js';
import { toApp } from './coords.js';

const COLORS = { ok: 0x3ddc6f, bad: 0xff4040, unknown: 0xffd34d };

export class PortalArrows {
  constructor(app) {
    this.app = app;
    this.group = new THREE.Group();
    this.group.name = '__portal_arrows__';
    app.viewport.overlays.add(this.group);
    const shaft = new THREE.CylinderGeometry(0.035, 0.035, 0.7, 10).translate(0, 0.35, 0);
    const head = new THREE.ConeGeometry(0.12, 0.3, 14).translate(0, 0.85, 0);
    this.parts = [shaft, head]; // along +Y, 1 m long
    this.mats = Object.fromEntries(Object.entries(COLORS).map(([k, c]) => [k, new THREE.MeshBasicMaterial({ color: c, depthTest: false, transparent: true, opacity: 0.9 })]));
    this.pending = false;
    for (const ev of ['scene', 'transform', 'mode', 'extensions']) app.events.on(ev, () => this.queue());
  }

  queue() {
    if (this.pending) return;
    this.pending = true;
    setTimeout(() => { this.pending = false; this.update(); }, 30);
  }

  update() {
    const a = this.app;
    this.group.clear();
    if (a.settings.get('fivemMode')) {
      for (const o of a.sm.objects) {
        if (getFivem(o)?.type !== 'portal' || !o.visible) continue;
        o.updateMatrixWorld(true);
        const p = portalInfo(a, o);
        if (p.corners.length !== 4 || !p.normal) continue;
        const C = p.corners.map((c) => new THREE.Vector3(...toApp(c)));
        const mid = C.reduce((s, c) => s.add(c), new THREE.Vector3()).divideScalar(4);
        const size = Math.max(0.25, Math.min(1.2, Math.min(C[0].distanceTo(C[1]), C[1].distanceTo(C[2])) * 0.6));
        const arrow = new THREE.Group();
        const mat = this.mats[p.winding_ok === false ? 'bad' : p.winding_ok ? 'ok' : 'unknown'];
        for (const g of this.parts) { const m = new THREE.Mesh(g, mat); m.renderOrder = 9; m.raycast = () => {}; arrow.add(m); }
        arrow.position.copy(mid);
        arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...toApp(p.normal)).normalize());
        arrow.scale.setScalar(size);
        arrow.userData.portal = o.name;
        this.group.add(arrow);
      }
    }
    a.viewport.requestRender();
  }
}
