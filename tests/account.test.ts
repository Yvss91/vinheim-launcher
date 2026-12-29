import { describe, expect, it } from 'vitest'
import { AccountService, type TokenStore } from '../src/main/services/AccountService'

// Faux site : repond selon le chemin, compte les appels
function fakeSite(routes: Record<string, (init?: RequestInit) => Response>) {
  const calls: string[] = []
  const http = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push(url.pathname)
    const route = routes[url.pathname]
    return route ? route(init) : new Response('', { status: 404 })
  }) as typeof fetch
  return { http, calls }
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
function memoryStore(token: string | null = null): TokenStore & { token: string | null } {
  const store = { token, read: async () => store.token, write: async (t: string | null) => { store.token = t } }
  return store
}
const ME = { user: { id: '1', name: 'Yassi', avatar: 'https://cdn.discordapp.com/a.png' }, whitelisted: true, character: { name: 'Ragnar', level: 14, clanName: 'Loups' } }

describe('profil du launcher', () => {
  it('sans jeton : rien, sans appel au site', async () => {
    const site = fakeSite({})
    const account = new AccountService({ panelUrl: 'https://site.test', store: memoryStore(), openUrl: async () => undefined, fetch: site.http })
    expect(await account.current()).toEqual({ status: 'none' })
    expect(site.calls).toEqual([])
  })

  it('avec jeton : lit le profil et envoie le jeton', async () => {
    let auth = ''
    const site = fakeSite({ '/api/launcher/me': init => { auth = new Headers(init?.headers).get('authorization') ?? ''; return json(ME) } })
    const account = new AccountService({ panelUrl: 'https://site.test', store: memoryStore('abc.def'), openUrl: async () => undefined, fetch: site.http })
    const state = await account.current()
    expect(auth).toBe('Bearer abc.def')
    expect(state).toEqual({ status: 'linked', profile: { name: 'Yassi', avatar: 'https://cdn.discordapp.com/a.png', whitelisted: true, whitelistOff: false, staff: false, steamLinked: false, application: null, character: { name: 'Ragnar', level: 14, clanName: 'Loups' } } })
    // relu au plus une fois par minute
    await account.current()
    expect(site.calls.length).toBe(1)
  })

  it('jeton refuse (401) : jeton oublie', async () => {
    const store = memoryStore('vieux.jeton')
    const site = fakeSite({ '/api/launcher/me': () => json({ error: 'Jeton invalide' }, 401) })
    const account = new AccountService({ panelUrl: 'https://site.test', store, openUrl: async () => undefined, fetch: site.http })
    expect(await account.current()).toEqual({ status: 'none' })
    expect(store.token).toBeNull()
  })

  it('site injoignable : garde le dernier profil connu', async () => {
    let down = false
    const site = fakeSite({ '/api/launcher/me': () => down ? new Response('', { status: 503 }) : json(ME) })
    const account = new AccountService({ panelUrl: 'https://site.test', store: memoryStore('a.b'), openUrl: async () => undefined, fetch: site.http })
    await account.current()
    down = true
    expect((await account.current(true)).status).toBe('linked')
  })

  it('liaison : ouvre la page, attend la validation, garde le jeton', async () => {
    const store = memoryStore()
    let polls = 0
    const opened: string[] = []
    const site = fakeSite({
      '/api/launcher/link/start': () => json({ code: 'K7Q2M9XA', url: 'https://site.test/launcher/link?code=K7Q2M9XA', expiresAt: '' }),
      '/api/launcher/link/poll': () => (++polls < 3 ? json({ status: 'pending' }) : json({ status: 'ok', token: 'id.secret', user: {} })),
      '/api/launcher/me': () => json(ME)
    })
    const account = new AccountService({ panelUrl: 'https://site.test', store, openUrl: async url => { opened.push(url) }, fetch: site.http, pollMs: 1 })
    expect(await account.link()).toEqual({ status: 'linking' })
    expect(await account.current()).toEqual({ status: 'linking' })
    const done = await account.pendingLink()
    expect(opened).toEqual(['https://site.test/launcher/link?code=K7Q2M9XA'])
    expect(store.token).toBe('id.secret')
    expect(done?.status).toBe('linked')
    expect((await account.current()).status).toBe('linked')
  })

  it('liaison expiree : revient a rien', async () => {
    const site = fakeSite({
      '/api/launcher/link/start': () => json({ code: 'K7Q2M9XA', url: 'https://site.test/launcher/link?code=K7Q2M9XA' }),
      '/api/launcher/link/poll': () => json({ status: 'expired' })
    })
    const account = new AccountService({ panelUrl: 'https://site.test', store: memoryStore(), openUrl: async () => undefined, fetch: site.http, pollMs: 1 })
    await account.link()
    expect(await account.pendingLink()).toEqual({ status: 'none' })
  })

  it('site injoignable au premier demarrage : le dit, pour ne pas retenir le joueur', async () => {
    const down = (async () => { throw new Error('coupe') }) as unknown as typeof fetch
    const linked = new AccountService({ panelUrl: 'https://site.test', store: memoryStore('abc.def'), openUrl: async () => undefined, fetch: down })
    expect(await linked.current()).toEqual({ status: 'none', offline: true })
    const fresh = new AccountService({ panelUrl: 'https://site.test', store: memoryStore(), openUrl: async () => undefined, fetch: down })
    await fresh.link(); await fresh.pendingLink()
    expect(await fresh.current()).toEqual({ status: 'none', offline: true })
  })

  it('appel du site avec le compte : jeton envoye, erreur du site rendue telle quelle, 401 = jeton oublie', async () => {
    const store = memoryStore('abc.def')
    let auth = ''
    const site = fakeSite({
      '/ok': init => { auth = new Headers(init?.headers).get('authorization') ?? ''; return json({ n: 3 }) },
      '/refus': () => json({ error: 'Réussis d’abord le QCM.' }, 400),
      '/perime': () => json({ error: 'Jeton invalide' }, 401)
    })
    const account = new AccountService({ panelUrl: 'https://site.test', store, openUrl: async () => undefined, fetch: site.http })
    expect(await account.authed('/ok', d => (d as { n: number }).n)).toEqual({ ok: true, data: 3 })
    expect(auth).toBe('Bearer abc.def')
    expect(await account.authed('/refus', d => d)).toEqual({ ok: false, error: 'Réussis d’abord le QCM.', status: 400 })
    expect(store.token).toBe('abc.def')
    expect(await account.authed('/perime', d => d)).toMatchObject({ ok: false, status: 401 })
    expect(store.token).toBeNull()
    expect(await account.authed('/ok', d => d)).toMatchObject({ ok: false, status: 401 })
    expect(site.calls.length).toBe(3)
  })

  it('deconnexion : jeton oublie meme si le site ne repond pas', async () => {
    const store = memoryStore('abc.def')
    const account = new AccountService({ panelUrl: 'https://site.test', store, openUrl: async () => undefined, fetch: (async () => { throw new Error('coupe') }) as unknown as typeof fetch })
    expect(await account.logout()).toEqual({ status: 'none' })
    expect(store.token).toBeNull()
  })
})
