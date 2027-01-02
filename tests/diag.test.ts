import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DiagService } from '../src/main/services/DiagService'
import { clampLog, gameSettings, isVinheimLog, loadingLines, LOG_HEAD, LOG_TAIL, logStart, parseHardware, scrubLog, type PcSpecs } from '../src/shared/diag'

const INI = ['[ScalabilityGroups]', 'sg.ShadowQuality=3', 'sg.FoliageQuality=1', '[/Script/Engine.GameUserSettings]', 'ResolutionSizeX=2560', 'LastGPUBenchmarkResult=217.548523', 'bUseVSync=False',
  '[/Script/NanosWorld.WorldCustomSettings]', 'CustomVideoSettings=(Gamma=100,RHI=1,UpscalingMethod=2,DLSSRayReconstruction=False)', 'ScriptingKeyBindings=(("Secret", "F6"))'].join('\r\n')
const LOG = (start: string, extra = ''): string => `${start}    INFO  Connecting to server '51.38.115.118:7777'.\n${start}    INFO  Loading Package 'vinlandsaga-rp' (0.1.0)...\n${extra}`
const SPECS: PcSpecs = { cpu: 'Ryzen', cores: 8, threads: 16, ramGb: 32, ramMhz: 3200, gpus: [{ name: 'RTX', driver: '1', vramGb: 12 }], os: 'Windows 11', laptop: false, disk: 'SSD', screen: null, game: {} }

describe('donnees techniques : textes', () => {
  it('le journal envoye ne designe plus la personne', () => {
    const out = scrubLog('file:///C:/Users/Jean Paul/AppData C:\\Users\\jpaul\\x mail a.b@c.fr ip 82.12.3.4 token=abc123 jpaul: salut, jpaulette', 'jpaul')
    expect(out).toBe('file:///C:/Users/joueur/AppData C:\\Users\\joueur\\x mail [mail] ip [ip] token=[masque] joueur: salut, jpaulette')
  })

  it('un nom de compte court ou a caracteres speciaux ne casse rien', () => {
    expect(scrubLog('on a la map', 'a')).toBe('on a la map')
    expect(scrubLog('x (bob+) y', '(bob+)')).toBe('x joueur y')
  })

  it('journal enorme : debut et fin gardes', () => {
    const out = clampLog('a'.repeat(LOG_HEAD) + 'b'.repeat(5_000) + 'c'.repeat(LOG_TAIL))
    expect(out.startsWith('aaa') && out.endsWith('ccc') && !out.includes('bbb')).toBe(true)
  })

  it('reconnait une partie Vinheim et son debut', () => {
    expect(isVinheimLog(LOG('2026-12-31 13:30:36'))).toBe(true)
    expect(isVinheimLog("Loading Package 'autre'")).toBe(false)
    expect(logStart(LOG('2026-12-31 13:30:36'))).toBe('2026-12-31 13:30:36')
    expect(loadingLines('x\r\n"[Chargement] LoadingLevel 113.7"\r\ny')).toHaveLength(1)
  })

  it('reglages du jeu : liste fermee, jamais les touches', () => {
    expect(gameSettings(INI)).toEqual({ 'sg.ShadowQuality': 3, 'sg.FoliageQuality': 1, ResolutionSizeX: 2560, LastGPUBenchmarkResult: 217.55, bUseVSync: 'False', RHI: 1, UpscalingMethod: 2 })
  })

  it('materiel : memoire video du registre, une ou plusieurs cartes, reponse illisible', () => {
    const one = parseHardware({ gpu: { Name: 'NVIDIA  GeForce RTX 4070', DriverVersion: '32.0.15.6094', AdapterRAM: 4293918720 }, vram: [{ name: 'NVIDIA GeForce RTX 4070', size: '12878610432' }], ramMhz: 3200, disk: 'SSD', pcType: 2, cores: 8 })
    expect(one).toEqual({ gpus: [{ name: 'NVIDIA GeForce RTX 4070', driver: '32.0.15.6094', vramGb: 12 }], cores: 8, disk: 'SSD', ramMhz: 3200, laptop: true })
    expect(parseHardware(null)).toEqual({ gpus: [], cores: null, disk: null, ramMhz: null, laptop: null })
  })
})

describe('donnees techniques : envoi', () => {
  let dir = ''
  let on = true, playing = false, reply: { ok: true; data: null } | { ok: false; error: string; status: number } = { ok: true, data: null }
  let calls: Array<{ method: string; body: Record<string, unknown> | null }> = []
  const service = (): DiagService => new DiagService({
    enabled: async () => on, gameRunning: () => playing, specs: async () => SPECS, stateFile: path.join(dir, 'diag.json'), savedFolder: dir, version: '0.6.0', log: m => { throw new Error(m) },
    send: async (_path, init) => { calls.push({ method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body as string) as Record<string, unknown> : null }); return reply }
  })
  const logFile = (name: string): string => path.join(dir, 'Logs', name)
  const kinds = (): unknown[] => calls.map(c => c.body?.kind ?? c.method)

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'diag-')); on = true; playing = false; reply = { ok: true, data: null }; calls = []
    await mkdir(path.join(dir, 'Logs')); await mkdir(path.join(dir, 'Config', 'Windows'), { recursive: true })
    await writeFile(path.join(dir, 'Config', 'Windows', 'GameUserSettings.ini'), INI)
    await writeFile(logFile('NanosWorldCore.log'), LOG('2026-12-31 13:30:36', 'C:/Users/jpaul/x'))
    await writeFile(logFile('NanosWorldCEF.log'), '[Chargement] LoadingLevel 113.7')
    await writeFile(logFile('NanosWorldCore_2026.12.30_19.24.00.log'), "2026-12-30 18:00:00 INFO Loading Package 'autre'")
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('sans accord, ou pendant une partie : rien ne part', async () => {
    on = false; await service().sync()
    on = true; playing = true; await service().sync()
    expect(calls).toEqual([])
  })

  it('envoie la config puis la partie Vinheim seulement, une seule fois, meme renommee', async () => {
    await service().sync()
    expect(kinds()).toEqual(['config', 'log'])
    expect((calls[0]!.body!.specs as PcSpecs).game['sg.ShadowQuality']).toBe(3)
    const text = gunzipSync(Buffer.from(calls[1]!.body!.gz as string, 'base64')).toString()
    expect(text).toContain('C:/Users/joueur/x')
    expect(text).toContain('LoadingLevel 113.7')
    await rename(logFile('NanosWorldCore.log'), logFile('NanosWorldCore_2026.12.31_14.06.15.log'))
    await service().sync()
    expect(calls).toHaveLength(2)
  })

  it('site en panne : tout repart au passage suivant ; journal refuse : pas renvoye en boucle', async () => {
    reply = { ok: false, error: 'x', status: 0 }; await service().sync()
    expect(kinds()).toEqual(['config'])
    reply = { ok: true, data: null }; await service().sync()
    expect(kinds()).toEqual(['config', 'config', 'log'])
    await writeFile(logFile('NanosWorldCore.log'), LOG('2027-01-01 10:00:00'))
    reply = { ok: false, error: 'x', status: 413 }; await service().sync(); await service().sync()
    expect(calls).toHaveLength(4)
  })

  it('vieux journal : jamais envoye', async () => {
    const old = new Date(Date.now() - 20 * 86_400_000)
    await utimes(logFile('NanosWorldCore.log'), old, old)
    await service().sync()
    expect(kinds()).toEqual(['config'])
  })

  it('arret du partage : le site efface, et un nouvel accord renvoie tout', async () => {
    await service().sync(); await service().forget(); await service().sync()
    expect(kinds()).toEqual(['config', 'log', 'DELETE', 'config', 'log'])
  })
})
