# How to make a FiveM MLO with Vertex Forge

This guide takes you from an empty scene to an interior (MLO) you can walk into on your FiveM server. The tool and button names below match the app. Hover over any FiveM tool button to see what it does.

> **MLO in one sentence.** An MLO ("multi-level object") is a custom interior. Its geometry is split into **rooms**, connected by **portals** (doorways), and rooms only draw when you can see them through a portal. Everything below is about building those pieces and exporting them the way GTA expects.

---

## 0. One-time setup

1. **Install and run** Vertex Forge (see the [README](../README.md)): `npm install`, then `npm start`.
2. **Turn on FiveM mode** with the **FiveM Mode** toggle in the top-right corner. This adds a **FiveM** menu, a **FiveM** tab in the properties panel, and object badges in the outliner (ROOM, PORTAL, COL, ENT, LOD, EXT).
3. **Install the converter** so exports come out as binary game files:
   1. On GitHub, open **Releases → gta-tool-latest** (or **Actions → Build GTA helper**) and download `vf-gtatex-win-x64.zip`.
   2. In Vertex Forge, choose **File → Settings → GTA tools → Install converter from zip…**.

   Without the converter, Export Resource writes CodeWalker XML, which you would have to import and save in CodeWalker yourself.
4. **(Optional) Link your game** to use vanilla GTA textures: open the Library (`L`) → **GTA V Textures** tab → **Auto-detect** or **Link game folder…**.

---

## 1. Plan the interior

Decide on these before you start, then set them in the **FiveM tab → MLO / Scene** section, or with **FiveM → Scene Settings…**:

| Setting | Example | Notes |
|---|---|---|
| **Prefix** | `bpd` | Short, lowercase and unique to your resource. Every exported file is named `<prefix>_…`. |
| **MLO name** | `bpd_milo_` | The interior archetype name. The `<prefix>_milo_` convention is fine. |
| **Origin (GTA)** | `1812, 4588, 36` | Where the interior sits in the world, in GTA X, Y, Z. You can fill it in later with **Origin from rooms**. |
| **Heading (°)** | `90` | Turns the whole interior in the world. You build it unrotated, and it's rotated in game. |
| **ityp deps** | `v_int_1, v_seating_tables` | Vanilla `.ytyp` files your props come from, separated by commas. |

**Coordinates.** Vertex Forge's viewport is Y-up, but every FiveM tool and setting uses **GTA coordinates (Z-up, metres)**. You can model at the real world location, or near 0,0,0 and set the origin afterwards.

**Grid.** If you build at a real GTA height (for example 36 m up), click **Grid ↥ Selection** (top-right of the viewport) to move the floor grid up to your model. **Grid 0** puts it back.

---

## 2. Build the walls, floor and roof

Use whatever modelling tools suit you. These are the quickest:

- **Wall with openings…** (FiveM menu, or the Tools section of the FiveM tab). Builds a solid wall with door and window holes, with no cracks. Enter:
  - **Axis**: `x` for a wall running east–west, `y` for north–south.
  - **Centre line**: where the wall sits on the other axis.
  - **Start / End**: along the axis.
  - **Bottom z / Top z**, and **Thickness**.
  - **Openings**: one per line as `start,end,bottom,top`, e.g. `1,2,0,2.1` for a door.
- **Add → Cube**, then scale it, for floors, ceilings and roof slabs. In Edit mode (`Tab`), **Extrude** (`E`), **Inset** (`I`) and **Merge faces** (right-click) shape them further.
- Keep walls about **0.2–0.3 m thick** and make floor and roof slabs overlap the walls slightly. Gaps let players see the void.

Every object is a **drawable** by default (one `.ydr` file each). Name them with your prefix, or use **FiveM → Fix Names** later.

### Materials and textures

1. Open the **Material** tab. Use **Add slot from type…** to add *Interior wall*, *Floor*, *Exterior wall*, *Glass*, *Grime decal* and so on. Each type comes with sensible tile sizes and the right GTA shader.
2. In Edit mode, select faces (`3` = face mode), then click **Assign … selected face(s)**, or right-click → **Assign Material**.
3. Keep **UV mode** on **World-aligned** so textures line up seamlessly across walls. Set **Tile size (m)** to how many metres one texture repeat covers.
4. **Textures:** load your own image (**Diffuse → Load…**), or open the Library → **GTA V Textures** tab, search (e.g. "brick") and click a texture to apply it to the selected slot.
5. **Glass**: use the *Glass* type. **Lit signs**: *Lit sign letters* (emissive). **Dirt and streaks**: select wall faces, then right-click → **Make Grime Decal**. This creates a see-through decal 1.5 cm off the wall, so it can't flicker.

**Interior lighting.** Interior meshes are exported with vertex colour Color0 = (0,140,0), the standard interior ambient. To change it, use the **Mesh tab → Vertex colours** section. Full white looks too bright indoors.

---

## 3. Rooms

Each room is a box that encloses part of the interior.

1. Select the geometry of one room (walls, floor, ceiling, furniture).
2. Click **Room from selection** (FiveM Tools) and give it a name, e.g. `lobby`. The box fits around the selection, and those objects are assigned to the room.
3. Repeat for every room. The rooms of a 3-floor building might be `lobby`, `office_1`, `stairs`, `basement`…
4. **FiveM → Assign Objects to Rooms** assigns anything new to the room whose box contains it.

Rooms show as translucent blue boxes. **FiveM → Show/Hide Rooms & Portals** hides them while you work.

---

## 4. Portals (doorways between rooms)

A portal is a flat 4-corner quad that exactly covers an opening. GTA draws a room only when you can see it through a portal.

1. Make a quad over the opening, e.g. **Add → Plane**, then rotate and scale it to fill the doorway. It should match the opening, not be bigger.
2. Select it and use **Portal from quad**. Choose **From room** and **To room**.
   - For a door to the outside, set **To room** to **exterior**. This is an *exit portal*, and every MLO needs at least one.
   - Windows to the outside are exit portals too.
3. The direction (winding) is checked and fixed automatically. **FiveM → Fix Portal Winding** re-checks all portals.
4. Add a portal for **every** opening between rooms, including stairwells between floors. A missing portal means that room vanishes when you look at it.

---

## 5. Props (furniture and doors)

- **GTA props:** open the Library (`L`) → **GTA V Props** tab (24k vanilla props, by category). Click a prop to drop it where you're looking, or drag it onto a surface.
- **Place entity…** (FiveM Tools): type an archetype name (e.g. `prop_chair_01a`), a position and a heading. It can snap to the ground.
- **Flags:** static furniture uses **1572896** (the default). **Doors must be 0**, or they won't open. The FiveM tab has buttons for both.
- Turn a prop with the rotate gizmo (`R`), or set **Heading** in the FiveM tab. Rotations are converted for you, and this was confirmed in game.
- Add the vanilla `.ytyp` each prop comes from to **ityp deps** (step 1), so the game loads it first.

Props are markers in the editor (pink boxes); the real model appears in game.

---

## 6. Collision

Without collision, players fall through the floor and walk through walls.

1. Select the walls, floors and stairs, then click **Collision from selection**. You get one orange collision object that keeps the door holes.
2. Set its **Material** in the FiveM tab (CONCRETE, BRICK, WOOD_SOLID_MEDIUM, GLASS_SHOOT_THROUGH…). To use different materials on different faces, select faces in Edit mode and use the per-face material row.
3. Keep collision simple: about 4k triangles or fewer. Leave out small decorations.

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

1. **FiveM → Export FiveM Resource…** and pick an empty folder named after your resource, e.g. `bpd_mlo`.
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
4. In game, teleport to the origin and walk in.

---

## Troubleshooting

| What you see | Likely cause | Fix |
|---|---|---|
| Game crashes when the area loads | An interior `.ytyp` is requested in `fxmanifest.lua` | Re-export. Vertex Forge never requests the interior ytyp; don't add it by hand. |
| Walls missing or black from outside | No exterior shell | Step 7. |
| A room disappears when you look at it | Missing portal, or portal winding wrong | Add the portal; **Fix Portal Winding**. |
| You can see through the floor at the edges | Gaps between floor and walls | Overlap the slabs; run **Check mesh** for open edges. |
| Flickering stripes on trims, decals or frames | Z-fighting (coplanar faces) | **Nudge z-fighting**, or keep decals 1–2 cm off the wall. |
| Fall through the floor | No collision, or collision missing parts | Step 6. |
| Interior looks flat or full-bright | Vertex colour Color0 is white | Leave the default (0,140,0) or paint it in the Mesh tab. |
| Doors won't open | Door entity flags not 0 | Select the door → FiveM tab → **Door (0)**. |
| A prop is invisible | Its vanilla ytyp isn't loaded | Add it to **ityp deps**. |
| Textures pink or missing | Texture not embedded | Re-export. Vanilla textures set to "reference" need their original dictionary loaded. |

---

## Let Claude help (MCP)

Vertex Forge has an MCP server (see [mcp-server/README.md](../mcp-server/README.md)). With it connected, Claude can build and check MLOs for you with structured tools:

- **Building:** `fivem_wall_with_openings`, `fivem_create_room`, `fivem_create_portal`, `fivem_place_entity`, `fivem_make_collision`, `fivem_make_exterior_shell`.
- **Checking and exporting:** `fivem_validate`, `check_mesh`, `render_view` (a picture of the scene), `fivem_export_resource`.

For example, ask: *"Build a 6×8 m garage room at 1812, 4588, 36 with a roll-up door on the south wall, add an exterior shell, validate and export it to F:\\FiveM\\garage."*
