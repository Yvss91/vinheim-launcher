import { shell } from 'electron'
import { execFileSync } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { STEAM_APPS, STEAM_INSTALL_APP_ID, type GameDetection, type GameServerAddress, type LaunchResult } from '../../shared/contracts'

// {ip} et {port} remplaces, puis decoupe en arguments (les reglages sont deja valides par zod)
export function buildConnectArgs(template: string, host: string, port: number): string[] {
  return template.replaceAll('{ip}', host).replaceAll('{port}', String(port)).split(/\s+/).filter(Boolean)
}

// Vrai si le port UDP du serveur est deja pris sur ce PC, donc si le serveur tourne ici
export function isServerRunningLocally(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createSocket('udp4')
    socket.once('error', (error: NodeJS.ErrnoException) => { socket.close(); resolve(error.code === 'EADDRINUSE') })
    socket.bind({ port, exclusive: true }, () => socket.close(() => resolve(false)))
  })
}

function readSteamPath(): string | null {
  try {
    const output = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { encoding: 'utf8', windowsHide: true })
    const match = /SteamPath\s+REG_SZ\s+(.+)/.exec(output)
    return match?.[1] ? path.normalize(match[1].trim()) : null
  } catch { return null }
}

function steamLibraries(steamPath: string): string[] {
  const libraries = [steamPath]
  try {
    const vdf = readFileSync(path.join(steamPath, 'steamapps', 'libraryfolders.vdf'), 'utf8')
    for (const match of vdf.matchAll(/"path"\s+"([^"]+)"/g)) if (match[1]) libraries.push(match[1].replace(/\\\\/g, '\\'))
  } catch { /* bibliotheque par defaut seulement */ }
  return [...new Set(libraries)]
}

// appmanifest_<id>.acf : "installdir"  "nanos world" -> dossier sous steamapps/common
export function parseInstallDir(acf: string): string | null {
  const match = /"installdir"\s+"([^"]+)"/i.exec(acf)
  const dir = match?.[1]?.trim()
  return dir && !/[\\/]|\.\./.test(dir) ? dir : null
}

export class GameLauncherService {
  // Dossier d'installation de nanos world (la map se pose dans son sous-dossier Assets), null si introuvable
  installFolder(): string | null {
    const detection = this.detect()
    if (!detection.installed || !detection.appId || !detection.libraryPath) return null
    try {
      const dir = parseInstallDir(readFileSync(path.join(detection.libraryPath, 'steamapps', `appmanifest_${detection.appId}.acf`), 'utf8'))
      return dir ? path.join(detection.libraryPath, 'steamapps', 'common', dir) : null
    } catch { return null }
  }

  detect(): GameDetection {
    if (process.platform !== 'win32') return { steamFound: false, installed: false }
    const steamPath = readSteamPath()
    if (!steamPath) return { steamFound: false, installed: false }
    for (const steamApp of STEAM_APPS) {
      for (const library of steamLibraries(steamPath)) {
        if (existsSync(path.join(library, 'steamapps', `appmanifest_${steamApp.id}.acf`))) return { steamFound: true, installed: true, appId: steamApp.id, appName: steamApp.name, libraryPath: library }
      }
    }
    return { steamFound: true, installed: false }
  }

  async install(): Promise<void> { await shell.openExternal(`steam://install/${STEAM_INSTALL_APP_ID}`) }

  // Lance nanos world par Steam : steam://run/<appid>//<arguments>
  async launch(connectArgs: string, server: GameServerAddress): Promise<LaunchResult> {
    const detection = this.detect()
    if (!detection.steamFound) return { success: false, message: 'Steam est introuvable sur cet ordinateur.' }
    if (!detection.installed || !detection.appId) return { success: false, message: "nanos world n'est pas installé. Installe-le depuis l'onglet Installation." }
    // Depuis le PC qui heberge, la box bloque souvent l'IP publique : on passe par 127.0.0.1
    const local = await isServerRunningLocally(server.port)
    const host = local ? '127.0.0.1' : server.host
    const args = buildConnectArgs(connectArgs, host, server.port)
    const uri = `steam://run/${detection.appId}//${encodeURIComponent(args.join(' '))}`
    await shell.openExternal(uri)
    return { success: true, message: local ? 'nanos world démarre sur ton serveur local. Bonne traversée, voyageur !' : 'nanos world démarre. Bonne traversée, voyageur !' }
  }
}
