import type { GameDetection, MapState, NanosState, ServerStatus, UpdateState } from './contracts'
import { formatBytes, formatEta, formatProgress } from './map'

// Ce qu'affiche le mini launcher, decide ici (fonction pure, testee) a partir de l'etat du jeu, de Steam,
// de la map et du serveur. Trois etats : mise a jour, pret, probleme (cause exacte + solution en mots simples).

export type ProblemCode = 'nogame' | 'steam' | 'server' | 'disk' | 'network' | 'manifest' | 'corrupt' | 'branch' | 'nanos'
// action du gros bouton en cas de probleme : retry = REESSAYER ; install = ouvre l'installation Steam ; steam = ouvre Steam ;
// branch = ouvre la page de nanos world dans Steam (choisir la branche bleeding-edge, ou mettre le jeu a jour)
export type ProblemAction = 'retry' | 'install' | 'steam' | 'branch'

export type LauncherView =
  | { phase: 'checking'; line: string }
  | { phase: 'update'; line: string; percent: number | null; detail: string; paused: boolean; canPause: boolean; steam?: boolean }
  | { phase: 'ready'; line: string }
  | { phase: 'problem'; code: ProblemCode; title: string; solution: string; action: ProblemAction }

export type ViewInput = {
  game: GameDetection | null
  map: MapState
  // null = pas encore regarde
  steamRunning: boolean | null
  server: ServerStatus | null
  // Branche Steam de nanos world ; null = pas encore regarde (absent = pas de controle)
  nanos?: NanosState | null
}

const problem = (code: ProblemCode, title: string, solution: string, action: ProblemAction = 'retry'): LauncherView => ({ phase: 'problem', code, title, solution, action })

export function gigabytes(bytes: number): string {
  const go = Math.max(0.1, Math.ceil((bytes / 1024 ** 3) * 10) / 10)
  return `${go.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go`
}

export function computeView({ game, map, steamRunning, server, nanos }: ViewInput): LauncherView {
  if (game && !game.installed) return problem('nogame', 'nanos world Playtest n’est pas installé', 'Installe nanos world Playtest sur Steam, puis Réessayer.', 'install')

  switch (map.status) {
    case 'checking': return { phase: 'checking', line: 'Vérification de la carte…' }
    case 'missing':
    case 'outdated':
      return { phase: 'update', line: map.status === 'missing' ? 'Préparation du téléchargement de la carte…' : map.installed === map.version ? 'Réparation de fichiers de la carte…' : 'Nouvelle version de la carte…', percent: 0, detail: `${formatBytes(map.downloadBytes)} à télécharger`, paused: false, canPause: false }
    case 'downloading':
    case 'paused': {
      const percent = map.percent ?? (map.totalBytes > 0 ? Math.min(100, Math.floor((map.doneBytes / map.totalBytes) * 100)) : 0)
      const sizes = formatProgress(map.doneBytes, map.totalBytes)
      if (map.status === 'paused') return { phase: 'update', line: 'Téléchargement en pause', percent, detail: sizes, paused: true, canPause: true }
      // Il reste des essais : jamais « Connexion coupée » ici, seulement en echec definitif (status error)
      if (map.retryInSeconds) return { phase: 'update', line: `${map.retryReason === 'busy' ? 'Serveur très demandé, reprise' : 'Reprise automatique'} dans ${map.retryInSeconds} s`, percent, detail: sizes, paused: false, canPause: true }
      const left = map.secondsLeft ? formatEta(map.secondsLeft) : map.bytesPerSecond > 0 ? formatEta(Math.max(0, map.totalBytes - map.doneBytes) / map.bytesPerSecond) : ''
      // Presque tous les octets sont la : le nombre de fichiers restants dit mieux ou on en est que des Ko/s
      const filesLeft = map.filesLeft ?? 0
      const speed = filesLeft > 1 && map.doneBytes >= map.totalBytes * 0.99 ? ` · ${filesLeft.toLocaleString('fr-FR')} fichiers` : map.bytesPerSecond > 0 ? ` · ${formatBytes(map.bytesPerSecond)}/s` : ''
      return { phase: 'update', line: `Mise à jour de la carte ${map.version}`, percent, detail: `${sizes}${speed}${left ? ` · ${left} restantes` : ''}`, paused: false, canPause: true }
    }
    case 'scanning': {
      const percent = map.totalBytes > 0 ? Math.min(100, Math.floor((map.doneBytes / map.totalBytes) * 100)) : 0
      return { phase: 'update', line: 'Vérification des fichiers de la carte…', percent, detail: `${formatProgress(map.doneBytes, map.totalBytes)} vérifiés`, paused: false, canPause: false }
    }
    case 'verifying': {
      const total = map.totalFiles ?? 0
      const moved = map.doneFiles ?? 0
      return { phase: 'update', line: 'Installation de la nouvelle carte…', percent: total > 0 ? Math.min(100, Math.floor((moved / total) * 100)) : 100, detail: total > 0 ? `${moved.toLocaleString('fr-FR')} / ${total.toLocaleString('fr-FR')} fichiers en place` : 'Vérification terminée', paused: false, canPause: false }
    }
    case 'error':
      switch (map.reason) {
        case 'nogame': return problem('nogame', 'nanos world Playtest n’est pas installé', 'Installe nanos world Playtest sur Steam, puis Réessayer.', 'install')
        case 'disk': return problem('disk', 'Disque plein', `Libère ${gigabytes(map.needBytes ?? 0)} sur le disque de nanos world, puis Réessayer.`)
        case 'manifest': return problem('manifest', 'Serveur de la carte indisponible', 'Réessaie dans quelques minutes.')
        case 'corrupt': return problem('corrupt', 'Un fichier de la carte arrive abîmé', 'Réessaie plus tard. Si ça continue, demande de l’aide sur Discord.')
        default: return problem('network', 'Connexion coupée', 'Vérifie ta connexion internet. Le téléchargement reprendra où il en était.')
      }
    case 'disabled':
    case 'ready':
      break
  }

  // Le serveur tourne en nanos world Playtest bleeding-edge : autre branche ou mise a jour en attente = connexion refusee
  if (nanos?.status === 'branch') {
    return nanos.steamOpen
      ? problem('branch', 'Version de nanos world', 'Dans Steam : clic droit sur nanos world Playtest > Propriétés > Versions bêta > bleeding-edge.', 'branch')
      : problem('branch', 'Version de nanos world', 'Ouvre Steam, puis choisis la version bêta bleeding-edge de nanos world Playtest.', 'steam')
  }
  if (nanos?.status === 'updating') {
    if (!nanos.steamOpen) return problem('steam', 'Steam est fermé', 'Ouvre Steam pour mettre nanos world à jour.', 'steam')
    // C'est Steam qui met nanos world a jour, jamais le launcher : le texte le dit et le bouton ouvre Steam
    if (nanos.stalled) return problem('nanos', 'Mets nanos world à jour dans Steam', 'Bibliothèque > nanos world Playtest > Mettre à jour', 'branch')
    return { phase: 'update', line: 'Steam met nanos world à jour', percent: nanos.percent, detail: 'Attends la fin dans Steam', paused: false, canPause: false, steam: true }
  }
  if (steamRunning === false) return problem('steam', 'Steam est fermé', 'Steam doit être ouvert pour lancer Vinheim.', 'steam')
  if (server && !server.online) return problem('server', 'Le serveur ne répond pas', 'Le serveur redémarre, réessaie dans quelques minutes.')
  return { phase: 'ready', line: 'Prêt à jouer' }
}

// Pied de fenetre : serveur et version de la carte
export function serverLine(server: ServerStatus | null): string {
  if (!server) return 'Serveur…'
  return server.online ? `Serveur en ligne · ${server.players} / ${server.maxPlayers || 64}` : 'Serveur hors ligne'
}

export function mapLine(map: MapState): string {
  if ('version' in map && map.version) return `Carte v${map.version}`
  return ''
}

// Mise a jour du launcher lui-meme (GitHub Releases) : prioritaire sur tout le reste a l'ecran. null = rien a
// montrer (a jour, verification en cours, ou echec : on laisse jouer avec la version actuelle).
export type LauncherUpdateView =
  | { phase: 'downloading'; line: string; percent: number }
  | { phase: 'ready'; line: string; sub: string }

export function launcherUpdateView(update: UpdateState | null): LauncherUpdateView | null {
  if (!update) return null
  const v = 'version' in update && update.version ? ` ${update.version}` : ''
  if (update.status === 'downloading') return { phase: 'downloading', line: `Nouvelle version du launcher${v} : téléchargement`, percent: Math.max(0, Math.min(100, Math.round(update.percent || 0))) }
  if (update.status === 'ready') return { phase: 'ready', line: `Nouvelle version du launcher${v} : installation`, sub: 'Le launcher redémarre tout seul dans quelques secondes.' }
  return null
}
