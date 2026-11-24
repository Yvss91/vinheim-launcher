export type UserRole = 'player' | 'helper' | 'moderator' | 'administrator' | 'developer'
export type Permission = 'launcher.use' | 'admin.view' | 'admin.discord' | 'admin.whitelist' | 'admin.players' | 'admin.server'

export type UserSession = {
  userId: string
  displayName: string
  avatarUrl?: string
  roles: UserRole[]
  permissions: Permission[]
  accessTokenExpiresAt: string
}

export type ServerStatus = { online: boolean; players: number; maxPlayers: number; latency: number; name?: string; map?: string; message?: string }
export type NewsItem = { id: string; title: string; excerpt: string; publishedAt: string; tag: string }
export type WhitelistStatus = 'draft' | 'submitted' | 'under_review' | 'accepted' | 'rejected' | 'changes_requested'
export type WhitelistApplication = { id: string; userId: string; discordId: string; status: WhitelistStatus; updatedAt: string; reviewerNote?: string | null }

// Compte du joueur, lu sur le panel (GET {panel}/api/launcher/me avec le jeton du launcher)
// signed-out = pas de jeton ; signed-in = /me a repondu ; offline = jeton garde mais panel injoignable
export type AccountBan = { reason: string; expiresAt: string | null }
export type AccountState = {
  status: 'signed-out' | 'signed-in' | 'offline'
  message: string
  session: UserSession | null
  whitelist: WhitelistApplication | null
  whitelisted: boolean
  whitelistEnabled: { dev: boolean; main: boolean }
  steamId: string | null
  ban: AccountBan | null
  staffLevel: number
  // Grade du panel en francais (Animateur, Moderateur...) ; vide pour un joueur
  staffLabel: string
  // false = safeStorage indisponible : connexion gardee en memoire jusqu'a la fermeture
  remembered: boolean
}
export type LoginLink = { code: string; url: string; expiresAt: string }
export type LoginStartResult = ({ ok: true } & LoginLink) | { ok: false; message: string }
export type LoginResult = { ok: true; account: AccountState } | { ok: false; reason: 'expired' | 'cancelled' | 'network' | 'invalid'; message: string }
export const REPORT_CATEGORIES = [{ id: 'joueur', label: 'Un joueur' }, { id: 'bug', label: 'Un bug' }, { id: 'autre', label: 'Autre chose' }] as const
export type ReportCategory = typeof REPORT_CATEGORIES[number]['id']
export type ReportInput = { category: ReportCategory; text: string }
// Candidature RP : uniquement dans le launcher (GET / PUT {panel}/api/launcher/application)
export type ApplicationQuestion = { id: string; label: string; type: 'short' | 'long'; required: boolean }
export type ApplicationRecord = { status: WhitelistStatus; steamId: string | null; answers: Record<string, string>; reviewerNote: string | null; updatedAt: string }
// steam = compte Steam connecte sur ce PC (active = Steam ouvert, recent = dernier compte de loginusers.vdf)
export type SteamAccount = { steamId: string; source: 'active' | 'recent' } | null
export type ApplicationForm = { enabled: boolean; intro: string; questions: ApplicationQuestion[]; application: ApplicationRecord | null; editable: boolean; steam: SteamAccount }
export type ApplicationSaveInput = { answers: Record<string, string>; submit: boolean }
export type ApplicationFailure = { ok: false; reason: 'auth' | 'closed' | 'conflict' | 'invalid' | 'network' | 'server'; message: string }
export type ApplicationLoadResult = { ok: true; form: ApplicationForm } | ApplicationFailure
export type ApplicationSaveResult = { ok: true; form: ApplicationForm; account: AccountState } | ApplicationFailure
export type ReportResult = { ok: true; id: string } | { ok: false; reason: 'auth' | 'rate' | 'invalid' | 'network' | 'server'; message: string }

export type GameDetection = { steamFound: boolean; installed: boolean; appId?: string; appName?: string; libraryPath?: string }
export type LaunchResult = { success: boolean; message: string }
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
export type MapState =
  | { status: 'disabled' | 'checking' }
  | { status: 'ready'; version: string; name: string; folder: string }
  | { status: 'missing' | 'outdated'; version: string; name: string; installed: string | null; downloadBytes: number; files: number; folder: string }
  // retryInSeconds : coupure reseau, nouvel essai automatique dans N s (le telechargement reprend ou il en etait)
  | { status: 'downloading' | 'paused'; version: string; name: string; doneBytes: number; totalBytes: number; bytesPerSecond: number; folder: string; retryInSeconds?: number }
  // verifying : tout est telecharge et verifie, la nouvelle carte remplace l'ancienne (quelques secondes)
  | { status: 'verifying'; version: string; name: string; folder: string }
  // scanning : verification complete des fichiers deja installes (sha256 de chacun), au demarrage du launcher
  | { status: 'scanning'; version: string; name: string; doneBytes: number; totalBytes: number; folder: string }
  | { status: 'error'; message: string; folder: string | null; reason?: MapProblem; needBytes?: number }

export type ManifestFile = { path: string; size: number; sha256: string; downloadUrl: string }
export type UpdateManifest = { version: string; channel: UpdateChannel; files: ManifestFile[]; size: number; signature: string }

// Flux public du panel du bot (GET {panel}/api/public/launcher), sans jeton
export type CommunityNews = NewsItem & { body: string; imageUrl: string; url: string; pinned: boolean }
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
export const DEFAULT_MAP_MANIFEST_URL = 'https://pub-c86cd69178994146b761301888f78393.r2.dev/manifest.json'
// Panel du bot Discord (Vercel). Surcharge possible par VINHEIM_PANEL_URL au build / en dev
export const DEFAULT_PANEL_URL = 'https://51-38-115-118.sslip.io'
// Bouton Aide : ouvre le serveur Discord (VINHEIM_HELP_URL au build) ; vide = invitation du panel, sinon LINKS.discord
export const DEFAULT_HELP_URL = ''
// Bouton Actualites : le site Vinheim (VINHEIM_SITE_URL au build). A changer ici quand le vrai domaine existera
export const DEFAULT_SITE_URL = 'https://51-38-115-118.sslip.io'

export const IPC = {
  windowMinimize: 'window:minimize',
  windowToggleMaximize: 'window:toggle-maximize',
  windowClose: 'window:close',
  appInfo: 'app:info',
  serverStatus: 'server:status',
  serverAddress: 'server:address',
  gameDetect: 'game:detect',
  gameInstall: 'game:install',
  gameLaunch: 'game:launch',
  settingsGet: 'settings:get',
  settingsSave: 'settings:save',
  logsExport: 'logs:export',
  openExternal: 'link:open',
  communityFeed: 'community:feed',
  updateState: 'update:state',
  updateInstall: 'update:install',
  updateChanged: 'update:changed',
  accountState: 'account:state',
  accountLoginStart: 'account:login-start',
  accountLoginWait: 'account:login-wait',
  accountLoginCancel: 'account:login-cancel',
  accountLogout: 'account:logout',
  accountApplication: 'account:application',
  accountApplicationSave: 'account:application-save',
  accountReport: 'account:report',
  steamDetect: 'steam:detect',
  steamOpen: 'steam:open',
  steamRunning: 'steam:running',
  linksCommunity: 'links:community',
  mapState: 'map:state',
  mapCheck: 'map:check',
  mapDownload: 'map:download',
  mapPause: 'map:pause',
  mapVerify: 'map:verify',
  mapOpenFolder: 'map:open-folder',
  mapChanged: 'map:changed'
} as const

export type VinheimDesktopApi = {
  window: { minimize(): Promise<void>; toggleMaximize(): Promise<void>; close(): Promise<void> }
  app: { info(): Promise<{ version: string; platform: string }> }
  server: { status(): Promise<ServerStatus>; address(): Promise<ResolvedServer> }
  game: { detect(): Promise<GameDetection>; install(): Promise<void>; launch(): Promise<LaunchResult> }
  settings: { get(): Promise<LauncherSettings>; save(settings: LauncherSettings): Promise<LauncherSettings> }
  logs: { export(): Promise<string | null> }
  // community : liens des boutons Aide (salon d'aide, sinon l'invitation Discord) et Actualites (le site)
  links: { open(url: string): Promise<void>; community(): Promise<{ discord: string; help: string; site: string }> }
  community: { feed(force?: boolean): Promise<CommunityFeed> }
  update: { state(): Promise<UpdateState>; install(): Promise<void>; onChange(listener: (state: UpdateState) => void): () => void }
  // Compte Steam ouvert sur ce PC (connexion obligatoire avec Discord) ; open = ouvre le client Steam
  // running = Steam ouvert et connecte sur ce PC (necessaire pour lancer nanos world)
  steam: { detect(): Promise<SteamAccount>; open(): Promise<void>; running(): Promise<boolean> }
  map: { state(): Promise<MapState>; check(): Promise<MapState>; download(): Promise<MapState>; pause(): Promise<void>; verify(): Promise<MapState>; openFolder(): Promise<void>; onChange(listener: (state: MapState) => void): () => void }
}
