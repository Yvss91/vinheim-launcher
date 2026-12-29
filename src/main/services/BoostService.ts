import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

// Boost FPS : baisse les reglages graphiques de nanos world AVANT le lancement (GameUserSettings.ini), et les remet quand
// le joueur le coupe. Le jeu lit ce fichier au demarrage et le reecrit en se fermant : on n'y touche jamais s'il tourne.

// Paliers vises (0 = bas, 1 = moyen, 2 = eleve...). Un reglage deja plus bas n'est jamais remonte.
const TARGETS: Record<string, number> = {
  'sg.ViewDistanceQuality': 1, 'sg.ShadowQuality': 1, 'sg.GlobalIlluminationQuality': 1, 'sg.ReflectionQuality': 1,
  'sg.PostProcessQuality': 1, 'sg.EffectsQuality': 1, 'sg.FoliageQuality': 1
}
// Qualite par defaut, sans le boost : « moyen » partout. Posee UNE fois : un joueur qui remonte ensuite ses reglages les garde
const MEDIUM = 1
const DEFAULTS = [...Object.keys(TARGETS), 'sg.AntiAliasingQuality', 'sg.TextureQuality', 'sg.ShadingQuality']
// Mise a l'echelle : seulement si le joueur utilise TSR (1) en taille native (0) ; 1 = qualite. FSR et DLSS restent tels quels
const UPSCALING = 'UpscalingQuality'

// Valeur du joueur et valeur posee, par reglage
export type BoostBackup = Record<string, { before: string; boosted: string }>

const pattern = (key: string): RegExp => key === UPSCALING ? /(\bUpscalingQuality=)(\d+)/ : new RegExp(`(^${key.replace('.', '\\.')}=)(\\d+)`, 'm')
const read = (ini: string, key: string): string | null => pattern(key).exec(ini)?.[2] ?? null
const write = (ini: string, key: string, value: string): string => ini.replace(pattern(key), (_all, name: string) => name + value)

// Coupe le boost : rend chaque valeur du joueur, sauf celles qu'il a changees lui-meme depuis
export function removeBoost(ini: string, backup: BoostBackup): string {
  return Object.entries(backup).reduce((text, [key, { before, boosted }]) => read(text, key) === boosted ? write(text, key, before) : text, ini)
}

export function applyBoost(ini: string, previous: BoostBackup): { ini: string; backup: BoostBackup } {
  let text = removeBoost(ini, previous)
  const backup: BoostBackup = {}
  const set = (key: string, before: string, boosted: string): void => { backup[key] = { before, boosted }; text = write(text, key, boosted) }
  for (const [key, target] of Object.entries(TARGETS)) {
    const before = read(text, key)
    if (before !== null && Number(before) > target) set(key, before, String(target))
  }
  if (/\bUpscalingMethod=1\b/.test(text) && read(text, UPSCALING) === '0') set(UPSCALING, '0', '1')
  return { ini: text, backup }
}

// Ramene a « moyen » ce qui est au-dessus ; un reglage plus bas n'est jamais remonte
export function applyMedium(ini: string): string {
  return DEFAULTS.reduce((text, key) => Number(read(text, key) ?? 0) > MEDIUM ? write(text, key, String(MEDIUM)) : text, ini)
}

export function isGameRunning(): boolean {
  try {
    return /NanosWorld/i.test(execFileSync('tasklist', ['/FI', 'IMAGENAME eq NanosWorld-Win64-Shipping.exe', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5_000 }))
  } catch { return true } // dans le doute, on ne touche pas au fichier
}

export const gameSettingsFile = (): string => path.join(process.env.LOCALAPPDATA ?? '', 'NanosWorld', 'Saved', 'Config', 'Windows', 'GameUserSettings.ini')

// applied = fichier a jour ; running = jeu ouvert ; missing = nanos jamais lance sur ce PC
export type BoostResult = 'applied' | 'running' | 'missing'

export class BoostService {
  constructor(private readonly backupFile: string, private readonly iniFile = gameSettingsFile, private readonly running = isGameRunning,
    private readonly mediumFile = path.join(path.dirname(backupFile), 'qualite-moyenne.json')) {}

  async sync(on: boolean): Promise<BoostResult> {
    const file = this.iniFile()
    if (!existsSync(file)) return 'missing'
    const previous = await this.backup()
    const first = !existsSync(this.mediumFile)
    if (!on && !first && Object.keys(previous).length === 0) return 'applied'
    if (this.running()) return 'running'
    const raw = await readFile(file)
    // Unreal ecrit en UTF-16 des qu'un caractere n'est pas ASCII
    const utf16 = raw[0] === 0xff && raw[1] === 0xfe
    const text = raw.toString(utf16 ? 'utf16le' : 'utf8')
    // « Moyen » d'abord : couper le boost rend alors cette qualite, pas l'ultra d'avant
    const own = removeBoost(text, previous)
    const base = first ? applyMedium(own) : own
    const next = on ? applyBoost(base, {}) : { ini: base, backup: {} }
    // Les valeurs du joueur sont gardees avant d'etre remplacees : une coupure entre les deux ne les perd pas
    if (on) await this.replace(this.backupFile, JSON.stringify(next.backup, null, 2))
    if (next.ini !== text) await this.replace(file, Buffer.from(next.ini, utf16 ? 'utf16le' : 'utf8'))
    if (!on) await this.replace(this.backupFile, '{}')
    if (first) await this.replace(this.mediumFile, '{}')
    return 'applied'
  }

  private async backup(): Promise<BoostBackup> {
    try {
      const data = JSON.parse(await readFile(this.backupFile, 'utf8')) as BoostBackup
      const valid = Object.entries(data).filter(([key, v]) => (key in TARGETS || key === UPSCALING) && /^\d+$/.test(v?.before) && /^\d+$/.test(v?.boosted))
      return Object.fromEntries(valid)
    } catch { return {} }
  }

  private async replace(file: string, data: string | Buffer): Promise<void> {
    await writeFile(`${file}.vinheim`, data)
    await rename(`${file}.vinheim`, file)
  }
}
