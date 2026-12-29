import { useState } from 'react'
import type { NewsEvent, NewsItem } from '../../../shared/contracts'
import { endsIn, frenchDay, isPatch, parseBody } from '../../../shared/pages'
import { newsImage, PageTitle } from './ui'

const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const TABS: Record<string, (tag: string) => boolean> = {
  Tout: () => true,
  'Mises à jour': t => /mise|maj|jeu/.test(t),
  Événements: t => /even|concours|giveaway/.test(t),
  Annonces: t => /annonce|serveur|communaute/.test(t)
}

export default function News({ news, events, openId, onOpen, onPatch, openUrl }: { news: NewsItem[]; events: NewsEvent[]; openId: string | null; onOpen: (id: string | null) => void; onPatch: () => void; openUrl: (url: string) => void }): React.JSX.Element {
  const [tab, setTab] = useState('Tout')
  const all = news.filter(n => !isPatch(n))
  const open = all.find(n => n.id === openId)
  if (open) {
    const next = all[all.indexOf(open) + 1] ?? all.find(n => n !== open)
    const patch = news.find(isPatch)
    return (
      <>
        <PageTitle onBack={() => onOpen(null)}>Actualités</PageTitle>
        <article className="pg rd scroll" key={open.id}>
          <div className="im" style={{ backgroundImage: `url(${newsImage(open)})` }} />
          <div className="c">
            <div>
              <div className="meta">{open.tag && <span className="v9-tag">{open.tag}</span>}{frenchDay(open.publishedAt)}</div>
              <h1>{open.title}</h1>
              {parseBody(open.body || open.excerpt || '').map((b, i) => b.t === 'p' ? <p key={i}>{b.text}</p> : <ul key={i}>{b.items.map((x, j) => <li key={j}>{x}</li>)}</ul>)}
              {open.url && <button type="button" className="btn g sm" onClick={() => openUrl(open.url)}>Ouvrir le lien</button>}
            </div>
            <aside className="nx">
              {next && <button type="button" onClick={() => onOpen(next.id)}>Suivante<b>{next.title}</b></button>}
              {patch && <button type="button" onClick={onPatch}>Patch Notes<b>{patch.title}</b></button>}
            </aside>
          </div>
        </article>
      </>
    )
  }
  const shown = all.filter(n => TABS[tab]!(plain(n.tag ?? '')))
  const [first, ...rest] = shown
  const event = events[0]
  return (
    <>
      <PageTitle tabs={Object.keys(TABS)} active={tab} onTab={setTab}>Actualités</PageTitle>
      <div className="pg">
        {!first ? <p className="empty">Rien de nouveau ici.</p> : (
          <div className="nw">
            <button type="button" className="hero" onClick={() => onOpen(first.id)}>
              <span className="bg" style={{ backgroundImage: `url(${newsImage(first)})` }} />
              <span className="sh" />
              <span className="t">
                <span className="meta">{first.tag && <span className="v9-tag">{first.tag}</span>}{frenchDay(first.publishedAt)}</span>
                <strong>{first.title}</strong>
                {first.excerpt && <span className="x">{first.excerpt}</span>}
              </span>
            </button>
            <div className="list">
              <div className="scroll">
                {rest.map(n => (
                  <button type="button" className="li" key={n.id} onClick={() => onOpen(n.id)}>
                    <i style={{ backgroundImage: `url(${newsImage(n)})` }} />
                    <span><b>{n.title}</b><span>{frenchDay(n.publishedAt)}</span></span>
                  </button>
                ))}
              </div>
              {event && (
                <div className="ev">
                  <div><b>{event.title}</b><span className="mut">{endsIn(event.endsAt)}</span></div>
                  {event.url && <button type="button" className="btn g sm" onClick={() => openUrl(event.url)}>Voir</button>}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  )
}
