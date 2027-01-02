import { describe, expect, it } from 'vitest'
import type { MapState } from '../src/shared/contracts'
import { computeView, gigabytes, mapLine, serverLine, type ViewInput } from '../src/shared/status'

const ready: MapState = { status: 'ready', version: '3', name: 'V', folder: 'D:' }
const base: ViewInput = { game: { steamFound: true, installed: true, appId: '2189700' }, map: ready, steamRunning: true, server: { online: true, players: 12, maxPlayers: 64, latency: 30 } }
const view = (over: Partial<ViewInput>) => computeView({ ...base, ...over })

describe('mini launcher : etat affiche', () => {
  it('tout va bien : Pret', () => {
    expect(view({})).toEqual({ phase: 'ready', line: 'Prêt à jouer' })
    expect(view({ map: { status: 'disabled' } }).phase).toBe('ready')
  })

  it('fin avec des milliers de petits fichiers : pas de faux 99 %, fichiers restants affiches, installation suivie', () => {
    const v = view({ map: { status: 'downloading', version: '4', name: 'V', doneBytes: 16.3 * 1024 ** 3, totalBytes: 16.4 * 1024 ** 3, bytesPerSecond: 98 * 1024, percent: 92, filesLeft: 5000, secondsLeft: 130, folder: 'D:' } })
    if (v.phase !== 'update') throw new Error(v.phase)
    expect(v.percent).toBe(92)
    expect(v.detail).toMatch(/5.000 fichiers/)
    expect(v.detail).not.toContain('Ko/s')
    expect(v.detail).toContain('3 min restantes')
    const swap = view({ map: { status: 'verifying', version: '4', name: 'V', folder: 'D:', doneFiles: 500, totalFiles: 2000 } })
    expect(swap.phase === 'update' && swap.percent).toBe(25)
  })

  it('mise a jour : progression, vitesse, temps restant, pause', () => {
    const v = view({ map: { status: 'downloading', version: '4', name: 'V', doneBytes: 512 * 1024 ** 2, totalBytes: 2 * 1024 ** 3, bytesPerSecond: 10 * 1024 ** 2, folder: 'D:' } })
    expect(v.phase).toBe('update')
    if (v.phase !== 'update') return
    expect(v.percent).toBe(25)
    expect(v.detail).toContain('Mo/s')
    expect(v.detail.startsWith('0,5 / 2 Go')).toBe(true)
    expect(v.detail).toContain('restantes')
    expect(v.canPause).toBe(true)
    const p = view({ map: { status: 'paused', version: '4', name: 'V', doneBytes: 1, totalBytes: 4, bytesPerSecond: 0, folder: 'D:' } })
    expect(p.phase === 'update' && p.paused).toBe(true)
    const r = view({ map: { status: 'downloading', version: '4', name: 'V', doneBytes: 1, totalBytes: 4, bytesPerSecond: 0, folder: 'D:', retryInSeconds: 8 } })
    expect(r.phase === 'update' && r.line).toBe('Reprise automatique dans 8 s')
    const busy = view({ map: { status: 'downloading', version: '4', name: 'V', doneBytes: 1, totalBytes: 4, bytesPerSecond: 0, folder: 'D:', retryInSeconds: 8, retryReason: 'busy' } })
    expect(busy.phase === 'update' && busy.line).toBe('Serveur très demandé, reprise dans 8 s')
    expect(view({ map: { status: 'verifying', version: '4', name: 'V', folder: 'D:' } }).phase).toBe('update')
    const scan = view({ map: { status: 'scanning', version: '4', name: 'V', doneBytes: 1, totalBytes: 4, folder: 'D:' } })
    expect(scan).toMatchObject({ phase: 'update', line: 'Vérification des fichiers de la carte…', percent: 25, canPause: false })
    expect(view({ map: { status: 'outdated', version: '4', name: 'V', installed: '4', downloadBytes: 10, files: 1, folder: 'D:' } })).toMatchObject({ line: 'Réparation de fichiers de la carte…' })
  })

  it('la mise a jour passe avant Steam et le serveur (JOUER grise tant que la carte n est pas verifiee)', () => {
    expect(view({ steamRunning: false, map: { status: 'missing', version: '1', name: 'V', installed: null, downloadBytes: 10, files: 1, folder: 'D:' } }).phase).toBe('update')
  })

  it('problemes : cause exacte et solution simple', () => {
    const nogame = view({ game: { steamFound: true, installed: false } })
    expect(nogame).toMatchObject({ phase: 'problem', code: 'nogame', action: 'install' })
    expect(view({ steamRunning: false })).toMatchObject({ code: 'steam', solution: 'Steam doit être ouvert pour lancer Vinheim.', action: 'steam' })
    expect(view({ server: { online: false, players: 0, maxPlayers: 0, latency: 0 } })).toMatchObject({ code: 'server', solution: 'Le serveur redémarre, réessaie dans quelques minutes.' })
    const disk = view({ map: { status: 'error', reason: 'disk', needBytes: 3.2 * 1024 ** 3, message: '', folder: 'D:' } })
    expect(disk).toMatchObject({ code: 'disk' })
    expect(disk.phase === 'problem' && disk.solution).toContain('Libère 3,2 Go')
    expect(view({ map: { status: 'error', reason: 'network', message: '', folder: 'D:' } })).toMatchObject({ code: 'network', title: 'Connexion coupée' })
    expect(view({ map: { status: 'error', message: '', folder: 'D:' } })).toMatchObject({ code: 'network' })
    expect(view({ map: { status: 'error', reason: 'manifest', message: '', folder: 'D:' } })).toMatchObject({ code: 'manifest' })
    expect(view({ map: { status: 'error', reason: 'corrupt', message: '', folder: 'D:' } })).toMatchObject({ code: 'corrupt' })
  })

  it('pied de fenetre et arrondis', () => {
    expect(serverLine(base.server)).toBe('Serveur en ligne · 12 / 64')
    expect(serverLine({ online: false, players: 0, maxPlayers: 0, latency: 0 })).toBe('Serveur hors ligne')
    expect(mapLine(ready)).toBe('Carte v3')
    expect(gigabytes(1)).toBe('0,1 Go')
  })
})

describe('mini launcher : mise a jour du launcher', () => {
  it('telechargement puis pret, rien sinon', async () => {
    const { launcherUpdateView } = await import('../src/shared/status')
    expect(launcherUpdateView(null)).toBeNull()
    for (const status of ['idle', 'disabled', 'checking', 'up-to-date'] as const) expect(launcherUpdateView({ status })).toBeNull()
    expect(launcherUpdateView({ status: 'error', message: 'x' })).toBeNull()
    expect(launcherUpdateView({ status: 'downloading', version: '0.4.3', percent: 41.6 })).toEqual({ phase: 'downloading', line: 'Nouvelle version du launcher 0.4.3 : téléchargement', percent: 42 })
    expect(launcherUpdateView({ status: 'downloading', version: '', percent: 150 })).toMatchObject({ percent: 100, line: 'Nouvelle version du launcher : téléchargement' })
    const ready = launcherUpdateView({ status: 'ready', version: '0.4.3' })
    expect(ready?.phase).toBe('ready')
    expect(ready?.line).toBe('Nouvelle version du launcher 0.4.3 : installation')
  })
})
