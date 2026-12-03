# vf-gtatex: GTA V helper (textures, props, XML → binary)

A small Windows console tool built on [CodeWalker](https://github.com/dexyfex/CodeWalker)'s `CodeWalker.Core` (MIT). It does two jobs for Vertex Forge:

1. **`convert`** turns the FiveM resource XML that Vertex Forge exports (`.ydr.xml`, `.ybn.xml`, `.ytyp.xml`, `.ymap.xml`, `.ymf.xml`, `.ytd.xml`) into the **binary game files FiveM streams**. This doesn't need GTA V installed.
2. **Reading** textures and prop definitions from a linked GTA V install (Legacy `GTA5.exe` or Enhanced `GTA5_Enhanced.exe`). It reads only and never changes game files. Decryption keys come from the user's own game exe.

It ships as a self-contained single file (.NET 8, win-x64), so no runtime install is needed. The source is in `src/`.

## Getting the exe

GitHub Actions (`.github/workflows/build-gta-tool.yml`) builds it from `src/` against a pinned CodeWalker commit on every push to `main` that touches this folder or the XML writers. It also smoke-tests the build by converting `test/sample/`, a small MLO resource exported by Vertex Forge, with CodeWalker. The result is published as `vf-gtatex-win-x64.zip` on the **gta-tool-latest** pre-release and as a workflow artifact.

In Vertex Forge, use **Settings → GTA tools → Install converter from zip…**. The app unpacks the zip into `tools/gta-textures/bin/` (git-ignored).

## Commands

Every command prints exactly one JSON object on stdout. Progress and CodeWalker messages go to stderr.

| Command | Prints | Notes |
|---|---|---|
| `check --game <dir>` | `{ok, version, keys:true, tool}` | `version` is GTA5.exe's file version. Fails if the decryption keys can't be loaded. |
| `index --game <dir> --out <file.json> [--models]` | `{ok, file, textures, containers, unreadable, seconds}` | Writes `[{name, ytd, w, h, fmt, mips, alpha}]`. `--models` also indexes textures embedded in .ydr/.yft (slower). About 10 min for a full game. |
| `props --game <dir> --out <file.json>` | `{ok, file, archetypes, ytyps, unreadable, seconds}` | Writes `[{name, hash, ytyp, type, bbMin, bbMax, lodDist, txd}]` for every archetype in every .ytyp. `type` is base, time or mlo. Names are resolved from the game's model/texture file names; `name` is null when no file name matches the hash (mostly map pieces and LODs). Takes a few seconds. |
| `export --game <dir> --ytd <path> --name <tex> --out <file> [--format dds\|png]` | `{ok, file, w, h, fmt, mips, alpha}` | `dds` is the original game data, mips included. `png` is the top mip, RGBA. The format defaults to the `--out` extension. |
| `convert --in <file-or-folder> [--out <folder>]` | `{ok, count, files:[{in,out,bytes,format}], failed:[{in,error}]}` | No game needed. Textures for `foo.ydr.xml` are read from the folder `foo/` next to it (CodeWalker's convention). |
| `serve [--game <dir>]` | one JSON line per request | JSON lines on stdin/stdout, e.g. `{"id":1,"cmd":"export","ytd":"…","name":"…","out":"…"}`. Keeps the game archives loaded between requests. |
| `model --game <dir> --name <archetype> --out <file.json> [--texsize n]` | `{ok, file, model, meshes, tris, embeddedTextures}` | Meshes, embedded textures and `lights` of a .ydr/.yft. |
| `version` | `{ok, version}` | |
| `export-batch --game <dir> --list <list.json> --outdir <dir> [--format dds\|png]` | `{ok, files:[…], failed:[{ytd,name,error}]}` | `list.json` is `[{ytd, name}]`. Files go to `<outdir>/<container name>/<texture>.<ext>`. Each container is read once. |

Exit codes:
- `0`: the command ran. For `export-batch`, check `ok` and `failed`: `ok` is false if any item failed.
- `1`: an error. The output is `{ok:false, error}`.

Paths:
- `ytd` is the container's path inside the game archives as CodeWalker gives it, for example `x64a.rpf\textures\analogueoverlay.ytd`. Nested archives are fine, such as `x64h.rpf\levels\gta5\interiors\v_int_7.rpf\v_7_gunclub2_txd.ytd`.
- Forward slashes and any letter case are accepted.
- `.ydr`/`.yft` paths also work and read their embedded textures.

`alpha`:
- In `index`, it comes from the texture format. DXT1, L8 and similar are false; DXT3/5, A8R8G8B8 and BC7 are true.
- In `export`, it is the real result: whether any pixel of the top mip is not opaque.

## Build

Requirements:
- .NET 8 SDK
- A CodeWalker install, for `CodeWalker.Core.dll`, `SharpDX.dll` and `SharpDX.Mathematics.dll`. These aren't committed.

```
cd tools/gta-textures/src
dotnet publish -c Release -o ../bin -p:CodeWalkerDir="C:\path\to\CodeWalker"
```

`CodeWalkerDir` can be either a CodeWalker release folder (with the DLLs above) or a source checkout. It defaults to `external/CodeWalker` at the repo root, which is where CI clones the pinned source.

Tested with CodeWalker 30 dev46 against GTA V 1.0.2372.2 (legacy, Epic). Results:
- `check` works.
- `export` works as PNG (colours verified) and as DDS, including nested archives.
- `export-batch` works, including its error entries.
- `index` and `props` ran over the full game.

## Catalogs

`make_catalogs.py` turns `index` and `props` output (in `work/`, not committed) into the library files Vertex Forge imports:

- `data/gta_texture_catalog.json`: `{version, kind:"textures", game, name:"GTA V Textures", generated, categories, textures:[{name, ytd, w, h, fmt, category, tags, alpha}]}`
- `data/gta_prop_catalog.json`: `{version, kind:"props", game, name:"GTA V Props", generated, categories, props:[{name, category, tags, bbMin, bbMax, ytyp}]}`

Both hold names and metadata only, never pixels.

How the catalogs are sorted:
- Categories come from keyword rules on names and archive paths; the first match wins.
- Normal and spec maps are tagged `normal` or `spec`, and categorised like their diffuse.
- The props catalog drops map pieces (`cs2_01_land04`-style names), LODs, interior shells, MLO archetypes, and anything over 40 m.
- A catalog over about 50 MB is split into `data/<catalog>/<category>.json` plus an `index.json`.

```
vf-gtatex index --game "<GTA V>" --out tools/gta-textures/work/textures_raw.json
vf-gtatex props --game "<GTA V>" --out tools/gta-textures/work/props_raw.json
python tools/gta-textures/make_catalogs.py
```
