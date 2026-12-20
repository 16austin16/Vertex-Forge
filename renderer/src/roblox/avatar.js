// Roblox avatar accessories (rigid UGC): a reference body, the attachment points, the allowed bounding box
// per accessory type and a check against Roblox's rigid-accessory rules.
// Numbers from create.roblox.com/docs/avatar/rigid-accessories/specifications (read 2026-12-19).
// The body is a blocky stand-in with classic R15 proportions (Roblox does not publish default part sizes):
// it is for placing things, not an exact copy of any Roblox body. The character faces -Z; its right is +X.
import * as THREE from 'three';
import { STUD } from '../io/exporters.js';
import { finalMesh } from '../core/modifiers.js';
import { analyzeMesh } from '../core/analysis.js';

export const ACC_TRI_LIMIT = 4000;
export const ACC_TEX_LIMIT = 2048;

/** Body parts, studs: [name, centre, size]. Feet on the floor, total height 5.2 studs. */
const BODY = [
  ['Head', [0, 4.6, 0], [1.2, 1.2, 1.2]],
  ['UpperTorso', [0, 3.2, 0], [2, 1.6, 1]],
  ['LowerTorso', [0, 2.2, 0], [2, 0.4, 1]],
  ['RightArm', [1.5, 3, 0], [1, 2, 1]],
  ['LeftArm', [-1.5, 3, 0], [1, 2, 1]],
  ['RightLeg', [0.5, 1, 0], [1, 2, 1]],
  ['LeftLeg', [-0.5, 1, 0], [1, 2, 1]],
];

/** Attachment points on that body, studs. */
export const ATTACHMENTS = {
  HatAttachment: [0, 5.2, 0],
  HairAttachment: [0, 5.2, 0],
  FaceFrontAttachment: [0, 4.6, -0.6],
  FaceCenterAttachment: [0, 4.6, 0],
  NeckAttachment: [0, 4, 0],
  RightCollarAttachment: [1, 4, 0],
  LeftCollarAttachment: [-1, 4, 0],
  RightShoulderAttachment: [1.5, 4, 0],
  LeftShoulderAttachment: [-1.5, 4, 0],
  BodyFrontAttachment: [0, 3.2, -0.5],
  BodyBackAttachment: [0, 3.2, 0.5],
  WaistFrontAttachment: [0, 2.2, -0.5],
  WaistCenterAttachment: [0, 2.2, 0],
  WaistBackAttachment: [0, 2.2, 0.5],
};

export const BODY_SCALES = ['Normal', 'Slender', 'Classic'];

// [width, height, depth] in studs per body scale (Normal, Slender, Classic)
const B = {
  Hat: [[1.87, 2.5, 1.87], [1.78, 2.5, 1.78], [3, 4, 3]],
  Hair: [[1.87, 3.12, 2.18], [1.78, 3.12, 2.08], [3, 5, 3.5]],
  Face: [[1.87, 1.25, 1.25], [1.78, 1.25, 1.18], [3, 2, 2]],
  Brow: [[1.5, 0.5, 0.5], [1.5, 0.5, 0.5], [1.5, 0.5, 0.5]],
  Neck: [[2.95, 3.68, 2.16], [2.59, 3.39, 1.92], [3, 3, 2]],
  ShoulderNeck: [[6.9, 3.68, 3.24], [6.05, 3.39, 2.88], [7, 3, 3]],
  Collar: [[2.95, 3.68, 3.24], [2.59, 3.39, 2.88], [3, 3, 3]],
  Shoulder: [[2.67, 4.4, 3.09], [2.37, 3.96, 2.75], [3, 3, 3]],
  Front: [[2.95, 3.68, 3.24], [2.59, 3.39, 2.88], [3, 3, 3]],
  Back: [[9.86, 8.59, 4.87], [8.64, 7.91, 4.32], [10, 7, 4.5]],
  Waist: [[3.94, 4.29, 7.57], [3.76, 3.29, 6.73], [4, 3.5, 7]],
};
// Boxes not centred on their attachment, as fractions of the box: [part above, part in front]
// (Hair 1.25 up of 3.12 and 0.9375 in front of 2.18; Back 1.623 in front of 4.87; Waist 1.842 up of 4.29)
const OFFSET = { Hair: [1.25 / 3.125, 0.9375 / 2.1875], Back: [0.5, 1.623 / 4.869], Waist: [1.842 / 4.299, 0.5] };

/** Accessory types: label, attachments (first is the default) and the bounds key for each attachment. */
export const ACCESSORY_TYPES = {
  Hat: { label: 'Hat', at: { HatAttachment: 'Hat' } },
  Hair: { label: 'Hair', at: { HairAttachment: 'Hair' } },
  Face: { label: 'Face', at: { FaceFrontAttachment: 'Face', FaceCenterAttachment: 'Face' } },
  Eyebrow: { label: 'Eyebrow', at: { FaceFrontAttachment: 'Brow', FaceCenterAttachment: 'Brow' } },
  Eyelash: { label: 'Eyelash', at: { FaceFrontAttachment: 'Brow', FaceCenterAttachment: 'Brow' } },
  Neck: { label: 'Neck', at: { NeckAttachment: 'Neck' } },
  Shoulder: { label: 'Shoulder', at: { NeckAttachment: 'ShoulderNeck', RightCollarAttachment: 'Collar', LeftCollarAttachment: 'Collar', RightShoulderAttachment: 'Shoulder', LeftShoulderAttachment: 'Shoulder' } },
  Front: { label: 'Front', at: { BodyFrontAttachment: 'Front' } },
  Back: { label: 'Back', at: { BodyBackAttachment: 'Back' } },
  Waist: { label: 'Waist', at: { WaistFrontAttachment: 'Waist', WaistCenterAttachment: 'Waist', WaistBackAttachment: 'Waist' } },
};

/** The object's accessory setting: { type, attachment } or null. */
export function accessoryOf(o) {
  const a = o?.userData?.vf?.props?.robloxAccessory;
  if (!a || !ACCESSORY_TYPES[a.type]) return null;
  const at = ACCESSORY_TYPES[a.type].at;
  return { type: a.type, attachment: at[a.attachment] ? a.attachment : Object.keys(at)[0] };
}

/** Allowed box (metres, world) for an accessory type at an attachment and body scale. */
export function boundsBox(type, attachment, scale = 'Normal') {
  const t = ACCESSORY_TYPES[type];
  const key = t.at[attachment] ?? Object.values(t.at)[0];
  const [w, h, d] = B[key][Math.max(0, BODY_SCALES.indexOf(scale))];
  const [up, front] = OFFSET[key] || [0.5, 0.5];
  const p = ATTACHMENTS[attachment] ?? ATTACHMENTS[Object.keys(t.at)[0]];
  // front is -Z
  const min = new THREE.Vector3(p[0] - w / 2, p[1] - h * (1 - up), p[2] - d * front);
  const max = new THREE.Vector3(p[0] + w / 2, p[1] + h * up, p[2] + d * (1 - front));
  return new THREE.Box3(min.multiplyScalar(STUD), max.multiplyScalar(STUD));
}

function triangles(o) {
  const m = finalMesh(o);
  let n = 0;
  for (const f of m.faces) n += Math.max(0, f.length - 2);
  return n;
}

const fmt = (v) => +(v / STUD).toFixed(2);

/** Check one object against Roblox's rigid-accessory rules. Returns { name, type, attachment, ok, items: [{ ok, warn?, text }] }. */
export function checkAccessory(app, o) {
  const acc = accessoryOf(o);
  const scale = app.settings.get('robloxBodyScale') || 'Normal';
  const items = [];
  const add = (ok, text, warn = false) => items.push({ ok, warn: !ok && warn, text });
  if (!acc) return { name: o.name, type: null, ok: false, items: [{ ok: false, text: 'No accessory type set (Object tab → Roblox → Accessory).' }] };

  const tris = triangles(o);
  add(tris <= ACC_TRI_LIMIT, `${tris.toLocaleString()} triangles (limit ${ACC_TRI_LIMIT.toLocaleString()})`);

  const mats = o.userData.vf.mats || [];
  const used = new Set((o.userData.vf.editMesh.faceMat || []).map((m) => m ?? 0));
  const slots = mats.length > 1 ? (used.size || 1) : 1;
  add(slots <= 1, slots <= 1 ? 'One material (one mesh, one texture)' : `${slots} materials: an accessory is one mesh with one texture. Bake or merge them into one material.`);

  const m0 = mats[0] || {};
  const mat = Array.isArray(o.material) ? o.material[0] : o.material;
  const img = mat?.map?.image;
  if (img?.width) add(Math.max(img.width, img.height) <= ACC_TEX_LIMIT, `Texture ${img.width} × ${img.height} (limit ${ACC_TEX_LIMIT} × ${ACC_TEX_LIMIT})`);
  else add(false, 'No texture: Roblox shows the accessory in one flat colour.', true);
  add((m0.opacity ?? 1) >= 1, (m0.opacity ?? 1) >= 1 ? 'Opaque (transparency 0)' : 'Material is see-through: accessories must have transparency 0.');
  if (m0.robloxMaterial && m0.robloxMaterial !== 'Plastic') add(false, `Roblox material is ${m0.robloxMaterial}: accessories are Plastic.`);

  const a = analyzeMesh(o, { checks: ['open_edges', 'non_manifold', 'degenerate'], maxResults: 1 });
  const c = a.counts || {};
  add(!c.open_edges && !c.non_manifold, !c.open_edges && !c.non_manifold ? 'Watertight (no holes or open edges)' : `Not watertight: ${c.open_edges || 0} open edge(s), ${c.non_manifold || 0} non-manifold edge(s). Close the holes (Mesh → Fill, or check_mesh shows where).`);
  if (c.degenerate) add(false, `${c.degenerate} zero-area face(s): Roblox rejects zero-area UV triangles. Merge or delete them.`, true);

  const box = boundsBox(acc.type, acc.attachment, scale);
  const ob = new THREE.Box3().setFromObject(o);
  const sz = ob.getSize(new THREE.Vector3()), lim = box.getSize(new THREE.Vector3());
  const fitsSize = sz.x <= lim.x + 1e-4 && sz.y <= lim.y + 1e-4 && sz.z <= lim.z + 1e-4;
  add(fitsSize, `Size ${fmt(sz.x)} × ${fmt(sz.y)} × ${fmt(sz.z)} studs (${acc.type} limit on a ${scale} body: ${fmt(lim.x)} × ${fmt(lim.y)} × ${fmt(lim.z)})`);
  const inside = box.clone().expandByScalar(1e-4).containsBox(ob);
  if (fitsSize) add(inside, inside ? `Inside the ${acc.type} box at ${acc.attachment}` : `Sticks out of the ${acc.type} box at ${acc.attachment}: move it onto the reference body (Roblox → Avatar → Move to Attachment) or check where it sits.`);
  return { name: o.name, type: acc.type, attachment: acc.attachment, scale, ok: items.every((i) => i.ok || i.warn), items };
}

/** Move an accessory so its bounding box is centred in its allowed box (keeps rotation and size). */
export function moveToAttachment(o, scale = 'Normal') {
  const acc = accessoryOf(o);
  if (!acc) throw new Error(`${o.name} has no accessory type`);
  const box = boundsBox(acc.type, acc.attachment, scale);
  const ob = new THREE.Box3().setFromObject(o);
  const d = box.getCenter(new THREE.Vector3()).sub(ob.getCenter(new THREE.Vector3()));
  const target = o.getWorldPosition(new THREE.Vector3()).add(d);
  if (o.parent) o.parent.worldToLocal(target);
  o.position.copy(target);
  o.updateMatrixWorld(true);
}

/** Viewport overlay: the reference body, its attachment points and each accessory's allowed box. */
export class AvatarPreview {
  constructor(app) {
    this.app = app;
    this.group = new THREE.Group();
    this.group.name = 'Roblox avatar';
    this.bodyMat = new THREE.MeshStandardMaterial({ color: 0xa3a2a5, transparent: true, opacity: 0.35, depthWrite: false, roughness: 0.9 });
    this.bodyLine = new THREE.LineBasicMaterial({ color: 0xd0d0d0, transparent: true, opacity: 0.5 });
    this.dotMat = new THREE.MeshBasicMaterial({ color: 0xf29a1f, depthTest: false });
    this.okLine = new THREE.LineBasicMaterial({ color: 0x57ab5a });
    this.badLine = new THREE.LineBasicMaterial({ color: 0xe5534b });
    this.boxes = new THREE.Group();
    this._timer = null;
    this._built = false;
    const dirty = () => this.schedule();
    for (const ev of ['geometry', 'objects', 'history', 'loaded']) app.sm.on(ev, dirty);
    app.events.on('transform', dirty);
    app.settings.on('change:robloxMode', () => this.refresh());
    app.settings.on('change:robloxBodyScale', () => this.refresh());
  }

  get on() { return !!this.app.settings.get('robloxShowBody') && !!this.app.settings.get('robloxMode'); }

  show(on) {
    if (on && !this.app.settings.get('robloxMode')) throw new Error('Turn on Roblox mode first (Game Tools → Roblox).');
    this.app.settings.set('robloxShowBody', !!on);
    this.refresh();
  }

  schedule() { if (!this.on) return; clearTimeout(this._timer); this._timer = setTimeout(() => this.refresh(), 150); }

  buildBody() {
    const s = STUD;
    for (const [, c, size] of BODY) {
      const g = new THREE.BoxGeometry(size[0] * s, size[1] * s, size[2] * s);
      const m = new THREE.Mesh(g, this.bodyMat);
      m.position.set(c[0] * s, c[1] * s, c[2] * s);
      const l = new THREE.LineSegments(new THREE.EdgesGeometry(g), this.bodyLine);
      l.position.copy(m.position);
      this.group.add(m, l);
    }
    // a nose, so it is clear which way the body faces (-Z)
    const nose = new THREE.Mesh(new THREE.BoxGeometry(0.2 * s, 0.2 * s, 0.2 * s), this.bodyMat);
    nose.position.set(0, 4.6 * s, -0.7 * s);
    this.group.add(nose);
    const dot = new THREE.SphereGeometry(0.06 * s * 1.6, 10, 8);
    for (const p of Object.values(ATTACHMENTS)) {
      const d = new THREE.Mesh(dot, this.dotMat);
      d.position.set(p[0] * s, p[1] * s, p[2] * s);
      d.renderOrder = 10;
      this.group.add(d);
    }
    this.group.add(this.boxes);
    this.group.traverse((x) => { x.raycast = () => {}; });
    this._built = true;
  }

  refresh() {
    const vp = this.app.viewport;
    if (!this.on) { if (this.group.parent) this.group.parent.remove(this.group); vp.requestRender(); return; }
    if (!this._built) this.buildBody();
    if (!this.group.parent) vp.overlays.add(this.group);
    for (const c of [...this.boxes.children]) { c.geometry.dispose(); this.boxes.remove(c); }
    const scale = this.app.settings.get('robloxBodyScale') || 'Normal';
    for (const o of this.app.sm.objects) {
      const acc = accessoryOf(o);
      if (!acc || !o.visible) continue;
      const box = boundsBox(acc.type, acc.attachment, scale);
      const inside = box.clone().expandByScalar(1e-4).containsBox(new THREE.Box3().setFromObject(o));
      const size = box.getSize(new THREE.Vector3());
      const h = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z)), inside ? this.okLine : this.badLine);
      box.getCenter(h.position);
      h.raycast = () => {};
      this.boxes.add(h);
    }
    vp.requestRender();
  }
}
