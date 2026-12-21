export type ServerStatus = { online: boolean; players: number; maxPlayers: number; latency: number; name?: string; map?: string; message?: string }
// steam = compte Steam connecte sur ce PC (active = Steam ouvert, recent = dernier compte de loginusers.vdf)
export type SteamAccount = { steamId: string; source: 'active' | 'recent' } | null

export type GameDetection = { steamFound: boolean; installed: boolean; appId?: string; appName?: string; libraryPath?: string }
export type LaunchResult = { success: boolean; message: string }
// Branche Steam de nanos world (shared/nanosBranch.ts) : ok = bleeding-edge et a jour ; branch = mauvaise branche ;
// updating = Steam doit encore telecharger ; unknown = manifeste illisible (JOUER n'est pas bloque).
// stalled = mise a jour en attente que Steam ne lance pas tout seul ; written = le launcher a pose la branche (Steam ferme)
export type NanosState = { status: 'ok' | 'branch' | 'updating' | 'unknown'; steamOpen: boolean; percent: number | null; stalled: boolean; written: boolean; buildId?: string; betaKey?: string }
export type UpdateChannel = 'stable' | 'dev'
// Serveur vise par Jouer : main = serveur principal, dev = serveur de test (meme machine, autres ports)
export type ServerChoice = 'main' | 'dev'
export type LauncherSettings = {
  closeOnLaunch: boolean
  launchAtStartup: boolean
  updateChannel: UpdateChannel
  gameServer: ServerChoice
  // Telecharger tout seul une nouvelle version de la map au demarrage
  autoUpdateMap: boolean
  // Baisser les reglages graphiques de nanos world avant le lancement (BoostService)
  boostFps: boolean
  language: 'fr'
  theme: 'vinheim'
}

// Mise a jour automatique du launcher (electron-updater + GitHub Releases)
export type UpdateState =
  | { status: 'idle' | 'disabled' | 'checking' | 'up-to-date' }
  | { status: 'downloading'; version: string; percent: number }
  | { status: 'ready'; version: string }
  | { status: 'error'; message: string }

// Map de Vinheim (Cloudflare) : manifeste normalise par shared/map.ts, etat suivi par MapService
export type MapManifestFile = { path: string; size: number; sha256: string; url: string }
export type MapManifest = { version: string; name: string; files: MapManifestFile[] }
// disabled = aucun manifeste configure (le bouton passe directement a Jouer)
// Cause d'un echec de la map, pour dire au joueur quoi faire (network = connexion, disk = disque plein, nogame =
// nanos absent, manifest = serveur de la map, corrupt = fichier abime plusieurs fois de suite)
export type MapProblem = 'network' | 'disk' | 'nogame' | 'manifest' | 'corrupt'
// Pourquoi plus rien n'arrive : busy = le serveur de la carte refuse ou sature, network = connexion perdue
export type MapRetryReason = 'busy' | 'network'
export type MapState =
  | { status: 'disabled' | 'checking' }
  | { status: 'ready'; version: string; name: string; folder: string }
  | { status: 'missing' | 'outdated'; version: string; name: string; installed: string | null; downloadBytes: number; files: number; folder: string }
  // retryInSeconds : plus aucun fichier n'avance, nouvel essai automatique dans N s (reprise ou il en etait)
  | { status: 'downloading' | 'paused'; version: string; name: string; doneBytes: number; totalBytes: number; bytesPerSecond: number; folder: string; retryInSeconds?: number; retryReason?: MapRetryReason }
  // verifying : tout est telecharge et verifie, la nouvelle carte remplace l'ancienne (quelques secondes)
  | { status: 'verifying'; version: string; name: string; folder: string }
  // scanning : verification complete des fichiers deja installes (sha256 de chacun), au demarrage du launcher
  | { status: 'scanning'; version: string; name: string; doneBytes: number; totalBytes: number; folder: string }
  | { status: 'error'; message: string; folder: string | null; reason?: MapProblem; needBytes?: number }

// Flux public du panel du bot (GET {panel}/api/public/launcher), sans jeton
export type CommunityNews = { id: string; title: string; excerpt: string; publishedAt: string; tag: string; body: string; imageUrl: string; url: string; pinned: boolean }
export type CommunityGiveaway = { id: string; prize: string; endsAt: string; entries: number; winnerCount: number; url: string }
export type CommunityContest = { id: string; name: string; startsAt: string; endsAt: string; top: Array<{ userTag: string; total: number }>; url: string }
export type CommunityData = {
  server: { name: string; icon: string | null; memberCount: number; onlineCount: number }
  discordInvite: string
  motd: string
  // Serveur de jeu publie par le panel (Launcher > Reglages) ; null = pas d'adresse renseignee
  gameServer: GameServerAddress | null
  // Lien de l'installateur du launcher (vide = aucun)
  downloadUrl: string
  bot: { online: boolean; ping: number; updatedAt: string | null }
  news: CommunityNews[]
  giveaways: CommunityGiveaway[]
  contest: CommunityContest | null
  // Etat des serveurs de jeu vu par le pont jeu-panel (secours quand le port de requete ne repond pas)
  gameStatus: Array<{ id: string; name: string; online: boolean; players: number; maxPlayers: number }>
}
export type GameServerAddress = { host: string; port: number; queryPort: number }
// panel = adresse du site ; local = serveur trouve sur ce PC (l'hote) ; build = adresse de secours figee au build
export type ResolvedServer = GameServerAddress & { source: 'panel' | 'local' | 'build'; choice: ServerChoice }
// Arguments passes a nanos world au clic sur Jouer ({ip} et {port} remplaces). Le jeu lit '+connect ip:port' (verifie dans le binaire)
export const CONNECT_ARGS = '+connect {ip}:{port}'
// source : live = panel joint a l'instant ; cache = derniere reponse gardee sur le disque ; none = rien
export type CommunityFeed = { source: 'live' | 'cache' | 'none'; fetchedAt: string | null; panelUrl: string; message: string; data: CommunityData | null }

// nanos world existe sous deux applications Steam ; la Playtest est celle installee sur le poste de dev
export const STEAM_APPS = [{ id: '2189700', name: 'nanos world Playtest' }, { id: '1841660', name: 'nanos world' }] as const
export const STEAM_INSTALL_APP_ID = '2189700'
// Invitation Discord de secours : le vrai lien vient du panel (Launcher > lien d'invitation)
export const LINKS = { discord: 'https://discord.gg/zAZaamADww' } as const
// Manifeste de la map (Cloudflare R2). Vide = pas de telechargement de map. Surcharge par VINHEIM_MAP_MANIFEST_URL au build
export const DEFAULT_MAP_MANIFEST_URL = 'https://map.vinheim.fr/manifest.json'
// Site et panel Vinheim (VPS). Surcharge possible par VINHEIM_PANEL_URL au build / en dev
export const DEFAULT_PANEL_URL = 'https://vinheim.fr'
// Bouton Aide : ouvre le serveur Discord (VINHEIM_HELP_URL au build) ; vide = invitation du panel, sinon LINKS.discord
export const DEFAULT_HELP_URL = ''
// Bouton Actualites : le site Vinheim (VINHEIM_SITE_URL au build).
export const DEFAULT_SITE_URL = 'https://vinheim.fr'

export const IPC = {
  windowMinimize: 'window:minimize',
  windowClose: 'window:close',
  serverStatus: 'server:status',
  gameDetect: 'game:detect',
  gameInstall: 'game:install',
  gameLaunch: 'game:launch',
  boostState: 'boost:state',
  boostSet: 'boost:set',
  openExternal: 'link:open',
  updateState: 'update:state',
  updateInstall: 'update:install',
  updateChanged: 'update:changed',
  steamOpen: 'steam:open',
  steamRunning: 'steam:running',
  linksCommunity: 'links:community',
  mapState: 'map:state',
  mapDownload: 'map:download',
  mapPause: 'map:pause',
  mapVerify: 'map:verify',
  mapChanged: 'map:changed',
  profileState: 'profile:state',
  profileLink: 'profile:link',
  newsList: 'news:list',
  nanosState: 'nanos:state',
  nanosOpenBranch: 'nanos:open-branch',
  nanosForceUpdate: 'nanos:force-update'
} as const

// Bloc profil du grand launcher : compte Discord lie une fois (jeton du site, docs/launcher-api.md du panel)
export type Profile = { name: string; avatar: string | null; whitelisted: boolean; character: { name: string; level: number; clanName: string | null } | null }
export type ProfileState = { status: 'none' } | { status: 'linking' } | { status: 'linked'; profile: Profile }
// Colonne Actualites : les 4 dernieres nouvelles du site, un clic ouvre la nouvelle
export type NewsItem = { id: string; title: string; publishedAt: string; url: string; tag?: string; imageUrl?: string; excerpt?: string }

// Ce que la fenetre du mini launcher (renderer/App.tsx) peut demander au processus principal
export type VinheimDesktopApi = {
  window: { minimize(): Promise<void>; close(): Promise<void> }
  server: { status(): Promise<ServerStatus> }
  game: { detect(): Promise<GameDetection>; install(): Promise<void>; launch(): Promise<LaunchResult> }
  // Boost FPS : allume ou non ; set rend la phrase a montrer au joueur
  boost: { state(): Promise<boolean>; set(on: boolean): Promise<LaunchResult> }
  // community : liens des boutons Aide (salon d'aide, sinon l'invitation Discord) et Actualites (le site)
  links: { open(url: string): Promise<void>; community(): Promise<{ discord: string; help: string; site: string }> }
  // Mise a jour automatique du launcher (electron-updater) : etat, installation, evenement de changement
  update: { state(): Promise<UpdateState>; install(): Promise<void>; onChange(listener: (state: UpdateState) => void): () => void }
  // open = ouvre le client Steam ; running = Steam ouvert et connecte sur ce PC (necessaire pour lancer nanos world)
  steam: { open(): Promise<void>; running(): Promise<boolean> }
  // Profil : etat (jeton garde chiffre sur le PC), liaison du compte par le navigateur
  profile: { state(): Promise<ProfileState>; link(): Promise<ProfileState> }
  news: { list(): Promise<NewsItem[]> }
  // Branche bleeding-edge de nanos world : etat (relu a chaque appel), page du jeu dans Steam, mise a jour forcee
  nanos: { state(): Promise<NanosState>; openBranch(): Promise<void>; forceUpdate(): Promise<void> }
  map: { state(): Promise<MapState>; download(): Promise<MapState>; pause(): Promise<void>; verify(): Promise<MapState>; onChange(listener: (state: MapState) => void): () => void }
}
