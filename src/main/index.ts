import { app, BrowserWindow, ipcMain, safeStorage, screen, session, shell } from 'electron'
import { readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { z } from 'zod'
import { CONNECT_ARGS, DEFAULT_HELP_URL, DEFAULT_SITE_URL, DEFAULT_MAP_MANIFEST_URL, IPC, LINKS, type GameDetection, type MapState, type NanosState, type NewsEvent, type NewsItem, type ProfileState, type ResolvedServer, type ServerStatus, type UpdateState } from '../shared/contracts'
import { mapAllowed } from '../shared/pages'
import { isAllowedExternalUrl, resolveGameServer } from '../shared/validation'
import { AccountService } from './services/AccountService'
import { BoostService, isGameRunning, type BoostResult } from './services/BoostService'
import { DiagService, readSpecs } from './services/DiagService'
import { CommunityService } from './services/CommunityService'
import { GameLauncherService } from './services/GameLauncherService'
import { LauncherUpdateService } from './services/LauncherUpdateService'
import { registerPages } from './pages'
import { MapService } from './services/MapService'
import { NanosBranchService } from './services/NanosBranchService'
import { Logger } from './services/Logger'
import { ServerStatusService } from './services/ServerStatusService'
import { pickStatus, ServerHealth } from '../shared/serverHealth'
import { detectSteamAccount } from './services/SteamAccountService'
import { buildServer, devPorts, SettingsService } from './services/SettingsService'

// Mini launcher Vinheim : une petite fenetre qui met la carte a jour (Cloudflare R2), verifie que tout est pret
// (nanos world, Steam, serveur) et lance le jeu connecte au serveur. Grande fenetre : profil (compte lie une fois) et
// actualites du site a droite. Les pages internes (actualites, reglement, lore, whitelist, mon espace) sont dans pages.ts.

const logger = new Logger()
const settings = new SettingsService()
const serverStatus = new ServerStatusService()
const gameLauncher = new GameLauncherService()
const community = new CommunityService()
const boost = new BoostService(path.join(app.getPath('userData'), 'boost.json'))
const nanos = new NanosBranchService(() => gameLauncher.detect(), message => void logger.write('info', message))
let mainWindow: BrowserWindow | null = null
// Filet de securite : une erreur imprevue (reseau, librairie) est notee dans le journal au lieu de fermer le launcher
// sur une fenetre « JavaScript error » ; le telechargement de la carte a ses propres nouveaux essais.
process.on('uncaughtException', error => { void logger.write('error', `Erreur inattendue : ${error?.stack ?? String(error)}`) })

// Jeton du compte : chiffre par Windows (safeStorage) dans le dossier du launcher, jamais en clair
const tokenFile = path.join(app.getPath('userData'), 'account.bin')
const account = new AccountService({
  panelUrl: community.panelUrl,
  store: {
    read: async () => safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(await readFile(tokenFile)) : null,
    write: async token => {
      if (!token) { await rm(tokenFile, { force: true }); return }
      if (!safeStorage.isEncryptionAvailable()) throw new Error('chiffrement indisponible')
      await writeFile(tokenFile, safeStorage.encryptString(token))
    }
  },
  openUrl: url => shell.openExternal(url),
  log: message => void logger.write('warning', message)
})
// Config PC et journaux du jeu, seulement si le joueur a accepte (carte de l'Accueil, page Aide)
const diag = new DiagService({
  enabled: async () => (await settings.get()).shareDiag === 'yes',
  send: (path, init) => account.authed(path, () => null, init),
  gameRunning: isGameRunning,
  specs: () => {
    const display = screen.getPrimaryDisplay()
    return readSpecs(gameLauncher.installFolder(), { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor), hz: Math.round(display.displayFrequency) })
  },
  stateFile: path.join(app.getPath('userData'), 'diag.json'),
  version: app.getVersion(),
  log: message => void logger.write('warning', message)
})
const r2ManifestSchema = z.object({ url: z.string().url(), expiresAt: z.string() })
const r2SignSchema = z.object({ expiresAt: z.string(), urls: z.record(z.string(), z.string().url()) })
// R2 ferme : le launcher demande ses liens temporaires au site (sauf surcharge dev VINHEIM_MAP_MANIFEST_URL)
const r2Signer = process.env.VINHEIM_MAP_MANIFEST_URL ? undefined : {
  manifestUrl: async () => {
    const res = await account.authed('/api/launcher/r2/manifest', data => r2ManifestSchema.parse(data))
    return res.ok ? { ok: true as const, ...res.data } : res
  },
  signKeys: async (keys: string[]) => {
    const res = await account.authed('/api/launcher/r2/sign', data => r2SignSchema.parse(data), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys })
    })
    return res.ok ? { ok: true as const, ...res.data } : res
  }
}
const map = new MapService({
  manifestUrl: process.env.VINHEIM_MAP_MANIFEST_URL || DEFAULT_MAP_MANIFEST_URL,
  r2Signer,
  // VINHEIM_GAME_FOLDER (dev seulement) : dossier de test a la place de celui de nanos world
  gameFolder: () => (!app.isPackaged && process.env.VINHEIM_GAME_FOLDER) || gameLauncher.installFolder(),
  stateFile: path.join(app.getPath('userData'), 'map-state.json'),
  emit: state => { mainWindow?.webContents.send(IPC.mapChanged, state); onMapState(state) },
  log: message => void logger.write('info', message),
  userAgent: `VinheimLauncher/${app.getVersion()}`
})
const updater = new LauncherUpdateService(state => mainWindow?.webContents.send(IPC.updateChanged, state), message => void logger.write('warning', message))

// Apercus pour les captures (npm run dev seulement, jamais dans un build) : VINHEIM_PREVIEW=update|scan|ready|problem|disk|maj|majprete|branche|nanosmaj|nanosbloque
const preview = !app.isPackaged ? process.env.VINHEIM_PREVIEW ?? '' : ''
const PREVIEW_MAP: Record<string, MapState> = {
  update: { status: 'downloading', version: '4', name: 'VinlandHiver', doneBytes: 1.24 * 1024 ** 3, totalBytes: 4.6 * 1024 ** 3, bytesPerSecond: 11.8 * 1024 ** 2, folder: 'D:' },
  ready: { status: 'ready', version: '4', name: 'VinlandHiver', folder: 'D:' },
  scan: { status: 'scanning', version: '4', name: 'VinlandHiver', doneBytes: 2.9 * 1024 ** 3, totalBytes: 4.6 * 1024 ** 3, folder: 'D:' },
  problem: { status: 'ready', version: '4', name: 'VinlandHiver', folder: 'D:' },
  disk: { status: 'error', reason: 'disk', needBytes: 3.2 * 1024 ** 3, message: '', folder: 'D:' },
  branche: { status: 'ready', version: '4', name: 'VinlandHiver', folder: 'D:' },
  nanosmaj: { status: 'ready', version: '4', name: 'VinlandHiver', folder: 'D:' },
  nanosbloque: { status: 'ready', version: '4', name: 'VinlandHiver', folder: 'D:' }
}
const PREVIEW_UPDATE: Record<string, UpdateState> = { maj: { status: 'downloading', version: '0.4.3', percent: 37 }, majprete: { status: 'ready', version: '0.4.3' } }
const PREVIEW_NANOS: Record<string, NanosState> = {
  branche: { status: 'branch', steamOpen: true, percent: null, stalled: false, written: false, buildId: '27338871', betaKey: '' },
  nanosmaj: { status: 'updating', steamOpen: true, percent: 42, stalled: false, written: false, buildId: '27338871', betaKey: 'bleeding-edge' },
  nanosbloque: { status: 'updating', steamOpen: true, percent: null, stalled: true, written: false, buildId: '27338871', betaKey: 'bleeding-edge' }
}
const PREVIEW_NANOS_OK: NanosState = { status: 'ok', steamOpen: true, percent: null, stalled: false, written: false }
const PREVIEW_GAME: GameDetection = { steamFound: true, installed: true, appId: '2189700', appName: 'nanos world Playtest' }
const PREVIEW_SERVER: ServerStatus = { online: true, players: 12, maxPlayers: 64, latency: 28 }
const PREVIEW_PROFILE: ProfileState = { status: 'linked', profile: { name: 'Bjorn', avatar: null, whitelisted: true, whitelistOff: false, staff: false, steamLinked: true, application: 'accepted', character: { name: 'Bjorn Ironside', level: 14, clanName: 'Clan Hrafn' } } }
const PREVIEW_NEWS: NewsItem[] = [
  { id: 'p1', title: 'Port de Kattegat', publishedAt: '2026-12-18T12:00:00Z', url: 'https://vinheim.fr/actualites', tag: 'Mise à jour' },
  { id: 'p2', title: 'Siège & Clans', publishedAt: '2026-12-14T12:00:00Z', url: 'https://vinheim.fr/actualites', tag: 'Événement' },
  { id: 'p3', title: 'Recrutement Staff', publishedAt: '2026-12-10T12:00:00Z', url: 'https://vinheim.fr/actualites', tag: 'Recrutement' },
  { id: 'p4', title: 'Refonte Combat', publishedAt: '2026-12-06T12:00:00Z', url: 'https://vinheim.fr/actualites', tag: 'Combat' }
]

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

// Secours par le panel : le port de requete ne repond pas toujours (mesure du 04/12 : 0 reponse sur 60 vers le VPS),
// le panel voit le serveur par le pont jeu-panel. Seulement une reponse du panel recue en direct il y a moins de
// PANEL_MAX_AGE_MS, jamais le cache disque (qui peut dater de plusieurs jours).
const PANEL_MAX_AGE_MS = 90_000
async function panelStatus(choice: ResolvedServer['choice']): Promise<ServerStatus | null> {
  await community.feed()
  const panel = community.recentLive(PANEL_MAX_AGE_MS)?.gameStatus.find(s => s.id === choice)
  return panel ? { online: panel.online, players: panel.players, maxPlayers: panel.maxPlayers, latency: 0, message: 'Les portes de Vinheim sont ouvertes.' } : null
}

// Hysteresis : « hors ligne » seulement apres 3 rondes ratees d'affilee ou 90 s sans reponse (voir shared/serverHealth.ts)
const health = new ServerHealth()
let statusRound: Promise<ServerStatus> | null = null

async function statusRoundOnce(): Promise<ServerStatus> {
  const server = await selectedServer()
  // Les trois sources en parallele : la ronde dure au plus le temps de la plus lente, au lieu de leur somme
  const [remote, local, panel] = await Promise.all([
    serverStatus.query(server.host, server.queryPort),
    server.host === LOCAL ? Promise.resolve(null) : serverStatus.query(LOCAL, server.queryPort, 800),
    panelStatus(server.choice)
  ])
  const picked = pickStatus(remote, local, panel)
  hostedHere = picked.hostedHere
  const { status, change } = health.update(picked.status)
  // Chaque bascule visible est notee : de quoi diagnostiquer un « ca saute » chez un joueur a partir de son journal
  if (change) void logger.write(change.to ? 'info' : 'warning', `Serveur ${change.to ? 'en ligne' : 'hors ligne'} (source ${picked.source}, ${change.failures} echec(s) d'affilee, ${server.host}:${server.queryPort})`)
  else if (!picked.status.online && status.online) void logger.write('debug', `Statut serveur : ronde ratee ${health.consecutiveFailures()}, dernier statut en ligne garde`)
  return status
}

function queryStatus(): Promise<ServerStatus> {
  if (preview) return Promise.resolve(PREVIEW_SERVER)
  // Une seule ronde a la fois : les appels qui arrivent pendant ce temps (sondage + REESSAYER) partagent son resultat
  statusRound ??= statusRoundOnce().finally(() => { statusRound = null })
  return statusRound
}

const steamRunning = (): boolean => preview ? preview !== 'problem' : detectSteamAccount()?.source === 'active'

// Coupure reseau ou serveur de la carte en panne (tous les essais rates) : on retente tout seul une minute plus tard
let retryTimer: NodeJS.Timeout | null = null
function onMapState(state: MapState): void {
  if (state.status !== 'error' || (state.reason !== 'network' && state.reason !== 'manifest') || retryTimer) return
  retryTimer = setTimeout(() => { retryTimer = null; void map.download() }, 60_000)
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1120, height: 640, resizable: false, maximizable: false, fullscreenable: false, frame: false, show: false,
    focusable: !process.env.VINHEIM_CAPTURE,
    // Transparente et sans ombre systeme : silhouette sculptee du launcher visible sur le bureau
    transparent: true, backgroundColor: '#00000000', hasShadow: false, title: 'Vinheim',
    icon: path.join(__dirname, '../../resources/icon.png'),
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false }
  })
  mainWindow.once('ready-to-show', () => {
    if (process.env.VINHEIM_CAPTURE) mainWindow?.showInactive()
    else mainWindow?.show()
    void capture()
  })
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

// Actualites : epinglees d'abord (ordre du site), avec le texte complet lu dans le launcher
async function newsList(): Promise<NewsItem[]> {
  if (preview) return PREVIEW_NEWS
  const feed = await community.feed()
  return (feed.data?.news ?? []).map(n => ({
    id: n.id,
    title: n.title,
    publishedAt: n.publishedAt,
    url: n.url && allowedLink(n.url) ? n.url : '',
    tag: n.tag || undefined,
    imageUrl: n.imageUrl && /^https?:\/\//i.test(n.imageUrl) ? n.imageUrl : undefined,
    excerpt: n.excerpt || undefined,
    body: n.body || undefined
  }))
}

// Concours et giveaways en cours (Discord), affiches sous les actualites
async function newsEvents(): Promise<NewsEvent[]> {
  if (preview) return []
  const { data } = await community.feed()
  if (!data) return []
  const list = [...(data.contest ? [{ id: data.contest.id, title: data.contest.name, endsAt: data.contest.endsAt, url: data.contest.url }] : []), ...data.giveaways.map(g => ({ id: g.id, title: g.prize, endsAt: g.endsAt, url: g.url }))]
  return list.filter(e => Date.parse(e.endsAt) > Date.now()).map(e => ({ ...e, url: allowedLink(e.url) ? e.url : '' }))
}

async function communityLinks(): Promise<{ discord: string; help: string; site: string }> {
  const feed = await community.feed()
  const discord = feed.data?.discordInvite || LINKS.discord
  const help = process.env.VINHEIM_HELP_URL || DEFAULT_HELP_URL || discord
  return { discord, help, site: siteUrl }
}

// Pose ou retire le Boost FPS ; un echec est note et ne bloque jamais JOUER
async function syncBoost(on: boolean): Promise<BoostResult | 'failed'> {
  try { return await boost.sync(on) } catch (error) {
    await logger.write('warning', `Boost FPS : ${error instanceof Error ? error.message : String(error)}`)
    return 'failed'
  }
}

const BOOST_NOTE: Record<BoostResult | 'failed', string> = {
  applied: '', running: ' Il sera pris en compte au prochain lancement du jeu.', missing: ' Lance le jeu une première fois, il sera pris en compte ensuite.', failed: ' Réglages du jeu inaccessibles pour l’instant, nouvel essai au lancement.'
}

function registerIpc(): void {
  ipcMain.handle(IPC.windowMinimize, () => mainWindow?.minimize())
  ipcMain.handle(IPC.windowClose, () => mainWindow?.close())
  ipcMain.handle(IPC.serverStatus, () => queryStatus())
  ipcMain.handle(IPC.gameDetect, () => preview ? PREVIEW_GAME : gameLauncher.detect())
  ipcMain.handle(IPC.gameInstall, () => gameLauncher.install())
  ipcMain.handle(IPC.gameLaunch, async () => {
    if (preview) return { success: false, message: 'Aperçu actif : lancement désactivé.' }
    // JOUER refuse tant que la carte n'est pas complete ET verifiee : controle rapide de tous les fichiers juste avant
    // (taille + date, re-hash de ceux qui ont change) ; un fichier abime ou manquant part au retelechargement
    if (map.busy()) return { success: false, message: 'Attends la fin de la mise à jour de la carte.' }
    const mapState = preview ? map.current() : await map.check(false)
    if (mapState.status === 'missing' || mapState.status === 'outdated') { void map.download(); return { success: false, message: 'Des fichiers de la carte sont abîmés ou manquants : réparation en cours.' } }
    if (mapState.status !== 'ready' && mapState.status !== 'disabled' && !preview) return { success: false, message: 'La carte n’est pas prête. Réessaie dans un instant.' }
    if (!steamRunning()) return { success: false, message: 'Ouvre Steam, puis Réessayer.' }
    // Le serveur tourne en bleeding-edge : un nanos world sur une autre branche ou pas a jour ne pourrait pas s'y connecter
    const branch = preview ? PREVIEW_NANOS[preview] ?? PREVIEW_NANOS_OK : await nanos.state()
    if (branch.status === 'branch') return { success: false, message: 'Passe nanos world Playtest sur la version bêta bleeding-edge dans Steam.' }
    if (branch.status === 'updating') return { success: false, message: 'Mets nanos world à jour dans Steam avant de jouer.' }
    const [prefs, server] = await Promise.all([settings.get(), currentServer()])
    const boosted = await syncBoost(prefs.boostFps)
    const result = await gameLauncher.launch(CONNECT_ARGS, server)
    await logger.write(result.success ? 'info' : 'warning', `Lancement : ${result.message} (${server.host}:${server.port}, ${server.source}, boost ${prefs.boostFps ? boosted : 'non'})`)
    if (result.success && prefs.closeOnLaunch) setTimeout(() => app.quit(), 1_500)
    return result
  })
  ipcMain.handle(IPC.boostState, async () => (await settings.get()).boostFps)
  ipcMain.handle(IPC.boostSet, async (_event, raw: unknown) => {
    const on = raw === true
    await settings.save({ ...await settings.get(), boostFps: on })
    const result = await syncBoost(on)
    return { success: result === 'applied', message: (on ? 'Boost FPS activé : image moins belle, jeu plus fluide.' : 'Boost FPS coupé : tes réglages sont remis.') + BOOST_NOTE[result] }
  })
  ipcMain.handle(IPC.diagState, async () => preview ? (process.env.VINHEIM_DIAG ?? 'yes') : (await settings.get()).shareDiag)
  ipcMain.handle(IPC.diagSet, async (_event, raw: unknown) => {
    const before = (await settings.get()).shareDiag
    const next = raw === true ? 'yes' as const : 'no' as const
    await settings.save({ ...await settings.get(), shareDiag: next })
    if (next === 'yes') { void diag.sync(); return { ok: true, data: next } }
    if (before !== 'yes') return { ok: true, data: next }
    const reply = await diag.forget()
    return reply.ok ? { ok: true, data: next } : reply
  })
  ipcMain.handle(IPC.openExternal, (_event, raw: unknown) => {
    if (typeof raw !== 'string' || !allowedLink(raw)) throw new Error('Lien refusé.')
    return shell.openExternal(raw)
  })
  ipcMain.handle(IPC.linksCommunity, () => communityLinks())
  ipcMain.handle(IPC.newsList, () => newsList())
  ipcMain.handle(IPC.newsEvents, () => newsEvents())
  registerPages({ account, panelUrl: community.panelUrl, cacheFile: path.join(app.getPath('userData'), 'textes-cache.json'), openUrl: url => shell.openExternal(url), log: message => void logger.write('warning', message) })
  ipcMain.handle(IPC.profileState, async () => {
    if (preview) return PREVIEW_PROFILE
    const state = await account.current()
    if (mapHeld) void releaseMap(state)
    return state
  })
  ipcMain.handle(IPC.profileLink, () => account.link())
  ipcMain.handle(IPC.updateState, () => PREVIEW_UPDATE[preview] ?? updater.current())
  ipcMain.handle(IPC.updateInstall, () => updater.install())
  ipcMain.handle(IPC.steamOpen, () => shell.openExternal('steam://open/main'))
  ipcMain.handle(IPC.steamRunning, () => steamRunning())
  ipcMain.handle(IPC.nanosState, () => preview ? PREVIEW_NANOS[preview] ?? PREVIEW_NANOS_OK : nanos.state())
  ipcMain.handle(IPC.nanosOpenBranch, () => nanos.openBranch())
  ipcMain.handle(IPC.mapState, () => PREVIEW_MAP[preview] ?? map.current())
  ipcMain.handle(IPC.mapDownload, () => {
    if (PREVIEW_MAP[preview]) return PREVIEW_MAP[preview]
    if (mapHeld) return map.current()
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
}

// Au demarrage : la carte se met a jour toute seule pour les joueurs whitelistés
async function startMap(): Promise<void> {
  if (preview) return
  const profile = await account.current()
  if (!mapAllowed(profile, false)) { mapHeld = true; return }
  const state = await map.check()
  if (state.status !== 'missing' && state.status !== 'outdated') return
  void map.download()
}

// Carte retenue au demarrage : elle part des que le profil est whiteliste
let mapHeld = false
async function releaseMap(profile: ProfileState): Promise<void> {
  if (!mapAllowed(profile, false)) return
  mapHeld = false
  const state = await map.check()
  if (state.status === 'missing' || state.status === 'outdated') void map.download()
}

app.whenReady().then(() => {
  // Seule autorisation accordee a la fenetre : le micro, pour le test de la whitelist
  session.defaultSession.setPermissionRequestHandler((_contents, permission, allow, details) => allow(permission === 'media' && !('mediaTypes' in details && details.mediaTypes?.includes('video'))))
  registerIpc(); createWindow(); updater.start(); void startMap(); if (!preview) diag.start(); void logger.write('info', 'Vinheim (mini launcher) démarré.')
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
