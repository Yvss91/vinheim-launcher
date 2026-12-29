import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { NewsItem, SiteContent } from '../../../shared/contracts'
import { frenchDay, isPatch, parsePatch, searchRules } from '../../../shared/pages'
import ile from '../assets/pages/ile.jpg'
import { IMG, newsImage, PageTitle } from './ui'

// Pages de lecture : patch notes, reglement, lore
const Island = lazy(() => import('./Island'))

export function Patch({ news, fallback }: { news: NewsItem[]; fallback: string[] }): React.JSX.Element {
  const list = news.filter(isPatch).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
  const [picked, setPicked] = useState<string | null>(null)
  const now = list.find(n => n.id === picked) ?? list[0]
  const groups = now ? parsePatch(now.body || now.excerpt || '') : [{ title: 'Nouveau', items: fallback }]
  return (
    <>
      <PageTitle>Patch Notes</PageTitle>
      <div className="pg pn">
        <div className="tl scroll">
          {list.map(n => <button type="button" key={n.id} aria-current={n === now} onClick={() => setPicked(n.id)}><b>{frenchDay(n.publishedAt)}</b>{n.title}</button>)}
          {!list.length && <button type="button" aria-current><b>Dernier patch</b></button>}
        </div>
        <div className="pn-r" key={now?.id}>
          <div className="band">
            <div className="bg" style={{ backgroundImage: `url(${now?.imageUrl ? newsImage(now) : IMG.plage})`, backgroundPosition: 'center 55%' }} />
            <div className="sh" />
            <div className="t"><div className="meta">{now && frenchDay(now.publishedAt)}</div><h1>{now?.title ?? 'Dernier patch'}</h1></div>
          </div>
          <div className="cols scroll">
            {groups.map(g => <div key={g.title}><h2>{g.title} <span>{g.items.length}</span></h2><ul>{g.items.map((x, i) => <li key={i}>{x}</li>)}</ul></div>)}
          </div>
        </div>
      </div>
    </>
  )
}

export function Rules({ content }: { content: SiteContent }): React.JSX.Element {
  const [id, setId] = useState(content.rules[0]!.id)
  const [query, setQuery] = useState('')
  const top = useRef<HTMLDivElement>(null)
  const chapter = content.rules.find(c => c.id === id) ?? content.rules[0]!
  const searching = query.trim().length > 1
  const rules = searching ? searchRules(content, query) : chapter.rules.map(r => ({ chapter: '', ...r }))
  useEffect(() => { top.current?.scrollTo(0, 0) }, [id, query])
  return (
    <>
      <PageTitle>Règlement</PageTitle>
      <div className="pg rg">
        <div className="ch">
          <label className="srch"><svg className="ic" viewBox="0 0 24 24"><circle cx="11" cy="11" r="6" /><path d="M16 16l4 4" /></svg><input type="search" value={query} placeholder="Chercher une règle" aria-label="Chercher une règle" onChange={e => setQuery(e.target.value)} /></label>
          {content.rules.map((c, i) => <button type="button" key={c.id} aria-current={!searching && c === chapter} onClick={() => { setQuery(''); setId(c.id) }}><i>{i + 1}</i>{c.title}</button>)}
        </div>
        <div className="scroll" ref={top}>
          <h1>{searching ? rules.length ? `${rules.length} règle${rules.length > 1 ? 's' : ''}` : 'Aucune règle trouvée' : chapter.title}</h1>
          {rules.map(r => <div className="ru" key={r.chapter + r.title}><b>{r.title}{r.chapter && <small>{r.chapter}</small>}</b><p>{r.text}{r.example && <small>{r.example}</small>}</p></div>)}
        </div>
      </div>
    </>
  )
}

export function Lore({ content }: { content: SiteContent }): React.JSX.Element {
  const [at, setAt] = useState(0)
  const top = useRef<HTMLDivElement>(null)
  const chapter = content.lore[at] ?? content.lore[0]!
  useEffect(() => { top.current?.scrollTo(0, 0) }, [at])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
      if (step) setAt(i => Math.max(0, Math.min(content.lore.length - 1, i + step)))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [content.lore.length])
  return (
    <>
      <PageTitle>Lore</PageTitle>
      <div className="pg stage lo" style={{ backgroundImage: `url(${ile})` }}>
        <Suspense fallback={null}><Island view={chapter.view} /></Suspense>
        <div className="veil" />
        <div className="lt scroll" ref={top} key={chapter.id}>
          <h2>{chapter.title}</h2>
          <p className="lead">{chapter.lead}</p>
          {chapter.blocks.map((b, i) => b.t === 'h' ? <h3 key={i}>{b.text}</h3> : <p key={i} className={b.t === 'q' ? 'quote' : undefined}>{b.text}</p>)}
        </div>
        <nav className="lc" aria-label="Chapitres">{content.lore.map((c, i) => <button type="button" key={c.id} aria-current={i === at} onClick={() => setAt(i)}>{c.label}</button>)}</nav>
      </div>
    </>
  )
}
