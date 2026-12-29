import { useState } from 'react'
import type { ShopState } from '../../../shared/contracts'
import { frenchDay, type PayPhase } from '../../../shared/pages'
import { Bg, IMG, PageTitle } from './ui'

// Boutique : offres, prix et images de la Vitrine du panel. Le paiement se fait dans le navigateur, jamais ici.
const api = window.vinheim
const TABS = ['Ambre', 'Abonnements']
const SHADE = 'linear-gradient(90deg, rgba(12,11,16,.9), rgba(12,11,16,.8) 55%, rgba(12,11,16,.9))'
/** Blasons livres avec le site : le nom est deja dessine dessus. */
const CREST = /\/site\/boutique\/abo-\w+\.webp$/
const fr = (n: number): string => n.toLocaleString('fr-FR')

type Offer = { id: string; name: string; price: string; image: string | null; sub: boolean }
/** before = achats payes avant celui-ci. */
export type Payment = { offer: Offer; before: number; openedAt: number; phase: PayPhase }

const Art = ({ src, className }: { src: string | null; className: string }): React.JSX.Element | null => src ? <img className={className} src={src} alt="" draggable={false} /> : null

function Creator({ code, reload }: { code: string | null; reload: () => Promise<void> }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(code ?? '')
  const [error, setError] = useState('')
  const save = async (): Promise<void> => {
    const reply = await api.shop.creator(text.trim())
    if (!reply.ok) { setError(reply.error); return }
    await reload(); setError(''); setOpen(false)
  }
  if (!open) return <button type="button" className="cc" onClick={() => { setText(code ?? ''); setOpen(true) }}>{code ? <>Code créateur <b>{code}</b></> : 'Ajouter un code créateur'}</button>
  return (
    <form className="cc" onSubmit={event => { event.preventDefault(); void save() }}>
      {error && <span className="err" role="alert">{error}</span>}
      <input type="text" aria-label="Code créateur" placeholder="Code créateur" maxLength={32} autoFocus value={text} onChange={event => setText(event.target.value)} />
      <button type="submit" className="btn g sm">Enregistrer</button>
    </form>
  )
}

export function Shop({ shop, error, pay, setPay, reload, onDiscord }: { shop: ShopState | null; error: string; pay: Payment | null; setPay: (pay: Payment | null) => void; reload: () => Promise<void>; onDiscord: () => void }): React.JSX.Element {
  const [tab, setTab] = useState(TABS[0]!)
  const [picked, setPicked] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState('')
  const [sure, setSure] = useState(false)

  const run = async (action: () => Promise<{ ok: true } | { ok: false; error: string }>): Promise<void> => {
    setBusy(true); setRefusal('')
    const reply = await action().finally(() => setBusy(false))
    if (!reply.ok) { setRefusal(reply.error); void reload() }
  }
  const buy = (offer: Offer): Promise<void> => run(async () => {
    const reply = await api.shop.buy(offer.id)
    if (reply.ok) setPay({ offer, before: reply.data.paid, openedAt: Date.now(), phase: 'wait' })
    return reply
  })
  const stop = (): Promise<void> => run(async () => {
    const reply = await api.shop.stop()
    if (reply.ok) { setSure(false); await reload() }
    return reply
  })

  const message = (title: string, button?: { label: string; run: () => void }): React.JSX.Element => (
    <>
      <PageTitle>Boutique</PageTitle>
      <div className="pg stage shop">
        <Bg src={IMG.marche} shade={SHADE} />
        <div className="cn"><h2>{title}</h2>{button && <button type="button" className="btn or" onClick={button.run}>{button.label}</button>}</div>
      </div>
    </>
  )
  if (!shop) return error ? message(error, { label: 'Réessayer', run: () => void reload() }) : <><PageTitle>Boutique</PageTitle><div className="pg empty"><p>Chargement…</p></div></>
  if (!shop.visible) return message('La boutique est fermée')
  if (!shop.steamLinked) return message('Relie Steam pour ouvrir la boutique', { label: 'Relier Steam', run: () => void api.whitelist.steam() })
  if (shop.blocked) return message('Tes achats sont bloqués après un litige bancaire', { label: 'Écrire sur Discord', run: onDiscord })

  if (pay) {
    const { offer, phase } = pay
    const back = (): void => { setPay(null); setRefusal('') }
    return (
      <>
        <PageTitle onBack={back}>Boutique</PageTitle>
        <div className="pg stage shop">
          <Bg src={IMG.marche} shade={SHADE} />
          <div className="py" aria-live="polite">
            <Art src={offer.image} className={phase === 'done' ? 'ar in' : 'ar'} />
            <div>
              <h2>{phase === 'done' ? 'Merci !' : phase === 'expired' ? 'Le lien de paiement a expiré' : 'Termine ton paiement dans le navigateur'}</h2>
              <div className="of"><b>{offer.name}</b>{phase === 'done' ? <span>{offer.sub ? 'Ton abonnement arrive en jeu dans quelques secondes' : 'Ton ambre arrive en jeu dans quelques secondes'}</span> : <span>{offer.price}{offer.sub && ' par mois'}</span>}</div>
              {phase === 'wait' && <div className="wt" role="status"><i />En attente du paiement</div>}
              {refusal && <p className="err" role="alert">{refusal}</p>}
              <div className="rowb">
                {phase === 'done' ? <button type="button" className="btn or" onClick={back}>Retour à la boutique</button> : (
                  <><button type="button" className="btn or" disabled={busy} onClick={() => void run(async () => {
                    // meme achat : le compte de depart ne bouge pas, sinon un paiement deja passe ne se verrait plus
                    const reply = await api.shop.buy(offer.id)
                    if (reply.ok) setPay({ ...pay, openedAt: Date.now(), phase: 'wait' })
                    return reply
                  })}>{phase === 'wait' ? 'Rouvrir la page' : 'Recommencer'}</button><button type="button" className="btn g" onClick={back}>Annuler</button></>
                )}
              </div>
            </div>
          </div>
        </div>
      </>
    )
  }

  const tabs = TABS.filter(t => t === 'Ambre' ? shop.amber.length : shop.subs.length)
  const shown = tabs.includes(tab) ? tab : tabs[0]
  if (!shown) return message('Rien en vente pour l’instant')
  const pack = shop.amber.find(a => a.id === picked) ?? shop.amber[0]
  const mine = shop.sub
  return (
    <>
      <PageTitle tabs={tabs} active={shown} onTab={t => { setTab(t); setRefusal(''); setSure(false) }}>Boutique</PageTitle>
      <div className="pg stage shop">
        <Bg src={IMG.marche} shade={SHADE} />
        {shown === 'Ambre' && pack ? (
          <div className="am">
            <div className="big">
              <Art key={pack.id} src={pack.image} className="ar in" />
              <strong>{fr(pack.amount)}</strong>
              <span>ambre</span>
              {shop.open ? <button type="button" className="btn or" disabled={busy} onClick={() => void buy({ id: pack.id, name: `${fr(pack.amount)} ambre`, price: pack.price, image: pack.image, sub: false })}>Acheter · {pack.price}</button> : <span className="soon">{pack.price} · Bientôt</span>}
            </div>
            <div className={shop.amber.length > 4 ? 'pk m' : 'pk'} role="group" aria-label="Packs d’ambre">
              {shop.amber.map(a => (
                <button key={a.id} type="button" aria-pressed={a.id === pack.id} onClick={() => setPicked(a.id)}>
                  {(a.best || a.bonus >= 3) && <em className={a.best ? 'b' : undefined}>{a.best ? 'Meilleur prix' : `+${a.bonus} %`}</em>}
                  <Art src={a.image} className="ar" />
                  <b>{fr(a.amount)}</b>
                  <span>{a.price}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="sb">
            {shop.subs.map(s => {
              const own = mine?.tier === s.tier
              return (
                <section key={s.tier} aria-label={s.label} className={own ? 'own' : undefined}>
                  <Art src={s.image} className="ar" />
                  {!CREST.test(s.image ?? '') && <h2>{s.label}</h2>}
                  <div className="pr"><b>{s.price}</b> par mois</div>
                  <ul className="scroll">{s.perks.map(p => <li key={p}>{p}</li>)}</ul>
                  {own ? (
                    <div className="st">
                      <span>{mine.stopping ? 'S’arrête' : 'Renouvelé'} le {frenchDay(mine.end)}</span>
                      {!mine.stopping && (sure ? <div className="rowb"><button type="button" className="btn g sm" disabled={busy} onClick={() => void stop()}>Arrêter</button><button type="button" className="btn g sm" onClick={() => setSure(false)}>Garder</button></div> : <button type="button" className="btn g sm" onClick={() => setSure(true)}>Arrêter l’abonnement</button>)}
                    </div>
                  ) : s.id && shop.open ? <button type="button" className="btn or" disabled={busy || Boolean(mine && !mine.stopping)} onClick={() => void buy({ id: s.id!, name: `Abonnement ${s.label}`, price: s.price, image: s.image, sub: true })}>S’abonner</button> : <span className="soon">Bientôt</span>}
                </section>
              )
            })}
          </div>
        )}
        <footer className="sf">
          {refusal ? <span className="err" role="alert">{refusal}</span> : <span>{shown !== 'Ambre' && mine && !mine.stopping ? 'Arrête ton abonnement pour en changer' : 'Aucun avantage en combat'}</span>}
          <Creator code={shop.creator} reload={reload} />
        </footer>
      </div>
    </>
  )
}
