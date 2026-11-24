import { Check, RefreshCw, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AccountState, LoginLink, SteamAccount } from '../../../shared/contracts'
import vinheimLogo from '../assets/vinheim-logo-rouge.png'
import { platformApi } from '../services/platform'
import { DiscordIcon, SteamIcon } from './Icons'

type Notify = (message: string, tone?: 'ok' | 'error') => void

// Ecran d'entree obligatoire : 1. Discord (compte du panel, whitelist), 2. Steam ouvert sur ce PC (lancement du jeu).
// Le launcher ne voit jamais de mot de passe : Discord se confirme dans le navigateur, Steam est lu sur ce PC.
export function LoginGate({ account, setAccount, steam, refreshSteam, notify }: { account: AccountState; setAccount(account: AccountState): void; steam: SteamAccount; refreshSteam(): Promise<SteamAccount>; notify: Notify }): React.JSX.Element {
  const discordDone = !!account.session
  const [link, setLink] = useState<LoginLink | null>(null)
  const [busy, setBusy] = useState(false)
  const [waitingSteam, setWaitingSteam] = useState(false)

  const login = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await platformApi.loginWithDiscord(setLink)
      if (result.ok) { setAccount(result.account); notify(`Bienvenue, ${result.account.session?.displayName ?? 'Viking'} !`) }
      else if (result.reason !== 'cancelled') notify(result.message, 'error')
    } finally { setBusy(false); setLink(null) }
  }

  // Steam : ouvre le client puis guette le compte connecte toutes les 3 s (2 min au plus)
  useEffect(() => {
    if (!waitingSteam || steam) return
    let tries = 0
    const timer = window.setInterval(() => { tries += 1; void refreshSteam(); if (tries >= 40) setWaitingSteam(false) }, 3_000)
    return () => window.clearInterval(timer)
  }, [waitingSteam, steam, refreshSteam])
  const openSteam = async (): Promise<void> => { setWaitingSteam(true); const found = await refreshSteam(); if (!found) await window.vinheim.steam.open() }

  return <section className="gate">
    <div className="gate-main">
      <img className="gate-logo" src={vinheimLogo} alt="Vinheim"/>
      <h1 className="title-xl">Entre<br/>dans la saga</h1>
      <p className="lead">Relie tes deux comptes pour rejoindre Vinheim. Discord sert à ta whitelist, Steam à lancer nanos world.</p>
      {account.status === 'offline' && <p className="gate-warn">{account.message}</p>}
      <div className="gate-steps">
        {discordDone
          ? <div className="gate-step done"><b>1</b><DiscordIcon size={22}/><span><strong>Discord</strong><small>Connecté en tant que {account.session?.displayName}</small></span><em><Check size={15}/>Fait</em></div>
          : busy
            ? <div className="gate-step wait"><b>1</b><DiscordIcon size={22}/><span><strong>{link ? `Code : ${link.code}` : 'Ouverture du navigateur…'}</strong><small>{link ? 'Vérifie ce code sur la page Discord puis clique sur « Lier ce launcher ».' : 'Préparation de la connexion…'}</small></span>
                {link && <button type="button" className="link" onClick={() => void window.vinheim.links.open(link.url).catch(() => undefined)}>Rouvrir</button>}
                <button type="button" className="link" aria-label="Annuler" onClick={() => void platformApi.cancelLogin()}><X size={16}/></button></div>
            : <button type="button" className="gate-step go" onClick={() => void login()}><b>1</b><DiscordIcon size={22}/><span><strong className="go-label">Se connecter avec Discord</strong></span><em>→</em></button>}
        {steam
          ? <div className="gate-step done"><b>2</b><SteamIcon size={22}/><span><strong>Steam</strong><small>Compte {steam.steamId} {steam.source === 'active' ? '(Steam ouvert)' : '(dernier compte de ce PC)'}</small></span><em><Check size={15}/>Fait</em></div>
          : <button type="button" className={`gate-step ${discordDone ? 'go' : 'next'}`} disabled={!discordDone} onClick={() => void openSteam()}><b>2</b><SteamIcon size={22}/><span><strong className="go-label">{waitingSteam ? 'Connecte-toi dans Steam…' : 'Se connecter avec Steam'}</strong></span>{waitingSteam ? <RefreshCw size={18}/> : <em>→</em>}</button>}
      </div>
      <p className="gate-note">Le launcher ne voit jamais tes mots de passe : Discord se confirme sur sa page officielle, Steam est reconnu sur ce PC.</p>
    </div>
    <div className="gate-quote"><span>An 1018</span><strong>Les drakkars attendent ton nom.</strong></div>
  </section>
}
