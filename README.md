# Vertex Forge

A Blender-style 3D modeler built with Electron and Three.js. Its camera works like a game (WASD fly), every export is automatically triangulated and optimised, an optional **FiveM / GTA V mode** helps with MLO work, and a built-in **MCP server** lets AI assistants such as Claude drive the app.

![status](https://img.shields.io/badge/status-early%20preview-orange)

## Features

- **Game-style camera.** Fly with WASD and hold the mouse wheel (or right mouse) to look around. No orbit-only navigation.
- **Polygon modelling.** Quads and n-gons are kept while editing, like Blender. Edit mode has vertex, edge and face selection, extrude, inset, fill, merge, subdivide, delete, flip/recalculate normals and select linked.
- **Object tools.** Move/rotate/scale gizmo with grid and angle snapping, duplicate, join, apply transforms, set origin, materials and textures, and undo/redo.
- **Primitives.** Cube, plane, grid, cylinder, cone, UV sphere, torus.
- **Import.** OBJ (keeps n-gons), glTF/GLB, FBX, STL, PLY.
- **Materials.** An object can have several materials, assigned per face. Material types (wall, ext_wall, floor, glass, grime, signlit…) carry real FiveM tile sizes and shaders. World-aligned UVs keep textures seamless across objects, and each material can hold diffuse, normal and specular maps. There's also a decal tool and vertex-colour painting (Color0 interior ambient, Color2 terrain blend).
- **Collections.** Blender-style folders in the outliner: nest them, show or hide everything inside at once, drag objects and collections between them, or press `M` to move the selection.
- **Online textures.** Library → **🌐 Online Textures**: about 2,900 free CC0 textures from Poly Haven and ambientCG. Search, preview and click to apply colour, normal and roughness maps in one go.
- **Asset library.** Save any object, or several together, as a reusable asset with a thumbnail. Press `L` (or the Library button) to open the library in any project; click an asset to drop it where you're looking, or drag it onto a surface. Assets live in `Documents/Vertex Forge Library` by default; the folder can be changed in the library panel.
- **Export with automatic optimisation.** OBJ+MTL, GLB, glTF, STL and PLY. Every export:
  - triangulates all quads and n-gons (ear clipping, safe for concave faces)
  - welds vertices within a tolerance
  - removes degenerate (zero-area) and duplicate faces
  - removes unused vertices and de-duplicates vertex data
  - reorders triangles for the GPU vertex cache (Forsyth's algorithm)
  - optionally converts Y-up to Z-up (for Blender, GTA V and CodeWalker) and bakes transforms
  - shows a before/after report
- **Groups in glTF.** Tick **Keep collections as groups** when exporting `.glb` or `.gltf`: each collection becomes a group with its own center point (a Model in Roblox Studio).
- **Roblox mode (optional).** Pick it under **Game Tools ▾** in the top-right corner: stud grid, a Roblox Studio export preset (studs, one MeshPart per object, meshes over 20,000 triangles split, textures at most 1024 px) and a triangle/size check.
- **FiveM mode (optional).** Pick it under **Game Tools ▾** in the top-right corner. It adds rooms, portals, collision objects with per-face materials, entity markers, LOD generation, poly-budget validation and a CodeWalker XML resource export (`.ydr.xml`, `.ybn.xml`, `.ytyp.xml`, `.ymap.xml`, `fxmanifest.lua`). When it is off, the app is a general-purpose modeler. See [docs/FIVEM_WISHLIST.md](docs/FIVEM_WISHLIST.md).
- **MCP server.** Structured tools for creating and editing geometry, mesh checks, raycasts, rendering views as images, import/export and running scripts. See [mcp-server/README.md](mcp-server/README.md).

## Getting started

**Download (Windows):** get the zip from [Releases](https://github.com/16austin16/Vertex-Forge/releases), unzip it anywhere and run `Vertex Forge.exe`. No install needed. It is a beta: save often. New versions are found automatically: click **Update** when it's offered (or **Help → Check for Updates**; turn it off in Settings).

### Run from source

Requires [Node.js](https://nodejs.org/) 20 or newer.

```powershell
git clone https://github.com/16austin16/Vertex-Forge.git
cd Vertex-Forge
npm install
npm start
```

### Build the exe and Start Menu entry (Windows)

```powershell
npm run dist
```

```powershell
npm run shortcut
```

This creates `dist/Vertex Forge-win32-x64/Vertex Forge.exe` and a **Vertex Forge** entry in the Start Menu. The exe is a snapshot: close the app and run `npm run dist` again after updating the source. Keep the exe together with the rest of its folder.

## Camera controls

| Input | Action |
|---|---|
| `W` `A` `S` `D` | Fly forward / left / back / right |
| `Q` / `E`, `Space` / `C` | Down / up (in Edit mode, `E` is extrude unless a look button is held) |
| Hold **mouse wheel** or **right mouse** + drag | Look around |
| Scroll | Move forward / back (while looking: change fly speed) |
| `Shift` / `Left Ctrl` | Fast / slow (or toggle **Slow** on screen) |
| Right click (no drag) | Context menu: merge faces, extrude, separate, shading … |
| `Alt` + left drag | Orbit around the last clicked point |
| `F` | Frame selection |
| **Grid ↥ Selection** / View → Grid Height | Move the floor grid up to your model, e.g. when building at real GTA coordinates. The grid always follows the camera. |
| Numpad `7` `1` `3` | Top / front / right view |

The fly speed, sensitivity, invert-Y, scroll behaviour and level-flight mode are in **File → Settings**.

## Modelling shortcuts

You don't have to memorise these: every shortcut also has an on-screen button. The action bar at the bottom of the viewport changes with the mode, the quick bar in the menubar has file/undo buttons, and the view buttons are top-right. Each button shows its hotkey.


| Key | Action |
|---|---|
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab (when AI agents have opened tabs; or click the tab strip) |
| Click / Shift+click / drag | Select / toggle / box select |
| `G` | Grab: move the selection with the mouse (`X` `Y` `Z` lock, type a distance, click to confirm) |
| `R` `T` `V` | Rotate / scale gizmo / select only (hold `Ctrl` while dragging to snap) |
| `Shift+Tab` | Snapping on / off: grid, vertex, edge, edge midpoint or face |
| `Tab` | Toggle Edit mode |
| `1` `2` `3` | Vertex / edge / face (Edit mode) |
| `E` `I` `Shift+F` `M` | Extrude faces or edges / inset / fill / merge vertices |
| + Add → Line | A path of points for Curve and Skin. In Edit mode E adds a point, Shift+F joins two, Split Edges adds points in between |
| `Shift+H` / `Shift`+click an eye | Isolate: hide everything else. Again shows what was shown before |
| Modifiers button / tab | Editable effects: mirror, array, circular array, bevel, solidify, subdivision, lathe, boolean, wireframe, twist / bend / taper, noise, curve, skin, decimate, scatter, shrinkwrap, lattice, wave, weighted normal and more. Apply makes them part of the mesh |
| `U` / Place Texture (Edit mode) | Texture placement: move, scale, rotate or flip the texture on the selected faces, or put them on one part of a texture atlas |
| FiveM tab → Door | Make your own model a door that opens in game (hinged, sliding, roll-up or garage); Preview shows how it opens |
| File → Open from / Save to Another Computer (SSH) | Open and save projects on a server or another PC, using the computers of your `~/.ssh/config` (key sign-in) |
| File → Work Together | Work on the same scene with a friend at the same time (the host sends one code, the friend types it in; changes, cameras and selections show up for both; what you hide stays hidden only for you) |
| `Ctrl+Shift+Click` in the outliner | Select everything between the last clicked object and this one |
| Union / Subtract / Intersect buttons | Combine 2+ selected solids; Subtract cuts the others out of the last one selected |
| `Shift+G` | Select similar: same height, plane, facing, open edges |
| `Ctrl+R` | Loop cut: add a line across a run of four-sided faces and slide it (snaps) |
| `K` | Knife: drag a line to slice faces (`Shift` cuts through hidden faces, `Ctrl` snaps the angle) |
| `Alt+M` `Ctrl+T` `P` | Merge faces / triangulate / separate to new object |
| `X` / `Del` | Delete |
| `Ctrl+C` / `Ctrl+V` | Copy / paste objects, also into another project |
| `Ctrl+D` / `Ctrl+J` | Duplicate / join |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+S` `Ctrl+O` `Ctrl+I` `Ctrl+E` | Save / open / import / export |
| `F1` | All shortcuts |

## FiveM mode

📘 **Step-by-step guide: [How to make a FiveM MLO](docs/HOW_TO_FIVEM_MLO.md)**

Turn it on with **Game Tools ▾ → FiveM / GTA V** in the top-right corner. It adds a **FiveM** menu, a **FiveM** properties tab and outliner badges (ROOM, PORTAL, COL, ENT, LOD):

- **Object types:** drawable, collision (per-face materials such as CONCRETE or METAL_SOLID_SMALL), room, portal, entity (prop marker with archetype and flags) and LOD.
- **MLO tools:** rooms fitted to geometry, portals with automatic winding checks, entity placement with snap-to-ground, walls with door/window openings, collision from selection, LOD generation.
- **Mesh checks:** open edges, T-junctions, flipped normals, degenerate faces, duplicate vertices and z-fighting (coplanar overlaps), reported with coordinates. Includes a one-click z-fighting nudge and terrain seam snapping.
- **Exterior shell:** in-game, interior rooms only draw through portals, so from outside a building looks broken without a shell. **Exterior shell from rooms** copies every outward-facing face (outer walls, roof) into an `exterior` object. It's exported as its own normal map (`<prefix>_ext` ytyp + ymap) placed with the MLO origin and heading, and `exterior_col` objects become its world-space collision.
- **Lights:** **Add → Bulb / Spot / Tube Light** gives a real light with colour, brightness (100% = a normal room light), range and beam; it shines in the viewport and is exported into the MLO. **Night View** darkens the viewport. GTA models bring their lights when imported. MCP: `create_light`, `set_light`, `list_lights`.
- **Links:** select objects, then the one they should follow last, and click **Link** (or drag objects onto another in the outliner; drop them on **Scene** to unlink). They move, rotate, scale and duplicate with it. The Object tab shows what an object is linked to, and the outliner lists it under that object with 🔗. Lights of imported GTA models are linked to their model. MCP: `link_objects`, `unlink_objects`, `list_links`.
- **Texture maps:** marks in the GTA texture library show which maps a texture has (N normal, S specular, H height, D detail, E glow, M mask, A transparency). Right-click → **Apply With Its Normal / Specular Map**. Maps are found by name, so a few may be missed.
- **Interior proxies:** edits your server's `interiorproxies.meta`: add this MLO or a folder of ymaps, reorder, remove, find duplicates, and add the lines that load it to the manifest.
- **Validation:** poly budgets, naming (lowercase plus resource prefix) and missing exit portals.
- **Export Resource:** writes **binary** `.ydr` / `.ybn` / `.ytyp` / `.ymap` files that FiveM streams directly, using the bundled CodeWalker-based converter (`tools/gta-textures`, built by GitHub Actions; install it via Settings → GTA tools). Without the converter it writes CodeWalker XML (`.ydr.xml`, `.ybn.xml`, `.ytyp.xml`, `.ymap.xml`, `_manifest.ymf.xml`) plus `fxmanifest.lua` (with `this_is_a_map`), Z-up and relative to the MLO origin. Convert the XML to binary in CodeWalker; the generated `README.txt` lists the steps. Textures are written as PNGs with `.ytd.xml` stubs, which need converting to DDS.

- **Online textures:** the Library's **🌐 Online Textures** tab browses free CC0 textures from Poly Haven and ambientCG; click one to download its colour, normal and roughness maps onto the selected object (1K, 2K or 4K).
- **GTA V libraries:** the Library panel has tabs for the **GTA V Textures** catalog (298k textures, sorted into Brick, Concrete, Wood, Glass…) and the **GTA V Props** catalog (24k props). Link your game folder to pull textures straight from the game files, or click a prop to place it.

FiveM commands use GTA coordinates (Z up). With FiveM mode off, its helper objects are never included in normal exports.

## Roblox mode

Turn it on with **Game Tools ▾ → Roblox** in the top-right corner (FiveM mode turns off). It:

- draws the floor grid in **studs** (1 stud = 0.28 m) and snaps in studs. View → Grid in Studs does this on its own too;
- makes **Export** (Ctrl+E) use the **Roblox Studio** preset: sizes in studs, Y up, `.glb` (each object becomes a MeshPart with its pivot at the object's origin) or `.obj`; meshes over 20,000 triangles are split into parts so Studio doesn't simplify them; textures are limited to 1024 px; parts bigger than 2048 studs are reported. In Studio's 3D Importer set **File Dimensions → Scale Unit** to **Stud**;
- keeps the `.glb` small enough for Roblox's 20 MB upload limit: each texture is stored once however many materials use it, opaque textures are stored as JPEG (untick **JPEG textures** to keep PNG), and **Max texture size** (256 to 2048 px, default 1024; 512 is plenty for most props) shrinks big ones. The export warns when the file is still over 20 MB. Material tints are baked into the colour textures, because Roblox ignores a tint on a textured material;
- puts the export in its own folder named after the model (`Chair\Chair.glb`; untick **Own folder** to write straight into the folder you pick);
- writes **SurfaceAppearance** maps into its `textures` folder: a color, normal, roughness and metalness PNG per material, plus a README listing which MeshPart uses which. The `.glb` carries the same four maps, so Studio usually creates the SurfaceAppearance by itself; otherwise insert one into each MeshPart and set its maps from these PNGs. The `.glb` carries tangents, which Roblox needs to show normal maps (`.obj` can't); tick **Flip normal map green** if bumps look like dents;
- adds **Add → Roblox Part**: Block, Wedge, Corner Wedge, Cylinder and Sphere, each 1 × 1 × 1 stud, in Roblox's grey and orientation;
- adds a **Roblox material** choice to the Material tab (Plastic, Smooth Plastic, Neon, Glass, Wood, Wood Planks, Brick, Concrete, Metal, Diamond Plate, Marble, Grass… 39 in all). The viewport previews it on slots without a texture, tinted by the slot's colour (an approximation of Studio's look);
- adds a **Collision** choice to the Object tab (**Default**, **Hull**, **Box**, **Precise**: Roblox's CollisionFidelity) and **Roblox → Show Collision**, which draws roughly the shapes Studio builds, so you can see where a hull fills a doorway before importing;
- adds **Roblox → Live Link to Studio**: shows the open scene live in Roblox Studio. Install the plugin once with **Roblox → Install Studio Plugin…** (it also puts the plugin's toolbar icons into Studio) and restart Studio; then turn the link on here and click **Vertex Forge → Live Link** in Studio's Plugins tab (allow it to connect to localhost if Studio asks). The scene appears in **Workspace → VertexForge** and follows your changes about twice a second. Roblox parts come in as real Parts (Block, Wedge, Corner Wedge, Cylinder, Ball) with their size, colour and Roblox material, and are saved with the place. Other meshes come in as a live preview built in Studio (with SurfaceAppearance maps and the object's collision setting), which Roblox does not save with the place. To keep one, select it and click **Keep** in the plugin (with nothing selected, Keep takes every mesh changed since its last Keep): it uploads the mesh and its textures to your Roblox account (or the group that owns the place) and turns it into a real MeshPart, saved with the place. A kept mesh stays linked: moving or rotating it in Vertex Forge moves it in Studio straight away; after a change to its shape, scale or textures Studio shows the live version until you click Keep again, which uploads the new version into the same MeshPart (its name, scripts, children and attributes stay). The first time, turn on **File → Studio Settings → Allow Local Plugins To Create Assets** (the place itself does not need to be published). Each Keep is a new upload, counts toward Roblox's upload limits and may wait for moderation. Deleting an object in Vertex Forge leaves its kept copy in the place. If Studio's Output says so, turn on **File → Experience Settings → Security → Allow HTTP Requests** or **Allow Mesh / Image APIs**. If live meshes look inside out, click **Flip Faces** in the plugin. The link only answers on this computer, only while it is on, and only lets Studio read the scene;
- adds **Roblox → Avatar** for rigid avatar accessories (hats, hair, face items, back items and so on):
  - **Show Reference Body**: a stand-in Roblox body (blocky, R15 proportions, 5.2 studs tall, facing −Z) with its attachment points, and the allowed bounding box of each accessory, green when it fits and red when it sticks out. It is an overlay, never exported. **Body Scale** picks which of Roblox's size limits apply (Normal, Slender, Classic);
  - **Make Accessory**: sets the selected mesh's type (Hat, Hair, Face, Eyebrow, Eyelash, Neck, Shoulder, Front, Back, Waist) and moves it to its attachment. The Object tab's **Roblox** section has the same **Accessory** choice, plus **Attachment** for types worn at more than one point (left or right shoulder, front or back of the waist…);
  - **Move to Attachment** centres selected accessories in their box;
  - **Check Accessories…** checks Roblox's rigid-accessory rules: at most 4,000 triangles, one material, texture up to 2048 px, opaque, Plastic, watertight (no holes), and size and position within the allowed box.
  With the Studio live link, **Keep** turns an accessory into a Roblox **Accessory** (a MeshPart named Handle with the right attachment, such as HatAttachment, and its AccessoryType), ready for Studio's Accessory Fitting Tool. An accessory must be one mesh with one material to become an Accessory.
  Layered clothing (shirts, jackets) needs bone weights and cage meshes, which Vertex Forge does not make. Roblox's own upload checks may still find more;
- adds a **Roblox** menu with **Add Part**, **Avatar**, **Live Link to Studio**, **Install Studio Plugin…**, **Show Collision** and **Check Triangles & Sizes**. MCP: `roblox_check`, `roblox_avatar_body`, `roblox_set_accessory`, `roblox_check_accessory`, `roblox_set_material`, `roblox_set_collision`, `roblox_show_collision`, `roblox_live_link`, `roblox_install_plugin`, and `export` with `preset: "roblox"`.

> The XML formats follow CodeWalker and Sollumz sources but have not yet been converted in CodeWalker and loaded in game. Please report anything that fails to import.

## Car bodies from blueprints

**Car** menu (and the **Car** tab in Properties): build a low-poly car body that matches a blueprint, repeatably.

1. **Car → New Car…**: the real length, width (no mirrors), height, wheelbase, front overhang (nose to front axle) and
   wheel size. Car space: metres, Y up, the car points to −Z (like Roblox), +X is its right side, the ground is y = 0.
   A grey wire box (the rig) shows the size, axles and wheels.
2. **Car → Load Blueprint Sheet…**: one picture with the side, top, front and rear views (dark lines on a light
   background). The views are found, cropped and scaled from the dimensions, and shown as see-through reference planes
   around the car; each fades out unless you look along its view, so they never block the others. They are locked,
   never exported and saved with the project. The Car tab has opacity, show, lock and fade per view, and **Flip** when
   the car points right in the picture. **Load View Image** loads one view from its own file.
3. **Car → Extract Curves**: traces the outline of each view (labels and dimension lines beside the drawing are
   ignored, mirrors are removed from the widths) into five curves: the side top and bottom lines, the half width from
   above, and the half width per height from the front and the rear. They are coloured lines on the blueprint planes:
   select one (or **Edit** in the Car tab), press Tab and move its points with G to correct it. **Curve Template**
   makes generic coupe, sedan, hatchback or SUV curves when there is no blueprint.
4. **Car → Loft Body**: one closed, watertight, mirror-symmetric low-poly body (flat-shaded quads) with wheel arches
   cut out. Stations (along the length) and ring points (around a section) set the detail; they are placed where they
   reduce the error most. **Wheels** adds four simple tyres.
5. **Character Lines** (Car tab): a crease such as the shoulder or belt line keeps a row of edges on it, marked sharp
   (it stays hard with smooth shading too).
6. **Car → Cut Panels**: hood, trunk, roof, doors (2 or 4, pivot at the hinge), front fenders, rear quarters,
   bumpers, windscreen, rear and side windows as separate objects with a small gap, and a dark inner shell seen
   through the gaps. **One Body** joins them again.
7. **Car → Check Fit…**: every view of the body over its blueprint (cyan = blueprint outline, red = mesh outline,
   yellow ring = worst spot), with the maximum and mean error in millimetres and as % of the length.

Export as usual (the Roblox preset works). MCP: `car_setup`, `car_blueprint_load`, `car_blueprint_set_view`,
`car_curves_extract`, `car_curve_get`, `car_curve_set`, `car_loft`, `car_character_line`, `car_cut_panels`,
`car_check_fit`, `car_info` (workflow in `mcp-server/README.md`).

## MCP server (AI access)

The app serves a local-only bridge on `127.0.0.1:7878`. The MCP server in `mcp-server/` connects to it over stdio. To register it with Claude Code:

```powershell
claude mcp add vertex-forge -- node "<path-to-repo>/mcp-server/index.mjs"
```

Or use the `.mcp.json` file in the repo root (edit its path to match your checkout).

**Running in the background.** Vertex Forge doesn't have to be open: when an agent uses a tool, the MCP server starts it without a window, with an icon in the system tray. Click the icon to open the window and see what the agents made; right-click it to quit. Started this way, it quits by itself after 30 minutes without agents, unless there is unsaved work (which gets a recovery copy). Your own unsaved work from an earlier session is kept and offered when you open the window. **File → Run in Background** hides the window yourself. In **Settings → AI agents** you can turn the automatic start off (**Start in the background**), or have the window's × hide it in the tray while agents are using it (**Keep running when closed**). Screenshots and all other tools work without a window; MCP: `app_window`. It needs you to be signed in to Windows. When a newer version is out, the tray icon tells you; nothing is installed until you choose **Update**.

**Tabs for parallel agents.** An agent can open its own tab with `instance_create` (a separate copy of the editor: own scene, undo, camera and project) and pass the returned `instance_id` to every other tool, so several agents can build at once without sharing one scene. The tabs appear in a strip at the top of the window (blue dot = busy, • = unsaved); click one to watch it, or press **Ctrl+Tab** / **Ctrl+Shift+Tab**. Tools called without `instance_id` work on your own tab, which agents cannot close. `instance_list` lists the tabs, `instance_close` closes one (asking you first if it has unsaved changes), `instance_show` brings one to the front. Agent tabs start from your settings but never save setting changes.

**Many steps in one call.** `batch` runs a list of modelling steps as one undo step, `measure` takes many measurements, `check_model` lists every fault with its position, and `render_views` makes several pictures at once. `check_views` looks from all sides for slits, back faces and parts that should be hidden, `reduce_mesh` lowers the triangle count without losing creases, and `lay_patch` lays rust, dirt or stickers that follow the surface. See [mcp-server/README.md](mcp-server/README.md).

**Saved views and photos.** `view_save` keeps a camera by name in the project; go there with **View → Saved Views**. A view can hold a photo to compare the model with: mark at least five points on the photo and the same points on the model, and the photo's camera is found from them.

## Project layout

```
main.js / preload.js       Electron main process, file access, local RPC bridge
renderer/
  index.html, style.css
  src/App.js               app hub: modes, tools, shortcuts, file operations
  src/core/                EditMesh (n-gon mesh), primitives, scene and undo, settings, extensions
  src/viewport/            renderer, fly camera, picking, gizmo
  src/edit/                Edit mode (vertex/edge/face tools)
  src/io/                  importers, exporters, export optimiser
  src/api/                 command registry and RPC (used by MCP)
  src/fivem/               optional FiveM / GTA V extension
  src/ui/                  menus, panels, dialogs
mcp-server/                MCP stdio server
docs/                      design notes
```

## License

MIT
