import { describe, expect, it } from 'vitest'
import { communityDataSchema, externalUrlSchema, isAllowedExternalUrl, launcherSettingsSchema, resolveGameServer } from '../src/shared/validation'
import { buildConnectArgs } from '../src/main/services/GameLauncherService'
import { parseA2SInfo } from '../src/main/services/ServerStatusService'

const settings = { closeOnLaunch: true, launchAtStartup: false, updateChannel: 'stable', gameServer: 'main', language: 'fr', theme: 'vinheim' }

describe('contrats IPC', () => {
  it('valide les reglages du launcher', () => expect(launcherSettingsSchema.parse(settings).closeOnLaunch).toBe(true))
  it('ignore les anciens reglages d adresse (0.2.0)', () => expect(launcherSettingsSchema.parse({ ...settings, serverHost: '1.2.3.4', customServer: true })).not.toHaveProperty('serverHost'))
  it('refuse un lien hors Discord', () => expect(() => externalUrlSchema.parse('https://evil.example/')).toThrow())
})

describe('lancement', () => {
  it('remplace ip et port', () => expect(buildConnectArgs('+connect {ip}:{port}', '10.0.0.2', 7807)).toEqual(['+connect', '10.0.0.2:7807']))
  it('arguments vides = simple ouverture du jeu', () => expect(buildConnectArgs('  ', '10.0.0.2', 7807)).toEqual([]))
})

describe('A2S_INFO', () => {
  it('lit nom, map et joueurs', () => {
    const body = Buffer.concat([Buffer.from([17]), Buffer.from('Vinheim RP\0Vinheim\0nanos\0nanos world\0', 'utf8'), Buffer.from([0, 0, 12, 32, 0])])
    expect(parseA2SInfo(body)).toEqual({ name: 'Vinheim RP', map: 'Vinheim', players: 12, maxPlayers: 32 })
  })
})

describe('flux du panel', () => {
  const panel = 'https://vinheim-bot.vercel.app'
  it('ouvre Discord et le panel, refuse le reste', () => {
    expect(isAllowedExternalUrl('https://discord.com/channels/1/2/3', panel)).toBe(true)
    expect(isAllowedExternalUrl('https://vinheim-bot.vercel.app/actus/1', panel)).toBe(true)
    expect(isAllowedExternalUrl('https://vinheim-bot.vercel.app.evil.example/', panel)).toBe(false)
    expect(isAllowedExternalUrl('http://vinheim-bot.vercel.app/', panel)).toBe(false)
    expect(isAllowedExternalUrl('file:///C:/Windows/calc.exe', panel)).toBe(false)
  })
  it('tolere un flux incomplet', () => {
    const data = communityDataSchema.parse({ news: [{ id: '1', title: 'Skal', publishedAt: '2026-10-19T10:00:00Z' }], contest: 'oops' })
    expect(data.news[0]).toMatchObject({ title: 'Skal', excerpt: '', pinned: false, tag: 'Serveur' })
    expect(data.contest).toBeNull()
    expect(data.giveaways).toEqual([])
    expect(data.bot.online).toBe(false)
  })
  it('ecarte une liste invalide', () => expect(communityDataSchema.parse({ news: [{ id: '1' }] }).news).toEqual([]))
  it('lit l etat des serveurs vu par le pont (secours du statut), vide si absent ou invalide', () => {
    expect(communityDataSchema.parse({ gameStatus: [{ id: 'main', name: 'Vinheim', online: true, players: 3, maxPlayers: 64 }] }).gameStatus).toEqual([{ id: 'main', name: 'Vinheim', online: true, players: 3, maxPlayers: 64 }])
    expect(communityDataSchema.parse({}).gameStatus).toEqual([])
    expect(communityDataSchema.parse({ gameStatus: 'x' }).gameStatus).toEqual([])
  })
})

describe('adresse du serveur', () => {
  const build = { host: '127.0.0.1', port: 7807, queryPort: 7808 }
  const panel = { host: '82.64.12.34', port: 7807, queryPort: 7808 }
  it('lit gameServer dans le flux', () => expect(communityDataSchema.parse({ gameServer: panel }).gameServer).toEqual(panel))
  it('ancien flux sans gameServer = null', () => expect(communityDataSchema.parse({}).gameServer).toBeNull())
  it('refuse une adresse du panel avec caracteres de shell', () => expect(communityDataSchema.parse({ gameServer: { ...panel, host: '1.2.3.4 & calc' } }).gameServer).toBeNull())
  it('adresse du site avant build', () => expect(resolveGameServer(panel, build)).toEqual({ ...panel, source: 'panel', choice: 'main' }))
  it('build sans adresse du site', () => expect(resolveGameServer(null, build)).toEqual({ ...build, source: 'build', choice: 'main' }))
  it('dev : meme hote, ports du DEV', () => expect(resolveGameServer(panel, build, 'dev', { port: 7797, queryPort: 7798 })).toEqual({ ...panel, port: 7797, queryPort: 7798, source: 'panel', choice: 'dev' }))
  it('lien de telechargement https seulement', () => {
    expect(communityDataSchema.parse({ downloadUrl: 'https://github.com/x/y/releases/latest' }).downloadUrl).toBe('https://github.com/x/y/releases/latest')
    expect(communityDataSchema.parse({ downloadUrl: 'javascript:alert(1)' }).downloadUrl).toBe('')
  })
})
