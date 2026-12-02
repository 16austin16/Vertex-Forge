# vf-gtatex: GTA V helper (CodeWalker.Core)

`vf-gtatex.exe` does two jobs for Vertex Forge:

1. **Convert** the FiveM resource XML that Vertex Forge exports (`.ydr.xml`, `.ybn.xml`, `.ytyp.xml`,
   `.ymap.xml`, `.ymf.xml`, `.ytd.xml`) into the **binary game files** FiveM streams. This doesn't need
   GTA V installed.
2. **Read textures** from a GTA V install for the texture library. Decryption keys come from the user's
   own `gta5.exe` / `gta5_enhanced.exe`; nothing is bundled.

The source is in this folder (`Program.cs`, `vf-gtatex.csproj`) and builds against CodeWalker.Core
(MIT, https://github.com/dexyfex/CodeWalker), pinned in `.github/workflows/build-gta-tool.yml`.

## Getting the exe

GitHub Actions builds it on every push to `main` that touches this folder. It first converts
`test/sample/` with CodeWalker as a smoke test, then publishes `vf-gtatex-win-x64.zip` as the
pre-release **gta-tool-latest** (and as a workflow artifact).

In Vertex Forge, go to **Settings → GTA tools → Install converter from zip…** and pick the downloaded zip.
It's unpacked to `tools/gta-textures/bin/`.

To build locally (needs the .NET 8 SDK):

```powershell
git clone https://github.com/dexyfex/CodeWalker external/CodeWalker
dotnet publish tools/gta-textures/vf-gtatex.csproj -c Release -o tools/gta-textures/bin
```

## Extra commands

| Command | Prints |
|---|---|
| `vf-gtatex convert --in <file-or-folder> [--out <folder>]` | `{ok, count, files:[{in,out,bytes,format}], failed:[{in,error}]}`. Textures for `foo.ydr.xml` are read from the folder `foo/` next to it (CodeWalker convention). |
| `vf-gtatex serve [--game <dir>]` | JSON lines on stdin/stdout (`{"id":1,"cmd":"export",...}`). Keeps the game archives loaded between requests. |
| `vf-gtatex version` | `{ok, version}` |

## CLI contract (from docs/MATERIALS_SPEC.md section 4)

Every command prints **exactly one JSON object to stdout** and exits with code **0 on
success**. On failure, exit non-zero and print `{"ok": false, "error": "message"}`; the app
shows `error` to the user. Put logging on stderr, not stdout.

| Command | Prints |
|---|---|
| `vf-gtatex check --game <dir>` | `{ok, version, keys:true}` |
| `vf-gtatex index --game <dir> --out <file.json>` | writes `[{name, ytd, w, h, fmt, mips, alpha}]` to `<file.json>`; prints `{ok, count}` (count optional) |
| `vf-gtatex export --game <dir> --ytd <path> --name <tex> --out <file> [--format dds\|png]` | `{ok, file, w, h, fmt, alpha}` |
| `vf-gtatex export-batch --game <dir> --list <list.json> --outdir <dir> [--format dds\|png]` | `{ok, files:[…], failed:[…]}`; the list file is `[{ytd, name}]` |

Details the app relies on:

- `--game` is the install folder that contains `GTA5.exe` (Legacy) or `GTA5_Enhanced.exe`.
- `ytd` is the path inside the archives, `/`-separated, starting at the top-level RPF,
  e.g. `x64e.rpf/levels/gta5/_citye/downtown_01/dt1_03.rpf/dt1_03_txd.ytd`. Match it
  case-insensitively, and accept `\` too.
- `export --out` is an exact file path. The app passes a path inside its cache and reads
  that file afterwards; the folder already exists. Overwrite if it exists.
- `--format` defaults to `png`. `dds` must be the **original** DDS bytes from the
  dictionary (same format and mips, no re-encode). These are embedded at export.
- `png` is the top mip, decoded to RGBA (BC5 normal maps: decode as-is; the app only uses
  PNG for display).
- `alpha` means the texture really has an alpha channel that is used (DXT5/BC7 with
  non-255 alpha, or DXT1 punch-through). `fmt` uses CodeWalker names (`DXT1`, `DXT5`,
  `BC7`, `A8R8G8B8`, …).
- `export-batch`: write each file as `<outdir>/<name>.<png|dds>`. The app makes sure names
  are unique within one batch (case-insensitive). Each `files` entry should be an object
  `{ytd, name, file, w, h, fmt, alpha}` (plain path strings are accepted). `failed` entries
  are `{ytd, name, error}`. Keep going when one texture fails. Exit 0 with `ok:true` if at
  least one file was written; the app also accepts a non-zero exit if `files` is non-empty.
- Speed: the app batches thumbnail requests (up to 32 per `export-batch` call) because a
  process start is expensive. Avoid scanning every RPF on start-up: open only the archives
  on the requested `ytd` paths. Loading the keys and opening a single nested RPF should take
  well under a second.
- Timeouts used by the app: `check` 60 s, `export` 120 s, `export-batch` 120 s + 5 s per
  item, `index` 1 hour.
- The catalog `data/gta_texture_catalog.json` (also from the `gta-textures` branch) is
  `{version:1, kind:"textures", game:"GTA V", name, generated, categories:[...], textures:[{name, ytd, w, h, fmt, category, tags, alpha}]}`.
  It holds names and metadata only, never pixels. A split form is also supported:
  `data/gta_texture_catalog/index.json` (`{version, game, name, generated, categories, files:["brick.json", …]}`;
  without `files`, every `*.json` in the folder is loaded) plus one file per category,
  each either an array of textures or `{category, textures:[…]}`.
- Normal, specular and height maps are recognised by name suffix (`_n`, `_nm`, `_s`,
  `_spec`, `_h`, …) or by an optional `kind` field (`diffuse`|`normal`|`spec`|`height`)
  on a texture. They are hidden in the browser by default.
