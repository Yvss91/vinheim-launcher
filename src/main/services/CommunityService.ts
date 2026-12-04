import { app } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_PANEL_URL, type CommunityData, type CommunityFeed } from '../../shared/contracts'
import { communityDataSchema } from '../../shared/validation'

// Lit le flux public du panel du bot (actus, Discord, giveaways, concours). Aucun jeton : ce launcher est
// distribue a tous les joueurs. La derniere reponse valide est gardee sur le disque pour le mode hors ligne.
const MIN_INTERVAL_MS = 60_000
// Apres un echec (panel lent, coupure d'une seconde), on ne reste pas une minute sur le cache : nouvel essai 15 s apres
const RETRY_AFTER_FAILURE_MS = 15_000
// Un appel rate est retente une fois tout de suite (1 s plus tard) avant de basculer sur le cache
const LOAD_ATTEMPTS = 2
const LOAD_RETRY_DELAY_MS = 1_000

type CacheFile = { fetchedAt: string; data: CommunityData }

export class CommunityService {
  readonly panelUrl = (process.env.VINHEIM_PANEL_URL || DEFAULT_PANEL_URL).replace(/\/$/, '')
  private last: CommunityFeed | null = null
  private lastAttempt = 0
  private pending: Promise<CommunityFeed> | null = null
  // Derniere reponse fraiche du panel (pas celle du disque) : le statut du serveur s'en sert en secours
  private live: { at: number; data: CommunityData } | null = null

  private get cacheFile(): string { return path.join(app.getPath('userData'), 'community-cache.json') }

  feed(force = false): Promise<CommunityFeed> {
    // Au plus un appel par minute quand le panel repond ; toutes les 15 s seulement apres un echec
    const wait = this.last?.source === 'live' ? MIN_INTERVAL_MS : RETRY_AFTER_FAILURE_MS
    if (!force && this.last && Date.now() - this.lastAttempt < wait) return Promise.resolve(this.last)
    this.pending ??= this.load().finally(() => { this.lastAttempt = Date.now(); this.pending = null })
    return this.pending
  }

  // Donnees du panel recues en direct il y a moins de maxAgeMs (jamais le cache disque, qui peut dater de plusieurs jours)
  recentLive(maxAgeMs: number, now = Date.now()): CommunityData | null {
    return this.live && now - this.live.at <= maxAgeMs ? this.live.data : null
  }

  private async fetchOnce(): Promise<CommunityData> {
    const response = await fetch(`${this.panelUrl}/api/public/launcher`, { headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(8_000) })
    if (!response.ok) throw new Error(`Panel indisponible (${response.status}).`)
    return communityDataSchema.parse(await response.json()) as CommunityData
  }

  private async load(): Promise<CommunityFeed> {
    try {
      let data: CommunityData | null = null
      for (let attempt = 1; !data; attempt++) {
        try { data = await this.fetchOnce() } catch (error) {
          if (attempt >= LOAD_ATTEMPTS) throw error
          await new Promise(resolve => setTimeout(resolve, LOAD_RETRY_DELAY_MS))
        }
      }
      this.live = { at: Date.now(), data }
      const fetchedAt = new Date().toISOString()
      await writeFile(this.cacheFile, JSON.stringify({ fetchedAt, data } satisfies CacheFile), 'utf8').catch(() => undefined)
      this.last = { source: 'live', fetchedAt, panelUrl: this.panelUrl, message: 'Panel Vinheim joint.', data }
      return this.last
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Panel injoignable.'
      const cached = await this.readCache()
      this.last = cached
        ? { source: 'cache', fetchedAt: cached.fetchedAt, panelUrl: this.panelUrl, message: `Hors ligne : dernières infos connues. (${reason})`, data: cached.data }
        : { source: 'none', fetchedAt: null, panelUrl: this.panelUrl, message: `Panel injoignable. (${reason})`, data: null }
      return this.last
    }
  }

  private async readCache(): Promise<CacheFile | null> {
    try {
      const raw = JSON.parse(await readFile(this.cacheFile, 'utf8')) as Partial<CacheFile>
      if (typeof raw.fetchedAt !== 'string') return null
      return { fetchedAt: raw.fetchedAt, data: communityDataSchema.parse(raw.data) as CommunityData }
    } catch { return null }
  }
}
