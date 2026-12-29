import { useCallback, useEffect, useRef, useState } from 'react'
import type { AdmissionState, ProfileState, QuizAction, QuizLive } from '../../../shared/contracts'
import { currentStep, levelVerdict, missingAnswers, wlSteps, type LevelVerdict } from '../../../shared/pages'
import { Bg, Check, IMG, Steps } from './ui'

// Candidature dans le launcher : memes etapes et memes regles que la page du site, qui verifie tout.
const api = window.vinheim
const SHADE = 'linear-gradient(90deg, rgba(12,11,16,.95) 40%, rgba(12,11,16,.3))'
type Reload = () => Promise<void>

/** Trois comptes a relier : Discord, le serveur Discord, Steam. */
export function Connect({ profile, wl, invite, onLink, openUrl, reload }: { profile: ProfileState; wl: AdmissionState | null; invite: string; onLink: () => void; openUrl: (url: string) => void; reload: Reload }): React.JSX.Element {
  const linked = profile.status === 'linked'
  // Les liaisons se font dans le navigateur : on relit l'etat tant que cet ecran est ouvert
  useEffect(() => {
    if (!linked) return
    const timer = setInterval(() => void reload(), 4_000)
    return () => clearInterval(timer)
  }, [linked, reload])
  const steam = linked && (wl ? wl.steamLinked : profile.profile.steamLinked)
  const guild = linked && Boolean(wl?.inDiscord)
  return (
    <div className="pg stage">
      <Bg src={IMG.navires} shade={SHADE} />
      <div className="cn">
        <h2>Trois comptes à relier,<br />une seule fois</h2>
        <div className="co"><i className={linked ? 'd' : undefined} /><div>Discord{linked && <small>{profile.profile.name}</small>}</div>{linked ? <Check /> : <button type="button" className="btn sm" disabled={profile.status === 'linking'} onClick={onLink}>{profile.status === 'linking' ? 'Valide dans le navigateur…' : 'Connecter Discord'}</button>}</div>
        <div className="co"><i className={guild ? 'd' : undefined} /><div>Serveur Vinheim{guild && <small>Membre</small>}</div>{guild ? <Check /> : <button type="button" className={linked ? 'btn sm' : 'btn g sm'} disabled={!linked || !invite} onClick={() => openUrl(invite)}>Rejoindre</button>}</div>
        <div className="co"><i className={steam ? 'd' : undefined} /><div>Steam{steam && <small>Relié</small>}</div>{steam ? <Check /> : <button type="button" className={guild ? 'btn sm' : 'btn g sm'} disabled={!linked} onClick={() => void api.whitelist.steam()}>Relier Steam</button>}</div>
      </div>
    </div>
  )
}

export function Apply({ wl, reload, onSaved, onAnswers }: { wl: AdmissionState; reload: Reload; onAnswers: (answers: Record<string, string>) => void; onSaved: (state: 'saving' | 'saved' | 'error') => void }): React.JSX.Element {
  const steps = wlSteps(wl)
  const [answers, setAnswers] = useState<Record<string, string>>(wl.application?.answers ?? {})
  const reach = currentStep(wl, answers)
  const [at, setAt] = useState(reach)
  const [error, setError] = useState('')
  const [miss, setMiss] = useState(false)
  const [busy, setBusy] = useState(false)
  // Dossier refuse : on le dit d'abord, le joueur choisit de recommencer
  const [refused, setRefused] = useState(wl.application?.status === 'rejected')
  const [note] = useState(wl.application?.reviewerNote ?? null)
  const step = steps[Math.min(at, steps.length - 1)]!
  const go = (i: number): void => { setError(''); setMiss(false); setAt(Math.max(1, Math.min(steps.length - 1, i))) }

  // Brouillon enregistre 1,2 s apres la derniere frappe, et tout de suite en quittant la page
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latest = useRef(answers)
  const save = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    onSaved('saving')
    const reply = await api.whitelist.save(latest.current, false)
    onSaved(reply.ok ? 'saved' : 'error')
  }, [onSaved])
  useEffect(() => () => { if (timer.current) void save() }, [save])
  const change = (id: string, value: string): void => {
    latest.current = { ...latest.current, [id]: value }
    setAnswers(latest.current)
    onAnswers(latest.current)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void save(), 1_200)
  }

  const next = (): void => {
    if (step.questions && missingAnswers(step.questions, answers).length) { setMiss(true); return }
    go(at + 1)
  }
  const send = async (): Promise<void> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    setBusy(true); setError('')
    const reply = await api.whitelist.save(latest.current, true)
    if (reply.ok) await reload()
    else setError(reply.error)
    setBusy(false)
  }

  if (refused) return (
    <div className="pg stage">
      <Bg src={IMG.col} shade={SHADE} />
      <div className="cn">
        <h2>Ta candidature<br />n’est pas retenue</h2>
        {note && <p className="note"><b>Le mot de la douane</b>{note}</p>}
        <button type="button" className="btn" onClick={() => setRefused(false)}>Refaire mon dossier</button>
      </div>
    </div>
  )
  const nextLabel = steps[at + 1]?.label
  return (
    <div className="pg cd">
      <Steps labels={steps.map(s => s.label)} on={at} reach={reach} onPick={i => i > 0 && go(i)} />
      {step.key === 'quiz' ? <Quiz info={wl.quiz} reload={reload} onNext={next} />
        : step.key === 'voice' ? <Mic info={wl.voice} reload={reload} onNext={next} />
          : step.key === 'send' ? (
            <div className="q">
              <Bg src={IMG.port} />
              <h2>{wl.application?.status === 'changes_requested' ? 'Prêt à renvoyer ?' : 'Ton dossier est prêt'}</h2>
              <div className="sum">
                {steps.slice(1, -1).map((s, i) => {
                  const ok = s.key === 'quiz' ? wl.quiz.state === 'passed' : s.key === 'voice' ? wl.voice.has : !missingAnswers(s.questions ?? [], answers).length
                  return <button type="button" key={s.key} onClick={() => go(i + 1)}><span>{s.label}</span>{ok ? <Check /> : <b>À compléter</b>}</button>
                })}
              </div>
              {error && <p className="err" role="alert">{error}</p>}
              <button type="button" className="btn" disabled={busy || reach < steps.length - 1} onClick={() => void send()}>{busy ? 'Envoi…' : 'Envoyer ma candidature'}</button>
            </div>
          ) : (
            <div className="fm">
              <div className="scroll">
                {note && wl.application?.status === 'changes_requested' && <p className="note"><b>La douane te demande de corriger</b>{note}</p>}
                <div className="fl">
                  {(step.questions ?? []).map(q => (
                    <div key={q.id} className={q.type === 'long' ? 'w' : undefined}>
                      <label htmlFor={`q-${q.id}`}>{q.label}{!q.required && <small> facultatif</small>}</label>
                      {q.type === 'choice'
                        ? <select id={`q-${q.id}`} value={answers[q.id] ?? ''} onChange={e => change(q.id, e.target.value)}><option value="">Choisir…</option>{q.options.map(o => <option key={o}>{o}</option>)}</select>
                        : q.type === 'short'
                          ? <input id={`q-${q.id}`} type="text" maxLength={200} value={answers[q.id] ?? ''} onChange={e => change(q.id, e.target.value)} />
                          : <textarea id={`q-${q.id}`} maxLength={4000} rows={(step.questions ?? []).filter(x => x.type === 'long').length > 1 ? 4 : 8} value={answers[q.id] ?? ''} onChange={e => change(q.id, e.target.value)} />}
                      {miss && q.required && !answers[q.id]?.trim() && <span className="err" role="alert">Il manque cette réponse.</span>}
                    </div>
                  ))}
                </div>
              </div>
              <div className="nav">
                <button type="button" className="btn g" onClick={() => go(at - 1)} disabled={at <= 1}>Retour</button>
                <button type="button" className="btn" onClick={next}>Continuer vers {nextLabel}</button>
              </div>
            </div>
          )}
    </div>
  )
}

function Quiz({ info, reload, onNext }: { info: AdmissionState['quiz']; reload: Reload; onNext: () => void }): React.JSX.Element {
  const [live, setLive] = useState<QuizLive | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [left, setLeft] = useState(0)
  const bar = useRef<HTMLElement>(null)
  const sent = useRef(-1)
  const running = live?.state === 'running'

  const call = useCallback(async (action: QuizAction): Promise<void> => {
    setBusy(true); setError('')
    const reply = await api.whitelist.quiz(action)
    setBusy(false)
    if (!reply.ok) { setError(reply.error); sent.current = -1; if (action?.action === 'start') void reload(); return }
    if (reply.data.state === 'running') setLive(reply.data)
    else { setLive(null); void reload() }
  }, [reload])
  // QCM en cours (launcher ferme puis rouvert) : la question reprend avec le temps restant
  useEffect(() => { if (info.state === 'running') void call(null) }, [info.state, call])

  const answer = useCallback((choice: number | null) => {
    if (!live || live.state !== 'running' || sent.current === live.index) return
    sent.current = live.index ?? -1
    void call({ action: 'answer', choice, index: live.index })
  }, [live, call])

  // Compte a rebours affiche ici, le vrai chrono est sur le site ; a zero la question part sans reponse
  useEffect(() => {
    if (!running) return
    const total = (live.seconds ?? 15) * 1000
    const end = performance.now() + (live.leftMs ?? total)
    let raf = 0
    const tick = (): void => {
      const ms = Math.max(0, end - performance.now())
      setLeft(Math.ceil(ms / 1000))
      if (bar.current) bar.current.style.width = `${(ms / total) * 100}%`
      if (ms <= 0) return answer(null)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [live, running, answer])

  // Pendant le QCM : clavier 1 a 4, pas de copie, fenetre quittee signalee a la douane (comme sur le site)
  useEffect(() => {
    if (!running) return
    const onKey = (e: KeyboardEvent): void => { const i = Number(e.key) - 1; if (i >= 0 && i < (live.question?.answers.length ?? 0)) answer(i) }
    const block = (e: Event): void => e.preventDefault()
    let last = 0
    const away = (): void => { if (Date.now() - last > 1_500) { last = Date.now(); void api.whitelist.quiz({ action: 'blur' }) } }
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', away)
    const blocked = ['copy', 'cut', 'contextmenu', 'dragstart']
    for (const name of blocked) document.addEventListener(name, block)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', away)
      for (const name of blocked) document.removeEventListener(name, block)
    }
  }, [running, live, answer])

  if (running && live.question) return (
    <div className="q" aria-live="polite">
      <Bg src={IMG.hache} />
      <div className="tm"><span>Question {(live.index ?? 0) + 1} sur {live.total}</span><b>{left}</b></div>
      <div className="v9-bar"><i ref={bar} style={{ transition: 'none' }} /></div>
      <h2 key={live.index}>{live.question.q}</h2>
      <div className="an">{live.question.answers.map((a, i) => <button type="button" key={`${live.index}-${i}`} disabled={busy} onClick={() => answer(i)}>{a}</button>)}</div>
      {error && <p className="err" role="alert">{error}</p>}
    </div>
  )
  const retry = info.retryAt ? new Date(info.retryAt) : null
  const wait = info.state === 'failed' && retry !== null && retry.getTime() > Date.now()
  return (
    <div className="q">
      <Bg src={IMG.hache} />
      <h2>{info.state === 'passed' ? 'QCM réussi' : info.state === 'failed' ? 'Pas cette fois' : 'Les notions du RP'}</h2>
      {info.state === 'passed' || info.state === 'failed'
        ? <div className="ks"><div className="k"><b>{info.score ?? 0} / {info.total ?? info.count}</b>bonnes réponses</div>{wait && <div className="k"><b>{retry.toLocaleString('fr-FR', { weekday: 'long', hour: '2-digit', minute: '2-digit' })}</b>prochain essai</div>}</div>
        : <div className="ks"><div className="k"><b>{info.count}</b>questions</div><div className="k"><b>{info.seconds} s</b>par question</div><div className="k"><b>{info.pass} / {info.count}</b>pour passer</div></div>}
      {error && <p className="err" role="alert">{error}</p>}
      {info.state === 'passed' ? <button type="button" className="btn" onClick={onNext}>Continuer</button>
        : !wait && <button type="button" className="btn" disabled={busy} onClick={() => { sent.current = -1; void call({ action: 'start' }) }}>{info.state === 'failed' ? 'Retenter le QCM' : 'Commencer le QCM'}</button>}
    </div>
  )
}

const BARS = 88
const VERDICT: Record<LevelVerdict, [string, boolean]> = { silence: ['On ne t’entend pas : vérifie ton micro.', false], faible: ['Un peu faible : rapproche-toi.', false], sature: ['Ça sature : éloigne-toi ou baisse le micro.', false], bon: ['Niveau bon', true] }

function Mic({ info, reload, onNext }: { info: AdmissionState['voice']; reload: Reload; onNext: () => void }): React.JSX.Element {
  const [phase, setPhase] = useState<'off' | 'ready' | 'count' | 'rec' | 'review' | 'send'>('off')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [device, setDevice] = useState('')
  const [count, setCount] = useState(3)
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState('')
  const [redo, setRedo] = useState(!info.has)
  const [take, setTake] = useState<{ blob: Blob; url: string; ms: number; verdict: LevelVerdict } | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const audio = useRef<AudioContext | null>(null)
  const meter = useRef<AnalyserNode | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const countdown = useRef<ReturnType<typeof setInterval> | null>(null)
  const stats = useRef({ peak: 0, clipped: 0, voiced: 0, frames: 0, start: 0 })
  const bars = useRef<HTMLDivElement>(null)

  const stop = useCallback(() => {
    if (countdown.current) clearInterval(countdown.current)
    if (recorder.current?.state === 'recording') { recorder.current.onstop = null; recorder.current.stop() }
    stream.current?.getTracks().forEach(t => t.stop())
    void audio.current?.close().catch(() => undefined)
    stream.current = null; audio.current = null; meter.current = null
  }, [])
  useEffect(() => stop, [stop])
  useEffect(() => () => { if (take) URL.revokeObjectURL(take.url) }, [take])

  const openMic = async (id: string): Promise<void> => {
    setError(''); stop()
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: id ? { exact: id } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      stream.current = s
      audio.current = new AudioContext()
      meter.current = audio.current.createAnalyser()
      meter.current.fftSize = 2048
      audio.current.createMediaStreamSource(s).connect(meter.current)
      setDevices((await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'))
      setDevice(s.getAudioTracks()[0]?.getSettings().deviceId ?? id)
      setPhase('ready')
    } catch (e) {
      const name = e instanceof DOMException ? e.name : ''
      setError(name === 'NotFoundError' ? 'Aucun micro détecté. Branche-le puis réessaie.' : name === 'NotAllowedError' ? 'Windows bloque le micro : Paramètres > Confidentialité > Microphone.' : 'Impossible d’ouvrir ce micro.')
      setPhase('off')
    }
  }

  // Niveau en direct ; pendant l'enregistrement, mesure de la crete, de la saturation et de la voix
  useEffect(() => {
    if (phase !== 'ready' && phase !== 'count' && phase !== 'rec') return
    const buffer = new Float32Array(2048)
    const levels: number[] = Array(BARS).fill(0)
    let raf = 0; let drawn = 0; let cursor = 0
    const tick = (t: number): void => {
      raf = requestAnimationFrame(tick)
      if (!meter.current) return
      meter.current.getFloatTimeDomainData(buffer)
      let sum = 0; let peak = 0; let clip = 0
      for (const v of buffer) { const a = Math.abs(v); sum += v * v; if (a > peak) peak = a; if (a > 0.98) clip++ }
      const rms = Math.sqrt(sum / buffer.length)
      let filled = BARS
      if (phase === 'rec') {
        const s = stats.current
        s.frames++; s.peak = Math.max(s.peak, peak); if (clip > 4) s.clipped++; if (rms > 0.015) s.voiced++
        const ms = Date.now() - s.start
        setSeconds(Math.floor(ms / 1000))
        if (ms >= info.maxSeconds * 1000 && recorder.current?.state === 'recording') recorder.current.stop()
        filled = Math.min(BARS, Math.ceil((ms / (info.maxSeconds * 1000)) * BARS))
      }
      if (t - drawn < 45) return
      drawn = t
      const level = Math.min(1, rms * 6)
      if (phase === 'rec') { for (; cursor < filled; cursor++) levels[cursor] = level } else { levels.shift(); levels.push(level) }
      levels.forEach((l, i) => { const el = bars.current?.children[i] as HTMLElement | undefined; if (el) { el.style.height = `${Math.max(5, l * 88)}px`; el.className = phase === 'rec' && i < filled ? 'r' : '' } })
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [phase, info.maxSeconds])

  const record = async (): Promise<void> => {
    if (!stream.current) await openMic(device)
    if (!stream.current) return
    setTake(null); setPhase('count'); setCount(3)
    let n = 3
    countdown.current = setInterval(() => {
      if (--n > 0) { setCount(n); return }
      clearInterval(countdown.current!)
      if (!stream.current) return
      const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t))
      const mr = new MediaRecorder(stream.current, { mimeType: type, audioBitsPerSecond: 48_000 })
      const chunks: Blob[] = []
      mr.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      mr.onstop = () => {
        const s = stats.current; const frames = Math.max(1, s.frames)
        const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' })
        setTake({ blob, url: URL.createObjectURL(blob), ms: Date.now() - s.start, verdict: levelVerdict(s.peak, s.clipped / frames, s.voiced / frames) })
        setPhase('review')
      }
      stats.current = { peak: 0, clipped: 0, voiced: 0, frames: 0, start: Date.now() }
      recorder.current = mr
      setSeconds(0)
      mr.start(250)
      setPhase('rec')
    }, 700)
  }

  const send = async (): Promise<void> => {
    if (!take) return
    setPhase('send'); setError('')
    const reply = await api.whitelist.voice({ bytes: await take.blob.arrayBuffer(), mime: take.blob.type, durationMs: take.ms, device: devices.find(d => d.deviceId === device)?.label ?? '' })
    if (!reply.ok) { setError(reply.error); setPhase('review'); return }
    stop(); setTake(null); setRedo(false); setPhase('off')
    await reload()
  }

  if (info.has && !redo) return (
    <div className="q">
      <Bg src={IMG.navires} />
      <h2>Micro enregistré</h2>
      <div className="ks"><div className="k"><b>{(info.durationMs / 1000).toFixed(1).replace('.', ',')} s</b>écoutées par la douane</div></div>
      <div className="rowb"><button type="button" className="btn" onClick={onNext}>Continuer</button><button type="button" className="btn g" onClick={() => setRedo(true)}>Refaire</button></div>
    </div>
  )
  const clock = (s: number): string => `0:${String(s).padStart(2, '0')}`
  return (
    <div className="q">
      <Bg src={IMG.navires} />
      <div className="tm mic"><span>Lis à voix haute</span>{devices.length > 0 && <select aria-label="Micro" value={device} disabled={phase === 'count' || phase === 'rec' || phase === 'send'} onChange={e => void openMic(e.target.value)}>{devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Micro ${i + 1}`}</option>)}</select>}</div>
      <p className="say">{info.sentence}</p>
      {take && phase !== 'rec' && phase !== 'count'
        ? <div className="wave"><audio src={take.url} controls /></div>
        : <div className="wave" ref={bars} aria-hidden="true">{Array.from({ length: BARS }, (_, i) => <i key={i} />)}</div>}
      <div className="rowb">
        {phase === 'off' && <button type="button" className="btn" onClick={() => void openMic(device)}>Activer le micro</button>}
        {phase === 'ready' && <button type="button" className="btn" onClick={() => void record()}>Enregistrer</button>}
        {phase === 'count' && <button type="button" className="btn" disabled>{count}</button>}
        {phase === 'rec' && <><button type="button" className="btn" onClick={() => recorder.current?.stop()}>Arrêter</button><b className="ck2">{clock(seconds)} <span className="mut">/ {clock(info.maxSeconds)}</span></b></>}
        {(phase === 'review' || phase === 'send') && take && <><button type="button" className="btn" disabled={phase === 'send' || take.verdict === 'silence'} onClick={() => void send()}>{phase === 'send' ? 'Envoi…' : 'Envoyer'}</button><button type="button" className="btn g" disabled={phase === 'send'} onClick={() => void record()}>Recommencer</button><span className={VERDICT[take.verdict][1] ? 'lv ok' : 'lv'}>{VERDICT[take.verdict][0]}</span></>}
        {error && <span className="err" role="alert">{error}</span>}
      </div>
    </div>
  )
}

export function Closed({ openUrl, wl }: { wl: AdmissionState; openUrl: (url: string) => void }): React.JSX.Element {
  return <div className="pg stage"><Bg src={IMG.col} shade={SHADE} /><div className="cn"><h2>Les candidatures sont fermées</h2>{wl.invite && <button type="button" className="btn" onClick={() => openUrl(wl.invite)}>Suivre sur Discord</button>}</div></div>
}
