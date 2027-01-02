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
export type ShareDiag = 'ask' | 'yes' | 'no'
export type LauncherSettings = {
  closeOnLaunch: boolean
  launchAtStartup: boolean
  updateChannel: UpdateChannel
  gameServer: ServerChoice
  // Telecharger tout seul une nouvelle version de la map au demarrage
  autoUpdateMap: boolean
  // Baisser les reglages graphiques de nanos world avant le lancement (BoostService)
  boostFps: boolean
  // Config PC et journaux du jeu envoyes au site (DiagService) : rien ne part sans un oui du joueur
  shareDiag: ShareDiag
  language: 'fr'
  theme: 'vinheim'
}

// Mise a jour automatique du launcher (electron-updater + GitHub Releases)
export type UpdateState =
  | { status: 'idle' | 'disabled' | 'checking' | 'up-to-date' }
  | { status: 'downloading'; version: string; percent: number }
  | { status: 'ready'; version: string }
  | { status: 'error'; message: string }

// Map et pack de Vinheim (Cloudflare R2) : manifeste normalise par shared/map.ts, etat suivi par MapService
export type MapManifestFile = { path: string; size: number; sha256: string; url?: string }
export type MapManifestArchive = { key: string; size: number; sha256: string; files: Array<{ path: string; size: number; sha256: string }> }
export type MapManifest = { version: string; name: string; files: MapManifestFile[]; archives: MapManifestArchive[] }
// disabled = aucun manifeste configure (le bouton passe directement a Jouer)
// Cause d'un echec de la map, pour dire au joueur quoi faire (network = connexion, disk = disque plein, nogame =
// nanos absent, manifest = serveur de la map, corrupt = fichier abime plusieurs fois de suite, auth = compte non whiteliste)
export type MapProblem = 'network' | 'disk' | 'nogame' | 'manifest' | 'corrupt' | 'auth'
// Pourquoi plus rien n'arrive : busy = le serveur de la carte refuse ou sature, network = connexion perdue
export type MapRetryReason = 'busy' | 'network'
export type MapState =
  | { status: 'disabled' | 'checking' }
  | { status: 'ready'; version: string; name: string; folder: string }
  | { status: 'missing' | 'outdated'; version: string; name: string; installed: string | null; downloadBytes: number; files: number; folder: string }
  // retryInSeconds : plus aucun fichier n'avance, nouvel essai automatique dans N s (reprise ou il en etait)
  | { status: 'downloading' | 'paused'; version: string; name: string; doneBytes: number; totalBytes: number; bytesPerSecond: number; percent?: number; filesLeft?: number; secondsLeft?: number; folder: string; retryInSeconds?: number; retryReason?: MapRetryReason }
  // percent et secondsLeft comptent les octets ET les fichiers (downloadWork) ; filesLeft : a telecharger ou a sortir des archives
  // verifying : tout est telecharge et verifie, la nouvelle carte remplace l'ancienne (quelques secondes)
  | { status: 'verifying'; version: string; name: string; folder: string; doneFiles?: number; totalFiles?: number }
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
  diagState: 'diag:state',
  diagSet: 'diag:set',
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
  profileLogout: 'profile:logout',
  steamLink: 'steam:link',
  newsList: 'news:list',
  newsEvents: 'news:events',
  contentGet: 'content:get',
  spaceGet: 'space:get',
  shopGet: 'shop:get',
  shopBuy: 'shop:buy',
  shopStop: 'shop:stop',
  shopCreator: 'shop:creator',
  wlState: 'wl:state',
  wlSave: 'wl:save',
  wlQuiz: 'wl:quiz',
  wlVoice: 'wl:voice',
  reportSend: 'report:send',
  nanosState: 'nanos:state',
  nanosOpenBranch: 'nanos:open-branch'
} as const

// Bloc profil du grand launcher : compte Discord lie une fois (jeton du site, docs/launcher-api.md du panel)
// application = etat de la candidature ; whitelistOff = serveur ouvert a tous ; staff = membre de l'equipe
export type Profile = { name: string; avatar: string | null; whitelisted: boolean; whitelistOff: boolean; staff: boolean; steamLinked: boolean; application: string | null; character: { name: string; level: number; clanName: string | null } | null }
// offline = le site n'a pas repondu, on ne sait donc pas qui est le joueur
export type ProfileState = { status: 'none'; offline?: boolean } | { status: 'linking' } | { status: 'linked'; profile: Profile }
// Nouvelles du site (panel > Actus et launcher), lues dans le launcher ; body = texte complet
export type NewsItem = { id: string; title: string; publishedAt: string; url: string; tag?: string; imageUrl?: string; excerpt?: string; body?: string }
export type NewsEvent = { id: string; title: string; endsAt: string; url: string }

// Pages internes (shared/pages.ts). Textes du site : reglement et lore
export type LoreView = 'overview' | 'west' | 'east' | 'tingnes'
export type SiteContent = {
  rulesUpdated: string
  rules: Array<{ id: string; title: string; rules: Array<{ title: string; text: string; example?: string }> }>
  lore: Array<{ id: string; label: string; title: string; lead: string; view: LoreView; blocks: Array<{ t: 'p' | 'h' | 'q'; text: string }> }>
}
// Whitelist : etat rendu par /api/public/admission (memes regles que le site, c'est le site qui tranche)
export type AdmissionState = {
  gate: 'connect' | 'whitelisted' | 'status' | 'closed' | 'form'
  inDiscord: boolean
  steamLinked: boolean
  name: string | null
  invite: string
  intro: string
  questions: Array<{ id: string; section?: string; label: string; type: 'short' | 'long' | 'choice'; options: string[]; required: boolean }>
  application: { status: string; answers: Record<string, string>; reviewerNote: string | null; updatedAt: string } | null
  quiz: { state: 'off' | 'none' | 'running' | 'passed' | 'failed'; score: number | null; total: number | null; retryAt: string | null; count: number; seconds: number; pass: number }
  voice: { enabled: boolean; sentence: string; maxSeconds: number; has: boolean; durationMs: number }
}
export type QuizLive = { state: string; index?: number; total?: number; seconds?: number; leftMs?: number; question?: { q: string; answers: string[] } | null; score?: number; pass?: number }
export type QuizAction = { action: 'start' | 'answer' | 'blur'; choice?: number | null; index?: number } | null
export type VoiceTake = { bytes: ArrayBuffer; mime: string; durationMs: number; device: string }
export type PlayerSpace = {
  steamLinked: boolean
  player: { name: string; profession: string | null; level: number; playtimeSec: number; clanName: string | null } | null
  sessionCount: number
  sessions: Array<{ id: string; start: string; end: string | null; durationSec: number }>
  clan: { name: string; members: Array<{ name: string; online: boolean; level: number; profession: string | null; me: boolean }> } | null
  whitelist: { whitelisted: boolean; status: string; label: string }
  purchases: Array<{ id: string; at: string; label: string; amount: number | null; currency: string | null; status: string }>
  oral: { when: string; note: string; at: string } | null
  waitingRoomUrl: string | null
}
// Boutique : offres de la Vitrine du panel. id absent = pas en vente pour l'instant ; paid = nombre d'achats payes
export type ShopState = {
  visible: boolean
  open: boolean
  steamLinked: boolean
  blocked: boolean
  amber: Array<{ id: string; amount: number; price: string; best: boolean; bonus: number; image: string | null }>
  subs: Array<{ id: string | null; tier: string; label: string; price: string; perks: string[]; image: string | null }>
  sub: { tier: string; end: string; stopping: boolean } | null
  creator: string | null
  paid: number
}
// Reponse d'un appel au site : la donnee, ou la phrase a montrer au joueur
export type SiteReply<T> = { ok: true; data: T } | { ok: false; error: string; status: number }

// Ce que la fenetre du mini launcher (renderer/App.tsx) peut demander au processus principal
export type VinheimDesktopApi = {
  window: { minimize(): Promise<void>; close(): Promise<void> }
  server: { status(): Promise<ServerStatus> }
  game: { detect(): Promise<GameDetection>; install(): Promise<void>; launch(): Promise<LaunchResult> }
  // Boost FPS : allume ou non ; set rend la phrase a montrer au joueur
  boost: { state(): Promise<boolean>; set(on: boolean): Promise<LaunchResult> }
  // Config PC et journaux : choix du joueur ; refuser efface ce qui a deja ete envoye
  diag: { state(): Promise<ShareDiag>; set(on: boolean): Promise<SiteReply<ShareDiag>> }
  // community : liens des boutons Aide (salon d'aide, sinon l'invitation Discord) et Actualites (le site)
  links: { open(url: string): Promise<void>; community(): Promise<{ discord: string; help: string; site: string }> }
  // Mise a jour automatique du launcher (electron-updater) : etat, installation, evenement de changement
  update: { state(): Promise<UpdateState>; install(): Promise<void>; onChange(listener: (state: UpdateState) => void): () => void }
  // open = ouvre le client Steam ; running = Steam ouvert et connecte sur ce PC (necessaire pour lancer nanos world)
  steam: { open(): Promise<void>; running(): Promise<boolean> }
  // Profil : etat (jeton garde chiffre sur le PC), liaison du compte par le navigateur
  profile: { state(): Promise<ProfileState>; link(): Promise<ProfileState>; logout(): Promise<ProfileState> }
  news: { list(): Promise<NewsItem[]>; events(): Promise<NewsEvent[]> }
  // Reglement et lore : ceux du site, sinon la copie livree avec le launcher
  content: { get(): Promise<SiteContent> }
  space: { get(): Promise<SiteReply<PlayerSpace>> }
  // Boutique : buy ouvre la page de paiement dans le navigateur et rend le nombre d'achats payes avant celui-ci
  shop: {
    get(): Promise<SiteReply<ShopState>>
    buy(offerId: string): Promise<SiteReply<{ paid: number }>>
    stop(): Promise<SiteReply<null>>
    creator(code: string): Promise<SiteReply<null>>
  }
  // Whitelist, avec le jeton du compte ; steam = relier Steam dans le navigateur
  whitelist: {
    state(): Promise<SiteReply<AdmissionState>>
    save(answers: Record<string, string>, submit: boolean): Promise<SiteReply<null>>
    quiz(action: QuizAction): Promise<SiteReply<QuizLive>>
    voice(take: VoiceTake): Promise<SiteReply<null>>
    steam(): Promise<void>
  }
  report: { send(text: string, category: 'joueur' | 'bug' | 'autre'): Promise<SiteReply<null>> }
  // Branche bleeding-edge de nanos world : etat (relu a chaque appel), page du jeu dans Steam
  nanos: { state(): Promise<NanosState>; openBranch(): Promise<void> }
  map: { state(): Promise<MapState>; download(): Promise<MapState>; pause(): Promise<void>; verify(): Promise<MapState>; onChange(listener: (state: MapState) => void): () => void }
}
