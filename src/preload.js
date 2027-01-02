'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('champpick', {
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  swap: (championId) => ipcRenderer.invoke('swap', championId),
  reroll: () => ipcRenderer.invoke('reroll'),
  trollEnable: (on) => ipcRenderer.invoke('troll-enable', on),
  trollReserve: (championId) => ipcRenderer.invoke('troll-reserve', championId),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  setSettings: (patch) => ipcRenderer.invoke('set-settings', patch),
  setMods: (patch) => ipcRenderer.invoke('set-mods', patch),
  setOverlayPos: (pos) => ipcRenderer.send('overlay-pos', pos),
  setTargetPair: (pair) => ipcRenderer.invoke('set-target', pair),
  setBuildSide: (side) => ipcRenderer.invoke('set-side', side),
  toggleCollapse: (titleHeight) => ipcRenderer.send('toggle-collapse', titleHeight),
  onCollapsed: (cb) => ipcRenderer.on('collapsed', (_e, v) => cb(v)),
  onHold: (cb) => ipcRenderer.on('hold', (_e, v) => cb(!!v)),
  fitHeight: (h) => ipcRenderer.send('fit-height', h),
  setPanelWide: (wide) => ipcRenderer.send('panel-wide', wide === true),
  setCollapseShape: (rect) => ipcRenderer.send('collapse-shape', rect),
  dragStart: () => ipcRenderer.send('drag-start'),
  dragMove: (dx, dy) => ipcRenderer.send('drag-move', dx, dy),
  close: () => ipcRenderer.send('close-app'),
});
