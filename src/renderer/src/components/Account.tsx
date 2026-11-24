import { CircleUserRound, Flag, LogIn, LogOut, RefreshCw, Save, Send, ShieldAlert, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { REPORT_CATEGORIES, type AccountState, type ApplicationForm, type CommunityFeed, type LoginLink, type ReportCategory, type SteamAccount } from '../../../shared/contracts'
import { ANSWER_MAX, checkApplication, whitelistView } from '../../../shared/account'
import { platformApi } from '../services/platform'
import { discordLine, discordUrl, openLink as openCommunity } from './Community'
import { DiscordIcon, SteamIcon } from './Icons'

// Compte Discord (API launcher du panel) : connexion par code, page Whitelist, profil, signalement

type Notify = (message: string, tone?: 'ok' | 'error') => void
export type AccountProps = { account: AccountState | null; setAccount(account: AccountState): void; notify: Notify }

const STEPS = [{ rune: 'ᚠ', label: 'Brouillon' }, { rune: 'ᚢ', label: 'Envoyée' }, { rune: 'ᚦ', label: 'Examen du conseil' }, { rune: 'ᚨ', label: 'Décision' }]

function openLink(url: string): void { void window.vinheim.links.open(url).catch(() => undefined) }

function formatDate(value: string | null): string { return value ? new Date(value).toLocaleString('fr-FR') : '' }

// Bouton « Se connecter avec Discord » puis code a verifier pendant la confirmation dans le navigateur
export function LoginBox({ setAccount, notify }: Omit<AccountProps, 'account'>): React.JSX.Element {
  const [link, setLink] = useState<LoginLink | null>(null)
  const [busy, setBusy] = useState(false)
  const login = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await platformApi.loginWithDiscord(setLink)
      if (result.ok) { setAccount(result.account); notify(`Bienvenue, ${result.account.session?.displayName ?? 'Viking'} !`) }
      else if (result.reason !== 'cancelled') notify(result.message, 'error')
    } finally { setBusy(false); setLink(null) }
  }
  if (!busy) return <div className="button-row"><button type="button" className="btn red" onClick={() => void login()}><LogIn size={18}/>Se connecter avec Discord</button></div>
  return <div className="login-wait">
    <span className="cap plain">{link ? 'Code de connexion' : 'Ouverture du navigateur…'}</span>
    {link && <code className="login-code">{link.code}</code>}
    <p>{link ? 'Vérifie que ce code est bien celui affiché sur le site, puis clique sur « Lier ce launcher ». Cette fenêtre se met à jour toute seule.' : 'Préparation de la connexion…'}</p>
    <div className="button-row">
      {link && <button type="button" className="btn" onClick={() => openLink(link.url)}>Rouvrir la page</button>}
      <button type="button" className="btn" onClick={() => void platformApi.cancelLogin()}><X size={16}/>Annuler</button>
    </div>
  </div>
}

export function BanBanner({ account }: { account: AccountState | null }): React.JSX.Element | null {
  if (!account?.ban) return null
  const until = account.ban.expiresAt ? `jusqu’au ${formatDate(account.ban.expiresAt)}` : 'sans date de fin'
  return <div className="strip red"><ShieldAlert size={16}/><b>Banni</b><span>{account.ban.reason || 'Aucun motif indiqué.'} · {until}</span></div>
}

export function WhitelistPage({ account, setAccount, notify, feed }: AccountProps & { feed: CommunityFeed | null }): React.JSX.Element {
  const view = whitelistView(account)
  const signedIn = !!account?.session
  const [form, setForm] = useState<ApplicationForm | null>(null)
  const [formError, setFormError] = useState('')
  const [loading, setLoading] = useState(false)
  // Relit le compte (statut, ban) et le formulaire (questions, reponses, Steam detecte sur ce PC)
  const reload = useCallback(async (withAccount = false): Promise<void> => {
    setLoading(true)
    try {
      if (withAccount) setAccount(await platformApi.refresh())
      const result = await platformApi.getApplication()
      if (result.ok) { setForm(result.form); setFormError('') }
      else { setFormError(result.message); if (result.reason === 'auth') setAccount(await platformApi.refresh()) }
    } catch { setFormError('Formulaire indisponible pour le moment.') }
    finally { setLoading(false) }
  }, [setAccount])
  useEffect(() => { if (signedIn) void reload() }, [signedIn, reload])
  const note = form?.application?.reviewerNote ?? account?.whitelist?.reviewerNote
  const updatedAt = form?.application?.updatedAt ?? account?.whitelist?.updatedAt ?? null
  const stamp = view.tone === 'ok' ? 'Acceptée' : view.tone === 'red' ? 'Refusée' : view.action === 'none' && view.current >= 0 ? 'En examen' : ''
  return <>
    <BanBanner account={account}/>
    <div className={`card dossier ${view.tone}`}>
      <div className="dossier-head"><span>{account?.whitelist ? `Dossier · ${view.chip}` : view.chip}</span><span>Conseil de Vinheim</span></div>
      <h2>{view.title}</h2>
      {view.text && <p>{view.text}</p>}
      {note && <p className="reviewer-note"><b>Mot du conseil :</b> {note}</p>}
      {view.action !== 'login' && signedIn && <div className="steps">{STEPS.map((step, index) =>
        <div key={step.label} className={index === view.current ? 'current' : index < view.done ? 'done' : ''}><span className="rune">{step.rune}</span>{step.label}</div>)}</div>}
      {stamp && <span className={`stamp ${view.tone}`}>{stamp}</span>}
    </div>
    <div className="buttons">
      {view.action === 'login'
        ? <LoginBox setAccount={setAccount} notify={notify}/>
        : signedIn && <><button type="button" className="btn red" onClick={() => openCommunity(discordUrl(feed))}><DiscordIcon size={16}/>Ouvrir le Discord</button><button type="button" className="btn" disabled={loading} onClick={() => void reload(true)}><RefreshCw size={16}/>Actualiser</button></>}
      <small className="muted">{updatedAt ? `Mis à jour le ${formatDate(updatedAt)}` : ''}</small>
    </div>
    {signedIn && <ApplicationCard form={form} error={formError} loading={loading} reload={() => void reload()} setForm={setForm} setAccount={setAccount} notify={notify}/>}
  </>
}

const STEAM_SOURCE = { active: 'Steam ouvert sur ce PC', recent: 'dernier compte connecté sur ce PC' } as const

// Formulaire de candidature (questions du Panel Staff) ou lecture seule quand le conseil l'a en main
function ApplicationCard({ form, error, loading, reload, setForm, setAccount, notify }: { form: ApplicationForm | null; error: string; loading: boolean; reload(): void; setForm(form: ApplicationForm): void; setAccount(account: AccountState): void; notify: Notify }): React.JSX.Element {
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState<'draft' | 'submit' | null>(null)
  const [saveError, setSaveError] = useState('')
  const savedAnswers = form?.application?.answers
  useEffect(() => { setAnswers(savedAnswers ?? {}) }, [savedAnswers])

  if (!form) return <div className="card application">
    <p>{error || (loading ? 'Chargement du formulaire…' : 'Formulaire indisponible.')}</p>
    {error && <div className="button-row"><button type="button" className="btn" disabled={loading} onClick={reload}><RefreshCw size={16}/>Réessayer</button></div>}
  </div>

  const steam = form.steam
  if (!form.editable || !form.enabled) {
    const answered = form.application
    return <div className="card application">
      <h3 className="card-title">{answered ? 'Tes réponses' : 'Candidatures fermées'}</h3>
      {!answered && <p>{!form.enabled ? 'Les candidatures sont fermées pour le moment. Reviens plus tard ou suis les annonces sur le Discord.' : 'Le formulaire n’est pas modifiable pour l’instant.'}</p>}
      {answered && <>
        <div className="linked-row"><strong>Compte Steam</strong><span>{answered.steamId ?? '—'}</span></div>
        {form.questions.map(question => <div className="answer-row" key={question.id}><strong>{question.label}</strong><p>{answered.answers[question.id] || '—'}</p></div>)}
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  }

  const save = async (submit: boolean): Promise<void> => {
    const checked = checkApplication(form.questions, { answers, submit }, steam?.steamId ?? null)
    if (!checked.ok) { setSaveError(checked.message); return }
    setSaving(submit ? 'submit' : 'draft'); setSaveError('')
    try {
      const result = await platformApi.saveApplication({ answers, submit })
      if (result.ok) { setForm(result.form); setAccount(result.account); notify(submit ? 'Candidature envoyée au conseil. Bonne chance !' : 'Brouillon enregistré.') }
      else { setSaveError(result.message); if (result.reason === 'auth') setAccount(await platformApi.refresh()) }
    } catch { setSaveError('Enregistrement impossible pour le moment.') }
    finally { setSaving(null) }
  }
  const busy = saving !== null
  return <div className="card application">
    <h3 className="card-title">Ta candidature</h3>
    {form.intro && <p className="application-intro">{form.intro}</p>}
    <div className="linked-row">
      <span className="steam-label"><strong>Compte Steam</strong><small>{steam ? STEAM_SOURCE[steam.source] : 'Steam non détecté : lance Steam puis Actualiser'}</small></span>
      <span className="steam-value">{steam ? <code>{steam.steamId}</code> : '—'}<button type="button" className="icon-button" aria-label="Actualiser la détection de Steam" title="Actualiser" disabled={loading || busy} onClick={reload}><RefreshCw size={15}/></button></span>
    </div>
    {form.questions.map(question => {
      const value = answers[question.id] ?? ''
      const max = ANSWER_MAX[question.type]
      const onChange = (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void => { setAnswers({ ...answers, [question.id]: event.target.value }); setSaveError('') }
      return <label className="form-row" key={question.id}>
        <span className="form-label"><strong>{question.label}</strong>{question.required ? <em>Obligatoire</em> : <small>Facultatif</small>}</span>
        {question.type === 'short'
          ? <input className="field" type="text" maxLength={max} value={value} disabled={busy} onChange={onChange}/>
          : <textarea className="field" rows={5} maxLength={max} value={value} disabled={busy} onChange={onChange}/>}
      </label>
    })}
    {saveError && <p className="form-error" role="alert">{saveError}</p>}
    <div className="button-row">
      <button type="button" className="btn" disabled={busy} onClick={() => void save(false)}><Save size={16}/>{saving === 'draft' ? 'Enregistrement…' : 'Enregistrer le brouillon'}</button>
      <button type="button" className="btn red" disabled={busy || !steam} title={steam ? undefined : 'Steam non détecté : lance Steam puis Actualiser'} onClick={() => void save(true)}><Send size={16}/>{saving === 'submit' ? 'Envoi…' : 'Envoyer ma candidature'}</button>
    </div>
  </div>
}

export function ProfilePage({ account, setAccount, notify, steam, feed }: AccountProps & { steam: SteamAccount | undefined; feed: CommunityFeed | null }): React.JSX.Element {
  const session = account?.session ?? null
  const view = whitelistView(account)
  const logout = async (): Promise<void> => { setAccount(await platformApi.logout()); notify('Compte Discord déconnecté.') }
  const steamId = account?.steamId ?? steam?.steamId ?? null
  return <>
    <BanBanner account={account}/>
    <div className="profile-grid">
      <div className="card identity">
        <div className="profile-avatar">{session?.avatarUrl ? <img src={session.avatarUrl} alt="" width={92} height={92}/> : <CircleUserRound size={44}/>}</div>
        <h2>{!account ? 'Chargement…' : session?.displayName ?? 'Invité'}</h2>
        <span className="rank">{account?.staffLabel || 'Joueur'}</span>
        {account?.status === 'offline' && <small className="muted">Panel injoignable : dernières infos connues</small>}
        <button type="button" className="btn" onClick={() => void logout()}><LogOut size={16}/>Se déconnecter</button>
      </div>
      <div className="profile-side">
        <div className="card rows">
          <div className="row"><span className="sq"><DiscordIcon size={18}/></span><span className="t"><b>Discord</b><small>{session ? `${session.displayName} · sert à la whitelist` : 'Non lié'}</small></span><em className={session ? 'ok' : 'red'}>{session ? 'Lié' : '—'}</em></div>
          <div className="row"><span className="sq"><SteamIcon size={18}/></span><span className="t"><b>Steam</b><small>{steamId ? `${steamId} · sert à lancer nanos world` : 'Steam non détecté sur ce PC'}</small></span><em className={steamId ? 'ok' : 'red'}>{steamId ? 'Lié' : '—'}</em></div>
          <div className="row"><span className="sq rune">ᚹ</span><span className="t"><b>Whitelist</b><small>{view.title}</small></span><em className={view.tone === 'ok' ? 'ok' : view.tone === 'red' ? 'red' : 'wait'}>{view.chip}</em></div>
          <div className="row"><span className="sq"><DiscordIcon size={18}/></span><span className="t"><b>Communauté</b><small>{discordLine(feed)}</small></span><button type="button" className="btn" onClick={() => openCommunity(discordUrl(feed))}>Rejoindre</button></div>
        </div>
        <ReportCard account={account} setAccount={setAccount} notify={notify}/>
      </div>
    </div>
  </>
}

// Signalement au staff (POST /api/launcher/report) : visible dans le Panel Staff et annonce sur Discord
function ReportCard({ account, setAccount, notify }: AccountProps): React.JSX.Element {
  const [category, setCategory] = useState<ReportCategory>('joueur')
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const signedIn = !!account?.session
  const length = text.trim().length
  const send = async (): Promise<void> => {
    setSending(true); setError('')
    try {
      const result = await platformApi.report({ category, text })
      if (result.ok) { setText(''); notify('Signalement envoyé au staff. Merci !') }
      else {
        setError(result.message)
        if (result.reason === 'auth') setAccount(await platformApi.refresh())
      }
    } catch { setError('Envoi impossible pour le moment.') }
    finally { setSending(false) }
  }
  return <div className="card report">
    <div className="report-head"><h3 className="card-title">Signaler au staff</h3>
    <div className="tabs" role="tablist" aria-label="Catégorie du signalement">{REPORT_CATEGORIES.map(item =>
      <button type="button" role="tab" key={item.id} aria-selected={category === item.id} className={category === item.id ? 'on' : ''} onClick={() => setCategory(item.id)}>{item.label}</button>)}</div></div>
    <textarea className="field" rows={3} maxLength={1000} value={text} disabled={!signedIn || sending} placeholder={signedIn ? 'Décris ce qui s’est passé : qui, où, quand…' : 'Connecte ton compte Discord pour envoyer un signalement.'} onChange={event => { setText(event.target.value); setError('') }}/>
    <div className="report-foot"><button type="button" className="btn red" disabled={!signedIn || sending || length < 5} onClick={() => void send()}><Flag size={16}/>{sending ? 'Envoi…' : 'Envoyer'}</button><small className={length > 0 && length < 5 ? 'warn' : ''}>{length} / 1000</small>{error && <small className="warn" role="alert">{error}</small>}</div>
  </div>
}
