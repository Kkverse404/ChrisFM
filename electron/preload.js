const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('chrisDesktop', {
  isDesktop: true,
  minimize: () => ipcRenderer.invoke('win:minimize'),
  close: () => ipcRenderer.invoke('win:close'),
  togglePin: () => ipcRenderer.invoke('win:toggle-pin'),
  setMiniMode: (enabled) => ipcRenderer.invoke('win:set-mini', Boolean(enabled)),
  setExitOnClose: (enabled) => ipcRenderer.invoke('win:set-exit-on-close', Boolean(enabled)),
  setTheme: (theme) => ipcRenderer.invoke('win:set-theme', theme === 'light' ? 'light' : 'dark'),
  onMiniModeChanged: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, enabled) => cb(Boolean(enabled));
    ipcRenderer.on('mini-mode-changed', listener);
    return () => ipcRenderer.removeListener('mini-mode-changed', listener);
  },
  onMediaKey: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, key) => cb(key);
    ipcRenderer.on('media-key', listener);
    return () => ipcRenderer.removeListener('media-key', listener);
  },
});
