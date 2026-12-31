# Vertex Forge MCP server

A stdio [MCP](https://modelcontextprotocol.io) server that lets an AI agent (Claude Code, etc.) drive a
running **Vertex Forge** app: inspect the scene, build and edit meshes, render the viewport to images,
import/export and run extension (FiveM) commands.

It talks to the app's local HTTP bridge (`main.js`): `POST http://127.0.0.1:<port>/rpc` with
`{method, params}` and the header `X-VF-Token`, read from `~/.vertex-forge/bridge-<port>.token` (the app writes a new one at every
start; only your Windows account can read it). If the app is not running, the first
tool call starts it in the background (`launch.mjs`: no window, a tray icon) and then goes through. It starts the copy that ran
last (`~/.vertex-forge/app-<port>.json`), else the one this server belongs to. Turn that off in the app (Settings → AI agents)
or with `VF_AUTOSTART=0`; tools then return an error saying the app is closed. `app_window {show?}` tells whether the window is
visible, opens it or hides it.

Coordinates are Y-up metres; rotations are degrees (XYZ Euler).

## Register

Claude Code:

```sh
claude mcp add vertex-forge -- node "F:/3D Model Software/mcp-server/index.mjs"
```

Or in `.mcp.json` (already present at the project root):

```json
{
  "mcpServers": {
    "vertex-forge": {
      "type": "stdio",
      "command": "node",
      "args": ["F:/3D Model Software/mcp-server/index.mjs"]
    }
  }
}
```

## Environment

| Var | Default | Meaning |
| --- | --- | --- |
| `VF_BRIDGE_PORT` | `7878` | Port of the app's HTTP bridge (must match the app's `VF_BRIDGE_PORT`). |
| `VF_AUTOSTART` | | `0` = never start the app by itself. |

Each call times out after ~130 s.

## Tabs (parallel agents)

The window can hold several independent editors as tabs. `instance_create {name?, show?}` opens one in the background and
returns `{instance_id}`; every other tool takes an optional `instance_id` and runs in that tab (own scene, undo, camera,
project, render_view and export). Without it, a tool runs in the user's own tab, as before. `instance_list` →
`[{instance_id, name, default, active, busy, file, dirty, ready}]`; `instance_close {instance_id}` (never the user's tab;
asks the user if the tab has unsaved changes and fails if they keep it); `instance_show {instance_id}` brings a tab to the
front. Bridge: `POST /rpc {method, params, instance_id}`; the `instance_*` methods are handled by the main process.
The Roblox Studio live link belongs to one tab at a time.

After a restart of Vertex Forge (an update, for example), the first call with an old `instance_id` opens that tab again with
its last auto-save, or its saved project, and returns an error that says so; that call is not carried out. Look at the scene
and go on with the same `instance_id`. Tabs are remembered for 7 days, until they are closed.

## Updates

`app_update {check?, open?}` tells whether a newer Vertex Forge is out, and never installs anything:

```json
{ "version": "0.9.0-beta.8", "update": { "version": "0.9.0-beta.9", "name": "…", "page": "https://github.com/…", "size": 123456789, "notes": "…", "skipped": false },
  "can_install": true, "downloaded": false, "restart_needed": false, "mcp_restart_needed": false, "checked_at": "2026-12-31T09:39:18.423Z", "check_automatically": true, "running": true, "window_visible": false, "agents_active": 0 }
```

`update` is null when there is none. `skipped`: the user chose not to hear about that version. `agents_active`: tabs used in
the last 5 minutes. `restart_needed`: the app's files were replaced since it started (a new version copied in by hand), so it
still runs the old code; `mcp_restart_needed` is the same for the MCP server. Vertex Forge looks by itself every 4 hours while it runs; `check: true` looks now (at most every 5
minutes). Asking doesn't start the app or keep it running: while it is closed, the answer is what it last knew, with
`running: false`. `open: true` opens the update window, where the user decides.

## Patches on a surface (`lay_patch`, `check_patch`)

```json
{ "on": "Hood", "center": [-0.35, 0.95, -1.6], "size": [0.4, 0.3], "shape": "round", "direction": [0, -1, 0], "name": "Rust", "material": { "name": "Rust", "color": "#7a3b12" } }
```

The patch is a piece of the surface itself, moved out by `offset` (1 mm). Instead of `center` and `size`, give an `outline` of world points, or `patch`:
the name of an existing patch, which is laid again with its own outline, texture placement and materials. `covers` tells how much of
the shape found surface: a patch ends at edges bent more than `max_angle` (40°), at steps and at the end of the object; `all_areas: true` also takes the
pieces beyond them. `check_patch {patch, on, max_gap, min_gap}` measures any patch, however it was made.

## Tools

Every app command is a tool, next to the `instance_*` tab tools and `app_window`. The hand-written ones in `index.mjs` have the most detailed
descriptions; every other command gets a typed tool from `commands.json`, the app's own command list. After adding or
changing a command in the app, refresh that file with the app open:

```
node mcp-server/sync-commands.mjs        # or: node mcp-server/sync-commands.mjs <bridge port>
```

and restart the MCP server (in Claude Code: `/mcp` → reconnect). A hand-written tool also gets any parameter the app
lists that its schema lacks.

- **Scene queries:** `get_scene_info`, `get_object`, `get_mesh_data`, `check_mesh`, `check_model` (every fault, whole scene), `mark_intended` (leave something out of it), `check_views` (slits, back faces, hidden parts showing), `check_patch`, `measure` (rays, a line or a grid in one call), `find_faces`, `raycast`, `raycast_down`
- **Many steps in one call:** `batch`; see below
- **Creation:** `create_primitive` (cube, plane, grid, cylinder, cone, sphere, torus, line; Roblox parts rb_block, rb_wedge, rb_cornerwedge, rb_cylinder, rb_sphere), `create_box`, `create_mesh`, `create_light`, `set_light`, `list_lights`, `make_decal`, `lay_patch`
- **Object edits:** `delete_objects`, `duplicate_object`, `set_transform`, `rename_object`, `set_visibility`,
  `set_material`, `set_props`, `select`, `join_objects`, `apply_transforms`, `origin_to_geometry`, `set_shading`
- **Mesh editing:** `mesh_edit` (extrude, inset, delete_faces, delete_verts, subdivide, flip, recalc_normals,
  merge_by_distance, fill, merge, translate, merge_faces, triangulate, separate, loop_cut, extrude_edges, slice),
  `boolean`, `nudge_coplanar`, `snap_boundary`, `recompute_normals_region`, `edit_vertices`, `smooth_area`, `mirror_half`, `reduce_mesh`, `uv_place` (one part, or many with `placements`), `uv_bake`, `vertex_color_paint`, `vertex_color_view`
- **Modifiers:** `add_modifier`, `apply_modifiers`, `list_modifiers`, `make_lattice_cage`, `move_modifier`, `remove_modifier`, `set_modifier`
- **Materials and textures:** `external_libraries_list`, `external_library_search`, `gta_texture_apply`, `gta_texture_search`, `gta_textures_status`, `material_add`, `material_assign`, `material_library_apply`, `material_library_list`, `material_library_save`, `material_list`, `material_remove`, `material_set`, `material_types`, `online_texture_apply`, `online_textures_search`, `pull_textures`
- **Objects and organising:** `collection_create`, `collection_delete`, `collection_list`, `collection_move`, `collection_set`, `copy_objects`, `isolate`, `link_objects`, `list_links`, `paste_objects`, `unlink_objects`
- **Library:** `library_delete`, `library_insert`, `library_list`, `library_save`
- **GTA V / FiveM:** `gta_locate`, `gta_place_at_map_location`, `gta_prop_import`, `gta_prop_place`, `gta_texture_apply`, `gta_texture_search`, `gta_textures_status`, `interior_proxies`; FiveM mode: `fivem_assign_rooms`, `fivem_check_mesh`, `fivem_clear`, `fivem_create_portal`, `fivem_create_room`, `fivem_door`, `fivem_export_resource`, `fivem_fix_names`, `fivem_fix_portals`, `fivem_generate_lod`, `fivem_get_object`, `fivem_info`, `fivem_list_mlo`, `fivem_make_collision`, `fivem_make_exterior_shell`, `fivem_place_entity`, `fivem_raycast_down`, `fivem_set_collision_material`, `fivem_set_scene`, `fivem_set_transform`, `fivem_set_type`, `fivem_show_models`, `fivem_validate`, `fivem_wall_with_openings`
- **Car bodies:** `car_setup`, `car_blueprint_load`, `car_blueprint_set_view`, `car_curves_extract`, `car_curve_get`, `car_curve_set`, `car_loft`, `car_character_line`, `car_cut_panels`, `car_check_fit` (report + overlay image), `car_info`; see the workflow below
- **Roblox:** `roblox_check`, `roblox_avatar_body`, `roblox_set_accessory`, `roblox_check_accessory`, `roblox_set_material`, `roblox_set_collision`, `roblox_show_collision`, `roblox_live_link`, `roblox_install_plugin`, `export` with `preset: "roblox"`
- **Working together:** `collab_accept`, `collab_host`, `collab_invite`, `collab_join`, `collab_leave`, `collab_status`
- **Camera and images:** `get_camera`, `set_camera`, `frame`, `render_view` (returns an image), `render_views` (several images or one sheet), `view_save`, `view_list`, `view_delete`, `screenshot` (returns an image)
- **Files:** `export` (obj/glb/gltf/stl/ply; `groups` keeps collections as groups in glb/gltf; `textures: true` also writes the textures as files), `import`, `save_project`, `open_project`, `new_scene`
- **App state:** `undo`, `redo`, `get_settings`, `set_setting`, `set_mode`
- **Generic:** `list_commands`, `run_command` (any command, including `fivem_*` extension commands),
  `execute_js` (async JS body with `app`, `THREE`, `log` in scope; returns `{value, logs}`)

## Many steps in one call (`batch`)

```json
{ "label": "Box with a raised top", "steps": [
  { "id": "box", "tool": "create_primitive", "params": { "type": "cube", "name": "Box", "size": 2 } },
  { "id": "top", "tool": "find_faces", "params": { "object": "$box.name", "normal": [0, 1, 0] } },
  { "tool": "mesh_edit", "params": { "object": "$box.name", "op": "extrude", "faces": "$top[].face", "distance": 0.5 } },
  { "tool": "render_views", "params": { "views": ["-z", "+x+y-z"], "sheet": true } }
] }
```

- `$1.name` is a field of step 1's result, `$box.name` of the step with that id, `$top[].face` that field of every item.
- A batch that needs more than 90 seconds goes on by itself, up to 20 minutes: the answer then has `running: true` and a `job` name with how far it is.
  `batch {"job": "b3"}` waits for the result (up to 90 seconds at a time), with `"cancel": true` it stops after the current step.
  Other tools in that tab wait until it is done.
- All steps are checked before the first one runs. If one fails while running, the batch stops; what was done stays,
  or is taken back with `undo_on_error: true`. The whole batch is one undo step.
- At most 500 steps, 90 seconds and 4 picture steps. Other calls to the same tab wait until the batch is done.
- Only scene commands are allowed: nothing that reads or writes files, downloads, changes settings or runs scripts. The
  tool's description has the full list.

`view_save.photo_path` and `render_views.save_dir` take file paths, so they are refused inside a batch.

## Car bodies from blueprints (workflow for agents)

Low-poly car bodies that match a blueprint, measured instead of eyeballed. Use your own tab (`instance_create`) and pass
its `instance_id` to every call. Car space: metres, **Y up, front = −Z** (like Roblox), +X = the car's right side,
ground at y = 0, z = 0 halfway along the length.

1. `car_setup {car, length, width, height, wheelbase, front_overhang, wheel_radius, wheel_width}`: real dimensions
   (width without mirrors; front_overhang = nose to front axle).
2. `car_blueprint_load {path}`: one sheet with the four views. The drawings are found and assigned by shape; check the
   returned `box_m` against the real size (side ≈ length × height). If a view is wrong, pass `views {side:[x,y,w,h], …}`
   (sheet pixels) or fix one with `car_blueprint_set_view {view, rect | nose | fit "axles" + axle_px | offset}`.
   Separate pictures: one call per view with `view: "side"` etc. No blueprint: skip to step 3 with a template.
3. `car_curves_extract {}` (or `{template: "coupe"|"sedan"|"hatchback"|"suv"}`): curves side_top, side_bottom,
   plan_half, front_half, rear_half. Read them with `car_curve_get`.
4. `car_loft {stations: 22, ring: 12}`: one closed, symmetric body with wheel arches (`wheels: true` adds tyres).
5. `car_check_fit {}`: max/mean outline error per view (metres and % of length), worst spot, verdict, and a picture of
   every view over its blueprint (cyan = blueprint, red = mesh). Fix the worst spots with
   `car_curve_set {curve, adjust: [{at, value, radius}]}` (or `points`), then loft and check again. Aim for verdict
   "good" (max ≤ 1 % of length, mean ≤ 0.3 %); blueprint artefacts (mirrors, tyres) can keep the max a little higher.
6. Optional: `car_character_line {name, view: "side", points: [[z, y], …]}` for creases (shoulder line);
   `car_cut_panels {doors: 2|4}` for hood, doors (pivot at the hinge), fenders, bumpers, trunk, roof and glass as
   separate objects with a 6 mm gap; returned `keys` (belt_y, hood_end_z, …) can be overridden with `keys`.
7. `export {path, preset: "roblox"}` (the blueprints, curves and rig are never exported), `save_project`.

Every later `car_loft` redoes the panels and lines from the stored settings, so the steps can be repeated in any order.
