# Vertex Forge MCP server

A stdio [MCP](https://modelcontextprotocol.io) server that lets an AI agent (Claude Code, etc.) drive a
running **Vertex Forge** app: inspect the scene, build and edit meshes, render the viewport to images,
import/export and run extension (FiveM) commands.

It talks to the app's local HTTP bridge (`main.js`): `POST http://127.0.0.1:<port>/rpc` with
`{method, params}` and the header `X-VF-Token`, read from `~/.vertex-forge/bridge-<port>.token` (the app writes a new one at every
start; only your Windows account can read it). The app must be running (`npm start` in `F:\3D Model Software`); if it is not,
every tool returns an error saying so.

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

Each call times out after ~130 s.

## Tabs (parallel agents)

The window can hold several independent editors as tabs. `instance_create {name?, show?}` opens one in the background and
returns `{instance_id}`; every other tool takes an optional `instance_id` and runs in that tab (own scene, undo, camera,
project, render_view and export). Without it, a tool runs in the user's own tab, as before. `instance_list` →
`[{instance_id, name, default, active, busy, file, dirty, ready}]`; `instance_close {instance_id}` (never the user's tab;
asks the user if the tab has unsaved changes and fails if they keep it); `instance_show {instance_id}` brings a tab to the
front. Bridge: `POST /rpc {method, params, instance_id}`; the `instance_*` methods are handled by the main process.
The Roblox Studio live link belongs to one tab at a time.

## Tools

Every app command is a tool (140 tools, with the four `instance_*` tab tools). The hand-written ones in `index.mjs` have the most detailed
descriptions; every other command gets a typed tool from `commands.json`, the app's own command list. After adding or
changing a command in the app, refresh that file with the app open:

```
node mcp-server/sync-commands.mjs        # or: node mcp-server/sync-commands.mjs <bridge port>
```

and restart the MCP server (in Claude Code: `/mcp` → reconnect). A hand-written tool also gets any parameter the app
lists that its schema lacks.

- **Scene queries:** `get_scene_info`, `get_object`, `get_mesh_data`, `check_mesh`, `find_faces`, `raycast`, `raycast_down`
- **Creation:** `create_primitive` (cube, plane, grid, cylinder, cone, sphere, torus, line; Roblox parts rb_block, rb_wedge, rb_cornerwedge, rb_cylinder, rb_sphere), `create_box`, `create_mesh`, `create_light`, `set_light`, `list_lights`, `make_decal`
- **Object edits:** `delete_objects`, `duplicate_object`, `set_transform`, `rename_object`, `set_visibility`,
  `set_material`, `set_props`, `select`, `join_objects`, `apply_transforms`, `origin_to_geometry`, `set_shading`
- **Mesh editing:** `mesh_edit` (extrude, inset, delete_faces, delete_verts, subdivide, flip, recalc_normals,
  merge_by_distance, fill, merge, translate, merge_faces, triangulate, separate, loop_cut, extrude_edges, slice),
  `boolean`, `nudge_coplanar`, `snap_boundary`, `recompute_normals_region`, `uv_place`, `uv_bake`, `vertex_color_paint`, `vertex_color_view`
- **Modifiers:** `add_modifier`, `apply_modifiers`, `list_modifiers`, `make_lattice_cage`, `move_modifier`, `remove_modifier`, `set_modifier`
- **Materials and textures:** `external_libraries_list`, `external_library_search`, `gta_texture_apply`, `gta_texture_search`, `gta_textures_status`, `material_add`, `material_assign`, `material_library_apply`, `material_library_list`, `material_library_save`, `material_list`, `material_remove`, `material_set`, `material_types`, `online_texture_apply`, `online_textures_search`, `pull_textures`
- **Objects and organising:** `collection_create`, `collection_delete`, `collection_list`, `collection_move`, `collection_set`, `copy_objects`, `isolate`, `link_objects`, `list_links`, `paste_objects`, `unlink_objects`
- **Library:** `library_delete`, `library_insert`, `library_list`, `library_save`
- **GTA V / FiveM:** `gta_locate`, `gta_place_at_map_location`, `gta_prop_import`, `gta_prop_place`, `gta_texture_apply`, `gta_texture_search`, `gta_textures_status`, `interior_proxies`; FiveM mode: `fivem_assign_rooms`, `fivem_check_mesh`, `fivem_clear`, `fivem_create_portal`, `fivem_create_room`, `fivem_door`, `fivem_export_resource`, `fivem_fix_names`, `fivem_fix_portals`, `fivem_generate_lod`, `fivem_get_object`, `fivem_info`, `fivem_list_mlo`, `fivem_make_collision`, `fivem_make_exterior_shell`, `fivem_place_entity`, `fivem_raycast_down`, `fivem_set_collision_material`, `fivem_set_scene`, `fivem_set_transform`, `fivem_set_type`, `fivem_show_models`, `fivem_validate`, `fivem_wall_with_openings`
- **Roblox:** `roblox_check`, `roblox_avatar_body`, `roblox_set_accessory`, `roblox_check_accessory`, `roblox_set_material`, `roblox_set_collision`, `roblox_show_collision`, `roblox_live_link`, `roblox_install_plugin`, `export` with `preset: "roblox"`
- **Working together:** `collab_accept`, `collab_host`, `collab_invite`, `collab_join`, `collab_leave`, `collab_status`
- **Camera and images:** `get_camera`, `set_camera`, `frame`, `render_view` (returns an image), `screenshot` (returns an image)
- **Files:** `export` (obj/glb/gltf/stl/ply), `import`, `save_project`, `open_project`, `new_scene`
- **App state:** `undo`, `redo`, `get_settings`, `set_setting`, `set_mode`
- **Generic:** `list_commands`, `run_command` (any command, including `fivem_*` extension commands),
  `execute_js` (async JS body with `app`, `THREE`, `log` in scope; returns `{value, logs}`)
