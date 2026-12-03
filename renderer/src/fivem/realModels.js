// Show the real GTA V model on entity markers. Display only: the export still writes just the archetype,
// position and rotation, so the game uses its own prop (doors keep their physics).
import { buildGtaModel } from '../io/gtaXmlImport.js';
import { normalizeMat } from '../core/SceneManager.js';
import { getFivem } from './model.js';

const cache = new Map(); // archetype -> Promise<built>
const MAX = 60;

export const canShowModels = (app) => !!(app.gtaTextures?.toolOk && app.gtaTextures?.gameDir && app.native?.gtatex?.model);

function build(app, archetype) {
  const k = archetype.toLowerCase();
  if (!cache.has(k)) {
    const p = buildGtaModel(app, k, { texsize: 1024, progress: (m) => app.status(m) });
    cache.set(k, p);
    p.catch(() => cache.delete(k));
    if (cache.size > MAX) cache.delete(cache.keys().next().value);
  }
  return cache.get(k);
}

/**
 * Swap markers for their real models. sitOnFloor: lift each so its lowest point is where the marker stood.
 * Objects deleted or undone meanwhile are skipped. Does not commit.
 * @returns {Promise<{ shown:string[], failed:[string,string][] }>}
 */
export async function showRealModels(app, objs, { sitOnFloor = false } = {}) {
  const shown = [], failed = [];
  for (const o of objs) {
    const f = getFivem(o);
    if (f?.type !== 'entity' || !f.archetype || o.userData.vf.props.realModel === f.archetype) continue;
    let b;
    try { b = await build(app, f.archetype); } catch (e) { failed.push([f.archetype, String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')]); continue; }
    if (!app.sm.objects.includes(o)) continue;
    if (app.mode === 'edit' && app.edit.obj === o) app.setMode('object');
    const vf = o.userData.vf;
    vf.editMesh = b.editMesh.clone();
    vf.mats.splice(0, vf.mats.length, ...b.mats.map((m) => normalizeMat({ ...m })));
    delete vf.props.fivemOrigMat;
    vf.props.realModel = f.archetype;
    if (b.lights?.length) vf.props.realLights = b.lights; else delete vf.props.realLights; // shine in the viewport only
    app.sm._rebuildMaterials(o);
    app.sm.updateGeometry(o);
    if (sitOnFloor) { const low = o.geometry.boundingBox.min.y * o.scale.y; if (low < -0.02) { o.position.y -= low; o.updateMatrixWorld(); } }
    app.sm.emit('material', o);
    if (app.sm.selection.includes(o)) app.sm.emit('selection', app.sm.selection); // outline + gizmo follow the new shape
    shown.push(f.archetype);
  }
  app.status('');
  return { shown, failed };
}
