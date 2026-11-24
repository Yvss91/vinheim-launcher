import type { AccountState, ApplicationFailure, ApplicationForm, ApplicationLoadResult, ApplicationSaveInput, ApplicationSaveResult, LoginResult, LoginStartResult, ReportInput, ReportResult, SteamAccount } from '../../shared/contracts'
import { accountFromMe, applicationFormSchema, applicationSaveResponseSchema, checkApplication, linkPollSchema, linkStartSchema, LOGIN_MAX_WAIT_MS, LOGIN_POLL_INTERVAL_MS, meSchema, reportInputSchema, signedOutAccount } from '../../shared/account'
import { isAllowedExternalUrl } from '../../shared/validation'

// Compte Discord du joueur via l'API launcher du panel (contrat v1, 7.BotDiscord/docs/launcher-api.md).
// Liaison : code ouvert dans le navigateur, puis interrogation toutes les 2 s ; le jeton (30 jours) reste dans le
// processus principal, chiffre par safeStorage. Aucune dependance a Electron ici : tout est injecte (tests).

export type TokenRecord = { token: string; linkedAt: number }
export interface TokenStore {
  read(): Promise<TokenRecord | null>
  // false = pas de chiffrement disponible : gardee en memoire seulement
  save(record: TokenRecord): Promise<boolean>
  clear(): Promise<void>
}

export type AccountDeps = {
  panelUrl: string
  store: TokenStore
  openExternal(url: string): Promise<void>
  fetch?: typeof fetch
  sleep?(ms: number): Promise<void>
  now?(): number
  log?(message: string): void
  // Compte Steam connecte sur ce PC (SteamAccountService) ; absent = aucun
  detectSteam?(): SteamAccount
}

const REQUEST_TIMEOUT_MS = 10_000

class HttpError extends Error { constructor(readonly status: number, message: string) { super(message) } }

export class AccountService {
  private readonly fetch: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private token: TokenRecord | null = null
  private loaded = false
  private remembered = true
  private last: AccountState | null = null
  private link: { code: string; expiresAt: number } | null = null
  private loginRun = 0
  private form: ApplicationForm | null = null

  constructor(private readonly deps: AccountDeps) {
    this.fetch = deps.fetch ?? fetch
    this.sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
    this.now = deps.now ?? Date.now
  }

  // Etat du compte : relit /me si on a un jeton (refresh = forcer meme si un etat recent existe)
  async state(refresh = false): Promise<AccountState> {
    if (!refresh && this.last) return this.last
    const token = await this.currentToken()
    if (!token) return (this.last = signedOutAccount())
    try {
      const me = meSchema.parse(await this.request('GET', '/api/launcher/me', token.token))
      this.last = accountFromMe(me, token.linkedAt, this.remembered)
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) {
        await this.forget()
        this.last = signedOutAccount('Ta session a expiré : reconnecte ton compte Discord.')
      } else {
        const reason = error instanceof Error ? error.message : 'Panel injoignable.'
        this.last = this.last?.session
          ? { ...this.last, status: 'offline', message: `Panel injoignable : dernières infos connues. (${reason})` }
          : { ...signedOutAccount(`Panel injoignable : impossible de lire ton compte. (${reason})`), status: 'offline' }
      }
    }
    return this.last
  }

  async loginStart(): Promise<LoginStartResult> {
    this.loginRun++
    try {
      const link = linkStartSchema.parse(await this.request('POST', '/api/launcher/link/start', null, {}))
      if (!isAllowedExternalUrl(link.url, this.deps.panelUrl)) return { ok: false, message: 'Lien de connexion refusé : il ne vient pas du panel Vinheim.' }
      this.link = { code: link.code, expiresAt: Math.min(Date.parse(link.expiresAt), this.now() + LOGIN_MAX_WAIT_MS) }
      await this.deps.openExternal(link.url)
      return { ok: true, ...link }
    } catch (error) {
      this.link = null
      return { ok: false, message: `Connexion impossible : le panel Vinheim ne répond pas. (${messageOf(error)})` }
    }
  }

  // Interroge le panel toutes les 2 s jusqu'a la confirmation dans le navigateur, l'expiration du code ou 10 min
  async loginWait(): Promise<LoginResult> {
    const link = this.link
    if (!link) return { ok: false, reason: 'invalid', message: 'Aucune connexion en cours.' }
    const run = this.loginRun
    const deadline = Math.min(link.expiresAt, this.now() + LOGIN_MAX_WAIT_MS)
    let failures = 0
    while (this.now() < deadline) {
      await this.sleep(LOGIN_POLL_INTERVAL_MS)
      if (run !== this.loginRun) return { ok: false, reason: 'cancelled', message: 'Connexion annulée.' }
      try {
        const poll = linkPollSchema.parse(await this.request('GET', `/api/launcher/link/poll?code=${encodeURIComponent(link.code)}`, null))
        failures = 0
        if (poll.status === 'pending') continue
        this.link = null
        if (poll.status === 'expired') return { ok: false, reason: 'expired', message: 'Le code a expiré : relance la connexion.' }
        this.token = { token: poll.token, linkedAt: this.now() }
        this.loaded = true
        this.remembered = await this.deps.store.save(this.token).catch(() => false)
        if (!this.remembered) this.deps.log?.('Stockage sécurisé indisponible : connexion gardée en mémoire seulement.')
        return { ok: true, account: await this.state(true) }
      } catch (error) {
        // Un code inconnu (404/400) ne reviendra pas ; une coupure reseau passagere, si
        if (error instanceof HttpError && (error.status === 400 || error.status === 404 || error.status === 410)) { this.link = null; return { ok: false, reason: 'expired', message: 'Le code n’est plus valable : relance la connexion.' } }
        if (++failures >= 15) { this.link = null; return { ok: false, reason: 'network', message: `Le panel Vinheim ne répond plus. (${messageOf(error)})` } }
      }
    }
    this.link = null
    return { ok: false, reason: 'expired', message: 'Délai dépassé : le code n’a pas été confirmé dans le navigateur.' }
  }

  loginCancel(): void { this.loginRun++; this.link = null }

  async logout(): Promise<AccountState> {
    this.loginCancel()
    const token = await this.currentToken()
    if (token) await this.request('POST', '/api/launcher/logout', token.token, {}).catch(error => this.deps.log?.(`Révocation du jeton impossible : ${messageOf(error)}`))
    await this.forget()
    return (this.last = signedOutAccount('Compte Discord déconnecté.'))
  }

  // Candidature RP, uniquement dans le launcher : formulaire du panel + compte Steam detecte sur ce PC
  async application(): Promise<ApplicationLoadResult> {
    const token = await this.currentToken()
    if (!token) return { ok: false, reason: 'auth', message: 'Connecte ton compte Discord pour remplir ta candidature.' }
    try {
      const data = applicationFormSchema.parse(await this.request('GET', '/api/launcher/application', token.token))
      this.form = { ...data, steam: this.steam() }
      return { ok: true, form: this.form }
    } catch (error) { return this.applicationFailure(error) }
  }

  // submit false = brouillon ; true = envoi au staff (obligatoires + SteamID detecte)
  async saveApplication(raw: ApplicationSaveInput): Promise<ApplicationSaveResult> {
    const token = await this.currentToken()
    if (!token) return { ok: false, reason: 'auth', message: 'Connecte ton compte Discord pour remplir ta candidature.' }
    if (!this.form) { const loaded = await this.application(); if (!loaded.ok) return loaded }
    const form = this.form!
    const input: ApplicationSaveInput = { answers: raw && typeof raw.answers === 'object' && raw.answers ? Object.fromEntries(Object.entries(raw.answers).map(([key, value]) => [key, String(value ?? '')])) : {}, submit: raw?.submit === true }
    const steam = this.steam()
    const checked = checkApplication(form.questions, input, steam?.steamId ?? null)
    if (!checked.ok) return { ok: false, reason: 'invalid', message: checked.message }
    try {
      const body: Record<string, unknown> = { answers: checked.answers, submit: input.submit }
      if (steam) body.steamId = steam.steamId
      const saved = applicationSaveResponseSchema.parse(await this.request('PUT', '/api/launcher/application', token.token, body))
      this.form = { ...form, application: saved.application, editable: saved.editable, steam }
      return { ok: true, form: this.form, account: await this.state(true) }
    } catch (error) { return this.applicationFailure(error) }
  }

  private steam(): SteamAccount {
    try { return this.deps.detectSteam?.() ?? null } catch { return null }
  }

  private async applicationFailure(error: unknown): Promise<ApplicationFailure> {
    if (error instanceof HttpError) {
      if (error.status === 401) {
        await this.forget()
        this.last = signedOutAccount('Ta session a expiré : reconnecte ton compte Discord.')
        return { ok: false, reason: 'auth', message: 'Ta session a expiré : reconnecte ton compte Discord.' }
      }
      if (error.status === 403) return { ok: false, reason: 'closed', message: 'Les candidatures sont fermées pour le moment.' }
      if (error.status === 409) return { ok: false, reason: 'conflict', message: serverText(error) || 'Ta candidature est déjà en examen ou acceptée, ou ce compte Steam est déjà utilisé.' }
      if (error.status === 400) return { ok: false, reason: 'invalid', message: serverText(error) || 'Il manque une réponse obligatoire.' }
      return { ok: false, reason: 'server', message: `Le panel a refusé la candidature (${error.status}). Réessaie plus tard.` }
    }
    return { ok: false, reason: 'network', message: `Le panel Vinheim ne répond pas. (${messageOf(error)})` }
  }

  async report(raw: ReportInput): Promise<ReportResult> {
    const input = reportInputSchema.safeParse(raw)
    if (!input.success) return { ok: false, reason: 'invalid', message: input.error.issues[0]?.message ?? 'Signalement invalide.' }
    const token = await this.currentToken()
    if (!token) return { ok: false, reason: 'auth', message: 'Connecte ton compte Discord pour envoyer un signalement.' }
    try {
      const body = await this.request('POST', '/api/launcher/report', token.token, { text: input.data.text, category: input.data.category }) as { id?: unknown }
      return { ok: true, id: typeof body?.id === 'string' ? body.id : String(body?.id ?? '') }
    } catch (error) {
      if (error instanceof HttpError) {
        if (error.status === 401) {
          await this.forget()
          this.last = signedOutAccount('Ta session a expiré : reconnecte ton compte Discord.')
          return { ok: false, reason: 'auth', message: 'Ta session a expiré : reconnecte ton compte Discord puis renvoie ton signalement.' }
        }
        if (error.status === 429) return { ok: false, reason: 'rate', message: 'Doucement : un signalement par minute et dix par jour au plus. Réessaie plus tard.' }
        if (error.status === 400) return { ok: false, reason: 'invalid', message: `Signalement refusé : ${error.message || 'texte entre 5 et 1000 caractères.'}` }
        return { ok: false, reason: 'server', message: `Le panel a refusé le signalement (${error.status}). Réessaie plus tard.` }
      }
      return { ok: false, reason: 'network', message: `Envoi impossible : le panel Vinheim ne répond pas. (${messageOf(error)})` }
    }
  }

  private async currentToken(): Promise<TokenRecord | null> {
    if (!this.loaded) { this.token = await this.deps.store.read().catch(() => null); this.loaded = true }
    return this.token
  }

  private async forget(): Promise<void> { this.token = null; this.loaded = true; await this.deps.store.clear().catch(() => undefined) }

  private async request(method: 'GET' | 'POST' | 'PUT', route: string, token: string | null, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const response = await this.fetch(`${this.deps.panelUrl}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    const data: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const error = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : ''
      throw new HttpError(response.status, error || `Erreur ${response.status}`)
    }
    return data
  }
}

function serverText(error: HttpError): string { return /^Erreur \d+$/.test(error.message) ? '' : error.message }

function messageOf(error: unknown): string { return error instanceof Error ? error.message : 'erreur inconnue' }
