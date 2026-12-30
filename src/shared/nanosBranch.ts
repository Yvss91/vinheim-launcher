import type { NanosState } from './contracts'

// Branche Steam de nanos world Playtest (appmanifest_2189700.acf). Le serveur Vinheim tourne en « bleeding-edge » :
// un joueur reste sur la branche publique (ou en retard d'une mise a jour) ne peut pas se connecter.
// Fonctions pures (testees) : lecture du format VDF de Steam, choix de l'etat, et ecriture de la branche dans le
// fichier en gardant sa mise en forme (Steam ne doit pas etre ouvert pendant l'ecriture, voir NanosBranchService).

export const NANOS_BRANCH = 'bleeding-edge'
export const NANOS_PLAYTEST_APP_ID = '2189700'

// Bits de StateFlags (EAppState de Steam)
export const APP_STATE = {
  updateRequired: 2,
  fullyInstalled: 4,
  filesMissing: 32,
  appRunning: 64,
  filesCorrupt: 128,
  updateRunning: 256,
  updatePaused: 512,
  updateStarted: 1024,
  reconfiguring: 65536,
  validating: 131072,
  addingFiles: 262144,
  preallocating: 524288,
  downloading: 1048576,
  staging: 2097152,
  committing: 4194304
} as const

// Steam travaille dessus en ce moment (telechargement, verification, installation)
const ACTIVE = APP_STATE.updateRunning | APP_STATE.updateStarted | APP_STATE.reconfiguring | APP_STATE.validating | APP_STATE.addingFiles | APP_STATE.preallocating | APP_STATE.downloading | APP_STATE.staging | APP_STATE.committing
// Tout ce qui empeche de dire « a jour »
const NOT_READY = ACTIVE | APP_STATE.updateRequired | APP_STATE.filesMissing | APP_STATE.filesCorrupt | APP_STATE.updatePaused

type Token = { kind: 'string' | 'open' | 'close'; value: string; start: number; end: number }

// Decoupe un texte VDF : chaines entre guillemets (avec \\ \" \n \t), mots sans guillemets, accolades, commentaires //
export function tokenizeVdf(text: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (/\s/.test(c)) { i++; continue }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (c === '{' || c === '}') { tokens.push({ kind: c === '{' ? 'open' : 'close', value: c, start: i, end: i + 1 }); i++; continue }
    const start = i
    let value = ''
    if (c === '"') {
      i++
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length) {
          const next = text[i + 1]!
          value += next === 'n' ? '\n' : next === 't' ? '\t' : next
          i += 2
        } else value += text[i++]
      }
      i++
    } else {
      while (i < text.length && !/[\s{}"]/.test(text[i]!)) value += text[i++]
    }
    tokens.push({ kind: 'string', value, start, end: i })
  }
  return tokens
}

export type VdfObject = { [key: string]: string | VdfObject }

export function parseVdf(text: string): VdfObject {
  const tokens = tokenizeVdf(text)
  let i = 0
  const readObject = (): VdfObject => {
    const out: VdfObject = {}
    while (i < tokens.length) {
      const key = tokens[i++]!
      if (key.kind === 'close') return out
      if (key.kind !== 'string') continue
      const next = tokens[i]
      if (!next) break
      if (next.kind === 'open') { i++; out[key.value] = readObject() } else if (next.kind === 'string') { i++; out[key.value] = next.value } else break
    }
    return out
  }
  return readObject()
}

// Cle sans tenir compte des majuscules (Steam ecrit parfois « betakey »)
export function vdfGet(object: VdfObject | undefined, key: string): string | VdfObject | undefined {
  if (!object) return undefined
  const found = Object.keys(object).find(k => k.toLowerCase() === key.toLowerCase())
  return found === undefined ? undefined : object[found]
}
const str = (value: string | VdfObject | undefined): string | undefined => typeof value === 'string' ? value : undefined
const obj = (value: string | VdfObject | undefined): VdfObject | undefined => typeof value === 'object' ? value : undefined
const num = (value: string | undefined): number => { const n = Number(value); return Number.isFinite(n) ? n : 0 }

export type AppManifest = {
  appId: string
  buildId: string
  targetBuildId: string
  stateFlags: number
  // Branche choisie par le joueur (Proprietes > Versions beta) ; '' = branche publique
  betaKey: string
  // Branche reellement installee
  mountedBetaKey: string
  bytesToDownload: number
  bytesDownloaded: number
}

export function readAppManifest(text: string): AppManifest | null {
  const root = obj(vdfGet(parseVdf(text), 'AppState'))
  if (!root) return null
  return {
    appId: str(vdfGet(root, 'appid')) ?? '',
    buildId: str(vdfGet(root, 'buildid')) ?? '',
    targetBuildId: str(vdfGet(root, 'TargetBuildID')) ?? '',
    stateFlags: num(str(vdfGet(root, 'StateFlags'))),
    betaKey: str(vdfGet(obj(vdfGet(root, 'UserConfig')), 'BetaKey')) ?? '',
    mountedBetaKey: str(vdfGet(obj(vdfGet(root, 'MountedConfig')), 'BetaKey')) ?? '',
    bytesToDownload: num(str(vdfGet(root, 'BytesToDownload'))),
    bytesDownloaded: num(str(vdfGet(root, 'BytesDownloaded')))
  }
}

export type BranchInput = { manifest: AppManifest | null; steamOpen: boolean; written?: boolean }

// ok = bonne branche et rien en attente ; branch = mauvaise branche choisie ; updating = Steam doit encore
// telecharger / installer (bonne branche) ; unknown = fichier illisible (on ne bloque pas JOUER pour ca)
export function nanosBranchState({ manifest, steamOpen, written = false }: BranchInput): NanosState {
  if (!manifest) return { status: 'unknown', steamOpen, percent: null, stalled: false, written }
  const base = { buildId: manifest.buildId, betaKey: manifest.betaKey, steamOpen, written }
  if (manifest.betaKey.toLowerCase() !== NANOS_BRANCH) return { ...base, status: 'branch', percent: null, stalled: false }
  const flags = manifest.stateFlags
  const pending =
    !(flags & APP_STATE.fullyInstalled) ||
    (flags & NOT_READY) !== 0 ||
    manifest.mountedBetaKey.toLowerCase() !== NANOS_BRANCH ||
    (manifest.targetBuildId !== '' && manifest.targetBuildId !== '0' && manifest.targetBuildId !== manifest.buildId)
  if (!pending) return { ...base, status: 'ok', percent: null, stalled: false }
  const percent = manifest.bytesToDownload > 0 ? Math.max(0, Math.min(100, Math.floor((manifest.bytesDownloaded / manifest.bytesToDownload) * 100))) : null
  // En attente sans que Steam y travaille (mise a jour en pause, ou « mettre a jour au lancement ») : le joueur doit la lancer dans Steam
  const stalled = steamOpen && (flags & ACTIVE) === 0
  return { ...base, status: 'updating', percent: (flags & ACTIVE) !== 0 ? percent : null, stalled }
}

const quote = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

function matchingClose(tokens: Token[], openIndex: number): number {
  let depth = 0
  for (let i = openIndex; i < tokens.length; i++) {
    if (tokens[i]!.kind === 'open') depth++
    else if (tokens[i]!.kind === 'close' && --depth === 0) return i
  }
  return -1
}

const lineStart = (text: string, index: number): number => text.lastIndexOf('\n', index - 1) + 1
const indentAt = (text: string, index: number): string => /^[ \t]*/.exec(text.slice(lineStart(text, index)))?.[0] ?? ''

// Pose UserConfig > BetaKey dans le texte d'un appmanifest sans toucher au reste (tabulations, fins de ligne,
// ordre des cles). null si le fichier n'a pas la forme attendue : on n'ecrit rien dans ce cas.
export function setUserConfigBetaKey(text: string, branch: string): string | null {
  const tokens = tokenizeVdf(text)
  const rootOpen = tokens.findIndex(t => t.kind === 'open')
  if (rootOpen !== 1 || tokens[0]?.kind !== 'string' || tokens[0].value.toLowerCase() !== 'appstate') return null
  const rootClose = matchingClose(tokens, rootOpen)
  if (rootClose < 0) return null
  const eol = text.includes('\r\n') ? '\r\n' : '\n'

  // Cherche "UserConfig" { ... } directement sous AppState
  for (let i = rootOpen + 1; i < rootClose; i++) {
    const token = tokens[i]!
    if (token.kind === 'open') { i = matchingClose(tokens, i); if (i < 0) return null; continue }
    if (token.kind !== 'string') continue
    const next = tokens[i + 1]
    if (next?.kind === 'string') { i++; continue }
    if (next?.kind !== 'open' || token.value.toLowerCase() !== 'userconfig') continue
    const close = matchingClose(tokens, i + 1)
    if (close < 0) return null
    for (let j = i + 2; j < close; j++) {
      const key = tokens[j]!
      if (key.kind === 'open') { j = matchingClose(tokens, j); continue }
      const value = tokens[j + 1]
      if (key.kind === 'string' && value?.kind === 'string') {
        if (key.value.toLowerCase() === 'betakey') return text.slice(0, value.start) + quote(branch) + text.slice(value.end)
        j++
      }
    }
    // Pas de BetaKey : ligne ajoutee juste avant l'accolade fermante du bloc
    const closeToken = tokens[close]!
    const at = lineStart(text, closeToken.start)
    const inner = `${indentAt(text, closeToken.start)}\t`
    if (at === closeToken.start - indentAt(text, closeToken.start).length) return `${text.slice(0, at)}${inner}"BetaKey"\t\t${quote(branch)}${eol}${text.slice(at)}`
    return `${text.slice(0, closeToken.start)}${eol}${inner}"BetaKey"\t\t${quote(branch)}${eol}${text.slice(closeToken.start)}`
  }

  // Pas de bloc UserConfig : on l'ajoute a la fin d'AppState
  const closeToken = tokens[rootClose]!
  const at = lineStart(text, closeToken.start)
  const indent = `${indentAt(text, closeToken.start)}\t`
  const block = `${indent}"UserConfig"${eol}${indent}{${eol}${indent}\t"BetaKey"\t\t${quote(branch)}${eol}${indent}}${eol}`
  if (at === closeToken.start - indentAt(text, closeToken.start).length) return text.slice(0, at) + block + text.slice(at)
  return `${text.slice(0, closeToken.start)}${eol}${block}${text.slice(closeToken.start)}`
}
