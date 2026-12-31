// CommandRegistry — named, parameterised operations shared by menus, MCP and scripts.
// register({ name, description, params: { key: 'type — description' }, run: async (app, params) => result })
// Results must be JSON-serialisable (MCP returns them to the caller).

/** Material slots can be given by name: numbers shift when slots are added or removed, names don't. */
function slotNumber(app, ref, name) {
  const o = app.sm?.resolve(ref), mats = o?.userData.vf.mats;
  if (!mats) return name; // the command itself says that the object is missing
  let hit = mats.map((m, i) => (m.name === name ? i : -1)).filter((i) => i >= 0);
  if (!hit.length) hit = mats.map((m, i) => (String(m.name || '').toLowerCase() === name.toLowerCase() ? i : -1)).filter((i) => i >= 0);
  if (hit.length > 1) throw new Error(`${o.name} has ${hit.length} materials called "${name}" (slots ${hit.join(', ')}): give the slot number`);
  if (hit.length) return hit[0];
  if (/^\d+$/.test(name)) return +name;
  throw new Error(`${o.name} has no material called "${name}". It has: ${mats.map((m, i) => `${i} ${m.name || '(no name)'}`).join(', ')}`);
}
function slotsByName(app, c, p) {
  if (typeof p.object !== 'string') return p;
  const fix = (x) => (typeof x?.slot === 'string' ? { ...x, slot: slotNumber(app, p.object, x.slot) } : x);
  let q = c.params?.slot && /number/.test(c.params.slot) ? fix(p) : p;
  for (const k of ['where', 'protect']) if (c.params?.[k] && typeof q[k]?.slot === 'string') q = { ...q, [k]: fix(q[k]) };
  return q;
}

export class CommandRegistry {
  constructor(app) {
    this.app = app;
    this.map = new Map();
  }
  register(cmd) {
    if (!cmd.name || !cmd.run) throw new Error('command needs name and run');
    this.map.set(cmd.name, cmd);
  }
  list() {
    return [...this.map.values()].map((c) => ({ name: c.name, description: c.description || '', params: c.params || {}, extension: c.extension || null }));
  }
  async run(name, params = {}) {
    const c = this.map.get(name);
    if (!c) throw new Error(`Unknown command "${name}". Use list_commands to see available commands.`);
    if (c.extension) {
      const ext = this.app.extensions.get(c.extension);
      if (ext && !this.app.extensions.isEnabled(ext)) throw new Error(`Command "${name}" needs the ${ext.name} extension; enable it first (set_setting ${ext.settingKey}=true).`);
    }
    return await c.run(this.app, slotsByName(this.app, c, params || {}));
  }
}
