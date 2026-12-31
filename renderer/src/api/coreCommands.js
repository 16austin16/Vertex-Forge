// Core commands — structured operations available to menus, MCP and scripts.
// Coordinates are the app's native space: Y-up, metres. Rotations in degrees (XYZ Euler).
import { finalMesh } from '../core/modifiers.js';
import { booleanObjects } from '../core/boolean.js';
import { remapFaceData } from '../edit/EditMode.js';
import * as THREE from 'three';
import { EditMesh } from '../core/EditMesh.js';
import { PRIMITIVES } from '../core/primitives.js';
import { EXPORT_FORMATS, EXPORT_PRESETS, presetOptions } from '../io/exporters.js';

const deg = THREE.MathUtils.radToDeg, rad = THREE.MathUtils.degToRad;

const shading = (m) => ({ smooth: m.smooth, angle: m.autoSmoothAngle, weighted: m.weighted || 0, sharp_edges: m.sharp?.length || 0 });

export function objInfo(o, detail = false) {
  const vf = o.userData.vf;
  o.updateMatrixWorld();
  const bb = new THREE.Box3().setFromObject(o);
  const q = o.quaternion;
  const info = {
    id: vf.id, name: o.name, kind: vf.kind, visible: o.visible, collection: vf.collection ? a_path(o) : null,
    position: o.position.toArray().map(r6), rotation: [o.rotation.x, o.rotation.y, o.rotation.z].map((x) => r6(deg(x))),
    quaternion_wxyz: [q.w, q.x, q.y, q.z].map(r6), scale: o.scale.toArray().map(r6),
    bounds: { min: bb.min.toArray().map(r6), max: bb.max.toArray().map(r6) },
    verts: vf.editMesh.vertexCount, faces: vf.editMesh.faceCount, tris: finalMesh(o).triangleCount(), ...(vf.props.modifiers ? { modifiers: vf.props.modifiers.map((m) => m.type) } : {}),
  };
  if (detail) { info.material = { ...vf.mat, map: vf.mat.map ? '[texture]' : null }; info.props = vf.props; info.smooth = vf.editMesh.smooth; info.shading = shading(vf.editMesh); }
  return info;
}
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const a_path = (o) => { const sm = o.parent && findSM(o); return sm ? sm.collectionPath(o.userData.vf.collection) : o.userData.vf.collection; };
let _sm = null;
const findSM = () => _sm;

/** Objects of get_scene_info: all, or those of one group and with a name like this. */
function pick(a, p) {
  if (p.collection != null && !a.sm.getCollection(p.collection)) throw new Error(`Collection not found: ${p.collection}. There are: ${a.sm.collections.map((c) => c.name).join(', ') || 'none'}`);
  let l = p.collection != null ? a.sm.collectionObjects(p.collection) : a.sm.objects;
  if (p.name) { const s = String(p.name), re = new RegExp((s.includes('*') ? '^' : '') + s.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + (s.includes('*') ? '$' : ''), 'i'); l = l.filter((o) => re.test(o.name)); }
  return l;
}

function need(app, ref) {
  const o = app.sm.resolve(ref);
  if (!o) throw new Error(`Object not found: ${ref}`);
  return o;
}

function applyTransformParams(o, p) {
  if (p.position) o.position.fromArray(p.position);
  if (p.quaternion_wxyz) o.quaternion.set(p.quaternion_wxyz[1], p.quaternion_wxyz[2], p.quaternion_wxyz[3], p.quaternion_wxyz[0]);
  else if (p.rotation) o.rotation.set(rad(p.rotation[0]), rad(p.rotation[1]), rad(p.rotation[2]));
  if (p.scale != null) o.scale.fromArray(Array.isArray(p.scale) ? p.scale : [p.scale, p.scale, p.scale]);
}

export function registerCoreCommands(app) {
  const R = (c) => app.commands.register(c);
  _sm = app.sm;

  // ----- collections -----
  R({ name: 'collection_list', description: 'List collections (folders in the outliner) with parent, visibility and object names.',
    run: (a) => a.sm.collections.map((c) => ({ ...c, path: a.sm.collectionPath(c.id), objects: a.sm.collectionObjects(c.id, false).map((o) => o.name) })) });
  R({ name: 'collection_create', description: 'Create a collection (optionally inside parent) and optionally move objects into it.', params: { name: 'string', parent: 'string?', objects: 'string[]?' },
    run: (a, p) => { const c = a.sm.createCollection(p.name, p.parent || null); if (p.objects?.length) a.sm.moveToCollection(p.objects.map((r) => need(a, r)), c.id); a.commit('New collection'); return c; } });
  R({ name: 'collection_move', description: 'Move objects into a collection (name or id); null/empty = scene root.', params: { objects: 'string[]', collection: 'string|null' },
    run: (a, p) => { a.sm.moveToCollection(p.objects.map((r) => need(a, r)), p.collection || null); a.commit('Move to collection'); return { ok: true }; } });
  R({ name: 'collection_set', description: 'Rename, show/hide, or re-parent a collection.', params: { collection: 'string', name: 'string?', visible: 'bool?', parent: 'string|null?' },
    run: (a, p) => { const patch = {}; if (p.name) patch.name = p.name; if (p.visible != null) patch.visible = p.visible; if (p.parent !== undefined) patch.parent = p.parent; const c = a.sm.updateCollection(p.collection, patch); a.commit('Collection'); return c; } });
  R({ name: 'collection_delete', description: 'Delete a collection. Objects move to the parent unless delete_objects=true.', params: { collection: 'string', delete_objects: 'bool?' },
    run: (a, p) => { a.sm.deleteCollection(p.collection, { deleteObjects: !!p.delete_objects }); a.commit('Delete collection'); return { ok: true }; } });

  // ----- scene queries -----
  R({ name: 'get_scene_info', description: 'List all objects with transforms, bounds and poly counts. Coordinates are Y-up metres. In a big scene ask for a part of it: collection (group, with its subgroups), name (part of the name, * = anything), or brief for names, groups and triangles only.',
    params: { collection: 'string? only this group', name: 'string? only names with this text, e.g. "Bolt" or "Door_*_L"', brief: 'bool? names, groups and triangle counts only' },
    run: (a, p) => ({ mode: a.mode, file: a.filePath, stats: a.sm.stats(), selection: a.sm.selection.map((o) => o.name), active: a.sm.active?.name || null,
      camera: a.viewport.fly.getPose(), fivemMode: !!a.settings.get('fivemMode'), objects: pick(a, p).map((o) => (p.brief ? { name: o.name, collection: o.userData.vf.collection ? a_path(o) : null, tris: finalMesh(o).triangleCount() } : objInfo(o))) }) });
  R({ name: 'get_object', description: 'Detailed info for one object (by name or id).', params: { object: 'string' },
    run: (a, p) => objInfo(need(a, p.object), true) });
  R({ name: 'get_mesh_data', description: 'Raw local-space mesh: vertices [[x,y,z]], faces [[i,j,k,...]]. Use max to limit size.', params: { object: 'string', max: 'number (default 5000 verts)' },
    run: (a, p) => {
      const m = need(a, p.object).userData.vf.editMesh;
      const max = p.max ?? 5000;
      const faces = m.faces.filter((f) => f.every((v) => v < max)).slice(0, max * 2);
      return { vertices: m.positions.slice(0, max), faces, truncated: m.positions.length > max || faces.length < m.faces.length, vertexCount: m.vertexCount, faceCount: m.faceCount };
    } });

  // ----- creation -----
  R({ name: 'create_primitive', description: `Add a primitive (${Object.keys(PRIMITIVES).join(', ')}). Options: size, radius, height, segments, rings, tube, sides, width, depth, x, z, subdivisions; line: points [[x,y,z],...] (not exported; use the skin modifier for a pipe, or as the object of a curve modifier; smooth: true rounds it into a curve through the points, with steps (2-32, default 8) pieces between two points).`,
    params: { type: 'string', name: 'string?', position: '[x,y,z]?', rotation: '[deg x,y,z]?', scale: 'number|[x,y,z]?', color: '#hex?', smooth: 'bool? line: a smooth curve', steps: 'number? line: pieces between two points' },
    run: (a, p) => {
      if ((p.smooth != null || p.steps != null) && p.type !== 'line') throw new Error('smooth and steps are for lines. For other shapes use set_shading.');
      if (p.type === 'line' && (p.smooth || p.steps)) p = { ...p, props: { lines: { smooth: p.smooth !== false, steps: Math.max(2, Math.min(32, Math.round(p.steps ?? 8))) } } };
      const o = a.addPrimitive(p.type, { ...p, mat: p.color ? { color: p.color } : p.mat, position: p.position || [0, 0, 0] }, false);
      a.commit('Add ' + p.type);
      return objInfo(o);
    } });
  R({ name: 'create_box', description: 'Add an axis-aligned box from world min/max corners (Y-up). Origin at the box centre.', params: { min: '[x,y,z]', max: '[x,y,z]', name: 'string?', color: '#hex?' },
    run: (a, p) => {
      const mn = new THREE.Vector3().fromArray(p.min), mx = new THREE.Vector3().fromArray(p.max);
      const size = mx.clone().sub(mn), c = mn.clone().add(mx).multiplyScalar(0.5);
      const o = a.addPrimitive('cube', { name: p.name || 'Box', position: c.toArray(), mat: p.color ? { color: p.color } : undefined }, false);
      const em = o.userData.vf.editMesh;
      em.positions = em.positions.map(([x, y, z]) => [x / 2 * size.x, y / 2 * size.y, z / 2 * size.z]);
      em.uvs = em.faces.map(() => null);
      a.sm.updateGeometry(o);
      a.commit('Add box');
      return objInfo(o);
    } });
  R({ name: 'create_mesh', description: 'Create a mesh from vertices [[x,y,z],...] and faces [[i,j,k(,l...)],...] (CCW = front).', params: { name: 'string', vertices: 'array', faces: 'array', uvs: 'array? per-face corner uvs', position: '[x,y,z]?', rotation: '[deg x,y,z]?', scale: 'number|[x,y,z]?', smooth: 'bool?', color: '#hex?', props: 'object?' },
    run: (a, p) => {
      const em = new EditMesh(p.vertices.map((v) => v.slice(0, 3).map(Number)), p.faces.map((f) => f.map((i) => i | 0)), p.uvs || null);
      em.smooth = !!p.smooth;
      const o = a.sm.addMesh(em, { name: p.name || 'Mesh', position: p.position, rotation: p.rotation, scale: p.scale, mat: p.color ? { color: p.color } : p.mat, props: p.props });
      a.sm.select([o]);
      a.commit('Create mesh');
      return objInfo(o);
    } });

  // ----- object edits -----
  R({ name: 'delete_objects', description: 'Delete objects by name/id.', params: { objects: 'string[]' },
    run: (a, p) => { if (a.mode === 'edit') a.setMode('object'); const os = p.objects.map((r) => need(a, r)); os.forEach((o) => a.sm.remove(o)); a.commit('Delete'); return { deleted: os.length }; } });
  R({ name: 'duplicate_object', description: 'Duplicate an object, optionally with a new transform.', params: { object: 'string', name: 'string?', position: '[x,y,z]?', rotation: '[deg]?', quaternion_wxyz: '[w,x,y,z]?', scale: 'number|[x,y,z]?' },
    run: (a, p) => { const src = need(a, p.object), c = a.sm.duplicate(src); a.links.copied(new Map([[src, c]])); if (p.name) a.sm.rename(c, p.name); applyTransformParams(c, p); a.commit('Duplicate'); return objInfo(c); } });
  R({ name: 'copy_objects', description: 'Copy objects (and what is linked to them) for paste_objects, also into another project.', params: { objects: 'string[]' },
    run: (a, p) => ({ copied: a.copyObjects(p.objects.map((n) => need(a, n))) }) });
  R({ name: 'paste_objects', description: 'Paste the copied objects where they were copied from.', params: {}, run: (a) => a.pasteObjects().map(objInfo) });
  R({ name: 'set_transform', description: 'Set position / rotation (deg XYZ) or quaternion_wxyz / scale.', params: { object: 'string', position: '[x,y,z]?', rotation: '[deg]?', quaternion_wxyz: '[w,x,y,z]?', scale: 'number|[x,y,z]?' },
    run: (a, p) => { const o = need(a, p.object); applyTransformParams(o, p); a.sm.transformsCommitted([o]); a.events.emit('transform'); a.viewport.requestRender(); a._attachGizmo(); a.commit('Transform'); return objInfo(o); } });
  R({ name: 'rename_object', params: { object: 'string', name: 'string' }, description: 'Rename an object.',
    run: (a, p) => { const o = need(a, p.object); a.sm.rename(o, p.name); a.commit('Rename'); return objInfo(o); } });
  R({ name: 'set_visibility', params: { objects: 'string[]', visible: 'bool' }, description: 'Show/hide objects.',
    run: (a, p) => { p.objects.forEach((r) => (need(a, r).visible = !!p.visible)); a.events.emit('scene'); a.viewport.requestRender(); a.commit('Visibility'); return { ok: true }; } });
  R({ name: 'isolate', params: { objects: 'string[]?' }, description: 'Hide everything but these objects. Without objects (or with the same ones): show what was shown before.', run: (a, p) => ({ isolated: a.isolate((p.objects || []).map((n) => need(a, n))) }) });
  R({ name: 'set_material', description: 'Set material: color (#hex), roughness, metalness, opacity, double_sided, name, texture_path (image file, embedded).', params: { object: 'string|string[]', color: '#hex?', roughness: 'number?', metalness: 'number?', opacity: 'number?', double_sided: 'bool?', name: 'string?', texture_path: 'string?' },
    run: async (a, p) => {
      const patch = {};
      for (const [k, v] of [['color', p.color], ['roughness', p.roughness], ['metalness', p.metalness], ['opacity', p.opacity], ['name', p.name], ['doubleSided', p.double_sided]]) if (v != null) patch[k] = v;
      if (p.texture_path) {
        const ext = p.texture_path.split('.').pop().toLowerCase();
        patch.map = `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,` + (await a.native.readFile(p.texture_path, 'base64'));
      }
      const objs = (Array.isArray(p.object) ? p.object : [p.object]).map((r) => need(a, r));
      objs.forEach((o) => a.sm.setMaterial(o, patch));
      a.commit('Material');
      return objs.map((o) => objInfo(o, true).material);
    } });
  R({ name: 'set_props', description: 'Merge custom properties into an object\'s props bag (used by extensions, exported to glTF extras).', params: { object: 'string', props: 'object' },
    run: (a, p) => { const o = need(a, p.object); Object.assign(o.userData.vf.props, p.props || {}); a.events.emit('scene'); a.commit('Properties'); return o.userData.vf.props; } });
  R({ name: 'select', description: 'Select objects (mode: replace|add|remove|toggle). Empty list clears.', params: { objects: 'string[]', mode: 'string?' },
    run: (a, p) => { if (a.mode === 'edit') a.setMode('object'); a.sm.select((p.objects || []).map((r) => need(a, r)), p.mode || 'replace'); return { selection: a.sm.selection.map((o) => o.name) }; } });
  R({ name: 'join_objects', description: 'Merge several objects into one mesh (into target, or the first listed).', params: { objects: 'string[]', target: 'string?' },
    run: (a, p) => {
      if (a.mode === 'edit') a.setMode('object');
      const os = p.objects.map((r) => need(a, r));
      const t = p.target ? need(a, p.target) : os[0];
      a.sm.select([...os.filter((o) => o !== t), t]);
      a.joinSelected();
      return objInfo(t);
    } });
  R({ name: 'boolean', description: 'Solid modelling on closed meshes. op: union (one solid, insides removed) | subtract (cut objects out of target) | intersect (keep the overlap). The other objects are removed.', params: { op: 'string', target: 'string', objects: 'string[]', lining: 'bool? subtract: add the inside faces of the cut (default: only when target is closed)' },
    run: (a, p) => {
      if (a.mode === 'edit') a.setMode('object');
      const t = need(a, p.target), os = p.objects.map((r) => need(a, r)).filter((o) => o !== t);
      if (!os.length) throw new Error('Give at least one other object');
      const r = booleanObjects(a, t, os, p.op, { lining: p.lining ?? null });
      a.commit('Boolean ' + p.op);
      return { ...objInfo(t), not_closed: r.open, hole_only: r.holeOnly };
    } });
  R({ name: 'apply_transforms', description: 'Bake position/rotation/scale into the mesh vertices.', params: { objects: 'string[]' },
    run: (a, p) => { const os = p.objects.map((r) => need(a, r)); a.applyTransforms(os); return os.map((o) => objInfo(o)); } });
  R({ name: 'origin_to_geometry', description: 'Move origin to geometry centre or bottom-centre (where: center|bottom).', params: { objects: 'string[]', where: 'string?' },
    run: (a, p) => { const os = p.objects.map((r) => need(a, r)); a.originToGeometry(os, p.where || 'center'); return os.map((o) => objInfo(o)); } });
  R({ name: 'set_shading', description: 'Flat or smooth shading with auto-smooth angle. It is saved in the project file and comes back when the file is opened; get_object shows it under shading.', params: { object: 'string', smooth: 'bool', angle: 'number? degrees', weighted: 'number? how much more large faces count, for clean bevels (0 = off, 2 is usual)' },
    run: (a, p) => { const o = need(a, p.object); const m = o.userData.vf.editMesh; m.smooth = !!p.smooth; if (p.angle != null) m.autoSmoothAngle = p.angle; if (p.weighted != null) m.weighted = Math.max(0, p.weighted); a.sm.updateGeometry(o); a.commit('Shading'); return { ok: true, ...shading(m) }; } });

  // ----- mesh editing (structured, no edit-mode needed) -----
  R({ name: 'mesh_edit', description: 'Mesh operation on face/vertex indices. op: extrude(faces,distance) | loop_cut(edges: [[a,b]] one edge, amount 0..1) — cut the ring of quads through it | extrude_edges(edges, offset) — pull edges out into new faces (offset local) | inset(faces,amount) | delete_faces(faces) | delete_verts(verts) | subdivide(faces?) | flip(faces?) | recalc_normals | merge_by_distance(distance, verts?) | fill(verts) | merge(verts) | translate(verts, offset) | merge_faces(faces) — dissolve into one n-gon | triangulate(faces?) | slice(point, normal, faces?) — split faces along a world-space plane | separate(faces) → new object',
    params: { object: 'string', op: 'string', faces: 'int[]?', verts: 'int[]?', distance: 'number?', amount: 'number?', offset: '[x,y,z]?', edges: '[[a,b],...]?', point: '[x,y,z]? (slice, Y-up)', normal: '[x,y,z]? (slice)', force: 'bool? (merge_faces: also non-flat)', max_angle: 'number? (merge_faces, default 5)' },
    run: (a, p) => {
      const o = need(a, p.object);
      if (a.mode === 'edit' && a.edit.obj === o) a.setMode('object');
      const m = o.userData.vf.editMesh;
      const faces = new Set(p.faces || []), verts = new Set(p.verts || []);
      let extra = {};
      switch (p.op) {
        case 'extrude': { const r = m.extrudeFaces(faces); m.translateVerts(r.verts, r.normal.map((n) => n * (p.distance ?? 1))); extra = { newVerts: [...r.verts] }; break; }
        case 'loop_cut': {
          if (!p.edges?.[0]) throw new Error('loop_cut needs edges: [[a,b]]');
          const ring = m.edgeRing(...p.edges[0]);
          if (!ring) throw new Error('No four-sided face uses that edge');
          const r = m.loopCut(ring, ring.edges.map(() => Math.min(0.999, Math.max(0.001, p.amount ?? 0.5))));
          remapFaceData(o, r.origin);
          extra = { cut: r.cut, newVerts: [...r.newVerts] }; break;
        }
        case 'extrude_edges': {
          if (!p.edges?.length) throw new Error('extrude_edges needs edges');
          const r = m.extrudeEdges(p.edges); m.translateVerts(r.verts, p.offset || [0, 1, 0]); m.continueUVs(r);
          extra = { newVerts: [...r.verts], newFaces: r.faces }; break;
        }
        case 'inset': extra = { newVerts: [...m.insetFaces(faces, p.amount ?? 0.2)] }; break;
        case 'delete_faces': m.deleteFaces(faces); break;
        case 'delete_verts': m.deleteVerts(verts); break;
        case 'subdivide': m.subdivideFaces(faces.size ? faces : null); break;
        case 'flip': m.flipFaces(faces.size ? faces : new Set(m.faces.keys())); break;
        case 'recalc_normals': m.recalcNormalsOutside(); break;
        case 'merge_by_distance': extra = { removed: m.mergeByDistance(p.distance ?? 0.0001, verts.size ? verts : null) }; break;
        case 'fill': extra = { face: m.fillFromVerts([...(p.verts || [])]) }; break;
        case 'merge': m.mergeVerts(verts); break;
        case 'translate': m.translateVerts(verts, p.offset || [0, 0, 0]); break;
        case 'merge_faces': { const r = m.dissolveFaces(faces, { force: !!p.force, maxAngle: p.max_angle ?? 5 }); if (!r.merged) throw new Error(`Faces could not be merged (${r.nonPlanar} region(s) not flat, ${r.skipped} with holes/pinched outline). Faces must be connected, roughly coplanar (max_angle, default 5°) with one outline; pass force:true to merge non-flat faces.`); extra = { merged: r.merged, skipped: r.skipped, nonPlanar: r.nonPlanar, newFaces: [...r.faces] }; break; }
        case 'triangulate': extra = { faces: m.triangulateFaces(faces.size ? faces : null).size }; break;
        case 'slice': {
          if (!p.point || !p.normal) throw new Error('slice needs point and normal');
          o.updateMatrixWorld();
          const n = new THREE.Vector3().fromArray(p.normal).applyMatrix3(new THREE.Matrix3().setFromMatrix4(o.matrixWorld).transpose());
          const r = m.slicePlane(n.toArray(), n.dot(new THREE.Vector3().fromArray(p.point).applyMatrix4(o.matrixWorld.clone().invert())), faces.size ? (fi) => faces.has(fi) : null);
          if (r.cut) remapFaceData(o, r.origin);
          extra = { cut: r.cut, newVerts: [...r.newVerts] }; break;
        }
        case 'separate': {
          const part = m.extractFaces(faces); m.deleteFaces(faces);
          const n = a.sm.addMesh(part, { name: o.name + '_part', mats: structuredClone(o.userData.vf.mats), props: o.userData.vf.props });
          n.position.copy(o.position); n.quaternion.copy(o.quaternion); n.scale.copy(o.scale);
          extra = { newObject: n.name }; break;
        }
        default: throw new Error('Unknown op ' + p.op);
      }
      a.sm.updateGeometry(o);
      a.commit('Mesh ' + p.op);
      return { ...objInfo(o), ...extra };
    } });
  R({ name: 'find_faces', description: 'Find faces of an object by facing direction (world normal) and/or position. Returns face indices with centers & normals. e.g. normal:[0,1,0] for top faces.', params: { object: 'string', normal: '[x,y,z]?', tolerance_deg: 'number? (default 10)', above_y: 'number?', below_y: 'number?' },
    run: (a, p) => {
      const o = need(a, p.object); o.updateMatrixWorld();
      const m = o.userData.vf.editMesh;
      const nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
      const want = p.normal ? new THREE.Vector3().fromArray(p.normal).normalize() : null;
      const cosT = Math.cos(rad(p.tolerance_deg ?? 10));
      const out = [];
      m.faces.forEach((_, i) => {
        const n = m.faceNormal(i).applyMatrix3(nm).normalize();
        const c = m.faceCenter(i).applyMatrix4(o.matrixWorld);
        if (want && n.dot(want) < cosT) return;
        if (p.above_y != null && c.y < p.above_y) return;
        if (p.below_y != null && c.y > p.below_y) return;
        out.push({ face: i, center: c.toArray().map(r6), normal: n.toArray().map(r6) });
      });
      return out.slice(0, 2000);
    } });

  // ----- spatial queries -----
  R({ name: 'raycast', description: 'Cast a ray (world space). Returns first hit: object, point, normal, face, distance.', params: { origin: '[x,y,z]', direction: '[x,y,z]', ignore: 'string[]?' },
    run: (a, p) => raycast(a, p.origin, p.direction, p.ignore) });
  R({ name: 'raycast_down', description: 'Drop a ray straight down at (x, z) from high above; returns surface height y and hit object.', params: { x: 'number', z: 'number', from_y: 'number? (default 1000)', ignore: 'string[]?' },
    run: (a, p) => raycast(a, [p.x, p.from_y ?? 1000, p.z], [0, -1, 0], p.ignore) });

  // ----- camera & images -----
  R({ name: 'get_camera', description: 'Camera position, yaw/pitch (deg), forward vector, fly speed.', run: (a) => a.viewport.fly.getPose() });
  R({ name: 'set_camera', description: 'Place the camera: position + target (look-at), or yaw/pitch in degrees. speed sets fly speed.', params: { position: '[x,y,z]?', target: '[x,y,z]?', yaw: 'number?', pitch: 'number?', speed: 'number?' },
    run: (a, p) => {
      const f = a.viewport.fly;
      if (p.position) a.viewport.camera.position.fromArray(p.position);
      if (p.target) f.lookAt(p.target);
      else if (p.yaw != null || p.pitch != null) f.setPose(a.viewport.camera.position.toArray(), p.yaw ?? deg(f.yaw), p.pitch ?? deg(f.pitch));
      if (p.speed) f.speed = p.speed;
      a.viewport.requestRender();
      return f.getPose();
    } });
  R({ name: 'frame', description: 'Frame objects (or the selection / whole scene) in view.', params: { objects: 'string[]?' },
    run: (a, p) => {
      const box = new THREE.Box3();
      const os = p.objects?.length ? p.objects.map((r) => need(a, r)) : (a.sm.selection.length ? a.sm.selection : a.sm.objects);
      os.forEach((o) => box.expandByObject(o));
      a.viewport.fly.frame(box, false);
      a.viewport.requestRender();
      return a.viewport.fly.getPose();
    } });
  R({ name: 'render_view', description: 'Render the viewport to a PNG (base64). Optional camera position+target, hide_except (only these objects visible), width/height. Camera and visibility are restored afterwards.',
    params: { position: '[x,y,z]?', target: '[x,y,z]?', hide_except: 'string[]?', width: 'number?', height: 'number?', show_grid: 'bool?', hide_overlays: 'bool?', brightness: 'number? 1 = as in the app, 1.5 = lighter' },
    run: (a, p) => renderView(a, p) });

  // ----- files -----
  R({ name: 'export', description: `Export (always triangulated + optimised: weld, remove degenerate/duplicate faces, vertex-cache order). format: ${Object.keys(EXPORT_FORMATS).join('|')}. up_axis Y|Z (OBJ/STL/PLY). origin: world point mapped to 0,0,0. preset: ${Object.keys(EXPORT_PRESETS).join('|')} (roblox = studs, Y up, .glb or .obj, meshes split at 20,000 triangles, textures at most 1024 px; everything goes in a new folder <dir>/<name>/); other parameters override it. own_folder false writes straight to path. Only the model file is written: textures true also writes the textures as separate files (.obj: in <name>_textures, each picture once; roblox: SurfaceAppearance PNGs per material in <name>/textures, also with surface_maps true), flip_normal_green inverts the normal maps of those PNGs. max_texture_size caps textures (px; roblox default 1024, 512 makes much smaller files). jpeg_textures stores opaque textures as JPEG (roblox default on). glb/gltf always store each distinct image once; the roblox preset also bakes material tints into the colour textures (Roblox ignores the tint otherwise) and warns when the .glb is over Roblox\'s 20 MB upload limit.`,
    params: { path: 'string', format: 'string?', objects: 'string[]?', selected_only: 'bool?', up_axis: 'string?', apply_transforms: 'bool?', origin: '[x,y,z]?', weld_distance: 'number?', scale: 'number?', preset: 'string?', split_tris: 'number?', surface_maps: 'bool?', textures: 'bool? also write textures as separate picture files (default false; .glb has them inside anyway)', flip_normal_green: 'bool?', own_folder: 'bool?', max_texture_size: 'number?', jpeg_textures: 'bool?', groups: 'string? center|bottom (glb/gltf): collections become groups with their own centre point there' },
    run: async (a, p) => {
      let format = p.format || (p.preset && !/\.(glb|obj|gltf|stl|ply)$/i.test(p.path) ? null : p.path.split('.').pop().toLowerCase());
      let opts = { objects: p.objects, selectedOnly: p.selected_only };
      if (p.preset) { const r = presetOptions(p.preset, format); format = r.format; opts = { ...r.opts, ...opts }; }
      if (p.split_tris != null) opts.splitTris = p.split_tris;
      // from here no loose picture files unless asked for: agents export often and can't tidy up hundreds of them
      opts.surfaceMaps = p.surface_maps ?? (p.textures && !!p.preset); opts.looseTextures = !!p.textures;
      if (p.flip_normal_green != null) opts.flipNormalGreen = p.flip_normal_green;
      if (p.own_folder != null) opts.ownFolder = p.own_folder;
      if (p.max_texture_size != null) opts.maxTextureSize = p.max_texture_size;
      if (p.groups) { if (!['center', 'bottom'].includes(p.groups)) throw new Error('groups: center | bottom'); if (!/^gl/.test(format)) throw new Error('groups needs glb or gltf'); opts.groups = p.groups; }
      if (p.jpeg_textures != null) opts.jpeg = p.jpeg_textures;
      if (p.up_axis) opts.upAxis = p.up_axis;
      if (p.apply_transforms != null) opts.applyTransforms = p.apply_transforms;
      if (p.origin) opts.origin = p.origin;
      if (p.weld_distance != null) opts.weldDistance = p.weld_distance;
      if (p.scale) opts.scale = p.scale;
      const r = await a.exportTo(p.path, format, opts);
      return r;
    } });
  R({ name: 'import', description: 'Import obj/glb/gltf/fbx/stl/ply, GTA model XML (.ydr/.yft/.ydd .xml), GTA collision (.ybn.xml) or a map (.ymap.xml: models are read from the linked GTA V; occluders come in as see-through reference objects). up_axis: source up axis for OBJ-type files. world_coords:true keeps/uses GTA world placement (gta_position [X,Y,Z] GTA + heading put the origin there; blank keeps the file coordinates); false drops it where the camera aims. Without world_coords files keep their own coordinates.',
    params: { path: 'string', up_axis: 'string?', scale: 'number?', world_coords: 'bool?', gta_position: '[X,Y,Z]?', heading: 'number?', radius: 'number? (ymap)', max: 'number? (ymap)' },
    run: async (a, p) => {
      if (p.world_coords == null && p.gta_position == null && !/\.ymap\.xml$/i.test(p.path)) return (await a.importPath(p.path, { upAxis: p.up_axis || 'Y', scale: p.scale })).map((o) => objInfo(o));
      const objs = await a.importWithOptions({ source: 'file', path: p.path, worldCoords: p.world_coords ?? true, gtaPos: p.gta_position || null, heading: p.heading || 0, upAxis: p.up_axis || 'auto', scale: p.scale || 1, ymap: { around: p.radius ? 'camera' : 'all', radius: p.radius || 0, max: p.max || 150, hires: false } });
      return (objs || []).map((o) => objInfo(o));
    } });
  R({ name: 'save_project', description: 'Save .vforge project (path optional if already saved).', params: { path: 'string?' }, run: async (a, p) => ({ path: await a.saveProject(false, p.path || a.filePath || null) }) });
  R({ name: 'open_project', description: 'Open a .vforge project.', params: { path: 'string' }, run: async (a, p) => ({ path: await a.openProject(p.path) }) });
  R({ name: 'new_scene', description: 'Clear the scene (no save prompt).', params: { with_cube: 'bool?' }, run: (a, p) => { a.newScene(!!p.with_cube); return { ok: true }; } });

  // ----- app state -----
  R({ name: 'undo', description: 'Undo last change.', run: (a) => { a.undo(); return { ok: true }; } });
  R({ name: 'redo', description: 'Redo.', run: (a) => { a.redo(); return { ok: true }; } });
  R({ name: 'get_settings', description: 'All app settings.', run: (a) => a.settings.all() });
  R({ name: 'set_setting', description: 'Change a setting, e.g. fivemMode=true, flySpeed, exportUpAxis, gridSize.', params: { key: 'string', value: 'any' },
    run: (a, p) => { if (!(p.key in a.settings.defaults())) throw new Error('Unknown setting ' + p.key); a.settings.set(p.key, p.value); return a.settings.all(); } });
  R({ name: 'set_mode', description: 'object | edit (edit mode on the given/active object).', params: { mode: 'string', object: 'string?' },
    run: (a, p) => { if (p.object) a.sm.select([need(a, p.object)]); a.setMode(p.mode); return { mode: a.mode }; } });
}

function raycast(a, origin, direction, ignore = []) {
  const rc = new THREE.Raycaster(new THREE.Vector3().fromArray(origin), new THREE.Vector3().fromArray(direction).normalize());
  const ign = new Set((ignore || []).map((r) => a.sm.resolve(r)).filter(Boolean));
  const hit = rc.intersectObjects(a.sm.objects.filter((o) => o.visible && !ign.has(o)), false)[0];
  if (!hit) return { hit: false };
  const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : null;
  return { hit: true, object: hit.object.name, point: hit.point.toArray().map(r6), y: r6(hit.point.y), distance: r6(hit.distance), normal: n?.toArray().map(r6), face: hit.object.geometry.userData.triFace?.[hit.faceIndex] };
}

function renderView(a, p) {
  const vp = a.viewport;
  const f = vp.fly;
  const exposure = vp.renderer.toneMappingExposure;
  const saved = { pos: vp.camera.position.clone(), yaw: f.yaw, pitch: f.pitch, vis: a.sm.objects.map((o) => [o, o.userData.vf.selfVisible !== false]), grid: vp.grid.visible, gizmo: vp.gizmoHelper.visible, overlays: vp.overlays.visible };
  try {
    if (p.position) vp.camera.position.fromArray(p.position);
    if (p.target) f.lookAt(p.target);
    if (p.hide_except?.length) {
      const keep = new Set(p.hide_except.map((r) => need(a, r)));
      a.sm.objects.forEach((o) => (o.visible = keep.has(o)));
    }
    if (p.show_grid != null) vp.grid.visible = !!p.show_grid;
    if (p.hide_overlays) { vp.gizmoHelper.visible = false; vp.overlays.visible = false; }
    vp.camera.updateMatrixWorld();
    if (p.brightness > 0) vp.renderer.toneMappingExposure = Math.min(10, p.brightness);
    const url = vp.screenshot({ width: p.width, height: p.height });
    return { mimeType: 'image/png', base64: url.split(',')[1] };
  } finally {
    vp.renderer.toneMappingExposure = exposure;
    vp.camera.position.copy(saved.pos);
    f.yaw = saved.yaw; f.pitch = saved.pitch; f._apply();
    saved.vis.forEach(([o, v]) => (o.visible = v));
    vp.grid.visible = saved.grid; vp.gizmoHelper.visible = saved.gizmo; vp.overlays.visible = saved.overlays;
    vp.requestRender();
  }
}
