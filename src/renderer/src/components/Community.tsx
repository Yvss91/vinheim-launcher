import { useEffect, useState } from 'react'
import { LINKS, type CommunityFeed, type CommunityNews } from '../../../shared/contracts'
import { isAllowedExternalUrl } from '../../../shared/validation'

// Blocs de l'accueil alimentes par le panel du bot : annonce (encadre papier), chroniques et lots a gagner (cases noires)

export function discordUrl(feed: CommunityFeed | null): string {
  const raw = feed?.data?.discordInvite.trim() ?? ''
  if (!raw) return LINKS.discord
  const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw.replace(/^\/+/, '')}`
  return url.replace(/^http:/i, 'https:').replace('://discordapp.com/', '://discord.com/')
}

function canOpen(url: string, feed: CommunityFeed | null): boolean {
  return !!url && !!feed && isAllowedExternalUrl(url, feed.panelUrl)
}

export function openLink(url: string): void { void window.vinheim.links.open(url).catch(() => undefined) }

// Compte a rebours qui se rafraichit toutes les 30 s
function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(timer) }, [])
  return now
}

function countdown(target: string, now: number): string {
  const ms = Date.parse(target) - now
  if (ms <= 0) return 'terminé'
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `${Math.max(1, minutes)} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} h ${String(minutes % 60).padStart(2, '0')}`
  return `${Math.floor(hours / 24)} j ${hours % 24} h`
}

const shortDate = (value: string): string => new Date(value).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })

// Annonce du panel (message du jour) : le seul encadre blanc, comme une case de narration de manga
export function AnnounceBox({ feed }: { feed: CommunityFeed | null }): React.JSX.Element | null {
  const motd = feed?.data?.motd.trim()
  if (!motd) return null
  const [first, ...rest] = motd.split(/(?<=[.!?])\s+/)
  return <div className="announce"><span className="announce-tag">Annonce</span><h2>{first}</h2>{rest.length > 0 && <p>{rest.join(' ')}</p>}</div>
}

function sortNews(items: CommunityNews[]): CommunityNews[] {
  return [...items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
}

// Bas de l'accueil : 2 chroniques + lot a gagner (ou le Discord s'il n'y a rien a gagner), coupe en biais
export function HomePanels({ feed }: { feed: CommunityFeed | null }): React.JSX.Element {
  const now = useNow()
  const news = sortNews(feed?.data?.news ?? []).slice(0, 2)
  const giveaway = (feed?.data?.giveaways ?? []).filter(g => Date.parse(g.endsAt) > now)[0] ?? null
  const contest = feed?.data?.contest ?? null
  return <div className="home-panels">
    {news.map((item, index) => {
      const clickable = canOpen(item.url, feed)
      return <article key={item.id} className={`panel news ${index === 0 ? 'first' : ''} ${clickable ? 'link' : ''}`} onClick={clickable ? () => openLink(item.url) : undefined} role={clickable ? 'link' : undefined} tabIndex={clickable ? 0 : undefined} onKeyDown={clickable ? event => { if (event.key === 'Enter') openLink(item.url) } : undefined}>
        <span className="tag">{item.tag} · {shortDate(item.publishedAt)}</span>
        <h3>{item.title}</h3>
        {item.excerpt && <p>{item.excerpt}</p>}
      </article>
    })}
    {!news.length && <article className="panel news first"><span className="tag">Chroniques</span><h3>{!feed ? 'Chargement…' : feed.data ? 'Rien de neuf' : 'Panel injoignable'}</h3><p>{!feed ? '' : feed.data ? 'Les prochaines nouvelles arriveront ici.' : 'Les chroniques reviendront dès que le panel répondra.'}</p></article>}
    {giveaway
      ? <article className={`panel prize ${canOpen(giveaway.url, feed) ? 'link' : ''}`} onClick={canOpen(giveaway.url, feed) ? () => openLink(giveaway.url) : undefined}>
          <span className="tag">À gagner</span><strong>{giveaway.prize}</strong><b>{countdown(giveaway.endsAt, now)}</b><small>{giveaway.entries} inscrit{giveaway.entries > 1 ? 's' : ''}</small>
        </article>
      : contest
        ? <article className={`panel prize ${canOpen(contest.url, feed) ? 'link' : ''}`} onClick={canOpen(contest.url, feed) ? () => openLink(contest.url) : undefined}>
            <span className="tag">Concours</span><strong>{contest.name}</strong><b>{Date.parse(contest.startsAt) > now ? `dans ${countdown(contest.startsAt, now)}` : countdown(contest.endsAt, now)}</b><small>{contest.top[0] ? `${contest.top[0].userTag || 'Anonyme'} mène · ${contest.top[0].total}` : 'Invite tes amis'}</small>
          </article>
        : <article className="panel prize link" onClick={() => openLink(discordUrl(feed))}>
            <span className="tag">Discord</span><strong>Rejoins le Discord</strong><b>{feed?.data ? feed.data.server.onlineCount.toLocaleString('fr-FR') : '—'}</b><small>en ligne</small>
          </article>}
  </div>
}

export function discordLine(feed: CommunityFeed | null): string {
  const data = feed?.data
  if (!data) return feed ? 'Panel injoignable' : 'Chargement…'
  return `${data.server.memberCount.toLocaleString('fr-FR')} membres · ${data.server.onlineCount.toLocaleString('fr-FR')} en ligne`
}
