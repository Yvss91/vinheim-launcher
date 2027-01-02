import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type MapState, type UpdateState, type VinheimDesktopApi } from '../shared/contracts'

const api: VinheimDesktopApi = {
  window: {
    minimize: () => ipcRenderer.invoke(IPC.windowMinimize),
    close: () => ipcRenderer.invoke(IPC.windowClose)
  },
  server: { status: () => ipcRenderer.invoke(IPC.serverStatus) },
  game: {
    detect: () => ipcRenderer.invoke(IPC.gameDetect),
    install: () => ipcRenderer.invoke(IPC.gameInstall),
    launch: () => ipcRenderer.invoke(IPC.gameLaunch)
  },
  boost: { state: () => ipcRenderer.invoke(IPC.boostState), set: on => ipcRenderer.invoke(IPC.boostSet, on) },
  diag: { state: () => ipcRenderer.invoke(IPC.diagState), set: on => ipcRenderer.invoke(IPC.diagSet, on) },
  links: { open: url => ipcRenderer.invoke(IPC.openExternal, url), community: () => ipcRenderer.invoke(IPC.linksCommunity) },
  update: {
    state: () => ipcRenderer.invoke(IPC.updateState),
    install: () => ipcRenderer.invoke(IPC.updateInstall),
    onChange: listener => {
      const handler = (_event: IpcRendererEvent, state: UpdateState): void => listener(state)
      ipcRenderer.on(IPC.updateChanged, handler)
      return () => { ipcRenderer.removeListener(IPC.updateChanged, handler) }
    }
  },
  steam: { open: () => ipcRenderer.invoke(IPC.steamOpen), running: () => ipcRenderer.invoke(IPC.steamRunning) },
  profile: { state: () => ipcRenderer.invoke(IPC.profileState), link: () => ipcRenderer.invoke(IPC.profileLink), logout: () => ipcRenderer.invoke(IPC.profileLogout) },
  news: { list: () => ipcRenderer.invoke(IPC.newsList), events: () => ipcRenderer.invoke(IPC.newsEvents) },
  content: { get: () => ipcRenderer.invoke(IPC.contentGet) },
  space: { get: () => ipcRenderer.invoke(IPC.spaceGet) },
  shop: {
    get: () => ipcRenderer.invoke(IPC.shopGet),
    buy: offerId => ipcRenderer.invoke(IPC.shopBuy, offerId),
    stop: () => ipcRenderer.invoke(IPC.shopStop),
    creator: code => ipcRenderer.invoke(IPC.shopCreator, code)
  },
  whitelist: {
    state: () => ipcRenderer.invoke(IPC.wlState),
    save: (answers, submit) => ipcRenderer.invoke(IPC.wlSave, { answers, submit }),
    quiz: action => ipcRenderer.invoke(IPC.wlQuiz, action),
    voice: take => ipcRenderer.invoke(IPC.wlVoice, take),
    steam: () => ipcRenderer.invoke(IPC.steamLink)
  },
  report: { send: (text, category) => ipcRenderer.invoke(IPC.reportSend, { text, category }) },
  nanos: { state: () => ipcRenderer.invoke(IPC.nanosState), openBranch: () => ipcRenderer.invoke(IPC.nanosOpenBranch) },
  map: {
    state: () => ipcRenderer.invoke(IPC.mapState),
    download: () => ipcRenderer.invoke(IPC.mapDownload),
    pause: () => ipcRenderer.invoke(IPC.mapPause),
    verify: () => ipcRenderer.invoke(IPC.mapVerify),
    onChange: listener => {
      const handler = (_event: IpcRendererEvent, state: MapState): void => listener(state)
      ipcRenderer.on(IPC.mapChanged, handler)
      return () => { ipcRenderer.removeListener(IPC.mapChanged, handler) }
    }
  }
}

contextBridge.exposeInMainWorld('vinheim', api)
