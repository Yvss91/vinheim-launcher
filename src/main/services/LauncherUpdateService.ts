import { app } from 'electron'
import electronUpdater from 'electron-updater'
import type { UpdateState } from '../../shared/contracts'

// Mise a jour automatique depuis les GitHub Releases de Yvss91/vinheim-launcher (bloc "publish" du package.json).
// A chaque ouverture (puis toutes les 4 h) : la nouvelle version se telecharge, puis s'installe TOUTE SEULE
// (le launcher se ferme, s'installe en silence et se relance). Le bouton METTRE A JOUR reste un secours.
const { autoUpdater } = electronUpdater
const CHECK_EVERY_MS = 4 * 60 * 60_000
export const AUTO_INSTALL_DELAY_MS = 2_000 // le temps d'afficher « installation » avant la fermeture

export class LauncherUpdateService {
  private state: UpdateState = { status: 'idle' }

  constructor(private readonly onChange: (state: UpdateState) => void, private readonly log: (message: string) => void) {}

  current(): UpdateState { return this.state }

  start(): void {
    // En dev (npm run dev) il n'y a ni installateur ni app-update.yml
    if (!app.isPackaged) { this.set({ status: 'disabled' }); return }
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.on('checking-for-update', () => this.set({ status: 'checking' }))
    autoUpdater.on('update-not-available', () => this.set({ status: 'up-to-date' }))
    autoUpdater.on('update-available', info => this.set({ status: 'downloading', version: info.version, percent: 0 }))
    autoUpdater.on('download-progress', progress => this.set({ status: 'downloading', version: 'version' in this.state ? this.state.version : '', percent: Math.round(progress.percent) }))
    autoUpdater.on('update-downloaded', info => {
      this.set({ status: 'ready', version: info.version })
      this.log(`Mise a jour ${info.version} telechargee : installation automatique.`)
      setTimeout(() => this.install(), AUTO_INSTALL_DELAY_MS)
    })
    autoUpdater.on('error', error => { this.log(`Mise a jour : ${error.message}`); this.set({ status: 'error', message: 'Mise à jour impossible pour le moment.' }) })
    void this.check()
    setInterval(() => void this.check(), CHECK_EVERY_MS)
  }

  async check(): Promise<void> {
    if (!app.isPackaged || this.state.status === 'downloading' || this.state.status === 'ready') return
    await autoUpdater.checkForUpdates().catch(() => undefined) // l'erreur passe par l'evenement 'error'
  }

  // Ferme le launcher, installe la mise a jour en silence et le relance
  private installing = false
  install(): void {
    if (this.state.status !== 'ready' || this.installing) return
    this.installing = true
    autoUpdater.quitAndInstall(true, true)
  }

  private set(state: UpdateState): void { this.state = state; this.onChange(state) }
}
