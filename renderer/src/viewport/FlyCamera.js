// FlyCamera — game-style viewport navigation.
//   WASD            move (always active while the viewport has focus, no Ctrl/Alt)
//   Q / E           down / up (while a look button is held, or anytime in Object mode)
//   Space / C       up / down (always)
//   Hold Mouse Wheel (middle button) or Right mouse + drag  → look around
//   Mouse wheel scroll → dolly forward/back   (while looking: change fly speed)
//   Shift = fast, Left Ctrl (or Alt) = slow
//   Alt + Left drag → orbit around the pivot (selection or point under cursor)
//   F → frame selection
import * as THREE from 'three';

export class FlyCamera {
  constructor(camera, dom, settings) {
    this.camera = camera;
    this.dom = dom;
    this.settings = settings; // { lookSensitivity, invertY, flySpeed, wheelMode, ... }
    this.yaw = 0; this.pitch = 0;
    this.keys = new Set();
    this.looking = false;
    this.orbiting = false;
    this.velocity = new THREE.Vector3();
    this.pivot = new THREE.Vector3();
    this.enabled = true;
    this.allowQE = () => true; // app overrides (edit mode uses E for extrude)
    this.onChange = () => {};
    this._tween = null;
    this.camera.rotation.order = 'YXZ';
    this._bind();
  }

  get speed() { return this.settings.get('flySpeed'); }
  set speed(v) { this.settings.set('flySpeed', THREE.MathUtils.clamp(v, 0.05, 500)); }

  setPose(position, yawDeg, pitchDeg) {
    this.camera.position.fromArray(position);
    this.yaw = THREE.MathUtils.degToRad(yawDeg);
    this.pitch = THREE.MathUtils.degToRad(pitchDeg);
    this._apply();
  }

  lookAt(target) {
    const t = Array.isArray(target) ? new THREE.Vector3().fromArray(target) : target;
    const d = new THREE.Vector3().subVectors(t, this.camera.position);
    if (d.lengthSq() < 1e-10) return;
    d.normalize();
    this.pitch = Math.asin(THREE.MathUtils.clamp(d.y, -1, 1));
    this.yaw = Math.atan2(-d.x, -d.z);
    this._apply();
  }

  getPose() {
    return {
      position: this.camera.position.toArray(),
      yaw: THREE.MathUtils.radToDeg(this.yaw),
      pitch: THREE.MathUtils.radToDeg(this.pitch),
      forward: this.forward().toArray(),
      speed: this.speed,
    };
  }

  forward(out = new THREE.Vector3()) { return out.set(0, 0, -1).applyQuaternion(this.camera.quaternion); }

  /** Smoothly move so that `box` (THREE.Box3) fills the view. */
  frame(box, animate = true) {
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 0.05);
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = r / Math.sin(fov / 2) * 1.1;
    const dir = this.forward();
    const target = sphere.center.clone().addScaledVector(dir, -dist);
    this.pivot.copy(sphere.center);
    if (!animate) { this.camera.position.copy(target); this._apply(); return; }
    this._tween = { from: this.camera.position.clone(), to: target, t: 0 };
  }

  _apply() {
    this.pitch = THREE.MathUtils.clamp(this.pitch, -Math.PI / 2 + 0.001, Math.PI / 2 - 0.001);
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();
    this.onChange();
  }

  _bind() {
    const dom = this.dom;
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      if (e.button === 1 || e.button === 2) {
        e.preventDefault();
        e.stopImmediatePropagation(); // look buttons belong to the camera, not the gizmo
        this.looking = true;
        this._lookButton = e.button;
        this._moved = 0;
        this._downAt = { x: e.clientX, y: e.clientY, t: performance.now() };
        dom.requestPointerLock?.();
      } else if (e.button === 0 && e.altKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.orbiting = true;
        dom.requestPointerLock?.();
      }
    }, true);
    window.addEventListener('pointerup', (e) => {
      if (this.looking && e.button === this._lookButton) {
        this.looking = false;
        if (document.pointerLockElement === dom) document.exitPointerLock();
        // a right click without dragging opens the context menu instead of looking
        if (e.button === 2 && this._moved < 4 && this._downAt) {
          const at = this._downAt;
          setTimeout(() => this.onContextClick?.(at.x, at.y), 0);
        }
      }
      if (this.orbiting && e.button === 0) {
        this.orbiting = false;
        if (document.pointerLockElement === dom) document.exitPointerLock();
      }
    });
    window.addEventListener('pointermove', (e) => {
      if (!this.looking && !this.orbiting) return;
      const sens = this.settings.get('lookSensitivity') * 0.0025;
      const inv = this.settings.get('invertY') ? -1 : 1;
      const d = this._delta(e);
      if (!d) return;
      const [dx, dy] = d;
      this._moved += Math.abs(dx) + Math.abs(dy);
      if (this.looking) {
        this.yaw -= dx * sens;
        this.pitch -= dy * sens * inv;
        this._apply();
      } else if (this.orbiting) {
        const offset = new THREE.Vector3().subVectors(this.camera.position, this.pivot);
        const sph = new THREE.Spherical().setFromVector3(offset);
        sph.theta -= dx * sens;
        sph.phi = THREE.MathUtils.clamp(sph.phi - dy * sens * inv, 0.01, Math.PI - 0.01);
        offset.setFromSpherical(sph);
        this.camera.position.copy(this.pivot).add(offset);
        this.lookAt(this.pivot);
      }
    });
    // the first move after the mouse is locked can carry the jump to the lock point: skip it
    document.addEventListener('pointerlockchange', () => { this._skip = 1; });
    dom.addEventListener('wheel', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      const steps = -Math.sign(e.deltaY);
      if (this.looking || this.settings.get('wheelMode') === 'speed') {
        this.speed = this.speed * (steps > 0 ? 1.2 : 1 / 1.2);
        this.onSpeed?.(this.speed);
      } else {
        // dolly along view direction, scaled by fly speed
        const step = this.speed * 0.35 * (e.shiftKey ? 4 : 1);
        this.camera.position.addScaledVector(this.forward(), steps * step);
        this.onChange();
      }
    }, { passive: false });

    window.addEventListener('keydown', (e) => {
      if (isTyping(e)) return;
      const k = e.code;
      if (k === 'ControlLeft' || k === 'ControlRight') { this.keys.add(k); return; }
      // Ctrl+key is a shortcut unless we're already flying or holding a look button
      if ((e.ctrlKey || e.metaKey) && !this.looking && !this.isMoving() && !CTRL_FREE.has(k)) return;
      if (MOVE_KEYS.has(k)) {
        if ((k === 'KeyQ' || k === 'KeyE') && !this.looking && !this.allowQE()) return;
        this.keys.add(k);
        if (this.looking || ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'].includes(k)) e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.looking = false; this.orbiting = false; });
  }

  /**
   * Mouse movement of one event, or null to ignore it. With the mouse locked, Chromium on Windows
   * sometimes reports one move hundreds of pixels long when the mouse moves fast, which spun the
   * camera to the ground or far round. Such a lone jump, far bigger than the moves around it, is dropped.
   */
  _delta(e) {
    const dx = e.movementX || 0, dy = e.movementY || 0;
    if (this._skip) { this._skip = 0; if (Math.abs(dx) + Math.abs(dy) > 50) return null; }
    const len = Math.hypot(dx, dy), now = performance.now();
    if (!this._avg || now - this._avgAt > 150) this._avg = 0; // after a pause, start over
    this._avgAt = now;
    if (len > 400 && len > Math.max(60, this._avg) * 8) { this._spikes = (this._spikes || 0) + 1; if (this._spikes <= 2) return null; }
    this._spikes = 0;
    this._avg = this._avg * 0.7 + len * 0.3;
    return [dx, dy];
  }

  /** True while any movement key is held. */
  isMoving() {
    for (const k of this.keys) if (FLY_KEYS.has(k)) return true;
    return false;
  }

  /** True if a key is currently consumed by camera movement. */
  consumes(e) {
    if (isTyping(e)) return false;
    if ((e.ctrlKey || e.metaKey) && !this.looking && !this.isMoving() && !CTRL_FREE.has(e.code)) return false;
    if (this.looking) return MOVE_KEYS.has(e.code) || e.code.startsWith('Shift');
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'KeyC'].includes(e.code)) return true;
    if ((e.code === 'KeyQ' || e.code === 'KeyE') && this.allowQE()) return true;
    return false;
  }

  update(dt) {
    if (this._tween) {
      this._tween.t = Math.min(1, this._tween.t + dt * 4);
      const s = 1 - Math.pow(1 - this._tween.t, 3);
      this.camera.position.lerpVectors(this._tween.from, this._tween.to, s);
      if (this._tween.t >= 1) this._tween = null;
      this.onChange();
    }
    if (!this.enabled) return false;
    const k = this.keys;
    const input = new THREE.Vector3(
      (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0),
      (k.has('KeyE') || k.has('Space') ? 1 : 0) - (k.has('KeyQ') || k.has('KeyC') ? 1 : 0),
      (k.has('KeyS') ? 1 : 0) - (k.has('KeyW') ? 1 : 0),
    );
    let mult = 1;
    if (k.has('ShiftLeft') || k.has('ShiftRight')) mult = 3.5;
    if (k.has('AltLeft') || k.has('AltRight') || k.has('ControlLeft') || k.has('ControlRight') || this.slowToggle) mult = 0.25;
    const target = new THREE.Vector3();
    if (this.looking && input.lengthSq() > 0) this._moved = 999; // flew while holding → not a click
    if (input.lengthSq() > 0) {
      input.normalize();
      const fwd = this.forward();
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      if (this.settings.get('flyMode') === 'horizontal') { fwd.y = 0; fwd.normalize(); right.y = 0; right.normalize(); }
      target.addScaledVector(right, input.x).addScaledVector(fwd, -input.z).addScaledVector(new THREE.Vector3(0, 1, 0), input.y);
      target.multiplyScalar(this.speed * mult);
    }
    // smooth acceleration / deceleration
    const accel = this.settings.get('smoothing') ? 1 - Math.exp(-dt * 14) : 1;
    this.velocity.lerp(target, accel);
    if (this.velocity.lengthSq() < 1e-8) { this.velocity.set(0, 0, 0); return !!this._tween; }
    this.camera.position.addScaledVector(this.velocity, dt);
    this.camera.updateMatrixWorld();
    this.onChange();
    return true;
  }
}

// Ctrl+these have no shortcut, so they start slow flight even from standstill
const CTRL_FREE = new Set(['KeyW', 'KeyQ', 'Space']);
const FLY_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'Space', 'KeyC']);
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'Space', 'KeyC', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight']);

export function isTyping(e) {
  const t = e.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}
