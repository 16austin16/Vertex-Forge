const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vfNative', {
  saveDialog: (opts) => ipcRenderer.invoke('dialog:save', opts),
  openDialog: (opts) => ipcRenderer.invoke('dialog:open', opts),
  writeFile: (p, data, encoding) => ipcRenderer.invoke('fs:write', p, data, encoding),
  readFile: (p, encoding) => ipcRenderer.invoke('fs:read', p, encoding),
  exists: (p) => ipcRenderer.invoke('fs:exists', p),
  info: () => ipcRenderer.invoke('app:info'),
  setTitle: (t) => ipcRenderer.invoke('win:title', t),
  onRpc: (handler) => ipcRenderer.on('rpc:call', (_e, msg) => handler(msg)),
  rpcResult: (msg) => ipcRenderer.send('rpc:result', msg),
});
