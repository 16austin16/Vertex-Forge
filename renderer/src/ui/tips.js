// Hover descriptions for every button, menu item and field, looked up by label when hovered.
// An element's own data-tip always wins. Keys are lower-case labels without shortcuts, "…" or icons;
// "section/label" is used where the same label means different things.

const T = {
  // ---- object tab ----
  'object/name': 'The object\'s name. It becomes the file name on export, so use lowercase and no spaces for GTA.',
  'location': 'Where the object\'s origin is, in metres (Y is up). In Edit mode with something selected, this is the selection\'s position instead. Type sums like 10/3, or Alt+drag to scrub.',
  'rotation': 'Rotation in degrees around X, Y and Z.',
  'transform/scale': 'Size multiplier on each axis. 1 = original size. A negative value mirrors.',
  'dimensions': 'The object\'s real size in metres (X × Y × Z).',
  'apply transforms': 'Bakes the location, rotation and scale into the mesh: it looks the same, but the values reset to 0, 0 and 1 and the origin moves to the world centre. Useful before exporting or after scaling.',
  'apply xform': 'Apply Transforms: bakes the location, rotation and scale into the mesh. It looks the same, but the values reset to 0, 0 and 1.',
  'origin → center': 'Moves the origin (the pivot for moving, rotating and scaling) to the middle of the mesh. The mesh stays where it is.',
  'origin → bottom': 'Moves the origin to the bottom centre of the mesh, so it sits on the ground at its location. Good for props and furniture.',
  'visible': 'Show or hide this object in the viewport. Hidden objects can still be exported; use Skip export to leave them out.',
  'locked': 'Stops the object from being moved by the gizmo or G.',
  'skip export': 'Never export this object. Use it for reference models and imported surroundings.',

  // ---- mesh tab ----
  'smooth': 'Shades the surface smoothly instead of showing flat faces. The geometry is not changed.',
  'auto-smooth': 'Edges sharper than this angle stay hard when smooth shading is on. 30° suits most models; 180° smooths everything.',
  'edit mode': 'Edit the vertices, edges and faces of the active object. (Tab)',
  'merge by distance': 'Welds vertices that are almost in the same place, and joins vertices that lie on an edge to that edge (1 mm). Fixes splits and gaps after importing or joining. In Edit mode, only the selected ones if any are selected.',
  'weld': 'Merge by distance: welds vertices that are almost in the same place, and joins vertices that lie on an edge to that edge (1 mm).',
  'recalc normals': 'Makes every face point outward. Use it when faces look inside-out or invisible. (Shift+N)',
  'recalc': 'Makes every face point outward. Use it when faces look inside-out or invisible.',
  'recalculate normals': 'Makes every face point outward. Use it when faces look inside-out or invisible.',
  'recalculate normals outside': 'Makes every face point outward. Use it when faces look inside-out or invisible.',
  'subdivide': 'Splits each face into four smaller ones (the selected faces, or all of them).',
  'check mesh': 'Looks for problems: open edges, T-junctions, flipped or overlapping faces, duplicate vertices.',
  'extrude': 'Pulls the selected faces out into new geometry, or pulls a selected edge out into a new face. Move the mouse and click to confirm.',
  'extrude edge': 'Pulls the selected edge out into a new face. Move the mouse and click to confirm; X, Y or Z locks an axis.',
  'inset': 'Makes a smaller copy of each selected face inside itself, e.g. for window frames and panels.',
  'inset faces': 'Makes a smaller copy of each selected face inside itself, e.g. for window frames and panels.',
  'fill': 'Makes one face from the selected vertices (3 or more).',
  'merge': 'Joins all selected vertices into one, at their middle.',
  'merge at center': 'Joins all selected vertices into one, at their middle.',
  'merge vertices at center': 'Joins all selected vertices into one, at their middle.',
  'merge faces': 'Joins the selected connected faces into one larger flat face and removes the edges between them.',
  'flip': 'Turns the selected faces (or all faces) around so they face the other way.',
  'flip normals': 'Turns the selected faces (or all faces) around so they face the other way.',
  'similar': 'Selects everything like the selection: same height, same X or Z, same plane, facing the same way, or all open edges.',
  'same height (y)': 'Selects every edge or vertex at the same height. From an open edge (a wall top), only open edges are selected, ready to extrude up.',
  'same height': 'Selects every edge or vertex at the same height. From an open edge (a wall top), only open edges are selected, ready to extrude up.',
  'same x': 'Selects every edge or vertex with the same X position.',
  'same z': 'Selects every edge or vertex with the same Z position.',
  'faces on the same plane': 'Selects every face lying on the same flat plane.',
  'faces facing the same way': 'Selects every face that points the same way.',
  'all open edges': 'Selects every edge that belongs to only one face: wall tops, holes and gaps.',
  'loop cut': 'Adds a line across a run of four-sided faces: point at an edge, click, slide it into place, click again. Works with Snap. For triangles, use the Knife.',
  'knife': 'Drag a line across the view to slice the faces under it. Only selected faces, if any are selected. Shift cuts through hidden faces, Ctrl snaps the angle, and Snap snaps the ends of the line.',
  'triangulate': 'Splits faces with more than three corners into triangles. Export does this by itself, so it is only needed to control the split.',
  'duplicate faces': 'Copies the selected faces within this object. Move the copy with the gizmo or G.',
  'separate': 'Moves the selected faces into a new object.',
  'separate to new object': 'Moves the selected faces into a new object.',
  'make grime decal': 'Copies the selected faces into a decal object just in front of the surface, for dirt and streaks without flickering.',
  'assign material': 'Puts the selected faces on one of this object\'s material slots, or on a new one.',
  'select linked': 'Extends the selection to everything connected to it.',
  'linked': 'Extends the selection to everything connected to it.',
  'select faces facing same way': 'Adds every face that points the same way as the selected ones.',
  'x-ray': 'Lets you see and select vertices, edges and faces behind others.',
  'done': 'Leaves Edit mode.',
  'exit edit mode': 'Goes back to Object mode.',
  'vertex': 'Select and move single corner points. (1)',
  'edge': 'Select and move edges. (2)',
  'face': 'Select and move whole faces. (3)',
  'select mode': 'Choose whether clicking selects vertices, edges or faces.',

  // ---- object actions ----
  'move': 'Grab: the selection follows the mouse until you click. X, Y or Z locks an axis, typing a number sets the distance, Esc cancels.',
  'move gizmo': 'Arrows for moving the selection. Press G to grab it with the mouse instead.',
  'rotate': 'Rings for rotating the selection. Turn on Snap (or hold Ctrl) for fixed steps. (R)',
  'select': 'Select only: hides the move, rotate and scale handles. (V)',
  'toolbar/scale': 'Handles for resizing the selection. (T)',
  'duplicate': 'Makes a copy of the selected objects, or of the selected faces in Edit mode.',
  'join': 'Combines the selected objects into the last one selected. Nothing is removed; use Union to get rid of hidden insides.',
  'join into active': 'Combines the selected objects into the last one selected. Nothing is removed; use Union to get rid of hidden insides.',
  'union': 'Combines the selected solids into one and removes the parts hidden inside.',
  'subtract': 'Cuts the other selected objects out of the last one selected, e.g. a doorway out of a wall. The cutters are removed.',
  'subtract from active': 'Cuts the other selected objects out of the last one selected. The cutters are removed.',
  'intersect': 'Keeps only the part where the selected solids overlap.',
  'hide': 'Hides the selected objects. Show All brings them back.',
  'show all': 'Shows every hidden object.',
  'show all hidden': 'Shows every hidden object.',
  'collection': 'Moves the selected objects into a collection (folder) in the outliner.',
  'move to collection': 'Moves the selected objects into a collection (folder) in the outliner.',
  'delete': 'Deletes the selection. Ctrl+Z brings it back.',
  'edit mesh': 'Edit the vertices, edges and faces of the active object. (Tab)',
  'rename': 'Changes the name.',
  'shade smooth': 'Shades the surface smoothly. The geometry is not changed.',
  'shade flat': 'Shows each face flat, with hard edges.',
  'set origin': 'Moves the pivot point of the object without moving the mesh.',
  'origin to geometry': 'Moves the origin (pivot) to the middle of the mesh. The mesh stays where it is.',
  'origin to geometry center': 'Moves the origin (pivot) to the middle of the mesh. The mesh stays where it is.',
  'origin to bottom': 'Moves the origin to the bottom centre of the mesh, so it sits on the ground at its location.',
  'origin to bottom center': 'Moves the origin to the bottom centre of the mesh, so it sits on the ground at its location.',
  'pull textures': 'Fills in textures an imported GTA model is missing: first from the .dds files beside its XML, then from your linked GTA V. Uses the selection, or everything if nothing is selected.',
  'all': 'Selects everything.',
  'none': 'Clears the selection.',
  'select all': 'Selects everything.',
  'deselect all': 'Clears the selection.',
  '+ add': 'Adds a basic shape where you are looking.',
  'add': 'Adds a basic shape where you are looking.',
  'add primitive': 'Adds a basic shape where you are looking.',
  'insert from library': 'Places one of your saved meshes where you are looking.',
  'save to library': 'Saves the selected objects to your library, to reuse in any project.',
  'save selection to library': 'Saves the selected objects to your library, to reuse in any project.',

  // ---- files ----
  'new': 'Starts an empty scene. Unsaved changes are lost.',
  'open': 'Opens a .vforge project.',
  'save': 'Saves the project. Unsaved work is also auto-saved for crash recovery (Settings → Auto-save).',
  'save as': 'Saves the project under a new name.',
  'recover last session': 'Brings back the previous session\'s auto-save, or reopens the last file if everything was saved.',
  'import': 'Brings in 3D files, GTA models, collision or map XML, or a GTA V prop by name.',
  'export': 'Exports to OBJ, glTF, FBX or other formats. Everything is triangulated and optimised for you.',
  'export selected': 'Exports only the selected objects.',
  'library': 'Your saved meshes and materials, plus GTA V textures and props. (L)',
  'asset library': 'Your saved meshes and materials, plus GTA V textures and props. (L)',
  'open library': 'Your saved meshes and materials, plus GTA V textures and props. (L)',
  'settings': 'Camera, grid, snapping, auto-save, export and GTA options.',
  'camera settings': 'Fly speed, mouse sensitivity and other camera options.',
  'all camera settings': 'Opens Settings, with every camera option.',
  'undo': 'Takes back the last change. (Ctrl+Z)',
  'redo': 'Repeats the change you undid. (Ctrl+Y)',
  'help': 'All controls and shortcuts. (F1)',
  'controls & shortcuts': 'All controls and shortcuts. (F1)',
  'mcp server info': 'How to connect an AI assistant to Vertex Forge.',

  // ---- view ----
  'frame': 'Moves the camera so the selection (or everything) fills the view. (F)',
  'frame selected': 'Moves the camera so the selection (or everything) fills the view. (F)',
  'frame selection': 'Moves the camera so the selection fills the view. (F)',
  'frame all': 'Moves the camera so everything fills the view.',
  'top': 'Look straight down. (Numpad 7)',
  'front': 'Look from the front. (Numpad 1)',
  'right': 'Look from the right. (Numpad 3)',
  'show grid': 'Shows or hides the floor grid.',
  'grid': 'Shows or hides the floor grid.',
  'wireframe': 'Draws every edge on top of the models.',
  'wireframe overlay': 'Draws every edge on top of the models.',
  'highlight backfaces': 'Colours the back of faces, to spot inside-out ones.',
  'backface highlight': 'Colours the back of faces, to spot inside-out ones.',
  'grid to selection': 'Moves the floor grid to the bottom of the selection.',
  'grid height': 'Height of the floor grid, where new objects are placed.',
  'reset grid height': 'Puts the floor grid back at height 0.',
  'object': 'Object mode: select, move and arrange whole objects. (Tab)',
  'edit': 'Edit mode: change the vertices, edges and faces of the active object. (Tab)',
  'mesh': 'Mesh statistics, shading and mesh operations.',
  'material': 'Material slots, textures, UV mapping and vertex colours of the active object.',
  'scene': 'Scene statistics, camera and optional toolsets.',
  'fivem': 'GTA V / FiveM tools: rooms, portals, collision, props, checks and export.',
  'file': 'New, open, save, import and export.',
  'view': 'Camera views, grid and display options.',
  'tools': 'Helpers such as Pull Textures and Check Mesh.',
  'fivem mode': 'Turns the FiveM / GTA V tools on or off: rooms, portals, collision, props, validation and resource export.',
  'enable fivem mode': 'Turns the FiveM / GTA V tools on or off.',

  // ---- settings ----
  'fly speed': 'Camera speed in metres per second. Scroll while looking to change it.',
  'fly speed m/s': 'Camera speed in metres per second. Scroll while looking to change it.',
  'look sensitivity': 'How far the camera turns when you move the mouse.',
  'look sens.': 'How far the camera turns when you move the mouse.',
  'invert y': 'Moving the mouse up looks down.',
  'scroll wheel': 'What the mouse wheel does when you are not looking around.',
  'fly mode': 'Free flies where you look. Horizontal keeps W and S level.',
  'smooth motion': 'Eases the camera in and out instead of stopping instantly.',
  'grid size m': 'Size of a grid square, and the step for grid snapping.',
  'grid height m': 'Height of the floor grid, where new objects are placed.',
  'rotate snap': 'Step for rotating with snapping on.',
  'every minutes': 'How often unsaved work is copied to a recovery file. 0 turns it off. Your own file only changes when you save.',
  'up axis': 'Which way is up in the file. Blender, GTA and CodeWalker use Z; glTF uses Y.',
  'weld distance': 'Vertices closer than this (in metres) are merged on export.',
  'resource prefix': 'Short prefix for exported names, e.g. bpd gives bpd_wall. Avoids clashes with other resources.',

  // ---- export / import ----
  'format/format': 'The kind of file to write.',
  'format': 'The kind of file to write.',
  'objects': 'Export everything visible, or only the selection.',
  'scale': 'Size multiplier.',
  'source/from': 'Import a file, or a GTA V prop straight from your game.',
  'source/file': 'The file to import. Browse opens the last folder you used.',
  'prop name': 'The prop\'s archetype name, e.g. prop_dumpster_01a.',
  'browse': 'Choose a file. Opens the last folder you used.',
  'gta position': 'World position in GTA coordinates (Z is up).',
  'heading': 'Direction in degrees, as in GTA.',
  'around': 'The point to load map objects around.',
  'radius m': 'Only loads map objects within this many metres. 0 = no limit.',
  'max objects': 'Stops after this many objects, so a big map doesn\'t overload the app.',
  'high-res textures': 'Loads full-size textures. Looks better, but slower and uses more memory.',
  'import at world coordinates': 'On: use GTA world coordinates. Off: drop it where the camera is looking.',

  // ---- material tab ----
  'load': 'Choose an image file.',
  'replace': 'Choose a different image.',
  '✕': 'Remove this texture.',
  '×': 'Close.',

  // ---- outliner ----
  '+ new collection': 'Makes a new collection (folder) and moves the selected objects into it.',
  'scene (no collection)': 'Takes the objects out of their collection.',
  'select objects': 'Selects everything in this collection.',
  'move selected here': 'Moves the selected objects into this collection.',
  'new sub-collection': 'Adds a collection inside this one.',
  'isolate': 'Hides every other collection.',
  'delete collection (keep objects)': 'Removes the folder but keeps the objects in it.',
  'delete collection and objects': 'Deletes the folder and every object in it.',

  // ---- library ----
  'insert': 'Places this item in your scene where you are looking.',
  'set category': 'Changes the category this item is listed under.',
  'replace with selection': 'Replaces this saved item with the selected objects.',
  'delete from library': 'Removes this item from your library.',
  'show file': 'Shows the item\'s file in Explorer.',
  'refresh': 'Reads the library again.',
  'open folder': 'Opens the folder in Explorer.',
  'add as new slot': 'Adds this material to the selected object as a new slot.',
  'apply to selected object slot': 'Replaces the highlighted material slot with this material.',
  'apply to selected faces (new slot)': 'Puts this material on the selected faces.',
  'update from selected slot': 'Saves the highlighted slot over this material.',
  'apply (reference vanilla, no copy)': 'Uses the game\'s own texture. Smaller resource, but its texture dictionary must be loaded.',
  'apply (embed copy)': 'Copies the texture into your model. Larger, but always available.',
  'add to favorites': 'Keeps this item in the ★ Favorites category, in every project.',
  'remove from favorites': 'Takes this item out of the ★ Favorites category.',
  '★ favorites': 'The items you marked with a ★.',
  'copy name': 'Copies the name to the clipboard.',
  'copy ytd path': 'Copies the texture dictionary\'s path to the clipboard.',
  'import as editable mesh': 'Brings in the real model with its textures, as your own mesh.',
  'place where looking': 'Places this prop as a marker where you are looking.',
  'auto-detect gta v folder': 'Looks for your GTA V install.',
  'auto-detect': 'Looks for your GTA V install.',
  'link game folder': 'Choose your GTA V folder. It is only read, never changed.',
  'build catalog from game files': 'Lists every texture in your game, so they can be searched. Takes a few minutes.',
  'clear texture cache': 'Deletes the saved texture previews.',
  'locate vf-gtatex.exe': 'Points Vertex Forge at the GTA converter.',
  'restore hidden libraries': 'Shows the library tabs you hid.',
  'category': 'Groups items in the library.',
  'tags': 'Words to find the item by, separated by commas.',
  'library is empty': 'Save a selection to the library first.',

  // ---- FiveM ----
  'set type': 'Marks what the selected objects are: model, collision, room, portal, prop and so on.',
  'clear fivem data': 'Turns the selected objects back into plain meshes.',
  'clear data': 'Turns the selected objects back into plain meshes.',
  'type': 'What the object is in the MLO. Drawable = visible model, collision = what players bump into.',
  'room': 'The room this object belongs to. It decides when the object is drawn.',
  'shader': 'The GTA shader this object exports with.',
  'emissive ×': 'How bright it glows at night.',
  'tris': 'Triangles in this object, against what is sensible for GTA.',
  'lod dist': 'How far away, in metres, the object is still drawn.',
  'lod level': 'Which detail level this is: HIGH, MED, LOW or VLOW.',
  'lod of': 'The detailed object this is a simpler version of.',
  'fivem/material': 'What the surface is made of: footsteps, bullet marks and grip.',
  'from room': 'The room this portal leads from.',
  'to room': 'The room this portal leads to, or outside.',
  'flags': 'GTA flags. 0 is normal for portals and doors; 1572896 is for static furniture.',
  'opacity': 'How see-through it is.',
  'winding': 'Which way the portal faces. It must point from the first room to the second.',
  'fix winding': 'Turns the portal to face the right way.',
  'fix portals': 'Checks every portal and turns any that face the wrong way.',
  'fix portal winding': 'Checks every portal and turns any that face the wrong way.',
  'min (gta)': 'Lowest corner of the room, in GTA coordinates.',
  'max (gta)': 'Highest corner of the room, in GTA coordinates.',
  'select contents': 'Selects everything assigned to this room.',
  'archetype': 'The prop\'s name in GTA, e.g. prop_chair_01a.',
  'pos (gta)': 'Position in GTA coordinates (Z is up).',
  'static (1572896)': 'Flags for furniture that never moves.',
  'door (0)': 'Flags for doors.',
  'show real model': 'Shows the real GTA V model instead of the marker, so you can line it up. The export is the same: the game uses its own prop.',
  'reload model': 'Loads the real model again, for example after changing the archetype.',
  'show real prop models': 'Shows the real GTA V model on every prop marker. The export is the same.',
  'snap to ground': 'Drops the prop onto the surface below it.',
  'apply': 'Applies the choice.',
  'assign rooms': 'Puts every object in the room that contains it.',
  'assign objects to rooms': 'Puts every object in the room that contains it.',
  'origin from rooms': 'Sets the MLO origin to the middle of the rooms.',
  'create room from selection': 'Makes a room that fits around the selected objects and assigns them to it.',
  'create portal from quad': 'Turns the selected 4-corner face into a portal between two rooms.',
  'place entity': 'Places a prop by name, with position, heading and flags.',
  'wall with openings': 'Builds a wall with holes for doors and windows.',
  'make collision from selection': 'Makes a collision copy of the selected objects.',
  'collision material': 'Sets what the selected collision is made of: footsteps, bullet marks and grip.',
  'generate lods': 'Makes simpler copies for far away.',
  'exterior shell from rooms': 'Builds the outside of the building, so it looks solid from the street.',
  'check mesh (gta coords)': 'Looks for problems that show up in game, in GTA coordinates.',
  'nudge z-fighting faces': 'Pushes out faces that overlap and flicker.',
  'nudge coplanar': 'Pushes out faces that overlap and flicker.',
  're-weld & fix normals': 'Welds vertices and makes the shading consistent.',
  'snap boundary to neighbours': 'Closes gaps by moving open edges onto neighbouring meshes.',
  'show/hide rooms & portals': 'Shows or hides room boxes and portals.',
  'show/hide collision': 'Shows or hides collision.',
  'show/hide exterior shell': 'Shows or hides the outside of the building.',
  'show/hide entity markers': 'Shows or hides prop markers.',
  'show/hide lods': 'Shows or hides the simpler distance versions.',
  'fix names': 'Makes names lowercase and adds the resource prefix.',
  'validate': 'Checks the MLO for mistakes before exporting.',
  'scene settings': 'Resource prefix, MLO name and world position.',
  'export fivem resource': 'Builds the whole resource: models, collision, MLO, map placement and manifest.',
  'ok': 'Confirm.', 'cancel': 'Close without doing anything.', 'close': 'Close this window.',

  'toggle edit mode': 'Switches between moving whole objects and editing the mesh. (Tab)',
  'delete faces': 'Deletes the selected faces.',
  'tab/object': 'Name, location, rotation, scale, origin and visibility.',
  'tab/mesh': 'Mesh statistics, shading and mesh operations.',
  'menu/edit': 'Undo, duplicate, join, union, select and origin.',
  'menu/mesh': 'Edit mode tools: extrude, knife, merge, normals and checks.',
  'menu/add': 'Add a basic shape.',
  'menu/help': 'Shortcuts and MCP connection.',
};

const PATTERNS = [
  [/ location$/, 'Where the selection is, in world coordinates (its middle). Type a value to move it there.'],
  [/^slot \d+:/, 'Put the selected faces on this material slot.'],
  [/^new: /, 'Add a new slot of this surface type and put the selected faces on it.'],
  [/^\d+ faces$/, 'Choose a collision material for the selected faces.'],
  [/^[a-z]+(_[a-z]+)+$|^(concrete|brick|tarmac|linoleum|ceramic|grass)$/, 'Set the selected collision to this surface: it decides footsteps, bullet marks and grip.'],
  [/^import as /, 'Bring it into the scene.'],
];
const PRIMS = { cube: 'a box', plane: 'a flat square', cylinder: 'a cylinder', cone: 'a cone', sphere: 'a round ball', uvsphere: 'a round ball', 'uv sphere': 'a round ball', icosphere: 'a ball made of even triangles', 'ico sphere': 'a ball made of even triangles', torus: 'a ring', circle: 'a flat disc', grid: 'a flat grid of squares', pyramid: 'a pyramid', wedge: 'a ramp', stairs: 'a flight of steps', tube: 'a pipe', capsule: 'a capsule', prism: 'a prism' };
const FTYPES = { drawable: 'A visible model.', collision: 'What players and vehicles bump into.', portal: 'An opening between two rooms.', entity: 'A prop placed by name.', lod: 'A simpler version for far away.', exterior: 'The outside of the building.', exterior_col: 'Collision for the outside of the building.' };

export const tipKey = (s) => String(s || '').replace(/[🐢🧲↶↷✔✓＋]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase()
  .replace(/\s*[▾▸]$/, '').replace(/…/g, '').replace(/\s*°$/, '').trim();
const noParens = (k) => k.replace(/\s*\([^)]*\)\s*$/, '').trim();

const HOVER = '[data-tip], [title], button, .vf-row, .item, .tab, .menu, .fivem-toggle';

/** The element whose description applies to a hovered node. */
export const tipTarget = (node) => node?.closest?.(HOVER) || null;

function labelOf(n) {
  if (n.classList.contains('vf-row')) return n.querySelector(':scope > label')?.textContent;
  if (n.classList.contains('item')) return n.firstElementChild?.textContent;
  if (n.classList.contains('menu')) return n.firstChild?.textContent;
  const c = n.cloneNode(true);
  c.querySelectorAll('kbd').forEach((k) => k.remove());
  return c.textContent;
}

/** Description for an element, or null. */
export function tipFor(n) {
  if (n.dataset.tip) return n.dataset.tip;
  const title = n.getAttribute('title') || n.dataset.title || '';
  const label = tipKey(labelOf(n)) || tipKey(title);
  const ctx = n.classList.contains('tb') ? 'toolbar' : n.classList.contains('tab') ? 'tab' : n.classList.contains('menu') ? 'menu' : tipKey(n.closest('.vf-section')?.querySelector('h4')?.textContent || '').replace(/\s*\(\d+\)$/, '');
  if (n.classList.contains('item') && !n.classList.contains('disabled')) {
    const inAdd = n.closest('.popup-dd, .menu, .item');
    if (PRIMS[label] && inAdd) return `Adds ${PRIMS[label]} where you are looking.`;
    if (FTYPES[label]) return FTYPES[label];
  }
  for (const k of [label, noParens(label), tipKey(title), noParens(tipKey(title))]) {
    if (!k) continue;
    const t = T[`${ctx}/${k}`] || T[k];
    if (t) return t;
  }
  for (const [re, t] of PATTERNS) if (re.test(label)) return t;
  return title || null;
}
