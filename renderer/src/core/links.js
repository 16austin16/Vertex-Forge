// Linked objects: an object can follow another one. props.link = { to: id, m, c, s }: the owner's and the object's own
// world matrix, and three of the owner's world points, at the moment they last agreed. When the owner has moved since, the
// object is moved the same way, unless it was moved itself (selected together). Owners whose points did not move only got a
// new origin, so nothing follows.
import * as THREE from 'three';

const linkOf = (o) => o.userData.vf.props.link || null;
const near = (a, b, eps = 1e-9) => a.every((x, i) => Math.abs(x - b[i]) <= eps * Math.max(1, Math.abs(x)));

export class Links {
  constructor(app) {
    this.app = app;
    app.events.on('transform', () => this.sync());
  }

  owner(o) { const l = linkOf(o); return (l && this.app.sm.getById(l.to)) || null; }
  followers(o) { const id = o.userData.vf.id; return this.app.sm.objects.filter((x) => linkOf(x)?.to === id); }
  /** Everything that moves along with these objects (not the objects themselves). */
  allFollowers(objs) {
    const out = new Set(), todo = [...objs];
    while (todo.length) for (const f of this.followers(todo.pop())) if (!out.has(f) && !objs.includes(f)) { out.add(f); todo.push(f); }
    return [...out];
  }

  _state(o, owner) {
    owner.updateMatrixWorld(true); o.updateMatrixWorld(true);
    return { to: owner.userData.vf.id, m: owner.matrixWorld.toArray(), c: o.matrixWorld.toArray(), s: this._points(owner) };
  }

  _points(owner) {
    const P = owner.userData.vf.editMesh.positions, n = P.length;
    return (n ? [0, n >> 1, n - 1] : []).flatMap((i) => new THREE.Vector3().fromArray(P[i]).applyMatrix4(owner.matrixWorld).toArray());
  }

  /** What this object follows, and what that follows… */
  chain(o) { const out = []; for (let p = this.owner(o); p && !out.includes(p); p = this.owner(p)) out.push(p); return out; }
  /** Followers listed under these objects (same collection). */
  withFollowers(objs) { return this.allFollowers(objs).filter((f) => f.userData.vf.collection === this.owner(f)?.userData.vf.collection); }

  /** Does not commit. False when it would go round in a circle. */
  link(o, owner) {
    for (let p = owner, i = 0; p && i < 1000; p = this.owner(p), i++) if (p === o) return false;
    o.userData.vf.props.link = this._state(o, owner);
    return true;
  }

  linkSelected() {
    const a = this.app, owner = a.sm.active, objs = a.sm.selection.filter((o) => o !== owner);
    if (!owner || !objs.length) { a.toast('Select the objects, then the one they should follow last', 'warn'); return; }
    this.linkTo(objs, owner);
  }

  /** collect: also put them in the owner's collection, so they are listed under it. */
  linkTo(objs, owner, { collect = false } = {}) {
    const a = this.app;
    this.sync();
    if (collect) {
      const coll = owner.userData.vf.collection || null, go = objs.filter((o) => ![owner, ...this.chain(owner)].includes(o));
      a.sm.moveToCollection([...go, ...this.withFollowers(go)], coll);
    }
    const bad = objs.filter((o) => !this.link(o, owner));
    if (bad.length < objs.length) a.commit('Link');
    a.sm.emit('selection', a.sm.selection);
    a.events.emit('scene');
    if (bad.length) a.toast(`${owner.name} already follows ${bad.map((o) => o.name).join(', ')}: unlink it first`, 'warn', 6000);
    else a.toast(`${objs.length === 1 ? objs[0].name : objs.length + ' objects'} linked to ${owner.name}`, 'ok');
  }

  unlink(objs) {
    const a = this.app, linked = objs.filter(linkOf);
    if (!linked.length) { a.toast('Not linked to anything', 'warn'); return; }
    this.sync();
    for (const o of linked) delete o.userData.vf.props.link;
    a.commit('Unlink');
    a.sm.emit('selection', a.sm.selection);
    a.events.emit('scene');
    a.toast(linked.length === 1 ? `${linked[0].name} unlinked` : `${linked.length} objects unlinked`);
  }

  /** Move linked objects along with their owners. commit: also forget deleted owners and refresh what depends on position. */
  sync(commit = false) {
    const sm = this.app.sm, linked = sm.objects.filter(linkOf);
    if (!linked.length) return;
    const byId = new Map(sm.objects.map((o) => [o.userData.vf.id, o]));
    const done = new Set(), moved = [];
    const visit = (o) => {
      if (done.has(o)) return;
      done.add(o);
      const l = linkOf(o);
      if (!l) return;
      const owner = byId.get(l.to);
      if (!owner) { if (commit) delete o.userData.vf.props.link; return; }
      visit(owner); // a chain moves from the top
      const now = this._state(o, owner);
      if (l.m && near(now.m, l.m)) { if (!near(now.c, l.c) || !near(now.s, l.s || [], 1e-6)) o.userData.vf.props.link = now; return; }
      const still = l.s?.length === now.s.length && near(now.s, l.s, 1e-7);
      const self = !l.c || !near(now.c, l.c);
      const old = l.m && new THREE.Matrix4().fromArray(l.m);
      if (!still && !self && old && Math.abs(old.determinant()) > 1e-12) {
        const M = new THREE.Matrix4().fromArray(now.m).multiply(old.invert()).multiply(o.matrixWorld);
        const p = new THREE.Vector3(), q = new THREE.Quaternion(), k = new THREE.Vector3();
        M.decompose(p, q, k);
        o.position.copy(p); o.quaternion.copy(q);
        if (o.userData.vf.props.fivem?.type !== 'light') o.scale.copy(k);
        moved.push(o);
      }
      o.userData.vf.props.link = this._state(o, owner);
    };
    linked.forEach(visit);
    if (!moved.length) return;
    if (commit) sm.transformsCommitted(moved);
    this.app.lights?.queue();
    this.app.viewport.requestRender();
  }

  /** copies: Map(original → copy). Objects linked to a copied one are copied too, and follow the copy. */
  copied(copies) {
    const sm = this.app.sm, todo = [...copies.keys()], made = new Set(copies.values()); // copies still name the original's owner
    while (todo.length) for (const f of this.followers(todo.pop())) if (!copies.has(f) && !made.has(f)) { const c = sm.duplicate(f); made.add(c); copies.set(f, c); todo.push(f); }
    for (const [from, to] of copies) {
      const owner = this.owner(from), copy = owner && copies.get(owner);
      if (copy) {
        // both as they were: the next sync moves it the way its owner's copy was moved. A copy already moved keeps its place.
        to.updateMatrixWorld(true);
        const l = linkOf(from), own = near(to.matrixWorld.toArray(), l.c);
        to.userData.vf.props.link = own ? { ...structuredClone(l), to: copy.userData.vf.id } : this._state(to, copy);
      }
      const g = to.userData.vf.props.gtaLight, light = g && sm.getById(g.of), c = light && copies.get(light);
      if (c) to.userData.vf.props.gtaLight = { ...g, of: c.userData.vf.id };
    }
  }

  /** pasted: Map(id when copied → pasted object). Followers of a pasted object follow the paste, others keep their owner if it is still there. */
  pasted(pasted) {
    for (const o of pasted.values()) {
      const props = o.userData.vf.props, l = props.link, g = props.gtaLight;
      if (l) {
        const owner = pasted.get(l.to) || this.app.sm.getById(l.to);
        if (owner) props.link = this._state(o, owner); else delete props.link;
      }
      if (g && pasted.has(g.of)) props.gtaLight = { ...g, of: pasted.get(g.of).userData.vf.id };
    }
  }

  /** Objects that followed one of these now follow target (joined into it). */
  moveTo(target, removed) {
    const ids = new Set(removed.map((o) => o.userData.vf.id));
    for (const o of this.app.sm.objects) {
      const l = linkOf(o);
      if (!l || !ids.has(l.to)) continue;
      delete o.userData.vf.props.link;
      if (o !== target) this.link(o, target);
    }
  }
}

export function registerLinkCommands(app) {
  const need = (a, n) => { const o = a.sm.resolve(n); if (!o) throw new Error('Object not found: ' + n); return o; };
  app.commands.register({ name: 'link_objects', description: 'Link objects to another: they follow it when it moves, rotates or scales.', params: { objects: 'string[]', to: 'string' },
    run: (a, p) => {
      const owner = need(a, p.to), os = p.objects.map((n) => need(a, n)).filter((o) => o !== owner);
      a.links.sync();
      const bad = os.filter((o) => !a.links.link(o, owner));
      a.commit('Link'); a.sm.emit('selection', a.sm.selection); a.events.emit('scene');
      return { linked: os.filter((o) => !bad.includes(o)).map((o) => o.name), circular: bad.map((o) => o.name) };
    } });
  app.commands.register({ name: 'unlink_objects', description: 'Unlink objects, so they no longer follow another.', params: { objects: 'string[]' }, run: (a, p) => { a.links.unlink(p.objects.map((n) => need(a, n))); return { ok: true }; } });
  app.commands.register({ name: 'list_links', description: 'Linked objects and what they follow.', params: {}, run: (a) => a.sm.objects.filter((o) => a.links.owner(o)).map((o) => ({ object: o.name, follows: a.links.owner(o).name })) });
}

/** Object tab: what this object follows and what follows it. */
export function linkSection(app, o, { el, section, row, btn }) {
  const s = section('Links'), tip = (t, n) => { n.dataset.tip = t; return n; };
  const owner = app.links.owner(o), fl = app.links.followers(o), others = app.sm.selection.filter((x) => x !== o);
  const pick = (x) => tip('Select it.', btn(x.name, () => app.sm.select([x])));
  if (owner) s.append(row('Linked to', pick(owner)));
  if (fl.length) {
    s.append(row('Followed by', el('span', { class: 'vf-hint' }, `${fl.length} object${fl.length > 1 ? 's' : ''}`)));
    s.append(el('div', { class: 'vf-btns', style: 'max-height:120px;overflow:auto' }, ...fl.map(pick)));
  }
  if (!owner && !fl.length) s.append(el('div', { class: 'vf-hint' }, 'Not linked. Linked objects move with the one they follow.'));
  const b = [];
  if (others.length) b.push(tip('The selected objects follow the last one selected when it moves, rotates or scales.', btn(`Link to ${o.name}`, () => app.links.linkSelected())));
  else if (!owner) b.push(tip('Select the objects, then the one they should follow last.', btn('Link…', () => app.links.linkSelected())));
  if (app.sm.selection.some((x) => app.links.owner(x))) b.push(tip('Stop following.', btn('Unlink', () => app.links.unlink(app.sm.selection))));
  if (fl.length) b.push(tip('Objects that follow this one stay where they are when it moves.', btn('Unlink all', () => app.links.unlink(fl))));
  s.append(el('div', { class: 'vf-btns' }, ...b));
  return s;
}
