import { CircleUserRound } from 'lucide-react'
import type { UserSession } from '../../../shared/contracts'
import vinheimLogo from '../assets/vinheim-logo-horizontal.png'

export type PageId = 'home' | 'install' | 'whitelist' | 'profile' | 'dev-center' | 'settings'

const items: Array<{ id: PageId; label: string }> = [
  { id: 'home', label: 'Accueil' },
  { id: 'install', label: 'Installation' },
  { id: 'whitelist', label: 'Whitelist' },
  { id: 'profile', label: 'Profil' },
  { id: 'dev-center', label: 'Conseil' },
  { id: 'settings', label: 'Paramètres' }
]

const ROLE_LABEL: Record<string, string> = { player: 'Joueur', helper: 'Guide', moderator: 'Modérateur', administrator: 'Administrateur', developer: 'Développeur' }

// Barre du haut (DA du HUD) : logo, onglets texte soulignes de rouge comme la case choisie de la hotbar, Discord, profil
// roleLabel : grade du panel (Animateur, Moderateur...) ou « non connecte » ; absent = compte pas encore lu
export function Sidebar({ page, onChange, isStaff, session, roleLabel, discordUrl }: { page: PageId; onChange(page: PageId): void; isStaff: boolean; session: UserSession | null; roleLabel?: string; discordUrl: string }): React.JSX.Element {
  const role = session?.roles[0] ?? 'player'
  return <header className="topbar">
    <img className="topbar-logo" src={vinheimLogo} alt="Vinheim RP"/>
    <span className="topbar-sep" aria-hidden="true"/>
    <nav aria-label="Navigation principale">
      {items.filter(item => item.id !== 'dev-center' || isStaff).map(({ id, label }) =>
        <button key={id} type="button" className={page === id ? 'active' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => onChange(id)}>
          {label}{id === 'dev-center' && <small>Staff</small>}
        </button>
      )}
    </nav>
    <div className="topbar-right">
      <button className="plate" type="button" onClick={() => void window.vinheim.links.open(discordUrl).catch(() => undefined)}><span className="dm"/>Discord</button>
      <div className="profile-chip">
        <span className="avatar">{session?.avatarUrl ? <img src={session.avatarUrl} alt="" width={32} height={32}/> : session?.displayName ? session.displayName.replace(/[^\p{L}\p{N}]/gu, '').charAt(0).toUpperCase() || <CircleUserRound size={18}/> : <CircleUserRound size={18}/>}</span>
        <div><strong>{session?.displayName ?? (roleLabel ? 'Invité' : 'Chargement…')}</strong><small>{roleLabel ?? ROLE_LABEL[role] ?? role}</small></div>
      </div>
    </div>
  </header>
}
