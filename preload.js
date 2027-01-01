'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openFileDialog: () => ipcRenderer.invoke('dialog:openFile'),
  openFolderDialog: () => ipcRenderer.invoke('dialog:openFolder'),
  saveAsDialog: (defaultPath) => ipcRenderer.invoke('dialog:saveAs', { defaultPath }),
  confirm: (options) => ipcRenderer.invoke('dialog:confirm', options),
  notice: (options) => ipcRenderer.invoke('dialog:notice', options),
  readFile: (filePath) => ipcRenderer.invoke('file:read', filePath),
  writeFile: (filePath, content) => ipcRenderer.invoke('file:write', { filePath, content }),
  fileExists: (filePath) => ipcRenderer.invoke('file:exists', filePath),
  exportPdf: (payload) => ipcRenderer.invoke('export:pdf', payload),
  listDir: (dirPath) => ipcRenderer.invoke('dir:list', dirPath),
  getRecent: () => ipcRenderer.invoke('recent:get'),
  addRecent: (filePath) => ipcRenderer.invoke('recent:add', filePath),
  setTitle: (title) => ipcRenderer.invoke('window:setTitle', title),
  reveal: (filePath) => ipcRenderer.invoke('shell:reveal', filePath),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),

  onMenuAction: (handler) => {
    const listener = (_, action) => handler(action);
    ipcRenderer.on('menu:action', listener);
    return () => ipcRenderer.removeListener('menu:action', listener);
  },
  onOpenPath: (handler) => {
    const listener = (_, filePath) => handler(filePath);
    ipcRenderer.on('app:openPath', listener);
    return () => ipcRenderer.removeListener('app:openPath', listener);
  }
});
