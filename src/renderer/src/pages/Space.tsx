import { useEffect, useState } from 'react'
import type { AdmissionState, PlayerSpace, ProfileState } from '../../../shared/contracts'
import { frenchDay, playtime, wlSteps } from '../../../shared/pages'
import { Bg, IMG, PageTitle, Steps } from './ui'

const api = window.vinheim
const TABS = ['Personnage', 'Clan', 'Achats', 'Compte']
const when = (iso: string): string => new Date(iso).toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

/** Dossier envoye : ou il en est, et le salon d'attente le jour de l'oral. */
export function Tracking({ status, space, wl, openUrl }: { status: string; space: PlayerSpace | null; wl: AdmissionState | null; openUrl: (url: string) => void }): React.JSX.Element {
  const [reading, setReading] = useState(false)
  const oral = status === 'written_ok'
  if (reading && wl) return (
    <>
      <PageTitle onBack={() => setReading(false)}>Ma candidature</PageTitle>
      <div className="pg scroll dos">
        {wlSteps(wl).filter(s => s.questions).map(s => <section key={s.key}><h2>{s.label}</h2>{s.questions!.map(q => <div key={q.id}><b>{q.label}</b><p>{wl.application?.answers[q.id] || '—'}</p></div>)}</section>)}
      </div>
    </>
  )
  return (
    <>
      <PageTitle>Ma candidature</PageTitle>
      <div className="pg stage">
        <Bg src={IMG.port} y="40%" shade="linear-gradient(90deg, rgba(12,11,16,.96) 34%, rgba(12,11,16,.28)), linear-gradient(transparent 60%, rgba(12,11,16,.9))" />
        <div className="cn tr">
          <h2>{oral ? <>Ton écrit est validé.<br />Reste l’oral.</> : status === 'under_review' ? <>La douane lit<br />ton dossier.</> : <>Ton dossier<br />est envoyé.</>}</h2>
          <div className="nxs">{oral ? <><span className="mut">Prochaine session</span><b>{space?.oral ? space.oral.when : 'Pas encore annoncée'}</b>{space?.oral?.note && <span className="mut">{space.oral.note}</span>}</> : wl?.application && <><span className="mut">Envoyé le</span><b>{frenchDay(wl.application.updatedAt)}</b></>}</div>
          <div className="rowb">
            {oral && space?.waitingRoomUrl && <button type="button" className="btn" onClick={() => openUrl(space.waitingRoomUrl!)}>Ouvrir le salon d’attente</button>}
            {wl?.application && <button type="button" className="btn g" onClick={() => setReading(true)}>Relire mon dossier</button>}
          </div>
        </div>
        <div className="trp"><Steps labels={['Comptes reliés', 'Écrit envoyé', oral ? 'Écrit validé' : 'Lecture en cours', 'Oral sur Discord', 'Accès au serveur']} on={oral ? 3 : 2} /></div>
      </div>
    </>
  )
}

export function Space({ profile, space, error, retry, onLogout, openShop }: { profile: Extract<ProfileState, { status: 'linked' }>['profile']; space: PlayerSpace | null; error: string; retry: () => void; onLogout: () => void; openShop?: () => void }): React.JSX.Element {
  const [tab, setTab] = useState(TABS[0]!)
  const [sure, setSure] = useState(false)
  useEffect(() => setSure(false), [tab])
  const p = space?.player
  const job = [p?.profession, p?.clanName && `clan ${p.clanName.replace(/^clan /i, '')}`].filter(Boolean).join(' · ')
  return (
    <>
      <PageTitle tabs={TABS} active={tab} onTab={setTab}>Mon espace</PageTitle>
      <div className="pg stage">
        <Bg src={IMG.guerrier} y="30%" shade="linear-gradient(90deg, rgba(12,11,16,.93) 25%, rgba(12,11,16,.55) 55%, rgba(12,11,16,.92) 72%)" />
        <div className="me">
          {tab === 'Compte' ? (
            <div className="tb">
              <h2>{profile.name}</h2>
              <div className="rw"><span>Discord</span><b>Relié</b></div>
              <div className="rw"><span>Steam</span>{(space?.steamLinked ?? profile.steamLinked) ? <b>Relié</b> : <button type="button" className="btn sm" onClick={() => void api.whitelist.steam()}>Relier Steam</button>}</div>
              <div className="rw"><span>Whitelist</span><b>{space?.whitelist.label || (profile.whitelisted ? 'Whitelisté' : 'Non whitelisté')}</b></div>
              <div className="rowb">{sure ? <><button type="button" className="btn" onClick={onLogout}>Se déconnecter</button><button type="button" className="btn g" onClick={() => setSure(false)}>Rester connecté</button></> : <button type="button" className="btn g" onClick={() => setSure(true)}>Se déconnecter</button>}</div>
            </div>
          ) : !space ? (error ? <div className="tb"><h2>{error}</h2><button type="button" className="btn g" onClick={retry}>Réessayer</button></div> : <p className="mut">Chargement…</p>)
            : tab === 'Personnage' ? (p ? (
              <>
                <div className="pc">
                  <h2 className="ga">{p.name}</h2>
                  <div className="jb">{job || 'Sans clan'}</div>
                  <div className="ks"><div className="k"><b>{p.level}</b>Niveau</div><div className="k"><b>{playtime(p.playtimeSec)}</b>En jeu</div><div className="k"><b>{space.sessionCount}</b>Sessions</div></div>
                </div>
                {space.sessions.length > 0 && <div className="ss"><h3>Dernières sessions</h3>{space.sessions.slice(0, 6).map(s => <div className="rw" key={s.id}><span>{when(s.start)}</span><b>{s.end ? playtime(s.durationSec) : 'En jeu'}</b></div>)}</div>}
              </>
            ) : <div className="tb"><h2>{space.steamLinked ? 'Ton personnage naîtra à ta première connexion' : 'Relie Steam pour voir ton personnage'}</h2>{!space.steamLinked && <button type="button" className="btn" onClick={() => void api.whitelist.steam()}>Relier Steam</button>}</div>)
              : tab === 'Clan' ? (space.clan ? (
                <div className="tb">
                  <h2>{space.clan.name}</h2>
                  <div className="scroll">{space.clan.members.map((m, i) => <div className="rw" key={i}><span className={m.online ? 'on' : undefined}>{m.name}{m.me && ' (toi)'}</span><b>{[m.profession, `Niv. ${m.level}`].filter(Boolean).join(' · ')}</b></div>)}</div>
                </div>
              ) : <div className="tb"><h2>Tu n’as pas de clan</h2></div>)
                : (
                  <div className="tb">
                    <h2>{space.purchases.length ? 'Tes achats' : 'Aucun achat'}</h2>
                    <div className="scroll">{space.purchases.map(x => <div className="rw" key={x.id}><span>{frenchDay(x.at)} · {x.label}</span><b>{x.amount !== null ? x.amount.toLocaleString('fr-FR', { style: 'currency', currency: x.currency || 'EUR' }) : ''}</b></div>)}</div>
                    {openShop && <button type="button" className="btn or" onClick={openShop}>Ouvrir la boutique</button>}
                  </div>
                )}
        </div>
      </div>
    </>
  )
}
