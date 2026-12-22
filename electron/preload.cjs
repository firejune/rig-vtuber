const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rigVtuber', {
  ready: (info) => ipcRenderer.send('rig-vtuber:ready', info),
  saveCapture: (label, pngDataUrl, json) => ipcRenderer.invoke('rig-vtuber:capture', label, pngDataUrl, json),
});
