// Pluie d'etincelles : elles tombent du contour rouge, poussees vers la gauche par une petite brise.
// Calcul pur (pas de DOM), dessine par Sparks.tsx.
export interface Spark {
  x: number; y: number; vx: number; vy: number
  size: number; light: number; phase: number
  age: number; life: number
}

const between = (min: number, max: number, rnd: () => number): number => min + (max - min) * rnd()

export function newSpark(x: number, y: number, speed = 1, rnd: () => number = Math.random): Spark {
  return {
    x, y: y + 2,
    vx: between(-34, -20, rnd), vy: between(34, 70, rnd) * speed,
    size: between(0.7, 1.5, rnd), light: between(0.45, 1, rnd), phase: between(0, 9, rnd),
    age: 0, life: between(3.2, 7.5, rnd)
  }
}

/** Avance l'etincelle de dt secondes ; false quand elle est eteinte. */
export function stepSpark(s: Spark, t: number, dt: number): boolean {
  s.age += dt
  s.vy += 9 * dt
  s.vx -= 2.2 * dt
  s.x += (s.vx + Math.sin(t * 0.7) * 5 + Math.sin(t * 1.8 + s.phase) * 3) * dt
  s.y += s.vy * dt
  return s.age < s.life
}

/** Force de l'etincelle : elle s'allume vite, scintille, puis s'eteint en descendant. */
export function sparkAlpha(s: Spark, t: number): number {
  const left = 1 - s.age / s.life
  return s.light * Math.min(1, s.age * 4) * Math.max(0, Math.min(1, left * 2.2)) * (0.72 + 0.28 * Math.sin(t * 13 + s.phase * 7))
}
