import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { MapState } from '../src/shared/contracts'
import { MapService } from '../src/main/services/MapService'

// Garde-fous du telechargement de la map, contre un vrai serveur HTTP local qui sait servir par morceaux,
// couper la connexion, se figer, envoyer un fichier abime ou ignorer la reprise (Range).
const sha = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')
const big = (seed: string, size: number): Buffer => Buffer.alloc(size, seed)

type Behaviour = { chunk: number; delayMs: number; cutAfter?: number; corruptOnce?: boolean; ignoreRange?: boolean; hangOnce?: boolean; slowDown?: number; statuses?: number[]; dead?: string; down?: boolean; cuts?: number; maxPerWindow?: number }

describe('telechargement blinde de la map', () => {
  let server: Server
  let base = ''
  let dir = ''
  const files = new Map<string, Buffer>()
  let manifest: unknown = null
  let behaviour: Behaviour = { chunk: 64 * 1024, delayMs: 0 }
  const requests: Array<{ url: string; range: string | undefined; at: number; agent: string | undefined; status?: number }> = []
  let served = 0
  // manifeste : nombre de reponses 503 a renvoyer avant la vraie (R2 qui hoquette)
  let manifestFailures = 0

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.url === '/manifest.json' && manifestFailures > 0) { manifestFailures--; res.statusCode = 503; res.end(); return }
    if (req.url === '/manifest.json' && manifest === null) { res.statusCode = 404; res.end(); return }
    if (req.url === '/manifest.json') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(manifest)); return }
    const body = files.get(req.url ?? '')
    if (!body) { res.statusCode = 404; res.end(); return }
    const entry: (typeof requests)[number] = { url: req.url ?? '', range: req.headers.range, at: Date.now(), agent: req.headers['user-agent'] }
    requests.push(entry)
    if (behaviour.down) { req.socket.destroy(); return }
    if (behaviour.dead && req.url?.endsWith(behaviour.dead)) { res.statusCode = 500; res.end(); return }
    const forced = behaviour.statuses?.shift()
    if (forced) { res.writeHead(forced); res.end('erreur'); return }
    // limite a la Cloudflare : au plus maxPerWindow requetes servies par seconde glissante, sinon 429 + Retry-After: 1
    if (behaviour.maxPerWindow !== undefined) {
      if (requests.filter(r => r.status === 200 && entry.at - r.at < 1000).length >= behaviour.maxPerWindow) { entry.status = 429; res.writeHead(429, { 'retry-after': '1' }); res.end('error code: 1015'); return }
      entry.status = 200
    }
    if (behaviour.cuts && behaviour.cutAfter === undefined) { behaviour.cuts--; behaviour.cutAfter = 128 * 1024 }
    if (behaviour.slowDown) { behaviour.slowDown--; res.writeHead(429, { 'retry-after': '0' }); res.end('error code: 1015'); return }
    if (behaviour.hangOnce) { behaviour.hangOnce = false; res.writeHead(200, { 'content-length': body.length }); res.flushHeaders(); return }
    let start = 0
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
    if (range && !behaviour.ignoreRange) {
      start = Number(range[1])
      res.writeHead(206, { 'content-length': body.length - start, 'content-range': `bytes ${start}-${body.length - 1}/${body.length}` })
    } else res.writeHead(200, { 'content-length': body.length })
    let data = body.subarray(start)
    if (behaviour.corruptOnce) { behaviour.corruptOnce = false; data = Buffer.from(data); data[data.length - 1] = (data[data.length - 1] ?? 0) ^ 0xff }
    let sent = 0
    for (let i = 0; i < data.length; i += behaviour.chunk) {
      if (res.destroyed) return
      if (behaviour.cutAfter !== undefined && sent >= behaviour.cutAfter) { behaviour.cutAfter = undefined; res.destroy(); return }
      const piece = data.subarray(i, i + behaviour.chunk)
      res.write(piece); sent += piece.length; served += piece.length
      if (behaviour.delayMs) await new Promise(resolve => setTimeout(resolve, behaviour.delayMs))
    }
    res.end()
  }

  beforeAll(async () => {
    server = createServer((req, res) => { void handle(req, res) })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  })
  afterAll(() => { server.closeAllConnections(); server.close() })
  afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }) })

  const setup = async (): Promise<void> => {
    dir = await mkdtemp(path.join(tmpdir(), 'vinheim-dl-'))
    await mkdir(path.join(dir, 'game'))
    requests.length = 0; served = 0; manifestFailures = 0
    behaviour = { chunk: 64 * 1024, delayMs: 0 }
  }
  const publish = (version: string, entries: Record<string, Buffer>): void => {
    for (const [name, data] of Object.entries(entries)) files.set(`/${version}/${name}`, data)
    manifest = { version, name: 'VinlandHiver', files: Object.entries(entries).map(([name, data]) => ({ path: `Assets/vinheim/${name}`, size: data.length, sha256: sha(data), url: `${base}/${version}/${name}` })) }
  }
  const service = (states: MapState[] = [], over: Partial<ConstructorParameters<typeof MapService>[0]> = {}): MapService => new MapService({
    manifestUrl: `${base}/manifest.json`, gameFolder: () => path.join(dir, 'game'), stateFile: path.join(dir, 'map-state.json'),
    emit: state => states.push(state), log: () => undefined,
    retry: { attempts: 5, baseDelayMs: 20, maxDelayMs: 50, stallMs: 300, corruptAttempts: 3 }, freeSpace: async () => null, ...over
  })
  const installed = (name: string): string => path.join(dir, 'game', 'Server', 'Assets', 'vinheim', name)
  const staged = (name: string): string => path.join(dir, 'game', 'Server', '.vinheim-maj', 'Assets', 'vinheim', `${name}.part`)
  const until = async (test: () => boolean, ms = 3000): Promise<void> => {
    const end = Date.now() + ms
    while (!test()) { if (Date.now() > end) throw new Error('delai depasse'); await new Promise(resolve => setTimeout(resolve, 5)) }
  }

  it('pause puis reprise : repart du meme octet (Range), sans retelecharger le debut', async () => {
    await setup()
    const data = big('a', 2 * 1024 * 1024)
    publish('1', { 'a.pak': data })
    behaviour = { chunk: 32 * 1024, delayMs: 5 }
    const states: MapState[] = []
    const map = service(states)
    await map.check()
    const first = map.download()
    await until(() => states.some(s => s.status === 'downloading' && s.doneBytes > 300 * 1024))
    map.pause()
    expect((await first).status).toBe('paused')
    expect(existsSync(staged('a.pak'))).toBe(true)
    expect(existsSync(installed('a.pak'))).toBe(false)
    behaviour = { chunk: 256 * 1024, delayMs: 0 }
    expect((await map.download()).status).toBe('ready')
    expect(sha(await readFile(installed('a.pak')))).toBe(sha(data))
    // la reprise demande la suite a partir de ce qui etait deja recu (au moins les 300 Ko d'avant la pause)
    const resumedAt = Number(/^bytes=(\d+)-$/.exec(requests.at(-1)?.range ?? '')?.[1] ?? -1)
    expect(resumedAt).toBeGreaterThanOrEqual(300 * 1024)
    expect(served).toBeGreaterThan(0)
  })

  it('beaucoup de petits fichiers : plusieurs a la fois (debit), pause et reprise sans rien perdre', async () => {
    await setup()
    const entries: Record<string, Buffer> = {}
    for (let i = 0; i < 60; i++) entries[`dossier/p${i}.uasset`] = big(String.fromCharCode(97 + (i % 26)), 3000 + i)
    publish('1', entries)
    behaviour = { chunk: 1024, delayMs: 15 }
    let open = 0, peak = 0
    const counting = server.listeners('request')[0] as (req: IncomingMessage, res: ServerResponse) => void
    server.removeAllListeners('request')
    server.on('request', (req: IncomingMessage, res: ServerResponse) => {
      if (req.url !== '/manifest.json') { open++; peak = Math.max(peak, open); res.once('close', () => { open-- }) }
      counting(req, res)
    })
    try {
      const states: MapState[] = []
      const map = service(states)
      await map.check()
      const first = map.download()
      await until(() => requests.length >= 20)
      map.pause()
      expect((await first).status).toBe('paused')
      expect(peak).toBeGreaterThan(1)
      behaviour = { chunk: 64 * 1024, delayMs: 0 }
      expect((await map.download()).status).toBe('ready')
      for (const [name, data] of Object.entries(entries)) expect(sha(await readFile(installed(name)))).toBe(sha(data))
    } finally {
      server.removeAllListeners('request')
      server.on('request', counting)
    }
  })

  it('serveur qui demande de ralentir (429, limite Cloudflare) : attend et reprend, sans abandonner ni garder la page d erreur', async () => {
    await setup()
    const data = big('z', 200_000)
    publish('1', { 'z.pak': data })
    behaviour = { chunk: 64 * 1024, delayMs: 0, slowDown: 12 }
    const map = service([], { retry: { attempts: 2, baseDelayMs: 5, maxDelayMs: 20, stallMs: 300, corruptAttempts: 3 } })
    await map.check()
    expect((await map.download()).status).toBe('ready')
    expect(sha(await readFile(installed('z.pak')))).toBe(sha(data))
  })

  it('reprise apres redemarrage du launcher (nouvelle instance) au meme octet', async () => {
    await setup()
    const data = big('b', 1024 * 1024)
    publish('1', { 'b.pak': data })
    // assez lent pour que l'etat (emis par intervalles) montre le milieu du fichier, aussi hors de Windows
    behaviour = { chunk: 32 * 1024, delayMs: 20 }
    const states: MapState[] = []
    const before = service(states)
    await before.check()
    const run = before.download()
    await until(() => states.some(s => s.status === 'downloading' && s.doneBytes > 200 * 1024))
    before.pause(); await run
    behaviour = { chunk: 256 * 1024, delayMs: 0 }
    const after = service()
    const check = await after.check()
    expect(check.status).toBe('missing')
    expect((await after.download()).status).toBe('ready')
    expect(sha(await readFile(installed('b.pak')))).toBe(sha(data))
    expect(requests.at(-1)?.range).toBeDefined()
  })

  it('coupure reseau en plein fichier : nouvel essai automatique qui reprend ou il en etait', async () => {
    await setup()
    const data = big('c', 1024 * 1024)
    publish('1', { 'c.pak': data })
    behaviour = { chunk: 64 * 1024, delayMs: 10, cutAfter: 400 * 1024 }
    const states: MapState[] = []
    expect((await service(states).download()).status).toBe('ready')
    expect(sha(await readFile(installed('c.pak')))).toBe(sha(data))
    expect(requests.length).toBe(2)
    expect(requests[1]?.range).toMatch(/^bytes=\d+-$/)
    expect(states.some(s => s.status === 'downloading' && (s.retryInSeconds ?? 0) > 0)).toBe(true)
  })

  it('serveur qui ignore la reprise : retelecharge le fichier entier, toujours juste', async () => {
    await setup()
    const data = big('d', 512 * 1024)
    publish('1', { 'd.pak': data })
    behaviour = { chunk: 64 * 1024, delayMs: 0, cutAfter: 200 * 1024, ignoreRange: true }
    const states: MapState[] = []
    expect((await service(states).download()).status).toBe('ready')
    expect(sha(await readFile(installed('d.pak')))).toBe(sha(data))
    const last = states.filter(s => s.status === 'downloading').at(-1)
    expect(last?.status === 'downloading' && last.doneBytes).toBeLessThanOrEqual(data.length)
  })

  it('fichier abime : detecte par le sha256, efface et retelecharge tout seul', async () => {
    await setup()
    const data = big('e', 300 * 1024)
    publish('1', { 'e.pak': data })
    behaviour = { chunk: 64 * 1024, delayMs: 0, corruptOnce: true }
    expect((await service().download()).status).toBe('ready')
    expect(sha(await readFile(installed('e.pak')))).toBe(sha(data))
    expect(requests.length).toBe(2)
  })

  it('connexion figee (plus aucun octet) : abandon de l essai et reprise automatique', async () => {
    await setup()
    const data = big('f', 200 * 1024)
    publish('1', { 'f.pak': data })
    behaviour = { chunk: 64 * 1024, delayMs: 0, hangOnce: true }
    expect((await service().download()).status).toBe('ready')
    expect(sha(await readFile(installed('f.pak')))).toBe(sha(data))
  })

  it('l ancienne carte reste en place et jouable jusqu a ce que la nouvelle soit complete et verifiee', async () => {
    await setup()
    const v1 = big('1', 256 * 1024)
    publish('1', { 'carte.pak': v1, 'fixe.pak': big('x', 1000) })
    const map = service()
    expect((await map.download()).status).toBe('ready')
    const v2 = big('2', 2 * 1024 * 1024)
    publish('2', { 'carte.pak': v2, 'fixe.pak': big('x', 1000) })
    behaviour = { chunk: 32 * 1024, delayMs: 5 }
    const states: MapState[] = []
    const next = service(states)
    const check = await next.check()
    expect(check.status === 'outdated' && check.files).toBe(1)
    const run = next.download()
    await until(() => states.some(s => s.status === 'downloading' && s.doneBytes > 300 * 1024))
    next.pause(); await run
    // en pleine mise a jour : toujours l'ancienne carte, intacte
    expect(sha(await readFile(installed('carte.pak')))).toBe(sha(v1))
    behaviour = { chunk: 256 * 1024, delayMs: 0 }
    expect((await next.download()).status).toBe('ready')
    expect(states.some(s => s.status === 'verifying')).toBe(true)
    expect(sha(await readFile(installed('carte.pak')))).toBe(sha(v2))
    expect(existsSync(path.join(dir, 'game', 'Server', '.vinheim-maj'))).toBe(false)
  })

  it('disque plein : refuse de commencer et dit combien liberer', async () => {
    await setup()
    publish('1', { 'g.pak': big('g', 1024) })
    const state = await service([], { freeSpace: async () => 0 }).download()
    expect(state.status).toBe('error')
    expect(state.status === 'error' && state.reason).toBe('disk')
    expect(state.status === 'error' && (state.needBytes ?? 0) > 1024).toBe(true)
  })

  it('aucune carte publiee (manifeste 404, bucket vide) : telechargement desactive, JOUER reste possible', async () => {
    await setup()
    manifest = null
    const state = await service().check()
    expect(state.status).toBe('disabled')
  })

  it('manifeste qui hoquette (503 passager) : nouvel essai tout seul, pas de « Connexion coupee » au demarrage', async () => {
    await setup()
    publish('1', { 'm.pak': big('m', 1024) })
    manifestFailures = 2
    expect((await service().check()).status).toBe('missing')
    expect(manifestFailures).toBe(0)
  })

  it('manifeste toujours en panne : abandon apres 3 essais avec la cause « serveur de la carte »', async () => {
    await setup()
    publish('1', { 'm.pak': big('m', 1024) })
    manifestFailures = 3
    const state = await service().check()
    expect(state.status === 'error' && state.reason).toBe('manifest')
  })

  it('serveur injoignable plusieurs fois de suite : abandon propre avec la cause reseau', async () => {
    await setup()
    manifest = { version: '1', name: 'V', files: [{ path: 'Assets/vinheim/h.pak', size: 10, sha256: sha('0123456789'), url: 'http://127.0.0.1:1/h.pak' }] }
    const state = await service().download()
    expect(state.status === 'error' && state.reason).toBe('network')
  })

  it('fichier modifie apres installation (antivirus, copie a la main) : redemande le telechargement', async () => {
    await setup()
    const data = big('i', 4096)
    publish('1', { 'i.pak': data })
    const map = service()
    expect((await map.download()).status).toBe('ready')
    expect((await map.check()).status).toBe('ready')
    await writeFile(installed('i.pak'), big('z', 4096))
    const later = new Date(Date.now() + 60_000)
    await utimes(installed('i.pak'), later, later)
    expect((await map.check()).status).toBe('outdated')
    expect((await map.download()).status).toBe('ready')
    expect(sha(await readFile(installed('i.pak')))).toBe(sha(data))
  })

  it('fichier juste « touche » (date changee, contenu intact) : re-hashe, garde, rien a retelecharger', async () => {
    await setup()
    const data = big('j', 8192)
    publish('1', { 'j.pak': data })
    const map = service()
    expect((await map.download()).status).toBe('ready')
    const before = requests.length
    const later = new Date(Date.now() + 120_000)
    await utimes(installed('j.pak'), later, later)
    expect((await map.check()).status).toBe('ready')
    expect((await map.check()).status).toBe('ready')
    expect(requests.length).toBe(before)
  })

  it('verification complete a la demande : trouve un fichier abime meme a taille et date identiques, puis repare', async () => {
    await setup()
    const a = big('k', 64 * 1024)
    const b = big('l', 32 * 1024)
    publish('1', { 'k.pak': a, 'l.pak': b })
    const states: MapState[] = []
    const map = service(states)
    expect((await map.download()).status).toBe('ready')
    // corruption sournoise : meme taille, date remise a l'identique -> le controle rapide ne peut pas la voir
    const { stat } = await import('node:fs/promises')
    const s = await stat(installed('k.pak'))
    const bad = Buffer.from(a); bad[100] = (bad[100] ?? 0) ^ 0xff
    await writeFile(installed('k.pak'), bad)
    await utimes(installed('k.pak'), s.atime, s.mtime)
    expect((await map.check()).status).toBe('ready')
    const verified = await map.verify()
    expect(states.some(x => x.status === 'scanning' && x.totalBytes === a.length + b.length)).toBe(true)
    expect(verified.status).toBe('outdated')
    expect(verified.status === 'outdated' && verified.files).toBe(1)
    expect((await map.download()).status).toBe('ready')
    expect(sha(await readFile(installed('k.pak')))).toBe(sha(a))
    expect((await map.verify()).status).toBe('ready')
  })

  it('fichier supprime a la main : detecte et retelecharge', async () => {
    await setup()
    const data = big('m', 4096)
    publish('1', { 'm.pak': data })
    const map = service()
    expect((await map.download()).status).toBe('ready')
    await rm(installed('m.pak'))
    expect((await map.check()).status).toBe('outdated')
    expect((await map.download()).status).toBe('ready')
    expect(sha(await readFile(installed('m.pak')))).toBe(sha(data))
  })

  it('429 avec Retry-After : personne ne redemande avant le delai, et les connexions ne repartent pas toutes ensemble', async () => {
    await setup()
    const entries: Record<string, Buffer> = {}
    for (let i = 0; i < 60; i++) entries[`r${i}.uasset`] = big(String.fromCharCode(97 + (i % 26)), 500 + i)
    publish('1', entries)
    behaviour = { chunk: 64 * 1024, delayMs: 0, maxPerWindow: 25 }
    const states: MapState[] = []
    expect((await service(states, { requestsPerSecond: 100 }).download()).status).toBe('ready')
    const refused = requests.filter(r => r.status === 429)
    expect(refused.length).toBeGreaterThan(0)
    // vague de refus : au plus les requetes deja en route, puis silence pendant Retry-After (1 s)
    const first = refused[0]!.at
    expect(requests.filter(r => r.at > first + 150 && r.at < first + 950)).toEqual([])
    expect(refused.length).toBeLessThan(15)
    // attente annoncee comme « serveur occupe », jamais comme une coupure de connexion
    expect(states.some(s => s.status === 'error')).toBe(false)
    expect(states.some(s => s.status === 'downloading' && s.retryReason === 'network')).toBe(false)
    for (const [name, data] of Object.entries(entries)) expect(sha(await readFile(installed(name)))).toBe(sha(data))
  }, 20_000)

  it('cadence sous la limite du serveur : aucun refus', async () => {
    await setup()
    const entries: Record<string, Buffer> = {}
    for (let i = 0; i < 60; i++) entries[`q${i}.uasset`] = big('q', 500 + i)
    publish('1', entries)
    behaviour = { chunk: 64 * 1024, delayMs: 0, maxPerWindow: 60 }
    expect((await service([], { requestsPerSecond: 40 }).download()).status).toBe('ready')
    expect(requests.filter(r => r.status === 429)).toEqual([])
    expect(requests.length).toBe(60)
  }, 20_000)

  it('403, 500, 502, 503 passagers : nouveaux essais, carte installee', async () => {
    await setup()
    const data = big('s', 5000)
    publish('1', { 's.pak': data })
    behaviour = { chunk: 64 * 1024, delayMs: 0, statuses: [403, 500, 502, 503] }
    expect((await service().download()).status).toBe('ready')
    expect(requests.length).toBe(5)
    expect(sha(await readFile(installed('s.pak')))).toBe(sha(data))
  })

  it('gros fichier coupe plus souvent que le nombre d essais : chaque reprise avance, jamais d abandon', async () => {
    await setup()
    const data = big('t', 2 * 1024 * 1024)
    publish('1', { 't.pak': data })
    behaviour = { chunk: 64 * 1024, delayMs: 2, cuts: 8 }
    expect((await service([], { retry: { attempts: 2, baseDelayMs: 5, maxDelayMs: 10, stallMs: 500, corruptAttempts: 3 } }).download()).status).toBe('ready')
    expect(requests.length).toBeGreaterThan(5)
    const starts = requests.slice(1).map(r => Number(/^bytes=(\d+)-$/.exec(r.range ?? '')?.[1] ?? -1))
    expect(starts).toEqual([...starts].sort((a, b) => a - b))
    expect(starts[0]).toBeGreaterThan(0)
    expect(sha(await readFile(installed('t.pak')))).toBe(sha(data))
  })

  it('un fichier en panne sur le serveur : les autres arrivent quand meme, seul lui est redemande ensuite', async () => {
    await setup()
    const entries: Record<string, Buffer> = { 'mort.pak': big('u', 90_000) }
    for (let i = 0; i < 40; i++) entries[`v${i}.uasset`] = big('v', 1000 + i)
    publish('1', entries)
    behaviour = { chunk: 64 * 1024, delayMs: 1, dead: 'mort.pak' }
    const map = service()
    const state = await map.download()
    expect(state.status === 'error' && state.reason).toBe('manifest')
    expect(new Set(requests.map(r => r.url)).size).toBe(41)
    requests.length = 0
    behaviour = { chunk: 64 * 1024, delayMs: 0 }
    expect((await map.download()).status).toBe('ready')
    expect(requests.map(r => r.url)).toEqual(['/1/mort.pak'])
  })

  it('internet coupe pour de bon : abandon rapide avec la cause reseau, sans passer sur chaque fichier', async () => {
    await setup()
    const entries: Record<string, Buffer> = {}
    for (let i = 0; i < 300; i++) entries[`w${i}.uasset`] = big('w', 1000 + i)
    publish('1', entries)
    behaviour = { chunk: 64 * 1024, delayMs: 0, down: true }
    const states: MapState[] = []
    const state = await service(states, { requestsPerSecond: 5000 }).download()
    expect(state.status === 'error' && state.reason).toBe('network')
    // Seuls les fichiers deja en cours (64 au plus) sont essayes, jamais toute la liste
    expect(new Set(requests.map(r => r.url)).size).toBeLessThanOrEqual(64)
    expect(states.some(s => s.status === 'downloading' && s.retryReason === 'network')).toBe(true)
  })

  it('les petits fichiers arrivent pendant les gros, pas tous a la fin ; pourcentage et temps restant comptent les fichiers', async () => {
    await setup()
    const entries: Record<string, Buffer> = {}
    for (let i = 0; i < 8; i++) entries[`gros${i}.pak`] = big(String(i), 8 * 1024 * 1024)
    for (let i = 0; i < 200; i++) entries[`petit${i}.uasset`] = big('p', 500 + i)
    publish('1', entries)
    behaviour = { chunk: 256 * 1024, delayMs: 10 }
    const states: MapState[] = []
    expect((await service(states, { requestsPerSecond: 5000 }).download()).status).toBe('ready')
    // au plus 6 gros a la fois au depart (48 Mo en cours), et des petits demandes avant le dernier gros
    const order = requests.map(r => r.url)
    const lastBig = order.reduce((last, url, i) => url.includes('gros') ? i : last, -1)
    expect(order.slice(0, lastBig).filter(url => url.includes('petit')).length).toBeGreaterThan(50)
    const percents = states.flatMap(s => s.status === 'downloading' ? [s.percent ?? -1] : [])
    expect(percents).toEqual([...percents].sort((a, b) => a - b))
    expect(percents.at(-1)).toBeGreaterThan(percents[0]!)
    const first = states.find(s => s.status === 'downloading')
    expect(first?.status === 'downloading' && first.filesLeft).toBe(208)
    const swap = states.filter(s => s.status === 'verifying')
    expect(swap[0]).toMatchObject({ doneFiles: 0, totalFiles: 208 })
  })

  it('User-Agent explicite sur chaque fichier', async () => {
    await setup()
    publish('1', { 'x.pak': big('x', 100) })
    expect((await service([], { userAgent: 'VinheimLauncher/9.9' }).download()).status).toBe('ready')
    expect(requests.map(r => r.agent)).toEqual(['VinheimLauncher/9.9'])
  })
})
