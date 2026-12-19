import { shell } from 'electron'
import { execFile } from 'node:child_process'
import { copyFile, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { GameDetection, NanosState } from '../../shared/contracts'
import { NANOS_BRANCH, NANOS_PLAYTEST_APP_ID, nanosBranchState, readAppManifest, setUserConfigBetaKey } from '../../shared/nanosBranch'

// Force la branche bleeding-edge de nanos world Playtest et attend qu'elle soit a jour avant JOUER.
// - Steam ferme : BetaKey "bleeding-edge" ecrit dans UserConfig de appmanifest_2189700.acf (copie .vinheim.bak avant,
//   ecriture dans un fichier temporaire puis renommage). Steam lit ce choix a son prochain demarrage et telecharge la branche.
// - Steam ouvert : on n'ecrit jamais (Steam garde le fichier en memoire et l'ecraserait) ; le joueur choisit la branche
//   dans Proprietes > Versions beta, le launcher ouvre la page du jeu dans Steam.
// La branche bleeding-edge de 2189700 est publique (pas de code beta) : relevé api.steamcmd.net le 2026-12-19.

// Steam tourne-t-il (steam.exe), connecte ou non : c'est ce qui compte pour ne pas ecrire sous ses pieds
export function steamProcessRunning(): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false)
  return new Promise(resolve => {
    execFile('tasklist', ['/FI', 'IMAGENAME eq steam.exe', '/NH', '/FO', 'CSV'], { windowsHide: true, timeout: 5_000 }, (error, stdout) => {
      // En cas de doute on considere Steam ouvert : on n'ecrit pas
      resolve(error ? true : /"steam\.exe"/i.test(stdout))
    })
  })
}

export class NanosBranchService {
  // Une seule ecriture par session : si Steam remet autre chose, on n'insiste pas (le message guide prend le relais)
  private written = false

  constructor(private readonly detect: () => GameDetection, private readonly log: (message: string) => void, private readonly isSteamOpen: () => Promise<boolean> = steamProcessRunning) {}

  private manifestPath(): string | null {
    const detection = this.detect()
    if (!detection.installed || detection.appId !== NANOS_PLAYTEST_APP_ID || !detection.libraryPath) return null
    return path.join(detection.libraryPath, 'steamapps', `appmanifest_${NANOS_PLAYTEST_APP_ID}.acf`)
  }

  async state(): Promise<NanosState> {
    const file = this.manifestPath()
    const steamOpen = await this.isSteamOpen()
    if (!file) return nanosBranchState({ manifest: null, steamOpen })
    let text: string
    try { text = await readFile(file, 'utf8') } catch { return nanosBranchState({ manifest: null, steamOpen }) }
    const current = nanosBranchState({ manifest: readAppManifest(text), steamOpen, written: this.written })
    if (current.status !== 'branch' || steamOpen || this.written) return current
    this.written = true
    const done = await this.writeBranch(file, text)
    return done ? nanosBranchState({ manifest: readAppManifest(done), steamOpen, written: true }) : current
  }

  // Ecriture de la branche, Steam ferme seulement ; rend le nouveau texte, ou null si rien n'a ete ecrit
  private async writeBranch(file: string, text: string): Promise<string | null> {
    const next = setUserConfigBetaKey(text, NANOS_BRANCH)
    if (!next) { this.log(`Branche nanos world : ${path.basename(file)} a une forme inattendue, rien n'est ecrit`); return null }
    const temp = `${file}.vinheim.tmp`
    try {
      await copyFile(file, `${file}.vinheim.bak`)
      await writeFile(temp, next, 'utf8')
      // Steam a pu demarrer entre-temps : derniere verification juste avant de remplacer le fichier
      if (await this.isSteamOpen()) { this.log('Branche nanos world : Steam vient de demarrer, ecriture annulee'); return null }
      await rename(temp, file)
      const check = readAppManifest(await readFile(file, 'utf8'))
      if (check?.betaKey !== NANOS_BRANCH) { this.log('Branche nanos world : relecture differente apres ecriture'); return null }
      this.log(`Branche nanos world : ${NANOS_BRANCH} pose dans ${file} (Steam ferme, copie .vinheim.bak)`)
      return next
    } catch (error) {
      this.log(`Branche nanos world : ecriture impossible (${error instanceof Error ? error.message : String(error)})`)
      return null
    }
  }

  // Page du jeu dans la bibliotheque Steam (le joueur y fait clic droit > Proprietes > Versions beta)
  openBranch(): Promise<void> { return shell.openExternal(`steam://nav/games/details/${NANOS_PLAYTEST_APP_ID}`) }

  // Mise a jour bloquee (en pause, ou Steam reglé sur « mettre a jour au lancement ») : steam://validate verifie
  // l'installation et telecharge ce qui manque de la branche choisie. steam://install ne fait rien sur un jeu deja installe.
  forceUpdate(): Promise<void> { return shell.openExternal(`steam://validate/${NANOS_PLAYTEST_APP_ID}`) }
}
