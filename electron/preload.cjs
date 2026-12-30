const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('stocksysDesktop', {
  isDesktop: true,
  platform: process.platform
});
