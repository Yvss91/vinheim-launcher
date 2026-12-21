import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GameDetection, MapState, NanosState, NewsItem, ProfileState, ServerStatus, UpdateState } from '../../shared/contracts'
import { computeView, launcherUpdateView, mapLine, serverLine } from '../../shared/status'
import logo from './assets/vinheim-logo-rouge.png'
import heroVideo from './assets/kit/fond-menu-loop.webm'

// Launcher Vinheim : une fenetre transparente de 960 x 580 habillee du kit (maquette « grand launcher » du 2026-12-20).
// A gauche la grande image du kit avec le logo et l'etat (carte, serveur, Boost FPS) ; a droite le profil et les
// actualites du site. Trois etats (mise a jour, pret, probleme), decides par shared/status.ts. JOUER reste grise tant
// que la carte n'est pas complete et verifiee.
declare const __APP_VERSION__: string
const api = window.vinheim

export default function App(): React.JSX.Element {
  const [map, setMap] = useState<MapState>({ status: 'checking' })
  const [game, setGame] = useState<GameDetection | null>(null)
  const [steamRunning, setSteamRunning] = useState<boolean | null>(null)
  const [server, setServer] = useState<ServerStatus | null>(null)
  const [links, setLinks] = useState<{ discord: string; help: string; site: string } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [boost, setBoost] = useState<boolean | null>(null)
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [profile, setProfile] = useState<ProfileState>({ status: 'none' })
  const [news, setNews] = useState<NewsItem[]>([])
  const [nanos, setNanos] = useState<NanosState | null>(null)

  const refreshGame = useCallback(async () => setGame(await api.game.detect()), [])
  const refreshSteam = useCallback(async () => setSteamRunning(await api.steam.running()), [])
  const refreshServer = useCallback(async () => setServer(await api.server.status()), [])
  const refreshProfile = useCallback(async () => setProfile(await api.profile.state()), [])
  const refreshNews = useCallback(async () => setNews(await api.news.list().catch(() => [])), [])
  // Branche et mise a jour de nanos world : appmanifest relu toutes les 3 s (barre de progression pendant que Steam telecharge)
  const refreshNanos = useCallback(async () => setNanos(await api.nanos.state()), [])

  useEffect(() => {
    const off = api.map.onChange(setMap)
    // nouvelle version du launcher : telechargee tout de suite au demarrage, puis le joueur la lance d'un clic
    const offUpdate = api.update.onChange(setUpdate)
    void api.update.state().then(setUpdate)
    void api.map.state().then(setMap)
    void api.boost.state().then(setBoost)
    void refreshGame(); void refreshSteam(); void refreshServer(); void refreshProfile(); void refreshNews(); void refreshNanos()
    void api.links.community().then(setLinks).catch(() => setLinks(null))
    const steamTimer = setInterval(() => void refreshSteam(), 5_000)
    const serverTimer = setInterval(() => void refreshServer(), 20_000)
    const gameTimer = setInterval(() => void refreshGame(), 15_000)
    // Profil et actualites : relus toutes les minutes (le site limite deja ses appels)
    const siteTimer = setInterval(() => { void refreshProfile(); void refreshNews() }, 60_000)
    const nanosTimer = setInterval(() => void refreshNanos(), 3_000)
    // Le PC retrouve internet (wifi revenu, cable rebranche) : statut relu tout de suite, et la carte reprend seule si
    // c'est une coupure qui l'avait arretee (sans attendre le nouvel essai automatique d'une minute)
    const onOnline = (): void => {
      void refreshServer()
      void api.map.state().then(state => { if (state.status === 'error' && state.reason === 'network') void api.map.download() })
    }
    window.addEventListener('online', onOnline)
    return () => { off(); offUpdate(); clearInterval(steamTimer); clearInterval(serverTimer); clearInterval(gameTimer); clearInterval(siteTimer); clearInterval(nanosTimer); window.removeEventListener('online', onOnline) }
  }, [refreshGame, refreshSteam, refreshServer, refreshProfile, refreshNews, refreshNanos])

  // Liaison en cours : on redemande l'etat toutes les 2 s jusqu'a la fin
  useEffect(() => {
    if (profile.status !== 'linking') return
    const timer = setInterval(() => void refreshProfile(), 2_000)
    return () => clearInterval(timer)
  }, [profile.status, refreshProfile])
  const linkAccount = (): void => { void api.profile.link().then(setProfile) }

  const view = useMemo(() => computeView({ game, map, steamRunning, server, nanos }), [game, map, steamRunning, server, nanos])
  const upd = useMemo(() => launcherUpdateView(update), [update])
  useEffect(() => { if (view.phase !== 'ready') setNotice(null) }, [view.phase])

  async function onMain(): Promise<void> {
    if (busy) return
    if (upd?.phase === 'ready') { setBusy(true); await api.update.install(); return }
    if (upd) return
    setBusy(true)
    try {
      if (view.phase === 'ready') {
        const result = await api.game.launch()
        setNotice(result.message)
        return
      }
      if (view.phase === 'update' && view.force) { await api.nanos.forceUpdate(); return }
      if (view.phase !== 'problem') return
      if (view.action === 'install') await api.game.install()
      else if (view.action === 'steam') await api.steam.open()
      else if (view.action === 'branch') await api.nanos.openBranch()
      // REESSAYER : on relit tout, et on relance la carte si c'est elle qui coincait
      await Promise.all([refreshGame(), refreshSteam(), refreshServer(), refreshNanos()])
      if (map.status === 'error') await api.map.download()
    } finally { setBusy(false) }
  }

  const forceNanos = view.phase === 'update' && Boolean(view.force)
  const mainLabel = upd?.phase === 'ready' ? 'METTRE À JOUR' : upd ? 'MISE À JOUR…' : forceNanos ? 'FORCER LA MAJ' : view.phase === 'problem' ? (view.action === 'install' ? 'INSTALLER' : view.action === 'steam' || view.action === 'branch' ? 'OUVRIR STEAM' : 'RÉESSAYER') : 'JOUER'
  const mainDisabled = upd ? busy || upd.phase !== 'ready' : busy || (view.phase === 'update' && !forceNanos) || view.phase === 'checking'
  const open = (url: string | undefined): void => { if (url) void api.links.open(url) }
  // Verification complete a la demande : seulement quand la carte est installee et que rien d'autre ne tourne
  const canVerify = !upd && (map.status === 'ready' || (map.status === 'error' && map.reason === 'corrupt'))
  const verify = (): void => { if (canVerify) void api.map.verify() }

  // Boost FPS : pose avant le lancement, donc propose quand tout est pret
  const canBoost = !upd && view.phase === 'ready' && boost !== null
  const toggleBoost = (): void => {
    if (!canBoost || busy) return
    setBusy(true)
    // Pas de phrase apres le clic : l'interrupteur montre l'etat ; un reglage non pose est repris au lancement du jeu
    void api.boost.set(!boost).then(() => setBoost(!boost)).finally(() => setBusy(false))
  }

  // Raccourcis : Entree = gros bouton, V = verifier les fichiers. Entree sur un bouton qui a le focus reste a ce bouton.
  const keys = useRef({ main: onMain, verify, mainDisabled })
  keys.current = { main: onMain, verify, mainDisabled }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return
      if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) { if (!keys.current.mainDisabled) void keys.current.main() }
      else if (event.key === 'v' || event.key === 'V') keys.current.verify()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Bandeau titre : l'etat courant en majuscules
  const title = upd ? 'MISE À JOUR DU LAUNCHER' : view.phase === 'problem' ? view.title.toUpperCase() : view.phase === 'ready' ? 'PRÊT À JOUER' : view.phase === 'update' && view.title ? view.title : mapTitle(map)
  const version = 'version' in map && map.version ? `Carte v${map.version}` : ''
  const retrying = map.status === 'downloading' && Boolean(map.retryInSeconds)

  // Boost FPS : interrupteur du kit ancre en bas a gauche du hero, quand tout est pret
  const boostSwitch = canBoost
    ? (
      <button className={boost ? 'bf-box on' : 'bf-box'} role="switch" aria-checked={boost} disabled={busy} onClick={toggleBoost}>
        <i />
        <span className="bf-txt"><b>Boost FPS</b><span>{boost ? 'Activé' : 'Coupé'}</span></span>
      </button>
    )
    : null

  let panel: React.JSX.Element
  if (upd?.phase === 'downloading') {
    panel = progress(upd.line, null, upd.percent, 'le launcher redémarre juste après')
  } else if (upd) {
    panel = message(upd.line, upd.sub)
  } else if (view.phase === 'update') {
    const pause = view.canPause ? <button className="key" onClick={() => void (view.paused ? api.map.download() : api.map.pause())}>{view.paused ? 'REPRENDRE' : 'PAUSE'}</button> : null
    panel = progress(view.title || retrying || !version ? view.line : version, pause, view.percent, view.detail)
  } else if (view.phase === 'problem') {
    panel = message(view.solution)
  } else if (view.phase === 'ready') {
    panel = message(notice ?? 'Carte à jour', notice ? undefined : 'Prête au lancement')
  } else {
    panel = message(view.line)
  }

  return (
    <div className={!upd && view.phase === 'problem' ? 'win problem' : 'win'}>
      <div className="ab fr" />
      <div className={title.length > 40 ? 'ab ti long' : 'ab ti'}>{title}</div>
      {/* Apres le titre : sa zone de deplacement (app-region: drag) avalerait sinon les clics sur ces boutons */}
      <div className="wc">
        <button aria-label="Réduire" onClick={() => void api.window.minimize()}>—</button>
        <button aria-label="Fermer" onClick={() => void api.window.close()}>✕</button>
      </div>

      <section className="ab hero" aria-live="polite">
        <video className="hero-bg" src={heroVideo} autoPlay loop muted playsInline preload="auto" aria-hidden="true" />
        <div className={server?.online ? 'srv-pill on' : 'srv-pill'}>
          <span className={server?.online ? 'dot on' : 'dot'} />
          <span>{serverLine(server)}</span>
        </div>
        {panel}
        {boostSwitch}
      </section>

      {/* Profil : compte lie une fois dans le navigateur ; sinon un bouton pour le lier */}
      <section className={profile.status === 'linked' ? 'ab pf' : 'ab pf unlinked'}>
        {profile.status === 'linked' ? (
          <>
            {profile.profile.avatar ? <img className="av" src={profile.profile.avatar} alt="" draggable={false} /> : <span className="av">{(profile.profile.character?.name || profile.profile.name).slice(0, 1).toUpperCase()}</span>}
            <div className="pi">
              <div className="pi-top">
                <b>{profile.profile.name}</b>
                {profile.profile.whitelisted && <span className="wl">Whitelisté</span>}
              </div>
              {profile.profile.character && <span className="pi-char">{profile.profile.character.name} · Niv. {profile.profile.character.level}</span>}
              {profile.profile.character?.clanName && <span className="pi-clan">{profile.profile.character.clanName}</span>}
            </div>
          </>
        ) : (
          <>
            <p className="pf-hint">Lie ton compte Discord pour afficher ton perso</p>
            <button className="link" onClick={linkAccount} disabled={profile.status === 'linking'}>
              {profile.status === 'linking' ? 'Valide dans ton navigateur…' : 'Connecter mon compte'}
            </button>
          </>
        )}
      </section>

      {/* Actualites du site : un clic ouvre la nouvelle */}
      <section className="ab nw">
        <div className="nw-head">
          <h2>ACTUALITÉS</h2>
          <span>vinheim.fr</span>
        </div>
        {news.map(n => (
          <button key={n.id} className="it" onClick={() => open(n.url)}>
            <span className="it-body">
              <b>{n.title}</b>
              <span className="dt">{newsDate(n.publishedAt)}</span>
            </span>
            <span className="chev" aria-hidden="true">›</span>
          </button>
        ))}
      </section>

      {!mainDisabled && <div className="glow-b1" aria-hidden="true" />}
      <button className={mainLabel.length > 6 ? 'ab bt b1 long' : 'ab bt b1'} disabled={mainDisabled} onClick={() => void onMain()}>
        {mainLabel}<span className="key">ENTRÉE</span>
      </button>
      {/* Mon espace = l'espace joueur du site ; Aide = le Discord (salon d'aide si configure) */}
      <button className="ab bt b2" onClick={() => open(links ? `${links.site}/compte` : undefined)} disabled={!links}>Mon espace</button>
      <button className="ab bt b3" onClick={() => open(links?.help)} disabled={!links}>Aide</button>

      <footer className="ab ft">
        <span className="ver">Vinheim Launcher · v{__APP_VERSION__}</span>
        <span className="r">
          {canVerify && <><button className="u" onClick={verify}><span className="key">V</span>Vérifier les fichiers</button><span className="sep">·</span></>}
          <span>{mapLine(map)}</span>
        </span>
      </footer>
    </div>
  )
}

function message(text: string, sub?: string): React.JSX.Element {
  return (
    <div className="hc">
      <img className="logo" src={logo} alt="Vinheim" draggable={false} />
      <p className="m">{text}</p>
      {sub && <p className="sub">{sub}</p>}
    </div>
  )
}

// Date courte d'une nouvelle : « 18 déc. »
function newsDate(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })
}

function progress(label: string, action: React.JSX.Element | null, percent: number | null, detail: string): React.JSX.Element {
  const value = percent ?? 0
  return (
    <>
      <div className="hc top"><img className="logo maj" src={logo} alt="Vinheim" draggable={false} /></div>
      <div className="prog">
        <div className="prow head"><span className="m">{label}</span>{action}</div>
        <div className="kit-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
          <div className="kit-bar-clip"><div className="kit-bar-fill" style={{ width: `${value}%` }} /></div>
        </div>
        <div className="prow"><span className="pct">{percent !== null ? `${percent} %` : ''}</span><span>{detail}</span></div>
      </div>
    </>
  )
}

// Titre court de la carte pendant une mise a jour (la ligne detaillee va dans le panneau)
function mapTitle(map: MapState): string {
  switch (map.status) {
    case 'downloading': return 'MISE À JOUR DE LA CARTE'
    case 'paused': return 'TÉLÉCHARGEMENT EN PAUSE'
    case 'scanning': case 'checking': return 'VÉRIFICATION DE LA CARTE'
    case 'verifying': return 'INSTALLATION DE LA CARTE'
    default: return 'MISE À JOUR DE LA CARTE'
  }
}
