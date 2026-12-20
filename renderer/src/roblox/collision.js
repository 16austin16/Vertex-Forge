// Roblox collision preview: draws roughly what Studio builds for each part's CollisionFidelity.
//   Box     – the part's bounding box
//   Hull    – one convex hull around the whole mesh
//   Default – a coarse convex decomposition (Studio's default for MeshParts)
//   Precise – a finer decomposition (PreciseConvexDecomposition)
// Studio's own decomposition differs in detail; this shows where collision will be much bigger than the
// visible mesh (e.g. a doorway closed by a hull) before you import.
import * as THREE from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { finalMesh } from '../core/modifiers.js';

export const FIDELITIES = [
  ['Default', 'Default', 'Studio\'s default for MeshParts: a coarse set of convex pieces.'],
  ['Hull', 'Hull', 'One convex shape wrapped around the whole mesh. Fast, but fills openings and hollows.'],
  ['Box', 'Box', 'The bounding box. Cheapest; good for crates and simple props.'],
  ['PreciseConvexDecomposition', 'Precise', 'Many convex pieces that follow the shape closely. Most expensive.'],
];
const DEPTH = { Default: 2, PreciseConvexDecomposition: 4 };
const KEEP_SPLIT = { Default: 0.75, PreciseConvexDecomposition: 0.93 }; // split when the pieces' hulls fill less than this much of the whole hull
const MAX_PTS = 1500;

export const fidelityOf = (obj) => obj.userData.vf.props?.robloxCollision || 'Default';

/** Convex geometry of points, or null if they are flat or too few. */
function hull(points) {
  if (points.length < 4) return null;
  let pts = points;
  if (pts.length > MAX_PTS) { const k = pts.length / MAX_PTS; pts = Array.from({ length: MAX_PTS }, (_, i) => points[Math.floor(i * k)]); }
  try { const g = new ConvexGeometry(pts); return g.attributes.position.count >= 12 ? g : null; } catch { return null; }
}
function volume(g) {
  const p = g.attributes.position.array; let v = 0;
  for (let i = 0; i < p.length; i += 9) v += (p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7]) - p[i + 1] * (p[i + 3] * p[i + 8] - p[i + 5] * p[i + 6]) + p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6])) / 6;
  return Math.abs(v);
}
function boxGeometry(box) {
  const s = box.getSize(new THREE.Vector3()).max(new THREE.Vector3(0.01, 0.01, 0.01)), c = box.getCenter(new THREE.Vector3());
  return new THREE.BoxGeometry(s.x, s.y, s.z).translate(c.x, c.y, c.z);
}

/** Triangles of the object's final mesh (local space) grouped into connected pieces. */
function pieces(em) {
  const P = em.positions.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
  const parent = P.map((_, i) => i), find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const tris = [];
  for (const f of em.faces) {
    if (f.length < 3) continue;
    for (let i = 1; i + 1 < f.length; i++) tris.push([f[0], f[i], f[i + 1]]);
    for (let i = 1; i < f.length; i++) parent[find(f[i])] = find(f[0]);
  }
  const groups = new Map();
  for (const t of tris) { const r = find(t[0]); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(t); }
  return { P, groups: [...groups.values()] };
}

/** Split triangles in two along the longest axis of their centres, until the pieces' hulls stop shrinking. */
function decompose(P, tris, depth, keep = 0.75) {
  const idx = [...new Set(tris.flat())], pts = idx.map((i) => P[i]);
  const g = hull(pts);
  if (!g) return [boxGeometry(new THREE.Box3().setFromPoints(pts))];
  if (depth <= 0 || tris.length < 8) return [g];
  const cen = tris.map((t) => new THREE.Vector3().add(P[t[0]]).add(P[t[1]]).add(P[t[2]]).divideScalar(3));
  const bb = new THREE.Box3().setFromPoints(cen), s = bb.getSize(new THREE.Vector3());
  const ax = s.x >= s.y && s.x >= s.z ? 'x' : s.y >= s.z ? 'y' : 'z';
  const order = tris.map((_, i) => i).sort((a, b) => cen[a][ax] - cen[b][ax]);
  const half = order.length >> 1;
  const a = decompose(P, order.slice(0, half).map((i) => tris[i]), depth - 1, keep);
  const b = decompose(P, order.slice(half).map((i) => tris[i]), depth - 1, keep);
  const parts = [...a, ...b];
  if (parts.reduce((n, x) => n + volume(x), 0) < keep * volume(g)) { g.dispose(); return parts; }
  for (const x of parts) x.dispose();
  return [g];
}

/** Collision pieces (local-space geometries) for one object. */
export function collisionShapes(obj) {
  const em = finalMesh(obj), fid = fidelityOf(obj);
  if (!em.positions.length) return [];
  if (fid === 'Box' && !obj.userData.vf.props?.robloxPart) return [boxGeometry(new THREE.Box3().setFromArray(em.positions.flat()))];
  const { P, groups } = pieces(em);
  if (fid === 'Hull' || obj.userData.vf.props?.robloxPart) { const g = hull(P); return [g || boxGeometry(new THREE.Box3().setFromPoints(P))]; }
  return groups.flatMap((t) => decompose(P, t, DEPTH[fid] ?? 2, KEEP_SPLIT[fid] ?? 0.75));
}

// ---------------------------------------------------------------- viewport overlay
export class CollisionPreview {
  constructor(app) {
    this.app = app;
    this.group = new THREE.Group();
    this.group.name = 'Roblox collision';
    this.byObj = new Map(); // obj -> { node, key }
    this.fill = new THREE.MeshBasicMaterial({ color: 0x29c4ff, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide });
    this.line = new THREE.LineBasicMaterial({ color: 0x29c4ff, transparent: true, opacity: 0.8 });
    this._timer = null;
    const dirty = () => this.schedule();
    for (const ev of ['geometry', 'objects', 'history', 'loaded']) app.sm.on(ev, dirty);
    app.events.on('beforeRender', () => this.sync());
    app.settings.on('change:robloxMode', () => this.refresh());
  }

  get on() { return !!this.app.settings.get('robloxShowCollision') && !!this.app.settings.get('robloxMode'); }

  show(on) {
    if (on && !this.app.settings.get('robloxMode')) throw new Error('Turn on Roblox mode first (Game Tools → Roblox).');
    this.app.settings.set('robloxShowCollision', !!on);
    this.refresh();
  }

  schedule() { if (!this.on) return; clearTimeout(this._timer); this._timer = setTimeout(() => this.refresh(), 250); }

  refresh() {
    const vp = this.app.viewport;
    if (!this.on) { if (this.group.parent) this.group.parent.remove(this.group); this.clear(); vp.requestRender(); return; }
    if (!this.group.parent) vp.overlays.add(this.group);
    const live = new Set();
    for (const o of this.app.sm.objects) {
      const pr = o.userData.vf.props || {};
      if (!o.isMesh || pr.noExport || pr.lightMarker || pr.lines) continue;
      live.add(o);
      const em = o.userData.vf.editMesh;
      const key = [fidelityOf(o), em.positions.length, em.faces.length, JSON.stringify(o.userData.vf.modifiers || []).length, em.positions[0]?.join(), em.positions.at(-1)?.join(), em.positions[em.positions.length >> 1]?.join()].join('|');
      const cur = this.byObj.get(o);
      if (cur?.key === key) continue;
      if (cur) this.dispose(cur.node);
      const node = new THREE.Group();
      node.matrixAutoUpdate = false;
      for (const g of collisionShapes(o)) {
        node.add(new THREE.Mesh(g, this.fill));
        node.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 20), this.line));
      }
      node.traverse((x) => { x.raycast = () => {}; });
      this.group.add(node);
      this.byObj.set(o, { node, key, pieces: node.children.length / 2 });
    }
    for (const [o, e] of this.byObj) if (!live.has(o)) { this.dispose(e.node); this.byObj.delete(o); }
    this.sync(); // place new shapes now, not at the next frame (renders and screenshots taken before it)
    vp.requestRender();
  }

  /** Follow the objects' transforms and visibility every frame. */
  sync() {
    if (!this.on) return;
    for (const [o, e] of this.byObj) { e.node.matrix.copy(o.matrixWorld); e.node.matrixWorldNeedsUpdate = true; e.node.visible = o.visible; }
  }

  dispose(node) { node.traverse((x) => x.geometry?.dispose()); node.parent?.remove(node); }
  clear() { for (const e of this.byObj.values()) this.dispose(e.node); this.byObj.clear(); }

  /** Pieces per object, for the MCP/command report. */
  report() {
    if (!this.on) this.refresh();
    return [...this.byObj].map(([o, e]) => ({ name: o.name, fidelity: fidelityOf(o), pieces: e.pieces }));
  }
}
