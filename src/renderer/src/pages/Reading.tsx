import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { NewsItem, SiteContent } from '../../../shared/contracts'
import { frenchDay, isPatch, loreBeats, parsePatch, searchRules } from '../../../shared/pages'
import ile from '../assets/pages/ile.jpg'
import { IMG, newsImage, PageTitle } from './ui'

// Pages de lecture : patch notes, reglement, lore
const Island = lazy(() => import('./Island'))
// La camera va a la Cite dont on parle
const shotFor = (title?: string): string | undefined => ['Frelsvík', 'Ravnholm', 'Skarvik', 'Tingnes'].find(name => title?.includes(name))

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

/** Le lore se lit une idee a la fois, comme une histoire : jamais de defilement, l'ile reste visible. */
export function Lore({ content }: { content: SiteContent }): React.JSX.Element {
  const [[at, step], go] = useState<[number, number]>([0, 0])
  const chapter = content.lore[at] ?? content.lore[0]!
  const beats = loreBeats(chapter)
  const beat = beats[step] ?? beats[0]!
  const names = beats.some(b => b.title)
  const last = at === content.lore.length - 1 && step === beats.length - 1
  const next = (): void => go(step < beats.length - 1 ? [at, step + 1] : last ? [at, step] : [at + 1, 0])
  const back = (): void => go(step > 0 ? [at, step - 1] : at > 0 ? [at - 1, loreBeats(content.lore[at - 1]!).length - 1] : [0, 0])
  const move = useRef({ next, back })
  move.current = { next, back }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'ArrowRight') move.current.next(); else if (e.key === 'ArrowLeft') move.current.back() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <>
      <PageTitle>Lore</PageTitle>
      <div className="pg stage lo" style={{ backgroundImage: `url(${ile})` }}>
        <Suspense fallback={null}><Island view={shotFor(beat.title) ?? chapter.view} /></Suspense>
        <div className="veil" />
        <div className="lt">
          <h2>{chapter.title}</h2>
          {names && <nav className="ln" aria-label={chapter.title}>{beats.map((b, i) => b.title && <button type="button" key={b.title} aria-current={i === step} onClick={() => go([at, i])}>{b.title}</button>)}</nav>}
          <div className="lb" key={`${at}-${step}`} aria-live="polite">
            {beat.text && <p className={beat.quote && !beat.title ? 'say' : undefined}>{beat.text}</p>}
            {beat.title && beat.quote && <p className="quote">{beat.quote}</p>}
          </div>
        </div>
        <div className="lp">
          <span className="ld" role="img" aria-label={`${step + 1} sur ${beats.length}`}>{beats.map((_, i) => <i key={i} className={i <= step ? 'on' : undefined} />)}</span>
          <button type="button" className="btn g sm" onClick={back} disabled={!at && !step}>Retour</button>
          <button type="button" className="btn sm" onClick={next} disabled={last}>Suite</button>
        </div>
        <nav className="lc" aria-label="Chapitres">{content.lore.map((c, i) => <button type="button" key={c.id} aria-current={i === at} onClick={() => go([i, 0])}>{c.label}</button>)}</nav>
      </div>
    </>
  )
}
