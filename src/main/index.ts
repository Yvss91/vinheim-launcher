import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import path from 'node:path'
import { version as launcherVersion } from '../../package.json'

import { CONNECT_ARGS, DEFAULT_MAP_MANIFEST_URL, IPC, type ApplicationSaveInput, type ReportInput, type ResolvedServer, type ServerChoice, type ServerStatus } from '../shared/contracts'
import { isAllowedExternalUrl, launcherSettingsSchema, resolveGameServer } from '../shared/validation'
import { AccountService } from './services/AccountService'
import { CommunityService } from './services/CommunityService'
import { GameLauncherService } from './services/GameLauncherService'
import { LauncherUpdateService } from './services/LauncherUpdateService'
import { MapService } from './services/MapService'
import { Logger } from './services/Logger'
import { SecureStorageService } from './services/SecureStorageService'
import { ServerStatusService } from './services/ServerStatusService'
import { detectSteamAccount } from './services/SteamAccountService'
import { buildServer, devPorts, SettingsService } from './services/SettingsService'

const logger = new Logger()
const settings = new SettingsService()
const serverStatus = new ServerStatusService()
const gameLauncher = new GameLauncherService()
const community = new CommunityService()
// Compte Discord du joueur (API launcher du panel) : jeton chiffre par safeStorage, liens ouverts seulement vers le panel
const account = new AccountService({
  panelUrl: community.panelUrl,
  store: new SecureStorageService(),
  openExternal: url => { if (!isAllowedExternalUrl(url, community.panelUrl)) throw new Error('Lien refusé.'); return shell.openExternal(url) },
  log: message => void logger.write('warning', message),
  detectSteam: detectSteamAccount
})
let mainWindow: BrowserWindow | null = null
// Map de Vinheim (Cloudflare) posee dans <nanos world>/Assets ; etat pousse a la fenetre a chaque changement
const map = new MapService({
  manifestUrl: process.env.VINHEIM_MAP_MANIFEST_URL || DEFAULT_MAP_MANIFEST_URL,
  gameFolder: () => gameLauncher.installFolder(),
  stateFile: path.join(app.getPath('userData'), 'map-state.json'),
  emit: state => mainWindow?.webContents.send(IPC.mapChanged, state),
  log: message => void logger.write('info', message)
})
const updater = new LauncherUpdateService(state => mainWindow?.webContents.send(IPC.updateChanged, state), message => void logger.write('warning', message))

// Adresse du serveur : celle du site (cache disque compris), sinon celle du build.
// Sur le PC qui heberge le serveur, l'IP publique ne repond souvent pas depuis chez soi : si elle se tait mais
// qu'un serveur repond sur ce PC (memes ports), le launcher l'utilise pour le statut et le bouton Jouer.
// Retenu par serveur (MAIN / DEV), car les deux peuvent tourner ou non sur ce PC.
const hostedHere: Record<ServerChoice, boolean> = { main: false, dev: false }
const LOCAL = '127.0.0.1'

// Serveur choisi dans le launcher (MAIN ou DEV), avant la bascule eventuelle sur ce PC
async function selectedServer(): Promise<ResolvedServer> {
  const [feed, prefs] = await Promise.all([community.feed(), settings.get()])
  return resolveGameServer(feed.data?.gameServer, buildServer(), prefs.gameServer, devPorts())
}

async function currentServer(): Promise<ResolvedServer> {
  const server = await selectedServer()
  return hostedHere[server.choice] && server.host !== LOCAL ? { ...server, host: LOCAL, source: 'local' } : server
}

async function queryStatus(): Promise<ServerStatus> {
  const server = await selectedServer()
  const status = await serverStatus.query(server.host, server.queryPort)
  if (status.online || server.host === LOCAL) { hostedHere[server.choice] = false; return status }
  const local = await serverStatus.query(LOCAL, server.queryPort, 800)
  hostedHere[server.choice] = local.online
  return local.online ? local : status
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280, height: 800, minWidth: 980, minHeight: 640, frame: false, show: false,
    backgroundColor: '#0b0d16', title: 'Vinheim Launcher',
    icon: path.join(__dirname, '../../resources/icon.png'),
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false }
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url, community.panelUrl)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('file:') && !url.startsWith('http://localhost:')) event.preventDefault() })
  if (process.env.ELECTRON_RENDERER_URL) void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
}

function registerIpc(): void {
  ipcMain.handle(IPC.windowMinimize, () => mainWindow?.minimize())
  ipcMain.handle(IPC.windowToggleMaximize, () => mainWindow?.isMaximized() ? mainWindow.unmaximize() : mainWindow?.maximize())
  ipcMain.handle(IPC.windowClose, () => mainWindow?.close())
  ipcMain.handle(IPC.appInfo, () => ({ version: app.isPackaged ? app.getVersion() : launcherVersion, platform: process.platform }))
  ipcMain.handle(IPC.serverStatus, () => queryStatus())
  ipcMain.handle(IPC.serverAddress, () => currentServer())
  ipcMain.handle(IPC.gameDetect, () => gameLauncher.detect())
  ipcMain.handle(IPC.gameInstall, () => gameLauncher.install())
  ipcMain.handle(IPC.gameLaunch, async () => {
    const mapState = map.current()
    if (mapState.status === 'missing' || mapState.status === 'downloading' || mapState.status === 'paused') return { success: false, message: 'Termine d’abord le téléchargement de la map.' }
    const [prefs, server] = await Promise.all([settings.get(), currentServer()])
    const result = await gameLauncher.launch(CONNECT_ARGS, server)
    await logger.write(result.success ? 'info' : 'warning', `Lancement ${server.choice.toUpperCase()} : ${result.message} (${server.host}:${server.port}, ${server.source})`)
    if (result.success && prefs.closeOnLaunch) setTimeout(() => app.quit(), 1_500)
    return result
  })
  ipcMain.handle(IPC.settingsGet, () => settings.get())
  ipcMain.handle(IPC.settingsSave, (_event, raw) => settings.save(launcherSettingsSchema.parse(raw)))
  ipcMain.handle(IPC.logsExport, async () => { const result = await dialog.showSaveDialog({ defaultPath: 'vinheim-launcher.log' }); if (result.canceled || !result.filePath) return null; const { copyFile } = await import('node:fs/promises'); await copyFile(logger.getPath(), result.filePath).catch(() => writeEmptyLog(result.filePath!)); return result.filePath })
  ipcMain.handle(IPC.openExternal, (_event, raw: unknown) => {
    if (typeof raw !== 'string' || !isAllowedExternalUrl(raw, community.panelUrl)) throw new Error('Lien refusé.')
    return shell.openExternal(raw)
  })
  ipcMain.handle(IPC.updateState, () => updater.current())
  ipcMain.handle(IPC.updateInstall, () => updater.install())
  ipcMain.handle(IPC.communityFeed, (_event, force: unknown) => community.feed(force === true))
  ipcMain.handle(IPC.accountState, (_event, refresh: unknown) => account.state(refresh === true))
  ipcMain.handle(IPC.accountLoginStart, () => account.loginStart())
  ipcMain.handle(IPC.accountLoginWait, async () => {
    const result = await account.loginWait()
    await logger.write(result.ok ? 'info' : 'warning', result.ok ? 'Compte Discord lié au launcher.' : `Liaison Discord : ${result.message}`)
    return result
  })
  ipcMain.handle(IPC.accountLoginCancel, () => account.loginCancel())
  ipcMain.handle(IPC.accountLogout, () => account.logout())
  ipcMain.handle(IPC.accountApplication, () => account.application())
  ipcMain.handle(IPC.accountApplicationSave, (_event, raw: unknown) => account.saveApplication(raw as ApplicationSaveInput))
  ipcMain.handle(IPC.accountReport, (_event, raw: unknown) => account.report(raw as ReportInput))
  ipcMain.handle(IPC.steamDetect, () => detectSteamAccount())
  ipcMain.handle(IPC.steamOpen, () => shell.openExternal('steam://open/main'))
  ipcMain.handle(IPC.mapState, () => map.current())
  ipcMain.handle(IPC.mapCheck, () => map.check())
  ipcMain.handle(IPC.mapDownload, () => map.download())
  ipcMain.handle(IPC.mapPause, () => map.pause())
  ipcMain.handle(IPC.mapOpenFolder, async () => { const folder = map.folder(); if (folder) await shell.openPath(path.join(folder, 'Assets')) })
}

// Au demarrage : etat de la map, puis mise a jour toute seule si le joueur l'a laisse active (Parametres)
async function startMap(): Promise<void> {
  const state = await map.check()
  if (state.status === 'outdated' && (await settings.get()).autoUpdateMap) void map.download()
}

async function writeEmptyLog(destination: string): Promise<void> { const { writeFile } = await import('node:fs/promises'); await writeFile(destination, 'Aucun log disponible.\n', 'utf8') }

app.whenReady().then(() => { registerIpc(); createWindow(); updater.start(); void startMap(); void logger.write('info', 'Vinheim Launcher démarré.') })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
