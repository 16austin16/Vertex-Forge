// Persistent user settings (localStorage) with change events.
import { Events } from './Events.js';

const DEFAULTS = {
  flySpeed: 6,              // m/s
  lookSensitivity: 1.0,
  invertY: false,
  wheelMode: 'dolly',       // 'dolly' | 'speed'
  flyMode: 'free',          // 'free' (fly where you look) | 'horizontal'
  smoothing: true,
  gridSize: 1,              // snap / grid cell (m)
  gridUnit: 'm',            // floor grid squares: 'm' (1 m) | 'stud' (Roblox, 0.28 m)
  gridHeight: 0,            // height (Y) of the floor grid / ground plane for placing objects
  snapOn: false,            // magnet: snap while moving (Ctrl flips it)
  snapTo: 'grid',           // grid | auto | vertex | edge | midpoint | face
  snapEach: false,          // axis-locked snapping in Edit mode moves every vertex to the target by itself
  autoMerge: false,         // weld moved / extruded vertices onto what they touch
  rotateSnap: 15,           // degrees
  showGrid: true,
  nightView: false,
  showWireframe: false,
  backfaceHighlight: false,
  fivemMode: false,         // optional FiveM / GTA V toolset
  robloxMode: false,        // optional Roblox toolset (stud grid, Roblox export); never on with fivemMode
  robloxShowCollision: false, // Roblox → Show Collision
  robloxShowBody: false,    // Roblox → Avatar → Show Reference Body
  robloxBodyScale: 'Normal', // accessory size limits: Normal | Slender | Classic
  fivemPrefix: 'mlo',
  exportUpAxis: 'Z',        // 'Y' | 'Z'
  exportWeldDistance: 0.0001,
  exportFormat: 'obj',
  exportFlipNormalGreen: false, // Roblox maps: invert the normal map's green (for DirectX-style maps)
  exportMaxTexture: 1024,   // export presets: largest texture side (px)
  exportJpeg: true,         // export presets: opaque textures as JPEG
  exportPreset: '',
  onlineSource: 'polyhaven',  // library Online Textures tab: polyhaven | ambientcg
  onlineRes: '1k',            // download size: 1k | 2k | 4k
  onlineRealSize: true,       // box/world UVs: one tile = the texture's real size         // '' (own settings) | a key of EXPORT_PRESETS
  recentFiles: [],
  favProps: [],             // library favorites: prop names
  favTextures: [],          // and texture ids (ytd|name)
  autosaveMinutes: 2,       // crash-recovery copy of unsaved work (0 = off)
  autoUpdate: true,         // look for a newer version at startup
  agentAutoStart: true,     // the MCP server may start the app without a window
  agentKeepOnClose: false,  // closing the window while agents use the app keeps it in the tray
  skipUpdate: null,         // version the user chose to skip
  lastSession: null,        // { file } opened or saved last
  libraryDir: null,          // asset library folder (default: Documents/Vertex Forge Library)
};

export class Settings extends Events {
  /** persist false: changes stay in this tab (tabs opened by MCP clients must not change the user's settings). */
  constructor(key = 'vertex-forge-settings', { persist = true } = {}) {
    super();
    this.key = key;
    this.persist = persist;
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(key) || '{}'); } catch { /* ignore */ }
    this.values = { ...DEFAULTS, ...stored };
  }
  get(k) { return this.values[k]; }
  set(k, v) {
    if (this.values[k] === v) return;
    this.values[k] = v;
    if (this.persist) try { localStorage.setItem(this.key, JSON.stringify(this.values)); } catch { /* ignore */ }
    this.emit('change', k, v);
    this.emit('change:' + k, v);
  }
  all() { return { ...this.values }; }
  defaults() { return { ...DEFAULTS }; }
}
