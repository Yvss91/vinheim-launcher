import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AccountState, MapState } from '../src/shared/contracts'
import { playAction } from '../src/shared/action'
import { emptyMapRecord, formatBytes, mapStatus, parseMapManifest, planMapDownload, safeRelativePath } from '../src/shared/map'
import { MapService } from '../src/main/services/MapService'

vi.mock('electron', () => ({ shell: {} }))
const { parseInstallDir } = await import('../src/main/services/GameLauncherService')

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')

describe('manifeste de la map', () => {
  it('refuse les chemins hors de Assets/', () => {
    expect(safeRelativePath('Assets/vinheim/Map.umap')).toBe('Assets/vinheim/Map.umap')
    expect(safeRelativePath('Assets\\vinheim\\a.pak')).toBe('Assets/vinheim/a.pak')
    expect(safeRelativePath('../Assets/x')).toBeNull()
    expect(safeRelativePath('Assets/../../Windows/x')).toBeNull()
    expect(safeRelativePath('C:/Windows/x')).toBeNull()
    expect(safeRelativePath('/Assets/x')).toBeNull()
    expect(safeRelativePath('Packages/x.lua')).toBeNull()
    expect(safeRelativePath('Assets')).toBeNull()
  })

  it('normalise les URL et rejette un manifeste piege', () => {
    const ok = parseMapManifest({ version: '1.0', name: 'VinlandHiver', baseUrl: 'https://cdn.vinheim.fr/map/', files: [{ path: 'Assets/v/a b.pak', size: 3, sha256: sha('abc') }] })
    expect(ok.ok && ok.manifest.files[0]?.url).toBe('https://cdn.vinheim.fr/map/Assets/v/a%20b.pak')
    expect(parseMapManifest({ version: '1.0', files: [{ path: '../evil.exe', size: 1, sha256: sha('a'), url: 'https://x/y' }] }).ok).toBe(false)
    expect(parseMapManifest({ version: '1.0', files: [{ path: 'Assets/a', size: 1, sha256: sha('a') }] }).ok).toBe(false)
    expect(parseMapManifest({ version: '1.0', files: [{ path: 'Assets/a', size: 1, sha256: 'pas-un-hash', url: 'https://x/y' }] }).ok).toBe(false)
    expect(parseMapManifest({ files: [] }).ok).toBe(false)
  })

  it('ne retelecharge que ce qui manque ou a change', () => {
    const parsed = parseMapManifest({ version: '2', files: [
      { path: 'Assets/v/a', size: 3, sha256: sha('abc'), url: 'https://x/a' },
      { path: 'Assets/v/b', size: 3, sha256: sha('def'), url: 'https://x/b' },
      { path: 'Assets/v/c', size: 3, sha256: sha('ghi'), url: 'https://x/c' }] })
    if (!parsed.ok) throw new Error(parsed.message)
    const local = { version: '1', files: { 'Assets/v/a': { size: 3, sha256: sha('abc') }, 'Assets/v/b': { size: 3, sha256: sha('old') }, 'Assets/v/c': { size: 3, sha256: sha('ghi') } } }
    const plan = planMapDownload(parsed.manifest, local, file => file === 'Assets/v/c' ? null : 3)
    expect(plan.files.map(f => f.path)).toEqual(['Assets/v/b', 'Assets/v/c'])
    expect(plan.bytes).toBe(6)
    expect(mapStatus(local, plan)).toBe('outdated')
    expect(mapStatus(emptyMapRecord(), plan)).toBe('missing')
    expect(mapStatus(local, { files: [] })).toBe('ready')
    expect(formatBytes(4.2 * 1024 ** 3)).toBe('4,2 Go')
  })

  it('lit installdir dans appmanifest', () => {
    expect(parseInstallDir('"AppState"\n{\n\t"appid"\t\t"1841660"\n\t"installdir"\t\t"nanos world"\n}')).toBe('nanos world')
    expect(parseInstallDir('"installdir" "..\\\\evil"')).toBeNull()
    expect(parseInstallDir('')).toBeNull()
  })
})

describe('MapService (vrai telechargement sur un serveur local)', () => {
  let server: Server
  let base = ''
  let dir = ''
  const files: Record<string, string> = { '/a.pak': 'contenu A', '/b.pak': 'contenu B', '/bad.pak': 'pas le bon contenu' }
  let manifest: unknown = null
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'vinheim-map-'))
    await mkdir(path.join(dir, 'game'))
    server = createServer((req, res) => {
      if (req.url === '/manifest.json') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(manifest)); return }
      const body = files[req.url ?? '']
      if (body === undefined) { res.statusCode = 404; res.end(); return }
      res.end(body)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  })
  afterAll(async () => { server.close(); await rm(dir, { recursive: true, force: true }) })

  // Le schema exige https : le test sert en http et passe les URL deja resolues par un faux fetch
  const service = (states: MapState[]): MapService => new MapService({ manifestUrl: `${base}/manifest.json`, gameFolder: () => path.join(dir, 'game'), stateFile: path.join(dir, 'map-state.json'), emit: state => states.push(state), log: () => undefined })
  const realFetch = globalThis.fetch
  beforeAll(() => { globalThis.fetch = ((url: string, init?: RequestInit) => realFetch(String(url).replace('https://cdn.test', base), init)) as typeof fetch })
  afterAll(() => { globalThis.fetch = realFetch })

  it('telecharge, verifie le sha256, puis passe a ready ; une nouvelle version ne reprend que le fichier change', async () => {
    manifest = { version: '1', name: 'VinlandHiver', files: [
      { path: 'Assets/vinheim/a.pak', size: files['/a.pak']!.length, sha256: sha(files['/a.pak']!), url: 'https://cdn.test/a.pak' },
      { path: 'Assets/vinheim/b.pak', size: files['/b.pak']!.length, sha256: sha(files['/b.pak']!), url: 'https://cdn.test/b.pak' }] }
    const states: MapState[] = []
    const map = service(states)
    expect((await map.check()).status).toBe('missing')
    expect((await map.download()).status).toBe('ready')
    expect(await readFile(path.join(dir, 'game', 'Assets', 'vinheim', 'a.pak'), 'utf8')).toBe('contenu A')
    expect(states.some(s => s.status === 'downloading')).toBe(true)

    files['/b.pak'] = 'contenu B v2'
    manifest = { version: '2', name: 'VinlandHiver', files: [
      { path: 'Assets/vinheim/a.pak', size: files['/a.pak']!.length, sha256: sha(files['/a.pak']!), url: 'https://cdn.test/a.pak' },
      { path: 'Assets/vinheim/b.pak', size: files['/b.pak']!.length, sha256: sha(files['/b.pak']!), url: 'https://cdn.test/b.pak' }] }
    const check = await map.check()
    expect(check.status).toBe('outdated')
    expect(check.status === 'outdated' && check.files).toBe(1)
    expect((await map.download()).status).toBe('ready')
    expect(await readFile(path.join(dir, 'game', 'Assets', 'vinheim', 'b.pak'), 'utf8')).toBe('contenu B v2')
  })

  it('refuse un fichier corrompu et ne le garde pas', async () => {
    manifest = { version: '3', name: 'VinlandHiver', files: [{ path: 'Assets/vinheim/bad.pak', size: files['/bad.pak']!.length, sha256: sha('autre chose!!!!!!!'), url: 'https://cdn.test/bad.pak' }] }
    const map = service([])
    await map.check()
    expect((await map.download()).status).toBe('error')
    await expect(readFile(path.join(dir, 'game', 'Assets', 'vinheim', 'bad.pak'))).rejects.toThrow()
    await expect(readFile(path.join(dir, 'game', 'Assets', 'vinheim', 'bad.pak.part'))).rejects.toThrow()
  })

  it('sans manifeste configure : disabled', async () => {
    const map = new MapService({ manifestUrl: '', gameFolder: () => dir, stateFile: path.join(dir, 'x.json'), emit: () => undefined, log: () => undefined })
    expect((await map.check()).status).toBe('disabled')
  })
})

describe('bouton unique de la colonne', () => {
  const account = (over: Partial<AccountState> = {}): AccountState => ({ status: 'signed-in', message: '', session: { userId: '1', displayName: 'a', roles: ['player'], permissions: ['launcher.use'], accessTokenExpiresAt: '' }, whitelist: null, whitelisted: true, whitelistEnabled: { dev: false, main: true }, steamId: null, ban: null, staffLevel: 0, staffLabel: '', remembered: true, ...over })
  const game = { steamFound: true, installed: true, appId: '1', libraryPath: 'D:' }
  const ready: MapState = { status: 'ready', version: '1', name: 'V', folder: 'D:' }
  const status = { online: true, players: 1, maxPlayers: 64, latency: 20 }
  const act = (over: Partial<Parameters<typeof playAction>[0]>) => playAction({ account: account(), game, map: ready, status, choice: 'main', ...over })

  it('suit l’ordre : jeu, map, whitelist, jouer', () => {
    expect(act({ game: { steamFound: true, installed: false } }).id).toBe('install-game')
    expect(act({ map: { status: 'missing', version: '1', name: 'V', installed: null, downloadBytes: 10, files: 1, folder: 'D:' } }).label).toBe('Télécharger la map')
    expect(act({ map: { status: 'outdated', version: '2', name: 'V', installed: '1', downloadBytes: 10, files: 1, folder: 'D:' } }).label).toBe('Mettre à jour')
    const dl = act({ map: { status: 'downloading', version: '2', name: 'V', doneBytes: 43, totalBytes: 100, bytesPerSecond: 10, folder: 'D:' } })
    expect(dl.tone).toBe('progress'); expect(dl.percent).toBe(43); expect(dl.id).toBe('map-pause')
    expect(act({ map: { status: 'error', message: 'x', folder: null } }).id).toBe('map-retry')
    expect(act({}).id).toBe('play')
    expect(act({ map: { status: 'disabled' } }).id).toBe('play')
  })

  it('whitelist : attente, refus, depot ; staff et serveur sans whitelist passent', () => {
    const pending = account({ whitelisted: false, whitelist: { id: 'w', userId: '1', discordId: '1', status: 'under_review', updatedAt: '' } })
    expect(act({ account: pending }).label).toBe('En attente du conseil')
    expect(act({ account: pending }).tone).toBe('wait')
    expect(act({ account: account({ whitelisted: false }) }).id).toBe('apply')
    expect(act({ account: account({ whitelisted: false, whitelist: { id: 'w', userId: '1', discordId: '1', status: 'rejected', updatedAt: '' } }) }).label).toBe('Candidature refusée')
    expect(act({ account: { ...pending, staffLevel: 10 } }).id).toBe('play')
    expect(act({ account: pending, choice: 'dev' }).id).toBe('play')
    expect(act({ account: account({ ban: { reason: 'triche', expiresAt: null } }) }).tone).toBe('wait')
  })
})
