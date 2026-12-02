// Import a GTA V map placement file (CodeWalker .ymap.xml): every placed object's model is read from
// the linked game and put at its real world position, rotation and scale. Useful to rebuild the real
// surroundings around an MLO.
import * as THREE from 'three';
import { buildGtaModel } from './gtaXmlImport.js';
import { toApp, quatToApp, quatInvert, wxyzToThree } from '../fivem/coords.js';

export const isYmapXml = (p) => /\.ymap\.xml$/i.test(p);

const num = (el, tag, def = 0) => { const e = el && [...el.children].find((c) => c.tagName === tag); const v = e ? parseFloat(e.getAttribute('value') ?? e.textContent) : NaN; return Number.isFinite(v) ? v : def; };
const txt = (el, tag) => ([...(el?.children || [])].find((c) => c.tagName === tag)?.textContent || '').trim();

/** Parse entities: [{ type, name, position:[x,y,z] GTA, quat:[w,x,y,z] true rotation, scaleXY, scaleZ, lod }]. */
export function parseYmap(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Not valid XML');
  const root = doc.documentElement;
  if (root.tagName !== 'CMapData') throw new Error(`Not a ymap (root <${root.tagName}>)`);
  const ents = [...(root.getElementsByTagName('entities')[0]?.children || [])].filter((c) => c.tagName === 'Item');
  return {
    name: txt(root, 'name'),
    entities: ents.map((it) => {
      const child = (tag) => [...it.children].find((c) => c.tagName === tag);
      const pos = child('position'), rot = child('rotation');
      const g = (e, k) => parseFloat(e?.getAttribute(k)) || 0;
      // CEntityDef rotations are stored inverted
      const stored = [parseFloat(rot?.getAttribute('w') ?? 1), g(rot, 'x'), g(rot, 'y'), g(rot, 'z')];
      const isMlo = it.getAttribute('type') === 'CMloInstanceDef';
      return {
        type: it.getAttribute('type') || 'CEntityDef',
        name: txt(it, 'archetypeName').toLowerCase(),
        position: [g(pos, 'x'), g(pos, 'y'), g(pos, 'z')],
        quat: isMlo ? stored : quatInvert(stored), // CMloInstanceDef rotations are stored as-is
        scaleXY: num(it, 'scaleXY', 1), scaleZ: num(it, 'scaleZ', 1),
        lod: txt(it, 'lodLevel'),
      };
    }),
  };
}

/**
 * @param {object} opts { worldCoords=true, center:[x,y,z] GTA|null, radius (m, 0 = no limit), max=150,
 *                        hd=true (skip LOD copies), texsize=1024, progress }
 */
export async function importYmap(app, filePath, opts = {}) {
  const o = { worldCoords: true, center: null, radius: 0, max: 150, hd: true, texsize: 1024, ...opts };
  if (!app.gtaTextures?.toolOk) throw new Error('Link your GTA V folder first (Library → GTA V Textures → Link game folder)');
  const { entities, name } = parseYmap(await app.native.readFile(filePath, 'utf8'));
  let list = entities.filter((e) => e.type === 'CEntityDef' && e.name);
  const skippedMlo = entities.length - list.length;
  if (o.hd) list = list.filter((e) => !/_(LOD|SLOD)/i.test(e.lod));
  if (o.center && o.radius > 0) list = list.filter((e) => Math.hypot(e.position[0] - o.center[0], e.position[1] - o.center[1], e.position[2] - o.center[2]) <= o.radius);
  if (o.center) list.sort((a, b) => Math.hypot(a.position[0] - o.center[0], a.position[1] - o.center[1]) - Math.hypot(b.position[0] - o.center[0], b.position[1] - o.center[1]));
  const total = list.length;
  list = list.slice(0, Math.max(1, o.max));
  if (!list.length) throw new Error(`No objects to import${o.radius ? ` within ${o.radius} m` : ''} (${entities.length} placed in the file)`);

  // reference point when not using world coordinates
  const c = [0, 1, 2].map((k) => list.reduce((s, e) => s + e.position[k], 0) / list.length);
  const offset = new THREE.Vector3();
  if (!o.worldCoords) {
    const aim = app.library?.defaultDropPoint?.() || new THREE.Vector3();
    offset.copy(aim).sub(new THREE.Vector3().fromArray(toApp(c)));
  }

  const models = new Map(); // archetype -> Promise<built|null>
  const failed = new Map();
  const objs = [];
  let done = 0;
  for (const e of list) {
    if (!models.has(e.name)) {
      o.progress?.(`Loading ${e.name} (${done}/${list.length})…`);
      models.set(e.name, buildGtaModel(app, e.name, { texsize: o.texsize }).catch((err) => { failed.set(e.name, String(err.message || err)); return null; }));
    }
    const built = await models.get(e.name);
    done++;
    if (!built) continue;
    const obj = app.sm.addMesh(built.editMesh.clone(), { name: e.name, mats: structuredClone(built.mats) });
    obj.position.fromArray(toApp(e.position)).add(offset);
    obj.quaternion.copy(wxyzToThree(quatToApp(e.quat)));
    obj.scale.set(e.scaleXY, e.scaleZ, e.scaleXY); // GTA z (up) -> app y
    if (done % 10 === 0) { o.progress?.(`Placed ${done}/${list.length}…`); await new Promise((r) => setTimeout(r, 0)); }
    app.sm.updateGeometry(obj);
    objs.push(obj);
  }
  if (objs.length) {
    const coll = app.sm.createCollection(name || filePath.replace(/^.*[\\/]/, '').replace(/\.ymap\.xml$/i, ''));
    app.sm.moveToCollection(objs, coll.id);
  }
  app.sm.select(objs);
  return { objects: objs, report: { placed: objs.length, requested: total, models: models.size, failed: [...failed].map(([n, e]) => `${n}: ${e}`), skippedInteriors: skippedMlo } };
}
