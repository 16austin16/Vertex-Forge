// fxmanifest.lua for a FiveM map resource.
//
// `this_is_a_map 'yes'` makes FiveM load the resource's ymaps/ytyps as map data. Prop ytyps of plain maps
// get a `data_file 'DLC_ITYP_REQUEST'` entry. NEVER request an MLO/interior ytyp that way: it must load
// through _manifest.ymf, and force-loading it crashed the game in testing (GTA5_b3889.exe+93AFD7).
// (_manifest.ymf in stream/ is picked up automatically; it needs no data_file line.)

const luaStr = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * @param {Object} p
 * @param {string} [p.description]
 * @param {string} [p.author]
 * @param {string} [p.version]
 * @param {string[]} [p.ytyps]  ytyp names (without extension); each gets data_file 'DLC_ITYP_REQUEST' 'stream/<name>.ytyp'
 * @param {Array<{type:string, path:string}>} [p.dataFiles]  extra data_file entries
 * @param {string[]} [p.files]  extra `files {}` entries
 * @returns {string}
 */
export function buildFxmanifest(p = {}) {
  const L = [];
  L.push("fx_version 'cerulean'");
  L.push("game 'gta5'");
  L.push('');
  if (p.author) L.push(`author ${luaStr(p.author)}`);
  L.push(`description ${luaStr(p.description || 'Map resource exported by Vertex Forge')}`);
  if (p.version) L.push(`version ${luaStr(p.version)}`);
  L.push('');
  L.push("this_is_a_map 'yes'");
  const files = p.files || [];
  if (files.length) {
    L.push('');
    L.push('files {');
    for (const f of files) L.push(`  ${luaStr(f)},`);
    L.push('}');
  }
  const df = [...(p.ytyps || []).map((n) => ({ type: 'DLC_ITYP_REQUEST', path: `stream/${n}.ytyp` })), ...(p.dataFiles || [])];
  if (df.length) {
    L.push('');
    for (const d of df) L.push(`data_file ${luaStr(d.type)} ${luaStr(d.path)}`);
  }
  return L.join('\n') + '\n';
}
