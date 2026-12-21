import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GameDetection, MapState, NanosState, NewsItem, ProfileState, ServerStatus, UpdateState } from '../../shared/contracts'
import { computeView, launcherUpdateView, mapLine } from '../../shared/status'
import logo from './assets/vinheim-logo-rouge.png'
import heroBg from './assets/hero-vinheim-v4.jpg'
import fallbackCardBg from './assets/kit/fond-menu.webp'

// Launcher Vinheim (design v4 — 1120 x 640 transparent avec silhouette decoupee SVG).
// Sidebar a gauche (profil, navigation site/Discord, version, Boost FPS) ; scene anime Vinland Saga plein cadre a
// droite avec logo, statut serveur, bouton JOUER, Patch-Notes, 4 cartes Actualites et barre d'etat/progression en bas.
declare const __APP_VERSION__: string
const api = window.vinheim

const DEFAULT_PATCH_NOTES = [
  { title: 'Combat & armes', text: 'Ajustement 1M, bouclier & lance' },
  { title: 'Carte VinlandHiver', text: 'Optimisations et ambiance hiver' }
]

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
  const refreshNanos = useCallback(async () => setNanos(await api.nanos.state()), [])

  useEffect(() => {
    const off = api.map.onChange(setMap)
    const offUpdate = api.update.onChange(setUpdate)
    void api.update.state().then(setUpdate)
    void api.map.state().then(setMap)
    void api.boost.state().then(setBoost)
    void refreshGame(); void refreshSteam(); void refreshServer(); void refreshProfile(); void refreshNews(); void refreshNanos()
    void api.links.community().then(setLinks).catch(() => setLinks(null))
    const steamTimer = setInterval(() => void refreshSteam(), 5_000)
    const serverTimer = setInterval(() => void refreshServer(), 20_000)
    const gameTimer = setInterval(() => void refreshGame(), 15_000)
    const siteTimer = setInterval(() => { void refreshProfile(); void refreshNews() }, 60_000)
    const nanosTimer = setInterval(() => void refreshNanos(), 3_000)
    const onOnline = (): void => {
      void refreshServer()
      void api.map.state().then(state => { if (state.status === 'error' && state.reason === 'network') void api.map.download() })
    }
    window.addEventListener('online', onOnline)
    return () => {
      off(); offUpdate()
      clearInterval(steamTimer); clearInterval(serverTimer); clearInterval(gameTimer); clearInterval(siteTimer); clearInterval(nanosTimer)
      window.removeEventListener('online', onOnline)
    }
  }, [refreshGame, refreshSteam, refreshServer, refreshProfile, refreshNews, refreshNanos])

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
      await Promise.all([refreshGame(), refreshSteam(), refreshServer(), refreshNanos()])
      if (map.status === 'error') await api.map.download()
    } finally { setBusy(false) }
  }

  const forceNanos = view.phase === 'update' && Boolean(view.force)
  const mainLabel = upd?.phase === 'ready'
    ? 'METTRE À JOUR'
    : upd
      ? 'MISE À JOUR…'
      : forceNanos
        ? 'FORCER LA MAJ'
        : view.phase === 'problem'
          ? (view.action === 'install' ? 'INSTALLER' : view.action === 'steam' || view.action === 'branch' ? 'OUVRIR STEAM' : 'RÉESSAYER')
          : 'JOUER'
  const mainDisabled = upd ? busy || upd.phase !== 'ready' : busy || (view.phase === 'update' && !forceNanos) || view.phase === 'checking'
  const open = (url: string | undefined): void => { if (url) void api.links.open(url) }
  const canVerify = !upd && (map.status === 'ready' || (map.status === 'error' && map.reason === 'corrupt'))
  const verify = (): void => { if (canVerify) void api.map.verify() }

  const canBoost = !upd && boost !== null
  const toggleBoost = (): void => {
    if (!canBoost || busy) return
    setBusy(true)
    void api.boost.set(!boost).then(() => setBoost(!boost)).finally(() => setBusy(false))
  }

  // Raccourcis : Entree = bouton principal, V = verifier les fichiers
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

  // Barre d'etat et progression en bas
  const mapVer = mapLine(map)
  let footerText = `Prêt à rejoindre Vinheim${mapVer ? ` · ${mapVer}` : ''} · nanos world Playtest`
  let footerPercent = 100
  let footerPercentLabel = '100 %'

  if (upd?.phase === 'downloading') {
    footerText = `${upd.line} · redémarrage automatique après`
    footerPercent = upd.percent
    footerPercentLabel = `${upd.percent} %`
  } else if (upd?.phase === 'ready') {
    footerText = `${upd.line} · ${upd.sub}`
    footerPercent = 100
    footerPercentLabel = '100 %'
  } else if (view.phase === 'update') {
    footerText = view.detail ? `${view.line} · ${view.detail}` : view.line
    footerPercent = view.percent ?? 0
    footerPercentLabel = view.percent !== null ? `${view.percent} %` : '…'
  } else if (view.phase === 'checking') {
    footerText = view.line
    footerPercent = 15
    footerPercentLabel = '…'
  } else if (view.phase === 'problem') {
    footerText = `${view.title} · ${view.solution}`
    footerPercent = 0
    footerPercentLabel = '!'
  }

  const serverOnline = Boolean(server?.online)
  const serverBadgeText = !server
    ? 'CONNEXION…'
    : server.online
      ? `EN LIGNE · ${server.players} / ${server.maxPlayers || 64}`
      : 'HORS LIGNE'

  const alertText = !upd && view.phase === 'problem'
    ? `${view.title} — ${view.solution}`
    : notice

  const isDownloadingPauseable = !upd && view.phase === 'update' && view.canPause

  return (
    <div className="v4-root">
      {/* Silhouette decoupee + contenu complet */}
      <div className="v4-shell">
        <div className="v4-bg" style={{ backgroundImage: `url(${heroBg})` }} aria-hidden="true" />
        <div className="v4-scrim" aria-hidden="true" />

        {/* Zone de deplacement de la fenetre */}
        <div className="v4-drag" aria-hidden="true" />

        {/* Controles fenetre en haut a droite */}
        <div className="v4-wc">
          <button type="button" aria-label="Réduire" onClick={() => void api.window.minimize()}>
            <svg viewBox="0 0 16 16"><path d="M3 8.5h10" /></svg>
          </button>
          <button type="button" className="close" aria-label="Fermer" onClick={() => void api.window.close()}>
            <svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </div>

        {/* Sidebar gauche */}
        <aside className="v4-sidebar">
          <div className="v4-profile">
            {profile.status === 'linked' ? (
              <>
                <div className="v4-av-wrap">
                  {profile.profile.avatar
                    ? <img className="v4-av" src={profile.profile.avatar} alt="" draggable={false} />
                    : <span className="v4-av">{(profile.profile.character?.name || profile.profile.name).slice(0, 1).toUpperCase()}</span>}
                  <span className="v4-av-dot" />
                </div>
                <div className="v4-pf-info">
                  <div className="v4-pf-row">
                    <b>{profile.profile.name}</b>
                    {profile.profile.whitelisted && <span className="v4-wl">WHITELISTÉ</span>}
                  </div>
                  <div className="v4-pf-sub">
                    <i />
                    <span>{profile.profile.character ? `${profile.profile.character.name} · Niv. ${profile.profile.character.level}` : 'En ligne'}</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="v4-pf-unlinked">
                <div className="v4-pf-unlinked-row">
                  <span className="v4-av ghost">V</span>
                  <div className="v4-pf-info">
                    <b>Compte Discord</b>
                    <span className="v4-pf-hint">Non lié</span>
                  </div>
                </div>
                <button type="button" className="v4-link-btn" onClick={linkAccount} disabled={profile.status === 'linking'}>
                  {profile.status === 'linking' ? 'Valide dans le navigateur…' : 'Connecter Discord'}
                </button>
              </div>
            )}
          </div>

          <nav className="v4-nav" aria-label="Navigation principale">
            <button type="button" className="v4-nav-item active">
              <span className="v4-nav-ico">
                <svg viewBox="0 0 24 24"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1z" /></svg>
              </span>
              <span>Accueil</span>
            </button>
            <button type="button" className="v4-nav-item" onClick={() => open(links ? `${links.site}/actualites` : undefined)} disabled={!links}>
              <span className="v4-nav-ico">
                <svg viewBox="0 0 24 24"><path d="M4 5h16v14H4zM8 9h8M8 13h8M8 17h5" /></svg>
              </span>
              <span>Actualités</span>
            </button>
            <button type="button" className="v4-nav-item" onClick={() => open(links?.discord)} disabled={!links}>
              <span className="v4-nav-ico">
                <svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6zM15 3v4h4M9 11h6M9 15h6" /></svg>
              </span>
              <span>Patch Notes</span>
            </button>
            <button type="button" className="v4-nav-item" onClick={() => open(links?.discord)} disabled={!links}>
              <span className="v4-nav-ico">
                <svg viewBox="0 0 24 24"><path d="M5 4h11a3 3 0 0 1 3 3v13H7a2 2 0 0 1-2-2zM9 8h6M9 12h6" /></svg>
              </span>
              <span>Règlement</span>
            </button>
            <button type="button" className="v4-nav-item" onClick={() => open(links ? `${links.site}/lore` : undefined)} disabled={!links}>
              <span className="v4-nav-ico">
                <svg viewBox="0 0 24 24"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5zM8 7h8M8 11h6" /></svg>
              </span>
              <span>Lore</span>
            </button>
            <button type="button" className="v4-nav-item" onClick={() => open(links ? `${links.site}/compte` : undefined)} disabled={!links}>
              <span className="v4-nav-ico">
                <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4" /><path d="M4.5 20c1.4-3.8 4.4-5.5 7.5-5.5s6.1 1.7 7.5 5.5" /></svg>
              </span>
              <span>Mon espace</span>
            </button>
            <button type="button" className="v4-nav-item" onClick={() => open(links?.help)} disabled={!links}>
              <span className="v4-nav-ico">
                <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.7 2.2c-.8.4-1.2.9-1.2 1.8M12 17.2h.01" /></svg>
              </span>
              <span>Aide</span>
            </button>
          </nav>

          <div className="v4-sb-foot">
            <span className="v4-ver">v{__APP_VERSION__}</span>
            <button
              type="button"
              className={boost ? 'v4-boost on' : 'v4-boost'}
              role="switch"
              aria-checked={Boolean(boost)}
              disabled={!canBoost || busy}
              onClick={toggleBoost}
            >
              <span>Boost FPS</span>
              <i className="v4-switch" />
            </button>
          </div>
        </aside>

        {/* Zone centrale droite */}
        <main className="v4-main">
          <div className="v4-hero-row">
            <section className="v4-hero-left" aria-live="polite">
              <img className="v4-logo" src={logo} alt="Vinheim" draggable={false} />
              <div className="v4-subtitle">VINLAND SAGA RP</div>

              <div className={serverOnline ? 'v4-srv on' : 'v4-srv'}>
                <i />
                <span>{serverBadgeText}</span>
              </div>

              <div className="v4-actions">
                <button
                  type="button"
                  className={mainLabel.length > 8 ? 'v4-play long' : 'v4-play'}
                  disabled={mainDisabled}
                  onClick={() => void onMain()}
                >
                  <svg className="v4-play-svg" viewBox="0 0 220 52" preserveAspectRatio="none" aria-hidden="true">
                    <defs>
                      <linearGradient id="bladeMetal" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0%" stopColor="#9aa2ae" />
                        <stop offset="45%" stopColor="#464b55" />
                        <stop offset="80%" stopColor="#b8c0cc" />
                        <stop offset="100%" stopColor="#585e68" />
                      </linearGradient>
                      <linearGradient id="bladeFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#1b1e25" />
                        <stop offset="100%" stopColor="#0b0c10" />
                      </linearGradient>
                    </defs>
                    {/* Forme lame asymmetrique Style 1 */}
                    <polygon points="28,2 216,2 192,42 180,50 4,50 18,16" fill="url(#bladeFill)" stroke="url(#bladeMetal)" strokeWidth="2.2" />
                    {/* Coups de pinceau rouge sang (bas-gauche & tranchant droit) */}
                    <path d="M 10 47 L 176 47 L 191 39 L 208 8 L 201 8 L 185 35 L 154 44 L 18 44 Z" fill="#9e1c1c" opacity="0.92" />
                    <path d="M 164 42 L 194 34 L 206 12 L 192 27 Z" fill="#c72828" opacity="0.65" />
                    {/* Reflet acier haut-gauche et tranchant */}
                    <polyline points="29,5 210,5 190,39" fill="none" stroke="rgba(225,232,242,0.34)" strokeWidth="1.1" />
                  </svg>
                  <span className="v4-play-lbl">{mainLabel}</span>
                </button>
                {isDownloadingPauseable ? (
                  <button
                    type="button"
                    className="v4-sec"
                    onClick={() => void (view.paused ? api.map.download() : api.map.pause())}
                  >
                    <svg className="v4-sec-svg" viewBox="0 0 188 46" preserveAspectRatio="none" aria-hidden="true">
                      <polygon points="22,2 185,2 166,44 3,44" fill="rgba(16,18,24,0.88)" stroke="#68707d" strokeWidth="1.6" />
                      <polygon points="24,5 180,5 164,41 8,41" fill="none" stroke="rgba(176,36,36,0.52)" strokeWidth="1" />
                    </svg>
                    <span className="v4-sec-lbl">{view.paused ? 'Reprendre' : 'Pause'}</span>
                  </button>
                ) : (
                  <button type="button" className="v4-sec" disabled={!canVerify} onClick={verify}>
                    <svg className="v4-sec-svg" viewBox="0 0 188 46" preserveAspectRatio="none" aria-hidden="true">
                      <polygon points="22,2 185,2 166,44 3,44" fill="rgba(16,18,24,0.88)" stroke="#68707d" strokeWidth="1.6" />
                      <polygon points="24,5 180,5 164,41 8,41" fill="none" stroke="rgba(176,36,36,0.52)" strokeWidth="1" />
                    </svg>
                    <span className="v4-sec-lbl">Vérifier les fichiers</span>
                  </button>
                )}
              </div>

              {alertText && (
                <div className={view.phase === 'problem' ? 'v4-alert err' : 'v4-alert'}>
                  {alertText}
                </div>
              )}
            </section>

            {/* Panneau Patch-Notes flottant a droite */}
            <aside className="v4-patch" onClick={() => open(links?.discord)} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') open(links?.discord) }}>
              <div className="v4-patch-head">
                <h3>PATCH-NOTES</h3>
                <span>v{__APP_VERSION__}</span>
              </div>
              <div className="v4-patch-body">
                {DEFAULT_PATCH_NOTES.map(item => (
                  <div key={item.title} className="v4-patch-item">
                    <b>{item.title}</b>
                    <span>{item.text}</span>
                  </div>
                ))}
              </div>
            </aside>
          </div>

          {/* Bandeau Actualites (4 cartes) */}
          <section className="v4-news">
            <div className="v4-news-head">
              <h2>ACTUALITÉS</h2>
              <button type="button" className="v4-more" onClick={() => open(links ? `${links.site}/actualites` : undefined)} disabled={!links}>
                Voir tout ›
              </button>
            </div>
            <div className="v4-news-grid">
              {(news.length > 0 ? news : FALLBACK_NEWS).slice(0, 4).map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  className="v4-card"
                  onClick={() => open(item.url || (links ? `${links.site}/actualites` : undefined))}
                >
                  <div
                    className="v4-card-bg"
                    style={{ backgroundImage: `url(${item.imageUrl || (idx % 2 === 0 ? heroBg : fallbackCardBg)})` }}
                  />
                  <div className="v4-card-grad" />
                  <div className="v4-card-content">
                    <span className={`v4-tag ${tagTone(item.tag, idx)}`}>{item.tag || 'Actualité'}</span>
                    <b>{item.title}</b>
                  </div>
                </button>
              ))}
            </div>
          </section>

          {/* Barre de statut & progression en bas */}
          <footer className="v4-footer">
            <span className="v4-ft-text">{footerText}</span>
            <div className="v4-ft-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={footerPercent}>
              <i style={{ width: `${Math.max(0, Math.min(100, footerPercent))}%` }} />
            </div>
            <span className="v4-ft-pct">{footerPercentLabel}</span>
          </footer>
        </main>
      </div>

      {/* Bordure vectorielle sculptee 1:1 (acier fin + ligne rouge superieure) */}
      <svg className="v4-frame" viewBox="0 0 1120 640" fill="none" aria-hidden="true">
        {/* Accent rouge superieur au-dessus du decroche gauche */}
        <path d="M 32 14 L 664 14 L 656 18 L 28 18 Z" fill="#b82525" />
        {/* Contour principal acier fin */}
        <path
          d="M 20 26 L 678 26 L 702 4 L 1106 4 Q 1114 4 1114 12 L 1114 624 Q 1114 632 1106 632 L 234 632 L 212 610 L 20 610 Q 12 610 12 602 L 12 34 Q 12 26 20 26 Z"
          stroke="rgba(164, 174, 188, 0.34)"
          strokeWidth="1.4"
        />
      </svg>
    </div>
  )
}

const FALLBACK_NEWS: NewsItem[] = [
  { id: 'f1', title: 'Actualités sur vinheim.fr', publishedAt: '', url: '', tag: 'Mise à jour' },
  { id: 'f2', title: 'Événements & clans du Nord', publishedAt: '', url: '', tag: 'Événement' },
  { id: 'f3', title: 'Rejoindre le Discord', publishedAt: '', url: '', tag: 'Communauté' },
  { id: 'f4', title: 'Notes de mise à jour', publishedAt: '', url: '', tag: 'Combat' }
]

function tagTone(tag: string | undefined, idx: number): string {
  const t = (tag || '').toLowerCase()
  if (t.includes('maj') || t.includes('mise') || t.includes('patch') || t.includes('combat')) return 'red'
  if (t.includes('évèn') || t.includes('even') || t.includes('tournoi') || t.includes('siège')) return 'ochre'
  if (t.includes('recrut') || t.includes('staff') || t.includes('commu')) return 'slate'
  return ['red', 'ochre', 'slate', 'red'][idx % 4] ?? 'red'
}
