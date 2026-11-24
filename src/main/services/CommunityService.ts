import { app } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_PANEL_URL, type CommunityData, type CommunityFeed } from '../../shared/contracts'
import { communityDataSchema } from '../../shared/validation'

// Lit le flux public du panel du bot (actus, Discord, giveaways, concours). Aucun jeton : ce launcher est
// distribue a tous les joueurs. La derniere reponse valide est gardee sur le disque pour le mode hors ligne.
const MIN_INTERVAL_MS = 60_000

type CacheFile = { fetchedAt: string; data: CommunityData }

export class CommunityService {
  readonly panelUrl = (process.env.VINHEIM_PANEL_URL || DEFAULT_PANEL_URL).replace(/\/$/, '')
  private last: CommunityFeed | null = null
  private lastAttempt = 0
  private pending: Promise<CommunityFeed> | null = null

  private get cacheFile(): string { return path.join(app.getPath('userData'), 'community-cache.json') }

  feed(force = false): Promise<CommunityFeed> {
    // Au plus un appel par minute, meme hors ligne (le statut du serveur relit le flux toutes les 30 s)
    if (!force && this.last && Date.now() - this.lastAttempt < MIN_INTERVAL_MS) return Promise.resolve(this.last)
    this.pending ??= this.load().finally(() => { this.lastAttempt = Date.now(); this.pending = null })
    return this.pending
  }

  private async load(): Promise<CommunityFeed> {
    try {
      const response = await fetch(`${this.panelUrl}/api/public/launcher`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8_000) })
      if (!response.ok) throw new Error(`Panel indisponible (${response.status}).`)
      const data = communityDataSchema.parse(await response.json()) as CommunityData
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
