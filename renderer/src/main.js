import { App } from './App.js';

const app = new App();
window.app = app;
app.init().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;inset:20px;background:#300;color:#fcc;padding:16px;z-index:9999;white-space:pre-wrap">Startup error:\n${e.stack || e}</pre>`);
});
