const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rigVtuber', {
  ready: (info) => ipcRenderer.send('rig-vtuber:ready', info),
  setAlwaysOnTop: (on) => ipcRenderer.send('rig-vtuber:on-top', Boolean(on)),
  setShadow: (on) => ipcRenderer.send('rig-vtuber:shadow', Boolean(on)),
  saveCapture: (label, pngDataUrl, json) => ipcRenderer.invoke('rig-vtuber:capture', label, pngDataUrl, json),
});
