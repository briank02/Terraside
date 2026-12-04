import { ipcRenderer, contextBridge } from 'electron'

const api = {
  selectFolder: () => ipcRenderer.invoke('dialog:openDirectory'),
  restoreFolder: (path: string | null) => ipcRenderer.invoke('folder:restore', path),
  readFolder: (path: string) => ipcRenderer.invoke('folder:read', path),
  getImages: (path: string) => ipcRenderer.invoke('folder:getImages', path),
  getCover: (path: string) => ipcRenderer.invoke('folder:getCover', path),
  readLegacyPreferences: () => ipcRenderer.invoke('preferences:readLegacy'),

  minimize: () => ipcRenderer.send('window:minimize'),
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:isMaximized'),
  toggleMaximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),

  onWindowStateChange: (func: (isMaximized: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, isMaximized: boolean) => func(isMaximized)
    ipcRenderer.on('window:state-change', listener)
    return () => ipcRenderer.removeListener('window:state-change', listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
