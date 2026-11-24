import { createHash } from 'node:crypto'
import { createWriteStream, statSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { MapManifest, MapState } from '../../shared/contracts'
import { emptyMapRecord, localMapRecordSchema, mapStatus, parseMapManifest, planMapDownload, type LocalMapRecord } from '../../shared/map'

// Telechargement de la map de Vinheim (Cloudflare R2) dans <nanos world>/Assets.
// 1. check : lit le manifeste, compare avec map-state.json (ce que le launcher a deja pose) et la taille sur disque
// 2. download : fichier par fichier, en .part, sha256 verifie avant de remplacer ; reprise = fichiers deja faits gardes
// Pause = abandon du fichier en cours (il repart de zero a la reprise).

type Options = {
  manifestUrl: string
  gameFolder(): string | null
  stateFile: string
  emit(state: MapState): void
  log(message: string): void
}

const PROGRESS_EVERY_MS = 250

export class MapService {
  private state: MapState
  private manifest: MapManifest | null = null
  private abort: AbortController | null = null

  constructor(private readonly options: Options) {
    this.state = options.manifestUrl ? { status: 'checking' } : { status: 'disabled' }
  }

  current(): MapState { return this.state }
  folder(): string | null { return this.options.gameFolder() }

  private set(state: MapState): MapState { this.state = state; this.options.emit(state); return state }

  private async readRecord(): Promise<LocalMapRecord> {
    try { return localMapRecordSchema.parse(JSON.parse(await readFile(this.options.stateFile, 'utf8'))) } catch { return emptyMapRecord() }
  }

  private writeRecord(record: LocalMapRecord): Promise<void> { return writeFile(this.options.stateFile, JSON.stringify(record, null, 1), 'utf8') }

  async check(): Promise<MapState> {
    if (!this.options.manifestUrl) return this.set({ status: 'disabled' })
    if (this.abort) return this.state
    const folder = this.folder()
    if (!folder) return this.set({ status: 'error', message: 'Installe nanos world avant de télécharger la map.', folder: null })
    this.set({ status: 'checking' })
    try {
      const response = await fetch(this.options.manifestUrl, { signal: AbortSignal.timeout(10_000), cache: 'no-store' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const parsed = parseMapManifest(await response.json())
      if (!parsed.ok) return this.set({ status: 'error', message: parsed.message, folder })
      this.manifest = parsed.manifest
      const record = await this.readRecord()
      const plan = planMapDownload(parsed.manifest, record, file => sizeOf(path.join(folder, file)))
      const status = mapStatus(record, plan)
      const base = { version: parsed.manifest.version, name: parsed.manifest.name, folder }
      if (status === 'ready') {
        if (record.version !== parsed.manifest.version) await this.writeRecord({ ...record, version: parsed.manifest.version })
        return this.set({ status: 'ready', ...base })
      }
      return this.set({ status, ...base, installed: record.version, downloadBytes: plan.bytes, files: plan.files.length })
    } catch (error) {
      this.options.log(`Map : manifeste injoignable (${String(error)})`)
      return this.set({ status: 'error', message: 'Serveur de la map injoignable. Réessaie dans un moment.', folder })
    }
  }

  pause(): void { this.abort?.abort() }

  async download(): Promise<MapState> {
    if (this.abort) return this.state
    if (!this.manifest || this.state.status === 'error' || this.state.status === 'checking') await this.check()
    const manifest = this.manifest
    const folder = this.folder()
    if (!manifest || !folder || this.state.status === 'ready' || this.state.status === 'disabled' || this.state.status === 'error') return this.state
    const record = await this.readRecord()
    const plan = planMapDownload(manifest, record, file => sizeOf(path.join(folder, file)))
    const controller = new AbortController()
    this.abort = controller
    const base = { version: manifest.version, name: manifest.name, folder }
    let done = 0
    let lastEmit = 0
    const started = Date.now()
    const progress = (force = false): void => {
      const now = Date.now()
      if (!force && now - lastEmit < PROGRESS_EVERY_MS) return
      lastEmit = now
      const seconds = Math.max(0.5, (now - started) / 1000)
      this.set({ status: 'downloading', ...base, doneBytes: done, totalBytes: plan.bytes, bytesPerSecond: Math.round(done / seconds) })
    }
    progress(true)
    try {
      for (const file of plan.files) {
        const target = path.join(folder, ...file.path.split('/'))
        // Garde-fou en plus de safeRelativePath : jamais hors de <nanos world>/Assets
        if (!target.startsWith(path.join(folder, 'Assets') + path.sep)) throw new Error(`Chemin refusé : ${file.path}`)
        await mkdir(path.dirname(target), { recursive: true })
        await fetchFile(file.url, `${target}.part`, file.sha256, file.size, controller.signal, bytes => { done += bytes; progress() })
        await rename(`${target}.part`, target)
        record.files[file.path] = { size: file.size, sha256: file.sha256 }
        await this.writeRecord(record)
      }
      record.version = manifest.version
      await this.writeRecord(record)
      this.options.log(`Map ${manifest.version} installée (${plan.files.length} fichier(s)).`)
      return this.set({ status: 'ready', ...base })
    } catch (error) {
      if (controller.signal.aborted) return this.set({ status: 'paused', ...base, doneBytes: done, totalBytes: plan.bytes, bytesPerSecond: 0 })
      this.options.log(`Map : téléchargement interrompu (${String(error)})`)
      return this.set({ status: 'error', message: 'Téléchargement interrompu. Vérifie ta connexion puis réessaie.', folder })
    } finally { this.abort = null }
  }
}

function sizeOf(file: string): number | null {
  try { return statSync(file).size } catch { return null }
}

// Telecharge url dans destination en calculant le sha256 au passage ; refuse un fichier different du manifeste
async function fetchFile(url: string, destination: string, sha256: string, size: number, signal: AbortSignal, onBytes: (bytes: number) => void): Promise<void> {
  const response = await fetch(url, { signal })
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} pour ${url}`)
  const hash = createHash('sha256')
  const out = createWriteStream(destination)
  let written = 0
  try {
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      written += value.byteLength
      if (written > size) throw new Error('Fichier plus gros que prévu.')
      if (!out.write(value)) await new Promise<void>(resolve => out.once('drain', () => resolve()))
      onBytes(value.byteLength)
    }
    await new Promise<void>((resolve, reject) => out.end((error?: Error | null) => error ? reject(error) : resolve()))
    if (written !== size || hash.digest('hex') !== sha256) throw new Error('Fichier corrompu (sha256 différent).')
  } catch (error) {
    out.destroy()
    await rm(destination, { force: true })
    throw error
  }
}
