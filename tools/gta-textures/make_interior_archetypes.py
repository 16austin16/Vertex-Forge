import json,sys
B=chr(92)
def joaat(s):
    h=0
    for c in s.lower().encode():
        h=(h+c)&0xffffffff; h=(h+(h<<10))&0xffffffff; h^=h>>6
    h=(h+(h<<3))&0xffffffff; h^=h>>11; h=(h+(h<<15))&0xffffffff; return h
cat=json.load(open('data/gta_prop_catalog.json',encoding='utf-8'))
props=cat['props'] if 'props' in cat else cat.get('entries')
byhash={joaat(p['name']):p['name'] for p in props}
intcat={p['name'] for p in props if (B+'interiors'+B) in (p.get('ytyp') or '').lower()}
d=json.load(open(sys.argv[1]))
out={}
r=lambda v: round(v,3)
def hn(h):
    if not h: return ''
    n=byhash.get(h)
    return n if n else 'hash_%08X'%h
for a in d['archetypes']:
    n=byhash.get(a['hash'])
    if not n or n not in intcat: continue
    e=[a['flags'],r(a['lodDist']),a['special'],[r(x) for x in a['bbMin']],[r(x) for x in a['bbMax']],[r(x) for x in a['bsCentre']],r(a['bsRadius']),r(a['hdTextureDist']),
       'hash_%08X'%a['txd'] if a['txd'] else '', 'hash_%08X'%a['dd'] if a['dd'] else '', 'hash_%08X'%a['phys'] if a['phys'] else '', 'hash_%08X'%a['clip'] if a['clip'] else '',
       a['assetType'], hn(a['asset']), a.get('timeFlags')]
    out[n]=e
print(len(out), file=sys.stderr)
js='// Definitions (archetypes) of the game props whose .ytyp is an interior one (levels\\gta5\\interiors, base game and DLC).\n'+\
'// The game loads those .ytyp files only with its own interiors, so such a prop placed in your MLO did not appear;\n'+\
'// the export copies its definition into the MLO\'s .ytyp. Read from the game with a vf-gtatex archetype dump.\n'+\
'// [flags, lodDist, specialAttribute, bbMin, bbMax, bsCentre, bsRadius, hdTextureDist, textureDictionary, drawableDictionary,\n'+\
'//  physicsDictionary, clipDictionary, assetType, assetName, timeFlags|null]\n'+\
'export const INTERIOR_ARCHETYPES = '+json.dumps(out,separators=(',',':'))+';\n'
open('renderer/src/fivem/interiorArchetypes.js','w',encoding='utf-8',newline='\n').write(js)
