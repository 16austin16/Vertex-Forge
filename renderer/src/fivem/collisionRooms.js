// Which MLO room each collision triangle belongs to. The game reads the room of the floor a ped stands on whenever it places
// the ped anew (teleports, scripted animations at a position such as drawing a weapon): floors with room 0 put the ped outside
// and the interior stops being drawn.

const PAD = 0.1; // rooms usually stop at the wall faces: doorway floors lie just outside them
const FLAT = 0.5;

/** Index of the room around (or within PAD of) a point: the one it is deepest in or nearest to, or 0. */
export function roomIndexAt(rooms, p) {
  let best = 0, bestD = PAD, bestVol = Infinity;
  for (let i = 1; i < rooms.length; i++) {
    const { bbMin: a, bbMax: b } = rooms[i];
    const d = Math.max(0, ...[0, 1, 2].map((k) => Math.max(a[k] - p[k], p[k] - b[k])));
    const vol = (b[0] - a[0]) * (b[1] - a[1]) * (b[2] - a[2]);
    if (d < bestD - 1e-6 || (Math.abs(d - bestD) <= 1e-6 && vol < bestVol)) { best = i; bestD = d; bestVol = vol; }
  }
  return best;
}

function normalOf([a, b, c]) {
  const u = [0, 1, 2].map((k) => b[k] - a[k]), v = [0, 1, 2].map((k) => c[k] - a[k]);
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n);
  return l > 1e-9 ? n.map((x) => x / l) : null;
}

/** Room of one triangle: where someone standing on (or facing) it is. */
function triRoom(rooms, tri, n) {
  const c = [0, 1, 2].map((k) => (tri[0][k] + tri[1][k] + tri[2][k]) / 3);
  const at = (s) => roomIndexAt(rooms, c.map((x, k) => x + n[k] * s));
  return at(0.1) || (Math.abs(n[2]) > FLAT ? at(-0.1) : 0);
}

/** Cut a triangle in two (fan) pieces at x/y/z = value. */
function cut(tri, k, value) {
  const side = (keep) => {
    const out = [];
    for (let i = 0; i < 3; i++) {
      const a = tri[i], b = tri[(i + 1) % 3], da = (a[k] - value) * keep, db = (b[k] - value) * keep;
      if (da >= 0) out.push(a);
      if ((da > 0 && db < 0) || (da < 0 && db > 0)) { const t = da / (da - db); const p = a.map((x, j) => x + (b[j] - x) * t); p[k] = value; out.push(p); }
    }
    const tris = [];
    for (let i = 1; i + 1 < out.length; i++) tris.push([out[0], out[i], out[i + 1]]);
    return tris;
  };
  return [...side(1), ...side(-1)].filter(normalOf);
}

/**
 * Sets mesh.faceRooms (per triangle). Floors and ceilings reaching through several rooms are cut at the room edges.
 * rooms: room definitions with limbo first, in the mesh's space. Returns the rooms that got a floor.
 */
export function assignCollisionRooms(mesh, rooms) {
  const P = [], I = [], M = [], R = [], ids = new Map(), floors = new Set();
  const vid = (p) => {
    const k = p.map((x) => Math.round(x * 1e4)).join();
    if (!ids.has(k)) { ids.set(k, P.length / 3); P.push(...p); }
    return ids.get(k);
  };
  for (let t = 0; t < mesh.indices.length / 3; t++) {
    const tri = [0, 1, 2].map((j) => { const v = mesh.indices[3 * t + j] * 3; return mesh.positions.slice(v, v + 3); });
    const n = normalOf(tri);
    if (!n) continue;
    let parts = [tri];
    if (Math.abs(n[2]) > FLAT) {
      const lo = [0, 1, 2].map((k) => Math.min(...tri.map((p) => p[k]))), hi = [0, 1, 2].map((k) => Math.max(...tri.map((p) => p[k])));
      for (const r of rooms.slice(1)) {
        if (![0, 1, 2].every((k) => lo[k] < r.bbMax[k] + PAD && hi[k] > r.bbMin[k] - PAD)) continue;
        for (const k of [0, 1, 2]) for (const value of [r.bbMin[k], r.bbMax[k]]) {
          parts = parts.flatMap((p) => (Math.min(...p.map((x) => x[k])) < value - 0.02 && Math.max(...p.map((x) => x[k])) > value + 0.02 ? cut(p, k, value) : [p]));
        }
      }
      // nothing to gain when every piece is in the same room
      if (parts.length > 1 && new Set(parts.map((p) => triRoom(rooms, p, n))).size === 1) parts = [tri];
    }
    for (const p of parts) {
      const room = triRoom(rooms, p, n);
      I.push(...p.map(vid)); M.push(mesh.faceMaterials[t]); R.push(room);
      if (room && n[2] > FLAT) floors.add(room);
    }
  }
  Object.assign(mesh, { positions: P, indices: I, faceMaterials: M, faceRooms: R });
  return floors;
}
