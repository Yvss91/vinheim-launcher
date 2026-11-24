import type { ServerChoice, ServerStatus } from '../../../shared/contracts'
import type { PlayAction } from '../../../shared/action'
import vinheimLogo from '../assets/vinheim-logo-rouge.png'
import { Brush } from './Brush'

export type PageId = 'home' | 'install' | 'whitelist' | 'profile' | 'settings'

const items: Array<{ id: PageId; label: string }> = [
  { id: 'home', label: 'Accueil' },
  { id: 'install', label: 'Installation' },
  { id: 'whitelist', label: 'Whitelist' },
  { id: 'profile', label: 'Profil' },
  { id: 'settings', label: 'Paramètres' }
]

// Colonne de gauche (maquette « manga » validee le 2026-10-23) : logo, runes, menu, serveur et le bouton unique
export function Column({ page, onChange, status, choice, choose, action, run, runLink }: {
  page: PageId; onChange(page: PageId): void; status: ServerStatus | null; choice: ServerChoice; choose(choice: ServerChoice): void
  action: PlayAction; run(): void; runLink(): void
}): React.JSX.Element {
  return <aside className="column">
    <span className="runes-vert" aria-hidden="true">ヴィンヘイム · 一〇一八</span>
    <img className="column-logo" src={vinheimLogo} alt="Vinheim"/>
    <nav className="nav" aria-label="Navigation principale">
      {items.map(({ id, label }) => <button key={id} type="button" className={page === id ? 'on' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => onChange(id)}>
        {page === id && <Brush/>}<span>{label}</span>
      </button>)}
    </nav>
    <div className="column-space"/>
    <div className="server-line">
      <span><i className={`dm ${status?.online ? 'ok' : ''}`}/>{!status ? 'Serveur…' : status.online ? 'Serveur ouvert' : 'Serveur fermé'}</span>
      {status?.online && <b>{status.players} <small>/ {status.maxPlayers}</small></b>}
    </div>
    <div className="server-pick" role="radiogroup" aria-label="Serveur">
      {([['main', 'Principal'], ['dev', 'Test']] as const).map(([id, label]) => <button key={id} type="button" role="radio" aria-checked={choice === id} className={choice === id ? 'on' : ''} onClick={() => choose(id)}>{label}</button>)}
    </div>
    <ActionButton action={action} run={run}/>
    <div className="action-detail"><span title={action.detail}>{action.detail}</span>{action.link && (action.id === 'map-pause' || action.link === 'Voir' ? <button type="button" onClick={runLink}>{action.link}</button> : <em>{action.link}</em>)}</div>
  </aside>
}

function ActionButton({ action, run }: { action: PlayAction; run(): void }): React.JSX.Element {
  const disabled = action.tone === 'wait' || action.id === 'none'
  if (action.tone === 'progress') return <button type="button" className="act progress" onClick={run} title="Mettre en pause"><i style={{ width: `${action.percent ?? 0}%` }}/><span>{action.label}</span></button>
  return <button type="button" className={`act ${action.tone} ${action.label.length > 10 ? 'long' : ''}`} disabled={disabled} onClick={run}><span>{action.label}</span></button>
}
