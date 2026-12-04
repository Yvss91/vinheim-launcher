import { useCallback, useEffect, useMemo, useState } from 'react'
import type { GameDetection, MapState, ServerStatus, UpdateState } from '../../shared/contracts'
import { computeView, launcherUpdateView, mapLine, serverLine } from '../../shared/status'
import logo from './assets/vinheim-logo-rouge.png'

// Mini launcher Vinheim : une seule petite fenetre. Trois etats (mise a jour, pret, probleme), decides par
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
  const [update, setUpdate] = useState<UpdateState | null>(null)

  const refreshGame = useCallback(async () => setGame(await api.game.detect()), [])
  const refreshSteam = useCallback(async () => setSteamRunning(await api.steam.running()), [])
  const refreshServer = useCallback(async () => setServer(await api.server.status()), [])

  useEffect(() => {
    const off = api.map.onChange(setMap)
    // nouvelle version du launcher : telechargee tout de suite au demarrage, puis le joueur la lance d'un clic
    const offUpdate = api.update.onChange(setUpdate)
    void api.update.state().then(setUpdate)
    void api.map.state().then(setMap)
    void refreshGame(); void refreshSteam(); void refreshServer()
    void api.links.community().then(setLinks).catch(() => setLinks(null))
    const steamTimer = setInterval(() => void refreshSteam(), 5_000)
    const serverTimer = setInterval(() => void refreshServer(), 20_000)
    const gameTimer = setInterval(() => void refreshGame(), 15_000)
    // Le PC retrouve internet (wifi revenu, cable rebranche) : statut relu tout de suite, et la carte reprend seule si
    // c'est une coupure qui l'avait arretee (sans attendre le nouvel essai automatique d'une minute)
    const onOnline = (): void => {
      void refreshServer()
      void api.map.state().then(state => { if (state.status === 'error' && state.reason === 'network') void api.map.download() })
    }
    window.addEventListener('online', onOnline)
    return () => { off(); offUpdate(); clearInterval(steamTimer); clearInterval(serverTimer); clearInterval(gameTimer); window.removeEventListener('online', onOnline) }
  }, [refreshGame, refreshSteam, refreshServer])

  const view = useMemo(() => computeView({ game, map, steamRunning, server }), [game, map, steamRunning, server])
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
      if (view.phase !== 'problem') return
      if (view.action === 'install') await api.game.install()
      else if (view.action === 'steam') await api.steam.open()
      // REESSAYER : on relit tout, et on relance la carte si c'est elle qui coincait
      await Promise.all([refreshGame(), refreshSteam(), refreshServer()])
      if (map.status === 'error') await api.map.download()
    } finally { setBusy(false) }
  }

  const mainLabel = upd?.phase === 'ready' ? 'METTRE À JOUR' : upd ? 'MISE À JOUR…' : view.phase === 'problem' ? (view.action === 'install' ? 'INSTALLER' : view.action === 'steam' ? 'OUVRIR STEAM' : 'RÉESSAYER') : 'JOUER'
  const mainDisabled = upd ? busy || upd.phase !== 'ready' : busy || view.phase === 'update' || view.phase === 'checking'
  const open = (url: string | undefined): void => { if (url) void api.links.open(url) }
  // Verification complete a la demande : seulement quand la carte est installee et que rien d'autre ne tourne
  const canVerify = map.status === 'ready' || (map.status === 'error' && map.reason === 'corrupt')

  return (
    <div className="mini">
      <header className="bar">
        <span className="bar-title">Vinheim</span>
        <button className="bar-btn" aria-label="Réduire" onClick={() => void api.window.minimize()}>—</button>
        <button className="bar-btn" aria-label="Fermer" onClick={() => void api.window.close()}>✕</button>
      </header>

      <img className="logo" src={logo} alt="Vinheim" draggable={false} />

      <section className="state" aria-live="polite">
        {upd ? (
          <>
            <p className="state-title">{upd.line}</p>
            {upd.phase === 'downloading' ? (
              <>
                <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={upd.percent}>
                  <div className="progress-fill" style={{ width: `${upd.percent}%` }} />
                </div>
                <p className="state-sub">{upd.percent} % · le launcher te proposera de redémarrer juste après</p>
              </>
            ) : (
              <p className="state-sub">{upd.sub}</p>
            )}
          </>
        ) : view.phase === 'problem' ? (
          <>
            <p className="state-title">{view.title}</p>
            <p className="state-sub">{view.solution}</p>
          </>
        ) : view.phase === 'update' ? (
          <>
            <div className="state-row">
              <p className="state-line">{view.line}</p>
              {view.canPause && <button className="link" onClick={() => void (view.paused ? api.map.download() : api.map.pause())}>{view.paused ? 'Reprendre' : 'Pause'}</button>}
            </div>
            <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.percent ?? 0}>
              <div className="progress-fill" style={{ width: `${view.percent ?? 0}%` }} />
            </div>
            <p className="state-sub">{view.percent !== null ? `${view.percent} % · ` : ''}{view.detail}</p>
          </>
        ) : (
          <p className="state-line">{notice ?? view.line}</p>
        )}
      </section>

      <div className="actions">
        <button className="play" disabled={mainDisabled} onClick={() => void onMain()}>{mainLabel}</button>
        {/* Aide = le Discord (salon d'aide si configure) : un seul bouton */}
        <button className="small" onClick={() => open(links?.site)} disabled={!links}>Actualités</button>
        <button className="small" onClick={() => open(links?.help)} disabled={!links}>Aide</button>
      </div>

      <footer className="foot">
        <span className={server?.online ? 'foot-server on' : 'foot-server'}>{serverLine(server)}</span>
        <span className="foot-right">
          {canVerify && <button className="foot-link" onClick={() => void api.map.verify()}>Vérifier les fichiers</button>}
          <span>{mapLine(map)}</span>
        </span>
      </footer>
    </div>
  )
}
