import { describe, expect, it, vi } from 'vitest'
import { AccountService, type TokenRecord, type TokenStore } from '../src/main/services/AccountService'
import { accountFromMe, applicationFormSchema, checkApplication, meSchema, staffPermissions, staffRoles, whitelistView } from '../src/shared/account'
import { DesktopPlatformApiClient, MockPlatformApiClient } from '../src/renderer/src/services/PlatformApiClient'
import type { AccountState, SteamAccount, VinheimDesktopApi } from '../src/shared/contracts'

const PANEL = 'https://panel.test'
const STEAM = { steamId: '76561197960287930', source: 'active' as const }

class MemoryStore implements TokenStore {
  constructor(public record: TokenRecord | null = null, private readonly encrypted = true) {}
  async read(): Promise<TokenRecord | null> { return this.record }
  async save(record: TokenRecord): Promise<boolean> { if (!this.encrypted) return false; this.record = record; return true }
  async clear(): Promise<void> { this.record = null }
}

type Route = (init: RequestInit) => { status?: number; body?: unknown }
function fakeFetch(routes: Record<string, Route | Route[]>) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    calls.push({ url, init })
    const key = `${init.method ?? 'GET'} ${url.replace(PANEL, '').split('?')[0]}`
    const entry = routes[key]
    const route = Array.isArray(entry) ? (entry.length > 1 ? entry.shift() : entry[0]) : entry
    if (!route) throw new TypeError('fetch failed')
    const { status = 200, body = {} } = route(init)
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  })
  return { fn: fn as unknown as typeof fetch, calls }
}

const me = (over: Record<string, unknown> = {}) => ({
  user: { id: '123', name: 'Ragnar', avatar: 'https://cdn.discordapp.com/a.png' },
  steamId: '76561198000000000',
  application: { id: 'app1', status: 'under_review', updatedAt: '2026-10-19T10:00:00.000Z', reviewerNote: null },
  whitelisted: false,
  whitelistEnabled: { dev: false, main: true },
  ban: null,
  staffLevel: 0,
  applyUrl: null,
  ...over
})

function service(routes: Record<string, Route | Route[]>, store = new MemoryStore(), clock = { t: 1_000_000 }, steam: SteamAccount = STEAM) {
  const http = fakeFetch(routes)
  const opened: string[] = []
  const account = new AccountService({
    panelUrl: PANEL, store, fetch: http.fn,
    openExternal: async url => { opened.push(url) },
    sleep: async ms => { clock.t += ms },
    now: () => clock.t,
    detectSteam: () => steam
  })
  return { account, http, opened, store, clock }
}

const auth = (init: RequestInit): string | undefined => (init.headers as Record<string, string>).Authorization

describe('liaison du compte Discord', () => {
  it('ouvre le lien, interroge toutes les 2 s, garde le jeton chiffre puis lit /me', async () => {
    const polls = [() => ({ body: { status: 'pending' } }), () => ({ body: { status: 'pending' } }), () => ({ body: { status: 'ok', token: 'tok_abcdefgh', user: { id: '123', name: 'Ragnar', avatar: null } } })]
    const { account, http, opened, store, clock } = service({
      'POST /api/launcher/link/start': () => ({ body: { code: 'K7Q2M9XA', url: `${PANEL}/launcher/link?code=K7Q2M9XA`, expiresAt: new Date(1_000_000 + 600_000).toISOString() } }),
      'GET /api/launcher/link/poll': polls,
      'GET /api/launcher/me': init => ({ status: auth(init) === 'Bearer tok_abcdefgh' ? 200 : 401, body: me() })
    })
    const start = await account.loginStart()
    expect(start).toMatchObject({ ok: true, code: 'K7Q2M9XA' })
    expect(opened).toEqual([`${PANEL}/launcher/link?code=K7Q2M9XA`])
    const result = await account.loginWait()
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.account.session?.displayName).toBe('Ragnar')
      expect(result.account.whitelist?.status).toBe('under_review')
    }
    expect(clock.t - 1_000_000).toBe(6_000)
    expect(http.calls.filter(c => c.url.includes('/link/poll?code=K7Q2M9XA'))).toHaveLength(3)
    expect(store.record?.token).toBe('tok_abcdefgh')
  })

  it('refuse un lien de connexion hors du panel', async () => {
    const { account, opened } = service({ 'POST /api/launcher/link/start': () => ({ body: { code: 'K7Q2M9XA', url: 'https://evil.example/link', expiresAt: new Date().toISOString() } }) })
    expect((await account.loginStart()).ok).toBe(false)
    expect(opened).toEqual([])
  })

  it('arrete sur un code expire', async () => {
    const { account, store } = service({
      'POST /api/launcher/link/start': () => ({ body: { code: 'K7Q2M9XA', url: `${PANEL}/launcher/link?code=K7Q2M9XA`, expiresAt: new Date(2_000_000).toISOString() } }),
      'GET /api/launcher/link/poll': () => ({ body: { status: 'expired' } })
    })
    await account.loginStart()
    expect(await account.loginWait()).toMatchObject({ ok: false, reason: 'expired' })
    expect(store.record).toBeNull()
  })

  it('abandonne apres 10 minutes au plus', async () => {
    const { account, http, clock } = service({
      'POST /api/launcher/link/start': () => ({ body: { code: 'K7Q2M9XA', url: `${PANEL}/launcher/link?code=K7Q2M9XA`, expiresAt: new Date(1_000_000 + 3_600_000).toISOString() } }),
      'GET /api/launcher/link/poll': () => ({ body: { status: 'pending' } })
    })
    await account.loginStart()
    expect(await account.loginWait()).toMatchObject({ ok: false, reason: 'expired' })
    expect(clock.t - 1_000_000).toBe(600_000)
    expect(http.calls.filter(c => c.url.includes('/link/poll'))).toHaveLength(300)
  })

  it('annule une connexion en cours', async () => {
    const { account } = service({
      'POST /api/launcher/link/start': () => ({ body: { code: 'K7Q2M9XA', url: `${PANEL}/launcher/link?code=K7Q2M9XA`, expiresAt: new Date(1_000_000 + 600_000).toISOString() } }),
      'GET /api/launcher/link/poll': () => { account.loginCancel(); return { body: { status: 'pending' } } }
    })
    await account.loginStart()
    expect(await account.loginWait()).toMatchObject({ ok: false, reason: 'cancelled' })
  })

  it('sans chiffrement disponible, rien sur le disque mais la session marche', async () => {
    const { account, store } = service({
      'POST /api/launcher/link/start': () => ({ body: { code: 'K7Q2M9XA', url: `${PANEL}/launcher/link?code=K7Q2M9XA`, expiresAt: new Date(1_000_000 + 600_000).toISOString() } }),
      'GET /api/launcher/link/poll': () => ({ body: { status: 'ok', token: 'tok_abcdefgh', user: { id: '123', name: 'Ragnar', avatar: null } } }),
      'GET /api/launcher/me': () => ({ body: me() })
    }, new MemoryStore(null, false))
    await account.loginStart()
    const result = await account.loginWait()
    expect(result.ok && result.account.remembered).toBe(false)
    expect(store.record).toBeNull()
  })
})

describe('session', () => {
  it('sans jeton : deconnecte, sans appel reseau', async () => {
    const { account, http } = service({})
    expect((await account.state()).status).toBe('signed-out')
    expect(http.calls).toHaveLength(0)
  })

  it('restaure la session depuis le jeton garde', async () => {
    const { account } = service({ 'GET /api/launcher/me': () => ({ body: me({ staffLevel: 30 }) }) }, new MemoryStore({ token: 'tok_saved123', linkedAt: 1_000 }))
    const state = await account.state(true)
    expect(state.status).toBe('signed-in')
    expect(state.session?.roles).toEqual(['moderator'])
    expect(state.session?.accessTokenExpiresAt).toBe(new Date(1_000 + 30 * 24 * 3_600_000).toISOString())
  })

  it('un 401 sur /me efface le jeton', async () => {
    const store = new MemoryStore({ token: 'tok_revoked1', linkedAt: 1_000 })
    const { account } = service({ 'GET /api/launcher/me': () => ({ status: 401, body: { error: 'Jeton invalide' } }) }, store)
    expect((await account.state(true)).status).toBe('signed-out')
    expect(store.record).toBeNull()
  })

  it('panel injoignable : jeton garde, etat hors ligne', async () => {
    const store = new MemoryStore({ token: 'tok_saved123', linkedAt: 1_000 })
    const { account } = service({}, store)
    expect((await account.state(true)).status).toBe('offline')
    expect(store.record).not.toBeNull()
  })

  it('deconnexion : revoque puis efface', async () => {
    const store = new MemoryStore({ token: 'tok_saved123', linkedAt: 1_000 })
    const { account, http } = service({ 'POST /api/launcher/logout': init => ({ body: { ok: auth(init) === 'Bearer tok_saved123' } }) }, store)
    expect((await account.logout()).status).toBe('signed-out')
    expect(http.calls.map(c => c.url)).toEqual([`${PANEL}/api/launcher/logout`])
    expect(store.record).toBeNull()
  })

  it('deconnexion meme si le panel ne repond pas', async () => {
    const store = new MemoryStore({ token: 'tok_saved123', linkedAt: 1_000 })
    const { account } = service({}, store)
    expect((await account.logout()).status).toBe('signed-out')
    expect(store.record).toBeNull()
  })
})

describe('candidature RP dans le launcher', () => {
  const saved = (): MemoryStore => new MemoryStore({ token: 'tok_saved123', linkedAt: 1_000 })
  const formBody = (over: Record<string, unknown> = {}) => ({
    enabled: true,
    intro: 'Presente ton personnage.',
    questions: [{ id: 'name', label: 'Nom du personnage', type: 'short', required: true }, { id: 'story', label: 'Histoire', type: 'long', required: false }],
    application: { status: 'draft', steamId: null, answers: { name: 'Eivar' }, reviewerNote: null, updatedAt: '2026-10-19T10:00:00.000Z' },
    editable: true,
    ...over
  })

  it('/me accepte applyUrl null', () => expect(meSchema.parse(me({ applyUrl: null })).user.id).toBe('123'))

  it('charge le formulaire avec le compte Steam detecte', async () => {
    const { account } = service({ 'GET /api/launcher/application': init => ({ status: auth(init) === 'Bearer tok_saved123' ? 200 : 401, body: formBody() }) }, saved())
    const result = await account.application()
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.form.questions).toHaveLength(2)
      expect(result.form.application?.answers.name).toBe('Eivar')
      expect(result.form.steam).toEqual(STEAM)
    }
  })

  it('brouillon : PUT submit false avec les reponses nettoyees et le SteamID', async () => {
    const { account, http } = service({
      'GET /api/launcher/application': () => ({ body: formBody() }),
      'PUT /api/launcher/application': () => ({ body: { application: { status: 'draft', steamId: STEAM.steamId, answers: { name: 'Eivar' }, reviewerNote: null, updatedAt: '2026-10-19T11:00:00.000Z' }, editable: true } }),
      'GET /api/launcher/me': () => ({ body: me({ application: { id: 'a', status: 'draft', updatedAt: '2026-10-19T11:00:00.000Z', reviewerNote: null } }) })
    }, saved())
    const result = await account.saveApplication({ answers: { name: '  Eivar  ', story: '', inconnue: 'x' }, submit: false })
    expect(result.ok).toBe(true)
    const put = http.calls.find(c => c.init.method === 'PUT')!
    expect(JSON.parse(String(put.init.body))).toEqual({ answers: { name: 'Eivar' }, submit: false, steamId: STEAM.steamId })
    if (result.ok) expect(result.account.whitelist?.status).toBe('draft')
  })

  it('envoi refuse sans reponse obligatoire, sans appel PUT', async () => {
    const { account, http } = service({ 'GET /api/launcher/application': () => ({ body: formBody() }) }, saved())
    expect(await account.saveApplication({ answers: { name: ' ' }, submit: true })).toMatchObject({ ok: false, reason: 'invalid', message: expect.stringMatching(/Nom du personnage/) })
    expect(http.calls.some(c => c.init.method === 'PUT')).toBe(false)
  })

  it('envoi refuse sans Steam detecte', async () => {
    const { account } = service({ 'GET /api/launcher/application': () => ({ body: formBody() }) }, saved(), undefined, null)
    expect(await account.saveApplication({ answers: { name: 'Eivar' }, submit: true })).toMatchObject({ ok: false, reason: 'invalid', message: expect.stringMatching(/Steam non détecté/) })
  })

  it.each([
    [403, 'closed', /fermées/],
    [409, 'conflict', /SteamID deja pris/],
    [400, 'invalid', /SteamID deja pris/],
    [401, 'auth', /session a expiré/]
  ])('erreur %i -> %s', async (status, reason, message) => {
    const store = saved()
    const { account } = service({
      'GET /api/launcher/application': () => ({ body: formBody() }),
      'PUT /api/launcher/application': () => ({ status, body: { error: 'SteamID deja pris' } })
    }, store)
    const result = await account.saveApplication({ answers: { name: 'Eivar' }, submit: true })
    expect(result).toMatchObject({ ok: false, reason })
    if (!result.ok) expect(result.message).toMatch(message)
    if (status === 401) expect(store.record).toBeNull()
  })

  it('verification partagee : longueur maximale et questions inconnues ignorees', () => {
    const questions = [{ id: 'name', label: 'Nom', type: 'short' as const, required: true }]
    expect(checkApplication(questions, { answers: { name: 'x'.repeat(201) }, submit: false }, null)).toMatchObject({ ok: false })
    expect(checkApplication(questions, { answers: { name: 'Eivar', autre: 'y' }, submit: true }, STEAM.steamId)).toEqual({ ok: true, answers: { name: 'Eivar' } })
    expect(checkApplication(questions, { answers: { name: 'Eivar' }, submit: true }, '123')).toMatchObject({ ok: false })
  })

  it('formulaire tolerant (question de type inconnu, intro nulle)', () => {
    const parsed = applicationFormSchema.parse({ enabled: true, intro: null, questions: [{ id: 'q', label: 'Q', type: 'autre', required: true }], application: null, editable: true })
    expect(parsed.intro).toBe('')
    expect(parsed.questions[0]?.type).toBe('long')
  })
})

describe('signalements', () => {
  const saved = (): MemoryStore => new MemoryStore({ token: 'tok_saved123', linkedAt: 1_000 })

  it('envoie categorie et texte avec le jeton', async () => {
    const { account, http } = service({ 'POST /api/launcher/report': () => ({ body: { ok: true, id: 'rep42' } }) }, saved())
    expect(await account.report({ category: 'bug', text: '  Le pont est cassé  ' })).toEqual({ ok: true, id: 'rep42' })
    const call = http.calls[0]!
    expect(auth(call.init)).toBe('Bearer tok_saved123')
    expect(JSON.parse(String(call.init.body))).toEqual({ text: 'Le pont est cassé', category: 'bug' })
  })

  it('refuse un texte trop court sans appel reseau', async () => {
    const { account, http } = service({}, saved())
    expect(await account.report({ category: 'autre', text: 'abc' })).toMatchObject({ ok: false, reason: 'invalid' })
    expect(http.calls).toHaveLength(0)
  })

  it('sans compte : demande la connexion', async () => {
    const { account } = service({})
    expect(await account.report({ category: 'autre', text: 'Un message valable' })).toMatchObject({ ok: false, reason: 'auth' })
  })

  it.each([
    [401, 'auth', /session a expiré/],
    [429, 'rate', /un signalement par minute/],
    [400, 'invalid', /Texte trop long/],
    [500, 'server', /500/]
  ])('erreur %i -> %s', async (status, reason, message) => {
    const store = saved()
    const { account } = service({ 'POST /api/launcher/report': () => ({ status, body: { error: 'Texte trop long' } }) }, store)
    const result = await account.report({ category: 'joueur', text: 'Il me vole mes moutons' })
    expect(result).toMatchObject({ ok: false, reason })
    if (!result.ok) expect(result.message).toMatch(message)
    if (status === 401) expect(store.record).toBeNull()
  })

  it('panel injoignable', async () => {
    const { account } = service({}, saved())
    expect(await account.report({ category: 'joueur', text: 'Il me vole mes moutons' })).toMatchObject({ ok: false, reason: 'network' })
  })
})

describe('correspondance /me -> types du launcher', () => {
  it('niveaux du panel -> roles et permissions', () => {
    expect(staffRoles(0)).toEqual(['player'])
    expect(staffRoles(10)).toEqual(['helper'])
    expect(staffRoles(20)).toEqual(['helper'])
    expect(staffRoles(30)).toEqual(['moderator'])
    expect(staffRoles(50)).toEqual(['administrator'])
    expect(staffPermissions(0, false)).toEqual(['launcher.use'])
    expect(staffPermissions(10, false)).toContain('admin.view')
    expect(staffPermissions(30, false)).toContain('admin.whitelist')
    expect(staffPermissions(30, false)).not.toContain('admin.server')
    expect(staffPermissions(40, true)).not.toContain('launcher.use')
  })

  it('ban actif garde, ban expire ignore', () => {
    const active = accountFromMe(meSchema.parse(me({ ban: { reason: 'Triche', expiresAt: null } })), 0)
    expect(active.ban?.reason).toBe('Triche')
    expect(active.session?.permissions).not.toContain('launcher.use')
    const expired = accountFromMe(meSchema.parse(me({ ban: { reason: 'Vieux', expiresAt: '2000-01-01T00:00:00.000Z' } })), 0)
    expect(expired.ban).toBeNull()
  })

  it('tolere un /me incomplet', () => {
    const parsed = meSchema.parse({ user: { id: '1', name: 'A', avatar: null }, application: { id: 'x', status: 'inconnu' } })
    expect(parsed.application).toBeNull()
    expect(parsed.whitelistEnabled).toEqual({ dev: false, main: true })
  })

  it('statuts de candidature -> page Whitelist', () => {
    const base = accountFromMe(meSchema.parse(me()), 0)
    const view = (over: Partial<AccountState>) => whitelistView({ ...base, ...over })
    expect(whitelistView(null).action).toBe('none')
    expect(view({ status: 'signed-out', session: null }).action).toBe('login')
    expect(view({ whitelist: null }).action).toBe('apply')
    expect(view({ whitelist: null, whitelistEnabled: { dev: false, main: false } }).chip).toBe('Whitelist ouverte')
    for (const status of ['draft', 'submitted', 'under_review', 'accepted', 'rejected', 'changes_requested'] as const) {
      expect(view({ whitelist: { ...base.whitelist!, status } }).chip).toBeTruthy()
    }
    expect(view({ whitelist: { ...base.whitelist!, status: 'changes_requested' } }).action).toBe('edit')
    expect(view({ whitelist: null, whitelisted: true }).tone).toBe('ok')
  })
})

describe('client du renderer (IPC)', () => {
  it('connexion : affiche le code puis attend la confirmation', async () => {
    const account = accountFromMe(meSchema.parse(me()), 0)
    const api = {
      state: vi.fn(async () => account),
      loginStart: vi.fn(async () => ({ ok: true as const, code: 'K7Q2M9XA', url: `${PANEL}/x`, expiresAt: '2026-10-19T10:10:00.000Z' })),
      loginWait: vi.fn(async () => ({ ok: true as const, account })),
      loginCancel: vi.fn(async () => undefined),
      logout: vi.fn(async () => account),
      application: vi.fn(async () => ({ ok: false as const, reason: 'closed' as const, message: 'fermé' })),
      saveApplication: vi.fn(async () => ({ ok: false as const, reason: 'closed' as const, message: 'fermé' })),
      report: vi.fn(async () => ({ ok: true as const, id: 'r1' }))
    } satisfies VinheimDesktopApi['account']
    const client = new DesktopPlatformApiClient(api)
    const links: string[] = []
    expect((await client.loginWithDiscord(link => links.push(link.code))).ok).toBe(true)
    expect(links).toEqual(['K7Q2M9XA'])
    expect((await client.report({ category: 'bug', text: 'non' })).ok).toBe(false)
    expect(api.report).not.toHaveBeenCalled()
    expect(await client.report({ category: 'bug', text: 'Le pont est cassé' })).toEqual({ ok: true, id: 'r1' })
    expect((await client.getWhitelist())?.status).toBe('under_review')
  })

  it('le mock reste utilisable hors ligne', async () => {
    const mock = new MockPlatformApiClient()
    expect((await mock.restoreSession()).status).toBe('signed-in')
    expect((await mock.logout()).status).toBe('signed-out')
  })
})
