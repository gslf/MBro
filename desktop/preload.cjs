const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mbroDesktop', {
  checkUpdates: () => ipcRenderer.invoke('mbro:check-updates'),
  save: (name, bytes) => ipcRenderer.invoke('mbro:save', name, bytes),
});
