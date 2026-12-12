// Cadence des requetes vers le serveur de la carte, commune a tous les telechargements en parallele.
// Cloudflare limite l'adresse publique r2.dev au NOMBRE de requetes par adresse IP (erreur 1015, HTTP 429) : mesure du
// 2026-12-12, 50 requetes/s passent sans refus, 80/s sont refusees au bout de 9 s. La carte compte surtout de petits
// fichiers : sans cadence, quelques telechargements paralleles depassent la limite meme sur une connexion parfaite.
// - les departs sont espaces ; apres un refus, TOUT LE MONDE attend puis repart un par un (jamais tous ensemble) ;
// - chaque vague de refus divise la cadence par deux, elle remonte ensuite petit a petit.

// Cadence pour r2.dev, sous la limite mesuree ; un domaine personnalise n'a pas cette limite
const R2_DEV_PER_SECOND = 40
const OTHER_PER_SECOND = 200
const MIN_PER_SECOND = 5
const RECOVER_EVERY_MS = 5_000

export function requestsPerSecondFor(url: string): number {
  try { return new URL(url).hostname.endsWith('.r2.dev') ? R2_DEV_PER_SECOND : OTHER_PER_SECOND } catch { return R2_DEV_PER_SECOND }
}

// Attente avant l'essai suivant : double a chaque echec, plafonnee, avec une part de hasard (entre 50 et 100 %) pour que
// les joueurs et les connexions ne reviennent pas tous au meme instant. Jamais moins que le Retry-After du serveur.
export function backoffMs(failures: number, baseMs: number, maxMs: number, retryAfterMs: number | null = null, random: () => number = Math.random): number {
  const full = Math.min(maxMs, baseMs * 2 ** Math.min(failures - 1, 20))
  const jittered = full * (0.5 + random() / 2)
  return Math.round(retryAfterMs === null ? jittered : Math.max(jittered, retryAfterMs + random() * Math.min(1_000, baseMs)))
}

// Retry-After : nombre de secondes ou date HTTP ; null si absent ou illisible
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value?.trim()) return null
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : null
  const date = Date.parse(value)
  return Number.isNaN(date) ? null : Math.max(0, date - now)
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('pause')); return }
    const onAbort = (): void => { clearTimeout(timer); reject(new Error('pause')) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export class RequestPacer {
  private rate: number
  private nextAt = 0
  private blockedUntil = 0
  private waves = 0
  private changedAt = Date.now()

  constructor(private readonly maxRate: number, private readonly baseDelayMs: number, private readonly maxDelayMs: number) { this.rate = maxRate }

  perSecond(): number { return this.rate }
  // Fin de l'attente commune demandee par le serveur (0 ou date passee = personne n'attend)
  pausedUntil(): number { return this.blockedUntil }

  // Attend son tour ; rend l'heure de depart, a redonner a slowDown()
  async turn(signal: AbortSignal): Promise<number> {
    for (;;) {
      const now = Date.now()
      if (now >= this.blockedUntil && now >= this.nextAt) {
        if (this.rate < this.maxRate && now - this.changedAt >= RECOVER_EVERY_MS) { this.rate = Math.min(this.maxRate, this.rate * 1.25); this.changedAt = now }
        // un leger retard des minuteries est rattrape (100 ms au plus), sans jamais partir en rafale
        this.nextAt = Math.max(this.nextAt, now - 100) + 1000 / this.rate
        return now
      }
      await sleep(Math.max(1, Math.max(this.blockedUntil, this.nextAt) - now), signal)
    }
  }

  // Le serveur a refuse une requete partie a startedAt. Les refus d'une meme vague ne comptent qu'une fois.
  // Rend l'attente choisie si c'est une nouvelle vague, sinon null.
  slowDown(startedAt: number, retryAfterMs: number | null): number | null {
    const now = Date.now()
    if (now < this.blockedUntil || startedAt < this.blockedUntil) {
      if (retryAfterMs !== null) this.block(now + retryAfterMs)
      return null
    }
    this.waves++
    this.rate = Math.max(Math.min(MIN_PER_SECOND, this.maxRate), this.rate / 2)
    const wait = backoffMs(this.waves, this.baseDelayMs, this.maxDelayMs, retryAfterMs)
    this.block(now + wait)
    return wait
  }

  success(): void { if (Date.now() >= this.blockedUntil) this.waves = 0 }

  private block(until: number): void {
    this.blockedUntil = Math.max(this.blockedUntil, until)
    this.nextAt = Math.max(this.nextAt, this.blockedUntil)
    this.changedAt = this.blockedUntil
  }
}
