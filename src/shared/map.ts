import { z } from 'zod'
import type { MapManifest, MapManifestFile } from './contracts'

// Map de Vinheim telechargee par le launcher (Cloudflare R2) dans le dossier de nanos world.
// Le manifeste (JSON public) liste chaque fichier : chemin relatif au dossier du jeu, taille, sha256, URL.
// Seuls les chemins sous Assets/ sont acceptes : un manifeste pirate ne peut rien ecrire ailleurs.

const sha256 = z.string().regex(/^[a-f0-9]{64}$/i).transform(value => value.toLowerCase())

export function safeRelativePath(raw: string): string | null {
  const value = raw.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!value || value.startsWith('/') || /^[a-zA-Z]:/.test(value) || value.includes('\0')) return null
  const parts = value.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..')) return null
  if (parts[0] !== 'Assets' || parts.length < 2) return null
  return parts.join('/')
}

const fileSchema = z.object({
  path: z.string().min(1).max(400),
  size: z.number().int().nonnegative(),
  sha256,
  url: z.string().regex(/^https:\/\/\S+$/).optional()
})

export const mapManifestSchema = z.object({
  version: z.string().trim().min(1).max(40),
  name: z.string().trim().max(60).catch('Vinheim'),
  // URL de base : chaque fichier sans url propre est servi a baseUrl + path
  baseUrl: z.string().regex(/^https:\/\/\S+$/).optional(),
  files: z.array(fileSchema).max(20_000)
})

// Manifeste valide et normalise : chemins surs, URL complete pour chaque fichier, pas de doublon
export function parseMapManifest(raw: unknown): { ok: true; manifest: MapManifest } | { ok: false; message: string } {
  const parsed = mapManifestSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, message: 'Manifeste de la map illisible.' }
  const seen = new Set<string>()
  const files: MapManifestFile[] = []
  for (const file of parsed.data.files) {
    const safe = safeRelativePath(file.path)
    if (!safe) return { ok: false, message: `Chemin refusé dans le manifeste : ${file.path}` }
    if (seen.has(safe.toLowerCase())) continue
    seen.add(safe.toLowerCase())
    const base = parsed.data.baseUrl?.replace(/\/+$/, '')
    const url = file.url ?? (base ? `${base}/${safe.split('/').map(encodeURIComponent).join('/')}` : null)
    if (!url) return { ok: false, message: `Pas d’URL pour ${safe}.` }
    files.push({ path: safe, size: file.size, sha256: file.sha256, url })
  }
  return { ok: true, manifest: { version: parsed.data.version, name: parsed.data.name, files } }
}

// Ce que le launcher sait deja avoir pose sur le disque (map-state.json)
export type LocalMapRecord = { version: string | null; files: Record<string, { size: number; sha256: string }> }
export const emptyMapRecord = (): LocalMapRecord => ({ version: null, files: {} })

export const localMapRecordSchema = z.object({
  version: z.string().nullable().catch(null),
  files: z.record(z.string(), z.object({ size: z.number(), sha256: z.string() })).catch({})
}).catch(emptyMapRecord())

// Fichiers a (re)telecharger : absents, modifies dans le manifeste, ou dont la taille sur disque ne colle plus.
// sizeOnDisk(path) = taille du fichier, null s'il n'existe pas.
export function planMapDownload(manifest: MapManifest, local: LocalMapRecord, sizeOnDisk: (path: string) => number | null): { files: MapManifestFile[]; bytes: number } {
  const files = manifest.files.filter(file => {
    const known = local.files[file.path]
    if (!known || known.sha256 !== file.sha256 || known.size !== file.size) return true
    return sizeOnDisk(file.path) !== file.size
  })
  return { files, bytes: files.reduce((sum, file) => sum + file.size, 0) }
}

// missing = jamais installee ; outdated = une autre version est la ; ready = rien a faire
export function mapStatus(local: LocalMapRecord, plan: { files: MapManifestFile[] }): 'missing' | 'outdated' | 'ready' {
  if (!plan.files.length) return 'ready'
  return local.version ? 'outdated' : 'missing'
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2).toLocaleString('fr-FR')} Mo`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} Ko`
  return `${bytes} o`
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  if (seconds < 60) return `${Math.ceil(seconds)} s`
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min`
  return `${Math.floor(seconds / 3600)} h ${String(Math.ceil((seconds % 3600) / 60)).padStart(2, '0')}`
}
