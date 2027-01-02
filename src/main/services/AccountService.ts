import type { Profile, ProfileState, SiteReply } from '../../shared/contracts'
import { linkPollSchema, linkStartSchema, meSchema } from '../../shared/validation'

// Bloc profil du grand launcher : le joueur lie son compte Discord une fois dans le navigateur (liaison du site,
// docs/launcher-api.md du panel), le launcher garde le jeton chiffre sur le PC (30 jours) et lit /api/launcher/me.
// Aucun secret livre avec le launcher. Jeton refuse (expire, revoque) = profil oublie, bouton de liaison de nouveau.

export type TokenStore = { read(): Promise<string | null>; write(token: string | null): Promise<void> }
type Deps = {
  panelUrl: string
  store: TokenStore
  openUrl(url: string): Promise<void>
  fetch?: typeof fetch
  pollMs?: number
  log?(message: string): void
}

const LINK_MAX_MS = 10 * 60_000 // le code du site vaut 10 minutes
const PROFILE_MAX_AGE_MS = 60_000

export class AccountService {
  private state: ProfileState = { status: 'none' }
  private fetchedAt = 0
  private linking: Promise<ProfileState> | null = null
  private loading: Promise<ProfileState> | null = null

  constructor(private readonly deps: Deps) {}

  private get http(): typeof fetch { return this.deps.fetch ?? fetch }

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    return this.http(`${this.deps.panelUrl}${path}`, { ...init, cache: 'no-store', signal: init.signal ?? AbortSignal.timeout(8_000), headers: { Accept: 'application/json', ...(init.headers ?? {}) } })
  }

  /** Profil courant ; relu sur le site au plus une fois par minute. */
  current(force = false): Promise<ProfileState> {
    if (this.linking) return Promise.resolve({ status: 'linking' })
    if (!force && this.state.status === 'linked' && Date.now() - this.fetchedAt < PROFILE_MAX_AGE_MS) return Promise.resolve(this.state)
    this.loading ??= this.load().finally(() => { this.loading = null })
    return this.loading
  }

  private async load(): Promise<ProfileState> {
    const token = await this.deps.store.read().catch(() => null)
    // Sans jeton, on garde « site injoignable » d'une liaison ratee : le joueur n'est alors pas retenu
    if (!token) return (this.state = this.state.status === 'none' ? this.state : { status: 'none' })
    try {
      const response = await this.call('/api/launcher/me', { headers: { Authorization: `Bearer ${token}` } })
      if (response.status === 401) {
        await this.deps.store.write(null).catch(() => undefined)
        return (this.state = { status: 'none' })
      }
      if (!response.ok) throw new Error(`site ${response.status}`)
      const me = meSchema.parse(await response.json())
      const profile: Profile = { name: me.user.name, avatar: me.user.avatar, whitelisted: me.whitelisted, whitelistOff: me.whitelistEnabled.main === false, staff: me.staffLevel > 0, steamLinked: Boolean(me.steamId), application: me.application?.status ?? null, character: me.character }
      this.fetchedAt = Date.now()
      return (this.state = { status: 'linked', profile })
    } catch (error) {
      // Site injoignable : on garde le dernier profil connu (sinon rien)
      this.deps.log?.(`Profil : ${error instanceof Error ? error.message : String(error)}`)
      return this.state.status === 'linked' ? this.state : (this.state = { status: 'none', offline: true })
    }
  }

  /** Appel au site avec le jeton du compte. Le jeton reste ici : la fenetre ne le voit jamais. */
  async authed<T>(path: string, parse: (data: unknown) => T, init: RequestInit = {}): Promise<SiteReply<T>> {
    const token = await this.deps.store.read().catch(() => null)
    if (!token) return { ok: false, error: 'Connecte ton compte Discord.', status: 401 }
    try {
      const response = await this.call(path, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } })
      const data: unknown = await response.json().catch(() => null)
      if (response.status === 401) {
        await this.deps.store.write(null).catch(() => undefined)
        this.state = { status: 'none' }
        return { ok: false, error: 'Ta connexion a expiré : reconnecte ton compte Discord.', status: 401 }
      }
      if (!response.ok) {
        const message = (data as { error?: unknown } | null)?.error
        return { ok: false, error: typeof message === 'string' && message ? message : 'Le site ne répond pas, réessaie dans un instant.', status: response.status }
      }
      return { ok: true, data: parse(data) }
    } catch (error) {
      this.deps.log?.(`Site ${path} : ${error instanceof Error ? error.message : String(error)}`)
      return { ok: false, error: 'Le site ne répond pas, réessaie dans un instant.', status: 0 }
    }
  }

  /** Oublie le compte sur ce PC et revoque le jeton sur le site (sans bloquer si le site ne repond pas). */
  async logout(): Promise<ProfileState> {
    await this.authed('/api/launcher/logout', () => null, { method: 'POST' })
    await this.deps.store.write(null).catch(() => undefined)
    return (this.state = { status: 'none' })
  }

  /** Liaison : ouvre la page du site, attend la validation (2 s entre deux questions, 10 min au plus). */
  link(): Promise<ProfileState> {
    this.linking ??= this.runLink().finally(() => { this.linking = null })
    return Promise.resolve({ status: 'linking' })
  }

  /** Pour les tests et l'interface : la liaison en cours (ou null). */
  pendingLink(): Promise<ProfileState> | null { return this.linking }

  private async runLink(): Promise<ProfileState> {
    const pollMs = this.deps.pollMs ?? 2_000
    try {
      const start = linkStartSchema.parse(await (await this.call('/api/launcher/link/start', { method: 'POST' })).json())
      await this.deps.openUrl(start.url)
      const until = Date.now() + LINK_MAX_MS
      while (Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, pollMs))
        const response = await this.call(`/api/launcher/link/poll?code=${encodeURIComponent(start.code)}`).catch(() => null)
        if (!response?.ok) continue
        const poll = linkPollSchema.parse(await response.json())
        if (poll.status === 'expired') break
        if (poll.status === 'ok' && poll.token) {
          await this.deps.store.write(poll.token)
          return await this.load()
        }
      }
    } catch (error) {
      this.deps.log?.(`Liaison du compte : ${error instanceof Error ? error.message : String(error)}`)
      if (this.state.status !== 'linked') this.state = { status: 'none', offline: true }
    }
    return this.state
  }
}
