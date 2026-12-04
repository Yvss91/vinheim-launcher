import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, statSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import path from 'node:path'
import type { MapManifest, MapManifestFile, MapProblem, MapState } from '../../shared/contracts'
import { emptyMapRecord, localMapRecordSchema, mapStatus, parseMapManifest, planMapDownload, type LocalMapRecord } from '../../shared/map'

// Telechargement de la map de Vinheim (Cloudflare R2) dans <nanos world>/Assets, avec garde-fous :
// - tout arrive d'abord dans <nanos world>/.vinheim-maj (meme disque) : l'ancienne carte reste en place et jouable
//   tant que la nouvelle n'est pas complete ET verifiee ; la bascule (renommages) se fait a la toute fin ;
// - chaque fichier s'ecrit en .part ; une coupure, une pause ou un redemarrage du PC reprend au meme octet
//   (requete HTTP « Range »), sans retelecharger ce qui est deja la ;
// - chaque fichier est verifie (taille + sha256 du manifeste) ; abime -> efface et retelecharge tout seul ;
// - coupure reseau ou serveur lent : nouveaux essais automatiques avec une attente qui grandit ;
// - place sur le disque verifiee avant de commencer ; disque plein -> on dit combien liberer.

type RetryOptions = {
  // essais par fichier en cas de coupure reseau, attente entre deux (doublee a chaque fois, plafonnee)
  attempts: number
  baseDelayMs: number
  maxDelayMs: number
  // plus aucun octet recu pendant ce temps -> la connexion est consideree coupee
  stallMs: number
  // fichier abime : nouveaux essais immediats avant d'abandonner
  corruptAttempts: number
}

type Options = {
  manifestUrl: string
  gameFolder(): string | null
  stateFile: string
  emit(state: MapState): void
  log(message: string): void
  retry?: Partial<RetryOptions>
  // place libre (octets) sur le disque du dossier ; remplacable dans les tests
  freeSpace?(folder: string): Promise<number | null>
  // tests seulement : redirige l'adresse d'un fichier (le manifeste exige https, les tests servent en http local)
  fileUrl?(url: string): string
}

const PROGRESS_EVERY_MS = 250
const SPEED_WINDOW_MS = 5_000
const DISK_MARGIN = 256 * 1024 * 1024
const STAGING = '.vinheim-maj'
// 8 a la fois : assez pour remplir une fibre, sans declencher la limite de l'adresse publique r2.dev (erreur 1015)
const DOWNLOAD_CONCURRENCY = 8
const MAX_SLOWDOWNS = 30
const STAGING_SAVE_MS = 2_000
const MANIFEST_ATTEMPTS = 3
const DEFAULT_RETRY: RetryOptions = { attempts: 8, baseDelayMs: 2_000, maxDelayMs: 60_000, stallMs: 30_000, corruptAttempts: 3 }

class CorruptError extends Error {}
class DiskFullError extends Error { constructor(public needBytes: number) { super('Disque plein') } }
// Serveur qui demande de ralentir (HTTP 429/503, limite de Cloudflare) : on attend, sans compter un echec reseau
class SlowDownError extends Error { constructor(public waitMs: number | null) { super('Serveur occupé (HTTP 429)') } }
class GiveUpError extends Error { constructor(public reason: MapProblem, message: string) { super(message) } }

// Etat du dossier de transit : version visee et fichiers deja telecharges ET verifies
type StagingRecord = { version: string; files: Record<string, { size: number; sha256: string }> }

export class MapService {
  private state: MapState
  private manifest: MapManifest | null = null
  private abort: AbortController | null = null
  private readonly retry: RetryOptions

  constructor(private readonly options: Options) {
    this.state = options.manifestUrl ? { status: 'checking' } : { status: 'disabled' }
    this.retry = { ...DEFAULT_RETRY, ...options.retry }
  }

  current(): MapState { return this.state }
  folder(): string | null { return this.options.gameFolder() }
  busy(): boolean { return this.abort !== null }

  private set(state: MapState): MapState { this.state = state; this.options.emit(state); return state }

  private async readRecord(): Promise<LocalMapRecord> {
    try { return localMapRecordSchema.parse(JSON.parse(await readFile(this.options.stateFile, 'utf8'))) } catch { return emptyMapRecord() }
  }

  // Ecriture sure : fichier temporaire puis renommage (un PC qui s'eteint ne laisse pas un JSON coupe en deux)
  private async writeRecord(record: LocalMapRecord): Promise<void> { await writeJson(this.options.stateFile, record) }

  // Une seule lecture (taille + date) par fichier, en parallele : le controle de toute la carte reste quasi instantane
  private async plan(manifest: MapManifest, record: LocalMapRecord, folder: string, known?: Map<string, DiskStat | null>): Promise<{ files: MapManifestFile[]; bytes: number }> {
    const stats = known ?? await statAll(folder, manifest.files.map(file => file.path))
    return planMapDownload(manifest, record, file => stats.get(file)?.size ?? null, file => stats.get(file)?.mtime ?? null)
  }

  // fresh = false (clic sur JOUER) : on reutilise le manifeste deja charge, seul le disque est relu
  async check(fresh = true): Promise<MapState> {
    if (!this.options.manifestUrl) return this.set({ status: 'disabled' })
    if (this.abort) return this.state
    const folder = this.folder()
    if (!folder) return this.set({ status: 'error', reason: 'nogame', message: 'Installe nanos world Playtest sur Steam.', folder: null })
    if (!fresh && this.manifest) return this.compare(this.manifest, folder)
    this.set({ status: 'checking' })
    let raw: unknown
    try {
      const response = await this.fetchManifest()
      // Pas encore de carte publiee sur R2 (bucket vide) : pas de telechargement, JOUER reste possible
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
    const parsed = parseMapManifest(raw)
    if (!parsed.ok) return this.set({ status: 'error', reason: 'manifest', message: parsed.message, folder })
    this.manifest = parsed.manifest
    return this.compare(parsed.manifest, folder)
  }

  // Manifeste : une coupure d'une seconde ou un 429/5xx passager de R2 ne doit pas afficher « Connexion coupee » au
  // demarrage. Jusqu'a MANIFEST_ATTEMPTS essais, attente qui double (2 s, 4 s par defaut) ; 404 et 4xx repondus tels quels.
  private async fetchManifest(): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      const last = attempt >= MANIFEST_ATTEMPTS
      try {
        const response = await fetch(this.options.manifestUrl, { signal: AbortSignal.timeout(15_000), cache: 'no-store' })
        if (last || !(response.status === 429 || response.status >= 500)) return response
        this.options.log(`Map : manifeste HTTP ${response.status}, nouvel essai ${attempt + 1}/${MANIFEST_ATTEMPTS}`)
        await response.body?.cancel().catch(() => undefined)
      } catch (error) {
        if (last) throw error
        this.options.log(`Map : manifeste injoignable (${String(error)}), nouvel essai ${attempt + 1}/${MANIFEST_ATTEMPTS}`)
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(this.retry.maxDelayMs, this.retry.baseDelayMs * 2 ** (attempt - 1))))
    }
  }

  // Disque compare au manifeste : presence, taille et date de chaque fichier (une lecture chacun, en parallele)
  private async compare(manifest: MapManifest, folder: string): Promise<MapState> {
    const record = await this.readRecord()
    const stats = await statAll(folder, manifest.files.map(file => file.path))
    await this.recheckTouched(manifest, record, folder, stats)
    const plan = await this.plan(manifest, record, folder, stats)
    const status = mapStatus(record, plan)
    const base = { version: manifest.version, name: manifest.name, folder }
    if (status === 'ready') {
      if (record.version !== manifest.version) await this.writeRecord({ ...record, version: manifest.version })
      return this.set({ status: 'ready', ...base })
    }
    return this.set({ status, ...base, installed: record.version, downloadBytes: plan.bytes, files: plan.files.length })
  }

  // Controle rapide (avant chaque JOUER et a chaque demarrage) : taille et date de chaque fichier comparees a ce que
  // le launcher a pose. Un fichier dont seule la date a change est re-hashe : intact -> on garde, abime -> a retelecharger.
  private async recheckTouched(manifest: MapManifest, record: LocalMapRecord, folder: string, stats: Map<string, DiskStat | null>): Promise<void> {
    let changed = false
    for (const file of manifest.files) {
      const known = record.files[file.path]
      if (!known || known.sha256 !== file.sha256 || known.size !== file.size || known.mtime === undefined) continue
      const disk = stats.get(file.path)
      if (!disk || disk.size !== file.size || Math.abs(disk.mtime - known.mtime) <= 2000) continue
      const intact = (await hashOf(path.join(folder, ...file.path.split('/')))).digest('hex') === file.sha256
      if (intact) record.files[file.path] = { ...known, mtime: disk.mtime }
      else delete record.files[file.path]
      changed = true
    }
    if (changed) await this.writeRecord(record)
  }

  // Verification complete a la demande (lien « Verifier les fichiers ») : sha256 de CHAQUE fichier installe, avec
  // progression. Tout fichier abime ou manquant sort du registre : le controle suivant le retelecharge.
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
      const installed = manifest.files.filter(file => { const known = record.files[file.path]; return known && known.sha256 === file.sha256 && known.size === file.size })
      const totalBytes = installed.reduce((sum, file) => sum + file.size, 0)
      let doneBytes = 0
      let lastEmit = 0
      this.set({ status: 'scanning', ...base, doneBytes, totalBytes })
      let bad = 0
      for (const file of installed) {
        const target = path.join(folder, ...file.path.split('/'))
        const disk = statOf(target)
        let ok = !!disk && disk.size === file.size
        if (ok) {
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

  // Pause : on coupe la connexion, les .part restent sur le disque et la reprise repart du meme octet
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

    // Transit d'une autre version (abandonnee) : on repart propre
    let staging = await readStaging(stagingFile)
    if (!staging || staging.version !== manifest.version) {
      await rm(stagingDir, { recursive: true, force: true })
      staging = { version: manifest.version, files: {} }
    }
    const stage: StagingRecord = staging
    await writeJson(stagingFile, stage)

    const stagedPath = (file: MapManifestFile): string => path.join(stagingDir, ...file.path.split('/'))
    const isStaged = (file: MapManifestFile): boolean => {
      const known = stage.files[file.path]
      return !!known && known.sha256 === file.sha256 && known.size === file.size && statOf(stagedPath(file))?.size === file.size
    }

    // Progression : deja verifie + deja en .part + ce qui arrive ; vitesse moyennee sur les 5 dernieres secondes
    let done = plan.files.reduce((sum, file) => sum + (isStaged(file) ? file.size : Math.min(file.size, statOf(`${stagedPath(file)}.part`)?.size ?? 0)), 0)
    const samples: Array<[number, number]> = [[Date.now(), done]]
    let lastEmit = 0
    let retryIn: number | undefined
    const speed = (): number => {
      const now = Date.now()
      while (samples.length > 2 && now - samples[0]![0] > SPEED_WINDOW_MS) samples.shift()
      const [t0, b0] = samples[0]!
      return now - t0 < 500 ? 0 : Math.max(0, Math.round((done - b0) / ((now - t0) / 1000)))
    }
    const progress = (force = false): void => {
      const now = Date.now()
      if (!force && now - lastEmit < PROGRESS_EVERY_MS) return
      lastEmit = now
      samples.push([now, done])
      this.set({ status: 'downloading', ...base, doneBytes: done, totalBytes: plan.bytes, bytesPerSecond: retryIn ? 0 : speed(), ...(retryIn ? { retryInSeconds: retryIn } : {}) })
    }

    try {
      // Place sur le disque : ce qui reste a telecharger + une marge
      const remaining = plan.bytes - done
      const free = await (this.options.freeSpace ?? freeSpaceOf)(folder)
      if (free !== null && free < remaining + DISK_MARGIN) throw new DiskFullError(remaining + DISK_MARGIN - free)

      progress(true)
      // Garde-fou en plus de safeRelativePath : jamais hors de <nanos world>/Assets
      for (const file of plan.files) {
        const target = path.join(folder, ...file.path.split('/'))
        if (!target.startsWith(path.join(folder, 'Assets') + path.sep)) throw new GiveUpError('manifest', `Chemin refusé : ${file.path}`)
      }
      // Plusieurs fichiers a la fois : la carte compte des milliers de petits fichiers, un par un chaque requete
      // coute un aller-retour reseau et le debit s'effondre. Le premier echec arrete les autres connexions.
      // les plus gros d abord : ils partent tous en parallele des le debut, les petits remplissent les trous (sinon
      // la fin du telechargement se joue sur un ou deux gros fichiers, a la vitesse d une seule connexion)
      const todo = plan.files.filter(file => !isStaged(file)).sort((a, b) => b.size - a.size)
      const workers = new AbortController()
      const onPause = (): void => workers.abort()
      controller.signal.addEventListener('abort', onPause, { once: true })
      let failure: unknown = null
      let saved = Date.now()
      let next = 0
      try {
        await Promise.all(Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, todo.length) }, async () => {
          while (next < todo.length && !workers.signal.aborted) {
            const file = todo[next++]!
            const destination = stagedPath(file)
            try {
              await mkdir(path.dirname(destination), { recursive: true })
              await this.fetchWithRetry(file, destination, workers.signal, bytes => { done += bytes; progress() }, seconds => { retryIn = seconds; progress(true) }, lost => { done -= lost })
            } catch (error) {
              if (!failure) failure = error
              workers.abort()
              return
            }
            retryIn = undefined
            stage.files[file.path] = { size: file.size, sha256: file.sha256 }
            // etat du transit ecrit par paquets (pas a chaque petit fichier) : une coupure ne perd que quelques secondes
            if (Date.now() - saved >= STAGING_SAVE_MS) { saved = Date.now(); await writeJson(stagingFile, stage) }
          }
        }))
      } finally {
        controller.signal.removeEventListener('abort', onPause)
        await writeJson(stagingFile, stage).catch(() => undefined)
      }
      if (failure) throw failure
      if (controller.signal.aborted) throw new Error('pause')

      // Tout est la et verifie : bascule de l'ancienne carte vers la nouvelle
      this.set({ status: 'verifying', ...base })
      for (const file of plan.files) {
        if (statOf(stagedPath(file))?.size !== file.size) throw new GiveUpError('corrupt', `Fichier manquant avant la bascule : ${file.path}`)
      }
      for (const file of plan.files) {
        const target = path.join(folder, ...file.path.split('/'))
        await mkdir(path.dirname(target), { recursive: true })
        await rename(stagedPath(file), target)
        record.files[file.path] = { size: file.size, sha256: file.sha256, mtime: statOf(target)?.mtime }
      }
      // Fichiers de l'ancienne version qui n'existent plus dans la nouvelle
      const wanted = new Set(manifest.files.map(file => file.path))
      for (const old of Object.keys(record.files)) {
        if (wanted.has(old)) continue
        const stale = path.join(folder, ...old.split('/'))
        if (stale.startsWith(path.join(folder, 'Assets') + path.sep)) await rm(stale, { force: true })
        delete record.files[old]
      }
      record.version = manifest.version
      await this.writeRecord(record)
      await rm(stagingDir, { recursive: true, force: true })
      this.options.log(`Map ${manifest.version} installée (${plan.files.length} fichier(s)).`)
      return this.set({ status: 'ready', ...base })
    } catch (error) {
      if (controller.signal.aborted) return this.set({ status: 'paused', ...base, doneBytes: done, totalBytes: plan.bytes, bytesPerSecond: 0 })
      this.options.log(`Map : téléchargement interrompu (${String(error)})`)
      if (error instanceof DiskFullError) return this.set({ status: 'error', reason: 'disk', needBytes: error.needBytes, message: 'Pas assez de place sur le disque.', folder })
      if (error instanceof GiveUpError) return this.set({ status: 'error', reason: error.reason, message: error.message, folder })
      return this.set({ status: 'error', reason: 'network', message: 'Vérifie ta connexion internet.', folder })
    } finally { this.abort = null }
  }

  // Un fichier, avec nouveaux essais : coupure -> attente croissante puis reprise au meme octet ; abime -> on recommence
  private async fetchWithRetry(file: MapManifestFile, destination: string, signal: AbortSignal, onBytes: (bytes: number) => void, onWait: (seconds: number | undefined) => void, onLost: (bytes: number) => void): Promise<void> {
    let networkFails = 0
    let corruptFails = 0
    let slowDowns = 0
    for (;;) {
      try {
        await fetchResumable(this.options.fileUrl ? { ...file, url: this.options.fileUrl(file.url) } : file, destination, signal, onBytes, onLost, this.retry.stallMs)
        onWait(undefined)
        return
      } catch (error) {
        if (signal.aborted) throw error
        if (isDiskFull(error)) throw new DiskFullError(file.size)
        if (error instanceof CorruptError) {
          corruptFails++
          this.options.log(`Map : ${file.path} abîmé (${corruptFails}/${this.retry.corruptAttempts}), retéléchargement.`)
          if (corruptFails >= this.retry.corruptAttempts) throw new GiveUpError('corrupt', `Le fichier ${file.path} arrive abîmé à chaque fois. Réessaie plus tard.`)
          continue
        }
        if (error instanceof SlowDownError && slowDowns < MAX_SLOWDOWNS) {
          slowDowns++
          const wait = Math.min(this.retry.maxDelayMs, error.waitMs ?? this.retry.baseDelayMs * 2 ** Math.min(slowDowns - 1, 5))
          this.options.log(`Map : serveur occupé sur ${file.path}, nouvel essai dans ${Math.round(wait / 1000)} s.`)
          onWait(Math.max(1, Math.round(wait / 1000)))
          await sleep(wait, signal)
          continue
        }
        networkFails++
        if (networkFails >= this.retry.attempts) throw new GiveUpError('network', 'Vérifie ta connexion internet.')
        const delay = Math.min(this.retry.maxDelayMs, this.retry.baseDelayMs * 2 ** (networkFails - 1))
        this.options.log(`Map : coupure sur ${file.path} (${String(error)}), nouvel essai ${networkFails + 1}/${this.retry.attempts} dans ${Math.round(delay / 1000)} s.`)
        onWait(Math.max(1, Math.round(delay / 1000)))
        await sleep(delay, signal)
      }
    }
  }
}

type DiskStat = { size: number; mtime: number }
const STAT_CONCURRENCY = 64

// Taille + date de chaque fichier (chemins relatifs au dossier du jeu), lues en parallele ; null = absent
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

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('pause')); return }
    const onAbort = (): void => { clearTimeout(timer); reject(new Error('pause')) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

// Sha256 de ce qui est deja dans le .part (pour reprendre sans tout relire depuis internet)
async function hashOf(file: string): Promise<ReturnType<typeof createHash>> {
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    createReadStream(file).on('data', chunk => hash.update(chunk)).on('end', () => resolve()).on('error', reject)
  })
  return hash
}

// Telecharge url dans destination.part, en reprenant au dernier octet recu (Range), puis verifie taille et sha256.
// onLost(n) : octets deja comptes mais perdus (fichier abime efface, ou serveur qui ignore la reprise).
async function fetchResumable(file: MapManifestFile, destination: string, signal: AbortSignal, onBytes: (bytes: number) => void, onLost: (bytes: number) => void, stallMs: number): Promise<void> {
  const part = `${destination}.part`
  let existing = statOf(part)?.size ?? 0
  if (existing > file.size) { await rm(part, { force: true }); onLost(existing); existing = 0 }

  // Connexion de cet essai : coupee par la pause du joueur, ou si plus rien n'arrive pendant stallMs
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
      // Tout est deja dans le .part (coupure juste avant la verification) : on verifie directement
      if ((await hashOf(part)).digest('hex') !== file.sha256) await corrupt('Fichier corrompu (sha256 différent).')
      await rename(part, destination)
      return
    }
    arm()
    const response = await httpGet(file.url, existing > 0 ? { Range: `bytes=${existing}-` } : {}, attempt.signal)
    const append = existing > 0 && response.statusCode === 206
    if (!append) {
      const status = response.statusCode ?? 0
      if (status === 429 || status === 503) {
        const after = Number(response.headers['retry-after'])
        response.destroy()
        throw new SlowDownError(Number.isFinite(after) && after > 0 ? after * 1000 : null)
      }
      if (status < 200 || status >= 300) { response.destroy(); throw new Error(`HTTP ${status}`) }
      // le serveur renvoie le fichier entier : ce qu'on avait deja ne compte plus
      if (existing > 0) { onLost(existing); existing = 0 }
    }

    const hash = append ? await hashOf(part) : createHash('sha256')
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
      // toujours liberer la connexion (fichier trop gros, erreur disque...) : jamais de reponse laissee a moitie lue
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

// Client HTTP classique de Node (et non fetch/undici) pour les fichiers de la carte : sous Electron, undici plante
// le launcher (« assert(!this.paused) ») quand le serveur ferme une connexion pendant qu'on attend le disque.
// Connexions reutilisees (keep-alive) ; la coupure (pause, connexion figee) passe par signal.
const AGENTS = { http: new http.Agent({ keepAlive: true, maxSockets: 32 }), https: new https.Agent({ keepAlive: true, maxSockets: 32 }) }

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
