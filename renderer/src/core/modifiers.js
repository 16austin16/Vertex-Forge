// Modifiers: effects stacked on an object that stay editable. props.modifiers = [{ id, type, on, ...settings }], top first.
// userData.vf.editMesh stays the mesh you edit; finalMesh(obj) is what is shown (outside Edit mode) and exported.
import * as THREE from 'three';
import * as ops1 from './modifierOps.js';
import * as ops2 from './modifierOps2.js';
import { EditMesh } from './EditMesh.js';
import { cloneShared } from './snapshot.js';

const ops = { ...ops1, ...ops2 };

const AXES = [['x', 'X'], ['y', 'Y (up)'], ['z', 'Z']];
const MERGE = [['merge', 'Merge', 'bool', true, 'Join vertices of neighbouring copies that touch.'], ['mergeDistance', 'Merge distance', 'num', 0.001, 'Vertices closer than this are joined (metres).', { min: 0, step: 0.001, when: (p) => p.merge }]];

/** [key, label, kind, default, tip, { min, max, step, options, when }] */
export const MODIFIERS = {
  mirror: { label: 'Mirror', group: 'Copy', tip: 'Adds a mirrored copy across the object\'s origin, so you only model half.', params: [
    ['x', 'X', 'bool', true, 'Mirror left to right (X).'], ['y', 'Y (up)', 'bool', false, 'Mirror top to bottom.'], ['z', 'Z', 'bool', false, 'Mirror front to back (Z).'],
    ['bisect', 'Cut in half first', 'bool', false, 'Cuts the mesh at the mirror plane and throws away the other half.'], ['flip', 'Keep other half', 'bool', false, 'Keep the negative half instead.', { when: (p) => p.bisect }], ...MERGE] },
  array: { label: 'Array', group: 'Copy', tip: 'Repeats the object in a row: fences, steps, columns.', params: [
    ['count', 'Count', 'int', 3, 'How many, including the first.', { min: 1, max: 1000 }], ['relative', 'Offset × size', 'vec', [1, 0, 0], 'Distance between copies in object sizes: 1 puts them side by side.'],
    ['offset', 'Offset (m)', 'vec', [0, 0, 0], 'Extra distance between copies in metres.'], ['rotate', 'Rotate °', 'vec', [0, 0, 0], 'Each copy is turned this much more than the one before.'],
    ['scale', 'Scale', 'num', 1, 'Each copy is this many times the size of the one before.', { min: 0.01, max: 10, step: 0.05 }], ...MERGE] },
  radial: { label: 'Circular array', group: 'Copy', tip: 'Repeats the object around its origin: rings, spokes, spiral stairs.', params: [
    ['count', 'Count', 'int', 8, 'How many, including the first.', { min: 1, max: 1000 }], ['axis', 'Axis', 'select', 'y', 'Turn around this axis of the object.', { options: AXES }], ['angle', 'Angle °', 'num', 360, '360 = all the way round.', { step: 15 }],
    ['radius', 'Radius (m)', 'num', 0, 'Moves the copies out from the middle.', { step: 0.1 }], ['rise', 'Rise (m)', 'num', 0, 'Each copy is this much further along the axis: spiral stairs.', { step: 0.05 }], ...MERGE.map((x) => (x[0] === 'merge' ? [...x.slice(0, 3), false, ...x.slice(4)] : x))] },
  scatter: { label: 'Scatter on surface', group: 'Copy', tip: 'Spreads copies of another object over this one: rubble, trash, grass, stones.', params: [
    ['object', 'Object', 'object', null, 'What to scatter. It stands on its origin.'], ['density', 'Per m²', 'num', 2, 'How many on each square metre.', { min: 0, step: 0.5 }], ['max', 'At most', 'int', 500, 'Never more copies than this.', { min: 0, max: 20000, step: 50 }],
    ['spacing', 'Spacing (m)', 'num', 0, 'Copies stay at least this far apart.', { min: 0, step: 0.1 }], ['minScale', 'Smallest', 'num', 0.8, 'Size of the smallest copy.', { min: 0.01, step: 0.1 }], ['maxScale', 'Largest', 'num', 1.2, 'Size of the largest copy.', { min: 0.01, step: 0.1 }],
    ['turn', 'Turn °', 'num', 180, 'Random turn, up to this much either way.', { min: 0, max: 180, step: 15 }], ['tilt', 'Tilt °', 'num', 0, 'Random tilt.', { min: 0, max: 180, step: 5 }], ['align', 'Follow surface', 'bool', true, 'Stand upright on the surface. Off: always straight up.'],
    ['slope', 'Max slope °', 'num', 60, 'Only on faces flatter than this. 180 = everywhere.', { min: 0, max: 180, step: 5 }], ['sink', 'Sink (m)', 'num', 0, 'Pushes the copies into the surface.', { step: 0.02 }], ['seed', 'Seed', 'int', 1, 'Another number gives another arrangement.', { min: 0, max: 99999 }],
    ['keep', 'Keep surface', 'bool', true, 'Off: only the copies are left.']] },
  bevel: { label: 'Bevel', group: 'Shape', tip: 'Rounds or chamfers the sharp edges.', params: [
    ['width', 'Width (m)', 'num', 0.05, 'How far the bevel reaches from the edge.', { min: 0, step: 0.01 }], ['segments', 'Segments', 'int', 1, '1 = flat chamfer, more = rounder.', { min: 1, max: 16 }],
    ['angle', 'Angle °', 'num', 30, 'Only edges sharper than this are bevelled.', { min: 0, max: 180, step: 5 }], ['clamp', 'Limit width', 'bool', true, 'Stops the bevel where it would run into the next edge.'], ['clean', 'Join flat faces', 'bool', true, 'Joins faces that lie flat next to each other first, so cuts left by booleans don\'t get in the way.']] },
  solidify: { label: 'Solidify', group: 'Shape', tip: 'Gives a flat surface thickness: turns a plane or an open shell into a solid.', params: [
    ['thickness', 'Thickness (m)', 'num', 0.1, 'How thick.', { step: 0.01 }], ['offset', 'Offset', 'num', -1, '-1 = grows behind the surface, 0 = both ways, 1 = in front.', { min: -1, max: 1, step: 0.1 }],
    ['even', 'Even thickness', 'bool', true, 'Keeps the thickness the same around corners.'], ['rim', 'Fill rim', 'bool', true, 'Closes the open edges.']] },
  subsurf: { label: 'Subdivision', group: 'Shape', tip: 'Smooths the shape by subdividing it (Catmull-Clark). Each level makes 4 times as many faces.', params: [
    ['levels', 'Levels', 'int', 1, 'Each level makes 4 times as many faces.', { min: 1, max: 5 }], ['simple', 'Simple', 'bool', false, 'Only split the faces, without smoothing.'],
    ['keepSharp', 'Keep sharp edges', 'bool', false, 'Edges sharper than the angle stay sharp.', { when: (p) => !p.simple }], ['sharpAngle', 'Sharp angle °', 'num', 60, 'Edges sharper than this stay sharp.', { min: 0, max: 180, step: 5, when: (p) => !p.simple && p.keepSharp }]] },
  screw: { label: 'Lathe / Screw', group: 'Shape', tip: 'Turns a flat outline around the origin: pipes, vases, columns, springs. Move the plane away from its origin in Edit mode first.', params: [
    ['axis', 'Axis', 'select', 'y', 'Turn around this axis of the object.', { options: AXES }], ['angle', 'Angle °', 'num', 360, 'How far it turns. More than 360 with a rise makes a spring.', { step: 15 }], ['steps', 'Steps', 'int', 24, 'How many pieces: more is rounder.', { min: 2, max: 1000 }],
    ['rise', 'Rise (m)', 'num', 0, 'How far it moves along the axis in total.', { step: 0.1 }], ['caps', 'Close ends', 'bool', true, 'Closes both ends when it does not meet itself.']] },
  deform: { label: 'Twist / Bend / Taper', group: 'Deform', tip: 'Twists, bends, tapers or bulges the whole shape.', params: [
    ['mode', 'Type', 'select', 'twist', 'What to do.', { options: [['twist', 'Twist'], ['bend', 'Bend'], ['taper', 'Taper'], ['bulge', 'Bulge']] }], ['axis', 'Along', 'select', 'y', 'The length of the shape.', { options: AXES }],
    ['toward', 'Toward', 'select', 'x', 'Direction it bends to.', { options: AXES, when: (p) => p.mode === 'bend' }], ['angle', 'Angle °', 'num', 45, 'Total turn from one end to the other.', { step: 5, when: (p) => p.mode === 'twist' || p.mode === 'bend' }],
    ['factor', 'Amount', 'num', -0.5, 'Change of size: -0.5 = half, 1 = double.', { step: 0.1, when: (p) => p.mode === 'taper' || p.mode === 'bulge' }], ['cuts', 'Cuts', 'int', 8, 'The shape is cut into this many pieces along its length: more is smoother.', { min: 1, max: 200 }]] },
  curve: { label: 'Curve', group: 'Deform', tip: 'Bends the object along a Line and puts it there: railings, curbs, fences, pipes, curved walls.', params: [
    ['object', 'Line', 'object', null, 'The line to follow. Make one with New line or + Add → Line.', { only: 'line' }], ['axis', 'Along', 'select', 'x', 'The length of this object.', { options: AXES }],
    ['fit', 'Length', 'select', 'stretch', 'How the object fills the line.', { options: [['stretch', 'Stretch to fit'], ['fill', 'Repeat to fit'], ['keep', 'Keep length']] }], ['gap', 'Gap (m)', 'num', 0, 'Space between copies.', { step: 0.05, when: (p) => p.fit === 'fill' }],
    ['merge', 'Merge', 'bool', true, 'Join vertices of neighbouring copies that touch.', { when: (p) => p.fit === 'fill' }], ['start', 'Start (m)', 'num', 0, 'Moves it along the line.', { step: 0.1, when: (p) => p.fit === 'keep' }],
    ['upright', 'Keep upright', 'bool', true, 'Verticals stay vertical on slopes, for fences and walls. Off: turns with the line, for pipes.'], ['roll', 'Roll °', 'num', 0, 'Turns it around the line.', { step: 15 }], ['reverse', 'Other direction', 'bool', false, 'Starts at the other end of the line.']] },
  lattice: { label: 'Lattice', group: 'Deform', tip: 'Bends the object with a simple cage around it: move the points of the cage in Edit mode. Simple shapes need a Subdivision (Simple) above it.', params: [
    ['object', 'Cage', 'object', null, 'The cage. Make one with New cage.', { only: 'cage' }], ['points', 'New cage points', 'vec', [2, 3, 2], 'Points of the next new cage along X, Y and Z (2 to 8).'], ['smooth', 'Smooth', 'bool', true, 'Soft bends. Off: straight between the points.'], ['factor', 'Amount', 'num', 1, '0 = unchanged.', { min: -5, max: 5, step: 0.1 }]] },
  shrinkwrap: { label: 'Shrinkwrap', group: 'Deform', tip: 'Presses the object onto the surface of another: decals, paths and roads on terrain.', params: [
    ['object', 'Onto', 'object', null, 'The object to press onto.'], ['mode', 'Type', 'select', 'project', 'Where each vertex goes.', { options: [['project', 'Straight along an axis'], ['nearest', 'Nearest point']] }],
    ['axis', 'Axis', 'select', 'y', 'Axis of this object.', { options: AXES, when: (p) => p.mode === 'project' }], ['direction', 'Direction', 'select', 'both', 'Which way to look for the surface.', { options: [['both', 'Both ways'], ['minus', 'Down / minus'], ['plus', 'Up / plus']], when: (p) => p.mode === 'project' }],
    ['offset', 'Offset (m)', 'num', 0.01, 'Distance to the surface.', { step: 0.005 }], ['limit', 'Limit (m)', 'num', 0, 'Only vertices this close move. 0 = all.', { min: 0, step: 0.1 }], ['factor', 'Amount', 'num', 1, '0 = unchanged.', { min: 0, max: 1, step: 0.1 }]] },
  wave: { label: 'Wave', group: 'Deform', tip: 'Makes ripples: corrugated sheets, water, cloth.', params: [
    ['height', 'Height (m)', 'num', 0.1, 'Height of the waves.', { step: 0.02 }], ['length', 'Length (m)', 'num', 1, 'From one wave to the next.', { min: 0.001, step: 0.1 }], ['up', 'Moves', 'select', 'y', 'Direction the surface moves in.', { options: AXES }], ['ring', 'Rings', 'bool', false, 'Rings from the middle, like a drop in water.'],
    ['along', 'Along', 'select', 'x', 'Direction the waves run in.', { options: AXES, when: (p) => !p.ring }], ['phase', 'Shift °', 'num', 0, 'Moves the waves along.', { step: 15 }], ['fade', 'Fade (m)', 'num', 0, 'Waves get lower over this distance. 0 = never.', { min: 0, step: 0.5 }], ['cuts', 'Cuts', 'int', 32, 'The shape is cut into this many pieces: more is smoother.', { min: 1, max: 300 }]] },
  corrective: { label: 'Corrective smooth', group: 'Deform', tip: 'Repairs creases and pinches after a bend, without losing the details of the shape. Put it below the modifier that bends.', params: [
    ['factor', 'Amount', 'num', 0.5, 'Strength of each step.', { min: 0, max: 1, step: 0.1 }], ['repeat', 'Repeat', 'int', 5, 'More steps reach further.', { min: 0, max: 100 }], ['detail', 'Keep detail', 'bool', true, 'Keeps corners and details. Off: smooths everything but keeps the volume.'], ['pin', 'Keep open edges', 'bool', true, 'Open edges do not move.']] },
  cast: { label: 'Round off', group: 'Deform', tip: 'Pushes the shape towards a ball or a cylinder. Put a Subdivision (Simple) above it.', params: [
    ['shape', 'Shape', 'select', 'sphere', 'What to become.', { options: [['sphere', 'Ball'], ['cylinder', 'Cylinder (upright)']] }], ['factor', 'Amount', 'num', 1, '0 = unchanged, 1 = fully round.', { min: -2, max: 2, step: 0.1 }], ['radius', 'Radius (m)', 'num', 0, '0 = automatic.', { min: 0, step: 0.1 }]] },
  smooth: { label: 'Smooth', group: 'Deform', tip: 'Evens out bumps by moving vertices between their neighbours.', params: [
    ['factor', 'Amount', 'num', 0.5, '0 = unchanged, 1 = strongest.', { min: 0, max: 1, step: 0.1 }], ['repeat', 'Repeat', 'int', 2, 'How many times.', { min: 0, max: 50 }]] },
  displace: { label: 'Noise', group: 'Deform', tip: 'Makes the surface uneven: rocks, rubble, rough ground. Put a Subdivision above it.', params: [
    ['strength', 'Strength (m)', 'num', 0.1, 'How far vertices move.', { step: 0.02 }], ['size', 'Size (m)', 'num', 0.5, 'Size of the bumps.', { min: 0.001, step: 0.1 }], ['seed', 'Seed', 'int', 1, 'Another number gives another shape.', { min: 0, max: 99999 }]] },
  boolean: { label: 'Boolean', group: 'Shape', tip: 'Cuts out, joins or intersects another object, which stays editable and movable.', params: [
    ['op', 'Type', 'select', 'subtract', 'What to do with the other object.', { options: [['subtract', 'Subtract'], ['union', 'Union'], ['intersect', 'Intersect']] }], ['object', 'Object', 'object', null, 'The other object. It must be a closed solid.'],
    ['slot', 'Material slot', 'int', 0, 'Material slot of this object used for the new faces.', { min: 0, max: 63 }]] },
  skin: { label: 'Skin', group: 'Shape', tip: 'Puts a tube around every edge: pipes, cables, branches, railings. Use it on a Line (+ Add).', params: [
    ['radius', 'Radius (m)', 'num', 0.05, 'Thickness of the tubes.', { min: 0.001, step: 0.01 }], ['sides', 'Sides', 'int', 8, '4 = square, more = rounder.', { min: 3, max: 48 }], ['tip', 'Tip size', 'num', 1, 'Size at loose ends: 0 = pointed, like a branch.', { min: 0, max: 5, step: 0.1 }],
    ['caps', 'Close ends', 'bool', true, 'Closes the ends of the tubes.'], ['smooth', 'Smooth shading', 'bool', true, 'Shades the tubes round.']] },
  wireframe: { label: 'Wireframe', group: 'Shape', tip: 'Turns every edge into a bar: grates, cages, frames.', params: [['thickness', 'Thickness (m)', 'num', 0.05, 'Width of the bars.', { min: 0.001, step: 0.01 }]] },
  decimate: { label: 'Decimate', group: 'Clean up', tip: 'Lowers the triangle count and keeps the shape as well as possible.', params: [
    ['mode', 'Type', 'select', 'ratio', 'How to reduce.', { options: [['ratio', 'Fewer triangles'], ['flat', 'Join flat faces']] }], ['ratio', 'Keep', 'num', 0.5, 'Part of the triangles to keep: 0.5 = half.', { min: 0.001, max: 1, step: 0.05, when: (p) => p.mode === 'ratio' && !p.target }],
    ['target', 'Triangles', 'int', 0, 'How many triangles to end up with, instead of Keep. 0 = use Keep.', { min: 0, step: 100, when: (p) => p.mode === 'ratio' }], ['crease', 'Keep creases °', 'num', 0, 'Edges bent more than this keep their line: 30 is good for car bodies and machines. 0 = off.', { min: 0, max: 180, step: 5, when: (p) => p.mode === 'ratio' }],
    ['border', 'Keep open edges', 'bool', true, 'Open edges stay exactly as they are.', { when: (p) => p.mode === 'ratio' }]] },
  weighted: { label: 'Weighted normal', group: 'Clean up', tip: 'Shades large faces flat and lets bevels do the rounding. Put it last, below a Bevel.', params: [
    ['strength', 'Strength', 'num', 2, 'How much more large faces count.', { min: 0.1, max: 10, step: 0.5 }], ['angle', 'Sharp angle °', 'num', 80, 'Edges sharper than this stay hard.', { min: 0, max: 180, step: 5 }]] },
  weld: { label: 'Weld', group: 'Clean up', tip: 'Joins vertices that are close together.', params: [['distance', 'Distance (m)', 'num', 0.001, 'Vertices closer than this are joined.', { min: 0, step: 0.001 }]] },
  triangulate: { label: 'Triangulate', group: 'Clean up', tip: 'Splits every face into triangles.', params: [] },
};

let app = null;
/** Types that use another object. */
const RELATED = new Set(Object.entries(MODIFIERS).filter(([, d]) => d.params.some((x) => x[2] === 'object')).map(([k]) => k));
// these change only where vertices are; the shape before them is kept for Corrective smooth
const DEFORMS = new Set(['deform', 'cast', 'smooth', 'displace', 'curve', 'lattice', 'shrinkwrap', 'wave', 'corrective', 'weighted']);
// these also work on lines
const LINE_OK = new Set(['deform', 'cast', 'smooth', 'displace', 'curve', 'lattice', 'shrinkwrap', 'mirror', 'array', 'radial', 'skin', 'screw', 'weld']);
export const isLine = (o) => !!o.userData.vf.props.lines && !o.userData.vf.props.lattice;
export const isCage = (o) => !!o.userData.vf.props.lattice;
export const modsOf = (o) => o.userData.vf.props.modifiers || [];
const active = (o) => modsOf(o).filter((m) => m.on && MODIFIERS[m.type]);
const plain = (o) => ['room', 'portal', 'entity', 'light'].includes(o.userData.vf.props.fivem?.type);

/** Settings with defaults filled in and limits applied. */
export function settingsOf(mod) {
  const out = {};
  for (const [key, , kind, def, , o = {}] of MODIFIERS[mod.type].params) {
    let v = mod[key] ?? def;
    if (kind === 'num' || kind === 'int') { v = Number(v); if (!Number.isFinite(v)) v = def; if (kind === 'int') v = Math.round(v); if (o.min != null) v = Math.max(o.min, v); if (o.max != null) v = Math.min(o.max, v); }
    else if (kind === 'vec') v = def.map((d, i) => (Number.isFinite(+v?.[i]) ? +v[i] : d));
    else if (kind === 'bool') v = !!v;
    else if (kind === 'select' && !o.options.some(([x]) => x === v)) v = def;
    out[key] = v;
  }
  return out;
}

/** Number that changes when a mesh changes. */
function hashMesh(m) {
  let h = 0x811c9dc5;
  const f = new Float64Array(1), u = new Uint32Array(f.buffer);
  const add = (x) => { f[0] = x; h = Math.imul(h ^ u[0], 16777619); h = Math.imul(h ^ u[1], 16777619); };
  for (const p of m.positions) { add(p[0]); add(p[1]); add(p[2]); }
  m.faces.forEach((c, i) => { add(c.length); for (const v of c) add(v); add(m.faceMat[i] || 0); if (m.uvs[i]) for (const t of m.uvs[i]) { add(t[0]); add(t[1]); } });
  for (const ch in m.colors) m.colors[ch].forEach((c, i) => { if (c) { add(i); for (const x of c) for (const y of x) add(y); } });
  add(m.smooth ? 1 : 0); add(m.weighted || 0); add(m.autoSmoothAngle || 0);
  return m.positions.length + '.' + m.faces.length + '.' + (h >>> 0);
}
const geoHash = (c) => (c.geometry.userData.hash ||= hashMesh(finalMesh(c, true)));
const relKey = (o, c) => { o.updateMatrixWorld(true); c.updateMatrixWorld(true); return new THREE.Matrix4().copy(o.matrixWorld).invert().multiply(c.matrixWorld).elements.map((x) => x.toFixed(6)).join() + '|' + geoHash(c) + '|' + c.userData.vf.id + JSON.stringify(c.userData.vf.props.lines || '') + c.userData.vf.mats.map((x) => x.name + x.color); };
function boolKey(o) {
  const b = active(o).filter((m) => RELATED.has(m.type));
  return b.length ? b.map((m) => { const c = m.object && app?.sm.getById(m.object); return c ? relKey(o, c) : 'none'; }).join(';') : null;
}

/** A bare line's own points and edges (finalMesh gives the tubes shown on screen). */
export const lineMesh = (o) => (active(o).length ? evaluate(o).mesh : o.userData.vf.editMesh);
const sameMat = (a, b) => a.name === b.name && a.map === b.map && a.color === b.color && a.shader === b.shader && a.normalMap === b.normalMap;
const roundLines = (m, l) => (l?.smooth ? ops.smoothLines(m, Math.max(2, Math.min(32, l.steps || 8))) : m);
/** From c's space to o's. */
function toSpace(o, c) { o.updateMatrixWorld(true); c.updateMatrixWorld(true); return new THREE.Matrix4().copy(o.matrixWorld).invert().multiply(c.matrixWorld); }
const worldUp = (o) => { o.updateMatrixWorld(true); return new THREE.Vector3(0, 1, 0).transformDirection(new THREE.Matrix4().copy(o.matrixWorld).invert()).toArray(); };
/** The longest run of a line object, in o's space. */
function lineFor(o, c) {
  if (!isLine(c)) throw new Error('Choose a Line');
  const m = roundLines(c.userData.vf.editMesh, c.userData.vf.props.lines), M = toSpace(o, c), v = new THREE.Vector3();
  const L = (x) => x.verts.reduce((s, p, i) => s + (i ? new THREE.Vector3(...m.positions[p]).distanceTo(v.fromArray(m.positions[x.verts[i - 1]])) : 0), 0);
  const best = ops.chains(m).list.sort((a, b) => L(b) - L(a))[0];
  if (!best) throw new Error('The line is empty');
  return { pts: best.verts.map((p) => v.fromArray(m.positions[p]).applyMatrix4(M).toArray()), closed: best.closed };
}
function withObject(m, type, p, o, n) {
  const vf = o.userData.vf, c = p.object && app?.sm.getById(p.object);
  if (!p.object) throw new Error({ curve: 'Choose a line', lattice: 'Make a cage first' }[type] || 'Choose the other object');
  if (!c || c === o) throw new Error('The other object no longer exists');
  if (type === 'curve') return ops.curve(m, p, lineFor(o, c), worldUp(o));
  if (type === 'lattice') {
    const l = c.userData.vf.props.lattice, P = c.userData.vf.editMesh.positions;
    if (!l) throw new Error('Choose a cage made with New cage');
    if (P.length !== l.n[0] * l.n[1] * l.n[2]) throw new Error('Points of the cage were added or removed: make a new one');
    return ops.lattice(m, p, { ...l, P }, toSpace(c, o));
  }
  const B = finalMesh(c, true).clone(), M = toSpace(o, c);
  if (type === 'boolean') { B.applyMatrix(M); return ops.boolean(m, p, B, n + Math.min(p.slot, vf.mats.length - 1)); }
  if (type === 'shrinkwrap') { B.applyMatrix(M); return ops.shrinkwrap(m, p, B); }
  B.applyMatrix(M.setPosition(0, 0, 0));
  const slots = c.userData.vf.mats.map((x) => Math.max(0, vf.mats.findIndex((y) => sameMat(x, y))));
  B.faceMat = B.faceMat.map((s) => n + (slots[s] ?? 0));
  return ops.scatter(m, p, B, worldUp(o));
}

/** Run modifiers (default: all that are on) on the object's mesh. result.src[face] = face it came from, or -1. */
function evaluate(o, list = active(o)) {
  const vf = o.userData.vf, base = vf.editMesh, n = base.faces.length;
  let m = base.clone();
  m._sync();
  const mats = m.faceMat;
  m.faceMat = mats.map((_, i) => i);
  if (isLine(o)) { m = roundLines(m, vf.props.lines); m._sync(); }
  const fcm = vf.props.fivem?.faceCollisionMaterials || {}, errors = new Map();
  for (const mod of list) {
    const p = settingsOf(mod);
    const before = m.clone();
    before.rest = m.rest;
    try {
      if (ops.isLines(m) && !LINE_OK.has(mod.type)) throw new Error('This needs a surface: put a Skin above it');
      if (RELATED.has(mod.type)) m = withObject(m, mod.type, p, o, n);
      else { p.keyOf = (t) => (t < n ? mats[t] + '|' + (fcm[t] ?? '') : 'c' + t); m = ops[mod.type](m, p); }
      if (!DEFORMS.has(mod.type)) m.rest = null;
      if (m.positions.some((q) => !(Number.isFinite(q[0]) && Number.isFinite(q[1]) && Number.isFinite(q[2])))) throw new Error('These settings give an impossible shape');
      if (m.faces.length > ops.MAX_FACES) throw new Error(`Too many faces (${m.faces.length.toLocaleString()})`);
    } catch (e) { errors.set(mod.id, e.message || String(e)); m = before; }
  }
  m._sync();
  delete m.rest;
  if (m.faces.some((f) => f.length < 3) && !ops.isLines(m)) m.deleteFaces(new Set(m.faces.flatMap((f, i) => (f.length < 3 ? [i] : []))));
  m.src = m.faceMat.map((t) => (t < n ? t : -1));
  m.faceMat = m.faceMat.map((t) => (t < n ? mats[t] : t - n));
  return { mesh: m, errors };
}

const busy = new Set(), results = new Map();
/** The mesh with its modifiers. Without any: the edited mesh itself. Don't change it. */
export function finalMesh(o, inner = false) {
  const vf = o.userData.vf;
  if ((!active(o).length && !vf.props.lines) || plain(o)) { vf.modErrors = null; return vf.editMesh; }
  if (busy.has(o)) return vf.editMesh; // two objects cutting each other
  if (vf.modCache?.base === vf.editMesh) return vf.modCache.mesh;
  busy.add(o);
  try {
    vf.modKey = boolKey(o);
    // undo and redo make every object again: keep the last results
    const key = JSON.stringify([active(o), vf.props.lines]) + vf.modKey + vf.mats.length + hashMesh(vf.editMesh), seen = results.get(vf.id) || [];
    let r = seen.find((x) => x.key === key);
    if (!r) { r = { key, ...evaluate(o) }; if (ops.isLines(r.mesh)) { const t = ops.showLines(r.mesh, 0.015); t.src = t.faces.map(() => -1); t.linesOnly = true; r.mesh = t; } results.set(vf.id, [r, ...seen].slice(0, 4)); if (results.size > 200) results.delete(results.keys().next().value); }
    vf.modErrors = r.errors;
    vf.modCache = { base: vf.editMesh, mesh: r.mesh };
    return r.mesh;
  } finally { busy.delete(o); }
}
export const dropModCache = (o) => { o.userData.vf.modCache = null; };
/** Face of the edited mesh behind a face of finalMesh. */
export const sourceFace = (o, fi) => { const m = finalMesh(o); return m.src ? m.src[fi] ?? -1 : fi; };

/** Can c be the other object of a modifier? */
const usable = (c, only) => !plain(c) && (only === 'line' ? isLine(c) : only === 'cage' ? isCage(c) : !isCage(c) && !(isLine(c) && finalMesh(c).linesOnly));

export class Modifiers {
  constructor(a) {
    this.app = app = a;
    this.ghost = null;
    a.sm.on('geometry', (o) => { if (a.sm.objects.some((x) => x !== o && modsOf(x).some((m) => m.object === o.userData.vf.id))) this._queueSync(); });
    a.sm.on('geometry', (o) => { if (a.mode === 'edit' && a.edit.obj === o) this._queueGhost(); });
    a.sm.on('objects', (e) => { if (e?.reset || e?.removed) this._queueSync(); });
  }

  _queueSync() { if (!this._s) this._s = setTimeout(() => { this._s = 0; this.sync(); }, 0); }

  /** Objects used by modifiers moved or changed: work those modifiers out again. */
  sync() {
    for (let i = 0; i < 4; i++) {
      let n = 0;
      for (const o of this.app.sm.objects) {
        if (plain(o) || !active(o).some((m) => RELATED.has(m.type))) continue;
        if (boolKey(o) !== o.userData.vf.modKey) { this.app.sm.updateGeometry(o); finalMesh(o); n++; }
      }
      if (!n) return;
    }
  }

  // ---- in Edit mode the result is shown see-through over the mesh
  _queueGhost() { if (!this._q) this._q = setTimeout(() => { this._q = 0; this.showGhost(); }, 30); }
  showGhost() {
    this.hideGhost();
    const a = this.app, o = a.edit.obj;
    if (!o || a.mode !== 'edit' || !active(o).length || plain(o)) return;
    const g = finalMesh(o).toBufferGeometry(a.sm.geometryOptions(o));
    const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0x7fb2ff, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
    const eg = new THREE.LineSegments(new THREE.EdgesGeometry(g, 25), new THREE.LineBasicMaterial({ color: 0x7fb2ff, transparent: true, opacity: 0.4, depthTest: false }));
    mesh.name = '__mod__'; mesh.raycast = eg.raycast = () => {};
    mesh.add(eg);
    o.add(mesh);
    this.ghost = mesh;
    a.viewport.requestRender();
  }
  hideGhost() {
    const g = this.ghost;
    if (!g) return;
    g.parent?.remove(g);
    for (const x of [g, ...g.children]) { x.geometry.dispose(); x.material.dispose(); }
    this.ghost = null;
  }

  // ---- changes
  _set(o, list, label) {
    const props = o.userData.vf.props;
    if (list.length) props.modifiers = list; else delete props.modifiers;
    this.app.sm.updateGeometry(o);
    this._lineExport(o);
    this.app.commit(label);
  }
  /** A bare line is only a guide; with a surface (Skin, Lathe) it is exported. */
  _lineExport(o) {
    if (!isLine(o)) return;
    const vf = o.userData.vf, solid = !finalMesh(o).linesOnly;
    if (solid === !vf.props.noExport) return;
    if (solid) delete vf.props.noExport; else vf.props.noExport = true;
    if (solid && vf.mats[0].color === '#ffb454') this.app.sm.setMaterial(o, { color: '#bfbfbf' });
  }
  /** A cage of control points around the object, for a Lattice. */
  makeCage(o, ref) {
    const l = modsOf(o), mod = this.get(o, ref);
    const bb = evaluate(o, l.slice(0, l.indexOf(mod)).filter((m) => m.on && MODIFIERS[m.type])).mesh.boundingBox(), n = settingsOf(mod).points.map((x) => Math.max(2, Math.min(8, Math.round(x))));
    if (bb.isEmpty()) throw new Error('The object has no surface');
    bb.expandByScalar(Math.max(0.005, bb.getSize(new THREE.Vector3()).length() * 0.01));
    const min = bb.min.toArray(), max = bb.max.toArray(), P = [], F = [], id = (i, j, k) => i + n[0] * (j + n[1] * k);
    for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) {
      P.push([i, j, k].map((x, d) => min[d] + (max[d] - min[d]) * x / (n[d] - 1)));
      if (i) F.push([id(i - 1, j, k), id(i, j, k)]);
      if (j) F.push([id(i, j - 1, k), id(i, j, k)]);
      if (k) F.push([id(i, j, k - 1), id(i, j, k)]);
    }
    const c = this.app.sm.addMesh(new EditMesh(P, F), { name: o.name + '_cage', mat: { color: '#ffb454' }, collection: o.userData.vf.collection, props: { lines: {}, lattice: { n, min, max }, noExport: true } });
    c.position.copy(o.position); c.quaternion.copy(o.quaternion); c.scale.copy(o.scale);
    c.updateMatrixWorld(true);
    this.app.links.link(c, o);
    this.set(o, mod.id, { object: c });
    return c;
  }
  /** A straight line as long as the object, for a Curve. */
  makeLine(o, ref) {
    const mod = this.get(o, ref), k = { x: 0, y: 1, z: 2 }[settingsOf(mod).axis], bb = o.userData.vf.editMesh.boundingBox(), a = [0, 0, 0], b = [0, 0, 0];
    a[k] = bb.min.toArray()[k]; b[k] = bb.max.toArray()[k];
    o.updateMatrixWorld(true);
    const W = [a, b].map((q) => new THREE.Vector3(...q).applyMatrix4(o.matrixWorld)), mid = W[0].clone().lerp(W[1], 0.5);
    const c = this.app.addPrimitive('line', { name: o.name + '_line', position: mid.toArray(), points: [W[0], mid, W[1]].map((q) => q.clone().sub(mid).toArray()) }, false);
    this.app.sm.select([o]);
    this.set(o, mod.id, { object: c });
    return c;
  }
  add(o, type, settings = {}) {
    if (!MODIFIERS[type]) throw new Error(`Unknown modifier "${type}". Options: ${Object.keys(MODIFIERS).join(', ')}`);
    if (plain(o) || isCage(o)) throw new Error(isCage(o) ? 'A cage cannot have modifiers' : 'Rooms, portals, lights and GTA props cannot have modifiers');
    const mod = { id: 'mod_' + Math.random().toString(36).slice(2, 9), type, on: true };
    Object.assign(mod, this._check(o, type, settings));
    this._set(o, [...modsOf(o), mod], `Add ${MODIFIERS[type].label}`);
    return mod;
  }
  _check(o, type, s) {
    const out = {};
    for (const [key, , kind] of MODIFIERS[type].params) {
      if (s[key] === undefined) continue;
      out[key] = s[key];
      if (kind === 'object' && s[key]) {
        const c = this.app.sm.resolve(s[key]);
        if (!c || c === o) throw new Error('Choose another object');
        for (let todo = [c], seen = new Set(); todo.length;) {
          const x = todo.pop();
          if (x === o) throw new Error(`${c.name} already depends on ${o.name}`);
          if (seen.has(x)) continue;
          seen.add(x);
          for (const m of modsOf(x)) { const y = m.object && this.app.sm.getById(m.object); if (y) todo.push(y); }
        }
        const only = MODIFIERS[type].params.find((x) => x[0] === key)[5]?.only;
        if (!usable(c, only)) throw new Error(only === 'line' ? 'Choose a Line' : only === 'cage' ? 'Choose a cage made with New cage' : `${c.name} cannot be used here`);
        if (type === 'scatter') { // its materials come along
          const mine = o.userData.vf.mats;
          for (const x of c.userData.vf.mats) if (!mine.some((y) => sameMat(x, y))) mine.push(cloneShared(x));
          this.app.sm._rebuildMaterials(o);
        }
        out[key] = c.userData.vf.id;
      }
    }
    if (s.on !== undefined) out.on = !!s.on;
    return out;
  }
  get(o, ref) { const l = modsOf(o); const m = l.find((x) => x.id === ref) || (typeof ref === 'number' ? l[ref] : l.find((x) => x.type === ref)); if (!m) throw new Error('Modifier not found: ' + ref); return m; }
  set(o, ref, s) { const m = this.get(o, ref), c = this._check(o, m.type, s); this._set(o, modsOf(o).map((x) => (x === m ? { ...x, ...c } : x)), `Change ${MODIFIERS[m.type].label}`); }
  remove(o, ref) { const m = this.get(o, ref); this._set(o, modsOf(o).filter((x) => x !== m), `Remove ${MODIFIERS[m.type].label}`); }
  move(o, ref, d) {
    const l = [...modsOf(o)], i = l.indexOf(this.get(o, ref)), j = i + d;
    if (j < 0 || j >= l.length) return;
    [l[i], l[j]] = [l[j], l[i]];
    this._set(o, l, 'Reorder modifiers');
  }

  /** Make modifiers part of the mesh: all, or everything down to one of them. Does not commit. */
  bake(o, upTo = null) {
    const l = modsOf(o), n = upTo ? l.indexOf(this.get(o, upTo)) + 1 : l.length;
    if (!n || plain(o)) return false;
    const vf = o.userData.vf, r = evaluate(o, l.slice(0, n).filter((m) => m.on && MODIFIERS[m.type]));
    if (r.errors.size) { const [id, e] = r.errors.entries().next().value; throw new Error(`${MODIFIERS[l.find((m) => m.id === id).type].label}: ${e}`); }
    const f = vf.props.fivem, old = f?.faceCollisionMaterials;
    if (old) { const out = {}; r.mesh.src.forEach((s, i) => { if (s >= 0 && old[s] !== undefined) out[i] = old[s]; }); f.faceCollisionMaterials = out; }
    delete r.mesh.src;
    if (isLine(o)) { if (ops.isLines(r.mesh)) vf.props.lines = { ...vf.props.lines, smooth: false }; else { delete vf.props.lines; delete vf.props.noExport; } }
    const inEdit = this.app.mode === 'edit' && this.app.edit.obj === o;
    if (inEdit) this.app.setMode('object');
    vf.editMesh = r.mesh;
    const rest = l.slice(n);
    if (rest.length) vf.props.modifiers = rest; else delete vf.props.modifiers;
    this.app.sm.updateGeometry(o);
    if (inEdit) this.app.setMode('edit');
    return true;
  }
  apply(objs, upTo = null) {
    let n = 0;
    for (const o of objs) if (this.bake(o, upTo)) n++;
    if (n) this.app.commit('Apply modifiers');
    return n;
  }
  copyTo(o, objs) {
    const to = objs.filter((x) => x !== o && !plain(x) && !isCage(x));
    for (const x of to) {
      x.userData.vf.props.modifiers = structuredClone(modsOf(o)).filter((m) => m.object !== x.userData.vf.id).map((m) => ({ ...m, id: 'mod_' + Math.random().toString(36).slice(2, 9) }));
      this.app.sm.updateGeometry(x);
    }
    if (to.length) this.app.commit('Copy modifiers');
    return to.length;
  }

  /** copies: Map(old id → new object). Booleans of copied objects use the copied cutters. */
  remap(copies) {
    for (const x of copies.values()) {
      const l = modsOf(x);
      if (!l.some((m) => copies.has(m.object))) continue;
      x.userData.vf.props.modifiers = l.map((m) => (copies.has(m.object) ? { ...m, object: copies.get(m.object).userData.vf.id } : m));
      this.app.sm.updateGeometry(x);
    }
  }
}

/** Modifiers tab. */
export function modifierPanel(a, body, o, { el, section, row, btn, numInput, vec3Input, popup }) {
  const hint = (t) => el('div', { class: 'vf-hint' }, t), tip = (t, n) => { n.dataset.tip = t; return n; };
  if (!o) { body.append(hint('Nothing selected.')); return; }
  if (plain(o)) { body.append(hint('Rooms, portals, lights and GTA props cannot have modifiers.')); return; }
  const M = a.modifiers, list = modsOf(o);
  if (isCage(o)) { body.append(section('Cage', hint('Move its points in Edit mode to bend the object. Points cannot be added or removed.'))); return; }
  const run = (fn) => { try { fn(); } catch (e) { a.toast(e.message || String(e), 'warn', 6000); } a.ui.renderProperties(); };
  const top = section(`Modifiers (${list.length})`);
  const pick = (ev) => {
    const groups = [...new Set(Object.values(MODIFIERS).map((d) => d.group))];
    popup(ev, groups.flatMap((g, i) => [...(i ? [{ separator: true }] : []), ...Object.entries(MODIFIERS).filter(([, d]) => d.group === g).map(([k, d]) => ({ label: d.label, tip: d.tip, action: () => run(() => M.add(o, k)) }))]), 'Add modifier');
  };
  const add = tip('Adds an effect that stays editable. Effects work from top to bottom.', el('button', { class: 'vf-btn primary' }, '+ Add Modifier ▾'));
  add.addEventListener('click', pick);
  const bs = [add];
  if (list.length) {
    bs.push(tip('Makes all modifiers part of the mesh, so you can edit the result.', btn('Apply All', () => run(() => M.apply([o])))));
    if (a.sm.selection.length > 1) bs.push(tip('Gives the other selected objects these modifiers.', btn('Copy to Selected', () => run(() => a.toast(`Copied to ${M.copyTo(o, a.sm.selection)} objects`)))));
  }
  top.append(el('div', { class: 'vf-btns' }, ...bs));
  if (!list.length) top.append(hint('Modifiers change the shape without changing your mesh: you can alter, switch off or remove them at any time.'));
  else {
    const f = finalMesh(o);
    top.append(hint(`${o.userData.vf.editMesh.triangleCount().toLocaleString()} → ${f.triangleCount().toLocaleString()} triangles${a.mode === 'edit' ? '. In Edit mode the result is shown in blue.' : ''}`));
  }
  const sc = o.scale;
  if (list.length && [sc.x, sc.y, sc.z].some((x) => Math.abs(x - 1) > 1e-3)) top.append(hint('This object is scaled, so lengths here are scaled too. Apply Transforms (Object tab) makes them metres.'));
  body.append(top);
  if (isLine(o)) {
    const l = o.userData.vf.props.lines, set = (x) => run(() => { o.userData.vf.props.lines = { ...l, ...x }; a.sm.updateGeometry(o); a.commit('Line'); }), sm = el('input', { type: 'checkbox', class: 'vf-check', checked: !!l.smooth });
    sm.addEventListener('change', () => set({ smooth: sm.checked }));
    const s = section('Line', tip('A soft curve through the points.', row('Smooth', sm)));
    if (l.smooth) s.append(tip('Pieces between two points.', row('Pieces', numInput(l.steps || 8, (v) => set({ steps: Math.max(2, Math.min(32, Math.round(v))) }), 1))));
    s.append(hint('In Edit mode: select a point and press E to add the next one, Split Edges adds points in between, Shift+F joins two points. Skin makes it a pipe.'));
    body.append(s);
  }
  list.forEach((mod, i) => {
    const def = MODIFIERS[mod.type];
    if (!def) return;
    const p = settingsOf(mod), s = el('div', { class: 'vf-section vf-mod' + (mod.on ? '' : ' off') });
    const on = tip('Switch this modifier on or off.', el('input', { type: 'checkbox', class: 'vf-check', checked: mod.on }));
    on.addEventListener('change', () => run(() => M.set(o, mod.id, { on: on.checked })));
    const b = (t, label, fn, dis) => { const x = tip(t, btn(label, () => run(fn))); if (dis) x.disabled = true; return x; };
    s.append(el('div', { class: 'vf-mod-head' }, on, tip(def.tip, el('b', {}, def.label)),
      b('Move up: work before the one above.', '▲', () => M.move(o, mod.id, -1), i === 0), b('Move down.', '▼', () => M.move(o, mod.id, 1), i === list.length - 1),
      b(i ? 'Makes this modifier and the ones above it part of the mesh.' : 'Makes this modifier part of the mesh.', 'Apply', () => M.apply([o], mod.id)), b('Remove this modifier.', '✕', () => M.remove(o, mod.id))));
    const err = o.userData.vf.modErrors?.get(mod.id);
    if (err && mod.on) s.append(el('div', { class: 'vf-hint vf-mod-err' }, '⚠ ' + err));
    for (const [key, label, kind, , t, opt = {}] of def.params) {
      if (opt.when && !opt.when(p)) continue;
      const set = (v) => run(() => M.set(o, mod.id, { [key]: v }));
      let c;
      if (kind === 'num' || kind === 'int') c = numInput(p[key], (v) => { if (opt.min != null) v = Math.max(opt.min, v); if (opt.max != null) v = Math.min(opt.max, v); set(kind === 'int' ? Math.round(v) : v); }, opt.step || 1);
      else if (kind === 'vec') c = vec3Input(p[key], set, key === 'rotate' ? 5 : 0.1).el;
      else if (kind === 'bool') { c = el('input', { type: 'checkbox', class: 'vf-check', checked: p[key] }); c.addEventListener('change', () => set(c.checked)); }
      else {
        const options = kind === 'select' ? opt.options : [['', 'Choose…'], ...a.sm.objects.filter((x) => x !== o && usable(x, opt.only)).map((x) => [x.userData.vf.id, x.name])];
        c = el('select', { class: 'vf-select' }, ...options.map(([v, l]) => el('option', { value: v, selected: v === (p[key] ?? '') }, l)));
        c.value = p[key] ?? '';
        c.addEventListener('change', () => { c.blur(); set(c.value || null); });
      }
      s.append(tip(t, row(label, c)));
      if (kind === 'object') {
        const other = p.object && a.sm.getById(p.object), sel = a.sm.selection.find((x) => x !== o && usable(x, opt.only));
        const x = [];
        if (mod.type === 'lattice') x.push(b('Makes a cage around the object and selects it: move its points in Edit mode.', 'New cage', () => { const c = M.makeCage(o, mod.id); if (a.mode === 'edit') a.setMode('object'); a.sm.select([c]); a.setMode('edit'); }));
        if (mod.type === 'curve' && !other) x.push(b('Makes a straight line through the object to bend in Edit mode.', 'New line', () => { const c = M.makeLine(o, mod.id); a.sm.select([c]); a.setMode('edit'); }));
        if (sel && sel !== other) x.push(b('Use the other selected object.', `Use ${sel.name}`, () => M.set(o, mod.id, { object: sel })));
        if (other && mod.type !== 'shrinkwrap' && (other.visible || !other.userData.vf.props.noExport)) x.push(b('Hides the other object and leaves it out of exports. The modifier keeps using it.', 'Hide it', () => { other.visible = false; other.userData.vf.props.noExport = true; a.events.emit('scene'); a.viewport.requestRender(); a.commit('Hide cutter'); }));
        if (other && !other.visible) x.push(b('Shows the other object again, so you can move it. It stays out of exports.', 'Show it', () => { other.visible = true; a.events.emit('scene'); a.viewport.requestRender(); }));
        if (x.length) s.append(el('div', { class: 'vf-btns' }, ...x));
      }
    }
    body.append(s);
  });
}

export function registerModifierCommands(a) {
  const need = (n) => { const o = a.sm.resolve(n); if (!o) throw new Error('Object not found: ' + n); return o; };
  const info = (o) => ({ object: o.name, modifiers: modsOf(o).map((m) => ({ id: m.id, type: m.type, on: m.on, ...settingsOf(m) })), triangles: finalMesh(o).triangleCount(), errors: [...(o.userData.vf.modErrors || [])].map(([id, e]) => ({ id, error: e })) });
  const R = (d) => a.commands.register(d);
  const types = Object.entries(MODIFIERS).map(([k, d]) => `${k}(${d.params.map((x) => x[0]).join(',')})`).join(' ');
  R({ name: 'add_modifier', description: `Add a non-destructive modifier. Types and settings: ${types}. Lengths in metres, angles in degrees, axes x|y|z (Y up).`, params: { object: 'string', type: 'string', settings: 'object?' }, run: (_, p) => { const o = need(p.object); a.modifiers.add(o, p.type, p.settings || {}); return info(o); } });
  R({ name: 'set_modifier', description: 'Change settings of a modifier (id, type or index). settings.on switches it on or off.', params: { object: 'string', modifier: 'string|number', settings: 'object' }, run: (_, p) => { const o = need(p.object); a.modifiers.set(o, p.modifier, p.settings || {}); return info(o); } });
  R({ name: 'remove_modifier', description: 'Remove a modifier (id, type or index).', params: { object: 'string', modifier: 'string|number' }, run: (_, p) => { const o = need(p.object); a.modifiers.remove(o, p.modifier); return info(o); } });
  R({ name: 'move_modifier', description: 'Move a modifier up (-1) or down (1) in the stack.', params: { object: 'string', modifier: 'string|number', by: 'number' }, run: (_, p) => { const o = need(p.object); a.modifiers.move(o, p.modifier, p.by); return info(o); } });
  R({ name: 'apply_modifiers', description: 'Make modifiers part of the mesh (all, or down to the given one).', params: { object: 'string', up_to: 'string|number?' }, run: (_, p) => { const o = need(p.object); a.modifiers.apply([o], p.up_to ?? null); return info(o); } });
  R({ name: 'make_lattice_cage', description: 'Make a cage for a lattice modifier (added when missing). points: [x,y,z] counts 2-8. Returns the cage object; move its vertices with mesh_edit translate. Vertex index = x + nx*(y + ny*z).', params: { object: 'string', points: '[x,y,z]?' }, run: (_, p) => { const o = need(p.object), m = modsOf(o).findLast((x) => x.type === 'lattice' && !x.object) || a.modifiers.add(o, 'lattice'); if (p.points) a.modifiers.set(o, m.id, { points: p.points }); const c = a.modifiers.makeCage(o, m.id); return { cage: c.name, points: c.userData.vf.props.lattice.n }; } });
  R({ name: 'list_modifiers', description: 'Modifiers of an object, with settings and problems.', params: { object: 'string' }, run: (_, p) => info(need(p.object)) });
}
