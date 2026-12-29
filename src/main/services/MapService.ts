import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, statSync } from 'node:fs'
import { mkdir, readFile, rename, rm, rmdir, stat, statfs, writeFile } from 'node:fs/promises'
import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import path from 'node:path'
import type { MapManifest, MapManifestFile, MapProblem, MapRetryReason, MapState } from '../../shared/contracts'
import { emptyMapRecord, isGameManaged, localMapRecordSchema, mapStatus, parseMapManifest, planMapDownload, safeRelativePath, type LocalMapRecord } from '../../shared/map'
import { backoffMs, parseRetryAfter, RequestPacer, requestsPerSecondFor, sleep } from './requestPacer'

// Telechargement de la map de Vinheim (Cloudflare R2) dans <nanos world>/Server/Assets, avec garde-fous :
// (nanos world ne lit et n'ecrit ses packs que la, meme chez un joueur. Jusqu'a la 0.4.20 la carte allait dans
//  <nanos world>/Assets : le jeu ne la voyait pas et la retelechargeait depuis le serveur, plusieurs Go. Voir adopt().)
// - tout arrive d'abord dans <nanos world>/Server/.vinheim-maj (meme disque) : l'ancienne carte reste en place et jouable
//   tant que la nouvelle n'est pas complete ET verifiee ; la bascule (renommages) se fait a la toute fin ;
// - chaque fichier s'ecrit en .part ; une coupure, une pause ou un redemarrage du PC reprend au meme octet
//   (requete HTTP « Range »), sans retelecharger ce qui est deja la ;
// - chaque fichier est verifie (taille + sha256 du manifeste) ; abime -> efface et retelecharge tout seul ;
// - coupure reseau ou serveur en panne : nouveaux essais automatiques avec une attente qui grandit (et un peu de hasard) ;
//   un fichier qui echoue a tous ses essais passe en fin de liste, les autres continuent ;
// - requetes cadencees (requestPacer.ts) : rester sous la limite de Cloudflare au lieu de se faire refuser ;
// - place sur le disque verifiee avant de commencer ; disque plein -> on dit combien liberer.

type RetryOptions = {
  // essais par fichier SANS AUCUN octet de plus (coupure, 403, 5xx), attente entre deux (doublee, plafonnee, part de hasard)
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
  // envoye au serveur de la carte avec chaque requete
  userAgent?: string
  // cadence maximale ; par defaut selon l'adresse des fichiers
  requestsPerSecond?: number
  // place libre (octets) sur le disque du dossier ; remplacable dans les tests
  freeSpace?(folder: string): Promise<number | null>
  // tests seulement : redirige l'adresse d'un fichier (le manifeste exige https, les tests servent en http local)
  fileUrl?(url: string): string
}

const PROGRESS_EVERY_MS = 250
const SPEED_WINDOW_MS = 5_000
const DISK_MARGIN = 256 * 1024 * 1024
const STAGING = '.vinheim-maj'
// 6 a la fois : remplit une fibre. La limite de r2.dev porte sur le nombre de requetes, tenue par RequestPacer.
const DOWNLOAD_CONCURRENCY = 6
const ADOPT_CONCURRENCY = 6
// passages d'un fichier dans la liste (avec tous ses essais a chaque fois) avant de le declarer perdu
const FILE_ROUNDS = 3
// serveur qui ne fait que refuser (429) pendant tout ce temps, sans un seul octet : on arrete
const BUSY_GIVE_UP_MS = 30 * 60_000
const MAX_RETRY_AFTER_MS = 10 * 60_000
const STAGING_SAVE_MS = 2_000
const MANIFEST_ATTEMPTS = 3
const MANIFEST_BUSY_ATTEMPTS = 8
const DEFAULT_RETRY: RetryOptions = { attempts: 10, baseDelayMs: 2_000, maxDelayMs: 60_000, stallMs: 30_000, corruptAttempts: 3 }
const DEFAULT_USER_AGENT = 'VinheimLauncher'

class CorruptError extends Error {}
class DiskFullError extends Error { constructor(public needBytes: number) { super('Disque plein') } }
// Serveur qui demande de ralentir (429, limite de Cloudflare) : tout le monde attend, sans compter un echec
class SlowDownError extends Error { constructor(public waitMs: number | null) { super('Serveur occupé (HTTP 429)') } }
// Reponse d'erreur du serveur : internet marche, c'est le serveur de la carte qui ne va pas
class HttpError extends Error { constructor(public status: number, public waitMs: number | null) { super(`HTTP ${status}`) } }
class GiveUpError extends Error { constructor(public reason: MapProblem, message: string) { super(message) } }

// Etat du dossier de transit : version visee et fichiers deja telecharges ET verifies
type StagingRecord = { version: string; files: Record<string, { size: number; sha256: string }> }

// Suivi d'un telechargement, partage par toutes les connexions
type Transfer = {
  signal: AbortSignal
  pacer: RequestPacer
  // dernier octet recu, tous fichiers confondus : dit si internet et le serveur marchent
  lastByteAt: number
  onBytes(bytes: number): void
  onLost(bytes: number): void
  // ce fichier attend un nouvel essai jusqu'a until ; undefined = il repart
  onWait(wait: { until: number; reason: MapRetryReason } | undefined): void
}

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
  // dossier ou nanos world range ses packs ; les chemins du manifeste (Assets/...) partent de la
  folder(): string | null { const game = this.options.gameFolder(); return game ? path.join(game, 'Server') : null }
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

  private userAgent(): string { return this.options.userAgent ?? DEFAULT_USER_AGENT }

  // Manifeste : une coupure d'une seconde, un 429 ou un 5xx passager ne doit pas afficher d'erreur au demarrage.
  // MANIFEST_ATTEMPTS essais (plus si le serveur demande juste de ralentir) ; 404 et autres 4xx rendus tels quels.
  private async fetchManifest(): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      let retryAfter: number | null = null
      try {
        const response = await fetch(this.options.manifestUrl, { signal: AbortSignal.timeout(15_000), cache: 'no-store', headers: { 'User-Agent': this.userAgent() } })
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

  // Disque compare au manifeste : presence, taille et date de chaque fichier (une lecture chacun, en parallele)
  private async compare(manifest: MapManifest, folder: string): Promise<MapState> {
    const record = await this.readRecord()
    await this.adopt(manifest, record, folder)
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

  // Rien a retelecharger de ce qui est deja sur le disque :
  // 1. carte posee par un ancien launcher dans <nanos world>/Assets : deplacee (meme disque, instantane), puis ce que
  //    CE launcher y avait mis est efface (le registre fait foi : aucun autre fichier n'est touche) ;
  // 2. fichiers deja recus par le jeu lui-meme : gardes si leur contenu est bien celui du manifeste.
  private async adopt(manifest: MapManifest, record: LocalMapRecord, folder: string): Promise<void> {
    const old = path.dirname(folder)
    const at = (root: string, file: string): string => path.join(root, ...file.split('/'))
    const migrating = record.root !== 'Server'
    if (migrating) { record.legacy = record.files; record.files = {}; record.root = 'Server' }
    const legacy = record.legacy ?? {}
    const names = Object.keys(legacy).filter(file => safeRelativePath(file) === file)
    const found = await statAll(old, names)
    let moved = 0
    if (names.length) {
      for (const file of manifest.files) {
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
        } catch { /* jeu ouvert : fichier tenu ; celui deja en place est verifie plus bas, l'ancien attend le prochain controle */ }
      }
    }

    const target = await statAll(folder, manifest.files.filter(file => !record.files[file.path]).map(file => file.path))
    const present = manifest.files.filter(file => target.get(file.path)?.size === file.size)
    const totalBytes = present.reduce((sum, file) => sum + file.size, 0)
    let doneBytes = 0
    let lastEmit = 0
    let kept = 0
    let next = 0
    // quelques fichiers a la fois : 13 Go relus un par un prenaient plus de deux minutes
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

    // L'ancienne copie ne sert plus a rien : effacee, fichier par fichier, seulement ce que le registre dit venir d'ici
    if (names.length) {
      const wanted = new Map(manifest.files.map(file => [file.path, file.sha256]))
      const left: LocalMapRecord['files'] = {}
      for (const file of names) {
        if (!found.get(file)) continue
        // encore bonne et pas encore remplacee : a deplacer au prochain controle, surtout pas a effacer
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

  // Controle rapide (avant chaque JOUER et a chaque demarrage) : taille et date de chaque fichier comparees a ce que
  // le launcher a pose. Un fichier dont seule la date a change est re-hashe : intact -> on garde, abime -> a retelecharger.
  private async recheckTouched(manifest: MapManifest, record: LocalMapRecord, folder: string, stats: Map<string, DiskStat | null>): Promise<void> {
    let changed = false
    for (const file of manifest.files) {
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
    // Connexions en attente d'un nouvel essai. On ne l'affiche que si PLUS RIEN n'avance : une connexion qui attend
    // pendant que les autres telechargent n'est pas une coupure.
    const waits = new Map<number, { until: number; reason: MapRetryReason }>()
    let active = 0
    let transfer: Omit<Transfer, 'onWait'> | null = null
    const waiting = (): { retryInSeconds: number; retryReason: MapRetryReason } | null => {
      // attente commune demandee par le serveur (429), une fois les fichiers deja en route termines
      const pausedFor = (transfer?.pacer.pausedUntil() ?? 0) - Date.now()
      if (transfer && pausedFor > 0 && Date.now() - transfer.lastByteAt >= 1_000) return { retryInSeconds: Math.ceil(pausedFor / 1000), retryReason: 'busy' }
      if (!waits.size || waits.size < active) return null
      const first = [...waits.values()].reduce((a, b) => b.until < a.until ? b : a)
      return { retryInSeconds: Math.max(1, Math.ceil((first.until - Date.now()) / 1000)), retryReason: first.reason }
    }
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
      const wait = waiting()
      this.set({ status: 'downloading', ...base, doneBytes: done, totalBytes: plan.bytes, bytesPerSecond: wait ? 0 : speed(), ...wait })
    }
    let ticker: NodeJS.Timeout | undefined

    try {
      // Place sur le disque : ce qui reste a telecharger + une marge
      const remaining = plan.bytes - done
      const free = await (this.options.freeSpace ?? freeSpaceOf)(path.dirname(folder))
      if (free !== null && free < remaining + DISK_MARGIN) throw new DiskFullError(remaining + DISK_MARGIN - free)

      progress(true)
      // Garde-fou en plus de safeRelativePath : jamais hors de <nanos world>/Assets
      for (const file of plan.files) {
        const target = path.join(folder, ...file.path.split('/'))
        if (!target.startsWith(path.join(folder, 'Assets') + path.sep)) throw new GiveUpError('manifest', `Chemin refusé : ${file.path}`)
      }
      // Plusieurs fichiers a la fois : la carte compte des milliers de petits fichiers, un par un chaque requete
      // coute un aller-retour reseau et le debit s'effondre.
      // les plus gros d abord : ils partent tous en parallele des le debut, les petits remplissent les trous (sinon
      // la fin du telechargement se joue sur un ou deux gros fichiers, a la vitesse d une seule connexion)
      const todo = plan.files.filter(file => !isStaged(file)).sort((a, b) => b.size - a.size)
      const rate = this.options.requestsPerSecond ?? Math.min(...new Set(todo.map(file => requestsPerSecondFor(file.url))), Infinity)
      const workers = new AbortController()
      const onPause = (): void => workers.abort()
      controller.signal.addEventListener('abort', onPause, { once: true })
      if (controller.signal.aborted) workers.abort()
      const shared: Omit<Transfer, 'onWait'> = {
        signal: workers.signal, pacer: new RequestPacer(rate, this.retry.baseDelayMs, this.retry.maxDelayMs), lastByteAt: Date.now(),
        onBytes: bytes => { shared.lastByteAt = Date.now(); done += bytes; progress() }, onLost: lost => { done -= lost }
      }
      transfer = shared
      const rounds = new Map<string, number>()
      let failure: unknown = null
      let saving: Promise<void> | null = null
      let saved = Date.now()
      let next = 0
      // compte a rebours et vitesse a jour meme quand aucun octet n'arrive
      ticker = setInterval(() => progress(), 1_000)
      const work = async (id: number): Promise<void> => {
        while (next < todo.length && !workers.signal.aborted) {
          const file = todo[next++]!
          const destination = stagedPath(file)
          const startedAt = Date.now()
          try {
            await mkdir(path.dirname(destination), { recursive: true })
            await this.fetchWithRetry(file, destination, { ...shared, get lastByteAt() { return shared.lastByteAt }, onWait: wait => {
              if (wait) waits.set(id, wait); else waits.delete(id)
              progress(true)
            } })
          } catch (error) {
            waits.delete(id)
            if (workers.signal.aborted) return
            // Les autres fichiers arrivent encore : celui-ci repasse en fin de liste (son .part est garde), rien ne s'arrete.
            // Plus rien n'arrive du tout, ou disque plein : inutile d'insister sur les milliers de fichiers suivants.
            const alive = shared.lastByteAt > startedAt && Date.now() - shared.lastByteAt < this.retry.maxDelayMs + this.retry.stallMs
            if (!(error instanceof GiveUpError) || !alive) { failure = error; workers.abort(); return }
            // abime a chaque essai : le retelecharger encore ne changera rien
            if (error.reason === 'corrupt') { failure ??= error; continue }
            const round = (rounds.get(file.path) ?? 1) + 1
            rounds.set(file.path, round)
            if (round <= FILE_ROUNDS) { this.options.log(`Map : ${file.path} remis en fin de liste (passage ${round}/${FILE_ROUNDS}).`); todo.push(file) }
            else failure ??= error
            continue
          }
          stage.files[file.path] = { size: file.size, sha256: file.sha256 }
          // etat du transit ecrit par paquets (pas a chaque petit fichier) : une coupure ne perd que quelques secondes.
          // Une ecriture ratee (antivirus qui tient le fichier) n'arrete rien : la suivante la remplace.
          if (!saving && Date.now() - saved >= STAGING_SAVE_MS) saving = writeJson(stagingFile, stage).catch(() => undefined).finally(() => { saved = Date.now(); saving = null })
        }
      }
      try {
        active = Math.min(DOWNLOAD_CONCURRENCY, todo.length)
        await Promise.all(Array.from({ length: active }, (_, id) => work(id).finally(() => { active-- })))
      } finally {
        controller.signal.removeEventListener('abort', onPause)
        await saving
        await writeJson(stagingFile, stage).catch(() => undefined)
      }
      if (failure) throw failure
      if (controller.signal.aborted) throw new Error('pause')
      clearInterval(ticker)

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
    } finally { clearInterval(ticker); this.abort = null }
  }

  // Un fichier, avec nouveaux essais : coupure -> attente croissante puis reprise au meme octet ; abime -> on recommence
  private async fetchWithRetry(file: MapManifestFile, destination: string, transfer: Transfer): Promise<void> {
    const { signal, pacer } = transfer
    const target = this.options.fileUrl ? { ...file, url: this.options.fileUrl(file.url) } : file
    const began = Date.now()
    let fails = 0
    let corruptFails = 0
    let best = statOf(`${destination}.part`)?.size ?? 0
    for (;;) {
      let sentAt = 0
      try {
        await fetchResumable(target, destination, this.retry.stallMs, this.userAgent(), transfer, async () => { sentAt = await pacer.turn(signal) })
        return
      } catch (error) {
        if (signal.aborted) throw error
        if (isDiskFull(error)) throw new DiskFullError(file.size)
        if (error instanceof CorruptError) {
          corruptFails++
          best = 0
          this.options.log(`Map : ${file.path} abîmé (${corruptFails}/${this.retry.corruptAttempts}), retéléchargement.`)
          if (corruptFails >= this.retry.corruptAttempts) throw new GiveUpError('corrupt', `Le fichier ${file.path} arrive abîmé à chaque fois. Réessaie plus tard.`)
          continue
        }
        if (error instanceof SlowDownError) {
          const wait = pacer.slowDown(sentAt, error.waitMs)
          if (wait !== null) this.options.log(`Map : le serveur demande de ralentir (HTTP 429), reprise dans ${Math.round(wait / 1000)} s à ${Math.round(pacer.perSecond())} requêtes/s.`)
          if (Date.now() - Math.max(began, transfer.lastByteAt) > BUSY_GIVE_UP_MS) throw new GiveUpError('manifest', 'Le serveur de la carte est surchargé. Réessaie dans quelques minutes.')
          continue
        }
        // Des octets de plus qu'a l'essai precedent : la connexion marche, le compteur d'echecs repart de zero
        const size = statOf(`${destination}.part`)?.size ?? 0
        if (size > best) { best = size; fails = 0 }
        fails++
        const http = error instanceof HttpError ? error : null
        // reponse definitive (404...) : quelques essais suffisent
        const attempts = http && !isTransient(http.status) ? Math.min(3, this.retry.attempts) : this.retry.attempts
        if (fails >= attempts) {
          this.options.log(`Map : ${file.path} abandonné après ${fails} essais (${String(error)}).`)
          throw http ? new GiveUpError('manifest', `Le serveur de la carte ne répond pas correctement (HTTP ${http.status}).`) : new GiveUpError('network', 'Vérifie ta connexion internet.')
        }
        const delay = backoffMs(fails, this.retry.baseDelayMs, this.retry.maxDelayMs, http?.waitMs ?? null)
        this.options.log(`Map : essai raté sur ${file.path} (${String(error)}), nouvel essai ${fails + 1}/${attempts} dans ${Math.round(delay / 1000)} s.`)
        transfer.onWait({ until: Date.now() + delay, reason: http ? 'busy' : 'network' })
        await sleep(delay, signal)
        transfer.onWait(undefined)
      }
    }
  }
}

// Erreurs HTTP qui passent d'elles-memes : 403 (r2.dev filtre parfois), 408, 425, 429 et 5xx
function isTransient(status: number): boolean { return [403, 408, 425, 429].includes(status) || status >= 500 }

function retryAfterOf(value: string | null | undefined): number | null {
  const wait = parseRetryAfter(value)
  return wait === null ? null : Math.min(wait, MAX_RETRY_AFTER_MS)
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

// Dossiers laisses vides par les fichiers deplaces, du plus profond au plus haut ; un dossier qui contient autre chose reste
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
// turn() : attend le tour de ce fichier (cadence commune) juste avant d'ouvrir la connexion.
async function fetchResumable(file: MapManifestFile, destination: string, stallMs: number, userAgent: string, transfer: Transfer, turn: () => Promise<void>): Promise<void> {
  const { signal, pacer, onBytes, onLost } = transfer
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
    // Debut deja recu relu AVANT d'ouvrir la connexion : relire 2 Go sur un disque lent depasse stallMs, l'essai etait
    // alors coupe comme « connexion figee », a chaque reprise
    const partial = existing > 0 ? await hashOf(part) : null
    await turn()
    arm()
    const response = await httpGet(file.url, { 'User-Agent': userAgent, ...(existing > 0 ? { Range: `bytes=${existing}-` } : {}) }, attempt.signal)
    const append = existing > 0 && response.statusCode === 206
    if (!append) {
      const status = response.statusCode ?? 0
      if (status !== 200) {
        const wait = retryAfterOf(response.headers['retry-after'])
        // page d'erreur lue jusqu'au bout (quelques octets) : la connexion reste ouverte pour l'essai suivant
        response.on('error', () => undefined).setTimeout(5_000, () => response.destroy()).resume()
        if (status === 429) throw new SlowDownError(wait)
        // reprise refusee (fichier change sur le serveur) : on repart de zero
        if (status === 416) { await rm(part, { force: true }); onLost(existing) }
        throw new HttpError(status, wait)
      }
      // le serveur renvoie le fichier entier : ce qu'on avait deja ne compte plus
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
