import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createGunzip } from 'node:zlib'
import { safeRelativePath } from '../../shared/map'

// Extraction d'une archive .tar.gz (pack d'assets) dans le dossier de transit (.vinheim-maj), en Node pur :
// - aucune dependance externe ni appel shell ;
// - chaque chemin est verifie par safeRelativePath (uniquement Assets/..., jamais de traversee ..) ;
// - chaque fichier extrait est controle (taille + sha256) contre la liste attendue du manifeste.

// Une archive du pack contient des milliers de petits fichiers. Les ecrire l'un apres l'autre coute plus cher que de les
// telecharger : ceux-ci sont lus et verifies en memoire, puis ecrits a plusieurs pendant que la lecture continue.
const SMALL_ENTRY = 1024 * 1024
const WRITE_CONCURRENCY = 16

export type ExpectedArchiveFile = { path: string; size: number; sha256: string }

function readCString(buf: Buffer, start: number, len: number): string {
  const slice = buf.subarray(start, start + len)
  const nul = slice.indexOf(0)
  return (nul >= 0 ? slice.subarray(0, nul) : slice).toString('utf8')
}

function parseOctal(buf: Buffer, start: number, len: number): number {
  const str = readCString(buf, start, len).trim()
  if (!str) return 0
  return parseInt(str, 8)
}

function parsePaxPath(data: Buffer): string | null {
  let pos = 0
  while (pos < data.length) {
    const sp = data.indexOf(0x20, pos)
    if (sp < 0) break
    const recLen = parseInt(data.subarray(pos, sp).toString('ascii'), 10)
    if (!Number.isFinite(recLen) || recLen <= 0 || pos + recLen > data.length) break
    const record = data.subarray(sp + 1, pos + recLen - 1).toString('utf8')
    const eq = record.indexOf('=')
    if (eq > 0 && record.slice(0, eq) === 'path') return record.slice(eq + 1)
    pos += recLen
  }
  return null
}

function isZeroBlock(buf: Buffer): boolean {
  for (let i = 0; i < buf.length; i++) if (buf[i] !== 0) return false
  return true
}

export async function extractTarGzVerified(
  archiveFile: string,
  stagingDir: string,
  expected: ExpectedArchiveFile[],
  signal?: AbortSignal,
  onFile?: () => void
): Promise<void> {
  const expectedMap = new Map(expected.map(f => [f.path, f]))
  const verified = new Set<string>()
  const rootAssets = path.resolve(stagingDir, 'Assets') + path.sep

  const gunzip = createGunzip()
  const input = createReadStream(archiveFile)
  input.on('error', err => gunzip.destroy(err))
  input.pipe(gunzip)

  const onAbort = (): void => {
    input.destroy(new Error('pause'))
    gunzip.destroy(new Error('pause'))
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  let buffer: Buffer = Buffer.alloc(0)
  let state: 'header' | 'data' | 'pax' | 'skip' = 'header'
  let remaining = 0
  let padding = 0
  let paxPath: string | null = null
  let paxChunks: Buffer[] = []
  let currentPath = ''
  let currentExpected: ExpectedArchiveFile | null = null
  let currentOut: ReturnType<typeof createWriteStream> | null = null
  let currentHash: ReturnType<typeof createHash> | null = null
  let currentWritten = 0
  let smallData: Buffer | null = null
  const folders = new Set<string>()
  const ensureFolder = async (dir: string): Promise<void> => {
    if (folders.has(dir)) return
    await mkdir(dir, { recursive: true })
    folders.add(dir)
  }
  const writes = new Set<Promise<void>>()
  let writeError: unknown = null
  // Verifie puis ecrit sans attendre la fin ; attend seulement s'il y a deja trop d'ecritures en cours
  const writeSmall = async (file: ExpectedArchiveFile, data: Buffer): Promise<void> => {
    if (createHash('sha256').update(data).digest('hex') !== file.sha256) throw new Error(`Fichier corrompu après extraction : ${file.path}`)
    const job: Promise<void> = writeFile(path.resolve(stagingDir, ...file.path.split('/')), data)
      .then(() => { verified.add(file.path); onFile?.() }, error => { writeError ??= error })
      .finally(() => { writes.delete(job) })
    writes.add(job)
    if (writes.size >= WRITE_CONCURRENCY) await Promise.race(writes)
    if (writeError) throw writeError
  }

  const closeOut = async (): Promise<void> => {
    if (!currentOut) return
    const out = currentOut
    currentOut = null
    await new Promise<void>((resolve, reject) => {
      out.once('error', reject)
      out.end(() => resolve())
    })
  }

  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      if (signal?.aborted) throw new Error('pause')
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk

      while (buffer.length > 0) {
        if (state === 'header') {
          if (buffer.length < 512) break
          const header = buffer.subarray(0, 512)
          buffer = buffer.subarray(512)
          if (isZeroBlock(header)) continue

          const typeflag = String.fromCharCode(header[156]!)
          const size = parseOctal(header, 124, 12)
          if (!Number.isFinite(size) || size < 0) throw new Error('Archive tar invalide (taille).')
          padding = (512 - (size % 512)) % 512

          if (typeflag === 'x') {
            state = 'pax'
            remaining = size
            paxChunks = []
            continue
          }

          const rawName = readCString(header, 0, 100)
          const prefix = readCString(header, 345, 155)
          const fullName = paxPath ?? (prefix ? `${prefix}/${rawName}` : rawName)
          paxPath = null

          if (typeflag === '5') {
            // Repertoire : rien a ecrire
            if (size > 0) { state = 'skip'; remaining = size + padding }
            continue
          }
          if (typeflag !== '0' && typeflag !== '\0') {
            throw new Error(`Type d’entrée refusé dans l’archive : ${typeflag}`)
          }

          const safe = safeRelativePath(fullName)
          if (!safe) throw new Error(`Chemin refusé dans l’archive : ${fullName}`)
          const exp = expectedMap.get(safe)
          if (!exp) {
            // Fichier non attendu par le manifeste : refuse pour garantir l'integrite
            throw new Error(`Fichier inattendu dans l’archive : ${safe}`)
          }
          if (size !== exp.size) {
            throw new Error(`Taille différente dans l’archive pour ${safe} (${size} != ${exp.size})`)
          }

          const dest = path.resolve(stagingDir, ...safe.split('/'))
          if (!dest.startsWith(rootAssets)) throw new Error(`Chemin hors Assets : ${safe}`)
          await ensureFolder(path.dirname(dest))
          currentExpected = exp
          currentWritten = 0
          if (size <= SMALL_ENTRY) {
            if (size === 0) {
              await writeSmall(exp, Buffer.alloc(0))
              currentExpected = null
            } else {
              smallData = Buffer.allocUnsafe(size)
              state = 'data'
              remaining = size
            }
            continue
          }
          currentPath = safe
          currentOut = createWriteStream(dest)
          currentHash = createHash('sha256')
          state = 'data'
          remaining = size
        } else if (state === 'pax') {
          const take = Math.min(remaining, buffer.length)
          paxChunks.push(buffer.subarray(0, take))
          buffer = buffer.subarray(take)
          remaining -= take
          if (remaining === 0) {
            paxPath = parsePaxPath(Buffer.concat(paxChunks))
            paxChunks = []
            state = padding > 0 ? 'skip' : 'header'
            remaining = padding
            padding = 0
          }
        } else if (state === 'data') {
          const take = Math.min(remaining, buffer.length)
          const piece = buffer.subarray(0, take)
          buffer = buffer.subarray(take)
          remaining -= take
          if (smallData) {
            piece.copy(smallData, currentWritten)
            currentWritten += piece.byteLength
            if (remaining === 0) {
              const data = smallData
              smallData = null
              await writeSmall(currentExpected!, data)
              currentExpected = null
              state = padding > 0 ? 'skip' : 'header'
              remaining = padding
              padding = 0
            }
            continue
          }
          currentWritten += piece.byteLength
          currentHash!.update(piece)
          if (!currentOut!.write(piece)) {
            const out = currentOut!
            await new Promise<void>((resolve, reject) => {
              const onDrain = (): void => { out.off('error', onError); resolve() }
              const onError = (err: Error): void => { out.off('drain', onDrain); reject(err) }
              out.once('drain', onDrain)
              out.once('error', onError)
            })
          }
          if (remaining === 0) {
            await closeOut()
            if (currentWritten !== currentExpected!.size || currentHash!.digest('hex') !== currentExpected!.sha256) {
              throw new Error(`Fichier corrompu après extraction : ${currentPath}`)
            }
            verified.add(currentPath)
            onFile?.()
            currentPath = ''
            currentHash = null
            currentExpected = null
            state = padding > 0 ? 'skip' : 'header'
            remaining = padding
            padding = 0
          }
        } else {
          const take = Math.min(remaining, buffer.length)
          buffer = buffer.subarray(take)
          remaining -= take
          if (remaining === 0) state = 'header'
        }
      }
    }
    if (state !== 'header' || remaining !== 0) throw new Error('Archive tar.gz tronquée.')
    await Promise.all(writes)
    if (writeError) throw writeError
    if (verified.size !== expectedMap.size) {
      const missing = [...expectedMap.keys()].find(k => !verified.has(k))
      throw new Error(`Fichier manquant dans l’archive : ${missing}`)
    }
  } catch (error) {
    await closeOut().catch(() => undefined)
    await Promise.all(writes)
    // Nettoyage du fichier en cours s'il est incomplet
    if (currentPath) await rm(path.resolve(stagingDir, ...currentPath.split('/')), { force: true }).catch(() => undefined)
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}
