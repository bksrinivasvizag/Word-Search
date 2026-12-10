const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => {
  const listener = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('murli', {
  getState: () => ipcRenderer.invoke('get-state'),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  refresh: () => ipcRenderer.invoke('refresh'),
  getTypes: () => ipcRenderer.invoke('get-types'),
  setTypes: (types) => ipcRenderer.invoke('set-types', types),
  search: (query, opts) => ipcRenderer.invoke('search', query, opts),
  openDoc: (rel) => ipcRenderer.invoke('open-doc', rel),
  openInWord: (rel, query) => ipcRenderer.invoke('open-in-word', rel, query),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  onProgress: on('progress'),
  onFolder: on('folder'),
  onIndexReady: on('index-ready'),
  onSearchText: on('search-text'),
  onAppError: on('app-error'),
});
