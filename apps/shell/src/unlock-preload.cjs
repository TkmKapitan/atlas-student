// The recovery-password window's one bridge: send a password, or give up. Nothing else reaches
// the page — it runs sandboxed, with no Node and no other Electron API. A sandboxed preload can
// only be CommonJS, hence `require`.
/* global require */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('atlasUnlock', {
  /** @param {string} password */
  submit: (password) => ipcRenderer.invoke('atlas-unlock', String(password)),
  cancel: () => ipcRenderer.send('atlas-unlock-cancel'),
});
