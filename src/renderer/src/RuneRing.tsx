import { useEffect, useRef } from 'react'
import runes from './assets/kit/runes.webp'
import { glow, isAwake } from './fx'

const SIZE = 230
const RING = 170
const C = SIZE / 2
const STEP = 1 / 30
const TURN = 75 // secondes par tour
const TAU = Math.PI * 2
// Foyers de braise : position de depart, vitesse le long du cercle (rad/s), largeur, souffle
const HEARTS = [
  { at: -0.6, speed: 0.16, width: 0.42, breath: 0.9 },
  { at: 1.7, speed: -0.11, width: 0.3, breath: 1.3 },
  { at: 3.9, speed: 0.07, width: 0.36, breath: 0.7 }
]

interface Ember { x: number; y: number; vx: number; vy: number; size: number; age: number; life: number }

/** Cercle de runes derriere le menu : il tourne lentement, des runes rougeoient et lachent quelques braises. */
export default function RuneRing() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    const g = canvas?.getContext('2d')
    const hot = document.createElement('canvas')
    const h = hot.getContext('2d')
    if (!canvas || !g || !h) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    for (const [c, x] of [[canvas, g], [hot, h]] as const) { c.width = c.height = SIZE * dpr; x.scale(dpr, dpr) }

    const image = new Image()
    const burning = document.createElement('canvas')
    const spark = glow(['rgba(255,240,200,1)', 'rgba(255,150,50,.75)', 'rgba(230,60,20,.22)', 'rgba(200,30,10,0)'], 64)
    let embers: Ember[] = []
    let t = 0, last = 0, raf = 0, ready = false

    // Runes chauffees a blanc-orange avec leur halo, preparees une seule fois
    const prepare = (): void => {
      burning.width = burning.height = SIZE * dpr
      const b = burning.getContext('2d')
      const flat = document.createElement('canvas')
      flat.width = flat.height = SIZE * dpr
      const f = flat.getContext('2d')
      if (!b || !f) return
      f.drawImage(image, (C - RING / 2) * dpr, (C - RING / 2) * dpr, RING * dpr, RING * dpr)
      f.globalCompositeOperation = 'source-in'
      f.fillStyle = '#ff8a3c'
      f.fillRect(0, 0, flat.width, flat.height)
      b.filter = `blur(${5 * dpr}px)`
      b.drawImage(flat, 0, 0)
      b.filter = `blur(${1.5 * dpr}px)`
      b.drawImage(flat, 0, 0)
      b.filter = 'none'
      b.drawImage(flat, 0, 0)
    }
    const turned = (x: CanvasRenderingContext2D, im: CanvasImageSource, size: number): void => {
      x.save()
      x.translate(C, C)
      x.rotate((t / TURN) * TAU)
      x.drawImage(im, -size / 2, -size / 2, size, size)
      x.restore()
    }
    const heat = (heart: typeof HEARTS[number]): number => 0.68 + 0.24 * Math.sin(t * heart.breath + heart.at) + 0.08 * Math.sin(t * 9 + heart.at * 5)

    const draw = (): void => {
      g.clearRect(0, 0, SIZE, SIZE)
      g.globalCompositeOperation = 'source-over'
      g.globalAlpha = 0.18
      turned(g, image, RING)
      if (still) return
      // les runes chaudes ne restent visibles qu'autour des foyers
      h.globalCompositeOperation = 'source-over'
      h.clearRect(0, 0, SIZE, SIZE)
      turned(h, burning, SIZE)
      const mask = h.createConicGradient(0, C, C)
      for (let i = 0; i <= 60; i++) {
        const a = (i / 60) * TAU
        let v = 0
        for (const heart of HEARTS) {
          const d = Math.atan2(Math.sin(a - heart.at - heart.speed * t), Math.cos(a - heart.at - heart.speed * t))
          v += heat(heart) * Math.exp(-((d / heart.width) ** 2))
        }
        mask.addColorStop(i / 60, `rgba(0,0,0,${Math.min(1, v)})`)
      }
      h.globalCompositeOperation = 'destination-in'
      h.fillStyle = mask
      h.fillRect(0, 0, SIZE, SIZE)
      g.globalCompositeOperation = 'lighter'
      g.globalAlpha = 0.75 * Math.min(1, t / 2)
      g.drawImage(hot, 0, 0, SIZE, SIZE)

      const heart = HEARTS[Math.floor(Math.random() * HEARTS.length)]
      if (heart && t > 1.5 && Math.random() < 3 * STEP) {
        const a = heart.at + heart.speed * t + (Math.random() - 0.5) * heart.width * 1.6, r = 66 + Math.random() * 18
        embers.push({ x: C + Math.cos(a) * r, y: C + Math.sin(a) * r, vx: -2 - Math.random() * 6, vy: -8 - Math.random() * 12, size: 3 + Math.random() * 3.5, age: 0, life: 1.4 + Math.random() * 1.6 })
      }
      embers = embers.filter((e) => (e.age += STEP) < e.life)
      for (const e of embers) {
        e.x += (e.vx + Math.sin(t * 2 + e.size * 9) * 4) * STEP
        e.y += e.vy * STEP
        g.globalAlpha = Math.min(1, e.age * 4) * (1 - e.age / e.life) * 0.9
        g.drawImage(spark, e.x - e.size / 2, e.y - e.size / 2, e.size, e.size)
      }
      g.globalAlpha = 1
    }
    const loop = (now: number): void => {
      raf = 0
      if (!isAwake()) return // l'image reste figee jusqu'au retour du joueur
      if (now - last >= STEP * 1000 - 4) { last = now; t += STEP; draw() }
      raf = requestAnimationFrame(loop)
    }
    const wake = (): void => { if (!raf && !still && ready) raf = requestAnimationFrame(loop) }
    image.onload = () => { prepare(); ready = true; draw(); wake() }
    image.src = runes
    window.addEventListener('focus', wake)
    return () => { image.onload = null; cancelAnimationFrame(raf); window.removeEventListener('focus', wake) }
  }, [])
  return <canvas ref={ref} className="v9-runes" aria-hidden="true" />
}
