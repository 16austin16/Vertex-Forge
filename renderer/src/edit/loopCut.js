// Loop cut (Ctrl+R): point at an edge, click, slide the new line, click again.
// Follows four-sided faces like Blender; where that would stop early (triangles, many-sided faces) it makes a straight
// cut right round everything connected instead. P switches.
import * as THREE from 'three';

export function startLoopCut(app) {
  const ed = app.edit;
  ed.cancelModal();
  const vp = app.viewport, dom = vp.dom, snapper = app.snap, obj = ed.obj;
  obj.updateMatrixWorld();
  const mw = obj.matrixWorld.clone();
  const world = (v) => new THREE.Vector3().fromArray(ed.mesh.positions[v]).applyMatrix4(mw);
  vp.gizmo.detach();
  const geo = new THREE.BufferGeometry();
  const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xffe14d, depthTest: false, transparent: true }));
  line.renderOrder = 10; line.raycast = () => {}; line.frustumCulled = false;
  vp.overlays.add(line);
  const cursor = dom.style.cursor;
  dom.style.cursor = 'crosshair';

  let ring = null, picked = null /* [a, b] oriented along the ring */, sliding = false, ts = null, t = 0.5, typed = '';
  let mouse = { ...snapper.mouse }, straight = null /* null = automatic */, plane = null;
  const pickStatus = 'Loop cut: point at an edge and click, then slide.  Esc/right-click = cancel';

  const ray = () => {
    const r = dom.getBoundingClientRect();
    vp.raycaster.setFromCamera(new THREE.Vector2(mouse.x / r.width * 2 - 1, 1 - mouse.y / r.height * 2), vp.camera);
    return vp.raycaster;
  };
  /** A ring that stops at a face it can't cross (not four-sided) is replaced by a straight cut all the way round. */
  const interrupted = (r) => {
    if (!r) return true;
    if (r.closed) return false;
    const inRing = new Set(r.faces);
    return [r.edges[0], r.edges.at(-1)].some(([a, b]) => ed.mesh.faces.some((f, fi) => !inRing.has(fi) && f.some((v, i) => { const w = f[(i + 1) % f.length]; return (v === a && w === b) || (v === b && w === a); })));
  };
  let autoStraight = false;
  const useStraight = () => straight ?? autoStraight;
  const makePlane = () => {
    const A = world(picked[0]), B = world(picked[1]), nW = B.clone().sub(A);
    if (nW.lengthSq() < 1e-12) return null;
    nW.normalize();
    const n = nW.applyMatrix3(new THREE.Matrix3().setFromMatrix4(mw).transpose());
    const p = A.lerp(B, t).applyMatrix4(mw.clone().invert());
    const N = n.toArray(), d = n.dot(p);
    return { n: N, d, ...ed.mesh.planeLoop(N, d, picked[0], picked[1]) };
  };
  const draw = () => {
    plane = picked && useStraight() ? makePlane() : null;
    if (plane) {
      const pos = [];
      for (const s of plane.segments) for (const p of s) pos.push(...new THREE.Vector3().fromArray(p).applyMatrix4(mw).toArray());
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      line.visible = true;
      vp.requestRender();
      return;
    }
    if (!ring) { line.visible = false; vp.requestRender(); return; }
    const P = ring.edges.map(([a, b], i) => world(a).lerp(world(b), ts ? ts[i] : t));
    const pos = [];
    for (let i = 0; i + 1 < P.length; i++) pos.push(...P[i].toArray(), ...P[i + 1].toArray());
    if (ring.closed) pos.push(...P.at(-1).toArray(), ...P[0].toArray());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    line.visible = true;
    vp.requestRender();
  };
  /** Edge of the face under the mouse that is nearest to it. */
  const hover = () => {
    ring = null; picked = null;
    const h = ray().intersectObject(obj, false)[0];
    const fi = h ? obj.geometry.userData.triFace[h.faceIndex] : -1;
    if (fi >= 0) {
      const f = ed.mesh.faces[fi], A = new THREE.Vector2(), B = new THREE.Vector2();
      let best = Infinity;
      f.forEach((a, i) => {
        const b = f[(i + 1) % f.length];
        // distance in the face's plane, so edges behind the camera work too
        const p = world(a), q = world(b), l = new THREE.Line3(p, q);
        const c = l.closestPointToPoint(h.point, true, new THREE.Vector3());
        vp.toScreen(c, A); vp.toScreen(h.point, B);
        const d = A.distanceTo(B);
        if (d < best) { best = d; picked = [a, b]; }
      });
      ring = ed.mesh.edgeRing(picked[0], picked[1]);
      autoStraight = interrupted(ring);
      t = 0.5;
    }
    ts = null;
    draw();
    app.status(fi < 0 ? pickStatus : `${useStraight() ? `Straight cut all the way round (${plane?.faces.size || 0} faces)` : `Loop cut through ${ring?.faces.length || 0} four-sided faces`}: click to choose this edge, then slide.  P = switch to ${useStraight() ? 'four-sided faces only' : 'a straight cut'}, Esc/right-click = cancel`);
  };
  // a straight cut may start at an existing corner, to carry on a line that stops there
  const clamp = (x) => (useStraight() ? Math.min(1, Math.max(0, x)) : Math.min(0.999, Math.max(0.001, x)));
  const slide = () => {
    const A = world(picked[0]), B = world(picked[1]), e = B.clone().sub(A), L = e.length() || 1, dir = e.clone().divideScalar(L);
    ts = null;
    const num = parseFloat(typed);
    let note = '';
    if (typed && Number.isFinite(num)) { t = clamp(num / L); snapper.mark.style.display = 'none'; }
    else {
      const r = ray().ray, w = A.clone().sub(r.origin), b = dir.dot(r.direction), den = 1 - b * b;
      if (den > 1e-6) t = clamp((b * r.direction.dot(w) - dir.dot(w)) / den / L);
      const hit = snapper.target();
      if (hit) {
        // the line stops level with the target, whether or not the edge itself touches it
        t = clamp(snapper._slide(A, dir, hit) / L);
        if (app.settings.get('snapEach') && ring && !useStraight()) ts = ring.edges.map(([a, c]) => { const p = world(a), q = world(c).sub(p), l = q.length() || 1; return clamp(snapper._slide(p, q.divideScalar(l), hit) / l); });
        note = `  [${hit.kind}]`;
      } else if (snapper.on && snapper.mode === 'grid') { const g = app.settings.get('gridSize'); t = clamp(Math.round(t * L / g) * g / L); }
    }
    if (useStraight() && !typed) { if (t * L < 0.02) t = 0; else if ((1 - t) * L < 0.02) t = 1; }
    draw();
    app.status(`${useStraight() ? `Straight cut (${plane?.faces.size || 0} faces)` : 'Loop cut'}: ${typed ? `[${typed}]` : (t * L).toFixed(3)} m from one end, ${((1 - t) * L).toFixed(3)} m from the other${note}   click/Enter = cut, right-click = middle, type a distance, F = measure from the other end, P = straight / four-sided, Ctrl = flip snapping, Esc = cancel`);
  };
  const begin = () => {
    sliding = true;
    // the mouse is nearest to this edge: use it, oriented as in the ring
    if (ring) { const i = ring.edges.findIndex(([a, b]) => (a === picked[0] && b === picked[1]) || (a === picked[1] && b === picked[0]));
    picked = ring.edges[Math.max(0, i)]; }
    const center = world(picked[0]).lerp(world(picked[1]), 0.5);
    snapper.begin({ src: [center], objects: app.sm.objects.filter((o) => o.visible), editObj: obj, movingVerts: new Set(), start: center });
    slide();
  };
  const finish = (ok) => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('keydown', onKey, true);
    ed.modal = null;
    vp.overlays.remove(line); geo.dispose(); line.material.dispose();
    dom.style.cursor = cursor;
    snapper.ctrl = false; snapper.end();
    app.status('');
    if (ok && useStraight() && plane?.faces.size) ed.applyLoopCut(null, null, plane);
    else if (ok && useStraight()) { app.toast('Nothing to cut there: that line is already an edge', 'warn'); if (ed.obj) ed.updatePivot(); }
    else if (ok && ring && !useStraight()) ed.applyLoopCut(ring, ts || ring.edges.map(() => t));
    else if (ed.obj) ed.updatePivot();
    vp.requestRender();
  };
  const onMove = (e) => {
    if (vp.fly.looking || vp.fly.orbiting) return;
    const r = dom.getBoundingClientRect();
    mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
    snapper.ctrl = e.ctrlKey;
    if (sliding) slide(); else hover();
  };
  const onDown = (e) => {
    if (e.button === 1 || e.altKey || (e.target instanceof Element && e.target !== dom && e.target !== document.body && e.target !== document.documentElement)) return; // look / orbit / UI keep working
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.button === 2) {
      if (!sliding) { finish(false); return; }
      t = 0.5; ts = null; typed = ''; draw(); finish(true);
      return;
    }
    if (sliding) { finish(true); return; }
    hover();
    if (useStraight() ? plane?.faces.size : ring) begin();
  };
  const onKey = (e) => {
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.code === 'Escape') { stop(); finish(false); return; }
    if (e.code === 'Enter' || e.code === 'NumpadEnter') { stop(); if (sliding) finish(true); else if (useStraight() ? plane?.faces.size : ring) begin(); return; }
    if (e.ctrlKey && e.code === 'KeyR') { stop(); finish(false); return; }
    if (e.code === 'KeyP' && !e.ctrlKey) { stop(); if (ring) straight = !useStraight(); else app.toast('No four-sided faces here: only a straight cut is possible', 'warn'); if (sliding) slide(); else hover(); return; }
    if (!sliding || e.ctrlKey || e.altKey) return;
    if (/^(Digit|Numpad)\d$/.test(e.code)) { stop(); typed += e.code.slice(-1); slide(); }
    else if (e.code === 'Period' || e.code === 'NumpadDecimal') { stop(); if (!typed.includes('.')) typed += '.'; slide(); }
    else if (e.code === 'Backspace') { stop(); typed = typed.slice(0, -1); slide(); }
    else if (e.code === 'KeyF') { stop(); if (ring) ring.edges = ring.edges.map(([a, b]) => [b, a]); picked = [picked[1], picked[0]]; slide(); }
  };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  ed.modal = { finish, loop: true };
  app.events.emit('editSelection');
  hover();
}
