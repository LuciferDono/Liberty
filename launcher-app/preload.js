'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Only these channels exist. Main validates every argument again.
const CHANNELS = new Set([
  'state:get', 'hw:detect', 'settings:set', 'settings:recommend', 'settings:reset',
  'setup:pickFolder', 'setup:setExe', 'setup:browseEngine', 'setup:migrate',
  'play:start', 'job:stop', 'shaders:start', 'shaders:cacheSize', 'shaders:clearPipelines',
  'controls:openIni', 'controls:userCopy', 'controls:useBundled',
  'saves:list', 'saves:backup', 'saves:restore', 'folder:open', 'log:openLast',
  'dev:pickInputScript', 'dev:clearInputScript', 'dev:preview', 'dev:copyDiagnostics',
]);

contextBridge.exposeInMainWorld('liberty', {
  call: (channel, arg) => (CHANNELS.has(channel) ? ipcRenderer.invoke(channel, arg) : Promise.reject(new Error('unknown channel'))),
  onEvent: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('evt', (_e, msg) => cb(msg));
  },
});
