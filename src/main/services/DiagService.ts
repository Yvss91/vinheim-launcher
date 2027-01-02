import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { open, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import type { SiteReply } from '../../shared/contracts'
import { clampLog, gameSettings, isVinheimLog, loadingLines, LOG_HEAD, LOG_TAIL, logStart, parseHardware, scrubLog, type PcSpecs } from '../../shared/diag'

// [CONFIGS-PC] Envoie au site la config du PC et une copie des journaux des parties sur Vinheim, SEULEMENT si le joueur a
// accepte (reglage shareDiag). Rien ne bloque le launcher ni JOUER : un echec est note et reessaye au passage suivant.

export const SYNC_MS = 10 * 60_000
const MAX_LOGS = 5                     // parties envoyees par passage, les plus recentes d'abord
const MAX_AGE_MS = 14 * 86_400_000     // journaux plus vieux : jamais envoyes
const CURRENT = 'NanosWorldCore.log'   // partie en cours ou derniere partie ; renomme avec la date au lancement suivant

// seen = journaux deja traites, reperes par taille et date (elles ne changent pas quand le jeu renomme le fichier)
type Sent = { specs?: string; seen: string[] }
type Deps = {
  enabled(): Promise<boolean>
  send(path: string, init: RequestInit): Promise<SiteReply<unknown>>
  gameRunning(): boolean
  specs(): Promise<PcSpecs>
  stateFile: string
  savedFolder?: string
  version: string
  log(message: string): void
}

const defaultSaved = (): string => path.join(process.env.LOCALAPPDATA ?? '', 'NanosWorld', 'Saved')
const decode = (raw: Buffer): string => raw.toString(raw[0] === 0xff && raw[1] === 0xfe ? 'utf16le' : 'utf8')

// Lecture seule, sans droits administrateur. Une partie illisible laisse les autres.
const HARDWARE_PS = (drive: string): string => `
$ErrorActionPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$gpu=@(Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,AdapterRAM)
$vram=@(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' | Where-Object {$_.'HardwareInformation.qwMemorySize'} | ForEach-Object {@{name=$_.DriverDesc;size=[string]$_.'HardwareInformation.qwMemorySize'}})
$ram=(Get-CimInstance Win32_PhysicalMemory | Measure-Object ConfiguredClockSpeed -Maximum).Maximum
$n=(Get-Partition -DriveLetter '${drive}').DiskNumber
$disk=[string](Get-PhysicalDisk | Where-Object DeviceId -eq $n | Select-Object -First 1).MediaType
$cores=(Get-CimInstance Win32_Processor | Measure-Object NumberOfCores -Sum).Sum
@{gpu=$gpu;cores=$cores;vram=$vram;ramMhz=$ram;disk=$disk;pcType=(Get-CimInstance Win32_ComputerSystem).PCSystemType} | ConvertTo-Json -Depth 4 -Compress`

/** Materiel du PC ; gameFolder donne le disque ou le jeu est installe. */
export async function readSpecs(gameFolder: string | null, screen: PcSpecs['screen'], saved = defaultSaved()): Promise<PcSpecs> {
  const drive = /^([a-z]):/i.exec(gameFolder ?? '')?.[1] ?? 'C'
  let raw: unknown = null
  if (process.platform === 'win32') {
    try {
      const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', HARDWARE_PS(drive)], { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
      raw = JSON.parse(stdout)
    } catch { /* carte graphique inconnue : le reste part quand meme */ }
  }
  const cpus = os.cpus()
  const ini = await readFile(path.join(saved, 'Config', 'Windows', 'GameUserSettings.ini')).then(decode).catch(() => '')
  return {
    cpu: (cpus[0]?.model ?? '').replace(/\s+/g, ' ').trim().slice(0, 100), threads: cpus.length,
    ramGb: Math.round(os.totalmem() / 1024 ** 3), os: `${os.version()} ${os.release()}`.slice(0, 80), screen,
    game: gameSettings(ini), ...parseHardware(raw)
  }
}

/** Debut et fin du fichier seulement : un journal peut depasser 40 Mo. */
async function readEnds(file: string, size: number): Promise<string> {
  if (size <= LOG_HEAD + LOG_TAIL) return decode(await readFile(file))
  const handle = await open(file, 'r')
  try {
    const head = Buffer.alloc(LOG_HEAD), tail = Buffer.alloc(LOG_TAIL)
    await handle.read(head, 0, LOG_HEAD, 0)
    await handle.read(tail, 0, LOG_TAIL, size - LOG_TAIL)
    return `${head.toString('utf8')}\n[... ${size - LOG_HEAD - LOG_TAIL} octets coupes ...]\n${tail.toString('utf8')}`
  } finally { await handle.close() }
}

export class DiagService {
  private running: Promise<void> | null = null
  private timer: NodeJS.Timeout | null = null
  private cachedSpecs: PcSpecs | null = null

  constructor(private readonly deps: Deps) {}

  start(delayMs = 20_000): void {
    setTimeout(() => void this.sync(), delayMs).unref()
    this.timer ??= setInterval(() => void this.sync(), SYNC_MS)
    this.timer.unref()
  }

  /** Un passage a la fois. Ne rejette jamais. */
  sync(): Promise<void> {
    this.running ??= this.run().catch(error => this.deps.log(`Donnees techniques : ${error instanceof Error ? error.message : String(error)}`)).finally(() => { this.running = null })
    return this.running
  }

  /** Le joueur arrete le partage : ce que le site a deja recu est efface. */
  async forget(): Promise<SiteReply<unknown>> {
    await this.running
    const reply = await this.deps.send('/api/launcher/diag', { method: 'DELETE' })
    if (reply.ok) await this.save({ seen: [] })
    return reply
  }

  private async run(): Promise<void> {
    if (!await this.deps.enabled() || this.deps.gameRunning()) return // jamais pendant une partie : ni lecture disque ni envoi
    const sent = await this.state()
    this.cachedSpecs ??= await this.deps.specs()
    const specs = { ...this.cachedSpecs, game: await this.gameIni() ?? this.cachedSpecs.game }
    const key = JSON.stringify(specs)
    if (sent.specs !== key) {
      const reply = await this.post({ kind: 'config', launcher: this.deps.version, specs })
      if (!reply.ok) return
      sent.specs = key
      await this.save(sent)
    }
    const logs = await this.pending(sent)
    await this.save(sent)
    for (const log of logs) {
      if (!await this.deps.enabled() || this.deps.gameRunning()) return
      const reply = await this.post({ kind: 'log', startedAt: log.startedAt, endedAt: log.endedAt, size: log.size, gz: log.gz })
      // 413 / 400 : ce journal ne passera jamais, on ne le renvoie pas en boucle
      if (!reply.ok && reply.status !== 400 && reply.status !== 413) return
      sent.seen.unshift(log.mark)
      await this.save(sent)
    }
  }

  private async gameIni(): Promise<PcSpecs['game'] | null> {
    return readFile(path.join(this.saved, 'Config', 'Windows', 'GameUserSettings.ini')).then(raw => gameSettings(decode(raw))).catch(() => null)
  }

  private get saved(): string { return this.deps.savedFolder ?? defaultSaved() }

  private async *files(): AsyncGenerator<{ name: string; file: string; size: number; mtime: Date }> {
    const folder = path.join(this.saved, 'Logs')
    if (!existsSync(folder)) return
    const names = (await readdir(folder)).filter(name => name === CURRENT || /^NanosWorldCore_[\d._]+\.log$/.test(name))
    const found = await Promise.all(names.map(async name => { const file = path.join(folder, name); const s = await stat(file); return { name, file, size: s.size, mtime: s.mtime } }))
    for (const entry of found.sort((a, b) => b.mtime.getTime() - a.mtime.getTime())) {
      if (Date.now() - entry.mtime.getTime() > MAX_AGE_MS) return
      if (entry.size > 0) yield entry
    }
  }

  private async pending(sent: Sent): Promise<Array<{ startedAt: string; endedAt: string; size: number; gz: string; mark: string }>> {
    const out = []
    for await (const { name, file, size, mtime } of this.files()) {
      if (out.length >= MAX_LOGS) break
      const mark = `${size}-${Math.round(mtime.getTime())}`
      if (sent.seen.includes(mark)) continue
      const raw = await readEnds(file, size)
      const startedAt = logStart(raw)
      if (!startedAt || !isVinheimLog(raw)) { sent.seen.unshift(mark); continue } // partie ailleurs : jamais relue
      const loading = name === CURRENT ? loadingLines(await readFile(path.join(this.saved, 'Logs', 'NanosWorldCEF.log'), 'utf8').catch(() => '')) : []
      const text = clampLog(scrubLog(loading.length ? `${raw}\n${loading.join('\n')}` : raw, os.userInfo().username))
      out.push({ startedAt, endedAt: mtime.toISOString(), size, gz: (await promisify(gzip)(text)).toString('base64'), mark })
    }
    return out
  }

  private post(body: unknown): Promise<SiteReply<unknown>> {
    return this.deps.send('/api/launcher/diag', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) })
  }

  private async state(): Promise<Sent> {
    try {
      const data = JSON.parse(await readFile(this.deps.stateFile, 'utf8')) as Sent
      return { specs: typeof data.specs === 'string' ? data.specs : undefined, seen: Array.isArray(data.seen) ? data.seen : [] }
    } catch { return { seen: [] } }
  }

  private async save(sent: Sent): Promise<void> {
    await writeFile(this.deps.stateFile, JSON.stringify({ ...sent, seen: sent.seen.slice(0, 400) }), 'utf8')
  }
}
