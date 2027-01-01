'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openFileDialog: () => ipcRenderer.invoke('dialog:openFile'),
  openFolderDialog: () => ipcRenderer.invoke('dialog:openFolder'),
  saveAsDialog: (defaultPath) => ipcRenderer.invoke('dialog:saveAs', { defaultPath }),
  confirm: (options) => ipcRenderer.invoke('dialog:confirm', options),
  ask: (options) => ipcRenderer.invoke('dialog:ask', options),
  searchDirectory: (options) => ipcRenderer.invoke('search:find', options),
  replaceInDirectory: (options) => ipcRenderer.invoke('search:replaceAll', options),
  notice: (options) => ipcRenderer.invoke('dialog:notice', options),
  readFile: (filePath) => ipcRenderer.invoke('file:read', filePath),
  importImage: (docPath, payload) => ipcRenderer.invoke('image:import', { docPath, payload }),
  readClipboardImage: () => ipcRenderer.invoke('image:readClipboard'),
  readClipboardText: () => ipcRenderer.invoke('clipboard:readText'),
  writeClipboardText: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  writeFile: (filePath, content) => ipcRenderer.invoke('file:write', { filePath, content }),
  fileExists: (filePath) => ipcRenderer.invoke('file:exists', filePath),
  watchFile: (filePath, mtimeMs) => ipcRenderer.invoke('watch:file', { filePath, mtimeMs }),
  unwatchFile: (filePath) => ipcRenderer.invoke('unwatch:file', filePath),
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
  },
  onFileChanged: (handler) => {
    const listener = (_, payload) => handler(payload);
    ipcRenderer.on('file:changedExternal', listener);
    return () => ipcRenderer.removeListener('file:changedExternal', listener);
  }
});
