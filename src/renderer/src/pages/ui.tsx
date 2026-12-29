import type { ReactNode } from 'react'
import archers from '../assets/pages/archers.jpg'
import col from '../assets/pages/col.jpg'
import guerrier from '../assets/pages/guerrier.jpg'
import hache from '../assets/pages/hache.jpg'
import marche from '../assets/pages/marche.jpg'
import navires from '../assets/pages/navires.jpg'
import plage from '../assets/pages/plage.jpg'
import port from '../assets/pages/port.jpg'

// Briques communes aux pages internes
export const IMG = { archers, col, guerrier, hache, marche, navires, plage, port }
const NEWS_IMAGES = [archers, port, marche, col, plage]
/** Image d'une actu ; sans image dans le panel, une vue de la bande-annonce, toujours la meme pour une actu donnee. */
export const newsImage = (n: { id: string; imageUrl?: string }): string => n.imageUrl || NEWS_IMAGES[[...n.id].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % NEWS_IMAGES.length]!

export type PageId = 'home' | 'news' | 'patch' | 'rules' | 'lore' | 'shop' | 'me' | 'help'

export function PageTitle({ children, tabs, active, onTab, onBack }: { children: ReactNode; tabs?: string[]; active?: string; onTab?: (tab: string) => void; onBack?: () => void }): React.JSX.Element {
  return (
    <div className="pt">
      {onBack ? <button type="button" className="bk" onClick={onBack}>← {children}</button> : <h1>{children}</h1>}
      {tabs && <nav aria-label="Rubriques">{tabs.map(t => <button key={t} type="button" aria-current={t === active} onClick={() => onTab?.(t)}>{t}</button>)}</nav>}
    </div>
  )
}

export const Bg = ({ src, y = '50%', shade }: { src: string; y?: string; shade?: string }): React.JSX.Element => (
  <>
    <div className="bg" style={{ backgroundImage: `url(${src})`, backgroundPosition: `center ${y}` }} />
    {shade && <div className="bg" style={{ background: shade }} />}
  </>
)

/** Etapes a losanges ; un clic sur une etape deja faite y revient. */
export function Steps({ labels, on, reach = on, onPick }: { labels: string[]; on: number; reach?: number; onPick?: (i: number) => void }): React.JSX.Element {
  return (
    <ol className="path">
      {labels.map((label, i) => (
        <li key={label} className={i === on ? 'on' : i < reach ? 'd' : undefined} aria-current={i === on ? 'step' : undefined}>
          <button type="button" disabled={!onPick || i > reach || i === on} onClick={() => onPick?.(i)}>{label}</button>
        </li>
      ))}
    </ol>
  )
}

export const Check = (): React.JSX.Element => <svg className="ok-i" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
export const Cross = (): React.JSX.Element => <svg className="ko-i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5" /><path d="M12 7v6M12 16.6v.1" strokeLinecap="round" /></svg>
