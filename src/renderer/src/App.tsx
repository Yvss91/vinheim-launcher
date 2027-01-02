import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AdmissionState, GameDetection, MapState, NanosState, NewsEvent, NewsItem, PlayerSpace, ProfileState, ServerStatus, ShareDiag, ShopState, SiteContent, UpdateState } from '../../shared/contracts'
import { BUNDLED_CONTENT, currentStep, isMapInstalled, isPatch, parsePatch, payPhase, playerGate, wlSteps } from '../../shared/pages'
import { computeView, launcherUpdateView, mapLine } from '../../shared/status'
import logo from './assets/vinheim-logo-officiel.png'
import heroBg from './assets/hero-bastion-hiver.jpg'
import heroVideo from './assets/hero-bastion-loop.webm'
import fallbackNewsBg from './assets/news-chariots.jpg'
import Help, { type HealthRow } from './pages/Help'
import News from './pages/News'
import { Lore, Patch, Rules } from './pages/Reading'
import { Shop, type Payment } from './pages/Shop'
import { Space, Tracking } from './pages/Space'
import { PageTitle, type PageId } from './pages/ui'
import { Apply, Closed, Connect } from './pages/Whitelist'
import RuneRing from './RuneRing'
import Sparks from './Sparks'

// Launcher Vinheim v9 (1120 x 640 Electron transparent) :
// - Haut sculpte (crete a epaules + double losange + coins graves + decroche haut-droite) et contour rouge vin en
//   degrade vertical vers 0 % d'opacite au milieu.
// - Fond video HTML5 natif HD (WebM leger, muet, boucle, non-interactif, zero bouton YouTube) + image de secours.
declare const __APP_VERSION__: string
const api = window.vinheim

// URL distante optionnelle (.webm/.mp4) ; vide = video HD locale embarquee
const HERO_VIDEO_URL = ((import.meta.env.VITE_HERO_VIDEO_URL as string | undefined) || '').trim() || heroVideo

const DEFAULT_PATCH_NOTES = [
  'Combat & armes : 1M, bouclier & lance',
  'Grands chariots et stands de métier',
  'Optimisations & ambiance hivernale'
]

const NAV: Array<{ id: PageId; label: string; icon: React.JSX.Element }> = [
  { id: 'home', label: 'Accueil', icon: <svg viewBox="0 0 24 24"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1z" /></svg> },
  { id: 'news', label: 'Actualités', icon: <svg viewBox="0 0 24 24"><path d="M4 5h16v14H4zM8 9h8M8 13h8M8 17h5" /></svg> },
  { id: 'patch', label: 'Patch Notes', icon: <svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6zM15 3v4h4M9 11h6M9 15h6" /></svg> },
  { id: 'rules', label: 'Règlement', icon: <svg viewBox="0 0 24 24"><path d="M5 4h11a3 3 0 0 1 3 3v13H7a2 2 0 0 1-2-2zM9 8h6M9 12h6" /></svg> },
  { id: 'lore', label: 'Lore', icon: <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><polygon points="16,8 14,14 8,16 10,10" /></svg> },
  // sac de Lucide, comme les autres pictogrammes au trait
  { id: 'shop', label: 'Boutique', icon: <svg viewBox="0 0 24 24"><path d="M16 10a4 4 0 0 1-8 0M3.1 6h17.8M3.4 5.5a2 2 0 0 0-.4 1.2V20a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6.7a2 2 0 0 0-.4-1.2l-2-2.7A2 2 0 0 0 17 2H7a2 2 0 0 0-1.6.8z" /></svg> },
  { id: 'me', label: 'Mon espace', icon: <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4" /><path d="M4.5 20c1.4-3.8 4.4-5.5 7.5-5.5s6.1 1.7 7.5 5.5" /></svg> },
  { id: 'help', label: 'Aide', icon: <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.7 2.2c-.8.4-1.2.9-1.2 1.8M12 17.2h.01" /></svg> }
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
  const [share, setShare] = useState<ShareDiag | null>(null)
  const [shareNote, setShareNote] = useState('')
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [profile, setProfile] = useState<ProfileState>({ status: 'none', offline: true })
  const [news, setNews] = useState<NewsItem[]>([])
  const [newsIndex, setNewsIndex] = useState(0)
  const [nanos, setNanos] = useState<NanosState | null>(null)
  const [page, setPage] = useState<PageId>('home')
  const [article, setArticle] = useState<string | null>(null)
  const [events, setEvents] = useState<NewsEvent[]>([])
  const [content, setContent] = useState<SiteContent>(BUNDLED_CONTENT)
  const [wl, setWl] = useState<AdmissionState | null>(null)
  const [space, setSpace] = useState<PlayerSpace | null>(null)
  const [shop, setShop] = useState<ShopState | null>(null)
  const [shopError, setShopError] = useState('')
  const [pay, setPay] = useState<Payment | null>(null)
  const [siteError, setSiteError] = useState('')
  const [draft, setDraft] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  const refreshGame = useCallback(async () => setGame(await api.game.detect()), [])
  const refreshSteam = useCallback(async () => setSteamRunning(await api.steam.running()), [])
  const refreshServer = useCallback(async () => setServer(await api.server.status()), [])
  const refreshProfile = useCallback(async () => setProfile(await api.profile.state()), [])
  const refreshNews = useCallback(async () => {
    setNews(await api.news.list().catch(() => []))
    setEvents(await api.news.events().catch(() => []))
  }, [])
  const refreshNanos = useCallback(async () => setNanos(await api.nanos.state()), [])

  useEffect(() => {
    const off = api.map.onChange(setMap)
    const offUpdate = api.update.onChange(setUpdate)
    void api.update.state().then(setUpdate)
    void api.map.state().then(setMap)
    void api.boost.state().then(setBoost)
    void api.diag.state().then(setShare)
    void refreshGame(); void refreshSteam(); void refreshServer(); void refreshProfile(); void refreshNews(); void refreshNanos()
    void api.content.get().then(setContent).catch(() => undefined)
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
  // Acces du joueur : candidature a faire, en lecture, oral, ou jeu ouvert (shared/pages.ts)
  const gate = playerGate(profile, isMapInstalled(map), wl)
  const linked = profile.status === 'linked'
  const loadWl = useCallback(async () => {
    const reply = await api.whitelist.state()
    if (reply.ok) { setWl(reply.data); setSiteError('') } else setSiteError(reply.error)
    if (!reply.ok && reply.status === 401) void refreshProfile()
  }, [refreshProfile])
  const loadSpace = useCallback(async () => {
    const reply = await api.space.get()
    if (reply.ok) { setSpace(reply.data); setSiteError('') } else setSiteError(reply.error)
  }, [])
  const loadShop = useCallback(async () => {
    const reply = await api.shop.get()
    if (reply.ok) { setShop(reply.data); setShopError('') } else setShopError(reply.error)
  }, [])
  const application = linked ? profile.profile.application : null
  useEffect(() => {
    if (!linked) { setWl(null); setSpace(null); return }
    if (gate !== 'open') void loadWl()
    if (page === 'me' || gate === 'oral') void loadSpace()
  }, [linked, gate, page, application, loadWl, loadSpace])
  // Offres relues a chaque ouverture : un prix change dans le panel se voit tout de suite
  useEffect(() => {
    if (!linked) { setShop(null); setPay(null); return }
    void loadShop()
    // boutique masquee ou ouverte dans le panel : l'onglet suit dans la minute, sans rien toucher
    const timer = setInterval(() => void loadShop(), 60_000)
    return () => clearInterval(timer)
  }, [linked, page, loadShop])
  // Paiement ouvert dans le navigateur : l'achat arrive tout seul, meme depuis une autre page
  const payOpen = pay?.phase === 'wait'
  useEffect(() => {
    if (!payOpen) return
    const timer = setInterval(() => void loadShop(), 4_000)
    return () => clearInterval(timer)
  }, [payOpen, loadShop])
  useEffect(() => {
    if (!shop) return
    setPay(p => {
      const phase = p?.phase === 'wait' ? payPhase(p.before, shop.paid, p.openedAt, Date.now()) : null
      return p && phase && phase !== p.phase ? { ...p, phase } : p
    })
  }, [shop])
  // En attente de la douane, page ouverte : la reponse arrive toute seule
  useEffect(() => {
    if (page !== 'me' || (gate !== 'wait' && gate !== 'oral')) return
    const timer = setInterval(() => { void loadWl(); void loadSpace() }, 20_000)
    return () => clearInterval(timer)
  }, [page, gate, loadWl, loadSpace])
  // Le site a change d'avis (dossier envoye, accepte...) : le profil suit
  useEffect(() => { if (wl && (wl.gate === 'whitelisted' || wl.gate === 'status')) void refreshProfile() }, [wl, refreshProfile])
  // Reponses tapees gardees ici : changer de page et revenir ne montre jamais un vieux brouillon
  const keepAnswers = useCallback((answers: Record<string, string>) => setWl(w => w && { ...w, application: { ...(w.application ?? { status: 'draft', reviewerNote: null, updatedAt: '' }), answers } }), [])
  const goTo = (id: PageId): void => { setArticle(null); setSiteError(''); setPage(id) }
  const readNews = (item: NewsItem): void => { setPage(isPatch(item) ? 'patch' : 'news'); setArticle(news.some(n => n.id === item.id) ? item.id : null) }
  const logout = (): void => { void api.profile.logout().then(state => { setProfile(state); setPage('home') }) }
  const linkAccount = (): void => { void api.profile.link().then(setProfile) }

  const view = useMemo(() => computeView({ game, map, steamRunning, server, nanos }), [game, map, steamRunning, server, nanos])
  const upd = useMemo(() => launcherUpdateView(update), [update])
  useEffect(() => { if (view.phase !== 'ready') setNotice(null) }, [view.phase])

  async function onMain(): Promise<void> {
    if (busy) return
    if (upd?.phase === 'ready') { setBusy(true); await api.update.install(); return }
    if (upd) return
    if (gate !== 'open') { goTo('me'); return }
    setBusy(true)
    try {
      if (view.phase === 'ready') {
        const result = await api.game.launch()
        setNotice(result.message)
        return
      }
      if (steamUpdating) { await api.nanos.openBranch(); return }
      if (view.phase !== 'problem') return
      if (view.action === 'install') await api.game.install()
      else if (view.action === 'steam') await api.steam.open()
      else if (view.action === 'branch') await api.nanos.openBranch()
      await Promise.all([refreshGame(), refreshSteam(), refreshServer(), refreshNanos()])
      if (map.status === 'error') await api.map.download()
    } finally { setBusy(false) }
  }

  // nanos world se met a jour dans Steam : le bouton y emmene au lieu d'annoncer une mise a jour du launcher
  const steamUpdating = view.phase === 'update' && Boolean(view.steam)
  const mainLabel = upd?.phase === 'ready'
    ? 'METTRE À JOUR'
    : upd
      ? 'MISE À JOUR…'
      : gate !== 'open'
        ? (gate === 'login' || gate === 'apply' ? 'CANDIDATER' : 'MON DOSSIER')
      : steamUpdating
        ? 'OUVRIR STEAM'
        : view.phase === 'problem'
          ? (view.action === 'install' ? 'INSTALLER' : view.action === 'steam' || view.action === 'branch' ? 'OUVRIR STEAM' : 'RÉESSAYER')
          : view.phase === 'update'
            ? 'MISE À JOUR…'
            : view.phase === 'checking'
              ? 'VÉRIFICATION…'
              : 'JOUER'
  const mainDisabled = upd ? busy || upd.phase !== 'ready' : gate !== 'open' ? false : busy || (view.phase === 'update' && !steamUpdating) || view.phase === 'checking'
  const open = (url: string | undefined): void => { if (url) void api.links.open(url) }
  const canVerify = !upd && (map.status === 'ready' || (map.status === 'error' && map.reason === 'corrupt'))
  const verify = (): void => { if (canVerify) void api.map.verify() }

  const canBoost = !upd && boost !== null
  const toggleBoost = (): void => {
    if (!canBoost || busy) return
    setBusy(true)
    void api.boost.set(!boost).then(() => setBoost(!boost)).finally(() => setBusy(false))
  }

  // Config PC et journaux du jeu : le choix est pose une fois, et se change dans Aide
  const chooseShare = (on: boolean): void => {
    setShare(on ? 'yes' : 'no'); setShareNote('')
    void api.diag.set(on).then(reply => { if (!reply.ok) setShareNote('Arrêté. Effacement à refaire : réactive puis coupe.') })
  }

  // Raccourcis de l'Accueil : Entree = bouton principal, V = verifier les fichiers
  const keys = useRef({ main: onMain, verify, mainDisabled, page })
  keys.current = { main: onMain, verify, mainDisabled, page }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (keys.current.page !== 'home' || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return
      if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) { if (!keys.current.mainDisabled) void keys.current.main() }
      else if (event.key === 'v' || event.key === 'V') keys.current.verify()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Etat central de la barre de lancement & telechargement
  const mapVer = mapLine(map)
  let statusLead = 'Prêt à rejoindre Vinheim'
  let statusDetail = `${mapVer ? `${mapVer} · ` : ''}nanos world Playtest`
  let progressPercent = 100
  let progressLabel = '100 %'
  let isProblem = false

  if (upd?.phase === 'downloading') {
    statusLead = upd.line
    statusDetail = 'Redémarrage automatique après'
    progressPercent = upd.percent
    progressLabel = `${upd.percent} %`
  } else if (upd?.phase === 'ready') {
    statusLead = upd.line
    statusDetail = upd.sub
    progressPercent = 100
    progressLabel = '100 %'
  } else if (gate !== 'open' && !(gate === 'oral' && view.phase === 'update')) {
    // Pas encore whiteliste : la barre suit la candidature, pas la carte
    const steps = wl ? wlSteps(wl) : []
    const at = wl ? currentStep(wl) : 0
    statusLead = gate === 'oral' ? 'Ton écrit est validé' : gate === 'wait' ? 'Dossier envoyé' : 'Ta candidature'
    statusDetail = gate === 'oral' ? 'Reste l’oral' : gate === 'wait' ? 'La douane le lit' : steps[at] ? `Étape suivante : ${steps[at].label}` : 'Connecte tes comptes'
    progressPercent = gate === 'oral' ? 80 : gate === 'wait' ? 60 : steps.length ? Math.round((at / steps.length) * 100) : 0
    progressLabel = (gate === 'apply' || gate === 'login') && steps.length ? `${at} / ${steps.length}` : ''
  } else if (view.phase === 'update') {
    statusLead = view.line
    statusDetail = view.detail
    progressPercent = view.percent ?? 0
    progressLabel = view.percent !== null ? `${view.percent} %` : '…'
  } else if (view.phase === 'checking') {
    statusLead = view.line
    statusDetail = 'nanos world Playtest'
    progressPercent = 18
    progressLabel = '…'
  } else if (view.phase === 'problem') {
    statusLead = view.title
    statusDetail = view.solution
    progressPercent = 0
    progressLabel = '!'
    isProblem = true
  } else if (notice) {
    statusLead = notice
  }

  const serverOnline = Boolean(server?.online)
  const isDownloadingPauseable = !upd && (gate === 'open' || gate === 'oral') && view.phase === 'update' && view.canPause
  const isPlayReady = !upd && (gate !== 'open' || view.phase === 'ready')
  // Barre des pages internes : le detail seulement quand quelque chose avance
  const showDetail = !isProblem && (gate !== 'open' || !isPlayReady)

  const headlines = news.filter(n => !isPatch(n))
  const lastPatch = news.filter(isPatch).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0]
  const patchLines = lastPatch ? parsePatch(lastPatch.body || lastPatch.excerpt || '').flatMap(g => g.items).slice(0, 3) : DEFAULT_PATCH_NOTES
  const items = headlines.length > 0 ? headlines.slice(0, 4) : FALLBACK_NEWS
  const activeNewsIndex = newsIndex % items.length
  const activeNews: NewsItem = items[activeNewsIndex] ?? FALLBACK_NEWS[0]!

  // Page Aide : ce qui va et ce qui bloque, avec le bouton qui repare
  const mapOk = map.status === 'ready' || map.status === 'checking'
  const nanosOk = game?.installed !== false && !(view.phase === 'problem' && (view.code === 'branch' || view.code === 'nanos')) && !(nanos && nanos.status !== 'ok' && view.phase === 'update' && map.status === 'ready')
  const health: HealthRow[] = [
    { name: 'Steam', ok: steamRunning !== false, line: steamRunning === false ? 'Fermé' : 'Ouvert', action: steamRunning === false ? { label: 'Ouvrir Steam', run: () => void api.steam.open().then(refreshSteam) } : undefined },
    { name: 'nanos world', ok: nanosOk, line: game?.installed === false ? 'Pas installé' : nanosOk ? 'À jour' : view.phase === 'problem' ? view.title : view.phase === 'update' ? view.line : 'Mise à jour dans Steam', action: game?.installed === false ? { label: 'Installer', run: () => void api.game.install() } : nanosOk ? undefined : { label: 'Ouvrir Steam', run: () => void api.nanos.openBranch() } },
    { name: 'Carte de Vinheim', ok: mapOk || gate !== 'open', line: gate === 'login' || gate === 'apply' || gate === 'wait' ? 'Se télécharge après ton écrit' : map.status === 'ready' ? mapVer || 'Vérifiée' : map.status === 'checking' ? 'Vérification…' : view.phase === 'update' ? view.line : view.phase === 'problem' ? view.title : 'À télécharger', action: canVerify ? { label: 'Revérifier', run: verify } : map.status === 'error' ? { label: 'Réessayer', run: () => void api.map.download() } : undefined },
    { name: 'Serveur', ok: !server || server.online, line: !server ? 'Connexion…' : server.online ? `En ligne${server.latency ? `, ${server.latency} ms` : ''}` : 'Hors ligne' },
    { name: 'Compte', ok: linked && profile.profile.steamLinked, line: linked ? (profile.profile.steamLinked ? 'Discord et Steam reliés' : 'Steam à relier') : 'Discord à relier', action: linked && profile.profile.steamLinked ? undefined : { label: 'Relier', run: () => goTo('me') } },
    { name: 'Config PC et logs du jeu', ok: true, line: shareNote || (share === 'yes' ? 'Partagés avec l’équipe' : 'Non partagés'), action: linked ? { label: share === 'yes' ? 'Arrêter' : 'Partager', run: () => chooseShare(share !== 'yes') } : undefined },
    { name: 'Launcher', ok: true, line: `v${__APP_VERSION__}${upd ? ', mise à jour en cours' : ', à jour'}` }
  ]

  function renderMe(): React.JSX.Element {
    if (profile.status !== 'linked') return <><PageTitle>{gate === 'open' ? 'Mon espace' : 'Rejoindre Vinheim'}</PageTitle><Connect profile={profile} wl={null} invite={links?.discord ?? ''} onLink={linkAccount} openUrl={open} reload={refreshProfile} /></>
    if (gate === 'open') return <Space profile={profile.profile} space={space} error={siteError} retry={() => void loadSpace()} onLogout={logout} openShop={shop?.visible ? () => goTo('shop') : undefined} />
    if (gate === 'wait' || gate === 'oral') return <Tracking status={(wl?.gate === 'status' && wl.application?.status) || (profile.profile.application ?? '')} space={space} wl={wl} openUrl={open} />
    return (
      <>
        <PageTitle>Rejoindre Vinheim</PageTitle>
        {!wl ? <div className="pg empty">{siteError ? <><p>{siteError}</p><button type="button" className="btn g" onClick={() => void loadWl()}>Réessayer</button></> : <p>Chargement…</p>}</div>
          : wl.gate === 'connect' ? <Connect profile={profile} wl={wl} invite={wl.invite || links?.discord || ''} onLink={linkAccount} openUrl={open} reload={loadWl} />
            : wl.gate === 'closed' ? <Closed wl={wl} openUrl={open} />
              : <Apply wl={wl} reload={loadWl} onSaved={setDraft} onAnswers={keepAnswers} />}
      </>
    )
  }

  return (
    <div className="v9-root">
      <div className="v9-shell">
        {/* Zone de deplacement Electron (exclut les controles haut-droite et la sidebar interactive) */}
        <div className="v9-drag" aria-hidden="true" />

        {/* Sidebar gauche */}
        <aside className="v9-side">
          <div className="v9-brand">
            <img src={logo} alt="Vinheim" draggable={false} />
            <span>VINLAND SAGA RP</span>
          </div>

          <nav className="v9-nav" aria-label="Navigation principale">
            {NAV.filter(item => item.id !== 'shop' || shop?.visible || page === 'shop').map(item => (
              <button key={item.id} type="button" className={page === item.id ? (item.id === 'shop' ? 'active or' : 'active') : undefined} aria-current={page === item.id ? 'page' : undefined} onClick={() => goTo(item.id)}>
                {item.icon}
                <span>{item.label}</span>
                {item.id === 'me' && (gate === 'apply' || gate === 'oral') && <i className="dotn" role="img" aria-label="À faire" />}
              </button>
            ))}
          </nav>

          <div className="v9-side-orn" aria-hidden="true" />
          <RuneRing />

          <div className="v9-side-ft">
            {profile.status === 'linked' ? (
              <div className="v9-pf">
                <div className="v9-av-wrap">
                  {profile.profile.avatar
                    ? <img className="v9-av" src={profile.profile.avatar} alt="" draggable={false} />
                    : <span className="v9-av v9-av-txt">{(profile.profile.character?.name || profile.profile.name).slice(0, 1).toUpperCase()}</span>}
                  <i className="v9-av-dot" />
                </div>
                <div className="v9-pf-t">
                  <b>{profile.profile.name}</b>
                  <span>
                    {profile.profile.whitelisted ? 'Whitelisté' : 'Non whitelisté'}
                    {profile.profile.character ? ` · Niv. ${profile.profile.character.level}` : ''}
                  </span>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="v9-link-btn"
                onClick={linkAccount}
                disabled={profile.status === 'linking'}
              >
                {profile.status === 'linking' ? 'Valide dans le navigateur…' : 'Connecter Discord'}
              </button>
            )}

            <button
              type="button"
              className={boost ? 'v9-boost-box on' : 'v9-boost-box'}
              role="switch"
              aria-checked={Boolean(boost)}
              disabled={!canBoost || busy}
              onClick={toggleBoost}
            >
              <span>Boost FPS</span>
              <i className="v9-sw" />
            </button>

            <div className="v9-ver"><button type="button" onClick={() => open(links?.site)}>vinheim.fr</button><span>v{__APP_VERSION__}</span></div>
          </div>
        </aside>

        {/* Zone principale droite */}
        <main className={page === 'home' ? 'v9-main' : 'v9-main in'}>
          {/* Barre haute dans le decroche droit */}
          <header className="v9-top">
            <div className={serverOnline ? 'v9-srv on' : 'v9-srv'}>
              <i />
              {!server ? (
                <span className="dim">CONNEXION…</span>
              ) : server.online ? (
                <>
                  <span className="ok">EN LIGNE</span>
                  <span>· {server.players} joueur{server.players > 1 ? 's' : ''}</span>
                </>
              ) : (
                <span className="off">HORS LIGNE</span>
              )}
            </div>
            <span className="v9-sep" aria-hidden="true" />
            <div className="v9-wc">
              <button type="button" aria-label="Réduire" onClick={() => void api.window.minimize()}>
                <svg viewBox="0 0 16 16"><path d="M3 8.5h10" /></svg>
              </button>
              <button type="button" className="close" aria-label="Fermer" onClick={() => void api.window.close()}>
                <svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" /></svg>
              </button>
            </div>
          </header>

          {page !== 'home' ? (
            <>
              {page === 'news' ? <News news={news} events={events} openId={article} onOpen={setArticle} onPatch={() => goTo('patch')} openUrl={open} />
                : page === 'patch' ? <Patch news={news} fallback={DEFAULT_PATCH_NOTES} />
                  : page === 'rules' ? <Rules content={content} />
                    : page === 'lore' ? <Lore content={content} />
                      : page === 'shop' ? <Shop shop={shop} error={shopError} pay={pay} setPay={setPay} reload={loadShop} onDiscord={() => open(links?.help || links?.discord)} />
                      : page === 'help' ? <Help rows={health} linked={linked} onDiscord={() => open(links?.help || links?.discord)} />
                        : renderMe()}
              {/* Barre basse des pages : meme etat et meme bouton que l'Accueil */}
              <footer className="dock" aria-live="polite">
                <span className={isProblem ? 's is-err' : 's'}><b>{statusLead}</b>{page === 'me' && gate === 'apply' && draft !== 'idle' ? ` · ${draft === 'saving' ? 'Enregistrement…' : draft === 'saved' ? 'Enregistrée' : 'Pas enregistrée, vérifie ta connexion'}` : showDetail && statusDetail ? ` · ${statusDetail}` : ''}</span>
                <div className="v9-bar"><i className={isProblem ? 'is-err' : progressPercent > 0 && progressPercent < 100 ? 'is-hot' : undefined} style={{ width: `${Math.max(0, Math.min(100, progressPercent))}%` }} /></div>
                {showDetail && progressLabel && <span className="s">{progressLabel}</span>}
                {gate === 'login' || gate === 'apply' ? <span className="s">La carte arrive après ton écrit</span> : (gate === 'open' || page !== 'me' || upd) && <button type="button" className={mainDisabled ? 'p off' : 'p'} disabled={mainDisabled} onClick={() => void onMain()}>{isPlayReady && gate === 'open' && <svg viewBox="0 0 16 16"><polygon points="3,1.5 14,8 3,14.5" /></svg>}{mainLabel}</button>}
              </footer>
            </>
          ) : (
            <>
          {/* Grande scene : video HD HTML5 native muette en boucle (non-interactive) + image de secours */}
          <section className="v9-stage" aria-hidden="true">
            <div className="v9-stage-bg" style={{ backgroundImage: `url(${heroBg})` }} />
            <video
              className="v9-stage-video"
              src={HERO_VIDEO_URL}
              poster={heroBg}
              autoPlay
              muted
              loop
              playsInline
              disablePictureInPicture
              tabIndex={-1}
            />
            <div className="v9-stage-vign" />
          </section>

          {/* Question posee une seule fois : rien ne part avant un oui (modifiable dans Aide) */}
          {linked && gate === 'open' && share === 'ask' && (
            <section className="v9-share" aria-label="Partage de la config PC">
              <b>Aider à rendre le jeu plus fluide ?</b>
              <p>Ton matériel, tes réglages graphiques et tes logs de jeu sur Vinheim sont envoyés à l’équipe, liés à ton compte Steam et gardés 90 jours. Tu peux arrêter et tout effacer dans Aide.</p>
              <div><button type="button" className="btn sm" onClick={() => chooseShare(true)}>Accepter</button><button type="button" className="btn g sm" onClick={() => chooseShare(false)}>Refuser</button></div>
            </section>
          )}

          {/* Barre centrale de lancement & progression */}
          <section className="v9-action" aria-live="polite">
            <button
              type="button"
              className={isPlayReady || (steamUpdating && !upd) ? 'v9-play' : isProblem ? 'v9-play is-err' : 'v9-play is-dl'}
              disabled={mainDisabled}
              onClick={() => void onMain()}
            >
              {isPlayReady && gate === 'open' && <svg viewBox="0 0 16 16"><polygon points="3,1.5 14,8 3,14.5" /></svg>}
              <span>{mainLabel}</span>
            </button>

            <div className="v9-prog">
              <div className="v9-prog-top">
                <span className={isProblem ? 'is-err' : undefined}>
                  <strong>{statusLead}</strong>
                  {statusDetail ? ` · ${statusDetail}` : ''}
                </span>
                <span className={isProblem ? 'v9-prog-pct is-err' : 'v9-prog-pct'}>{progressLabel}</span>
              </div>
              <div className="v9-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent}>
                <i className={isProblem ? 'is-err' : progressPercent > 0 && progressPercent < 100 ? 'is-hot' : undefined} style={{ width: `${Math.max(0, Math.min(100, progressPercent))}%` }} />
              </div>
            </div>

            {isDownloadingPauseable ? (
              <button
                type="button"
                className="v9-util pause"
                onClick={() => void (view.paused ? api.map.download() : api.map.pause())}
              >
                {view.paused ? (
                  <svg viewBox="0 0 16 16"><polygon points="4,2 13,8 4,14" fill="currentColor" stroke="none" /></svg>
                ) : (
                  <svg viewBox="0 0 24 24"><path d="M9 6v12M15 6v12" /></svg>
                )}
                <span>{view.paused ? 'Reprendre' : 'Pause'}</span>
              </button>
            ) : (
              <button type="button" className="v9-util" disabled={!canVerify} onClick={verify}>
                <svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36M21 4v5h-5" /></svg>
                <span>Vérifier</span>
              </button>
            )}
          </section>

          {/* Rangee basse : Carrousel A la une + Dernier patch */}
          <section className="v9-bottom">
            <div className="v9-news-card">
              <div
                className="v9-news-thumb"
                style={{ backgroundImage: `url(${activeNews.imageUrl || fallbackNewsBg})` }}
                onClick={() => readNews(activeNews)}
              />
              <div className="v9-news-body">
                <div className="v9-news-top">
                  <span className="v9-tag">{activeNews.tag || 'À la une'}</span>
                  <h2>{activeNews.title}</h2>
                  {activeNews.excerpt && <p>{activeNews.excerpt}</p>}
                </div>
                <div className="v9-news-ft">
                  <button
                    type="button"
                    className="v9-more"
                    onClick={() => readNews(activeNews)}
                  >
                    En savoir plus →
                  </button>
                  <div className="v9-dots" role="tablist" aria-label="Actualités">
                    {items.map((it, idx) => (
                      <button
                        key={it.id}
                        type="button"
                        aria-label={it.title}
                        aria-selected={idx === activeNewsIndex}
                        className={idx === activeNewsIndex ? 'on' : undefined}
                        onClick={() => setNewsIndex(idx)}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <button
              type="button"
              className="v9-patch"
              onClick={() => goTo('patch')}
            >
              <h3>Dernier patch {!lastPatch && <span>· v{__APP_VERSION__}</span>}</h3>
              <ul>
                {patchLines.map(line => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </button>
          </section>
            </>
          )}
        </main>
      </div>

      {/* Cadre sculpte fidele au pixel : crete a epaules, double losange, filet interne 4px, coins graves, ligne droite,
          et degrade rouge vin vertical 100% -> 0% opacite au milieu */}
      <Sparks />
      <svg className="v9-frame" viewBox="0 0 1120 640" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="v9RedFade" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#c42b36" stopOpacity="1" />
            <stop offset="20%" stopColor="#a8212b" stopOpacity="0.76" />
            <stop offset="46%" stopColor="#981d25" stopOpacity="0" />
            <stop offset="100%" stopColor="#981d25" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="v9InnerFade" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(242, 236, 227, 0.22)" />
            <stop offset="42%" stopColor="rgba(242, 236, 227, 0.06)" />
            <stop offset="100%" stopColor="rgba(242, 236, 227, 0.08)" />
          </linearGradient>
        </defs>

        {/* Filet interne discret de 4px suivant tout le contour */}
        <path
          d="M 25 34 L 68 34 L 78 27 L 91 27 L 106 13 L 121 27 L 134 27 L 144 34 L 718 34 Q 731 34 741 24 L 758 14 Q 767 14 780 14 L 1093 14 Q 1106 14 1106 27 L 1106 616 Q 1106 628 1094 628 L 26 628 Q 14 628 14 616 L 14 45 Q 14 34 25 34 Z"
          stroke="url(#v9InnerFade)"
          strokeWidth="1"
        />

        {/* Contour principal rouge vin en degrade vertical vers 0% au milieu */}
        <path
          d="M 24 30 L 66 30 L 76 23 L 90 23 L 106 8 L 122 23 L 136 23 L 146 30 L 716 30 Q 730 30 740 20 L 756 10 Q 766 10 780 10 L 1094 10 Q 1110 10 1110 26 L 1110 618 Q 1110 632 1096 632 L 24 632 Q 10 632 10 618 L 10 44 Q 10 30 24 30 Z"
          className="v9-contour"
          stroke="url(#v9RedFade)"
          strokeWidth="2.2"
        />

        {/* Double losange concentrique grave dans la crete */}
        <polygon points="106,15 117,27 106,39 95,27" stroke="rgba(242,236,227,0.26)" strokeWidth="1" fill="#131118" />
        <polygon points="106,20 112,27 106,34 100,27" stroke="#c82e39" strokeWidth="1.4" fill="rgba(168,33,43,0.28)" />

        {/* Deux petits coins graves nordiques encadrant le haut de la sidebar */}
        <path d="M 19 52 L 19 39 L 32 39 M 23 47 L 23 43 L 27 43" stroke="rgba(242,236,227,0.2)" strokeWidth="1" />
        <path d="M 207 52 L 207 39 L 194 39 M 203 47 L 203 43 L 199 43" stroke="rgba(242,236,227,0.2)" strokeWidth="1" />
      </svg>
    </div>
  )
}

const FALLBACK_NEWS: NewsItem[] = [
  {
    id: 'f1',
    title: 'Refonte du combat & grands chariots',
    excerpt: 'Nouvelles mécaniques de mêlée et transport lourd à travers le Vinland.',
    publishedAt: '',
    url: '',
    tag: 'À la une'
  },
  {
    id: 'f2',
    title: 'Événements & clans du Nord',
    excerpt: 'Retrouvez le calendrier des tournois, raids et conseils sur le site.',
    publishedAt: '',
    url: '',
    tag: 'Événement'
  },
  {
    id: 'f3',
    title: 'Rejoindre le Discord officiel',
    excerpt: 'Candidatures whitelist, annonces de mise à jour et entraide.',
    publishedAt: '',
    url: '',
    tag: 'Communauté'
  }
]
