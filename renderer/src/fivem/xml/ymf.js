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
 * @param {Array<{imapName:string, itypDepArray:string[], manifestFlags?:string}>} p.imapDependencies
 * @param {Array<{name:string, bounds:string[]}>} [p.interiors]
 * @returns {string}
 */
export function buildYmfXml(p) {
  const w = new XmlWriter();
  w.open('CPackFileMetaData');
  w.leaf('MapDataGroups');
  w.leaf('HDTxdBindingArray');
  w.leaf('imapDependencies');
  const deps = p.imapDependencies || [];
  if (!deps.length) w.leaf('imapDependencies_2');
  else {
    w.open('imapDependencies_2');
    for (const d of deps) {
      w.open('Item');
      w.text('imapName', d.imapName);
      w.text('manifestFlags', d.manifestFlags ?? 'INTERIOR_DATA');
      w.open('itypDepArray');
      for (const t of d.itypDepArray || []) w.text('Item', t);
      w.close('itypDepArray');
      w.close('Item');
    }
    w.close('imapDependencies_2');
  }
  w.leaf('itypDependencies_2');
  const ints = (p.interiors || []).filter((i) => i && i.name);
  if (!ints.length) w.leaf('Interiors');
  else {
    w.open('Interiors');
    for (const i of ints) {
      w.open('Item');
      w.text('Name', i.name);
      if ((i.bounds || []).length) { w.open('Bounds'); for (const b of i.bounds) w.text('Item', b); w.close('Bounds'); } else w.leaf('Bounds');
      w.close('Item');
    }
    w.close('Interiors');
  }
  w.close('CPackFileMetaData');
  return w.toString();
}
