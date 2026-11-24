import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { version as launcherVersion } from '../../package.json'

import { CONNECT_ARGS, DEFAULT_HELP_URL, DEFAULT_SITE_URL, DEFAULT_MAP_MANIFEST_URL, IPC, LINKS, type GameDetection, type MapState, type ResolvedServer, type ServerStatus } from '../shared/contracts'
import { isAllowedExternalUrl, launcherSettingsSchema, resolveGameServer } from '../shared/validation'
import { CommunityService } from './services/CommunityService'
import { GameLauncherService } from './services/GameLauncherService'
import { LauncherUpdateService } from './services/LauncherUpdateService'
import { MapService } from './services/MapService'
import { Logger } from './services/Logger'
import { ServerStatusService } from './services/ServerStatusService'
import { detectSteamAccount } from './services/SteamAccountService'
import { buildServer, devPorts, SettingsService } from './services/SettingsService'

// Mini launcher Vinheim : une petite fenetre qui met la carte a jour (Cloudflare R2), verifie que tout est pret
// (nanos world, Steam, serveur) et lance le jeu connecte au serveur. Pas de compte, pas de pages.

const logger = new Logger()
const settings = new SettingsService()
const serverStatus = new ServerStatusService()
const gameLauncher = new GameLauncherService()
const community = new CommunityService()
let mainWindow: BrowserWindow | null = null
const map = new MapService({
  manifestUrl: process.env.VINHEIM_MAP_MANIFEST_URL || DEFAULT_MAP_MANIFEST_URL,
  // VINHEIM_GAME_FOLDER (dev seulement) : dossier de test a la place de celui de nanos world
  gameFolder: () => (!app.isPackaged && process.env.VINHEIM_GAME_FOLDER) || gameLauncher.installFolder(),
  stateFile: path.join(app.getPath('userData'), 'map-state.json'),
  emit: state => { mainWindow?.webContents.send(IPC.mapChanged, state); onMapState(state) },
  log: message => void logger.write('info', message)
})
const updater = new LauncherUpdateService(state => mainWindow?.webContents.send(IPC.updateChanged, state), message => void logger.write('warning', message))

// Apercus pour les captures (npm run dev seulement, jamais dans un build) : VINHEIM_PREVIEW=update|scan|ready|problem|disk
const preview = !app.isPackaged ? process.env.VINHEIM_PREVIEW ?? '' : ''
const PREVIEW_MAP: Record<string, MapState> = {
  update: { status: 'downloading', version: '4', name: 'VinlandHiver', doneBytes: 1.24 * 1024 ** 3, totalBytes: 4.6 * 1024 ** 3, bytesPerSecond: 11.8 * 1024 ** 2, folder: 'D:' },
  ready: { status: 'ready', version: '4', name: 'VinlandHiver', folder: 'D:' },
  scan: { status: 'scanning', version: '4', name: 'VinlandHiver', doneBytes: 2.9 * 1024 ** 3, totalBytes: 4.6 * 1024 ** 3, folder: 'D:' },
  problem: { status: 'ready', version: '4', name: 'VinlandHiver', folder: 'D:' },
  disk: { status: 'error', reason: 'disk', needBytes: 3.2 * 1024 ** 3, message: '', folder: 'D:' }
}
const PREVIEW_GAME: GameDetection = { steamFound: true, installed: true, appId: '2189700', appName: 'nanos world Playtest' }
const PREVIEW_SERVER: ServerStatus = { online: true, players: 12, maxPlayers: 64, latency: 28 }

// Sur le PC qui heberge le serveur, l'IP publique ne repond souvent pas depuis chez soi : si elle se tait mais
// qu'un serveur repond sur ce PC (memes ports), le launcher l'utilise pour le statut et le bouton Jouer.
let hostedHere = false
const LOCAL = '127.0.0.1'

async function selectedServer(): Promise<ResolvedServer> {
  const feed = await community.feed()
  return resolveGameServer(feed.data?.gameServer, buildServer(), 'main', devPorts())
}

async function currentServer(): Promise<ResolvedServer> {
  const server = await selectedServer()
  return hostedHere && server.host !== LOCAL ? { ...server, host: LOCAL, source: 'local' } : server
}

async function queryStatus(): Promise<ServerStatus> {
  if (preview) return PREVIEW_SERVER
  const server = await selectedServer()
  const status = await serverStatus.query(server.host, server.queryPort)
  if (status.online || server.host === LOCAL) { hostedHere = false; return status }
  const local = await serverStatus.query(LOCAL, server.queryPort, 800)
  hostedHere = local.online
  return local.online ? local : status
}

const steamRunning = (): boolean => preview ? preview !== 'problem' : detectSteamAccount()?.source === 'active'

// Coupure reseau definitive (tous les essais rates) : on retente tout seul une minute plus tard
let retryTimer: NodeJS.Timeout | null = null
function onMapState(state: MapState): void {
  if (state.status !== 'error' || state.reason !== 'network' || retryTimer) return
  retryTimer = setTimeout(() => { retryTimer = null; void map.download() }, 60_000)
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 480, height: 300, resizable: false, maximizable: false, fullscreenable: false, frame: false, show: false,
    backgroundColor: '#0e0b0c', title: 'Vinheim',
    icon: path.join(__dirname, '../../resources/icon.png'),
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false }
  })
  mainWindow.once('ready-to-show', () => { mainWindow?.show(); void capture() })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (allowedLink(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('file:') && !url.startsWith('http://localhost:')) event.preventDefault() })
  if (process.env.ELECTRON_RENDERER_URL) void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
}

// Capture de la fenetre (VINHEIM_CAPTURE=chemin.png, dev seulement) puis fermeture
async function capture(): Promise<void> {
  const target = !app.isPackaged ? process.env.VINHEIM_CAPTURE : undefined
  if (!target || !mainWindow) return
  await new Promise(resolve => setTimeout(resolve, 2_500))
  const image = await mainWindow.webContents.capturePage()
  await writeFile(target, image.toPNG())
  app.quit()
}

const siteUrl = (process.env.VINHEIM_SITE_URL || DEFAULT_SITE_URL).replace(/\/$/, '')

// Liens ouvrables : Discord, le panel, et le site (bouton Actualites), meme s'il change de domaine un jour
const allowedLink = (url: string): boolean => isAllowedExternalUrl(url, community.panelUrl) || isAllowedExternalUrl(url, siteUrl)

async function communityLinks(): Promise<{ discord: string; help: string; site: string }> {
  const feed = await community.feed()
  const discord = feed.data?.discordInvite || LINKS.discord
  const help = process.env.VINHEIM_HELP_URL || DEFAULT_HELP_URL || discord
  return { discord, help, site: siteUrl }
}

function registerIpc(): void {
  ipcMain.handle(IPC.windowMinimize, () => mainWindow?.minimize())
  ipcMain.handle(IPC.windowToggleMaximize, () => undefined)
  ipcMain.handle(IPC.windowClose, () => mainWindow?.close())
  ipcMain.handle(IPC.appInfo, () => ({ version: app.isPackaged ? app.getVersion() : launcherVersion, platform: process.platform }))
  ipcMain.handle(IPC.serverStatus, () => queryStatus())
  ipcMain.handle(IPC.serverAddress, () => currentServer())
  ipcMain.handle(IPC.gameDetect, () => preview ? PREVIEW_GAME : gameLauncher.detect())
  ipcMain.handle(IPC.gameInstall, () => gameLauncher.install())
  ipcMain.handle(IPC.gameLaunch, async () => {
    // JOUER refuse tant que la carte n'est pas complete ET verifiee : controle rapide de tous les fichiers juste avant
    // (taille + date, re-hash de ceux qui ont change) ; un fichier abime ou manquant part au retelechargement
    if (map.busy()) return { success: false, message: 'Attends la fin de la mise à jour de la carte.' }
    const mapState = preview ? map.current() : await map.check(false)
    if (mapState.status === 'missing' || mapState.status === 'outdated') { void map.download(); return { success: false, message: 'Des fichiers de la carte sont abîmés ou manquants : réparation en cours.' } }
    if (mapState.status !== 'ready' && mapState.status !== 'disabled' && !preview) return { success: false, message: 'La carte n’est pas prête. Réessaie dans un instant.' }
    if (!steamRunning()) return { success: false, message: 'Ouvre Steam, puis Réessayer.' }
    const [prefs, server] = await Promise.all([settings.get(), currentServer()])
    const result = await gameLauncher.launch(CONNECT_ARGS, server)
    await logger.write(result.success ? 'info' : 'warning', `Lancement : ${result.message} (${server.host}:${server.port}, ${server.source})`)
    if (result.success && prefs.closeOnLaunch) setTimeout(() => app.quit(), 1_500)
    return result
  })
  ipcMain.handle(IPC.settingsGet, () => settings.get())
  ipcMain.handle(IPC.settingsSave, (_event, raw) => settings.save(launcherSettingsSchema.parse(raw)))
  ipcMain.handle(IPC.logsExport, async () => { const result = await dialog.showSaveDialog({ defaultPath: 'vinheim-launcher.log' }); if (result.canceled || !result.filePath) return null; const { copyFile } = await import('node:fs/promises'); await copyFile(logger.getPath(), result.filePath).catch(() => writeFile(result.filePath!, 'Aucun log disponible.\n', 'utf8')); return result.filePath })
  ipcMain.handle(IPC.openExternal, (_event, raw: unknown) => {
    if (typeof raw !== 'string' || !allowedLink(raw)) throw new Error('Lien refusé.')
    return shell.openExternal(raw)
  })
  ipcMain.handle(IPC.linksCommunity, () => communityLinks())
  ipcMain.handle(IPC.updateState, () => updater.current())
  ipcMain.handle(IPC.updateInstall, () => updater.install())
  ipcMain.handle(IPC.communityFeed, (_event, force: unknown) => community.feed(force === true))
  ipcMain.handle(IPC.steamDetect, () => detectSteamAccount())
  ipcMain.handle(IPC.steamOpen, () => shell.openExternal('steam://open/main'))
  ipcMain.handle(IPC.steamRunning, () => steamRunning())
  ipcMain.handle(IPC.mapState, () => PREVIEW_MAP[preview] ?? map.current())
  ipcMain.handle(IPC.mapCheck, () => PREVIEW_MAP[preview] ?? map.check())
  ipcMain.handle(IPC.mapDownload, () => {
    if (PREVIEW_MAP[preview]) return PREVIEW_MAP[preview]
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    return map.download()
  })
  ipcMain.handle(IPC.mapPause, () => map.pause())
  // Verification complete a la demande (sha256 de chaque fichier), puis reparation automatique si besoin
  ipcMain.handle(IPC.mapVerify, async () => {
    if (PREVIEW_MAP[preview]) return PREVIEW_MAP[preview]
    const state = await map.verify()
    if (state.status === 'missing' || state.status === 'outdated') void map.download()
    return state
  })
  ipcMain.handle(IPC.mapOpenFolder, async () => { const folder = map.folder(); if (folder) await shell.openPath(path.join(folder, 'Assets')) })
}

// Au demarrage : la carte se met a jour toute seule (premiere installation comprise), JOUER reste grise jusque-la
async function startMap(): Promise<void> {
  if (preview) return
  const state = await map.check()
  if (state.status === 'missing' || state.status === 'outdated') void map.download()
}

app.whenReady().then(() => { registerIpc(); createWindow(); updater.start(); void startMap(); void logger.write('info', 'Vinheim (mini launcher) démarré.') })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
