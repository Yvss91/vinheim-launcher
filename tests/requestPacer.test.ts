import { describe, expect, it } from 'vitest'
import { backoffMs, parseRetryAfter, RequestPacer, requestsPerSecondFor } from '../src/main/services/requestPacer'

describe('cadence des requetes de la carte', () => {
  it('attente qui double, plafonnee, avec une part de hasard', () => {
    expect([1, 2, 3, 4].map(n => backoffMs(n, 2000, 60_000, null, () => 1))).toEqual([2000, 4000, 8000, 16_000])
    expect(backoffMs(1, 2000, 60_000, null, () => 0)).toBe(1000)
    expect(backoffMs(50, 2000, 60_000, null, () => 1)).toBe(60_000)
  })

  it('jamais moins que le Retry-After du serveur', () => {
    expect(backoffMs(1, 2000, 60_000, 10_000, () => 0)).toBe(10_000)
    expect(backoffMs(1, 2000, 60_000, 90_000, () => 0)).toBe(90_000)
  })

  it('Retry-After : secondes, date HTTP, absent ou illisible', () => {
    const now = Date.parse('2026-12-12T12:00:00Z')
    expect(parseRetryAfter('7')).toBe(7000)
    expect(parseRetryAfter('Sat, 12 Dec 2026 12:00:30 GMT', now)).toBe(30_000)
    expect(parseRetryAfter(undefined)).toBeNull()
    expect(parseRetryAfter('bientot')).toBeNull()
  })

  it('r2.dev est cadence sous sa limite, un domaine personnalise non', () => {
    expect(requestsPerSecondFor('https://pub-abc.r2.dev/a')).toBeLessThanOrEqual(50)
    expect(requestsPerSecondFor('https://carte.exemple.fr/a')).toBeGreaterThan(100)
  })

  it('une vague de refus ne compte qu une fois', () => {
    const pacer = new RequestPacer(40, 1000, 60_000)
    const sent = Date.now()
    expect(pacer.slowDown(sent, 5000)).toBeGreaterThanOrEqual(5000)
    for (let i = 0; i < 5; i++) expect(pacer.slowDown(sent, 5000)).toBeNull()
    expect(pacer.perSecond()).toBe(20)
  })
})
