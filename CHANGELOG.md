# Changelog

## 0.9.0-beta.9

### Added
- MCP `batch`: many modelling steps in one call, as one undo step. Later steps can use earlier results (`$1.name`, `$id.newVerts`). Only scene commands are allowed in it: no files, downloads, settings or scripts.
- MCP `measure`: many surface measurements in one call: single rays, a profile along a line, or a grid over an area, with the left and right side compared if wanted.
- MCP `check_model`: every fault of the model in one report, with positions: inside-out pieces, flipped faces, holes, bad edges, slivers, folded faces, parts poking through each other, and gaps between two named parts.
- MCP `edit_vertices` (move, scale, set or snap the vertices that match a rule; without an action it only counts them, and when nothing matches it names the nearest vertex), `smooth_area` (even out bumps, borders and sharp edges kept) and `mirror_half` (exact left/right symmetry, or an exact mirrored copy as another object).
- **Saved views** and pictures: MCP `render_views` makes up to 12 pictures in one call, also as one labelled sheet. `view_save` keeps a camera by name in the project (**View → Saved Views** goes there), and can hold a photo: from points marked on it, it finds the photo's camera, and `render_views` shows the photo and the model side by side or over each other.
- Export `.glb` / `.gltf`: **Keep collections as groups** makes each collection a group with its own center point (a Model in Roblox Studio). MCP: `export` with `groups: "center"` or `"bottom"`.
- MCP `uv_place` places many parts in one call (`placements`), as one undo step.
- Tabs of AI agents come back after a restart of Vertex Forge: the first call with the old `instance_id` opens the tab again with its last auto-save (or saved project) and says so. Agent tabs auto-save every minute.
- Updates while running in the background: without a window, Vertex Forge now looks for a new version too, and the tray icon tells you (a notice at most once a day, and **Update to …** in its right-click menu). Nothing is installed until you choose it.
- Installing an update warns when AI agents used Vertex Forge in the last 5 minutes, and first makes a recovery copy of their unsaved tabs, which open again after the restart.
- MCP `lay_patch`: lays rust, dirt, cracks or stickers on an object. The patch is cut out of the surface itself, so it follows every curve, ends at edges and steps, and nothing of the object pokes through. It can also lay an existing, badly fitting patch again. `check_patch` measures a patch and lists where it is too far off, inside the surface, or facing the wrong way.
- MCP `check_views`: looks at the model from 26 sides and lists slits you can look through, back faces that can be seen, and objects or materials that should not be visible.
- MCP `reduce_mesh`: fewer triangles, down to a number you choose, while creases, open edges and chosen faces stay. The **Decimate** modifier has two new settings for it: **Triangles** and **Keep creases**.
- MCP `edit_vertices`: `falloff` makes the surface around the chosen vertices come along, for large soft shapes. `create_primitive`: `smooth` makes a line a curve through its points.
- MCP `mark_intended`: tells `check_model` that something it reports is meant to be like that. The mark is saved with the object.
- MCP: a material slot can be given by its material name. `get_scene_info` can list one group, or names like `Bolt*`. `check_mesh` has `min_overlap_area` for very small parts. `render_view` and `render_views` have `brightness`. `set_shading` can set weighted normals, and `get_object` shows the shading.
- MCP `batch`: a batch that needs more than 90 seconds goes on by itself (up to 20 minutes) and is asked for again with `job`.
- MCP `app_update`: tells other programs whether a newer version is out, and can open the update window for the user. It never installs anything.

### Changed
- Metals reflect a plain sky in the viewport, so gold and steel no longer look dull or dark, and Roblox Neon shows in its plain, bright color.
- MCP `export` writes only the model file. Textures as separate files come only with `textures: true` (or `surface_maps: true` for Roblox). The export window still writes them.
- Export `.obj`: textures go in a folder `<name>_textures`, and a picture used by several materials is written once.
- Boolean: the object keeps all its material slots and their numbers, also when the cut leaves one empty.
- Joining many objects with large textures is much faster.
- MCP `check_mesh` accepts `max_results: 0` for counts only.

### Fixed
- Edges marked sharp (car body creases) got lost or moved to the wrong place when a mesh was welded, which also happens on every export, and when it was joined, cut or separated. Weighted normals were lost there too.
- Faces with five or more corners whose first and last corner end up in the same place (after collapsing vertices onto one point, for example) no longer crash the mesh tools.
- Imported `.glb`, `.gltf` and `.fbx` files keep their textures, normal maps, transparency, glow and vertex colors (up to 32 colors per material become material slots).
- Several `uv_place` calls at the same time all reported success, but only the last one was placed. Wrong face numbers are now an error; before, all faces were placed.
- Opening a damaged project file gives a clear message and leaves the open scene alone. Missing positions, rotations or scales in a file no longer stop it from opening.
- MCP `material_assign` with a slot the object doesn't have gives a clear message.

### Known issues
- Studio plugin **Keep**: turning an accessory into a Roblox Accessory has not been tried in Studio with the Accessory Fitting Tool yet.
- Custom doors open but make no sound yet.

## 0.9.0-beta.8

### Added
- **Runs in the background for AI agents**: when an MCP client uses a tool and Vertex Forge isn't open, it now starts by itself without a window, with an icon in the system tray (click = open the window, right-click = quit). It quits by itself after 30 minutes without agents, unless there is unsaved work. Unsaved work of your own from an earlier session is kept and offered when you open the window. **File → Run in Background** hides the window yourself, and **Settings → AI agents** has **Start in the background** (on) and **Keep running when closed** (off: closing the window quits, as before). MCP: `app_window`. Restart Claude (or its MCP server) after updating.

### Known issues
- Studio plugin **Keep**: turning an accessory into a Roblox Accessory has not been tried in Studio with the Accessory Fitting Tool yet.
- Custom doors open but make no sound yet.

## 0.9.0-beta.7

### Added
- **Car bodies from blueprints** (**Car** menu, **Car** tab in Properties): enter a car's real dimensions, load a blueprint sheet (views found, cropped and scaled automatically; shown as locked, never-exported reference planes that fade unless you look along them), extract the silhouette curves from the line art (or start from a coupe / sedan / hatchback / SUV template), loft one closed, mirror-symmetric low-poly body with wheel arches, add character lines that stay sharp, cut it into hood, doors (pivot at the hinge), fenders, bumpers, trunk, roof and glass with a small gap, and check the fit: every view overlaid on its blueprint with the max and mean error in mm and % of length. MCP: `car_setup`, `car_blueprint_load`, `car_blueprint_set_view`, `car_curves_extract`, `car_curve_get`, `car_curve_set`, `car_loft`, `car_character_line`, `car_cut_panels`, `car_check_fit`, `car_info`.
- Smooth shading keeps edges marked sharp hard (used by car character lines).
- MCP: tools that return a picture also return the rest of their result as text (car_check_fit's report).
- **Tabs for AI agents**: MCP clients can open their own tabs in the Vertex Forge window (`instance_create`), each a separate copy of the editor with its own scene, undo, camera and project, and pass `instance_id` to any tool to work there. Several agents can now build at the same time without touching each other or your scene. A tab strip appears at the top while there is more than one tab (a blue dot = a command is running in it, • = unsaved); click a tab to watch it, or use **Ctrl+Tab** / **Ctrl+Shift+Tab**. Your own tab is always first and cannot be closed by an agent; closing a tab or the window with unsaved changes asks first. Agent tabs start from your settings but never change them, and keep their own auto-save. Tools without `instance_id` still work on your own tab. MCP: `instance_create`, `instance_list`, `instance_close`, `instance_show`, and `instance_id` on every tool.
- Roblox export: **Max texture size** (256, 512, 1024, 2048 px) and **JPEG textures** (opaque textures as JPEG, see-through ones stay PNG; on by default), and a warning when the .glb is over Roblox's 20 MB upload limit. The 264 MB engine now exports at 9.8 MB (1024 px) or 4.5 MB (512 px). MCP: `export` `max_texture_size`, `jpeg_textures`.
- Roblox avatar accessories (**Roblox → Avatar**): a reference body with attachment points, the allowed bounding box per accessory type and body scale (green fits, red sticks out), **Make Accessory** / an **Accessory** and **Attachment** choice in the Object tab, **Move to Attachment**, and **Check Accessories…** against Roblox's rigid-accessory rules (4,000 triangles, one material, texture up to 2048 px, opaque, Plastic, watertight, size and position). MCP: `roblox_avatar_body`, `roblox_set_accessory`, `roblox_check_accessory`.
- Studio plugin: **Keep** turns accessories into Roblox Accessories (Handle MeshPart, the right attachment and AccessoryType), ready for the Accessory Fitting Tool. Moving the accessory in Vertex Forge updates its attachment too.
- Roblox live link: **Roblox → Live Link to Studio** with the Vertex Forge Link plugin (**Roblox → Install Studio Plugin…**) shows the scene live in Studio (Workspace → VertexForge), updating about twice a second. Roblox parts come in as real, saved Parts with size, colour and Roblox material; other meshes as live-preview MeshParts with SurfaceAppearance maps and the object's collision setting. Read-only, this computer only, and only while on. MCP: `roblox_live_link`, `roblox_install_plugin`.
- Roblox materials: a **Roblox material** choice per material slot (39 of Roblox's materials), previewed in the viewport with a generated texture tinted by the slot colour, and sent to Studio by the live link. MCP: `roblox_set_material`.
- Studio plugin **Keep** button: uploads the selected linked meshes and their textures to Roblox and keeps them in the place as real MeshParts. They stay linked to Vertex Forge: moves apply straight away, and the next Keep swaps a new version of the shape and textures into the same MeshPart, keeping its name, scripts, children and attributes. It needs Studio's **Allow Local Plugins To Create Assets** setting, and says so if it is off. Live previews are no longer saved with the place as empty meshes, and reopening a place picks up its kept meshes and Roblox parts again.
- Studio plugin toolbar icons for Live Link, Keep and Flip Faces. They are copied into Studio's content folder when the plugin is installed and each time the live link turns on (Studio updates replace that folder).
- Roblox collision preview: a **Collision** choice per object (Default, Hull, Box, Precise) and **Roblox → Show Collision**, which draws roughly the convex shapes Studio builds. MCP: `roblox_set_collision`, `roblox_show_collision`.
- MCP: every app command is now its own tool, with typed parameters: modifiers, materials, lights, links, collections, online and GTA textures, UV and vertex colour tools, working together, all FiveM commands and `roblox_check`. They come from `mcp-server/commands.json`, the app's command list; `node mcp-server/sync-commands.mjs` refreshes it after a change. `create_primitive` takes `line` and the Roblox parts, `mesh_edit` takes `loop_cut`, `extrude_edges` and `slice`.
- Roblox `.glb` export carries the roughness and metalness maps too (and a flipped normal map when **Flip normal map green** is ticked), so Studio's importer can fill all four SurfaceAppearance maps by itself. The PNGs are still written for setting them up by hand.
- Roblox export goes into its own folder: saving `Chair.glb` in a folder writes `Chair\Chair.glb` with the SurfaceAppearance maps in `Chair\textures`. Exporting over an earlier export reuses that folder. Turn it off with **Own folder** in the export dialog (MCP: `own_folder: false`).
- Roblox parts: in Roblox mode, **Add → Roblox Part** (also the Roblox menu → Add Part) adds a Block, Wedge, Corner Wedge, Cylinder or Sphere of exactly 1 × 1 × 1 stud in Roblox's grey and Roblox's orientation (the Wedge slopes down to the front, the Cylinder lies along X). New shapes are placed with their corner on a grid line, so a 1-stud part fills one grid square. MCP: `create_primitive` with `rb_block`, `rb_wedge`, `rb_cornerwedge`, `rb_cylinder`, `rb_sphere` (`size` in studs).
- Library → **🌐 Online Textures**: free textures from **Poly Haven** (about 880) and **ambientCG** (about 2,000), both CC0 (free for any use, including selling, no credit needed). Search, pick a category, hover for a large preview, and click to download and apply the colour, normal and roughness maps to the selected object's slot (roughness becomes the specular map GTA and the Roblox export use; see-through and metal textures are handled). Size 1K/2K/4K; **Real-world size** sets the tile size of box/world-mapped slots to the texture's real size. Downloads are cached; ⋯ → Clear Downloaded Textures frees the space. Cards show which maps a texture has (N normal, S specular from roughness, H height, A transparency, Mt metal), like the GTA textures. Favorites work as in the other tabs. MCP: `online_textures_search`, `online_texture_apply`.
- Roblox mode: the top-right button is now **Game Tools ▾**, where you pick FiveM / GTA V, Roblox or Off (one at a time). Roblox mode puts the floor grid in studs, makes the Roblox Studio export preset the default, and adds a **Roblox** menu: Export to Roblox Studio, Check Triangles & Sizes (objects over 20,000 triangles or 2048 studs) and Grid in Studs. MCP: `roblox_check`.
- Export presets: **Preset → Roblox Studio** in the Export window (MCP: `export` with `preset: "roblox"`). Sizes are written in studs (1 stud = 0.28 m; set Scale Unit to Stud in Studio's 3D Importer), Y up, .glb (each object a MeshPart with its own pivot) or .obj. Meshes over 20,000 triangles are split into compact parts so Studio doesn't simplify them, textures are limited to 1024 px, and the report warns about parts bigger than 2048 studs.
- Roblox SurfaceAppearance maps: the Roblox Studio export also writes a color, normal, roughness and metalness PNG per material into a `<name> textures` folder, with a README saying which MeshPart uses which. Color includes the material's tint and opacity; roughness comes from the material, varied by a GTA specular map if it has one; textures are at most 1024 px. Normal maps are OpenGL style as Roblox wants (**Flip normal map green** if bumps look like dents), and the .glb now carries tangents so Roblox can show them. MCP: `surface_maps`, `flip_normal_green`.
- View → Grid in Studs (also Settings → Grid squares): the floor grid is drawn in Roblox studs and grid snapping moves in studs.

### Fixed
- Roblox export: tinted textured materials (a red valve cover on a shared plastic texture) came into Studio untinted, because Roblox ignores glTF's colour factor when there is a texture. The tint is now baked into the colour texture (in linear space, as the viewport shows it).
- glb/gltf export embedded a full copy of every texture for every material slot using it (a 19-object engine was 264 MB). Each distinct image is now stored once.
- Updating with unsaved changes in another tab asks before the installer starts, and the restart no longer asks a second time.
- Roblox collision preview: right after it was turned on, renders and screenshots could show shapes at the wrong place and size until the next frame.
- Studio live link: the plugin could not connect ("Request to private/reserved IP addresses is not allowed"). It now asks for `localhost`, and Vertex Forge answers on both local addresses (IPv4 and IPv6), still only on this computer.
- `.glb` / `.gltf` export: textures were upside down (mirrored top to bottom) compared with Vertex Forge. Normal-map bumps were already the right way. The Roblox SurfaceAppearance PNGs of a `.glb` export are now turned the same way as the images inside it, so maps you set by hand match the ones Studio fills in.
- Export with Scale and Apply transforms off (e.g. .glb) scaled the objects but not their positions.

### Known issues
- Studio plugin **Keep**: turning an accessory into a Roblox Accessory has not been tried in Studio with the Accessory Fitting Tool yet.
- Car bodies: blueprints have only been tested with clean line art, not with scans or photos.
- Custom doors open but make no sound yet.

## 0.9.0-beta.6

### Added
- File → Open from Another Computer (SSH) and Save to Another Computer (SSH): open and save projects on another computer, e.g. a server. The computers are the Host entries of your SSH config (`~/.ssh/config`), and Windows' own OpenSSH does the transfer, so keys and settings work as in a terminal. Browse its folders and drives, pick a `.vforge` file, and Ctrl+S saves back to it. Sign-in must work without typing a password (a key or ssh-agent). Saving uploads to a temporary file first and keeps the old file as .bak until the new one is in place, so a broken connection never loses the project.

### Security
- Dragging a file or a link onto the window (or a link opening) can no longer replace the app with another page. Such a page would have had full access to your files.
- The local control port (used by Claude through the MCP server) now needs a secret token that only your Windows account can read (`~/.vertex-forge/bridge-<port>.token`), so other programs or other users on the PC cannot drive Vertex Forge. Restart the MCP server (or Claude) after updating.
- FiveM export no longer follows network (`\\computer\share`) or ssh:// source paths stored in a project, which could make Windows sign in to someone else's computer. Texture file names in a game XML can no longer point outside its folder.
- SSH: only computers in your SSH config, and only files you pick in the Open / Save to Another Computer window, are used. Paths with line breaks are refused.
- Work Together: broken or hostile message parts are ignored instead of breaking a message.

### Fixed
- Ctrl+O / File → Open asks before throwing away unsaved changes (it also deleted their auto-save).
- Properties panel: after picking from a dropdown the focus stays on it, so the next keys no longer start tools (G, R, S, X), and dropdowns no longer close when someone else changes the scene.
- Work Together: joining with a code works with many people in the session (the reply goes straight to the host), and clicking Host twice no longer leaves a second connection running.
- Open from Another Computer: Open without a file picked keeps the window open and says so.

## 0.9.0-beta.5

### Added
- Custom doors: model your own door, then FiveM tab → **Door** (Hinged, Sliding, Roll-up or Garage) to make it open in game like the game's doors. The export gives it its own model with a box collision inside and puts its turning point on the hinge for you. **Preview** shows how it will open. Hinge side and collision material can be chosen.

### Changed
- Work together: the host only sends one short code (VF-XXXX-XXXX-XXXX). The friend types it in Join a friend and joins on their own; the host does nothing more and can close the window. The same code works for more friends until the host stops. Two public WebTorrent trackers pass the connection details, sealed with the code. The two-code way is still there (Use two codes instead).
- Collision from selection leaves custom doors out, so the doorway stays open.
- Work together: hiding objects and collections (and Isolate) is now your own. It no longer hides them for the others, and a friend who joins sees everything.

### Fixed
- Properties panel: picking from a dropdown (e.g. FiveM tab → Door) now shows what it adds (Hinge, Collision, Preview) at once, without clicking another object and back.
- Looking around with the mouse no longer sometimes spins the camera far round or straight at the ground when the mouse moves fast (a single bogus mouse jump from the system is now ignored).
- Custom doors: you walked through them and they did not open. Their collision is now written the way of a door that works in game (a composite with the usual collision flags), the model points to that collision (physics dictionary) and uses the same archetype flags. Export again.
- Custom doors looked full bright. A door with no room now goes in the room of the doorway it stands in, and doors get the game doors' archetype flags (with Use Ambient Scale) and vertex colour (about 210, 210, 0).
- Custom doors: more collision materials to choose (Wood polished, Metal solid large). The collision material may decide the door's sound.
- A model whose materials use game textures from two texture dictionaries (e.g. a door with wood and glass) showed random textures that changed with the camera on the second one. That texture is now put inside the model.
- Some game props did not appear in game (e.g. v_ret_fh_shelf_01, v_serv_tvrack, tool boxes, signs): they are defined in the game's interior files, which the game loads only with its own interiors. The export now defines them again in your .ytyp (about 9000 such props are known).
- FiveM tab: the Timecycle list could not be scrolled. It is now the app's own list: scroll it, type to filter, arrow keys and Enter to pick.
- Work together: when the other person moves, turns or scales an object, or changes its material, your copy no longer builds its whole mesh again (a big model froze the view for a moment every time), and an unchanged mesh is not sent again. Building a mesh for the view is also about a third faster, which helps imports and edits on big models.

### Known issues
- Custom doors open but make no sound yet.

## 0.9.0-beta.4

### Added
- Copy and paste objects with Ctrl+C and Ctrl+V, also into another project. Buttons in the Object bar, the Edit menu and right-click.
- Modifiers: effects that change the shape of an object but stay editable. Mirror, Array, Circular array, Bevel, Solidify, Subdivision, Lathe / Screw, Boolean, Wireframe, Twist / Bend / Taper, Round off, Smooth, Noise, Weld, Triangulate, Curve, Skin, Decimate, Scatter on surface, Shrinkwrap, Lattice, Wave, Corrective smooth and Weighted normal. New Modifiers tab: switch them on and off, reorder, copy to other objects, or apply them to the mesh. Exports use the result.
- Outliner: Ctrl+Shift+click selects everything between the last clicked object and the clicked one.
- Line objects (+ Add → Line, or Edges to Line in Edit mode): a path for Curve, or a pipe with Skin. They are not exported by themselves.
- Isolate: Shift+click an eye in the outliner (or Shift+H, the Isolate button, right-click) hides everything else. Do it again to show what was shown before. It is saved with the project.
- Work together: File → Work Together lets a friend join your scene from their own computer by swapping two codes. You both see every change, where the other is looking and what they have selected. Ctrl+Z only undoes your own changes, and an object one of you edits in Edit mode is locked for the other.
- Texture placement editor (U in Edit mode, the Place Texture button, or Material tab → Place texture…): shows the selected faces on their texture. Drag to move the texture, drag corners to scale it, drag the dot to rotate it. Flip, Rotate 90°, Flatten and Fit whole are buttons. For a texture with several pictures in one file, set the parts grid (e.g. 2 × 2) and click the part to use, or draw an area. Faces that shared a world-aligned slot get their own slot, so the rest stays as it was.

### Fixed
- Players and peds looked too bright inside MLOs: rooms were exported without a timecycle, so they got daylight. Rooms now use `int_extlight_none` unless you choose another. New **Timecycle** setting on rooms and **Room timecycle** for the whole MLO (FiveM tab), with the timecycles Rockstar's own interiors use to pick from.
- Collision of MLOs is exported with its rooms. Without them, interiors could disappear when drawing a weapon or playing an emote. The limbo room gets a proper size.

### Changed
- Undo and redo in Edit mode keep the selected faces and vertices.
- Ctrl+C no longer starts slow flight downwards. C still flies down, and Ctrl still slows it while flying.

## 0.9.0-beta.3

### Added
- Links: an object can follow another one when it moves, rotates, scales or is duplicated. The Object tab shows what it is linked to, with Link and Unlink buttons, and the outliner lists linked objects under the one they follow. Dragging objects onto another in the outliner links them; dropping them on Scene unlinks them.
- GTA texture library: marks on each texture show which maps it has (N normal, S specular, H height, D detail, E glow, M mask, A transparency), with their names in the hover preview. New "Only with normal map" filter, and right-click → Apply With Its Normal / Specular Map.

### Changed
- Duplicating objects puts the copy in the same place, selected and ready to move.

### Fixed
- Lights of imported GTA models now move along with their model.

## 0.9.0-beta.2

### Added
- Automatic update check with one-click update, and Help → About.

## 0.9.0-beta.1

- First public beta.
