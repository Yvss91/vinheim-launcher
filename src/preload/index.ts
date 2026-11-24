import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type ApplicationSaveInput, type LauncherSettings, type MapState, type ReportInput, type UpdateState, type VinheimDesktopApi } from '../shared/contracts'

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
  links: { open: url => ipcRenderer.invoke(IPC.openExternal, url) },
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
  steam: { detect: () => ipcRenderer.invoke(IPC.steamDetect), open: () => ipcRenderer.invoke(IPC.steamOpen) },
  map: {
    state: () => ipcRenderer.invoke(IPC.mapState),
    check: () => ipcRenderer.invoke(IPC.mapCheck),
    download: () => ipcRenderer.invoke(IPC.mapDownload),
    pause: () => ipcRenderer.invoke(IPC.mapPause),
    openFolder: () => ipcRenderer.invoke(IPC.mapOpenFolder),
    onChange: listener => {
      const handler = (_event: IpcRendererEvent, state: MapState): void => listener(state)
      ipcRenderer.on(IPC.mapChanged, handler)
      return () => { ipcRenderer.removeListener(IPC.mapChanged, handler) }
    }
  },
  account: {
    state: refresh => ipcRenderer.invoke(IPC.accountState, refresh === true),
    loginStart: () => ipcRenderer.invoke(IPC.accountLoginStart),
    loginWait: () => ipcRenderer.invoke(IPC.accountLoginWait),
    loginCancel: () => ipcRenderer.invoke(IPC.accountLoginCancel),
    logout: () => ipcRenderer.invoke(IPC.accountLogout),
    application: () => ipcRenderer.invoke(IPC.accountApplication),
    saveApplication: (input: ApplicationSaveInput) => ipcRenderer.invoke(IPC.accountApplicationSave, input),
    report: (input: ReportInput) => ipcRenderer.invoke(IPC.accountReport, input)
  }
}

contextBridge.exposeInMainWorld('vinheim', api)
