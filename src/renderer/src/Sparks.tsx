import { useEffect, useRef } from 'react'
import { newSpark, sparkAlpha, stepSpark, type Spark } from './sparkMotion'

const W = 1120
const H = 640
const STEP = 1 / 30 // 30 images par seconde suffisent et menagent la carte graphique
const DRAW = 1.7 // duree du trace du contour a l'ouverture
const LAP = 0.085 // tours de contour par seconde

function glow(colors: string[], n: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = c.height = n
  const g = c.getContext('2d')
  if (g) {
    const q = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2)
    colors.forEach((k, i) => q.addColorStop(i / (colors.length - 1), k))
    g.fillStyle = q
    g.fillRect(0, 0, n, n)
  }
  return c
}

/** Lueur qui parcourt le contour rouge et pluie legere d'etincelles sur tout le launcher.
    S'eteint quand la fenetre n'est plus active : rien ne tourne pendant que le joueur est en jeu. */
export default function Sparks() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    const g = canvas?.getContext('2d')
    const path = document.querySelector<SVGPathElement>('.v9-contour')
    if (!canvas || !g || !path || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = W * dpr
    canvas.height = H * dpr
    g.scale(dpr, dpr)

    // Contour releve une seule fois, un point par pixel
    const len = Math.floor(path.getTotalLength())
    const pts = Array.from({ length: len }, (_, i) => { const p = path.getPointAtLength(i); return { x: p.x, y: p.y } })
    const top = pts.reduce((best, p, i) => (p.y < (pts[best]?.y ?? H) ? i : best), 0)
    const at = (s: number): { x: number; y: number } => pts[((Math.round(s) % len) + len) % len] ?? { x: 0, y: 0 }
    const ember = glow(['rgba(255,240,200,1)', 'rgba(255,150,50,.75)', 'rgba(230,60,20,.22)', 'rgba(200,30,10,0)'], 64)
    const warm = glow(['rgba(255,120,45,.5)', 'rgba(200,50,20,.18)', 'rgba(160,20,10,0)'], 256)
    const sprite = (im: HTMLCanvasElement, a: number, x: number, y: number, s: number): void => {
      g.globalAlpha = Math.max(0, Math.min(1, a))
      g.drawImage(im, x - s / 2, y - s / 2, s, s)
      g.globalAlpha = 1
    }
    const trail = (from: number, dir: number, n: number, alpha: number): void => {
      for (let i = 0; i < n; i += 6) {
        const a = at(from - dir * i), b = at(from - dir * (i + 6)), k = 1 - i / n
        g.strokeStyle = `rgba(255,${80 + 110 * k},${40 + 80 * k * k},${alpha * k * k})`
        g.lineWidth = 1.4 + 1.2 * k
        g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke()
      }
      const h = at(from)
      sprite(ember, alpha * 0.75, h.x, h.y, 20)
      sprite(warm, alpha * 0.55, h.x, h.y, 110)
    }

    let sparks: Spark[] = []
    let t = 0, last = 0, raf = 0, power = 1
    const awake = (): boolean => !document.hidden && document.hasFocus()
    const chance = (perSecond: number): boolean => Math.random() < perSecond * STEP

    const draw = (): void => {
      g.clearRect(0, 0, W, H)
      g.globalCompositeOperation = 'lighter'
      const heads: number[] = []
      if (t < DRAW + 0.4) {
        const x = Math.min(1, t / DRAW), s = (x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) ** 2) * len / 2
        const fade = Math.min(1, (DRAW + 0.4 - t) / 0.5)
        for (const dir of [1, -1]) { trail(top + dir * s, dir, Math.max(6, Math.min(s, 420)), 0.9 * fade * power); heads.push(top + dir * s) }
      } else {
        const on = Math.min(1, (t - DRAW - 0.4) / 0.8) * 0.7 * power
        for (const o of [0, 0.5]) { const s = top + ((t - DRAW - 0.4) * LAP + o) * len; trail(s, 1, 260, on); heads.push(s) }
      }
      if (awake()) {
        for (const s of heads) { const h = at(s); if (h.y < 60 && chance(6.6)) sparks.push(newSpark(h.x, h.y, 1.2)) }
        if (t > 0.9 && chance(7.2)) { const h = at(top - 60 + Math.random() * 1040); sparks.push(newSpark(h.x, h.y)) }
        // le vent vide le bord droit : quelques etincelles partent aussi de ce cote
        if (t > 0.9 && chance(1)) sparks.push(newSpark(1108, 40 + Math.random() * 240))
      }
      sparks = sparks.filter((s) => stepSpark(s, t, STEP) && s.y < H + 10)
      for (const s of sparks) {
        const k = 1 - s.age / s.life, a = sparkAlpha(s, t) * power
        g.strokeStyle = `rgba(255,${150 + 60 * k},${70 + 60 * k},${a})`
        g.lineWidth = s.size
        g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(s.x - s.vx * 0.085, s.y - s.vy * 0.085); g.stroke()
        sprite(ember, a * 0.75, s.x, s.y, s.size * 6)
      }
    }
    const loop = (now: number): void => {
      raf = 0
      if (now - last >= STEP * 1000 - 4) {
        last = now
        t += STEP
        power = Math.max(0, Math.min(1, power + (awake() ? STEP : -STEP)))
        draw()
      }
      if (power > 0) raf = requestAnimationFrame(loop)
      else { sparks = []; g.clearRect(0, 0, W, H) }
    }
    const wake = (): void => { if (!raf) { power = Math.max(power, STEP); raf = requestAnimationFrame(loop) } }
    wake()
    window.addEventListener('focus', wake)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('focus', wake) }
  }, [])
  return <canvas ref={ref} className="v9-sparks" aria-hidden="true" />
}
