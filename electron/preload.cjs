const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rigVtuber', {
  ready: (info) => ipcRenderer.send('rig-vtuber:ready', info),
});
