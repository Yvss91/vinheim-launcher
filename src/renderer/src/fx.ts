// Outils communs aux effets dessines (etincelles, cercle de runes)

/** Halo rond pret a dessiner, du centre vers le bord. */
export function glow(colors: string[], n: number): HTMLCanvasElement {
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

/** Les effets s'arretent quand la fenetre n'est plus active : rien ne tourne pendant le jeu. */
export const isAwake = (): boolean => !document.hidden && document.hasFocus()
