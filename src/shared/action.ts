import type { AccountState, GameDetection, MapState, ServerChoice, ServerStatus } from './contracts'
import { formatBytes, formatEta } from './map'

// Le bouton unique en bas de la colonne : toujours la prochaine chose a faire pour pouvoir jouer.
// id = ce que fait un clic ; tone = rendu (red = plaque rouge, bone = plaque os, progress = barre, wait = grise)
export type PlayActionId = 'none' | 'install-game' | 'map-download' | 'map-pause' | 'map-retry' | 'apply' | 'play'
export type PlayAction = { id: PlayActionId; tone: 'red' | 'bone' | 'progress' | 'wait'; label: string; detail: string; link?: string; percent?: number }

export function playAction({ account, game, map, status, choice }: { account: AccountState | null; game: GameDetection | null; map: MapState; status: ServerStatus | null; choice: ServerChoice }): PlayAction {
  if (!game || !account) return { id: 'none', tone: 'wait', label: 'Chargement…', detail: '' }
  if (!game.steamFound) return { id: 'none', tone: 'wait', label: 'Steam introuvable', detail: 'Installe Steam puis relance le launcher.' }
  if (!game.installed) return { id: 'install-game', tone: 'red', label: 'Installer le jeu', detail: 'nanos world, gratuit sur Steam' }
  if (account.ban) return { id: 'none', tone: 'wait', label: 'Accès suspendu', detail: account.ban.reason || 'Voir ton profil' }

  switch (map.status) {
    case 'checking': return { id: 'none', tone: 'wait', label: 'Vérification…', detail: 'Lecture de la map' }
    case 'missing': return { id: 'map-download', tone: 'red', label: 'Télécharger la map', detail: `${map.name} · ${formatBytes(map.downloadBytes)}`, link: 'via Cloudflare' }
    case 'outdated': return { id: 'map-download', tone: 'bone', label: 'Mettre à jour', detail: `${map.installed ?? '?'} → ${map.version} · ${formatBytes(map.downloadBytes)}` }
    case 'downloading': {
      const percent = map.totalBytes > 0 ? Math.min(99, Math.floor((map.doneBytes / map.totalBytes) * 100)) : 0
      const eta = map.bytesPerSecond > 0 ? formatEta((map.totalBytes - map.doneBytes) / map.bytesPerSecond) : ''
      return { id: 'map-pause', tone: 'progress', label: `Téléchargement ${percent} %`, percent, detail: `${formatBytes(map.doneBytes)} / ${formatBytes(map.totalBytes)}${map.bytesPerSecond > 0 ? ` · ${formatBytes(map.bytesPerSecond)}/s` : ''}${eta ? ` · ${eta}` : ''}`, link: 'Pause' }
    }
    case 'paused': return { id: 'map-download', tone: 'red', label: 'Reprendre', detail: `${formatBytes(map.doneBytes)} / ${formatBytes(map.totalBytes)} · en pause` }
    case 'error': return { id: 'map-retry', tone: 'red', label: 'Réessayer', detail: map.message }
    default: break
  }

  // Whitelist : seulement si elle est active sur le serveur choisi. Le staff passe toujours.
  if (account.whitelistEnabled[choice] && !account.whitelisted && account.staffLevel < 10) {
    const app = account.whitelist?.status
    if (!app || app === 'draft' || app === 'changes_requested') return { id: 'apply', tone: 'red', label: app ? 'Finir ma candidature' : 'Déposer ma candidature', detail: 'La whitelist est obligatoire' }
    if (app === 'rejected') return { id: 'none', tone: 'wait', label: 'Candidature refusée', detail: 'Voir l’onglet Whitelist' }
    return { id: 'none', tone: 'wait', label: 'En attente du conseil', detail: 'Whitelist en examen', link: 'Voir' }
  }

  const where = map.status === 'ready' ? `Map ${map.version}` : 'Prêt'
  if (status && !status.online) return { id: 'play', tone: 'red', label: 'Jouer', detail: `${where} · serveur hors ligne` }
  return { id: 'play', tone: 'red', label: 'Jouer', detail: status ? `${where} · ${status.latency} ms` : where }
}
