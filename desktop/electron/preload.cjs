// Pont minimal et explicite entre la console PC et Electron (contextIsolation activé).
const { contextBridge, ipcRenderer } = require('electron');
const boot = ipcRenderer.sendSync('jarvis:boot');
contextBridge.exposeInMainWorld('jarvisDesktop', {
  adminToken: boot.adminToken,
  platform: process.platform,
  version: boot.version,
  openExternal: (url) => ipcRenderer.invoke('jarvis:open-external', String(url)),
  onConfirmFocus: (cb) => { ipcRenderer.on('jarvis:focus-confirm', (_e, id) => cb(id)); },
});
