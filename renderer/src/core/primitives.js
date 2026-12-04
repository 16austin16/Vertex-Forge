// Primitive generators producing quad-based EditMeshes (Y-up, CCW = outward).
import { EditMesh } from './EditMesh.js';

export function cube(size = 2) {
  const h = size / 2;
  const P = [
    [-h, -h, -h], [h, -h, -h], [h, h, -h], [-h, h, -h],
    [-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h],
  ];
  const F = [
    [4, 5, 6, 7], // +z
    [1, 0, 3, 2], // -z
    [5, 1, 2, 6], // +x
    [0, 4, 7, 3], // -x
    [7, 6, 2, 3], // +y
    [0, 1, 5, 4], // -y
  ];
  const quadUV = [[0, 0], [1, 0], [1, 1], [0, 1]];
  return new EditMesh(P, F, F.map(() => quadUV.map((u) => u.slice())));
}

export function box(w = 2, h = 2, d = 2) {
  const m = cube(1);
  m.positions = m.positions.map((p) => [p[0] * w, p[1] * h, p[2] * d]);
  m.uvs = m.faces.map(() => null); // box-projected (world-scaled) UVs
  return m;
}

export function plane(size = 2, subdivisions = 1) {
  return grid(size, size, subdivisions, subdivisions);
}

export function grid(w = 2, d = 2, sx = 10, sz = 10) {
  const P = [], F = [], UV = [];
  for (let z = 0; z <= sz; z++) for (let x = 0; x <= sx; x++) P.push([(x / sx - 0.5) * w, 0, (z / sz - 0.5) * d]);
  const id = (x, z) => z * (sx + 1) + x;
  for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
    F.push([id(x, z + 1), id(x + 1, z + 1), id(x + 1, z), id(x, z)]);
    UV.push([[x / sx, z / sz + 1 / sz], [(x + 1) / sx, (z + 1) / sz], [(x + 1) / sx, z / sz], [x / sx, z / sz]]);
  }
  return new EditMesh(P, F, UV);
}

export function cylinder(radius = 1, height = 2, segments = 32, caps = true) {
  const P = [], F = [], UV = [];
  const h = height / 2;
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    P.push([Math.cos(a) * radius, -h, -Math.sin(a) * radius]);
    P.push([Math.cos(a) * radius, h, -Math.sin(a) * radius]);
  }
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    F.push([2 * i, 2 * j, 2 * j + 1, 2 * i + 1]);
    UV.push([[i / segments, 0], [(i + 1) / segments, 0], [(i + 1) / segments, 1], [i / segments, 1]]);
  }
  if (caps) {
    const top = [], bot = [];
    for (let i = 0; i < segments; i++) { top.push(2 * i + 1); bot.unshift(2 * i); }
    F.push(top); UV.push(null);
    F.push(bot); UV.push(null);
  }
  const m = new EditMesh(P, F, UV);
  m.smooth = true;
  return m;
}

export function cone(radius = 1, height = 2, segments = 32) {
  const P = [], F = [];
  const h = height / 2;
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    P.push([Math.cos(a) * radius, -h, -Math.sin(a) * radius]);
  }
  const tip = P.length; P.push([0, h, 0]);
  for (let i = 0; i < segments; i++) F.push([i, (i + 1) % segments, tip]);
  const bot = []; for (let i = segments - 1; i >= 0; i--) bot.push(i);
  F.push(bot);
  const m = new EditMesh(P, F);
  m.smooth = true;
  return m;
}

export function uvSphere(radius = 1, segments = 32, rings = 16) {
  const P = [], F = [], UV = [];
  P.push([0, radius, 0]); // top pole 0
  for (let r = 1; r < rings; r++) {
    const phi = (r / rings) * Math.PI;
    for (let s = 0; s < segments; s++) {
      const th = (s / segments) * Math.PI * 2;
      P.push([Math.sin(phi) * Math.cos(th) * radius, Math.cos(phi) * radius, -Math.sin(phi) * Math.sin(th) * radius]);
    }
  }
  const bottom = P.length; P.push([0, -radius, 0]);
  const id = (r, s) => 1 + (r - 1) * segments + (s % segments);
  for (let s = 0; s < segments; s++) {
    F.push([0, id(1, s), id(1, s + 1)]);
    UV.push([[(s + 0.5) / segments, 1], [s / segments, 1 - 1 / rings], [(s + 1) / segments, 1 - 1 / rings]]);
  }
  for (let r = 1; r < rings - 1; r++) for (let s = 0; s < segments; s++) {
    F.push([id(r, s), id(r + 1, s), id(r + 1, s + 1), id(r, s + 1)]);
    const v0 = 1 - r / rings, v1 = 1 - (r + 1) / rings;
    UV.push([[s / segments, v0], [s / segments, v1], [(s + 1) / segments, v1], [(s + 1) / segments, v0]]);
  }
  for (let s = 0; s < segments; s++) {
    F.push([id(rings - 1, s), bottom, id(rings - 1, s + 1)]);
    UV.push([[s / segments, 1 / rings], [(s + 0.5) / segments, 0], [(s + 1) / segments, 1 / rings]]);
  }
  const m = new EditMesh(P, F, UV);
  m.smooth = true;
  m.autoSmoothAngle = 180;
  return m;
}

export function torus(R = 1, r = 0.25, segments = 48, sides = 12) {
  const P = [], F = [], UV = [];
  for (let i = 0; i < segments; i++) {
    const u = (i / segments) * Math.PI * 2;
    for (let j = 0; j < sides; j++) {
      const v = (j / sides) * Math.PI * 2;
      P.push([(R + r * Math.cos(v)) * Math.cos(u), r * Math.sin(v), -(R + r * Math.cos(v)) * Math.sin(u)]);
    }
  }
  const id = (i, j) => (i % segments) * sides + (j % sides);
  for (let i = 0; i < segments; i++) for (let j = 0; j < sides; j++) {
    F.push([id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)]);
    UV.push([[i / segments, j / sides], [(i + 1) / segments, j / sides], [(i + 1) / segments, (j + 1) / sides], [i / segments, (j + 1) / sides]]);
  }
  const m = new EditMesh(P, F, UV);
  m.smooth = true;
  m.autoSmoothAngle = 180;
  return m;
}

export const PRIMITIVES = {
  cube: { label: 'Cube', make: (o = {}) => cube(o.size ?? 2) },
  plane: { label: 'Plane', make: (o = {}) => plane(o.size ?? 2, o.subdivisions ?? 1) },
  grid: { label: 'Grid', make: (o = {}) => grid(o.width ?? 2, o.depth ?? 2, o.x ?? 10, o.z ?? 10) },
  cylinder: { label: 'Cylinder', make: (o = {}) => cylinder(o.radius ?? 1, o.height ?? 2, o.segments ?? 32) },
  cone: { label: 'Cone', make: (o = {}) => cone(o.radius ?? 1, o.height ?? 2, o.segments ?? 32) },
  sphere: { label: 'UV Sphere', make: (o = {}) => uvSphere(o.radius ?? 1, o.segments ?? 32, o.rings ?? 16) },
  line: { label: 'Line', props: { lines: { smooth: false, steps: 8 }, noExport: true }, mat: { color: '#ffb454' }, make: (o = {}) => { const P = o.points?.map((p) => p.slice(0, 3).map(Number)) || [[-1, 0, 0], [0, 0, 0], [1, 0, 0]]; return new EditMesh(P, P.slice(1).map((_, i) => [i, i + 1])); } },
  torus: { label: 'Torus', make: (o = {}) => torus(o.radius ?? 1, o.tube ?? 0.25, o.segments ?? 48, o.sides ?? 12) },
};
