import { app } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { GameServerAddress, LauncherSettings } from '../../shared/contracts'
import { launcherSettingsSchema } from '../../shared/validation'

// Adresse de secours, figee au build (define dans electron.vite.config.ts, depuis le .env) ;
// sans .env : serveur Vinheim du VPS (Config.toml du VPS : port 7777, query 7778)
export const buildServer = (): GameServerAddress => ({
  host: process.env.VINHEIM_SERVER_HOST || '51.38.115.118',
  port: Number(process.env.VINHEIM_SERVER_PORT || 7777),
  queryPort: Number(process.env.VINHEIM_SERVER_QUERY_PORT || 7778)
})

// Ports du serveur DEV (Config.toml du DEV : port 7797, query 7798), surchargeables au build
export const devPorts = (): { port: number; queryPort: number } => ({
  port: Number(process.env.VINHEIM_DEV_SERVER_PORT || 7797),
  queryPort: Number(process.env.VINHEIM_DEV_SERVER_QUERY_PORT || 7798)
})

// Valeurs usine. L'adresse du serveur n'est pas un reglage : elle vient du site (voir currentServer)
const defaults = (): LauncherSettings => ({
  closeOnLaunch: false,
  launchAtStartup: false,
  updateChannel: 'dev',
  gameServer: 'main',
  autoUpdateMap: true,
  boostFps: false,
  shareDiag: 'ask',
  language: 'fr',
  theme: 'vinheim'
})

export class SettingsService {
  private get file(): string { return path.join(app.getPath('userData'), 'settings.json') }
  async get(): Promise<LauncherSettings> {
    try {
      const merged = { ...defaults(), ...JSON.parse(await readFile(this.file, 'utf8')) as Partial<LauncherSettings> }
      return launcherSettingsSchema.parse(merged)
    } catch { return defaults() }
  }
  async save(settings: LauncherSettings): Promise<LauncherSettings> {
    await writeFile(this.file, JSON.stringify(settings, null, 2), 'utf8')
    app.setLoginItemSettings({ openAtLogin: settings.launchAtStartup })
    return settings
  }
}
