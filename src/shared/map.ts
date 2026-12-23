import { z } from 'zod'
import type { MapManifest, MapManifestFile } from './contracts'

// Map de Vinheim telechargee par le launcher (Cloudflare R2) dans le dossier de nanos world.
// Le manifeste (JSON public) liste chaque fichier : chemin relatif au dossier du jeu, taille, sha256, URL.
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

const fileSchema = z.object({
  path: z.string().min(1).max(400),
  size: z.number().int().nonnegative(),
  sha256,
  url: fileUrl.optional()
})

export const mapManifestSchema = z.object({
  version: z.string().trim().min(1).max(40),
  name: z.string().trim().max(60).catch('Vinheim'),
  // URL de base : chaque fichier sans url propre est servi a baseUrl + path
  baseUrl: fileUrl.optional(),
  files: z.array(fileSchema).max(200_000)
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
// mtime = date du fichier quand le launcher l'a pose : si elle change, le fichier a ete touche -> retelecharge
// root = 'Server' : les fichiers sont dans <nanos world>/Server ; absent = registre d'un launcher jusqu'a la 0.4.20 (carte dans
// <nanos world>/Assets, que le jeu ne lit pas). legacy = ce qui reste a sortir de cet ancien dossier (jeu ouvert).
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

// Fichiers a (re)telecharger : absents, modifies dans le manifeste, ou dont la taille sur disque ne colle plus.
// sizeOnDisk(path) = taille du fichier, null s'il n'existe pas ; mtimeOnDisk(path) = sa date (facultatif).
export function planMapDownload(manifest: MapManifest, local: LocalMapRecord, sizeOnDisk: (path: string) => number | null, mtimeOnDisk?: (path: string) => number | null): { files: MapManifestFile[]; bytes: number } {
  const files = manifest.files.filter(file => {
    const known = local.files[file.path]
    if (!known || known.sha256 !== file.sha256 || known.size !== file.size) return true
    if (isGameManaged(file.path)) return sizeOnDisk(file.path) === null
    if (sizeOnDisk(file.path) !== file.size) return true
    // fichier modifie depuis que le launcher l'a pose et verifie (antivirus, copie a la main, disque abime...)
    if (known.mtime !== undefined && mtimeOnDisk) { const m = mtimeOnDisk(file.path); if (m !== null && Math.abs(m - known.mtime) > 2000) return true }
    return false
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

// « recu / total » d'un telechargement (BUG-48) : les deux nombres dans la MEME unite (celle du total, en base 1024
// comme formatBytes), le recu arrondi vers le bas et borne au total. Avant : « 850 Mo / 12,3 Go » (unites melangees)
// et « 12,3 Go / 12,3 Go » affiche alors qu'il restait encore des Mo a recevoir (le recu etait arrondi vers le haut).
const PROGRESS_UNITS = [{ size: 1024 ** 3, name: 'Go', digits: 1 }, { size: 1024 ** 2, name: 'Mo', digits: 0 }, { size: 1024, name: 'Ko', digits: 0 }, { size: 1, name: 'o', digits: 0 }] as const
export function formatProgress(doneBytes: number, totalBytes: number): string {
  const total = Math.max(0, totalBytes)
  const done = Math.min(total, Math.max(0, doneBytes))
  const unit = PROGRESS_UNITS.find(u => total >= u.size) ?? PROGRESS_UNITS[PROGRESS_UNITS.length - 1]!
  const scale = 10 ** unit.digits
  const fmt = (value: number): string => value.toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: unit.digits })
  const totalShown = Math.round((total / unit.size) * scale) / scale
  // jamais « total / total » tant qu'il manque un octet ; jamais plus que le total affiche
  let doneShown = Math.floor((done / unit.size) * scale) / scale
  if (done < total && doneShown >= totalShown) doneShown = Math.max(0, totalShown - 1 / scale)
  return `${fmt(doneShown)} / ${fmt(totalShown)} ${unit.name}`
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  if (seconds < 60) return `${Math.ceil(seconds)} s`
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min`
  return `${Math.floor(seconds / 3600)} h ${String(Math.ceil((seconds % 3600) / 60)).padStart(2, '0')}`
}
