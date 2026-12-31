// check_views: looks at the model from many sides and reports slits you can look through, back faces, and materials or
// objects that should not be visible. Drawn on the graphics card: each pixel says which object, material and side is seen.
import * as THREE from 'three';
import { layerOf } from './analysis.js';

const r5 = (x) => Math.round(x * 1e5) / 1e5, pt = (p) => p.map(r5);
const MAX_DIRS = 60;

function directions(want) {
  if (Array.isArray(want)) {
    if (!want.length || want.length > MAX_DIRS) throw new Error(`directions: 1 to ${MAX_DIRS}`);
    return want.map((d) => { if (!Array.isArray(d) || d.length !== 3 || !(Math.hypot(...d) > 0)) throw new Error('directions: [[x,y,z], …], from the model to the camera'); return new THREE.Vector3(...d).normalize(); });
  }
  const out = [];
  for (let x = -1; x < 2; x++) for (let y = -1; y < 2; y++) for (let z = -1; z < 2; z++) if (x || y || z) out.push(new THREE.Vector3(x, y, z).normalize());
  if (!want || want === 'all') return out;
  if (want === 'above') return out.filter((d) => d.y >= -0.01);
  if (want === 'around') return out.filter((d) => Math.abs(d.y) < 0.01);
  throw new Error('directions: all | above | around | [[x,y,z], …]');
}

const VERT = 'varying float vZ; void main() { vec4 p = modelViewMatrix * vec4(position, 1.0); vZ = -p.z; gl_Position = projectionMatrix * p; }';
const FRAG = 'uniform float id; varying float vZ; void main() { gl_FragColor = vec4(id, gl_FrontFacing ? 1.0 : 0.0, vZ, 1.0); }';

export function checkViews(app, p) {
  const t0 = performance.now(), sm = app.sm, need = (r) => { const o = sm.resolve(r); if (!o) throw new Error('Object not found: ' + r); return o; };
  const objs = p.objects?.length ? p.objects.map(need) : sm.objects.filter((o) => o.visible && o.userData.vf.kind !== 'light' && layerOf(o) === 'render' && !o.userData.vf.props.lines && o.userData.vf.editMesh?.faces.length);
  if (!objs.length) throw new Error('Nothing to look at');
  const dirs = directions(p.directions), minPx = 3, list = p.max_results ?? 20, max = p.max_hole ?? 0.05;
  const hide = new Set((p.hidden || []).map((s) => String(s).toLowerCase())), used = new Set();
  const isHidden = (o, mat) => [o.name, mat.name].some((n) => { const k = String(n || '').toLowerCase(); if (hide.has(k)) used.add(k); return hide.has(k); });

  // one drawing material for each object and slot
  const scene = new THREE.Scene(), ids = [null], made = [], box = new THREE.Box3();
  for (const o of objs) {
    o.updateMatrixWorld();
    const mats = o.userData.vf.mats.map((mat) => {
      const glass = (mat.opacity ?? 1) < 0.95;
      const e = { o, mat, glass, twoSided: !!mat.doubleSided, hidden: isHidden(o, mat) };
      const m = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide, uniforms: { id: { value: ids.length } }, visible: !(glass && p.through_glass) });
      ids.push(e); made.push(m);
      return m;
    });
    const x = new THREE.Mesh(o.geometry, o.geometry.groups.length ? mats : mats[0]);
    x.matrixAutoUpdate = false; x.matrix.copy(o.matrixWorld); x.frustumCulled = false;
    scene.add(x);
    box.expandByObject(o);
  }
  const miss = [...hide].filter((k) => !used.has(k));
  if (miss.length) throw new Error(`hidden: no object or material called ${miss.join(', ')}. Materials: ${[...new Set(ids.slice(1).map((e) => e.mat.name))].slice(0, 40).join(', ')}`);

  const center = box.getCenter(new THREE.Vector3()), R = box.getSize(new THREE.Vector3()).length() / 2 || 1, S = Math.round(Math.max(256, Math.min(2048, p.detail ? 2 * R / p.detail : 1536)));
  const px = 2 * R * 1.02 / S, cam = new THREE.OrthographicCamera(-R * 1.02, R * 1.02, R * 1.02, -R * 1.02, 0, 4 * R);
  const gl = app.viewport.renderer, target = new THREE.WebGLRenderTarget(S, S, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }), buf = new Float32Array(S * S * 4);
  const stack = new Int32Array(S * S), seen = new Uint8Array(S * S), kind = new Int32Array(S * S); // kind: 0 fine, 1 background, 2 id + 2 back face, 2 id + 3 must not show
  const found = [], old = { t: gl.getRenderTarget(), c: gl.getClearColor(new THREE.Color()), a: gl.getClearAlpha(), tone: gl.toneMapping, auto: gl.autoClear };
  try {
    gl.toneMapping = THREE.NoToneMapping; gl.autoClear = true;
    for (const d of dirs) {
      cam.position.copy(center).addScaledVector(d, 2 * R);
      cam.up.set(0, Math.abs(d.y) > 0.99 ? 0 : 1, Math.abs(d.y) > 0.99 ? -1 : 0);
      cam.lookAt(center); cam.updateMatrixWorld();
      gl.setRenderTarget(target); gl.setClearColor(0x000000, 0); gl.render(scene, cam);
      gl.readRenderTargetPixels(target, 0, 0, S, S, buf);
      kind.fill(0); seen.fill(0);
      for (let i = 0; i < S * S; i++) {
        if (buf[4 * i + 3] === 0) { kind[i] = 1; continue; }
        const id = Math.round(buf[4 * i]), e = ids[id];
        if (e?.hidden) kind[i] = 2 * id + 3; else if (e && buf[4 * i + 1] < 0.5 && !e.twoSided) kind[i] = 2 * id + 2;
      }
      // pieces of the same kind that hang together
      for (let i0 = 0; i0 < S * S; i0++) {
        if (!kind[i0] || seen[i0]) continue;
        const k = kind[i0], isHid = k > 1 && (k & 1);
        const ref = isHid ? (k - 3) / 2 : (k - 2) / 2;
        let n = 0, edge = false, sx = 0, sy = 0, x0 = S, x1 = 0, y0 = S, y1 = 0, z = 0, zn = 0, rim = new Map();
        let top = 0;
        stack[top++] = i0; seen[i0] = 1;
        while (top) {
          const i = stack[--top], x = i % S, y = (i / S) | 0;
          n++; sx += x; sy += y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
          if (k > 1) { z += buf[4 * i + 2]; zn++; }
          if (x === 0 || y === 0 || x === S - 1 || y === S - 1) edge = true;
          for (let side = 0; side < 4; side++) {
            const j = side === 0 ? (x > 0 ? i - 1 : -1) : side === 1 ? (x < S - 1 ? i + 1 : -1) : side === 2 ? (y > 0 ? i - S : -1) : (y < S - 1 ? i + S : -1);
            if (j < 0) continue;
            if (kind[j] === k) { if (!seen[j]) { seen[j] = 1; stack[top++] = j; } } else if (k === 1 && buf[4 * j + 3] !== 0) { z += buf[4 * j + 2]; zn++; const a = Math.round(buf[4 * j]); rim.set(a, (rim.get(a) || 0) + 1); }
          }
        }
        if (n < minPx || (k === 1 && edge)) continue; // the open space around the model
        const w = (x1 - x0 + 1) * px, h = (y1 - y0 + 1) * px, narrow = Math.min(w, h, n / Math.max(x1 - x0 + 1, y1 - y0 + 1) * px);
        if (k === 1 && narrow > max) continue;
        const u = ((sx / n + 0.5) / S * 2 - 1) * R * 1.02, v = ((sy / n + 0.5) / S * 2 - 1) * R * 1.02, at = new THREE.Vector3(u, v, -(zn ? z / zn : 2 * R)).applyMatrix4(cam.matrixWorld);
        const e = k > 1 ? ids[ref] : null;
        found.push({ type: k === 1 ? 'hole' : isHid ? 'hidden' : 'back', e, at, d, n, w, h, narrow, rim: k === 1 ? [...rim].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([a]) => ids[a]?.o.name) : null });
      }
    }
  } finally {
    gl.setRenderTarget(old.t); gl.setClearColor(old.c, old.a); gl.toneMapping = old.tone; gl.autoClear = old.auto;
    target.dispose(); made.forEach((m) => m.dispose()); app.viewport.requestRender();
  }

  // the same place seen from several sides is one finding
  found.sort((a, b) => b.n - a.n);
  const places = [];
  for (const f of found) {
    const near = Math.max(0.02, 4 * px, (f.w + f.h) / 4), q = places.find((x) => x.type === f.type && x.e === f.e && x.at.distanceTo(f.at) < Math.max(near, (x.w + x.h) / 4));
    if (q) q.views++; else places.push({ ...f, views: 1 });
  }
  const show = (type, extra) => { const l = places.filter((x) => x.type === type); return l.length ? { [type === 'hole' ? 'see_through' : type === 'back' ? 'back_faces' : 'hidden_showing']: { count: l.length, worst: l.slice(0, list).map((x) => ({ ...extra(x), at: pt(x.at.toArray()), size: [r5(x.w), r5(x.h)], from_views: x.views, look_from: pt(x.at.clone().addScaledVector(x.d, Math.max(0.3, 3 * Math.max(x.w, x.h))).toArray()) })) } } : {}; };
  return { ok: !places.length, checked: objs.length, directions: dirs.length, pixel: r5(px),
    ...show('hole', (x) => ({ between: [...new Set(x.rim.filter(Boolean))], width: r5(x.narrow) })), ...show('back', (x) => ({ object: x.e.o.name, material: x.e.mat.name })), ...show('hidden', (x) => ({ object: x.e.o.name, material: x.e.mat.name })),
    time_ms: Math.round(performance.now() - t0) };
}

export function registerSeeThroughCommand(app) {
  app.commands.register({
    name: 'check_views',
    description: 'Looks at the model from 26 sides and reports, with positions, what should not be seen (only looks): see_through (slits and holes where the background shows inside the model\'s outline, up to max_hole wide; real openings show up too, so read the position), back_faces (the inside of a one-sided surface, invisible in the game) and hidden_showing (objects or materials listed in hidden, such as an inner layer, that show through the paint). Each finding gives a camera point look_from for render_view. detail = size of one pixel in metres: smaller finds thinner slits; look at fewer objects at once for very fine ones. Clear glass counts as closed unless through_glass is true.',
    params: { objects: 'string[]? (default: all visible)', hidden: 'string[]? names of objects or materials that must not be visible', directions: 'any? all (default) | above | around | [[x,y,z], …] from the model to the camera', max_hole: 'number? metres (default 0.05)', detail: 'number? metres per pixel', through_glass: 'bool?', max_results: 'number? per kind (default 20)' },
    run: (a, p) => checkViews(a, p),
  });
}
