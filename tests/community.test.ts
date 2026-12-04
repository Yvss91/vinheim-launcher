import { createServer, type Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const userData = await mkdtemp(path.join(tmpdir(), 'vinheim-community-'))
vi.mock('electron', () => ({ app: { getPath: () => userData } }))

const { CommunityService } = await import('../src/main/services/CommunityService')

// Panel local : repond `failures` fois 503 avant le vrai flux
describe('flux du panel : secours du statut du serveur', () => {
  let server: Server
  let failures = 0
  let calls = 0
  const payload = { gameStatus: [{ id: 'main', name: 'Vinheim', online: true, players: 4, maxPlayers: 64 }] }

  beforeAll(async () => {
    server = createServer((_req, res) => {
      calls++
      if (failures > 0) { failures--; res.statusCode = 503; res.end(); return }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(payload))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    process.env.VINHEIM_PANEL_URL = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  })
  afterAll(async () => { server.closeAllConnections(); server.close(); await rm(userData, { recursive: true, force: true }) })

  it('un 503 passager est retente tout de suite : reponse en direct, pas le cache', async () => {
    failures = 1; calls = 0
    const feed = await new CommunityService().feed()
    expect(feed.source).toBe('live')
    expect(calls).toBe(2)
  })

  it('recentLive : donnees fraiches du panel seulement, jamais au-dela de l age demande', async () => {
    failures = 0
    const community = new CommunityService()
    expect(community.recentLive(90_000)).toBeNull()
    await community.feed()
    expect(community.recentLive(90_000)?.gameStatus[0]?.online).toBe(true)
    expect(community.recentLive(90_000, Date.now() + 120_000)).toBeNull()
  })

  it('panel en panne apres une reponse : les donnees fraiches restent utilisables, le cache disque sert le reste', async () => {
    const community = new CommunityService()
    await community.feed()
    failures = 10
    const feed = await community.feed(true)
    expect(feed.source).toBe('cache')
    expect(community.recentLive(90_000)?.gameStatus[0]?.players).toBe(4)
    failures = 0
  })
})
