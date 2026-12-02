// CommandRegistry — named, parameterised operations shared by menus, MCP and scripts.
// register({ name, description, params: { key: 'type — description' }, run: async (app, params) => result })
// Results must be JSON-serialisable (MCP returns them to the caller).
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
    return await c.run(this.app, params || {});
  }
}
