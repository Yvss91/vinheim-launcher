import { Check, Copy, FolderOpen, RefreshCw, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AccountState, CommunityFeed, GameDetection, LauncherSettings, MapState, ResolvedServer, ServerChoice, ServerStatus, SteamAccount, UpdateState } from '../../shared/contracts'
import { playAction } from '../../shared/action'
import { formatBytes } from '../../shared/map'
import { BanBanner, ProfilePage, WhitelistPage } from './components/Account'
import { Brush } from './components/Brush'
import { Column, type PageId } from './components/Column'
import { AnnounceBox, HomePanels } from './components/Community'
import { DiscordIcon, SteamIcon } from './components/Icons'
import { LoginGate } from './components/LoginGate'
import { TitleBar } from './components/TitleBar'
import { platformApi } from './services/platform'

type Notify = (message: string, tone?: 'ok' | 'error') => void

const TITLES: Record<PageId, string> = { home: 'Accueil', install: 'Installation', whitelist: 'Whitelist', profile: 'Profil', settings: 'Paramètres' }

export default function App(): React.JSX.Element {
  const [page, setPage] = useState<PageId>('home')
  const [account, setAccount] = useState<AccountState | null>(null)
  // undefined = pas encore lu ; null = aucun compte Steam sur ce PC
  const [steam, setSteam] = useState<SteamAccount | undefined>(undefined)
  const [status, setStatus] = useState<ServerStatus | null>(null)
  const [server, setServer] = useState<ResolvedServer | null>(null)
  const [feed, setFeed] = useState<CommunityFeed | null>(null)
  const [game, setGame] = useState<GameDetection | null>(null)
  const [map, setMap] = useState<MapState>({ status: 'checking' })
  const [settings, setSettings] = useState<LauncherSettings | null>(null)
  const [version, setVersion] = useState('')
  const [update, setUpdate] = useState<UpdateState>({ status: 'idle' })
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'error' } | null>(null)
  const [launching, setLaunching] = useState(false)

  // L'adresse se relit apres le statut : c'est lui qui detecte un serveur heberge sur ce PC
  const refreshStatus = useCallback(() => { void window.vinheim.server.status().then(next => { setStatus(next); return window.vinheim.server.address() }).then(setServer) }, [])
  const refreshGame = useCallback(() => { void window.vinheim.game.detect().then(setGame) }, [])
  const refreshFeed = useCallback((force = false) => { void window.vinheim.community.feed(force).then(setFeed) }, [])
  const refreshSteam = useCallback(async (): Promise<SteamAccount> => { const found = await window.vinheim.steam.detect(); setSteam(found); return found }, [])

  useEffect(() => {
    // Compte Discord, whitelist et ban : API launcher du panel (processus principal), jeton garde par safeStorage
    void platformApi.restoreSession().then(setAccount)
    void refreshSteam()
    void Promise.all([window.vinheim.settings.get(), window.vinheim.app.info()]).then(([prefs, info]) => { setSettings(prefs); setVersion(info.version) })
    refreshStatus(); refreshGame(); refreshFeed()
    void window.vinheim.update.state().then(setUpdate)
    void window.vinheim.map.state().then(setMap)
    const stopUpdate = window.vinheim.update.onChange(setUpdate)
    const stopMap = window.vinheim.map.onChange(setMap)
    const timer = window.setInterval(refreshStatus, 30_000)
    const feedTimer = window.setInterval(() => refreshFeed(), 120_000)
    return () => { window.clearInterval(timer); window.clearInterval(feedTimer); stopUpdate(); stopMap() }
  }, [refreshStatus, refreshGame, refreshFeed, refreshSteam])

  // Retour sur le launcher (apres le navigateur ou Steam) : compte et Steam relus, au plus toutes les 15 s
  const lastFocusRefresh = useRef(0)
  useEffect(() => {
    const onFocus = (): void => {
      if (Date.now() - lastFocusRefresh.current < 15_000) return
      lastFocusRefresh.current = Date.now()
      void platformApi.refresh().then(setAccount)
      void refreshSteam()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refreshSteam])

  // Choix Principal / Test : enregistre tout de suite, puis statut et adresse relus pour le nouveau serveur
  const chooseServer = async (choice: ServerChoice): Promise<void> => {
    if (!settings || settings.gameServer === choice) return
    setSettings(await window.vinheim.settings.save({ ...settings, gameServer: choice }))
    setStatus(null); setServer(null); refreshStatus()
  }

  const notify: Notify = (message, tone = 'ok') => { setToast({ message, tone }); window.setTimeout(() => setToast(null), 3800) }
  const choice = settings?.gameServer ?? 'main'
  const action = playAction({ account, game, map, status, choice })

  const run = async (): Promise<void> => {
    switch (action.id) {
      case 'install-game': await window.vinheim.game.install(); notify('Steam ouvre l’installation de nanos world.'); return
      case 'map-download': void window.vinheim.map.download(); return
      case 'map-pause': await window.vinheim.map.pause(); return
      case 'map-retry': refreshGame(); void window.vinheim.map.check(); return
      case 'apply': setPage('whitelist'); return
      case 'play': {
        if (launching) return
        setLaunching(true)
        const result = await window.vinheim.game.launch()
        notify(result.message, result.success ? 'ok' : 'error')
        window.setTimeout(() => setLaunching(false), 4_000)
        return
      }
      default:
    }
  }
  const runLink = (): void => { if (action.id === 'map-pause') void window.vinheim.map.pause(); else setPage('whitelist') }

  // Entree = action du bouton, quand rien d'autre n'a le focus
  const runRef = useRef(run)
  useEffect(() => { runRef.current = run })
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || event.repeat) return
      const target = event.target as HTMLElement | null
      if (target && target !== document.body) return
      void runRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const loading = !account || steam === undefined
  const gate = !loading && (!account.session || !steam)

  return <div className="app">
    <TitleBar version={version}/>
    {loading && <div className="splash"><div className="bg"/><span>Chargement…</span></div>}
    {gate && <><div className="bg gate-bg"/><LoginGate account={account} setAccount={setAccount} steam={steam} refreshSteam={refreshSteam} notify={notify}/></>}
    {!loading && !gate && <>
      <Column page={page} onChange={setPage} status={status} choice={choice} choose={next => void chooseServer(next)} action={launching && action.id === 'play' ? { ...action, label: 'Lancement…', tone: 'wait' } : action} run={() => void run()} runLink={runLink}/>
      <main className={`stage ${page === 'home' ? 'home' : 'inner'}`} key={page}>
        {page === 'home'
          ? <Home account={account} update={update} feed={feed}/>
          : <InnerPage title={TITLES[page]}>
              {page === 'install' && <Install game={game} map={map} update={update} server={server} version={version} refresh={() => { refreshGame(); void window.vinheim.map.check() }} notify={notify}/>}
              {page === 'whitelist' && <WhitelistPage account={account} setAccount={setAccount} notify={notify} feed={feed}/>}
              {page === 'profile' && <ProfilePage account={account} setAccount={setAccount} notify={notify} steam={steam} feed={feed}/>}
              {page === 'settings' && settings && <SettingsPage settings={settings} map={map} version={version} update={setSettings} notify={notify} onSaved={refreshStatus}/>}
            </InnerPage>}
      </main>
      <ProfileChip account={account} steam={!!steam} onClick={() => setPage('profile')}/>
    </>}
    {toast && <div className={`toast ${toast.tone}`} role="status">{toast.tone === 'ok' ? <Check size={16}/> : <X size={16}/>}{toast.message}</div>}
  </div>
}

function ProfileChip({ account, steam, onClick }: { account: AccountState; steam: boolean; onClick(): void }): React.JSX.Element {
  const session = account.session
  return <button type="button" className="me" onClick={onClick} title="Profil">
    <span className="avatar">{session?.avatarUrl ? <img src={session.avatarUrl} alt="" width={34} height={34}/> : (session?.displayName ?? '?').replace(/[^\p{L}\p{N}]/gu, '').charAt(0).toUpperCase()}</span>
    <span><strong>{session?.displayName}</strong><small><DiscordIcon size={12}/>{steam && <SteamIcon size={12}/>}{account.staffLabel && <em>{account.staffLabel}</em>}</small></span>
  </button>
}

// Page interieure : bandeau d'image coupe en biais, coup de pinceau et titre, contenu sur fond sombre
function InnerPage({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return <>
    <div className="banner" aria-hidden="true"/>
    <div className="page-title"><Brush/><h1 className="title-xl">{title}</h1></div>
    <div className="page-body">{children}</div>
  </>
}

function Home({ account, update, feed }: { account: AccountState; update: UpdateState; feed: CommunityFeed | null }): React.JSX.Element {
  return <section className="home-screen">
    <div className="bg home-bg" aria-hidden="true"/>
    <div className="home-top">
      <AnnounceBox feed={feed}/>
      <UpdateBanner update={update}/>
      <BanBanner account={account}/>
    </div>
    <HomePanels feed={feed}/>
  </section>
}

// Mise a jour du launcher lui-meme : telechargement en fond, puis « Redemarrer »
function UpdateBanner({ update }: { update: UpdateState }): React.JSX.Element | null {
  if (update.status === 'downloading') return <div className="strip"><b>Launcher</b><span>Version {update.version} en téléchargement… {update.percent} %</span></div>
  if (update.status !== 'ready') return null
  return <div className="strip"><b>Launcher</b><span>La version {update.version} est prête.</span><button type="button" className="btn red small" onClick={() => void window.vinheim.update.install()}>Redémarrer</button></div>
}

function mapLine(map: MapState): { text: string; tone: 'ok' | 'wait' | 'red'; badge: string; percent?: number } {
  switch (map.status) {
    case 'disabled': return { text: 'Téléchargée par nanos world à la connexion', tone: 'ok', badge: 'Auto' }
    case 'checking': return { text: 'Vérification…', tone: 'wait', badge: '…' }
    case 'ready': return { text: `Version ${map.version}, à jour`, tone: 'ok', badge: 'Prête' }
    case 'missing': return { text: `Pas encore téléchargée · ${formatBytes(map.downloadBytes)} via Cloudflare`, tone: 'red', badge: 'À télécharger' }
    case 'outdated': return { text: `Version ${map.installed ?? '?'} → ${map.version} · ${formatBytes(map.downloadBytes)}`, tone: 'wait', badge: 'Mise à jour' }
    case 'downloading':
    case 'paused': {
      const percent = map.totalBytes ? Math.floor((map.doneBytes / map.totalBytes) * 100) : 0
      return { text: `${formatBytes(map.doneBytes)} / ${formatBytes(map.totalBytes)} via Cloudflare${map.status === 'paused' ? ' · en pause' : ''}`, tone: 'red', badge: `${percent} %`, percent }
    }
    case 'error': return { text: map.message, tone: 'red', badge: 'Erreur' }
  }
}

function Install({ game, map, update, server, version, refresh, notify }: { game: GameDetection | null; map: MapState; update: UpdateState; server: ResolvedServer | null; version: string; refresh(): void; notify: Notify }): React.JSX.Element {
  const line = mapLine(map)
  const address = server ? `${server.host}:${server.port}` : ''
  const copy = async (): Promise<void> => {
    try { await navigator.clipboard.writeText(address); notify('Adresse copiée.') }
    catch { notify('Copie impossible : sélectionne l’adresse à la main.', 'error') }
  }
  const launcherLine = update.status === 'downloading' ? `Version ${update.version} en téléchargement… ${update.percent} %` : update.status === 'ready' ? `Version ${update.version} prête, au prochain démarrage` : `Version ${version}${update.status === 'up-to-date' ? ', la plus récente' : ''}`
  return <>
    <p className="lead">Ce que ton PC doit avoir pour lancer Vinheim. Le launcher s’occupe de la map tout seul.</p>
    <div className="card rows">
      <div className="row"><span className="sq"><SteamIcon size={18}/></span><span className="t"><b>{game?.appName ?? 'nanos world'}</b><small>{!game ? 'Recherche de Steam…' : !game.steamFound ? 'Steam introuvable : installe-le puis Vérifier' : game.installed ? `Installé par Steam dans ${game.libraryPath ?? 'ta bibliothèque'}` : 'Pas installé : le bouton rouge ouvre Steam'}</small></span><em className={game?.installed ? 'ok' : 'red'}>{game?.installed ? <><Check size={14}/>Prêt</> : 'À installer'}</em></div>
      <div className="row"><span className="sq map">V</span><span className="t"><b>Map {'name' in map ? map.name : 'de Vinheim'}</b><small>{line.text}</small>{line.percent !== undefined && <i className="bar"><i style={{ width: `${line.percent}%` }}/></i>}</span><em className={line.tone}>{line.tone === 'ok' && <Check size={14}/>}{line.badge}</em></div>
      <div className="row"><span className="sq">L</span><span className="t"><b>Launcher</b><small>{launcherLine}</small></span><em className={update.status === 'error' ? 'red' : 'ok'}>{update.status === 'error' ? 'Erreur' : <><Check size={14}/>À jour</>}</em></div>
    </div>
    <div className="buttons">
      <button type="button" className="btn" onClick={() => { refresh(); notify('Vérification relancée.') }}><RefreshCw size={16}/>Vérifier les fichiers</button>
      <button type="button" className="btn" disabled={!server} onClick={() => void copy()}><Copy size={16}/>Copier l’adresse du serveur</button>
    </div>
  </>
}

function Switch({ checked, onChange }: { checked: boolean; onChange(value: boolean): void }): React.JSX.Element {
  return <span className="switch"><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)}/><i aria-hidden="true"/></span>
}

function SettingsPage({ settings, map, version, update, notify, onSaved }: { settings: LauncherSettings; map: MapState; version: string; update(value: LauncherSettings): void; notify: Notify; onSaved(): void }): React.JSX.Element {
  const set = <K extends keyof LauncherSettings>(key: K, value: LauncherSettings[K]) => update({ ...settings, [key]: value })
  const save = async (): Promise<void> => {
    try { await window.vinheim.settings.save(settings); notify('Paramètres enregistrés.'); onSaved() }
    catch { notify('Enregistrement impossible.', 'error') }
  }
  const folder = 'folder' in map ? map.folder : null
  return <>
    <div className="card rows">
      <label className="row"><span className="t"><b>Fermer le launcher quand le jeu démarre</b></span><Switch checked={settings.closeOnLaunch} onChange={value => set('closeOnLaunch', value)}/></label>
      <label className="row"><span className="t"><b>Démarrer avec Windows</b></span><Switch checked={settings.launchAtStartup} onChange={value => set('launchAtStartup', value)}/></label>
      <label className="row"><span className="t"><b>Mises à jour de la map</b><small>Télécharger tout seul quand une nouvelle version sort</small></span><Switch checked={settings.autoUpdateMap} onChange={value => set('autoUpdateMap', value)}/></label>
      <div className="row"><span className="t"><b>Dossier de la map</b><small>{folder ? `${folder}\\Assets` : 'nanos world pas encore trouvé'}</small></span><button type="button" className="btn" disabled={!folder} onClick={() => void window.vinheim.map.openFolder()}><FolderOpen size={16}/>Ouvrir</button></div>
    </div>
    <div className="buttons">
      <button type="button" className="btn red" onClick={() => void save()}>Enregistrer</button>
      <button type="button" className="btn" onClick={async () => { const path = await window.vinheim.logs.export(); if (path) notify('Logs exportés.') }}>Exporter les logs</button>
      <span className="version">Launcher {version}</span>
    </div>
  </>
}
