// _manifest.ymf (CPackFileMetaData, a PSO file) as CodeWalker XML.
//
// Verified against CodeWalker.Core/GameFiles/MetaTypes/PsoTypes.cs:
//   CPackFileMetaData { MapDataGroups, HDTxdBindingArray, imapDependencies, imapDependencies_2,
//                       itypDependencies_2, Interiors }
//   CImapDependencies  { imapName (string), manifestFlags (flags enum, e.g. INTERIOR_DATA), itypDepArray (string[]) }
//   CInteriorBoundsFiles { Name (string), Bounds (string[]) }
// Unsure: whether listing the interior collision in <Interiors> is required for FiveM (Rockstar's
// manifests do list interior bounds there); we write it when bounds are given.

import { XmlWriter } from './xmlUtil.js';

/**
 * @param {Object} p
 * @param {Array<{imapName:string, itypDepArray:string[], manifestFlags?:string}>} p.imapDependencies   ymap -> ytyps
 * @param {Array<{itypName:string, itypDepArray:string[], manifestFlags?:string}>} [p.itypDependencies] ytyp -> ytyps
 * @param {Array<{name:string, bounds:string[]}>} [p.interiors]
 * @returns {string}
 */
export function buildYmfXml(p) {
  const w = new XmlWriter();
  const deps = (list, nameKey, nameTag, itemType) => {
    const items = (list || []).filter((d) => d && d[nameKey]);
    if (!items.length) { w.leaf(nameTag, { itemType }); return; }
    w.open(nameTag, { itemType });
    for (const d of items) {
      w.open('Item');
      w.text(nameKey, d[nameKey]);
      w.text('manifestFlags', d.manifestFlags ?? 'INTERIOR_DATA');
      const arr = (d.itypDepArray || []).filter(Boolean);
      if (!arr.length) w.leaf('itypDepArray');
      else { w.open('itypDepArray'); for (const t of arr) w.text('Item', t); w.close('itypDepArray'); }
      w.close('Item');
    }
    w.close(nameTag);
  };
  w.open('CPackFileMetaData');
  w.leaf('MapDataGroups', { itemType: 'CMapDataGroup' });
  w.leaf('HDTxdBindingArray', { itemType: 'CHDTxdAssetBinding' });
  w.leaf('imapDependencies', { itemType: 'CImapDependency' });
  deps(p.imapDependencies, 'imapName', 'imapDependencies_2', 'CImapDependencies');
  deps(p.itypDependencies, 'itypName', 'itypDependencies_2', 'CItypDependencies');
  const ints = (p.interiors || []).filter((i) => i && i.name);
  if (!ints.length) w.leaf('Interiors', { itemType: 'CInteriorBoundsFiles' });
  else {
    w.open('Interiors', { itemType: 'CInteriorBoundsFiles' });
    for (const i of ints) {
      w.open('Item');
      w.text('Name', i.name);
      const b = (i.bounds || []).filter(Boolean);
      if (b.length) { w.open('Bounds'); for (const x of b) w.text('Item', x); w.close('Bounds'); } else w.leaf('Bounds');
      w.close('Item');
    }
    w.close('Interiors');
  }
  w.close('CPackFileMetaData');
  return w.toString();
}
