// [CONFIGS-PC] Donnees techniques envoyees au site quand le joueur l'accepte : materiel, reglages du jeu, journaux de
// nanos world. Fonctions pures (testees) : la lecture du PC est dans main/services/DiagService.ts.

export type PcSpecs = {
  cpu: string; cores: number | null; threads: number; ramGb: number; ramMhz: number | null
  gpus: Array<{ name: string; driver: string; vramGb: number | null }>
  os: string; laptop: boolean | null; disk: string | null
  screen: { width: number; height: number; hz: number } | null
  game: Record<string, number | string>
}

// Journal garde : le debut (chargement) et la fin (plantage), le milieu d'un journal enorme est coupe
export const LOG_HEAD = 200_000
export const LOG_TAIL = 800_000

/** Enleve du journal ce qui designe la personne : dossier Windows, nom du compte, adresses mail, IP, jetons. */
export function scrubLog(text: string, userName = ''): string {
  let out = text
    .replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\r\n"']+/gi, '$1joueur')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[mail]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]')
    .replace(/\b(token|secret|password|authorization|bearer)(["']?\s*[=:]\s*|\s+)\S+/gi, '$1$2[masque]')
  // Nom de compte tres court : il couperait des mots ordinaires
  if (userName.length >= 4) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${userName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'giu'), 'joueur')
  return out
}

export function clampLog(text: string): string {
  if (text.length <= LOG_HEAD + LOG_TAIL) return text
  return `${text.slice(0, LOG_HEAD)}\n[... ${text.length - LOG_HEAD - LOG_TAIL} caracteres coupes ...]\n${text.slice(-LOG_TAIL)}`
}

/** Partie passee sur Vinheim ? Les journaux d'un autre serveur nanos ne partent jamais. */
export const isVinheimLog = (text: string): boolean => /Loading Package 'vinlandsaga-rp'/.test(text)

/** Debut de la partie (heure du PC, premiere ligne du journal) : identifie le journal meme apres son renommage. */
export const logStart = (text: string): string | null => /^\uFEFF?(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(text)?.[1] ?? null

/** Lignes de l'ecran de chargement (secondes par etape), ecrites dans le journal des pages web du jeu. */
export const loadingLines = (cef: string): string[] => cef.split(/\r?\n/).filter(line => line.includes('[Chargement]')).slice(-20)

const GAME_KEYS = ['ResolutionSizeX', 'ResolutionSizeY', 'FullscreenMode', 'bUseVSync', 'FrameRateLimit', 'LastCPUBenchmarkResult', 'LastGPUBenchmarkResult']
const VIDEO_KEYS = ['GameMaxFPS', 'RHI', 'ShadowMapMethod', 'AntiAliasingMethod', 'UpscalingMethod', 'UpscalingQuality', 'FrameGenerationMethod', 'DLSSFrameGenerationMode', 'bRayTracing', 'bHardwareRayTracing', 'bMegaLights', 'AnimationQuality', 'bCEFGPUAcceleration']

/** Reglages graphiques de GameUserSettings.ini : liste fermee, rien d'autre du fichier (touches, son) n'est lu. */
export function gameSettings(ini: string): Record<string, number | string> {
  const out: Record<string, number | string> = {}
  const put = (key: string, raw: string): void => {
    const n = Number(raw)
    out[key] = Number.isFinite(n) ? Math.round(n * 100) / 100 : raw.slice(0, 20)
  }
  for (const [, key, raw] of ini.matchAll(/^(sg\.\w+)=(-?[\d.]+)\s*$/gm)) put(key!, raw!)
  for (const key of GAME_KEYS) { const m = new RegExp(`^${key}=([\\w.-]+)\\s*$`, 'm').exec(ini); if (m) put(key, m[1]!) }
  for (const key of VIDEO_KEYS) { const m = new RegExp(`[(,]${key}=([\\w.-]+)`).exec(ini); if (m) put(key, m[1]!) }
  return out
}

const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v : v ? [v] : []).filter(x => x && typeof x === 'object') as Array<Record<string, unknown>>
const text = (v: unknown, max = 100): string => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : ''
const gb = (bytes: unknown): number | null => { const n = Number(bytes); return n > 0 ? Math.round(n / 1024 ** 3 * 10) / 10 : null }

/** Reponse de PowerShell (main/services/DiagService.ts) -> cartes graphiques, disque du jeu, memoire, portable. */
export function parseHardware(raw: unknown): Pick<PcSpecs, 'gpus' | 'disk' | 'ramMhz' | 'laptop' | 'cores'> {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const vram = list(data.vram)
  return {
    gpus: list(data.gpu).map(g => ({
      name: text(g.Name), driver: text(g.DriverVersion, 40),
      // AdapterRAM plafonne a 4 Go : la vraie valeur est dans le registre, sous le meme nom de carte
      vramGb: gb(vram.find(v => text(v.name) === text(g.Name))?.size) ?? gb(g.AdapterRAM)
    })).filter(g => g.name).slice(0, 4),
    cores: Number(data.cores) > 0 ? Number(data.cores) : null,
    disk: text(data.disk, 20) || null,
    ramMhz: Number(data.ramMhz) > 0 ? Math.round(Number(data.ramMhz)) : null,
    laptop: Number(data.pcType) > 0 ? Number(data.pcType) === 2 : null
  }
}
