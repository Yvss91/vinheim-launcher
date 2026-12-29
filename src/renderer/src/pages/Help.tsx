import { useState } from 'react'
import { Check, Cross, PageTitle } from './ui'

const api = window.vinheim
export type HealthRow = { name: string; line: string; ok: boolean; action?: { label: string; run: () => void } }

const FAQ: Array<[string, string]> = [
  ['Comment rejoindre le serveur ?', 'Dans Mon espace : QCM, test micro, dossier écrit, puis oral sur Discord.'],
  ['J’ai raté le QCM', 'L’heure du prochain essai s’affiche dans Mon espace.'],
  ['Il faut un micro ?', 'Oui, tout se joue à la voix. Tu le testes pendant ta candidature.'],
  ['Mon téléchargement est lent', 'Il reprend tout seul là où il s’est arrêté, même après un redémarrage du PC.'],
  ['Il y a des quêtes ?', 'Non. L’histoire, ce sont les joueurs qui la font.']
]
const KINDS = [['bug', 'Bug'], ['joueur', 'Joueur'], ['autre', 'Autre']] as const

export default function Help({ rows, linked, onDiscord }: { rows: HealthRow[]; linked: boolean; onDiscord: () => void }): React.JSX.Element {
  const [open, setOpen] = useState(0)
  const [form, setForm] = useState(false)
  const [text, setText] = useState('')
  const [kind, setKind] = useState<'bug' | 'joueur' | 'autre'>('bug')
  const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle')
  const [error, setError] = useState('')
  const wrong = rows.filter(r => !r.ok).length
  const send = async (): Promise<void> => {
    setState('busy'); setError('')
    const reply = await api.report.send(text, kind)
    if (reply.ok) { setState('sent'); setText('') } else { setState('idle'); setError(reply.error) }
  }
  return (
    <>
      <PageTitle>Aide</PageTitle>
      <div className="pg hp">
        <div>
          <h2>{wrong === 0 ? 'Tout est en ordre' : wrong === 1 ? 'Une chose à régler' : `${wrong} choses à régler`}</h2>
          {rows.map(r => <div className={r.ok ? 'ck' : 'ck e'} key={r.name}>{r.ok ? <Check /> : <Cross />}<div>{r.name}<small>{r.line}</small></div>{r.action && <button type="button" className="btn g sm" onClick={r.action.run}>{r.action.label}</button>}</div>)}
        </div>
        {form ? (
          <div className="rp">
            <h2>{state === 'sent' ? 'C’est envoyé au staff' : 'Signaler un problème'}</h2>
            {state !== 'sent' && <>
              <div className="rowb" role="group" aria-label="Sujet">{KINDS.map(([id, label]) => <button type="button" key={id} className="chip" aria-pressed={kind === id} onClick={() => setKind(id)}>{label}</button>)}</div>
              <label htmlFor="report">Que s’est-il passé ?</label>
              <textarea id="report" maxLength={1000} value={text} onChange={e => setText(e.target.value)} />
              {error && <p className="err" role="alert">{error}</p>}
            </>}
            <div className="rowb">{state !== 'sent' && <button type="button" className="btn" disabled={state === 'busy' || text.trim().length < 5} onClick={() => void send()}>{state === 'busy' ? 'Envoi…' : 'Envoyer au staff'}</button>}<button type="button" className="btn g" onClick={() => { setForm(false); setState('idle') }}>Retour</button></div>
          </div>
        ) : (
          <div className="fq">
            <h2>Questions fréquentes</h2>
            {FAQ.map(([q, a], i) => <div key={q}><button type="button" aria-expanded={open === i} onClick={() => setOpen(open === i ? -1 : i)}>{q}<span>{open === i ? '–' : '+'}</span></button>{open === i && <p>{a}</p>}</div>)}
            <div className="rowb">{linked && <button type="button" className="btn" onClick={() => setForm(true)}>Signaler un problème</button>}<button type="button" className={linked ? 'btn g' : 'btn'} onClick={onDiscord}>Demander sur Discord</button></div>
          </div>
        )}
      </div>
    </>
  )
}
