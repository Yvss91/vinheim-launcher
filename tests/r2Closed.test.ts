import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { MapState } from '../src/shared/contracts'
import { MapService, type R2Signer } from '../src/main/services/MapService'

const sha = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')

// Construit une archive .tar.gz USTAR minimale en memoire pour les tests
function makeTarGz(entries: Record<string, Buffer>): Buffer {
  const blocks: Buffer[] = []
  for (const [name, content] of Object.entries(entries)) {
    const header = Buffer.alloc(512, 0)
    header.write(name, 0, Math.min(100, Buffer.byteLength(name)), 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(content.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header.write('0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let sum = 0
    for (let i = 0; i < 512; i++) sum += header[i]!
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
    blocks.push(header)
    blocks.push(content)
    const pad = (512 - (content.length % 512)) % 512
    if (pad) blocks.push(Buffer.alloc(pad, 0))
  }
  blocks.push(Buffer.alloc(1024, 0))
  return gzipSync(Buffer.concat(blocks))
}

describe('R2 ferme : liens signes, renouvellement et archives .tar.gz', () => {
  let server: Server
  let base = ''
  let dir = ''
  const objects = new Map<string, Buffer>()
  let validToken = 'tok-1'
  let cutOnceOnKey: string | null = null
  const requestedRanges: Array<{ key: string; range: string | undefined; token: string | null }> = []

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    const tok = u.searchParams.get('tok')
    const key = decodeURIComponent(u.pathname.replace(/^\//, ''))
    requestedRanges.push({ key, range: req.headers.range, token: tok })
    if (tok !== validToken) {
      res.writeHead(403)
      res.end('Expired')
      return
    }
    const body = objects.get(key)
    if (!body) { res.writeHead(404); res.end('Not found'); return }
    let start = 0
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
    if (range) {
      start = Number(range[1])
      res.writeHead(206, { 'content-length': body.length - start, 'content-range': `bytes ${start}-${body.length - 1}/${body.length}` })
    } else {
      res.writeHead(200, { 'content-length': body.length })
    }
    const slice = body.subarray(start)
    if (cutOnceOnKey === key) {
      cutOnceOnKey = null
      const half = Math.floor(slice.length / 2)
      validToken = 'tok-2'
      res.write(slice.subarray(0, half), () => { setTimeout(() => res.destroy(), 20) })
      return
    }
    res.end(slice)
  }

  beforeAll(async () => {
    server = createServer((req, res) => { void handle(req, res) })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address()
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
  })
  afterAll(() => { server.closeAllConnections(); server.close() })
  afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }) })

  const setup = async (): Promise<void> => {
    dir = await mkdtemp(path.join(tmpdir(), 'vinheim-r2-'))
    await mkdir(path.join(dir, 'game'))
    objects.clear()
    requestedRanges.length = 0
    validToken = 'tok-1'
    cutOnceOnKey = null
  }

  const makeSigner = (over?: Partial<R2Signer>): R2Signer => ({
    manifestUrl: async () => ({
      ok: true,
      url: `${base}/manifest.json?tok=${validToken}`,
      expiresAt: new Date(Date.now() + 300_000).toISOString()
    }),
    signKeys: async keys => ({
      ok: true,
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      urls: Object.fromEntries(keys.map(k => [k, `${base}/${k.split('/').map(encodeURIComponent).join('/')}?tok=${validToken}`]))
    }),
    ...over
  })

  it('telecharge la map et les archives .tar.gz du pack avec liens signes, extrait et verifie chaque fichier', async () => {
    await setup()
    const mapFile = Buffer.from('donnees de la map')
    const sword = Buffer.from('modele epee viking')
    const shield = Buffer.from('modele bouclier viking')
    const arc = makeTarGz({
      'Assets/vinland-sword-shield-anims/Weapons/sword.uasset': sword,
      'Assets/vinland-sword-shield-anims/Weapons/shield.uasset': shield
    })
    objects.set('Assets/vinland-map/map.umap', mapFile)
    objects.set('Packs/vinland-sword-shield-anims/Weapons.tar.gz', arc)
    objects.set('manifest.json', Buffer.from(JSON.stringify({
      version: '2026.12.30-2300',
      name: 'Vinheim',
      files: [{ path: 'Assets/vinland-map/map.umap', size: mapFile.length, sha256: sha(mapFile) }],
      archives: [{
        key: 'Packs/vinland-sword-shield-anims/Weapons.tar.gz',
        size: arc.length,
        sha256: sha(arc),
        files: [
          { path: 'Assets/vinland-sword-shield-anims/Weapons/sword.uasset', size: sword.length, sha256: sha(sword) },
          { path: 'Assets/vinland-sword-shield-anims/Weapons/shield.uasset', size: shield.length, sha256: sha(shield) }
        ]
      }]
    })))

    const states: MapState[] = []
    const map = new MapService({
      manifestUrl: '',
      r2Signer: makeSigner(),
      gameFolder: () => path.join(dir, 'game'),
      stateFile: path.join(dir, 'map-state.json'),
      emit: s => states.push(s),
      log: () => undefined,
      freeSpace: async () => null
    })

    expect((await map.check()).status).toBe('missing')
    expect((await map.download()).status).toBe('ready')
    expect(await readFile(path.join(dir, 'game', 'Server', 'Assets', 'vinland-map', 'map.umap'), 'utf8')).toBe('donnees de la map')
    expect(await readFile(path.join(dir, 'game', 'Server', 'Assets', 'vinland-sword-shield-anims', 'Weapons', 'sword.uasset'), 'utf8')).toBe('modele epee viking')
    expect(await readFile(path.join(dir, 'game', 'Server', 'Assets', 'vinland-sword-shield-anims', 'Weapons', 'shield.uasset'), 'utf8')).toBe('modele bouclier viking')

    // Deuxieme controle : tout est a jour, rien a telecharger
    expect((await map.check()).status).toBe('ready')

    // Fichier du pack corrompu sur le disque : verify() le detecte et ne retelecharge que son archive
    await writeFile(path.join(dir, 'game', 'Server', 'Assets', 'vinland-sword-shield-anims', 'Weapons', 'sword.uasset'), 'corrompu!!!!!!!!!!')
    expect((await map.verify()).status).toBe('outdated')
    expect((await map.download()).status).toBe('ready')
    expect(await readFile(path.join(dir, 'game', 'Server', 'Assets', 'vinland-sword-shield-anims', 'Weapons', 'sword.uasset'), 'utf8')).toBe('modele epee viking')
  })

  it('renouvelle un lien expire (HTTP 403) en cours de route et reprend au meme octet (Range)', async () => {
    await setup()
    const payload = randomBytes(256 * 1024)
    const arc = makeTarGz({ 'Assets/vinland-sword-shield-anims/Big/a.uexp': payload })
    const key = 'Packs/vinland-sword-shield-anims/Big.tar.gz'
    objects.set(key, arc)
    objects.set('manifest.json', Buffer.from(JSON.stringify({
      version: '2026.12.30-2301',
      name: 'Vinheim',
      files: [],
      archives: [{
        key,
        size: arc.length,
        sha256: sha(arc),
        files: [{ path: 'Assets/vinland-sword-shield-anims/Big/a.uexp', size: payload.length, sha256: sha(payload) }]
      }]
    })))

    cutOnceOnKey = key
    let signCalls = 0
    const map = new MapService({
      manifestUrl: '',
      r2Signer: makeSigner({
        signKeys: async keys => {
          signCalls++
          return {
            ok: true,
            expiresAt: new Date(Date.now() + 900_000).toISOString(),
            urls: Object.fromEntries(keys.map(k => [k, `${base}/${k.split('/').map(encodeURIComponent).join('/')}?tok=${validToken}`]))
          }
        }
      }),
      gameFolder: () => path.join(dir, 'game'),
      stateFile: path.join(dir, 'map-state.json'),
      emit: () => undefined,
      log: () => undefined,
      retry: { attempts: 4, baseDelayMs: 10, maxDelayMs: 20, stallMs: 1000, corruptAttempts: 2 },
      freeSpace: async () => null
    })

    expect((await map.check()).status).toBe('missing')
    expect((await map.download()).status).toBe('ready')
    // Le 1er appel signe avec tok-1, puis 403 -> renouvellement avec tok-2 et reprise Range
    expect(signCalls).toBeGreaterThanOrEqual(2)
    const resumed = requestedRanges.find(r => r.key === key && r.token === 'tok-2' && r.range?.startsWith('bytes='))
    expect(resumed).toBeDefined()
    expect(sha(await readFile(path.join(dir, 'game', 'Server', 'Assets', 'vinland-sword-shield-anims', 'Big', 'a.uexp')))).toBe(sha(payload))
  })

  it('demande les liens par gros paquets, meme pour des milliers de petits fichiers', async () => {
    await setup()
    const files = Array.from({ length: 1000 }, (_, i) => ({ path: `Assets/vinheim-map/Petits/f${i}.uasset`, data: Buffer.from(`petit fichier ${i}`) }))
    const manifest = { version: '2027-01-01', files: files.map(f => ({ path: f.path, size: f.data.length, sha256: sha(f.data) })) }
    objects.set('manifest.json', Buffer.from(JSON.stringify(manifest)))
    for (const f of files) objects.set(f.path, f.data)
    const good = makeSigner()
    const sizes: number[] = []
    const states: MapState[] = []
    const map = new MapService({
      manifestUrl: '',
      r2Signer: makeSigner({ signKeys: async keys => { sizes.push(keys.length); return good.signKeys(keys) } }),
      gameFolder: () => path.join(dir, 'game'),
      stateFile: path.join(dir, 'map-state.json'),
      emit: state => { states.push(state) },
      log: () => undefined,
      requestsPerSecond: 5000,
      freeSpace: async () => null
    })
    expect((await map.check()).status).toBe('missing')
    expect((await map.download()).status).toBe('ready')
    expect(sizes.length, sizes.join(',')).toBeLessThanOrEqual(4)
    expect(Math.max(...sizes)).toBeLessThanOrEqual(400)
    expect(states.some(s => s.status === 'downloading' && s.retryReason === 'busy')).toBe(false)
  })

  it('pause ou fermeture pendant la decompression : l archive complete est reprise sans etre retelechargee', async () => {
    await setup()
    const data = Buffer.from('modele hache')
    const file = 'Assets/vinland-sword-shield-anims/hache.uasset'
    const key = 'Packs/vinland-sword-shield-anims/Haches.tar.gz'
    const arc = makeTarGz({ [file]: data })
    objects.set('manifest.json', Buffer.from(JSON.stringify({ version: '7', files: [], archives: [{ key, size: arc.length, sha256: sha(arc), files: [{ path: file, size: data.length, sha256: sha(data) }] }] })))
    // L'archive n'est pas sur le serveur : la redemander echouerait
    const transit = path.join(dir, 'game', 'Server', '.vinheim-maj')
    await mkdir(path.join(transit, '.archives'), { recursive: true })
    await writeFile(path.join(transit, 'etat.json'), JSON.stringify({ version: '7', files: {} }))
    await writeFile(path.join(transit, '.archives', key.replace(/[^A-Za-z0-9._-]/g, '_')), arc)
    const map = new MapService({ manifestUrl: '', r2Signer: makeSigner(), gameFolder: () => path.join(dir, 'game'), stateFile: path.join(dir, 'map-state.json'), emit: () => undefined, log: () => undefined, freeSpace: async () => null })
    expect((await map.download()).status).toBe('ready')
    expect(await readFile(path.join(dir, 'game', 'Server', ...file.split('/')), 'utf8')).toBe('modele hache')
  })

  it('refuse proprement (reason=auth) si le joueur n est pas whiteliste', async () => {
    await setup()
    const map = new MapService({
      manifestUrl: '',
      r2Signer: makeSigner({
        manifestUrl: async () => ({ ok: false, status: 403, error: 'Accès réservé aux joueurs whitelistés.' })
      }),
      gameFolder: () => path.join(dir, 'game'),
      stateFile: path.join(dir, 'map-state.json'),
      emit: () => undefined,
      log: () => undefined
    })
    const st = await map.check()
    expect(st.status).toBe('error')
    if (st.status === 'error') expect(st.reason).toBe('auth')
  })
})
