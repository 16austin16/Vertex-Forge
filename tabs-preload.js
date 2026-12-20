// Preload of the window's own page, the tab strip (renderer/tabs.html). It can only list, pick and close tabs.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vfTabs', {
  onState: (handler) => ipcRenderer.on('tabs:state', (_e, s) => handler(s)),
  ready: () => ipcRenderer.send('tabs:ready'),
  select: (id) => ipcRenderer.send('tabs:select', id),
  close: (id) => ipcRenderer.send('tabs:close', id),
});
