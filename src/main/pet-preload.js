'use strict';

// Мост окна питомца: только рисунок, настроение и мышь. Файлов, настроек и чата здесь нет.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pet', {
  on: (cb) => ipcRenderer.on('pet', (_e, type, data) => cb(type, data)),
  send: (type, data) => ipcRenderer.send('pet', type, data),
});
