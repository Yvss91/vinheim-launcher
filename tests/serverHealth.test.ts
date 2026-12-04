import { describe, expect, it } from 'vitest'
import type { ServerStatus } from '../src/shared/contracts'
import { pickStatus, ServerHealth } from '../src/shared/serverHealth'

const on = (players = 5): ServerStatus => ({ online: true, players, maxPlayers: 64, latency: 30 })
const off: ServerStatus = { online: false, players: 0, maxPlayers: 0, latency: 0, message: 'Le serveur ne répond pas.' }

describe('statut du serveur : pas de clignotement en ligne / hors ligne', () => {
  it('un echec isole ne fait pas passer hors ligne : le dernier statut en ligne est garde', () => {
    const health = new ServerHealth()
    expect(health.update(on(7), 0).status).toEqual(on(7))
    const held = health.update(off, 20_000)
    expect(held.status.online).toBe(true)
    expect(held.status.players).toBe(7)
    expect(held.change).toBeNull()
    expect(health.update(on(8), 40_000).status.players).toBe(8)
    expect(health.consecutiveFailures()).toBe(0)
  })

  it('hors ligne apres 3 rondes ratees d affilee, et la bascule est signalee une seule fois', () => {
    const health = new ServerHealth()
    health.update(on(), 0)
    expect(health.update(off, 20_000).status.online).toBe(true)
    expect(health.update(off, 40_000).status.online).toBe(true)
    const third = health.update(off, 60_000)
    expect(third.status.online).toBe(false)
    expect(third.change).toEqual({ from: true, to: false, failures: 3 })
    expect(health.update(off, 80_000).change).toBeNull()
    expect(health.update(on(), 100_000).change).toEqual({ from: false, to: true, failures: 0 })
  })

  it('long silence (plus de 90 s sans reponse) : hors ligne meme avant 3 echecs', () => {
    const health = new ServerHealth()
    health.update(on(), 0)
    expect(health.update(off, 95_000).status.online).toBe(false)
  })

  it('jamais vu en ligne : hors ligne tout de suite (rien a garder)', () => {
    const health = new ServerHealth()
    const first = health.update(off, 0)
    expect(first.status.online).toBe(false)
    expect(first.change).toEqual({ from: null, to: false, failures: 1 })
  })

  it('reglages : seuil et delai ajustables', () => {
    const health = new ServerHealth({ failuresBeforeOffline: 1 })
    health.update(on(), 0)
    expect(health.update(off, 1_000).status.online).toBe(false)
  })
})

describe('statut du serveur : choix de la source', () => {
  it('requete directe d abord, puis serveur sur ce PC, puis panel', () => {
    expect(pickStatus(on(1), on(2), on(3))).toMatchObject({ source: 'a2s', hostedHere: false, status: { players: 1 } })
    expect(pickStatus(off, on(2), on(3))).toMatchObject({ source: 'local', hostedHere: true, status: { players: 2 } })
    expect(pickStatus(off, null, on(3))).toMatchObject({ source: 'panel', hostedHere: false, status: { players: 3 } })
    expect(pickStatus(off, off, { ...off })).toMatchObject({ source: 'none', status: { online: false } })
    expect(pickStatus(off, null, null)).toMatchObject({ source: 'none' })
  })
})
