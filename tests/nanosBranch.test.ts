import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))

import { APP_STATE, nanosBranchState, parseVdf, readAppManifest, setUserConfigBetaKey, vdfGet } from '../src/shared/nanosBranch'
import { computeView, type ViewInput } from '../src/shared/status'
import { NanosBranchService } from '../src/main/services/NanosBranchService'
import type { NanosState } from '../src/shared/contracts'

// appmanifest reel du poste de dev (2026-12-19), en CRLF comme sur Windows pour une partie des tests
const ACF = `"AppState"
{
	"appid"		"2189700"
	"universe"		"1"
	"LauncherPath"		"D:\\\\Steam\\\\steam.exe"
	"name"		"nanos world™ Playtest"
	"StateFlags"		"4"
	"installdir"		"nanos-world-playtest"
	"buildid"		"27528212"
	"BytesToDownload"		"76423296"
	"BytesDownloaded"		"76423296"
	"TargetBuildID"		"27528212"
	"InstalledDepots"
	{
		"2189701"
		{
			"manifest"		"4744224506455435174"
			"size"		"11140973399"
		}
	}
	"UserConfig"
	{
		"language"		"english"
		"BetaKey"		"bleeding-edge"
	}
	"MountedConfig"
	{
		"language"		"english"
		"BetaKey"		"bleeding-edge"
	}
}
`
const PUBLIC = ACF.replace(/\t\t"BetaKey"\t\t"bleeding-edge"\n/g, '')
const NO_USERCONFIG = PUBLIC.replace(/\t"UserConfig"\n\t\{\n\t\t"language"\t\t"english"\n\t\}\n/, '')

describe('VDF', () => {
  it('lit les blocs, les echappements et les cles sans casse', () => {
    const root = parseVdf(ACF)
    const app = vdfGet(root, 'appstate') as Record<string, unknown>
    expect(app.LauncherPath).toBe('D:\\Steam\\steam.exe')
    expect(vdfGet(vdfGet(app as never, 'userconfig') as never, 'betakey')).toBe('bleeding-edge')
    expect(parseVdf('// commentaire\n"a" { "b" "c\\"d" }')).toEqual({ a: { b: 'c"d' } })
  })

  it('appmanifest : build, drapeaux, branche choisie et installee', () => {
    expect(readAppManifest(ACF)).toMatchObject({ appId: '2189700', buildId: '27528212', stateFlags: 4, betaKey: 'bleeding-edge', mountedBetaKey: 'bleeding-edge' })
    expect(readAppManifest(PUBLIC)).toMatchObject({ betaKey: '', mountedBetaKey: '' })
    expect(readAppManifest('pas du vdf')).toBeNull()
  })
})

describe('ecriture de la branche', () => {
  it('remplace une BetaKey existante sans toucher au reste', () => {
    const text = ACF.replace('"BetaKey"\t\t"bleeding-edge"', '"BetaKey"\t\t"preview"')
    const out = setUserConfigBetaKey(text, 'bleeding-edge')!
    // UserConfig seul change ; MountedConfig (ecrit par Steam une fois la branche installee) reste tel quel
    expect(out).toBe(ACF)
    expect(readAppManifest(text)?.mountedBetaKey).toBe('bleeding-edge')
  })

  it('ajoute la ligne dans UserConfig avec la meme indentation', () => {
    const out = setUserConfigBetaKey(PUBLIC, 'bleeding-edge')!
    expect(out).toContain('\t"UserConfig"\n\t{\n\t\t"language"\t\t"english"\n\t\t"BetaKey"\t\t"bleeding-edge"\n\t}\n')
    expect(readAppManifest(out)).toMatchObject({ betaKey: 'bleeding-edge', mountedBetaKey: '', buildId: '27528212' })
    // Seule difference : la ligne ajoutee
    expect(out.replace('\t\t"BetaKey"\t\t"bleeding-edge"\n', '')).toBe(PUBLIC)
  })

  it('cree le bloc UserConfig s il manque, et garde les fins de ligne CRLF', () => {
    const crlf = NO_USERCONFIG.replace(/\n/g, '\r\n')
    const out = setUserConfigBetaKey(crlf, 'bleeding-edge')!
    expect(out).toContain('\t"UserConfig"\r\n\t{\r\n\t\t"BetaKey"\t\t"bleeding-edge"\r\n\t}\r\n}\r\n')
    expect(out.replace(/\r\n/g, '').includes('\n')).toBe(false)
    expect(readAppManifest(out)?.betaKey).toBe('bleeding-edge')
  })

  it('refuse un fichier qui n a pas la forme d un appmanifest', () => {
    expect(setUserConfigBetaKey('"Autre" { }', 'bleeding-edge')).toBeNull()
    expect(setUserConfigBetaKey('"AppState" { "a" "b"', 'bleeding-edge')).toBeNull()
    expect(setUserConfigBetaKey('', 'bleeding-edge')).toBeNull()
  })
})

const manifest = (over: Partial<NonNullable<ReturnType<typeof readAppManifest>>> = {}): NonNullable<ReturnType<typeof readAppManifest>> => ({ ...readAppManifest(ACF)!, ...over })

describe('etat de la branche', () => {
  it('bleeding-edge et StateFlags 4 : pret', () => {
    expect(nanosBranchState({ manifest: manifest(), steamOpen: true }).status).toBe('ok')
    // Jeu lance (64) : toujours pret
    expect(nanosBranchState({ manifest: manifest({ stateFlags: 4 | APP_STATE.appRunning }), steamOpen: true }).status).toBe('ok')
  })

  it('branche publique ou autre : branch', () => {
    expect(nanosBranchState({ manifest: manifest({ betaKey: '' }), steamOpen: true }).status).toBe('branch')
    expect(nanosBranchState({ manifest: manifest({ betaKey: 'preview' }), steamOpen: false }).status).toBe('branch')
  })

  it('mise a jour en attente ou en cours : updating, avec pourcentage pendant le telechargement', () => {
    const running = nanosBranchState({ manifest: manifest({ stateFlags: 4 | APP_STATE.updateRequired | APP_STATE.updateRunning | APP_STATE.downloading, bytesToDownload: 1000, bytesDownloaded: 420 }), steamOpen: true })
    expect(running).toMatchObject({ status: 'updating', percent: 42, stalled: false })
    const waiting = nanosBranchState({ manifest: manifest({ stateFlags: 6 }), steamOpen: true })
    expect(waiting).toMatchObject({ status: 'updating', percent: null, stalled: true })
    expect(nanosBranchState({ manifest: manifest({ stateFlags: 4 | APP_STATE.updatePaused }), steamOpen: true }).stalled).toBe(true)
    // Branche choisie mais pas encore installee (Steam ferme apres ecriture du launcher)
    expect(nanosBranchState({ manifest: manifest({ mountedBetaKey: '' }), steamOpen: false })).toMatchObject({ status: 'updating', stalled: false })
    expect(nanosBranchState({ manifest: manifest({ targetBuildId: '27600000' }), steamOpen: true }).status).toBe('updating')
  })

  it('manifeste illisible : unknown, ne bloque pas', () => {
    expect(nanosBranchState({ manifest: null, steamOpen: true }).status).toBe('unknown')
  })
})

describe('vue du launcher', () => {
  const base: Omit<ViewInput, 'nanos'> = { game: { steamFound: true, installed: true, appId: '2189700' }, map: { status: 'ready', version: '4', name: 'Vinheim', folder: 'D:' }, steamRunning: true, server: { online: true, players: 1, maxPlayers: 64, latency: 20 } }
  const n = (over: Partial<NanosState>): NanosState => ({ status: 'ok', steamOpen: true, percent: null, stalled: false, written: false, ...over })

  it('mauvaise branche, Steam ouvert : probleme avec le chemin dans Steam et bouton vers la page du jeu', () => {
    const view = computeView({ ...base, nanos: n({ status: 'branch' }) })
    expect(view).toMatchObject({ phase: 'problem', code: 'branch', action: 'branch' })
    expect(view.phase === 'problem' && view.solution).toContain('Versions bêta > bleeding-edge')
  })

  it('mise a jour de nanos world : faite par Steam, le launcher y emmene', () => {
    expect(computeView({ ...base, nanos: n({ status: 'updating', percent: 30 }) })).toMatchObject({ phase: 'update', percent: 30, line: 'Steam met nanos world à jour', steam: true })
    expect(computeView({ ...base, nanos: n({ status: 'updating', stalled: true }) })).toMatchObject({ phase: 'problem', code: 'nanos', title: 'Mets nanos world à jour dans Steam', action: 'branch' })
    expect(computeView({ ...base, steamRunning: false, nanos: n({ status: 'updating', steamOpen: false }) })).toMatchObject({ phase: 'problem', code: 'steam', action: 'steam' })
  })

  it('a jour, inconnu ou pas encore lu : pret', () => {
    for (const nanos of [n({}), n({ status: 'unknown' }), null]) expect(computeView({ ...base, nanos }).phase).toBe('ready')
  })
})

describe('NanosBranchService', () => {
  async function setup(text: string): Promise<{ file: string; dir: string }> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'vinheim-nanos-'))
    const file = path.join(dir, 'steamapps', 'appmanifest_2189700.acf')
    await import('node:fs/promises').then(fs => fs.mkdir(path.dirname(file), { recursive: true }))
    await writeFile(file, text)
    return { file, dir }
  }
  const detect = (dir: string) => () => ({ steamFound: true, installed: true, appId: '2189700', libraryPath: dir })

  it('Steam ferme : ecrit bleeding-edge (copie .bak), une seule fois', async () => {
    const { file, dir } = await setup(PUBLIC)
    const log = vi.fn()
    const service = new NanosBranchService(detect(dir), log, async () => false)
    const state = await service.state()
    expect(state).toMatchObject({ status: 'updating', written: true })
    expect(readAppManifest(await readFile(file, 'utf8'))?.betaKey).toBe('bleeding-edge')
    expect(await readFile(`${file}.vinheim.bak`, 'utf8')).toBe(PUBLIC)
    expect(existsSync(`${file}.vinheim.tmp`)).toBe(false)
    // Steam remet la branche publique : on n'insiste pas
    await writeFile(file, PUBLIC)
    expect((await service.state()).status).toBe('branch')
    expect(await readFile(file, 'utf8')).toBe(PUBLIC)
  })

  it('Steam ouvert : n ecrit jamais', async () => {
    const { file, dir } = await setup(PUBLIC)
    const service = new NanosBranchService(detect(dir), vi.fn(), async () => true)
    expect(await service.state()).toMatchObject({ status: 'branch', written: false, steamOpen: true })
    expect(await readFile(file, 'utf8')).toBe(PUBLIC)
    expect(existsSync(`${file}.vinheim.bak`)).toBe(false)
  })

  it('Steam demarre pendant l ecriture : fichier laisse tel quel', async () => {
    const { file, dir } = await setup(PUBLIC)
    const open = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
    const service = new NanosBranchService(detect(dir), vi.fn(), open)
    expect((await service.state()).status).toBe('branch')
    expect(await readFile(file, 'utf8')).toBe(PUBLIC)
  })

  it('jeu de base (1841660) ou introuvable : unknown', async () => {
    const service = new NanosBranchService(() => ({ steamFound: true, installed: true, appId: '1841660', libraryPath: 'X:' }), vi.fn(), async () => false)
    expect((await service.state()).status).toBe('unknown')
  })
})
