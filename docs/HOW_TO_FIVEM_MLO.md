# How to make a FiveM MLO with Vertex Forge

This guide takes you from an empty scene to an interior (MLO) you can walk into on your FiveM server. The tool and button names below match the app. Hover over any FiveM tool button to see what it does.

> **MLO in one sentence.** An MLO ("multi-level object") is a custom interior. Its geometry is split into **rooms**, connected by **portals** (doorways), and rooms only draw when you can see them through a portal. Everything below is about building those pieces and exporting them the way GTA expects.

---

## 0. One-time setup

1. **Install and run** Vertex Forge (see the [README](../README.md)): `npm install`, then `npm start`.
2. **Turn on FiveM mode**: click **Game Tools ▾** in the top-right corner and pick **FiveM / GTA V**. This adds a **FiveM** menu, a **FiveM** tab in the properties panel, and object badges in the outliner (ROOM, PORTAL, COL, ENT, LOD, EXT).
3. **Install the converter** so exports come out as binary game files:
   1. On GitHub, open **Releases → gta-tool-latest** (or **Actions → Build GTA helper**) and download `vf-gtatex-win-x64.zip`.
   2. In Vertex Forge, choose **File → Settings → GTA tools → Install converter from zip…**.

   Without the converter, Export Resource writes CodeWalker XML, which you would have to import and save in CodeWalker yourself.
   Map lookups and prop previews need converter **1.3 or newer**. The installed version is shown in **Settings → GTA tools**.
4. **(Recommended) Link your game**: open the Library (`L`) → **GTA V Textures** tab → **Auto-detect** or **Link game folder…**. This gives you texture and prop previews, real props as editable meshes, and map positions. Your game files are only read, never changed.

---

## 1. Plan the interior

Decide on these before you start, then set them in the **FiveM tab → MLO / Scene** section, or with **FiveM → Scene Settings…**:

| Setting | Example | Notes |
|---|---|---|
| **Prefix** | `bpd` | Short, lowercase and unique to your resource. Used for the ytyp and the default MLO/ymap names; the underscore is added for you. Object names are exported as they are. |
| **MLO name** | `bpd_milo_` | The interior archetype name. The `<prefix>_milo_` convention is fine. |
| **Origin (GTA)** | `1812, 4588, 36` | Where the interior sits in the world, in GTA X, Y, Z. You can fill it in later with **Origin from rooms**. |
| **Heading (°)** | `90` | Turns the whole interior in the world. You build it unrotated, and it's rotated in game. |
| **ityp deps** | `v_int_1, v_seating_tables` | Optional. The `.ytyp` files your GTA props need are added on export; only list extra ones here (e.g. props from another resource). |

**Coordinates.** Vertex Forge's viewport is Y-up, but every FiveM tool and setting uses **GTA coordinates (Z-up, metres)**. You can model at the real world location, or near 0,0,0 and set the origin afterwards.

**Grid.** If you build at a real GTA height (for example 36 m up), click **Grid ↥ Selection** (top-right of the viewport) to move the floor grid up to your model. **Grid 0** puts it back.

### Bring in the real surroundings (optional)

Importing the real building or street lets you line up doorways exactly. Use **File → Import** (`Ctrl+I`):

| You have | What to do |
|---|---|
| A model's name (e.g. `cs4_03_hardware`) | Set **From** to *GTA V prop*, type the name, tick **Import at world coordinates**, leave the position blank |
| A CodeWalker model XML (`.ydr.xml`, `.yft.xml`, `.ydd.xml`) | Choose the file, tick the box, leave the position blank |
| A CodeWalker collision XML (`.ybn.xml`) | Choose the file, tick the box, leave the position blank. It arrives as collision objects with their materials. Binary `.ybn` files must be exported as XML in CodeWalker first |
| A CodeWalker map XML (`.ymap.xml`) | Choose the file, tick the box, and set the radius and the maximum number of objects. Everything goes into its own collection |
| A CodeWalker occlusion map (an `occl` `.ymap.xml`) | Choose the file and tick the box. Boxes are blue, meshes are purple. They are for reference only and are never exported |
| A location you already know | Tick the box and type GTA X, Y, Z and the heading |

- With the box ticked and no position, GTA models are looked up in your game's map files. The first lookup indexes the whole map (about a minute); later ones are instant. If the map places a model several times, you choose which one.
- With the box unticked, the import lands where the camera is looking.
- Textures come along automatically: first from the `.dds` files next to the XML, then from your game. Anything not found is listed. If some are still missing, use **Tools → Pull Textures** (or **Pull textures** in the FiveM tab). It works on the selected objects, or on everything if nothing is selected.
- Models inside vanilla interiors can't be looked up, and very common props list only their first 500 placements.

> **Editing the real building:** models and collision imported from CodeWalker XML (`.ydr.xml`, `.ybn.xml`) are treated as *the game's own files*. If you edit one (cut a doorway, delete a collision face), the export writes it under its **original name** so it replaces the game's. If you don't edit it, it isn't exported. To use one as a model of your own instead, set **GTA file** to *Own model* in the FiveM tab.
>
> Collision usually comes in several objects that overlap, so a doorway may need opening in more than one. Select each in turn and look for faces across the opening.
>
> **Important:** tick **Skip export** (Object tab → Visibility) on other reference objects, such as vanilla props imported by name, or they will be exported as part of your MLO.

Use **collections** to keep things tidy: **+ Collection** in the outliner, then drag objects in or press `M`. The eye icon hides a whole collection. `Shift`+click an eye to hide everything else, and again to bring it back. Hiding alone does **not** stop an object from being exported.

---

## 2. Build the walls, floor and roof

Use whatever modelling tools suit you. These are the quickest:

- **Wall with openings…** (FiveM menu, or the Tools section of the FiveM tab). Builds a solid wall with door and window holes, with no cracks. Enter:
  - **Axis**: `x` for a wall running east–west, `y` for north–south.
  - **Centre line**: where the wall sits on the other axis.
  - **Start / End**: along the axis.
  - **Bottom z / Top z**, and **Thickness**.
  - **Openings**: each one is `start,end,bottom,top`, e.g. `1,2,0,2.1` for a door. Separate several with semicolons: `1,2,0,2.1; 3,4,1,2`.
- **Union / Subtract / Intersect** (bottom bar, Edit menu, right-click): select 2 or more solid objects. **Union** makes one solid and removes the hidden insides. **Subtract** cuts the others out of the one you selected **last** (e.g. a doorway out of a wall); a solid object gets faces inside the cut, while an open one (terrain, a floor, a one-sided shell) just gets a hole. **Intersect** keeps only the overlap. **Join** just groups meshes without removing anything.
- **Extrude an edge** (`E` in Edit mode with an edge selected): pulls it out into a new face. Move the mouse and click; `X`, `Y` or `Z` locks an axis.
- **Grab** (`G`): the selection follows the mouse until you click. `X`, `Y` or `Z` locks an axis, `Shift` + the key locks the other two, and typing a number sets the distance. `Esc` or right-click cancels.
- **Auto-merge** (above the viewport, Edit mode): vertices you move or extrude onto another vertex or edge are joined to it. **Weld** / **Merge by Distance** does the same afterwards.
- **Snapping** (🧲 above the viewport, or `Shift+Tab`): while you move something with the gizmo, its closest corner jumps to the vertex, edge, midpoint or face under the mouse. Choose what to snap to in the list. Hold `Ctrl` to flip it for one move. With one axis locked, the move lines up with the whole edge under the mouse; turn on **Each** (Edit mode) to line up every selected vertex by itself.
- **Select Similar** (`Shift+G` in Edit mode): pick one wall-top edge, choose **Same Height (Y)**, then `E`, `Y` and a number to raise every wall top together.
- **Loop Cut** (`Ctrl+R` in Edit mode): point at an edge, click, slide the new line, click again. 🧲 Snap lines it up with other geometry; typing a number sets the distance. If it meets faces that aren't four-sided (a filled ceiling, walls with doorways), it makes a straight cut right round everything connected: floor, walls and ceiling. `P` switches between the two.
- **Knife** (`K` in Edit mode): drag a line across the view to slice every visible face under it. Select faces first to slice only those.
- **Add → Cube**, then scale it, for floors, ceilings and roof slabs. In Edit mode (`Tab`), **Extrude** (`E`), **Inset** (`I`) and **Merge faces** (right-click) shape them further.
- Keep walls about **0.2–0.3 m thick** and make floor and roof slabs overlap the walls slightly. Gaps let players see the void.

Every object is a **drawable** by default (one `.ydr` file each). Name them with your prefix, or use **FiveM → Fix Names** later.

### More complex shapes: modifiers

The **Modifiers** tab (or the **Modifiers** button) adds effects that stay editable. They work from top to bottom.

- **Bevel** rounds edges, **Solidify** gives a plane thickness, **Mirror** builds the other half.
- **Array** and **Circular array** repeat a shape: fences, railings, steps, spiral stairs.
- **Lathe / Screw** turns a flat outline into pipes, columns and bowls. In Edit mode move the plane away from its origin first.
- **Twist / Bend / Taper**, **Subdivision**, **Noise**, **Wireframe** (grates) and **Boolean** (cuts another object out, which stays movable: **Hide it** also keeps it out of the export).
- **Skin** turns a Line into a pipe, cable or railing. **Curve** runs an object along a Line: fences, curbs, handrails (**Repeat to fit**). Make the line with **+ Add → Line** or **New line**; in Edit mode press `E` to add points. Lines are not exported by themselves.
- **Scatter on surface** spreads copies of an object (rubble, trash, grass). The copies become part of the mesh, so leave collision objects without it. **Shrinkwrap** presses decals and paths onto uneven ground.
- **Lattice** bends an object with a cage (**New cage**), **Wave** makes corrugated sheets, **Corrective smooth** repairs creases after a bend.
- **Decimate** lowers the triangle count, by a share (**Keep**) or to a number (**Triangles**); **Keep creases** 30° keeps the hard lines of machines and furniture. **Weighted normal** below a **Bevel** keeps large faces flat.

The export and collision use the result, so watch the triangle count in the tab. In Edit mode you edit the original mesh and the result is shown in blue. To edit the result itself, for example to texture single faces of it, press **Apply** first. Lengths follow the object's scale: **Apply Transforms** first makes them metres.

### Materials and textures

1. Open the **Material** tab. Use **Add slot from type…** to add *Interior wall*, *Floor*, *Exterior wall*, *Glass*, *Grime decal* and so on. Each type comes with sensible tile sizes and the right GTA shader.
2. In Edit mode, select faces (`3` = face mode), then click **Assign … selected face(s)**, or right-click → **Assign Material**.
3. Keep **UV mode** on **World-aligned** so textures line up seamlessly across walls. Set **Tile size (m)** to how many metres one texture repeat covers.
4. **Textures:** load your own image (**Diffuse → Load…**), or open the Library → **GTA V Textures** tab, search (e.g. "brick") and click a texture to apply it to the selected slot. With your game linked you see the real textures; hover over one for a large view with its size and format. **Embed copy on export** puts the texture inside your model; otherwise the model references the game's own copy.
   - **Free textures from the internet:** Library → **🌐 Online Textures** has thousands of free (CC0) textures from Poly Haven and ambientCG. Click one to download it with its normal and specular map; it is embedded in your model on export like your own images. 1K is enough for most walls and floors and keeps the resource small; with **Real-world size** on, a World-aligned slot gets the texture's real tile size.
   - **Saved materials:** Library → **Materials** has previews of every material type and of your own saved materials. Click to apply (in Edit mode, to the selected faces), or drag onto an object. Save one with **Save to Material Library…** in the Material tab.
   - **Placing a texture exactly:** select the faces in Edit mode and press `U` (or **Place Texture**). The faces are drawn on their texture: drag to move it, drag a corner to scale it, drag the dot to rotate it. For a texture with several pictures in one file (a sign sheet, an atlas), set **Parts** to its grid (e.g. 2 × 2) and click the picture you want, or use **Draw area**. Those faces get their own material slot with stored UVs, so the walls around them stay world-aligned.
5. **Glass**: use the *Glass* type. **Lit signs**: *Lit sign letters* (emissive). **Dirt and streaks**: select wall faces, then right-click → **Make Grime Decal**. This creates a see-through decal 1.5 cm off the wall, so it can't flicker.

**Interior lighting.** Interior meshes are exported with vertex colour Color0 = (0,140,0), the standard interior ambient. To change it, use the **Mesh tab → Vertex colours** section. Full white looks too bright indoors.

---

## 3. Rooms

Each room is a box that encloses part of the interior.

1. Select the geometry of one room (walls, floor, ceiling, furniture).
2. Click **Room from selection** (FiveM Tools) and give it a name, e.g. `lobby`. The box fits around the selection, and those objects are assigned to the room.
   - **From corners:** in Edit mode, select two opposite corners of the room (e.g. a floor corner and the ceiling corner diagonally across), then click the same button. Handy when one shell mesh covers several rooms. If both corners are on the floor, you're asked for the height.
3. Repeat for every room. The rooms of a 3-floor building might be `lobby`, `office_1`, `stairs`, `basement`…
4. **FiveM → Assign Objects to Rooms** assigns anything new to the room whose box contains it. Shells and **Skip export** objects are left alone.

**One shell for the whole interior:** if your walls, floor and ceiling are a single mesh covering several rooms, leave its **Room empty**. It's exported in *limbo* (room 0), so it isn't tied to one room. Put `shell` in its name (e.g. `bpd_shell`); Assign Objects to Rooms skips anything named that way, or reaching into two or more rooms. The export note that it "has no room → attached to limbo" is expected. Windows and doors can stay in limbo too; give props a room.

**Lighting:** each room gets a GTA *timecycle* that decides how bright players, peds and cars are inside. Rooms without one use the **Room timecycle** of the MLO (FiveM tab → MLO / Scene), `int_extlight_none` unless you change it. Pick another for a room in its FiveM tab: click the **Timecycle** box for the ones Rockstar uses, e.g. `mp_exec_office_01` (warm office), `int_extlight_small` (some daylight) or `int_hospital_blue`.

Rooms show as translucent blue boxes. **FiveM → Show/Hide Rooms & Portals** hides them while you work.

---

## 4. Portals (doorways between rooms)

A portal is a flat 4-corner quad that exactly covers an opening. GTA draws a room only when you can see it through a portal.

1. In Edit mode on your shell, select the opening: two opposite corners, all four corners, its edges, or a face that fills it. It should match the opening, not be bigger.
   - Picked only the bottom corners of a doorway? You're asked for the height.
   - For a stairwell, select the corners of the hole in the floor.
   - No corners to pick? Place a quad over the opening (**Add → Plane**), fit it, and select that object instead.
2. Click **Portal from selection** (FiveM Tools), or right-click → **Create Portal From Selection…**. **From room** and **To room** are filled in from the rooms on each side; check them.
   - For a door to the outside, set **To room** to **exterior**. This is an *exit portal*, and every MLO needs at least one.
   - You can pick **exterior** on either side; it's always stored as room → exterior, which works in both directions.
   - Windows to the outside are exit portals too.
3. The **arrow** on each portal shows which way it points, From room → To room: green = correct, red = flipped, yellow = can't tell. The direction (winding) is checked and fixed automatically when you create it. **FiveM → Fix Portal Winding** re-checks all portals.
4. Add a portal for **every** opening between rooms, including stairwells between floors. A missing portal means that room vanishes when you look at it.

---

## 5. Props (furniture and doors)

- **GTA props:** open the Library (`L`) → **GTA V Props** tab (24k vanilla props, by category). With your game linked, each prop shows a preview of its real model; hover for a larger one. Click a prop to drop it where you're looking, or drag it onto a surface.
- **Favorites:** hover over a prop or texture and click its ★ (or right-click → **Add to Favorites**), then find them under **★ Favorites**.
- **Real models:** placed props show their real model (display only; the game uses its own prop, so doors still swing). For older purple markers use FiveM → **Show Real Prop Models**.
- **Editing a vanilla prop:** Shift+click it, or right-click → **Import as Editable Mesh**. You get the real model with its textures as a normal object, which is exported as *your own* model. To simply place a vanilla prop, use the plain click instead.
- **Place entity…** (FiveM Tools): type an archetype name (e.g. `prop_chair_01a`), a position and a heading. It can snap to the ground.
- **Flags:** static furniture uses **1572896** (the default). **Doors must be 0**, or they won't open. The FiveM tab has buttons for both.
- **Which room for a door?** A door between two rooms: either of the two rooms (pick one; Assign Objects to Rooms picks one for you). An exit door: the room inside, or leave it empty (limbo). Every doorway still needs its own portal.
- Turn a prop with the rotate gizmo (`R`), or set **Heading** in the FiveM tab. Rotations are converted for you, and this was confirmed in game.
- The `.ytyp` files that define your props are listed in the manifest for you. The export window shows them, and tells you when a prop comes from a DLC that needs a newer server game build.

Props are markers in the editor (pink boxes); the real model appears in game.

Many game props (shelves, tool boxes, signs, office furniture…) are defined in the game's interior files, which the game loads only with its own interiors. Placed in your MLO such a prop would be invisible, so the export defines it again in your `.ytyp` (the export notes list them). The model and textures still come from the game.

### Your own door

1. Model the door **closed, standing in the doorway**, as big as the opening (e.g. a cube scaled to 1 × 2.1 m and 4 cm thick, then add panels, a handle and a texture with `U`). Keep it one object: join the handle with `Ctrl+J`.
2. FiveM tab → **Door**: *Hinged* (swings), *Sliding* (to the side), *Roll-up* (slides up) or *Garage* (tilts up).
3. **Hinge**: the edge with the hinges, seen from the front. Click **Preview** to watch it open, and switch Left / Right if it opens the wrong way.
4. **Collision**: what it is made of (wood, metal, glass…), for the sounds and bullet holes.
5. Make sure the doorway has a portal. The door goes in the room of that doorway by itself (or give it a room).
6. Make the room collision **without** the door, so the doorway is open in the collision. **Collision from selection** leaves custom doors out for you.

On export the door gets its own model with a box collision inside it (a composite with the usual collision flags, so people, cars and bullets hit it), the turning point GTA needs (the hinge, half way up) and the settings of a door that works in game: archetype flags 604110848 (with Use Ambient Scale, so it is lit like what is around it), vertex colour 0 of about (210, 210, 0) like the game's doors, physics dictionary set to its own name (so the game uses the collision inside the model), special attribute 7 (hinged), 8 (sliding), 10 (roll-up) or 5 (garage), entity flags 0. A door with no room goes in the room of the doorway it stands in; outside every room it would be lit like outdoors (full bright). You don't need to move its origin. Locking, and doors that open by themselves, are done by a door-lock script on your server (it finds the door by its model name and position).

Doors exported before 0.9.0-beta.5 had a box collision without those flags and you walked through them: export again.

One model can use game textures from only one texture dictionary. If its materials use textures from two (e.g. wood from one prop and glass from another), the export puts the others inside the model; before, they were missing in game and showed random textures that changed as the camera moved.

### Lights

Without lights (or lit props) an interior is dark in game.

1. Look at the ceiling where the light should be and choose **+ Add → Bulb Light**, **Spot Light** or **Tube Light**. It is placed on the surface you look at.
2. In the Object tab set the **Colour**, **Brightness** (100% is a normal room light) and **Range**. A spot also has a **Beam** width; rotate it to aim. Select several lights to change them together.
3. Turn on **Night view** there (or **View → Night View**) to see what they do. The viewport doesn't show shadows.
4. **Walls block it** makes the light cast shadows in game, so it stays in its room. Turn it off for small fill lights: shadows cost performance.

Each light belongs to the room it is in (change it under **Room** in the FiveM tab). The export writes one `<prefix>_lights_<room>` model per room.

**Lights of GTA models.** Importing a GTA model (by name, `.ydr.xml` or a map file) adds its lights, linked to the model so they move with it (the **Links** section in the Object tab shows this; **Unlink** to move the model alone). To link your own light to a lamp, select the light, then the lamp, and click **Link**, or drag the light onto the lamp in the outliner. Imported lights are exported when the model is one of your drawables. They are left out when the game shows the model itself (placed entities, unexported scenery, edited GTA files), because it brings its own. Placed entities with **real models** also shine in the viewport.

---

## 6. Collision

Without collision, players fall through the floor and walk through walls.

1. Select the walls, floors and stairs, then click **Collision from selection**. You get one orange collision object that keeps the door holes.
2. Set its **Material** in the FiveM tab (CONCRETE, BRICK, WOOD_SOLID_MEDIUM, GLASS_SHOOT_THROUGH…). To use different materials on different faces, select faces in Edit mode and use the per-face material row.
3. Keep collision simple: about 4k triangles or fewer. Leave out small decorations.

The export writes which room every collision face is in, so leave a collision's **Room empty** unless all of it is in one room. Floors reaching through several rooms are cut at the room boxes (only in the exported file). The game needs this: standing on a floor without a room, the interior can disappear when a script places the player, such as drawing a weapon. Room boxes must reach down to the floor; the export warns about rooms without floor collision.

For an MLO, collision is exported in **local space**, named after the MLO and attached to it, so it moves and rotates with the interior.

---

## 7. Exterior shell (how it looks from the street)

Interior rooms only render through portals, so from outside an MLO looks broken: missing walls and black panels. Fix it with a shell:

1. Click **Exterior shell from rooms** (FiveM Tools). Every face that points *out* of the rooms (outer walls, roof) is copied into one **exterior** object (EXT badge), 2 mm outward.
2. Outside parts that need to be walkable (front steps, ledges): make a collision with **Collision from selection**. Collision made from exterior objects becomes **exterior collision** automatically.
3. The shell is exported as a normal map (`<prefix>_ext`), placed with the same origin and heading as the interior.

---

## 8. LODs (optional)

For big interiors and shells, select an object and click **Generate LODs** to make simplified distance versions. They're hidden in the editor and packed into the same `.ydr`.

---

## 9. Check before exporting

- **Validation** (bottom of the FiveM tab, or **FiveM → Validate…**) lists problems: missing exit portal, rooms with no portals, objects with no room, names that aren't lowercase or lack the prefix, triangle budgets. Click an issue to select the object.
  - One-click fixes: **Fix names**, **Assign rooms**, **Fix portals**.
- **Check mesh (GTA)** finds open edges, cracks (T-junctions), flipped faces and **z-fighting**, the flickering where two faces overlap on the same plane.
- **Nudge z-fighting** pushes overlapping trim, frame and decal faces 2 mm out.
- Finally, set the **Origin** (use **Origin from rooms** if you modelled at the real location) and the **Heading**.

---

## 10. Export

1. **FiveM → Export FiveM Resource…**. Enter a resource folder name (e.g. `bpd_mlo`) and choose where to put it. A folder with that name is made there, and exporting again updates it.
   - Any GTA files you edited are listed; untick one to leave it out. They keep their original names. Unedited ones aren't exported.
   - Nothing is renamed, in the scene or the export, apart from characters GTA doesn't allow. Use **Fix Names** yourself if you want the prefix added.
2. You get:

   ```
   bpd_mlo/
     fxmanifest.lua            # this_is_a_map; requests only the exterior ytyp
     README.txt
     stream/
       bpd.ytyp                # interior archetypes + the MLO (rooms, portals, props)
       bpd_milo_.ymap          # places the interior at the origin / heading
       bpd_milo_.ybn           # interior collision (local, attached to the MLO)
       bpd_*.ydr               # one model per drawable, textures embedded
       bpd_ext.ytyp / .ymap    # exterior shell (if you made one)
       bpd_ext_col.ybn         # exterior collision (world space, if any)
       _manifest.ymf           # tells the game how the interior files depend on each other
     xml_source/               # the same files as CodeWalker XML, for reference / editing
   ```

   If the converter isn't installed, `stream/` contains `.xml` files instead. Import them in CodeWalker (RPF Explorer → Import XML) and save them as binaries.

### Put it on your server

1. Copy the folder into your server's `resources/` directory.
2. Add `ensure bpd_mlo` to `server.cfg`.
3. Restart the server, or run `refresh` then `ensure bpd_mlo` in the server console.
4. Add the interior to your server's `interiorproxies.meta`: **FiveM → Interior Proxies…**, open the file, **Add this MLO**, **Save**.
   - Use one file for the whole server. If it has none, use **New…** in a resource folder.
   - Keep the **Start from** value it already has.
   - If it says the manifest doesn't load the file, click **Fix it**.
   - Restart the server, and have players fully close and reopen FiveM.
5. In game, teleport to the origin and walk in.

---

## Troubleshooting

| What you see | Likely cause | Fix |
|---|---|---|
| Game crashes when the area loads | An interior `.ytyp` is requested in `fxmanifest.lua` | Re-export. Vertex Forge never requests the interior ytyp; don't add it by hand. |
| Walls missing or black from outside | No exterior shell | Step 7. |
| A room disappears when you look at it | Missing portal, or portal winding wrong | Add the portal; **Fix Portal Winding**. |
| Interior is dark or black at night | It has no lights | Add lights (section 5). |
| Interior vanishes when drawing a weapon or playing an emote | Floor collision without a room | Export again with a current version and replace the `.ybn`. Check for "no floor collision" warnings. |
| Interior or players flicker or vanish inside an MLO | It may be missing from `interiorproxies.meta` | **FiveM → Interior Proxies…** → **Add this MLO**. If it stays, check its portals. |
| You can see through the floor at the edges | Gaps between floor and walls | Overlap the slabs; run **Check mesh** for open edges. |
| Flickering stripes on trims, decals or frames | Z-fighting (coplanar faces) | **Nudge z-fighting**, or keep decals 1–2 cm off the wall. |
| Fall through the floor | No collision, or collision missing parts | Step 6. |
| Players and peds look too bright inside | Rooms exported without a timecycle (older exports) | Export again. To change the look, set **Room timecycle** (section 3). |
| Interior looks flat or full-bright | Vertex colour Color0 is white | Leave the default (0,140,0) or paint it in the Mesh tab. |
| Doors won't open | Door entity flags not 0 | Select the door → FiveM tab → **Door (0)**. |
| A prop or door is invisible | Its ytyp isn't loaded, or your server's game build is too old for its DLC | Export again (needed ytyps are added). Check the export window for a required `sv_enforceGameBuild`. For props from another resource, add its ytyp to **ityp deps**. |
| Vertex Forge crashed or closed before saving | Start it again and choose **Recover**, or use **File → Recover Last Session**. Unsaved work is auto-saved every 2 minutes (Settings → Auto-save). |
| Vanilla buildings or props show up twice in game | Imported reference objects were exported | Tick **Skip export** on them and export again. |
| Textures pink or missing | Texture not embedded | Re-export. Vanilla textures set to "reference" need their original dictionary loaded. |

---

## Let Claude help (MCP)

Vertex Forge has an MCP server (see [mcp-server/README.md](../mcp-server/README.md)). With it connected, Claude can build and check MLOs for you with structured tools:

- **Building:** `fivem_wall_with_openings`, `fivem_create_room`, `fivem_create_portal`, `fivem_place_entity`, `fivem_make_collision`, `fivem_make_exterior_shell`.
- **Surroundings and game assets:** `import` (with `world_coords`), `gta_locate`, `gta_place_at_map_location`, `gta_prop_import`, `gta_texture_search`, `gta_texture_apply`.
- **Checking and exporting:** `fivem_validate`, `check_mesh`, `render_view` (a picture of the scene), `fivem_export_resource`.

For example, ask: *"Build a 6×8 m garage room at 1812, 4588, 36 with a roll-up door on the south wall, add an exterior shell, validate and export it to F:\\FiveM\\garage."*
