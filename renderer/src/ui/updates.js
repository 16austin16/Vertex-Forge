// Update notice: looks for a newer release on GitHub at startup and every few hours, shows a button in the menu bar,
// and installs it on request (native/updater.js does the work).
import { el } from './dom.js';

const EVERY = 4 * 3600e3;
const mb = (n) => (n / 1048576).toFixed(0) + ' MB';
const plain = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export class Updates {
  constructor(app) {
    this.app = app;
    this.native = app.native?.update || null;
    this.update = null;
    this.canInstall = false;
    this.native?.onOffer?.(() => { this.wanted = true; if (this.started) this.offer(); }); // the tray's Update, or app_update open
  }

  async offer() {
    this.wanted = false; this.offered = true;
    if (!this.showing && !this.busy) await this.check(true);
  }

  async start() {
    if (!this.native) return;
    const r = await this.native.result().catch(() => null);
    if (r === 'ok') this.app.toast(`Updated to version ${(await this.app.native.info()).version}`, 'ok', 6000);
    else if (r) this.app.toast('The update was not installed, so the old version is still here. ' + r, 'error', 12000);
    this.native.onProgress((p) => this.onProgress?.(p));
    this.started = true;
    if (this.wanted) this.offer(); else setTimeout(() => this.check(), 4000);
    // hidden in the tray and opened again: say now what was found meanwhile
    this.app.native.background?.onShown(() => setTimeout(() => this.check(), 1500));
    setInterval(() => this.check(), EVERY);
  }

  /** manual: asked for, so say what was found (or why not). */
  async check(manual = false) {
    if (!this.native) { if (manual) this.app.toast('Restart Vertex Forge to enable updates', 'warn'); return null; }
    if (!manual && (!this.app.settings.get('autoUpdate') || await this.app.native.background?.hidden())) return null; // without a window main.js looks, and the tray icon tells
    try {
      const r = await this.native.check();
      const isNew = r.update && r.update.version !== this.update?.version;
      this.update = r.update; this.canInstall = r.canInstall;
      this.app.ui._buildMenubar();
      if (manual && !r.update) this.app.toast(`Version ${r.current} is the newest`, 'ok');
      else if (manual) await this.show();
      else if (isNew && r.update.version !== this.app.settings.get('skipUpdate')) {
        if (!this.offered && !this.app.ui.modalOpen && this.app.mode === 'object') { this.offered = true; await this.show(); } else this.app.toast(`Version ${r.update.version} is available: see Update in the menu bar`, 'info', 8000);
      }
      return r;
    } catch (e) {
      if (manual) this.app.toast('Could not check for updates: ' + plain(e), 'error', 7000);
      return null;
    }
  }

  /** The menu bar's button, or null. */
  button() {
    if (!this.update) return null;
    const b = el('button', { class: 'vf-btn primary', style: 'margin-right:10px' }, `Update ${this.update.version}`);
    b.dataset.tip = 'A newer version is ready. Click to see what changed and install it.';
    b.addEventListener('click', () => this.show());
    return b;
  }

  async show() {
    const u = this.update, a = this.app;
    if (!u || this.showing) return;
    this.showing = true;
    const body = el('div', { style: 'min-width:460px;max-width:640px' },
      el('div', { style: 'margin-bottom:8px' }, `${u.name} is available. You have ${(await a.native.info()).version}.`),
      el('pre', { style: 'white-space:pre-wrap;user-select:text;max-height:40vh;overflow:auto;font:inherit;margin:0 0 8px' }, u.notes.replace(/\r/g, '').replace(/^#+ /gm, '').replace(/\*\*|`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')),
      el('div', { class: 'vf-hint' }, this.canInstall ? `Downloads ${mb(u.size)} from GitHub, then restarts. Your projects and settings stay.` : 'This copy runs from source. Update it with git pull.'));
    const r = await a.ui.dialog({ title: 'Update available', body, buttons: [
      { label: 'Skip this version', value: 'skip' }, { label: 'Later', value: null },
      ...(this.canInstall ? [{ label: 'Update', value: 'go', primary: true }] : []),
    ] }).finally(() => { this.showing = false; });
    if (r === 'skip') a.settings.set('skipUpdate', u.version);
    if (r === 'go') await this.install();
  }

  async install() {
    const a = this.app;
    if (this.busy) return;
    this.busy = true;
    const bar = el('progress', { max: 1, value: 0, style: 'width:100%' }), text = el('div', { class: 'vf-hint' }, 'Starting the download…');
    let open = true, failed = null;
    this.onProgress = (p) => { bar.value = p.total ? p.got / p.total : 0; text.textContent = p.unpacking ? 'Checked. Unpacking…' : `${mb(p.got)} of ${mb(p.total)}`; };
    let closeBtn;
    const box = a.ui.dialog({ title: 'Downloading update', body: el('div', { style: 'min-width:380px' }, bar, text), buttons: [{ label: 'Cancel', value: 'cancel' }], onOpen: (m) => { closeBtn = m.querySelector('.mf button'); } })
      .then(() => { open = false; if (!this.done) this.native.cancel(); });
    this.done = false;
    try { await this.native.download(); } catch (e) { failed = plain(e); }
    this.done = true;
    this.onProgress = null;
    this.busy = false;
    if (open) { closeBtn.click(); await box; }
    if (failed) { if (failed !== 'Cancelled') a.toast('Update failed: ' + failed, 'error', 10000); return; }
    if (a.sm.history.dirty) {
      const s = await a.ui.dialog({ title: 'Save before updating?', body: el('div', {}, 'The update is downloaded. Vertex Forge restarts to install it, and your scene has unsaved changes.'), buttons: [
        { label: 'Not now', value: null }, { label: "Don't save", value: 'drop' }, { label: 'Save', value: 'save', primary: true }] });
      if (!s) return;
      if (s === 'save' && !(await a.saveProject())) return;
      if (s === 'drop') await a._autosave(); // still offered after the restart
    }
    try { a.toast('Restarting to finish the update…'); if ((await this.native.apply(a.filePath || null)) === false) a.toast('Not updated. The download is kept: click Update to install it later.'); } catch (e) { a.toast('Update failed: ' + plain(e), 'error', 10000); }
  }
}
