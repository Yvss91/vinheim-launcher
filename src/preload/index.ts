import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type LauncherSettings, type MapState, type UpdateState, type VinheimDesktopApi } from '../shared/contracts'

const api: VinheimDesktopApi = {
  window: {
    minimize: () => ipcRenderer.invoke(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.invoke(IPC.windowToggleMaximize),
    close: () => ipcRenderer.invoke(IPC.windowClose)
  },
  app: { info: () => ipcRenderer.invoke(IPC.appInfo) },
  server: { status: () => ipcRenderer.invoke(IPC.serverStatus), address: () => ipcRenderer.invoke(IPC.serverAddress) },
  game: {
    detect: () => ipcRenderer.invoke(IPC.gameDetect),
    install: () => ipcRenderer.invoke(IPC.gameInstall),
    launch: () => ipcRenderer.invoke(IPC.gameLaunch)
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    save: (settings: LauncherSettings) => ipcRenderer.invoke(IPC.settingsSave, settings)
  },
  logs: { export: () => ipcRenderer.invoke(IPC.logsExport) },
  links: { open: url => ipcRenderer.invoke(IPC.openExternal, url), community: () => ipcRenderer.invoke(IPC.linksCommunity) },
  community: { feed: force => ipcRenderer.invoke(IPC.communityFeed, force === true) },
  update: {
    state: () => ipcRenderer.invoke(IPC.updateState),
    install: () => ipcRenderer.invoke(IPC.updateInstall),
    onChange: listener => {
      const handler = (_event: IpcRendererEvent, state: UpdateState): void => listener(state)
      ipcRenderer.on(IPC.updateChanged, handler)
      return () => { ipcRenderer.removeListener(IPC.updateChanged, handler) }
    }
  },
  steam: { detect: () => ipcRenderer.invoke(IPC.steamDetect), open: () => ipcRenderer.invoke(IPC.steamOpen), running: () => ipcRenderer.invoke(IPC.steamRunning) },
  map: {
    state: () => ipcRenderer.invoke(IPC.mapState),
    check: () => ipcRenderer.invoke(IPC.mapCheck),
    download: () => ipcRenderer.invoke(IPC.mapDownload),
    pause: () => ipcRenderer.invoke(IPC.mapPause),
    verify: () => ipcRenderer.invoke(IPC.mapVerify),
    openFolder: () => ipcRenderer.invoke(IPC.mapOpenFolder),
    onChange: listener => {
      const handler = (_event: IpcRendererEvent, state: MapState): void => listener(state)
      ipcRenderer.on(IPC.mapChanged, handler)
      return () => { ipcRenderer.removeListener(IPC.mapChanged, handler) }
    }
  }
}

contextBridge.exposeInMainWorld('vinheim', api)
