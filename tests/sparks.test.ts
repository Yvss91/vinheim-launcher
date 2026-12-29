import { describe, expect, it } from 'vitest'
import { newSpark, sparkAlpha, stepSpark } from '../src/renderer/src/sparkMotion'

describe('pluie d’étincelles', () => {
  it('toutes tombent et partent un peu vers la gauche, puis s’éteignent', () => {
    for (let i = 0; i < 200; i++) {
      const s = newSpark(600, 20)
      let t = i, steps = 0
      while (stepSpark(s, t, 1 / 30)) {
        t += 1 / 30
        const a = sparkAlpha(s, t)
        expect(a).toBeGreaterThanOrEqual(0)
        expect(a).toBeLessThanOrEqual(1)
        expect(++steps).toBeLessThan(300)
      }
      expect(s.y).toBeGreaterThan(130)
      expect(s.x).toBeLessThan(600)
      expect(600 - s.x).toBeLessThan(s.y - 20) // une brise, pas une tempete
    }
  })
})
