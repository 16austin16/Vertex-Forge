// Pure in-memory catalog helpers shared by the texture/prop library tabs and MCP commands.
// No DOM, no Electron: unit-tested in node.

const MAP_SUFFIX = /_(n|nm|nrm|norm|normal|bump|s|sp|spec|specular|sm|h|height|disp)$/i;
const MAP_KIND = (name) => {
  const m = MAP_SUFFIX.exec(name);
  if (!m) return 'diffuse';
  const s = m[1].toLowerCase();
  if (['n', 'nm', 'nrm', 'norm', 'normal', 'bump'].includes(s)) return 'normal';
  if (['h', 'height', 'disp'].includes(s)) return 'height';
  return 'spec';
};

/** Is this a normal/spec/height map (hidden from the default view)? */
export function isAuxMap(nameOrEntry) {
  const e = typeof nameOrEntry === 'string' ? { name: nameOrEntry } : nameOrEntry;
  if (e.kind && e.kind !== 'diffuse') return true;
  return MAP_SUFFIX.test(e.name || '');
}

// ---- which maps go with a texture (GTA names them alike: brick, brick_n, brick_s) ----
const COLOUR_SUFFIX = /_(d|dm|diff|diffuse|col|colour|color)$/;
const EXTRA = { normal: /_?(?:n|nm|nrm|norm|normal|bump)$/, spec: /_(?:s|sp|spec|specular|sm)$/, height: /_(?:h|height|disp)$/, detail: /_(?:detail|det)$/, emissive: /_(?:e|em|emis|emissive)$/, mask: /_mask$/ };
/** Kinds of map, in the order they are shown. */
export const MAP_KINDS = {
  normal: ['N', 'Normal map'], spec: ['S', 'Specular map'], height: ['H', 'Height map'], detail: ['D', 'Detail map'], emissive: ['E', 'Emissive (glow) map'], mask: ['M', 'Mask'],
};

/** Lookup for mapsOf(). Building it takes a moment for the whole game: keep it. */
export function indexMaps(entries) {
  const byName = new Map();
  for (const e of entries) { if (!byName.has(e._name)) byName.set(e._name, []); byName.get(e._name).push(e); }
  // stem -> { kind: [entries] }
  const maps = new Map();
  for (const e of entries) {
    for (const [kind, re] of Object.entries(EXTRA)) {
      const stem = e._name.replace(re, '');
      if (stem === e._name || stem.length < 3) continue;
      // "brickn" counts only next to "brick": plenty of words end in n
      if (kind === 'normal' && !/_[a-z]+$/.test(e._name.slice(stem.length)) && !(byName.has(stem) && e._name === stem + 'n')) continue;
      // lettered variants (shirt_a, shirt_b … shirt_h) are not maps
      if ((kind === 'height' || kind === 'emissive') && byName.has(stem + '_b')) continue;
      if (!maps.has(stem)) maps.set(stem, {});
      const m = maps.get(stem);
      (m[kind] ||= []).push(e);
      break;
    }
  }
  return { byName, maps };
}

/** Maps that belong to a texture: { normal: entry, spec: entry, … }. The same dictionary (ytd) is preferred. */
export function mapsOf(index, e) {
  const out = {}, stems = new Set([e._name]), plain = e._name.replace(COLOUR_SUFFIX, '');
  if (!index.byName.has(plain + '_b')) stems.add(plain);
  for (const kind of Object.keys(MAP_KINDS)) {
    const list = [...stems].flatMap((s) => index.maps.get(s)?.[kind] || []).filter((x) => x._name !== e._name);
    const hit = list.find((x) => x.ytd && x.ytd === e.ytd) || list[0];
    if (hit) out[kind] = hit;
  }
  return out;
}

export const UNCATEGORISED = 'Uncategorised';

/** Normalise a raw texture entry (catalog or folder scan). Mutation-free. */
export function normaliseTexture(t, extra = {}) {
  const name = String(t.name || '').trim();
  const tags = Array.isArray(t.tags) ? t.tags.map(String) : typeof t.tags === 'string' ? t.tags.split(/[,\s]+/).filter(Boolean) : [];
  const e = {
    name, ytd: t.ytd || null, w: +t.w || 0, h: +t.h || 0, fmt: t.fmt || null, mips: t.mips ?? null,
    category: t.category || UNCATEGORISED, tags, alpha: t.alpha ?? null,
    kind: t.kind || MAP_KIND(name), ...extra,
  };
  e.id = ((e.ytd || e.file || '') + '|' + name).toLowerCase();
  e._name = name.toLowerCase();
  e._hay = [e._name, (e.ytd || '').toLowerCase(), tags.join(' ').toLowerCase(), e.category.toLowerCase()].join('\n');
  return e;
}

/** Normalise a prop entry ({name, category, tags, bbMin, bbMax, ytyp}). */
export function normaliseProp(p, extra = {}) {
  const name = String(p.name || '').trim();
  const tags = Array.isArray(p.tags) ? p.tags.map(String) : [];
  const v3 = (a) => (Array.isArray(a) && a.length === 3 && a.every((x) => Number.isFinite(+x)) ? a.map(Number) : null);
  const bbMin = v3(p.bbMin), bbMax = v3(p.bbMax);
  const size = bbMin && bbMax ? bbMax.map((x, i) => Math.abs(x - bbMin[i])) : null;
  const e = { name, category: p.category || UNCATEGORISED, tags, bbMin, bbMax, size, ytyp: p.ytyp || null, kind: 'prop', ...extra };
  e.id = name.toLowerCase();
  e._name = e.id;
  e._hay = [e._name, tags.join(' ').toLowerCase(), e.category.toLowerCase(), (e.ytyp || '').toLowerCase()].join('\n');
  return e;
}

/**
 * Filter + rank. All whitespace-separated terms must match (name, tags, ytd, category).
 * Ranking: exact name, name prefix, name contains, other fields. Stable within a rank.
 * Returns {total, offset, items}.
 */
export function searchEntries(entries, { text = '', category = null, limit = 200, offset = 0, includeMaps = false } = {}) {
  const terms = String(text || '').toLowerCase().split(/\s+/).filter(Boolean);
  const cat = category && category !== 'All' ? String(category) : null;
  const ranked = [[], [], [], []];
  const q0 = terms[0];
  for (const e of entries) {
    if (cat && e.category !== cat) continue;
    if (!includeMaps && e.kind !== 'prop' && isAuxMap(e)) continue;
    let ok = true;
    for (const t of terms) if (!e._hay.includes(t)) { ok = false; break; }
    if (!ok) continue;
    if (!q0) { ranked[3].push(e); continue; }
    const r = e._name === terms.join(' ') || e._name === q0 ? 0 : e._name.startsWith(q0) ? 1 : e._name.includes(q0) ? 2 : 3;
    ranked[r].push(e);
  }
  const all = ranked.flat();
  const off = Math.max(0, offset | 0), lim = Math.max(0, limit ?? 200);
  return { total: all.length, offset: off, items: all.slice(off, off + lim) };
}

/** Category list with counts, in catalog order then alphabetical extras. */
export function categoryCounts(entries, order = [], { includeMaps = false } = {}) {
  const counts = new Map();
  for (const e of entries) {
    if (!includeMaps && e.kind !== 'prop' && isAuxMap(e)) continue;
    counts.set(e.category, (counts.get(e.category) || 0) + 1);
  }
  const out = [];
  for (const c of order) if (counts.has(c)) { out.push({ name: c, count: counts.get(c) }); counts.delete(c); }
  for (const c of [...counts.keys()].sort((a, b) => (a === UNCATEGORISED) - (b === UNCATEGORISED) || a.localeCompare(b))) out.push({ name: c, count: counts.get(c) });
  return out;
}

/** Find an entry by name (case-insensitive), preferring a matching ytd and diffuse maps. */
export function findEntry(entries, name, ytd = null) {
  const n = String(name || '').toLowerCase();
  const y = ytd ? String(ytd).toLowerCase().replace(/\\/g, '/') : null;
  let best = null;
  for (const e of entries) {
    if (e._name !== n) continue;
    if (y && (e.ytd || '').toLowerCase().replace(/\\/g, '/') === y) return e;
    if (!best) best = e;
  }
  return best;
}

// Heuristic categories for catalogs built from a raw `vf-gtatex index` dump.
const CATEGORY_RULES = [
  ['Brick', /brick/], ['Concrete', /concrete|cement|conc_/], ['Asphalt & Road', /asphalt|road|tarmac|kerb|curb|pavement|sidewalk/],
  ['Metal', /metal|steel|rust|iron|alum|chrome/], ['Wood', /wood|plank|timber|plywood|bark/], ['Glass', /glass|window/],
  ['Ground & Dirt', /dirt|mud|sand|gravel|soil|ground/], ['Grass & Foliage', /grass|leaf|leaves|foliage|bush|tree|hedge|moss/],
  ['Rock & Stone', /rock|stone|cliff|marble|granite|cobble/], ['Tiles', /tile/], ['Fabric', /fabric|cloth|carpet|curtain|leather/],
  ['Plaster & Paint', /plaster|paint|stucco|wall/], ['Roof', /roof|shingle/], ['Signs & Decals', /sign|decal|logo|graffiti|poster|ad_/],
  ['Water', /water|ocean|pool/], ['Vehicles', /veh|car_|livery/],
];
export function guessCategory(name, ytd = '') {
  const s = (name + ' ' + ytd).toLowerCase();
  for (const [c, re] of CATEGORY_RULES) if (re.test(s)) return c;
  return UNCATEGORISED;
}

/** `vf-gtatex index` output ([{name, ytd, w, h, fmt, mips, alpha}]) -> textures catalog. */
export function catalogFromIndex(rows, { game = 'GTA V', name = 'GTA V textures (built locally)' } = {}) {
  const textures = (Array.isArray(rows) ? rows : rows.textures || []).filter((r) => r && r.name).map((r) => ({
    name: r.name, ytd: r.ytd, w: r.w, h: r.h, fmt: r.fmt, mips: r.mips, alpha: !!r.alpha, category: r.category || guessCategory(r.name, r.ytd), tags: r.tags || [],
  }));
  const categories = [...new Set(textures.map((t) => t.category))].sort();
  return { version: 1, kind: 'textures', name, game, generated: new Date().toISOString(), categories, textures };
}
