import { App } from './App.js';

const app = new App();
window.app = app;
app.init().then(async () => {
  app.native?.onOpenFile?.((p) => app.openFromSystem(p));
  const file = await app.native?.startupFile?.();
  const hidden = !!(app.instance.isDefault && await app.native?.background?.hidden());
  await app.startRecovery(hidden);
  if (!app.instance.isDefault) return; // a tab opened by an MCP client starts empty; recovery and updates are the user's tab's
  app.syncBackground();
  if (hidden) { // running for MCP clients: anything that asks the user waits until the window is opened
    await new Promise((resolve) => app.native.background.onShown(resolve));
    await app.backgroundShown();
    app.updates.start();
    return;
  }
  if (!(await app.offerRecovery())) await app.openFromSystem(file);
  app.updates.start();
}).catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;inset:20px;background:#300;color:#fcc;padding:16px;z-index:9999;white-space:pre-wrap">Startup error:\n${e.stack || e}</pre>`);
});
