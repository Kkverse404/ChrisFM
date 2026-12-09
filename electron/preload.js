const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('chrisDesktop', {
  isDesktop: true,
  minimize: () => ipcRenderer.invoke('win:minimize'),
  close: () => ipcRenderer.invoke('win:close'),
  togglePin: () => ipcRenderer.invoke('win:toggle-pin'),
  setWindowMode: (mode) => ipcRenderer.invoke('win:set-mode', mode),
  getWindowMode: () => ipcRenderer.invoke('win:get-mode'),
  setMiniMode: (enabled) => ipcRenderer.invoke('win:set-mini', Boolean(enabled)),
  setSlimbarExpanded: (expanded) => ipcRenderer.invoke('win:set-slimbar-expanded', Boolean(expanded)),
  setExitOnClose: (enabled) => ipcRenderer.invoke('win:set-exit-on-close', Boolean(enabled)),
  onWindowModeChanged: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, mode) => cb(mode);
    ipcRenderer.on('window-mode-changed', listener);
    return () => ipcRenderer.removeListener('window-mode-changed', listener);
  },
  onMiniModeChanged: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, enabled) => cb(Boolean(enabled));
    ipcRenderer.on('mini-mode-changed', listener);
    return () => ipcRenderer.removeListener('mini-mode-changed', listener);
  },
  onPowerResume: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('power-resume', listener);
    return () => ipcRenderer.removeListener('power-resume', listener);
  },
  onPinChanged: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, pinned) => cb(Boolean(pinned));
    ipcRenderer.on('pin-changed', listener);
    return () => ipcRenderer.removeListener('pin-changed', listener);
  },
  onMediaKey: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, key) => cb(key);
    ipcRenderer.on('media-key', listener);
    return () => ipcRenderer.removeListener('media-key', listener);
  },
});
