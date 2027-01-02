import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, statSync } from 'node:fs'
import { mkdir, readFile, rename, rm, rmdir, stat, statfs, writeFile } from 'node:fs/promises'
import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import path from 'node:path'
import type { MapManifest, MapManifestArchive, MapManifestFile, MapProblem, MapRetryReason, MapState } from '../../shared/contracts'
import { allManifestFiles, downloadWork, emptyMapRecord, isGameManaged, localMapRecordSchema, mapStatus, parseMapManifest, planMapDownload, safeRelativePath, type LocalMapRecord } from '../../shared/map'
import { backoffMs, parseRetryAfter, RequestPacer, requestsPerSecondFor, sleep } from './requestPacer'
import { extractTarGzVerified } from './tarGz'

// Telechargement de la map ET du pack de Vinheim (Cloudflare R2 ferme) dans <nanos world>/Server/Assets :
// - liens temporaires signes demandes au site (r2Signer) apres verification du compte et de la whitelist,
//   renouveles automatiquement avant expiration ou en cas de HTTP 403 (apres une pause ou un telechargement lent) ;
// - fichiers directs (map) + archives .tar.gz (pack) telecharges d'abord dans <nanos world>/Server/.vinheim-maj ;
// - chaque fichier/archive s'ecrit en .part avec reprise HTTP Range au meme octet et verification sha256 ;
// - chaque fichier extrait d'une archive est verifie (taille + sha256) ; bascule atomique a la toute fin.

export type R2Signer = {
  manifestUrl(): Promise<{ ok: true; url: string; expiresAt: string } | { ok: false; status: number; error: string }>
  signKeys(keys: string[]): Promise<{ ok: true; urls: Record<string, string>; expiresAt: string } | { ok: false; status: number; error: string }>
}

type RetryOptions = {
  attempts: number
  baseDelayMs: number
  maxDelayMs: number
  stallMs: number
  corruptAttempts: number
}

type Options = {
  manifestUrl: string
  r2Signer?: R2Signer
  gameFolder(): string | null
  stateFile: string
  emit(state: MapState): void
  log(message: string): void
  retry?: Partial<RetryOptions>
  userAgent?: string
  requestsPerSecond?: number
  freeSpace?(folder: string): Promise<number | null>
  fileUrl?(url: string): string
}

const PROGRESS_EVERY_MS = 250
const SPEED_WINDOW_MS = 5_000
// Temps restant mesure sur une minute : un SSD plein s'arrete par moments, et 5 s d'arret affichaient « 33 h restantes »
const ETA_WINDOW_MS = 60_000
const DISK_MARGIN = 256 * 1024 * 1024
const STAGING = '.vinheim-maj'
// Mesure du 2027-01-02 sur le vrai R2 : chaque fichier coute environ 190 ms d'aller-retour, quelle que soit sa taille. A 6 a
// la fois, on plafonne a 35 fichiers/s : des minutes a 99 % pour quelques Mo. Les petits passent donc nombreux a la fois,
// EN MEME TEMPS que les gros (qui remplissent la connexion), au lieu d'etre tous gardes pour la fin.
const DOWNLOAD_CONCURRENCY = 64
const BIG_FILE = 1024 * 1024
const BIG_CONCURRENCY = 6
// Au-dela de BIG_CONCURRENCY, un gros fichier de plus seulement si l'ensemble des gros en cours reste sous ce poids
const BIG_INFLIGHT_BYTES = 48 * 1024 * 1024
const SIGN_BIG_AHEAD = 40
const SIGNED_REQUESTS_PER_SECOND = 400
const ADOPT_CONCURRENCY = 6
const FILE_ROUNDS = 3
const BUSY_GIVE_UP_MS = 30 * 60_000
const MAX_RETRY_AFTER_MS = 10 * 60_000
const STAGING_SAVE_MS = 2_000
const MANIFEST_ATTEMPTS = 3
const MANIFEST_BUSY_ATTEMPTS = 8
const SIGN_BATCH_SIZE = 400
const SIGN_REFRESH_MARGIN_MS = 120_000
const MAX_SIGN_REFRESHES_PER_ITEM = 4
const DEFAULT_RETRY: RetryOptions = { attempts: 10, baseDelayMs: 2_000, maxDelayMs: 60_000, stallMs: 30_000, corruptAttempts: 3 }
const DEFAULT_USER_AGENT = 'VinheimLauncher'

class CorruptError extends Error {}
class DiskFullError extends Error { constructor(public needBytes: number) { super('Disque plein') } }
class SlowDownError extends Error { constructor(public waitMs: number | null) { super('Serveur occupé (HTTP 429)') } }
class HttpError extends Error { constructor(public status: number, public waitMs: number | null) { super(`HTTP ${status}`) } }
class GiveUpError extends Error { constructor(public reason: MapProblem, message: string) { super(message) } }

type StagingRecord = { version: string; files: Record<string, { size: number; sha256: string }> }

type Transfer = {
  signal: AbortSignal
  pacer: RequestPacer
  lastByteAt: number
  onBytes(bytes: number): void
  onLost(bytes: number): void
  onWait(wait: { until: number; reason: MapRetryReason } | undefined): void
}

// Cache de liens R2 signes avec renouvellement automatique par lots avant expiration ou sur HTTP 403.
// Chaque demande au site est completee jusqu'a SIGN_BATCH_SIZE avec les fichiers suivants de la liste : sans cela, chaque
// petit fichier coute une demande, et le site refuse au-dela d'un certain nombre par minute (HTTP 429, « Serveur tres demande »).
class SignedUrlCache {
  private readonly urls = new Map<string, { url: string; expiresAt: number }>()
  private pendingKeys = new Set<string>()
  private inflight: Promise<void> | null = null

  constructor(private readonly signer: R2Signer, private readonly log: (m: string) => void, private readonly upcoming: (max: number) => string[]) {}

  private fresh(key: string): boolean {
    const entry = this.urls.get(key)
    return !!entry && entry.expiresAt - Date.now() > SIGN_REFRESH_MARGIN_MS
  }

  async prefetch(): Promise<void> { await this.signBatch([]) }

  async getUrl(key: string, forceRefresh = false): Promise<string> {
    if (forceRefresh) this.urls.delete(key)
    else if (this.fresh(key)) return this.urls.get(key)!.url
    // Une demande a la fois ; si elle se terminait juste a cet instant, la cle part dans la suivante
    for (let attempt = 0; attempt < 3; attempt++) {
      this.pendingKeys.add(key)
      this.inflight ??= this.flush().finally(() => { this.inflight = null })
      await this.inflight
      const entry = this.urls.get(key)
      if (entry) return entry.url
    }
    throw new GiveUpError('manifest', `Lien introuvable pour ${key}.`)
  }

  private async flush(): Promise<void> {
    while (this.pendingKeys.size > 0) {
      const batch = [...this.pendingKeys].slice(0, SIGN_BATCH_SIZE)
      for (const k of batch) this.pendingKeys.delete(k)
      // Deja obtenues par le paquet precedent : rien a redemander
      const missing = batch.filter(k => !this.fresh(k))
      if (missing.length) await this.signBatch(missing)
    }
  }

  private async signBatch(wanted: string[]): Promise<void> {
    const batch = [...new Set([...wanted, ...this.upcoming(SIGN_BATCH_SIZE).filter(key => !this.fresh(key))])].slice(0, SIGN_BATCH_SIZE)
    if (!batch.length) return
    const res = await this.signer.signKeys(batch)
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new GiveUpError('auth', res.error || 'Accès réservé aux joueurs whitelistés.')
      }
      if (res.status === 429) {
        throw new SlowDownError(5_000)
      }
      throw new HttpError(res.status || 503, null)
    }
    const exp = Date.parse(res.expiresAt) || (Date.now() + 10 * 60_000)
    for (const [k, url] of Object.entries(res.urls)) {
      this.urls.set(k, { url, expiresAt: exp })
    }
    this.log(`Map : ${Object.keys(res.urls).length} lien(s) R2 renouvelé(s).`)
  }
}

export class MapService {
  private state: MapState
  private manifest: MapManifest | null = null
  private abort: AbortController | null = null
  private readonly retry: RetryOptions

  constructor(private readonly options: Options) {
    this.state = (options.r2Signer || options.manifestUrl) ? { status: 'checking' } : { status: 'disabled' }
    this.retry = { ...DEFAULT_RETRY, ...options.retry }
  }

  current(): MapState { return this.state }
  folder(): string | null { const game = this.options.gameFolder(); return game ? path.join(game, 'Server') : null }
  busy(): boolean { return this.abort !== null }

  private set(state: MapState): MapState { this.state = state; this.options.emit(state); return state }

  private async readRecord(): Promise<LocalMapRecord> {
    try { return localMapRecordSchema.parse(JSON.parse(await readFile(this.options.stateFile, 'utf8'))) } catch { return emptyMapRecord() }
  }

  private async writeRecord(record: LocalMapRecord): Promise<void> { await writeJson(this.options.stateFile, record) }

  private async plan(
    manifest: MapManifest,
    record: LocalMapRecord,
    folder: string,
    known?: Map<string, DiskStat | null>
  ): Promise<{ files: MapManifestFile[]; archives: MapManifestArchive[]; bytes: number }> {
    const all = allManifestFiles(manifest)
    const stats = known ?? await statAll(folder, all.map(file => file.path))
    return planMapDownload(manifest, record, file => stats.get(file)?.size ?? null, file => stats.get(file)?.mtime ?? null)
  }

  async check(fresh = true): Promise<MapState> {
    if (!this.options.r2Signer && !this.options.manifestUrl) return this.set({ status: 'disabled' })
    if (this.abort) return this.state
    const folder = this.folder()
    if (!folder) return this.set({ status: 'error', reason: 'nogame', message: 'Installe nanos world Playtest sur Steam.', folder: null })
    if (!fresh && this.manifest) return this.compare(this.manifest, folder)
    this.set({ status: 'checking' })
    let raw: unknown
    try {
      let targetUrl = this.options.manifestUrl
      if (this.options.r2Signer) {
        const signed = await this.options.r2Signer.manifestUrl()
        if (!signed.ok) {
          if (signed.status === 401 || signed.status === 403) {
            this.options.log(`Map : accès refusé (${signed.status} : ${signed.error})`)
            return this.set({ status: 'error', reason: 'auth', message: signed.error || 'Connecte ton compte whitelisté pour télécharger.', folder })
          }
          this.options.log(`Map : impossible d'obtenir le lien du manifeste (${signed.status} : ${signed.error})`)
          return this.set({ status: 'error', reason: signed.status === 0 ? 'network' : 'manifest', message: signed.error || 'Le serveur de la carte ne répond pas.', folder })
        }
        targetUrl = this.options.fileUrl ? this.options.fileUrl(signed.url) : signed.url
      }
      const response = await this.fetchManifest(targetUrl)
      if (response.status === 404) {
        this.options.log('Map : aucun manifeste publie (404), telechargement de la carte desactive')
        return this.set({ status: 'disabled' })
      }
      if (!response.ok) {
        this.options.log(`Map : manifeste HTTP ${response.status}`)
        return this.set({ status: 'error', reason: 'manifest', message: 'Le serveur de la carte ne répond pas correctement. Réessaie dans quelques minutes.', folder })
      }
      raw = await response.json()
    } catch (error) {
      this.options.log(`Map : manifeste injoignable (${String(error)})`)
      return this.set({ status: 'error', reason: 'network', message: 'Vérifie ta connexion internet.', folder })
    }
    const parsed = parseMapManifest(raw, !this.options.r2Signer)
    if (!parsed.ok) return this.set({ status: 'error', reason: 'manifest', message: parsed.message, folder })
    this.manifest = parsed.manifest
    return this.compare(parsed.manifest, folder)
  }

  private userAgent(): string { return this.options.userAgent ?? DEFAULT_USER_AGENT }

  private async fetchManifest(url: string): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      let retryAfter: number | null = null
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(15_000), cache: 'no-store', headers: { 'User-Agent': this.userAgent() } })
        const attempts = response.status === 429 ? MANIFEST_BUSY_ATTEMPTS : MANIFEST_ATTEMPTS
        if (attempt >= attempts || !isTransient(response.status)) return response
        retryAfter = retryAfterOf(response.headers.get('retry-after'))
        this.options.log(`Map : manifeste HTTP ${response.status}, nouvel essai ${attempt + 1}/${attempts}`)
        await response.body?.cancel().catch(() => undefined)
      } catch (error) {
        if (attempt >= MANIFEST_ATTEMPTS) throw error
        this.options.log(`Map : manifeste injoignable (${String(error)}), nouvel essai ${attempt + 1}/${MANIFEST_ATTEMPTS}`)
      }
      const wait = backoffMs(attempt, this.retry.baseDelayMs, this.retry.maxDelayMs, retryAfter)
      await new Promise(resolve => setTimeout(resolve, wait))
    }
  }

  private async compare(manifest: MapManifest, folder: string): Promise<MapState> {
    const record = await this.readRecord()
    const allFiles = allManifestFiles(manifest)
    await this.adopt(manifest, allFiles, record, folder)
    const stats = await statAll(folder, allFiles.map(file => file.path))
    await this.recheckTouched(allFiles, record, folder, stats)
    const plan = await this.plan(manifest, record, folder, stats)
    const status = mapStatus(record, plan)
    const base = { version: manifest.version, name: manifest.name, folder }
    if (status === 'ready') {
      if (record.version !== manifest.version) await this.writeRecord({ ...record, version: manifest.version })
      return this.set({ status: 'ready', ...base })
    }
    const itemCount = plan.files.length + plan.archives.reduce((s, a) => s + a.files.length, 0)
    return this.set({ status, ...base, installed: record.version, downloadBytes: plan.bytes, files: itemCount })
  }

  private async adopt(
    manifest: MapManifest,
    allFiles: Array<{ path: string; size: number; sha256: string }>,
    record: LocalMapRecord,
    folder: string
  ): Promise<void> {
    const old = path.dirname(folder)
    const at = (root: string, file: string): string => path.join(root, ...file.split('/'))
    const migrating = record.root !== 'Server'
    if (migrating) { record.legacy = record.files; record.files = {}; record.root = 'Server' }
    const legacy = record.legacy ?? {}
    const names = Object.keys(legacy).filter(file => safeRelativePath(file) === file)
    const found = await statAll(old, names)
    let moved = 0
    if (names.length) {
      for (const file of allFiles) {
        const known = legacy[file.path]
        const from = found.get(file.path)
        if (!known || !from || known.sha256 !== file.sha256 || from.size !== file.size) continue
        if (known.mtime !== undefined && Math.abs(from.mtime - known.mtime) > 2000) continue
        try {
          await mkdir(path.dirname(at(folder, file.path)), { recursive: true })
          await rename(at(old, file.path), at(folder, file.path))
          record.files[file.path] = { size: file.size, sha256: file.sha256, mtime: from.mtime }
          found.set(file.path, null)
          moved++
        } catch { /* jeu ouvert */ }
      }
    }

    const target = await statAll(folder, allFiles.filter(file => !record.files[file.path]).map(file => file.path))
    const present = allFiles.filter(file => target.get(file.path)?.size === file.size)
    const totalBytes = present.reduce((sum, file) => sum + file.size, 0)
    let doneBytes = 0
    let lastEmit = 0
    let kept = 0
    let next = 0
    const read = async (): Promise<void> => { while (next < present.length) {
      const file = present[next++]!
      const now = Date.now()
      if (now - lastEmit >= PROGRESS_EVERY_MS) { lastEmit = now; this.set({ status: 'scanning', version: manifest.version, name: manifest.name, folder, doneBytes, totalBytes }) }
      try {
        if ((await hashOf(at(folder, file.path))).digest('hex') === file.sha256) { record.files[file.path] = { size: file.size, sha256: file.sha256, mtime: target.get(file.path)?.mtime }; kept++ }
      } catch { /* illisible : il sera retelecharge */ }
      doneBytes += file.size
    } }
    await Promise.all(Array.from({ length: ADOPT_CONCURRENCY }, () => read()))

    if (names.length) {
      const wanted = new Map(allFiles.map(file => [file.path, file.sha256]))
      const left: LocalMapRecord['files'] = {}
      for (const file of names) {
        if (!found.get(file)) continue
        if (wanted.get(file) === legacy[file]!.sha256 && !record.files[file]) { left[file] = legacy[file]!; continue }
        try { await rm(at(old, file), { force: true }) } catch { left[file] = legacy[file]! }
      }
      await removeEmptyFolders(old, names)
      if (Object.keys(left).length) record.legacy = left
      else delete record.legacy
      this.options.log(`Map : rangée dans le dossier du jeu (${moved} fichier(s) déplacé(s), ${kept} déjà reçu(s) par le jeu, ${Object.keys(left).length} en attente).`)
    } else delete record.legacy
    if (migrating) await rm(path.join(old, STAGING), { recursive: true, force: true }).catch(() => undefined)
    if (migrating || names.length || kept) await this.writeRecord(record)
  }

  private async recheckTouched(
    allFiles: Array<{ path: string; size: number; sha256: string }>,
    record: LocalMapRecord,
    folder: string,
    stats: Map<string, DiskStat | null>
  ): Promise<void> {
    let changed = false
    for (const file of allFiles) {
      const known = record.files[file.path]
      if (!known || known.sha256 !== file.sha256 || known.size !== file.size || known.mtime === undefined) continue
      const disk = stats.get(file.path)
      if (isGameManaged(file.path) || !disk || disk.size !== file.size || Math.abs(disk.mtime - known.mtime) <= 2000) continue
      const intact = (await hashOf(path.join(folder, ...file.path.split('/')))).digest('hex') === file.sha256
      if (intact) record.files[file.path] = { ...known, mtime: disk.mtime }
      else delete record.files[file.path]
      changed = true
    }
    if (changed) await this.writeRecord(record)
  }

  async verify(): Promise<MapState> {
    if (this.abort) return this.state
    if (!this.manifest) await this.check()
    const manifest = this.manifest
    const folder = this.folder()
    if (!manifest || !folder) return this.state
    const controller = new AbortController()
    this.abort = controller
    const base = { version: manifest.version, name: manifest.name, folder }
    try {
      const record = await this.readRecord()
      const allFiles = allManifestFiles(manifest)
      const installed = allFiles.filter(file => { const known = record.files[file.path]; return known && known.sha256 === file.sha256 && known.size === file.size })
      const totalBytes = installed.reduce((sum, file) => sum + file.size, 0)
      let doneBytes = 0
      let lastEmit = 0
      this.set({ status: 'scanning', ...base, doneBytes, totalBytes })
      let bad = 0
      for (const file of installed) {
        const target = path.join(folder, ...file.path.split('/'))
        const disk = statOf(target)
        const managed = !!disk && isGameManaged(file.path)
        let ok = managed || (!!disk && disk.size === file.size)
        if (managed) doneBytes += file.size
        else if (ok) {
          const hash = createHash('sha256')
          await new Promise<void>((resolve, reject) => {
            createReadStream(target).on('data', chunk => {
              hash.update(chunk); doneBytes += chunk.length
              const now = Date.now()
              if (now - lastEmit >= PROGRESS_EVERY_MS) { lastEmit = now; this.set({ status: 'scanning', ...base, doneBytes, totalBytes }) }
            }).on('end', () => resolve()).on('error', reject)
          })
          ok = hash.digest('hex') === file.sha256
        } else doneBytes += file.size
        if (ok) record.files[file.path] = { size: file.size, sha256: file.sha256, mtime: disk?.mtime }
        else { delete record.files[file.path]; bad++ }
      }
      await this.writeRecord(record)
      this.options.log(`Map : vérification complète, ${installed.length} fichier(s), ${bad} à retélécharger.`)
    } catch (error) {
      this.options.log(`Map : vérification interrompue (${String(error)})`)
    } finally { this.abort = null }
    return this.check()
  }

  pause(): void { this.abort?.abort() }

  async download(): Promise<MapState> {
    if (this.abort) return this.state
    if (!this.manifest || this.state.status === 'error' || this.state.status === 'checking') await this.check()
    const manifest = this.manifest
    const folder = this.folder()
    if (!manifest || !folder || this.state.status === 'ready' || this.state.status === 'disabled' || this.state.status === 'error') return this.state
    const controller = new AbortController()
    this.abort = controller
    const base = { version: manifest.version, name: manifest.name, folder }
    const record = await this.readRecord()
    const plan = await this.plan(manifest, record, folder)
    const stagingDir = path.join(folder, STAGING)
    const stagingFile = path.join(stagingDir, 'etat.json')
    const archivesDir = path.join(stagingDir, '.archives')

    let staging = await readStaging(stagingFile)
    if (!staging || staging.version !== manifest.version) {
      await rm(stagingDir, { recursive: true, force: true })
      staging = { version: manifest.version, files: {} }
    }
    const stage: StagingRecord = staging
    await writeJson(stagingFile, stage)

    const stagedPath = (rel: string): string => path.join(stagingDir, ...rel.split('/'))
    const isFileStaged = (file: { path: string; size: number; sha256: string }): boolean => {
      const known = stage.files[file.path]
      return !!known && known.sha256 === file.sha256 && known.size === file.size && statOf(stagedPath(file.path))?.size === file.size
    }
    const isArchiveStaged = (arc: MapManifestArchive): boolean => arc.files.every(f => isFileStaged(f))
    const archiveFilePath = (arc: MapManifestArchive): string => path.join(archivesDir, arc.key.replace(/[^A-Za-z0-9._-]/g, '_'))

    // Archive complete laissee par une pause ou une fermeture pendant la decompression : reprise comme un .part entier (reverifie)
    for (const arc of plan.archives) {
      const complete = archiveFilePath(arc)
      if (!isArchiveStaged(arc) && statOf(complete)) await rename(complete, `${complete}.part`).catch(() => undefined)
    }

    // Progression : deja verifie + deja en .part + ce qui arrive
    let done =
      plan.files.reduce((sum, file) => sum + (isFileStaged(file) ? file.size : Math.min(file.size, statOf(`${stagedPath(file.path)}.part`)?.size ?? 0)), 0) +
      plan.archives.reduce((sum, arc) => sum + (isArchiveStaged(arc) ? arc.size : Math.min(arc.size, statOf(`${archiveFilePath(arc)}.part`)?.size ?? 0)), 0)

    const filesIn = (archives: MapManifestArchive[]): number => archives.reduce((sum, arc) => sum + arc.files.length, 0)
    const stagedArchives = plan.archives.filter(isArchiveStaged)
    const totalRequests = plan.files.length + plan.archives.length
    let doneRequests = plan.files.filter(isFileStaged).length + stagedArchives.length
    const totalExtracted = filesIn(plan.archives)
    let extracted = filesIn(stagedArchives)
    const totalWork = downloadWork(plan.bytes, totalRequests, totalExtracted)
    const workDone = (): number => downloadWork(done, doneRequests, extracted)
    const advance = (): { percent: number; filesLeft: number } => ({
      percent: totalWork > 0 ? Math.max(0, Math.min(100, Math.floor((workDone() / totalWork) * 100))) : 0,
      filesLeft: totalRequests - doneRequests + totalExtracted - extracted
    })
    const samples: Array<[number, number]> = [[Date.now(), done]]
    const workSamples: Array<[number, number]> = [[Date.now(), workDone()]]
    let lastEmit = 0
    const waits = new Map<number, { until: number; reason: MapRetryReason }>()
    let active = 0
    let transfer: Omit<Transfer, 'onWait'> | null = null
    const waiting = (): { retryInSeconds: number; retryReason: MapRetryReason } | null => {
      const pausedFor = (transfer?.pacer.pausedUntil() ?? 0) - Date.now()
      if (transfer && pausedFor > 0 && Date.now() - transfer.lastByteAt >= 1_000) return { retryInSeconds: Math.ceil(pausedFor / 1000), retryReason: 'busy' }
      // Tous attendent, ou la plupart et plus un octet n'arrive (une connexion figee ne doit pas cacher la coupure)
      const silent = !!transfer && Date.now() - transfer.lastByteAt >= 1_000
      if (!waits.size || waits.size < (silent ? active / 2 : active)) return null
      const first = [...waits.values()].reduce((a, b) => b.until < a.until ? b : a)
      return { retryInSeconds: Math.max(1, Math.ceil((first.until - Date.now()) / 1000)), retryReason: first.reason }
    }
    // Temps restant compte en octets ET en fichiers (downloadWork) : des milliers de petits fichiers pesent peu mais prennent du temps
    const speed = (): { bytesPerSecond: number; secondsLeft?: number } => {
      const now = Date.now()
      while (samples.length > 2 && now - samples[0]![0] > SPEED_WINDOW_MS) samples.shift()
      const [t0, b0] = samples[0]!
      if (now - t0 < 500) return { bytesPerSecond: 0 }
      while (workSamples.length > 2 && now - workSamples[0]![0] > ETA_WINDOW_MS) workSamples.shift()
      const [t1, w1] = workSamples[0]!
      const work = (workDone() - w1) / ((now - t1) / 1000)
      return { bytesPerSecond: Math.max(0, Math.round((done - b0) / ((now - t0) / 1000))), ...(work > 0 ? { secondsLeft: Math.max(1, Math.ceil((totalWork - workDone()) / work)) } : {}) }
    }
    const progress = (force = false): void => {
      const now = Date.now()
      if (!force && now - lastEmit < PROGRESS_EVERY_MS) return
      lastEmit = now
      samples.push([now, done])
      if (now - workSamples.at(-1)![0] >= 1_000) workSamples.push([now, workDone()])
      const wait = waiting()
      this.set({ status: 'downloading', ...base, doneBytes: done, totalBytes: plan.bytes, ...advance(), ...(wait ? { bytesPerSecond: 0, ...wait } : speed()) })
    }
    let ticker: NodeJS.Timeout | undefined

    try {
      // Place disque : octets restants a telecharger + taille decompressee des archives + marge
      const remaining = plan.bytes - done
      const extraExtract = plan.archives.filter(a => !isArchiveStaged(a)).reduce((s, a) => s + a.files.reduce((fs, f) => fs + f.size, 0), 0)
      const free = await (this.options.freeSpace ?? freeSpaceOf)(path.dirname(folder))
      if (free !== null && free < remaining + extraExtract + DISK_MARGIN) throw new DiskFullError(remaining + extraExtract + DISK_MARGIN - free)

      progress(true)
      const allPlannedFiles: Array<{ path: string; size: number; sha256: string }> = [
        ...plan.files,
        ...plan.archives.flatMap(a => a.files)
      ]
      for (const file of allPlannedFiles) {
        const target = path.join(folder, ...file.path.split('/'))
        if (!target.startsWith(path.join(folder, 'Assets') + path.sep)) throw new GiveUpError('manifest', `Chemin refusé : ${file.path}`)
      }

      type WorkItem =
        | { kind: 'file'; key: string; size: number; sha256: string; staticUrl?: string; file: MapManifestFile }
        | { kind: 'archive'; key: string; size: number; sha256: string; archive: MapManifestArchive }

      const todo: WorkItem[] = [
        ...plan.files.filter(f => !isFileStaged(f)).map((file): WorkItem => ({ kind: 'file', key: file.path, size: file.size, sha256: file.sha256, staticUrl: file.url, file })),
        ...plan.archives.filter(a => !isArchiveStaged(a)).map((archive): WorkItem => ({ kind: 'archive', key: archive.key, size: archive.size, sha256: archive.sha256, archive }))
      ].sort((a, b) => b.size - a.size)

      const big = todo.filter(item => item.size >= BIG_FILE)
      const small = todo.filter(item => item.size < BIG_FILE)
      let nextBig = 0
      let nextSmall = 0
      let bigActive = 0
      let bigBytes = 0
      const running = new Set<WorkItem>()
      // Prochain fichier a prendre, ou null s'il faut attendre qu'une place se libere
      const take = (): WorkItem | null => {
        const candidate = big[nextBig]
        if (candidate && (bigActive < BIG_CONCURRENCY || bigBytes + candidate.size <= BIG_INFLIGHT_BYTES)) { nextBig++; return candidate }
        return small[nextSmall] ? small[nextSmall++]! : null
      }
      // Fichiers en cours (peut-etre sans lien encore), puis les suivants des deux listes
      const upcoming = (max: number): string[] => {
        const ahead = [...running, ...big.slice(nextBig, nextBig + SIGN_BIG_AHEAD)]
        return [...ahead, ...small.slice(nextSmall, nextSmall + max)].map(item => item.key)
      }
      const urlCache = this.options.r2Signer ? new SignedUrlCache(this.options.r2Signer, this.options.log, upcoming) : null
      if (urlCache && todo.length) {
        // Pre-signer le premier lot pour demarrer immediatement a plein debit
        await urlCache.prefetch()
      }

      const resolveUrl = async (item: WorkItem, forceRefresh = false): Promise<string> => {
        if (urlCache) {
          const signed = await urlCache.getUrl(item.key, forceRefresh)
          return this.options.fileUrl ? this.options.fileUrl(signed) : signed
        }
        if (item.kind === 'file' && item.staticUrl) {
          return this.options.fileUrl ? this.options.fileUrl(item.staticUrl) : item.staticUrl
        }
        throw new GiveUpError('manifest', `Pas d’URL pour ${item.key}.`)
      }

      const rate = this.options.requestsPerSecond ?? (urlCache
        ? SIGNED_REQUESTS_PER_SECOND
        : Math.min(...new Set(todo.filter(i => i.kind === 'file' && i.staticUrl).map(i => requestsPerSecondFor((i as { staticUrl: string }).staticUrl))), Infinity))
      const workers = new AbortController()
      const onPause = (): void => workers.abort()
      controller.signal.addEventListener('abort', onPause, { once: true })
      if (controller.signal.aborted) workers.abort()
      const shared: Omit<Transfer, 'onWait'> = {
        signal: workers.signal,
        pacer: new RequestPacer(rate, this.retry.baseDelayMs, this.retry.maxDelayMs),
        lastByteAt: Date.now(),
        onBytes: bytes => { shared.lastByteAt = Date.now(); done += bytes; progress() },
        onLost: lost => { done -= lost }
      }
      transfer = shared
      const rounds = new Map<string, number>()
      let failure: unknown = null
      let saving: Promise<void> | null = null
      let saved = Date.now()
      ticker = setInterval(() => progress(), 1_000)

      const run = async (item: WorkItem, id: number): Promise<void> => {
        const startedAt = Date.now()
        const itemTransfer: Transfer = {
          ...shared,
          get lastByteAt() { return shared.lastByteAt },
          onWait: wait => {
            if (wait) waits.set(id, wait); else waits.delete(id)
            progress(true)
          }
        }
        try {
          if (item.kind === 'file') {
            const destination = stagedPath(item.file.path)
            await mkdir(path.dirname(destination), { recursive: true })
            await this.fetchWithRetry(item.key, item.size, item.sha256, destination, force => resolveUrl(item, force), !!urlCache, itemTransfer)
            stage.files[item.file.path] = { size: item.file.size, sha256: item.file.sha256 }
          } else {
            const arcDest = archiveFilePath(item.archive)
            await mkdir(archivesDir, { recursive: true })
            await this.fetchWithRetry(item.key, item.size, item.sha256, arcDest, force => resolveUrl(item, force), !!urlCache, itemTransfer)
            let fromArchive = 0
            try {
              await extractTarGzVerified(arcDest, stagingDir, item.archive.files, workers.signal, () => { fromArchive++; extracted++; progress() })
            } catch (extractErr) {
              extracted -= fromArchive
              // Pause pendant la decompression : l'archive, complete, reste pour la reprise
              if (workers.signal.aborted) return
              await rm(arcDest, { force: true }).catch(() => undefined)
              throw new GiveUpError('corrupt', `Archive ${item.key} corrompue : ${String(extractErr)}`)
            }
            await rm(arcDest, { force: true }).catch(() => undefined)
            for (const f of item.archive.files) {
              stage.files[f.path] = { size: f.size, sha256: f.sha256 }
            }
          }
        } catch (error) {
          waits.delete(id)
          if (workers.signal.aborted) return
          if (error instanceof GiveUpError && error.reason === 'auth') {
            failure = error; workers.abort(); return
          }
          const alive = shared.lastByteAt > startedAt && Date.now() - shared.lastByteAt < this.retry.maxDelayMs + this.retry.stallMs
          if (!(error instanceof GiveUpError) || !alive) { failure = error; workers.abort(); return }
          if (error.reason === 'corrupt') { failure ??= error; return }
          const round = (rounds.get(item.key) ?? 1) + 1
          rounds.set(item.key, round)
          if (round <= FILE_ROUNDS) { this.options.log(`Map : ${item.key} remis en fin de liste (passage ${round}/${FILE_ROUNDS}).`); (item.size >= BIG_FILE ? big : small).push(item) }
          else failure ??= error
          return
        }
        doneRequests++
        if (!saving && Date.now() - saved >= STAGING_SAVE_MS) saving = writeJson(stagingFile, stage).catch(() => undefined).finally(() => { saved = Date.now(); saving = null })
      }
      try {
        await new Promise<void>((resolve, reject) => {
          let id = 0
          // Chaque fichier termine laisse sa place aux suivants
          const pump = (): void => {
            while (active < DOWNLOAD_CONCURRENCY && !workers.signal.aborted) {
              const item = take()
              if (!item) break
              const isBig = item.size >= BIG_FILE
              active++; running.add(item)
              if (isBig) { bigActive++; bigBytes += item.size }
              run(item, id++).then(() => {
                active--; running.delete(item)
                if (isBig) { bigActive--; bigBytes -= item.size }
                pump()
              }).catch(reject)
            }
            if (!active) resolve()
          }
          pump()
        })
      } finally {
        controller.signal.removeEventListener('abort', onPause)
        await saving
        await writeJson(stagingFile, stage).catch(() => undefined)
      }
      if (failure) throw failure
      if (controller.signal.aborted) throw new Error('pause')
      clearInterval(ticker)

      // Tout est la et verifie : bascule atomique vers le dossier du jeu
      const totalFiles = allPlannedFiles.length
      this.set({ status: 'verifying', ...base, doneFiles: 0, totalFiles })
      const ready = await statAll(stagingDir, allPlannedFiles.map(file => file.path))
      for (const file of allPlannedFiles) {
        if (ready.get(file.path)?.size !== file.size) throw new GiveUpError('corrupt', `Fichier manquant avant la bascule : ${file.path}`)
      }
      for (const dir of new Set(allPlannedFiles.map(file => path.dirname(path.join(folder, ...file.path.split('/')))))) await mkdir(dir, { recursive: true })
      let moved = 0
      let swapEmit = Date.now()
      try {
        // Un par un : mesure sur Windows, 1 600 renommages prennent 0,7 s ainsi et 8,7 s a 16 a la fois
        for (const file of allPlannedFiles) {
          await rename(stagedPath(file.path), path.join(folder, ...file.path.split('/')))
          // Le renommage garde la date du fichier : pas besoin de la relire
          record.files[file.path] = { size: file.size, sha256: file.sha256, mtime: ready.get(file.path)?.mtime }
          moved++
          if (Date.now() - swapEmit >= PROGRESS_EVERY_MS) { swapEmit = Date.now(); this.set({ status: 'verifying', ...base, doneFiles: moved, totalFiles }) }
        }
      } catch (error) {
        // Ce qui est deja en place est retenu : l'essai suivant ne le retelecharge pas
        await this.writeRecord(record).catch(() => undefined)
        throw error
      }
      const wanted = new Set(allManifestFiles(manifest).map(file => file.path))
      for (const old of Object.keys(record.files)) {
        if (wanted.has(old)) continue
        const stale = path.join(folder, ...old.split('/'))
        if (stale.startsWith(path.join(folder, 'Assets') + path.sep)) await rm(stale, { force: true })
        delete record.files[old]
      }
      record.version = manifest.version
      await this.writeRecord(record)
      await rm(stagingDir, { recursive: true, force: true })
      this.options.log(`Map ${manifest.version} installée (${allPlannedFiles.length} fichier(s)).`)
      return this.set({ status: 'ready', ...base })
    } catch (error) {
      if (controller.signal.aborted) return this.set({ status: 'paused', ...base, doneBytes: done, totalBytes: plan.bytes, ...advance(), bytesPerSecond: 0 })
      this.options.log(`Map : téléchargement interrompu (${String(error)})`)
      if (error instanceof DiskFullError) return this.set({ status: 'error', reason: 'disk', needBytes: error.needBytes, message: 'Pas assez de place sur le disque.', folder })
      if (error instanceof GiveUpError) return this.set({ status: 'error', reason: error.reason, message: error.message, folder })
      return this.set({ status: 'error', reason: 'network', message: 'Vérifie ta connexion internet.', folder })
    } finally { clearInterval(ticker); this.abort = null }
  }

  private async fetchWithRetry(
    label: string,
    size: number,
    sha256: string,
    destination: string,
    getUrl: (forceRefresh: boolean) => Promise<string>,
    canRefreshUrl: boolean,
    transfer: Transfer
  ): Promise<void> {
    const { signal, pacer } = transfer
    const began = Date.now()
    let fails = 0
    let corruptFails = 0
    let signRefreshes = 0
    let forceRefresh = false
    let best = statOf(`${destination}.part`)?.size ?? 0
    for (;;) {
      let sentAt = 0
      try {
        const url = await getUrl(forceRefresh)
        forceRefresh = false
        await fetchResumable({ path: label, size, sha256, url }, destination, this.retry.stallMs, this.userAgent(), transfer, async () => { sentAt = await pacer.turn(signal) })
        return
      } catch (error) {
        if (signal.aborted) throw error
        if (isDiskFull(error)) throw new DiskFullError(size)
        if (error instanceof GiveUpError) throw error
        if (error instanceof CorruptError) {
          corruptFails++
          best = 0
          this.options.log(`Map : ${label} abîmé (${corruptFails}/${this.retry.corruptAttempts}), retéléchargement.`)
          if (corruptFails >= this.retry.corruptAttempts) throw new GiveUpError('corrupt', `Le fichier ${label} arrive abîmé à chaque fois. Réessaie plus tard.`)
          continue
        }
        if (error instanceof SlowDownError) {
          const wait = pacer.slowDown(sentAt, error.waitMs)
          if (wait !== null) this.options.log(`Map : le serveur demande de ralentir (HTTP 429), reprise dans ${Math.round(wait / 1000)} s à ${Math.round(pacer.perSecond())} requêtes/s.`)
          if (Date.now() - Math.max(began, transfer.lastByteAt) > BUSY_GIVE_UP_MS) throw new GiveUpError('manifest', 'Le serveur de la carte est surchargé. Réessaie dans quelques minutes.')
          continue
        }
        // Lien R2 signe expire (HTTP 403) : on le renouvelle immediatement et on reprend au meme octet
        if (error instanceof HttpError && error.status === 403 && canRefreshUrl && signRefreshes < MAX_SIGN_REFRESHES_PER_ITEM) {
          signRefreshes++
          forceRefresh = true
          this.options.log(`Map : lien expiré sur ${label} (HTTP 403), renouvellement (${signRefreshes}/${MAX_SIGN_REFRESHES_PER_ITEM}).`)
          continue
        }
        const curSize = statOf(`${destination}.part`)?.size ?? 0
        if (curSize > best) { best = curSize; fails = 0 }
        fails++
        const http = error instanceof HttpError ? error : null
        const attempts = http && !isTransient(http.status) ? Math.min(3, this.retry.attempts) : this.retry.attempts
        if (fails >= attempts) {
          this.options.log(`Map : ${label} abandonné après ${fails} essais (${String(error)}).`)
          throw http ? new GiveUpError('manifest', `Le serveur de la carte ne répond pas correctement (HTTP ${http.status}).`) : new GiveUpError('network', 'Vérifie ta connexion internet.')
        }
        const delay = backoffMs(fails, this.retry.baseDelayMs, this.retry.maxDelayMs, http?.waitMs ?? null)
        this.options.log(`Map : essai raté sur ${label} (${String(error)}), nouvel essai ${fails + 1}/${attempts} dans ${Math.round(delay / 1000)} s.`)
        transfer.onWait({ until: Date.now() + delay, reason: http ? 'busy' : 'network' })
        await sleep(delay, signal)
        transfer.onWait(undefined)
      }
    }
  }
}

function isTransient(status: number): boolean { return [403, 408, 425, 429].includes(status) || status >= 500 }

function retryAfterOf(value: string | null | undefined): number | null {
  const wait = parseRetryAfter(value)
  return wait === null ? null : Math.min(wait, MAX_RETRY_AFTER_MS)
}

type DiskStat = { size: number; mtime: number }
const STAT_CONCURRENCY = 64

async function statAll(folder: string, files: string[]): Promise<Map<string, DiskStat | null>> {
  const out = new Map<string, DiskStat | null>()
  let next = 0
  await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, files.length) }, async () => {
    while (next < files.length) {
      const file = files[next++]!
      try { const s = await stat(path.join(folder, ...file.split('/'))); out.set(file, { size: s.size, mtime: Math.round(s.mtimeMs) }) } catch { out.set(file, null) }
    }
  }))
  return out
}

function statOf(file: string): DiskStat | null {
  try { const s = statSync(file); return { size: s.size, mtime: Math.round(s.mtimeMs) } } catch { return null }
}

async function removeEmptyFolders(root: string, files: string[]): Promise<void> {
  const folders = new Set<string>()
  for (const file of files) for (let dir = path.posix.dirname(file); dir !== '.' && dir !== '/' && !dir.includes('..'); dir = path.posix.dirname(dir)) folders.add(dir)
  for (const dir of [...folders].sort((a, b) => b.split('/').length - a.split('/').length)) await rmdir(path.join(root, ...dir.split('/'))).catch(() => undefined)
}

async function freeSpaceOf(folder: string): Promise<number | null> {
  try { const s = await statfs(folder); return Number(s.bavail) * Number(s.bsize) } catch { return null }
}

function isDiskFull(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'ENOSPC'
}

async function readStaging(file: string): Promise<StagingRecord | null> {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8')) as StagingRecord
    return typeof raw?.version === 'string' && raw.files && typeof raw.files === 'object' ? raw : null
  } catch { return null }
}

async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(data, null, 1), 'utf8')
  await rename(`${file}.tmp`, file)
}

async function hashOf(file: string): Promise<ReturnType<typeof createHash>> {
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    createReadStream(file).on('data', chunk => hash.update(chunk)).on('end', () => resolve()).on('error', reject)
  })
  return hash
}

async function fetchResumable(
  file: { path: string; size: number; sha256: string; url: string },
  destination: string,
  stallMs: number,
  userAgent: string,
  transfer: Transfer,
  turn: () => Promise<void>
): Promise<void> {
  const { signal, pacer, onBytes, onLost } = transfer
  const part = `${destination}.part`
  let existing = statOf(part)?.size ?? 0
  if (existing > file.size) { await rm(part, { force: true }); onLost(existing); existing = 0 }

  const attempt = new AbortController()
  const onAbort = (): void => attempt.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  let stall: NodeJS.Timeout | undefined
  const arm = (): void => { clearTimeout(stall); stall = setTimeout(() => attempt.abort(new Error('connexion figée')), stallMs) }
  const corrupt = async (message: string): Promise<never> => {
    const lost = statOf(part)?.size ?? 0
    await rm(part, { force: true })
    onLost(lost)
    throw new CorruptError(message)
  }

  try {
    if (existing === file.size) {
      if ((await hashOf(part)).digest('hex') !== file.sha256) await corrupt('Fichier corrompu (sha256 différent).')
      await rename(part, destination)
      return
    }
    const partial = existing > 0 ? await hashOf(part) : null
    await turn()
    arm()
    const response = await httpGet(file.url, { 'User-Agent': userAgent, ...(existing > 0 ? { Range: `bytes=${existing}-` } : {}) }, attempt.signal)
    const append = existing > 0 && response.statusCode === 206
    if (!append) {
      const status = response.statusCode ?? 0
      if (status !== 200) {
        const wait = retryAfterOf(response.headers['retry-after'])
        response.on('error', () => undefined).setTimeout(5_000, () => response.destroy()).resume()
        if (status === 429) throw new SlowDownError(wait)
        if (status === 416) { await rm(part, { force: true }); onLost(existing) }
        throw new HttpError(status, wait)
      }
      if (existing > 0) { onLost(existing); existing = 0 }
    }

    pacer.success()
    const hash = append && partial ? partial : createHash('sha256')
    const out = createWriteStream(part, { flags: append ? 'a' : 'w' })
    const outError = new Promise<never>((_, reject) => out.once('error', reject))
    outError.catch(() => undefined)
    let written = existing
    let tooBig = false
    try {
      const chunks = response[Symbol.asyncIterator]() as AsyncIterator<Buffer>
      for (;;) {
        const { done, value } = await Promise.race([chunks.next(), outError])
        if (done) break
        arm()
        if (written + value.byteLength > file.size) { tooBig = true; break }
        written += value.byteLength
        hash.update(value)
        if (!out.write(value)) await Promise.race([new Promise<void>(resolve => out.once('drain', () => resolve())), outError])
        onBytes(value.byteLength)
      }
    } finally {
      if (!response.complete) response.destroy()
      await new Promise<void>(resolve => out.end(() => resolve()))
    }
    if (tooBig) await corrupt('Fichier plus gros que prévu.')
    if (written !== file.size) throw new Error(`Fichier incomplet (${written}/${file.size} octets)`)
    if (hash.digest('hex') !== file.sha256) await corrupt('Fichier corrompu (sha256 différent).')
    await rename(part, destination)
  } finally {
    clearTimeout(stall)
    signal.removeEventListener('abort', onAbort)
  }
}

const AGENTS = { http: new http.Agent({ keepAlive: true, maxSockets: DOWNLOAD_CONCURRENCY }), https: new https.Agent({ keepAlive: true, maxSockets: DOWNLOAD_CONCURRENCY }) }

function httpGet(url: string, headers: Record<string, string>, signal: AbortSignal, redirects = 3): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const secure = url.startsWith('https:')
    const request = (secure ? https : http).get(url, { headers, signal, agent: secure ? AGENTS.https : AGENTS.http }, response => {
      const status = response.statusCode ?? 0
      const location = response.headers.location
      if (status >= 300 && status < 400 && location && redirects > 0) {
        response.resume()
        httpGet(new URL(location, url).toString(), headers, signal, redirects - 1).then(resolve, reject)
        return
      }
      resolve(response)
    })
    request.on('error', reject)
  })
}
