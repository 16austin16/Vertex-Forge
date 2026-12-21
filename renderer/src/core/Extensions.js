// Extensions — optional feature packs (e.g. FiveM mode) that plug into the app.
//
// An extension module default-exports an object:
// {
//   id: 'fivem', name: 'FiveM / GTA V',
//   settingKey: 'fivemMode',               // boolean setting that enables it (optional → always on)
//   init(app) {},                          // once, at startup (register commands here: app.commands.register(...))
//   onEnable(app) {}, onDisable(app) {},
//   menu(app) => [{ label, action|submenu, shortcut }]   // top-level menu shown while enabled
//   panel: { title, render(app, el), show?(app) }  // Properties-panel tab shown while enabled (and show() is not false; re-rendered on selection/scene change)
//   handleKey(app, e) => bool              // return true when the key was handled
//   filterExport(app, obj, opts) => bool   // return false to exclude an object from a generic export
//   decorateOutliner(app, obj) => string|null  // small badge text in the outliner
//   serialize(app) => json, deserialize(app, json)
// }
export class Extensions {
  constructor(app) {
    this.app = app;
    this.list = [];
  }

  async loadBuiltins() {
    const mods = await Promise.allSettled([import('../fivem/index.js'), import('../roblox/index.js'), import('../car/index.js')]);
    for (const m of mods) {
      if (m.status === 'fulfilled' && m.value?.default) this.register(m.value.default);
      else if (m.status === 'rejected') console.warn('[extensions] failed to load', m.reason);
    }
  }

  register(ext) {
    this.list.push(ext);
    try { ext.init?.(this.app); } catch (e) { console.error(`[ext ${ext.id}] init failed`, e); }
    if (ext.settingKey) {
      this.app.settings.on('change:' + ext.settingKey, (on) => {
        try { on ? ext.onEnable?.(this.app) : ext.onDisable?.(this.app); } catch (e) { console.error(e); }
        this.app.events.emit('extensions');
      });
      if (this.isEnabled(ext)) ext.onEnable?.(this.app);
    }
  }

  isEnabled(ext) { return !ext.settingKey || !!this.app.settings.get(ext.settingKey); }
  enabled() { return this.list.filter((e) => this.isEnabled(e)); }
  get(id) { return this.list.find((e) => e.id === id); }

  handleKey(e) {
    for (const ext of this.enabled()) if (ext.handleKey?.(this.app, e)) return true;
    return false;
  }

  filterExport(obj, opts) {
    // ask every extension (enabled or not) so its helper objects never leak into generic exports
    for (const ext of this.list) if (ext.filterExport && ext.filterExport(this.app, obj, opts) === false) return false;
    return true;
  }

  serialize() {
    const out = {};
    for (const ext of this.list) if (ext.serialize) out[ext.id] = ext.serialize(this.app);
    return out;
  }

  deserialize(data) {
    for (const ext of this.list) if (ext.deserialize) ext.deserialize(this.app, data[ext.id] ?? null);
  }
}
