import { z } from 'zod'
import type { MapManifest, MapManifestArchive, MapManifestFile } from './contracts'

// Map et pack de Vinheim telecharges par le launcher (Cloudflare R2) dans le dossier de nanos world.
// Le manifeste liste :
// - files : fichiers individuels (map) sous Assets/...
// - archives : archives .tar.gz (pack) sous Packs/..., chacune listant ses fichiers (Assets/..., size, sha256)
// Seuls les chemins sous Assets/ sont acceptes : un manifeste pirate ne peut rien ecrire ailleurs.

const sha256 = z.string().regex(/^[a-f0-9]{64}$/i).transform(value => value.toLowerCase())
// https partout ; http seulement vers ce PC (faux manifeste de test, serveur local de dev)
const fileUrl = z.string().regex(/^(https:\/\/\S+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/\S*)$/)

export function safeRelativePath(raw: string): string | null {
  const value = raw.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!value || value.startsWith('/') || /^[a-zA-Z]:/.test(value) || value.includes('\0')) return null
  const parts = value.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..')) return null
  if (parts[0] !== 'Assets' || parts.length < 2) return null
  return parts.join('/')
}

export function safeArchiveKey(raw: string): string | null {
  const value = raw.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!value || value.startsWith('/') || /^[a-zA-Z]:/.test(value) || value.includes('\0')) return null
  const parts = value.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..')) return null
  if (parts[0] !== 'Packs' || parts.length < 2) return null
  return parts.join('/')
}

const fileSchema = z.object({
  path: z.string().min(1).max(400),
  size: z.number().int().nonnegative(),
  sha256,
  url: fileUrl.optional()
})

const archiveEntrySchema = z.object({
  path: z.string().min(1).max(400),
  size: z.number().int().nonnegative(),
  sha256
})

const archiveSchema = z.object({
  key: z.string().min(1).max(400),
  size: z.number().int().positive(),
  sha256,
  files: z.array(archiveEntrySchema).min(1).max(100_000)
})

export const mapManifestSchema = z.object({
  version: z.string().trim().min(1).max(40),
  name: z.string().trim().max(60).catch('Vinheim'),
  // URL de base (facultative : absente en mode R2 ferme ou le site fournit des liens signes)
  baseUrl: fileUrl.optional(),
  files: z.array(fileSchema).max(200_000),
  archives: z.array(archiveSchema).max(2_000).optional()
})

// Manifeste valide et normalise : chemins surs, pas de doublon.
// En mode R2 public (legacy), baseUrl ou file.url est present ; en mode R2 ferme, url reste undefined (resolu via le site).
export function parseMapManifest(raw: unknown, requireUrl = true): { ok: true; manifest: MapManifest } | { ok: false; message: string } {
  const parsed = mapManifestSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, message: 'Manifeste de la map illisible.' }
  const seen = new Set<string>()
  const base = parsed.data.baseUrl?.replace(/\/+$/, '')
  const files: MapManifestFile[] = []
  for (const file of parsed.data.files) {
    const safe = safeRelativePath(file.path)
    if (!safe) return { ok: false, message: `Chemin refusé dans le manifeste : ${file.path}` }
    if (seen.has(safe.toLowerCase())) continue
    seen.add(safe.toLowerCase())
    const url = file.url ?? (base ? `${base}/${safe.split('/').map(encodeURIComponent).join('/')}` : undefined)
    if (requireUrl && !url) return { ok: false, message: `Pas d’URL pour ${safe}.` }
    files.push(url ? { path: safe, size: file.size, sha256: file.sha256, url } : { path: safe, size: file.size, sha256: file.sha256 })
  }
  const archives: MapManifestArchive[] = []
  const seenKeys = new Set<string>()
  for (const arc of parsed.data.archives ?? []) {
    const key = safeArchiveKey(arc.key)
    if (!key) return { ok: false, message: `Clé d’archive refusée dans le manifeste : ${arc.key}` }
    if (seenKeys.has(key.toLowerCase())) continue
    seenKeys.add(key.toLowerCase())
    const arcFiles: Array<{ path: string; size: number; sha256: string }> = []
    for (const f of arc.files) {
      const safe = safeRelativePath(f.path)
      if (!safe) return { ok: false, message: `Chemin refusé dans l’archive ${key} : ${f.path}` }
      if (seen.has(safe.toLowerCase())) continue
      seen.add(safe.toLowerCase())
      arcFiles.push({ path: safe, size: f.size, sha256: f.sha256 })
    }
    if (arcFiles.length) archives.push({ key, size: arc.size, sha256: arc.sha256, files: arcFiles })
  }
  return { ok: true, manifest: { version: parsed.data.version, name: parsed.data.name, files, archives } }
}

/** Tous les fichiers attendus sur le disque (map + contenu de toutes les archives du pack). */
export function allManifestFiles(manifest: MapManifest): Array<{ path: string; size: number; sha256: string }> {
  const out: Array<{ path: string; size: number; sha256: string }> = manifest.files.map(f => ({ path: f.path, size: f.size, sha256: f.sha256 }))
  for (const arc of manifest.archives ?? []) {
    for (const f of arc.files) out.push(f)
  }
  return out
}

// Ce que le launcher sait deja avoir pose sur le disque (map-state.json)
type LocalFiles = Record<string, { size: number; sha256: string; mtime?: number }>
export type LocalMapRecord = { version: string | null; root?: 'Server'; files: LocalFiles; legacy?: LocalFiles }
export const emptyMapRecord = (): LocalMapRecord => ({ version: null, files: {} })

export const localMapRecordSchema = z.object({
  version: z.string().nullable().catch(null),
  root: z.literal('Server').optional().catch(undefined),
  legacy: z.record(z.string(), z.object({ size: z.number(), sha256: z.string(), mtime: z.number().optional() })).optional().catch(undefined),
  files: z.record(z.string(), z.object({ size: z.number(), sha256: z.string(), mtime: z.number().optional() })).catch({})
}).catch(emptyMapRecord())

// Assets.toml : le serveur le reecrit et le jeu reprend sa version (6 Ko) a la connexion. Present = bon, sinon le launcher et
// le jeu se le remplaceraient a tour de role et le launcher annoncerait une mise a jour a chaque lancement.
export function isGameManaged(file: string): boolean { return /^Assets\/[^/]+\/Assets\.toml$/i.test(file) }

function needsFile(
  file: { path: string; size: number; sha256: string },
  local: LocalMapRecord,
  sizeOnDisk: (path: string) => number | null,
  mtimeOnDisk?: (path: string) => number | null
): boolean {
  const known = local.files[file.path]
  if (!known || known.sha256 !== file.sha256 || known.size !== file.size) return true
  if (isGameManaged(file.path)) return sizeOnDisk(file.path) === null
  if (sizeOnDisk(file.path) !== file.size) return true
  if (known.mtime !== undefined && mtimeOnDisk) {
    const m = mtimeOnDisk(file.path)
    if (m !== null && Math.abs(m - known.mtime) > 2000) return true
  }
  return false
}

// Fichiers et archives a (re)telecharger : absents, modifies dans le manifeste, ou dont la taille/date sur disque ne colle plus.
export function planMapDownload(
  manifest: MapManifest,
  local: LocalMapRecord,
  sizeOnDisk: (path: string) => number | null,
  mtimeOnDisk?: (path: string) => number | null
): { files: MapManifestFile[]; archives: MapManifestArchive[]; bytes: number } {
  const files = manifest.files.filter(file => needsFile(file, local, sizeOnDisk, mtimeOnDisk))
  const archives = (manifest.archives ?? []).filter(arc => arc.files.some(f => needsFile(f, local, sizeOnDisk, mtimeOnDisk)))
  const bytes = files.reduce((sum, file) => sum + file.size, 0) + archives.reduce((sum, arc) => sum + arc.size, 0)
  return { files, archives, bytes }
}

// missing = jamais installee ; outdated = une autre version est la ; ready = rien a faire
export function mapStatus(local: LocalMapRecord, plan: { files: MapManifestFile[]; archives?: MapManifestArchive[] }): 'missing' | 'outdated' | 'ready' {
  if (!plan.files.length && !(plan.archives?.length)) return 'ready'
  return local.version ? 'outdated' : 'missing'
}

// Travail d'un telechargement : les octets, plus un forfait par fichier demande (aller-retour vers le serveur) et par fichier
// a sortir d'une archive (ecriture). Sans eux, la barre affiche 99 % et « 26 s » alors qu'il reste des milliers de fichiers.
const WORK_PER_REQUEST = 256 * 1024
const WORK_PER_EXTRACTED = 32 * 1024
export function downloadWork(bytes: number, requests: number, extracted: number): number { return bytes + requests * WORK_PER_REQUEST + extracted * WORK_PER_EXTRACTED }

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2).toLocaleString('fr-FR')} Mo`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} Ko`
  return `${bytes} o`
}

const PROGRESS_UNITS = [{ size: 1024 ** 3, name: 'Go', digits: 1 }, { size: 1024 ** 2, name: 'Mo', digits: 0 }, { size: 1024, name: 'Ko', digits: 0 }, { size: 1, name: 'o', digits: 0 }] as const
export function formatProgress(doneBytes: number, totalBytes: number): string {
  const total = Math.max(0, totalBytes)
  const done = Math.min(total, Math.max(0, doneBytes))
  const unit = PROGRESS_UNITS.find(u => total >= u.size) ?? PROGRESS_UNITS[PROGRESS_UNITS.length - 1]!
  const scale = 10 ** unit.digits
  const fmt = (value: number): string => value.toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: unit.digits })
  const totalShown = Math.round((total / unit.size) * scale) / scale
  let doneShown = Math.floor((done / unit.size) * scale) / scale
  if (done < total && doneShown >= totalShown) doneShown = Math.max(0, totalShown - 1 / scale)
  return `${fmt(doneShown)} / ${fmt(totalShown)} ${unit.name}`
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  if (seconds < 60) return `${Math.ceil(seconds)} s`
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min`
  const minutes = Math.ceil(seconds / 60)
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`
}
