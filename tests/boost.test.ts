import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyBoost, applyMedium, BoostService, removeBoost } from '../src/main/services/BoostService'

const INI = [
  '[ScalabilityGroups]', 'sg.GlobalIlluminationQuality=2', 'sg.ReflectionQuality=2', 'sg.ViewDistanceQuality=3', 'sg.AntiAliasingQuality=2',
  'sg.ShadowQuality=0', 'sg.PostProcessQuality=2', 'sg.TextureQuality=2', 'sg.EffectsQuality=2', 'sg.FoliageQuality=2', '',
  '[/Script/NanosWorld.WorldCustomSettings]', 'CustomVideoSettings=(Gamma=124,FOV=100,UpscalingMethod=1,UpscalingQuality=0,UpscalingSharpness=0)', ''
].join('\r\n')

describe('Boost FPS', () => {
  it('baisse les reglages lourds, ne remonte rien, laisse le reste', () => {
    const { ini } = applyBoost(INI, {})
    expect(ini).toContain('sg.ViewDistanceQuality=1\r\n')
    expect(ini).toContain('sg.GlobalIlluminationQuality=1')
    expect(ini).toContain('sg.ShadowQuality=0')
    expect(ini).toContain('sg.TextureQuality=2')
    expect(ini).toContain('UpscalingMethod=1,UpscalingQuality=1,UpscalingSharpness=0')
  })

  it('FSR et DLSS : mise a l’echelle laissee telle quelle', () => {
    expect(applyBoost(INI.replace('UpscalingMethod=1', 'UpscalingMethod=2'), {}).ini).toContain('UpscalingQuality=0')
  })

  it('coupe : le fichier du joueur revient a l’identique, meme apres plusieurs lancements', () => {
    const first = applyBoost(INI, {})
    const second = applyBoost(first.ini, first.backup)
    expect(second).toEqual(first)
    expect(removeBoost(second.ini, second.backup)).toBe(INI)
  })

  it('un reglage change par le joueur pendant le boost est respecte', () => {
    const { ini, backup } = applyBoost(INI, {})
    expect(removeBoost(ini.replace('sg.EffectsQuality=1', 'sg.EffectsQuality=3'), backup)).toContain('sg.EffectsQuality=3')
  })

  it('qualite moyenne : baisse l’ultra, ne remonte rien', () => {
    const ini = applyMedium(INI.replace('sg.TextureQuality=2', 'sg.TextureQuality=4'))
    expect(ini).toContain('sg.TextureQuality=1\r\n')
    expect(ini).toContain('sg.ViewDistanceQuality=1')
    expect(ini).toContain('sg.ShadowQuality=0')
    expect(ini).toContain('UpscalingQuality=0')
  })

  describe('fichier', () => {
    let dir = ''
    let ini = ''
    beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'boost-')); ini = path.join(dir, 'GameUserSettings.ini') })
    afterEach(() => rm(dir, { recursive: true, force: true }))
    const medium = (): Promise<void> => writeFile(path.join(dir, 'qualite-moyenne.json'), '{}') // qualite par defaut deja posee
    const service = (running = false): BoostService => new BoostService(path.join(dir, 'boost.json'), () => ini, () => running)

    it('allume puis coupe, en UTF-16 comme en UTF-8', async () => {
      await medium()
      for (const original of [Buffer.from(INI, 'utf8'), Buffer.from('﻿' + INI, 'utf16le')]) {
        await writeFile(ini, original)
        expect(await service().sync(true)).toBe('applied')
        expect((await readFile(ini)).equals(original)).toBe(false)
        expect(await service().sync(false)).toBe('applied')
        expect((await readFile(ini)).equals(original)).toBe(true)
      }
    })

    it('jeu ouvert : fichier intact ; nanos jamais lance : rien de cree', async () => {
      expect(await service().sync(true)).toBe('missing')
      await writeFile(ini, INI)
      expect(await service(true).sync(true)).toBe('running')
      expect(await readFile(ini, 'utf8')).toBe(INI)
    })

    it('sans boost : moyen au premier lancement, puis les choix du joueur sont gardes', async () => {
      await writeFile(ini, INI)
      expect(await service(true).sync(false)).toBe('running')
      expect(await readFile(ini, 'utf8')).toBe(INI)
      expect(await service().sync(false)).toBe('applied')
      expect(await readFile(ini, 'utf8')).toBe(applyMedium(INI))
      await writeFile(ini, INI)
      expect(await service().sync(false)).toBe('applied')
      expect(await readFile(ini, 'utf8')).toBe(INI)
    })

    it('boost deja allume : le couper rend la qualite moyenne, pas l’ultra d’avant', async () => {
      await writeFile(ini, INI)
      await medium()
      await service().sync(true)
      await rm(path.join(dir, 'qualite-moyenne.json'))
      await service().sync(true)
      expect(await readFile(ini, 'utf8')).toContain('UpscalingMethod=1,UpscalingQuality=1')
      await service().sync(false)
      expect(await readFile(ini, 'utf8')).toBe(applyMedium(INI))
    })

    it('jamais allume : couper ne touche a rien', async () => {
      await medium()
      await writeFile(ini, INI)
      expect(await service(true).sync(false)).toBe('applied')
    })
  })
})
