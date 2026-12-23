import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MapState } from '../src/shared/contracts'
import { emptyMapRecord, formatBytes, formatProgress, mapStatus, parseMapManifest, planMapDownload, safeRelativePath } from '../src/shared/map'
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

  it('BUG-48 : recu / total dans la meme unite, recu jamais arrondi au-dessus', () => {
    const GO = 1024 ** 3, MO = 1024 ** 2
    // avant : « 850 Mo / 12,3 Go »
    expect(formatProgress(850 * MO, 12.3 * GO)).toBe('0,8 / 12,3 Go')
    expect(formatProgress(0, 12.3 * GO)).toBe('0 / 12,3 Go')
    // avant : « 12,3 Go / 12,3 Go » alors qu'il manquait encore 20 Mo
    expect(formatProgress(12.3 * GO - 20 * MO, 12.3 * GO)).toBe('12,2 / 12,3 Go')
    expect(formatProgress(12.3 * GO - 1, 12.3 * GO)).toBe('12,2 / 12,3 Go')
    expect(formatProgress(12.3 * GO, 12.3 * GO)).toBe('12,3 / 12,3 Go')
    // jamais plus que le total, jamais negatif
    expect(formatProgress(13 * GO, 12.3 * GO)).toBe('12,3 / 12,3 Go')
    expect(formatProgress(-5, 12.3 * GO)).toBe('0 / 12,3 Go')
    // petit total : unite du total
    expect(formatProgress(300 * 1024, 500 * MO)).toBe('0 / 500 Mo')
    expect(formatProgress(499.9 * MO, 500 * MO)).toBe('499 / 500 Mo')
    expect(formatProgress(2, 4)).toBe('2 / 4 o')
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
  const service = (states: MapState[]): MapService => new MapService({ manifestUrl: `${base}/manifest.json`, gameFolder: () => path.join(dir, 'game'), stateFile: path.join(dir, 'map-state.json'), emit: state => states.push(state), log: () => undefined, fileUrl: url => url.replace('https://cdn.test', base) })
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
    expect(await readFile(path.join(dir, 'game', 'Server', 'Assets', 'vinheim', 'a.pak'), 'utf8')).toBe('contenu A')
    expect(states.some(s => s.status === 'downloading')).toBe(true)

    files['/b.pak'] = 'contenu B v2'
    manifest = { version: '2', name: 'VinlandHiver', files: [
      { path: 'Assets/vinheim/a.pak', size: files['/a.pak']!.length, sha256: sha(files['/a.pak']!), url: 'https://cdn.test/a.pak' },
      { path: 'Assets/vinheim/b.pak', size: files['/b.pak']!.length, sha256: sha(files['/b.pak']!), url: 'https://cdn.test/b.pak' }] }
    const check = await map.check()
    expect(check.status).toBe('outdated')
    expect(check.status === 'outdated' && check.files).toBe(1)
    expect((await map.download()).status).toBe('ready')
    expect(await readFile(path.join(dir, 'game', 'Server', 'Assets', 'vinheim', 'b.pak'), 'utf8')).toBe('contenu B v2')
  })

  it('refuse un fichier corrompu et ne le garde pas', async () => {
    manifest = { version: '3', name: 'VinlandHiver', files: [{ path: 'Assets/vinheim/bad.pak', size: files['/bad.pak']!.length, sha256: sha('autre chose!!!!!!!'), url: 'https://cdn.test/bad.pak' }] }
    const map = service([])
    await map.check()
    expect((await map.download()).status).toBe('error')
    await expect(readFile(path.join(dir, 'game', 'Server', 'Assets', 'vinheim', 'bad.pak'))).rejects.toThrow()
    await expect(readFile(path.join(dir, 'game', 'Server', 'Assets', 'vinheim', 'bad.pak.part'))).rejects.toThrow()
  })

  // [MAP-DOSSIER] nanos world ne lit que <jeu>/Server/Assets ; jusqu'a la 0.4.20 le launcher ecrivait dans <jeu>/Assets
  describe('carte posee par un ancien launcher', () => {
    let hits = 0
    const old = (name: string): string => path.join(dir, 'game', 'Assets', 'vinheim', name)
    const now = (name: string): string => path.join(dir, 'game', 'Server', 'Assets', 'vinheim', name)
    const text = (file: string): Promise<string | null> => readFile(file, 'utf8').catch(() => null)
    const entry = (name: string, body: string): { path: string; size: number; sha256: string; url: string } => { files[`/${name}`] = body; return { path: `Assets/vinheim/${name}`, size: body.length, sha256: sha(body), url: `https://cdn.test/${name}` } }
    const put = async (file: string, body: string): Promise<void> => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, body) }
    const reset = async (record: Record<string, string>): Promise<void> => {
      hits = 0
      await rm(path.join(dir, 'game'), { recursive: true, force: true }); await mkdir(path.join(dir, 'game'))
      const saved: Record<string, { size: number; sha256: string }> = {}
      for (const [name, body] of Object.entries(record)) { await put(old(name), body); saved[`Assets/vinheim/${name}`] = { size: body.length, sha256: sha(body) } }
      await writeFile(path.join(dir, 'map-state.json'), JSON.stringify({ version: '1', files: saved }))
    }
    const make = (): MapService => new MapService({ manifestUrl: `${base}/manifest.json`, gameFolder: () => path.join(dir, 'game'), stateFile: path.join(dir, 'map-state.json'), emit: () => undefined, log: () => undefined, fileUrl: url => { hits++; return url.replace('https://cdn.test', base) } })

    it('la range au bon endroit sans rien retelecharger, remplace la vieille copie du jeu, vide l ancien dossier', async () => {
      await reset({ 'm1.pak': 'un', 'm2.pak': 'deux', 'vieux.pak': 'retire de la carte' })
      await put(now('m2.pak'), 'viel')
      await put(old('a-moi.txt'), 'fichier du joueur')
      manifest = { version: '1', name: 'V', files: [entry('m1.pak', 'un'), entry('m2.pak', 'deux')] }
      expect((await make().check()).status).toBe('ready')
      expect(hits).toBe(0)
      expect([await text(now('m1.pak')), await text(now('m2.pak'))]).toEqual(['un', 'deux'])
      expect([await text(old('m1.pak')), await text(old('m2.pak')), await text(old('vieux.pak'))]).toEqual([null, null, null])
      // jamais un fichier que le launcher n'a pas pose
      expect(await text(old('a-moi.txt'))).toBe('fichier du joueur')
      expect((await make().check()).status).toBe('ready')
    })

    it('reprend ce que le jeu a deja recu tout seul, ne telecharge que le reste', async () => {
      await reset({})
      await rm(path.join(dir, 'map-state.json'))
      await put(now('m1.pak'), 'un'); await put(now('m2.pak'), 'abim')
      manifest = { version: '1', name: 'V', files: [entry('m1.pak', 'un'), entry('m2.pak', 'deux')] }
      const map = make()
      const state = await map.check()
      expect(state.status === 'missing' && state.files).toBe(1)
      expect((await map.download()).status).toBe('ready')
      expect(hits).toBe(1)
      expect(await text(now('m2.pak'))).toBe('deux')
    })

    it('ancien fichier abime : pas deplace, retelecharge, puis l ancien est efface', async () => {
      await reset({ 'm1.pak': 'un' })
      await writeFile(old('m1.pak'), 'casse')
      manifest = { version: '1', name: 'V', files: [entry('m1.pak', 'un')] }
      const map = make()
      expect((await map.check()).status).toBe('outdated')
      expect((await map.download()).status).toBe('ready')
      expect(await text(now('m1.pak'))).toBe('un')
      await map.check()
      expect(await text(old('m1.pak'))).toBeNull()
    })

    it('Assets.toml reecrit par le jeu : pas de mise a jour annoncee ; efface : il revient', async () => {
      await reset({ 'Assets.toml': 'du launcher' })
      manifest = { version: '1', name: 'V', files: [entry('Assets.toml', 'du launcher')] }
      expect((await make().check()).status).toBe('ready')
      await writeFile(now('Assets.toml'), 'celui du serveur, plus court ou plus long')
      const map = make()
      expect((await map.check()).status).toBe('ready')
      expect((await map.verify()).status).toBe('ready')
      await rm(now('Assets.toml'))
      expect((await make().check()).status).toBe('outdated')
    })
  })

  it('sans manifeste configure : disabled', async () => {
    const map = new MapService({ manifestUrl: '', gameFolder: () => dir, stateFile: path.join(dir, 'x.json'), emit: () => undefined, log: () => undefined })
    expect((await map.check()).status).toBe('disabled')
  })
})
