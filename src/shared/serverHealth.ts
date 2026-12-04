import type { ServerStatus } from './contracts'

// Statut du serveur affiche par le launcher, sans « clignotement ».
// Avant : UNE requete ratee (paquet UDP perdu, panel lent une fois) faisait passer le launcher en « Le serveur ne
// repond pas » et remplacait JOUER par REESSAYER, jusqu'au sondage suivant 20 s plus tard. Ici :
// - pickStatus choisit la meilleure source de la ronde (requete A2S directe, serveur sur ce PC, panel) ;
// - ServerHealth n'annonce « hors ligne » qu'apres plusieurs echecs consecutifs OU un long silence (hysteresis),
//   et garde entre-temps le dernier statut en ligne connu.

export type HealthOptions = {
  // rondes ratees d'affilee avant d'annoncer « hors ligne » (le sondage passe toutes les 20 s)
  failuresBeforeOffline: number
  // au-dela de ce temps sans aucune reponse en ligne, « hors ligne » meme si le nombre d'echecs n'est pas atteint
  graceMs: number
}

export const DEFAULT_HEALTH: HealthOptions = { failuresBeforeOffline: 3, graceMs: 90_000 }

export type HealthChange = { from: boolean | null; to: boolean; failures: number }

export class ServerHealth {
  private last: ServerStatus | null = null
  private lastOnlineAt = 0
  private failures = 0
  private shown: boolean | null = null
  private readonly options: HealthOptions

  constructor(options: Partial<HealthOptions> = {}) { this.options = { ...DEFAULT_HEALTH, ...options } }

  // status = resultat brut de la ronde ; renvoie ce qu'il faut afficher, et le changement visible s'il y en a un
  update(status: ServerStatus, now = Date.now()): { status: ServerStatus; change: HealthChange | null } {
    let shown: ServerStatus
    if (status.online) {
      this.failures = 0
      this.last = status
      this.lastOnlineAt = now
      shown = status
    } else {
      this.failures++
      const holding = this.last !== null && this.failures < this.options.failuresBeforeOffline && now - this.lastOnlineAt < this.options.graceMs
      shown = holding && this.last ? this.last : status
    }
    const change = shown.online !== this.shown ? { from: this.shown, to: shown.online, failures: this.failures } : null
    this.shown = shown.online
    return { status: shown, change }
  }

  consecutiveFailures(): number { return this.failures }
}

export type StatusSource = 'a2s' | 'local' | 'panel' | 'none'

// Une ronde : requete directe a l'IP publique, requete sur 127.0.0.1 (PC qui heberge le serveur), etat vu par le
// panel (pont jeu-panel). La requete directe passe d'abord (latence et joueurs exacts), puis le serveur local
// (l'IP publique ne repond souvent pas depuis le PC qui heberge), puis le panel.
export function pickStatus(remote: ServerStatus, local: ServerStatus | null, panel: ServerStatus | null): { status: ServerStatus; source: StatusSource; hostedHere: boolean } {
  if (remote.online) return { status: remote, source: 'a2s', hostedHere: false }
  if (local?.online) return { status: local, source: 'local', hostedHere: true }
  if (panel?.online) return { status: panel, source: 'panel', hostedHere: false }
  return { status: remote, source: 'none', hostedHere: false }
}
