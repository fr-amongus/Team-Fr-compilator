const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tfcElectron', {
  platform: process.platform,
  listApps: () => ipcRenderer.invoke('tfc:listApps'),
  saveApp: (metadata, files) => ipcRenderer.invoke('tfc:saveApp', metadata, files),
  replaceAppFiles: (appId, metadata, files) =>
    ipcRenderer.invoke('tfc:replaceAppFiles', appId, metadata, files),
  updateAppConfig: (appId, metadata, configScriptBase64) =>
    ipcRenderer.invoke('tfc:updateAppConfig', appId, metadata, configScriptBase64),
  deleteApp: (appId) => ipcRenderer.invoke('tfc:deleteApp', appId),
  verifyApp: (appId) => ipcRenderer.invoke('tfc:verifyApp', appId),
  getLaunchUrl: (appId, entryPoint) =>
    ipcRenderer.invoke('tfc:getLaunchUrl', appId, entryPoint),
  openExternalApp: (url, appName) => ipcRenderer.invoke('tfc:openExternalApp', url, appName),
  getStoragePath: () => ipcRenderer.invoke('tfc:getStoragePath'),
  exportAppFiles: (appId) => ipcRenderer.invoke('tfc:exportAppFiles', appId),
  checkToolchain: (target) => ipcRenderer.invoke('tfc:checkToolchain', target),
  installMissingTools: (target) => ipcRenderer.invoke('tfc:installMissingTools', target),
  buildNativeTarget: (payload) => ipcRenderer.invoke('tfc:buildNativeTarget', payload),
  openExportItem: (targetPath) => ipcRenderer.invoke('tfc:openExportItem', targetPath),
  getAppVersionInfo: () => ipcRenderer.invoke('tfc:getAppVersionInfo'),
  runStartupUpdateCheck: (options) => ipcRenderer.invoke('tfc:runStartupUpdateCheck', options),
  reloadFromDist: () => ipcRenderer.invoke('tfc:reloadFromDist'),
  onUpdateStatus: (callback) => {
    const handler = (_evt, status) => callback(status);
    ipcRenderer.on('tfc:updateStatus', handler);
    return () => ipcRenderer.removeListener('tfc:updateStatus', handler);
  },
  onBuildLog: (callback) => {
    const handler = (_evt, line) => callback(line);
    ipcRenderer.on('tfc:buildLog', handler);
    return () => ipcRenderer.removeListener('tfc:buildLog', handler);
  },
});
