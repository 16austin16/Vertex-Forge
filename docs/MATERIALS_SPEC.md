# Materials, UVs, vertex colours and game textures: data model

Shared contract for the texturing upgrade. Coordinates are app space (Y-up, metres) unless stated.

## 1. Per-face materials

- `obj.userData.vf.mats`: an array of material slots, with at least one. `obj.userData.vf.mat` is still a getter for `mats[0]`, kept for older code.
- `editMesh.faceMat`: an `Int32` per face, parallel to `faces` (default 0), giving the face's index into `mats`. Every EditMesh operation keeps it in sync; new faces inherit from the face they came from.
- Rendering: the BufferGeometry is sorted by material and uses `geometry.groups`, and `mesh.material` is an array. `geometry.userData.triFace[tri]` still maps each rendered triangle to its face.

Material slot:

```js
{
  name: 'wall',            // unique within the object
  key: 'wall',             // material type key (see data/material_types.json), or null
  color: '#bfbfbf', roughness: 0.6, metalness: 0, opacity: 1, doubleSided: false,
  map: null,               // diffuse image as a data URL (PNG/JPEG), or null
  normalMap: null,         // data URL or null
  specMap: null,           // data URL or null
  uv: { mode: 'stored' | 'box' | 'world', scale: 1 },  // scale = metres per texture tile
  shader: 'default' | 'decal' | 'decal_dirt' | 'glass_env' | 'emissivenight' | 'terrain_cb_w_4lyr' | 'alpha',
  emissive: 0,             // emissiveMultiplier for emissivenight (0 = off)
  gta: null | { ytd: 'path/inside/rpf/name.ytd', name: 'texture_name', embed: true },
}
```

UV modes:
- `stored`: use the face's stored UVs; faces without UVs fall back to `box`.
- `box`: planar projection on the face's dominant axis, in object-local metres ÷ `scale`.
- `world`: the same projection in world-space metres ÷ `scale`, so textures line up across objects. The geometry is rebuilt when the object's transform is committed.

## 2. Export mesh (`buildExportMesh(obj, opts)` in `renderer/src/io/optimize.js`)

Returns the earlier fields plus:

```js
{
  positions, normals, uvs, indices,       // as before; indices are sorted by material
  colours: { 0: Uint8Array RGBA per vertex, 1: …, 2: … } | null,   // only the channels present
  groups: [{ mat: 0, start: 0, count: 300 }, …],   // start/count index into `indices`
  mats: [slot, slot, …],                  // copies of obj.userData.vf.mats
  mat: mats[0],                           // older field, kept
}
```

Vertex de-duplication never merges vertices across materials, and the triangles in each group are vertex-cache optimised separately.

## 3. Vertex colours

- `editMesh.colors`: `{ [channel: 0|1|2]: Array<Array<[r,g,b,a]> | null> }`, per face corner (like `uvs`), values 0–255. `null` means unset. A missing channel gets its default at export:
  - channel 0: (0,140,0,255) inside an MLO room, otherwise (255,255,255,255)
  - channels 1 and 2: (0,0,0,255)
- FiveM conventions: Color0 = interior ambient (0,140,0); Color2 = terrain blend weights.

## 4. Game textures (GTA V)

- `data/gta_texture_catalog.json` (shipped with the app):

```json
{ "version": 1, "game": "GTA V", "generated": "ISO date",
  "categories": ["Brick", "Concrete", …],
  "textures": [ { "name": "…", "ytd": "x64…rpf/…/name.ytd", "w": 512, "h": 512, "fmt": "DXT1",
                  "category": "Brick", "tags": ["wall","red"], "alpha": false } ] }
```

  Only names and metadata are stored, never texture pixels.
- Helper tool `tools/gta-textures/` (C#, built on CodeWalker.Core, published as a self-contained `vf-gtatex.exe`). Its CLI prints exactly one JSON object to stdout and exits with code 0 on success.
  - `vf-gtatex check --game <dir>` prints `{ok, version, keys:true}`
  - `vf-gtatex index --game <dir> --out <file.json>` writes `[{name, ytd, w, h, fmt, mips, alpha}]`
  - `vf-gtatex export --game <dir> --ytd <path> --name <tex> --out <file> [--format dds|png]` prints `{ok, file, w, h, fmt, alpha}`
  - `vf-gtatex export-batch --game <dir> --list <list.json> --outdir <dir> [--format dds|png]`: the list is `[{ytd, name}]`; prints `{ok, files:[…], failed:[…]}`
- App side: settings `gtaDir` and `gtaToolPath`; a cache folder (`<userData>/gta-textures/<ytd>/<name>.png|.dds`); a texture browser (search and category filter); and **Apply to material**, which sets `map` from the PNG and `gta = {ytd, name, embed}`.
- Export: when `gta.embed` is true, embed the original DDS from the game, at its original quality. Otherwise reference the vanilla texture dictionary and embed nothing.
