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

## Tools

- **Scene queries:** `get_scene_info`, `get_object`, `get_mesh_data`, `check_mesh`, `find_faces`, `raycast`, `raycast_down`
- **Creation:** `create_primitive` (cube, plane, grid, cylinder, cone, sphere, torus), `create_box`, `create_mesh`
- **Object edits:** `delete_objects`, `duplicate_object`, `set_transform`, `rename_object`, `set_visibility`,
  `set_material`, `set_props`, `select`, `join_objects`, `apply_transforms`, `origin_to_geometry`, `set_shading`
- **Mesh editing:** `mesh_edit` (extrude, inset, delete_faces, delete_verts, subdivide, flip, recalc_normals,
  merge_by_distance, fill, merge, translate)
- **Camera and images:** `get_camera`, `set_camera`, `frame`, `render_view` (returns an image), `screenshot` (returns an image)
- **Files:** `export` (obj/glb/gltf/stl/ply), `import`, `save_project`, `open_project`, `new_scene`
- **App state:** `undo`, `redo`, `get_settings`, `set_setting`, `set_mode`
- **Generic:** `list_commands`, `run_command` (any command, including `fivem_*` extension commands),
  `execute_js` (async JS body with `app`, `THREE`, `log` in scope; returns `{value, logs}`)
