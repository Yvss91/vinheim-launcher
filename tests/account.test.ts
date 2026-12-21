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
    expect(state).toEqual({ status: 'linked', profile: { name: 'Yassi', avatar: 'https://cdn.discordapp.com/a.png', whitelisted: true, character: { name: 'Ragnar', level: 14, clanName: 'Loups' } } })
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
})
