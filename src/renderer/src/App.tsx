import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GameDetection, MapState, NanosState, ServerStatus, UpdateState } from '../../shared/contracts'
import { computeView, launcherUpdateView, mapLine, serverLine } from '../../shared/status'
import logo from './assets/vinheim-logo-rouge.png'

// Mini launcher Vinheim : une seule petite fenetre transparente habillee du kit (docs/maquette-kit, choix B). Trois etats (mise a jour, pret, probleme), decides par
// shared/status.ts. JOUER reste grise tant que la carte n'est pas complete et verifiee.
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
  const [nanos, setNanos] = useState<NanosState | null>(null)

  const refreshGame = useCallback(async () => setGame(await api.game.detect()), [])
  const refreshSteam = useCallback(async () => setSteamRunning(await api.steam.running()), [])
  const refreshServer = useCallback(async () => setServer(await api.server.status()), [])
  // Branche et mise a jour de nanos world : appmanifest relu toutes les 3 s (barre de progression pendant que Steam telecharge)
  const refreshNanos = useCallback(async () => setNanos(await api.nanos.state()), [])

  useEffect(() => {
    const off = api.map.onChange(setMap)
    // nouvelle version du launcher : telechargee tout de suite au demarrage, puis le joueur la lance d'un clic
    const offUpdate = api.update.onChange(setUpdate)
    void api.update.state().then(setUpdate)
    void api.map.state().then(setMap)
    void api.boost.state().then(setBoost)
    void refreshGame(); void refreshSteam(); void refreshServer(); void refreshNanos()
    void api.links.community().then(setLinks).catch(() => setLinks(null))
    const steamTimer = setInterval(() => void refreshSteam(), 5_000)
    const serverTimer = setInterval(() => void refreshServer(), 20_000)
    const gameTimer = setInterval(() => void refreshGame(), 15_000)
    const nanosTimer = setInterval(() => void refreshNanos(), 3_000)
    // Le PC retrouve internet (wifi revenu, cable rebranche) : statut relu tout de suite, et la carte reprend seule si
    // c'est une coupure qui l'avait arretee (sans attendre le nouvel essai automatique d'une minute)
    const onOnline = (): void => {
      void refreshServer()
      void api.map.state().then(state => { if (state.status === 'error' && state.reason === 'network') void api.map.download() })
    }
    window.addEventListener('online', onOnline)
    return () => { off(); offUpdate(); clearInterval(steamTimer); clearInterval(serverTimer); clearInterval(gameTimer); clearInterval(nanosTimer); window.removeEventListener('online', onOnline) }
  }, [refreshGame, refreshSteam, refreshServer, refreshNanos])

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
    panel = message(notice ?? 'Carte à jour', serverLine(server), Boolean(server?.online))
  } else {
    panel = message(view.line)
  }

  return (
    <div className="win">
      <div className="ab fr" />
      <div className="wc">
        <button aria-label="Réduire" onClick={() => void api.window.minimize()}>—</button>
        <button aria-label="Fermer" onClick={() => void api.window.close()}>✕</button>
      </div>
      <div className={title.length > 26 ? 'ab ti long' : 'ab ti'}>{title}</div>

      <section className="ab in" aria-live="polite">{panel}</section>
      {/* Boost FPS : interrupteur du kit (ecran Options) en haut a droite du panneau, quand tout est pret */}
      {canBoost && (
        <button className={boost ? 'ab bf on' : 'ab bf'} role="switch" aria-checked={boost} disabled={busy} onClick={toggleBoost}>
          <span>Boost FPS</span><i />
        </button>
      )}

      <button className={mainLabel.length > 6 ? 'ab bt b1 long' : 'ab bt b1'} disabled={mainDisabled} onClick={() => void onMain()}>
        {mainLabel}<span className="key">ENTRÉE</span>
      </button>
      {/* Aide = le Discord (salon d'aide si configure) */}
      <button className="ab bt b2" onClick={() => open(links?.site)} disabled={!links}>Actualités</button>
      <button className="ab bt b3" onClick={() => open(links?.help)} disabled={!links}>Aide</button>

      <footer className="ab ft">
        {/* Pret : le serveur est deja dans le panneau */}
        <span>{!upd && view.phase === 'ready' ? '' : <span className={server?.online ? 'on' : undefined}>{serverLine(server)}</span>}</span>
        <span className="r">
          {canVerify && <><button className="u" onClick={verify}><span className="key">V</span>Vérifier les fichiers</button><span>·</span></>}
          <span>{mapLine(map)}</span>
        </span>
      </footer>
    </div>
  )
}

function message(text: string, sub?: string, online = false): React.JSX.Element {
  return (
    <>
      <img className="logo" src={logo} alt="Vinheim" draggable={false} />
      <p className="m">{text}</p>
      {sub && <p className={online ? 'sub on' : 'sub'}>{sub}</p>}
    </>
  )
}

function progress(label: string, action: React.JSX.Element | null, percent: number | null, detail: string): React.JSX.Element {
  const value = percent ?? 0
  return (
    <>
      <img className="logo small" src={logo} alt="Vinheim" draggable={false} />
      <div className="prog">
        <div className="prow head"><span className="m">{label}</span>{action}</div>
        <div className="trk" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}><i style={{ width: `${value}%` }} /></div>
        <div className="prow"><span>{percent !== null ? `${percent} %` : ''}</span><span>{detail}</span></div>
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
