# FiveM mode — feature wishlist

From the "FiveM MLOs with Blender MCP" session, which has built two MLOs (a garage and a 3-level police station) with Blender MCP, Sollumz and CodeWalker.

## Pain points
- **No in-game preview without restarting the game.** Common bugs (see-through ground cracks, z-fighting trims, props rotated 180°, dark patches) only show up in game. A fast "game-like" preview would save the most time: a per-face normals check, vertex-colour lighting and coplanar-face highlighting.
- **Coplanar / z-fighting faces** (trims, frames, roofs and decals overlapping walls). Wanted: an overlap/coplanar detector with a "nudge out" fix.
- **Terrain seams.** Edits at vanilla tile boundaries leave T-junctions, open edges and duplicate verts. Wanted: an open-edge / T-junction finder and a "snap boundary to neighbour mesh" tool.
- **Stale custom normals** on edited terrain show as dark spots. Wanted: "recompute normals in this region only".
- **Vertex-colour channels drive shaders:** Color 0 = interior ambient, Color 2 = terrain blend weights. Wanted: a per-channel paint/inspect tool.
- **Escaping problems in MCP code strings** (Windows backslashes, `\n`). MCP tools should take structured params rather than raw scripts.
- **Operator-based joins fail headless.** Expose mesh merge as a plain tool.

## MCP tools wanted
- `box`, `wall_with_openings(axis, c, a0, a1, z0, z1, thick, openings[])` and `cylinder`, with per-face UV-scale presets per material key.
- `raycast_down(x, y)` → surface z.
- `check_mesh(obj)`: open edges, T-junctions, coplanar overlaps, flipped normals, degenerate tris. Return **coordinates**, not just counts.
- `render_view(camera pos, target, hide_except=[...])` → image.
- Prop/entity markers: an empty with an archetype name and a visible proxy model; read back the world position and quaternion (w, x, y, z).
- MLO: rooms (bbox from geometry), portals (4 corners, from/to room, winding checked against the room direction), exit-portal count. **ytyp MLO entity rotations and ymap entity rotations are both written inverted in the XML.** (Corrected 2026-12-01 by the FiveM session: "un-inverted" described the value given to Sollumz, which inverts on export. Confirmed in game with 31 vanilla props in the garage MLO. A rotated CMloInstanceDef, which we write un-inverted, is still untested.)
- Collision: separate col objects with a material per face (CONCRETE, BRICK, METAL_SOLID_SMALL, GLASS…) and holes where render geometry has openings.

## Export conventions
- Sollumz/CodeWalker XML (`.ydr.xml`, `.ybn.xml`, `.ytyp.xml`, `.ymap.xml`) is preferred over OBJ/glTF/FBX for MLOs.
- Z up, 1 unit = 1 m.
- Interior drawables are modelled in world space and exported offset to the MLO origin (local space). Collision is also in local space.
- Naming: lowercase with a short resource prefix (e.g. `bpd_`). The interior ymap and the ytyp archetype are both `<prefix>_milo_`. Add a `_manifest.ymf` with an itypDepArray, and an fxmanifest with `this_is_a_map`.
- Textures: embedded in the ydr, or one ytd per drawable with the same name. Alpha decals use uncompressed A8R8G8B8 with mips (DXT1 drops alpha).
- Shader presets per material key: default, decal, decal_dirt, glass_env, emissivenight (with emissiveMultiplier), terrain_cb_w_4lyr.
- Entity flags: 1572896 for static furniture. Doors must be 0 or they won't open.
- Interior ambient: vertex colour 0 = (0, 140, 0); full white renders full-bright.
