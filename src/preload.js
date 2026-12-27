const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => {
  const listener = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('murli', {
  getState: () => ipcRenderer.invoke('get-state'),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  recentFolders: () => ipcRenderer.invoke('recent-folders'),
  useFolder: (root) => ipcRenderer.invoke('use-folder', root),
  forgetFolder: (root) => ipcRenderer.invoke('forget-folder', root),
  refresh: () => ipcRenderer.invoke('refresh'),
  getTypes: () => ipcRenderer.invoke('get-types'),
  setTypes: (types) => ipcRenderer.invoke('set-types', types),
  search: (query, opts) => ipcRenderer.invoke('search', query, opts),
  paste: () => ipcRenderer.invoke('paste'),
  readPicture: (png) => ipcRenderer.invoke('read-picture', png),
  searchPassage: (text, filters) => ipcRenderer.invoke('search-passage', text, filters),
  openDoc: (rel) => ipcRenderer.invoke('open-doc', rel),
  openInWord: (rel, query) => ipcRenderer.invoke('open-in-word', rel, query),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  problemFiles: () => ipcRenderer.invoke('problem-files'),
  openOriginal: (rel) => ipcRenderer.invoke('open-original', rel),
  showInFolder: (rel) => ipcRenderer.invoke('show-in-folder', rel),
  resultMenu: (rel) => ipcRenderer.invoke('result-menu', rel),
  getUpdates: () => ipcRenderer.invoke('get-updates'),
  updateAction: (action, value) => ipcRenderer.invoke('update-action', action, value),
  onUpdateState: on('update-state'),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  onProgress: on('progress'),
  onFolder: on('folder'),
  onIndexReady: on('index-ready'),
  onSearchText: on('search-text'),
  onAppError: on('app-error'),
});
