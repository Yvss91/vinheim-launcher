import type { AccountState, ApplicationForm, ApplicationLoadResult, ApplicationSaveInput, ApplicationSaveResult, LoginLink, LoginResult, ReportInput, ReportResult, VinheimDesktopApi, WhitelistApplication } from '../../../shared/contracts'
import { accountFromMe, checkApplication, reportInputSchema, signedOutAccount } from '../../../shared/account'

// Compte Discord, whitelist et signalements via l'API launcher du panel. Le reseau et le jeton vivent dans le
// processus principal (AccountService) : ce client ne fait que passer par l'IPC (window.vinheim.account).
// Aucune reference a window ici (tests) : l'instance est choisie dans ./platform.ts.
export interface PlatformApiClient {
  restoreSession(): Promise<AccountState>
  refresh(): Promise<AccountState>
  // onLink : code et lien a afficher pendant que le joueur confirme dans le navigateur
  loginWithDiscord(onLink: (link: LoginLink) => void): Promise<LoginResult>
  cancelLogin(): Promise<void>
  logout(): Promise<AccountState>
  getWhitelist(): Promise<WhitelistApplication | null>
  // Candidature RP dans le launcher : formulaire du panel + compte Steam detecte sur ce PC
  getApplication(): Promise<ApplicationLoadResult>
  // submit false = brouillon, true = envoi au staff
  saveApplication(input: ApplicationSaveInput): Promise<ApplicationSaveResult>
  report(input: ReportInput): Promise<ReportResult>
}

export class DesktopPlatformApiClient implements PlatformApiClient {
  constructor(private readonly api: VinheimDesktopApi['account']) {}

  restoreSession(): Promise<AccountState> { return this.api.state(true) }
  refresh(): Promise<AccountState> { return this.api.state(true) }

  async loginWithDiscord(onLink: (link: LoginLink) => void): Promise<LoginResult> {
    const start = await this.api.loginStart()
    if (!start.ok) return { ok: false, reason: 'network', message: start.message }
    onLink({ code: start.code, url: start.url, expiresAt: start.expiresAt })
    return this.api.loginWait()
  }

  cancelLogin(): Promise<void> { return this.api.loginCancel() }
  logout(): Promise<AccountState> { return this.api.logout() }
  async getWhitelist(): Promise<WhitelistApplication | null> { return (await this.api.state()).whitelist }
  getApplication(): Promise<ApplicationLoadResult> { return this.api.application() }

  // Controle (obligatoires, longueurs, SteamID) dans le processus principal ; le formulaire le fait aussi avant l'envoi
  saveApplication(input: ApplicationSaveInput): Promise<ApplicationSaveResult> { return this.api.saveApplication(input) }

  async report(input: ReportInput): Promise<ReportResult> {
    // Meme controle que le processus principal, pour un message immediat sans aller-retour
    const checked = reportInputSchema.safeParse(input)
    if (!checked.success) return { ok: false, reason: 'invalid', message: checked.error.issues[0]?.message ?? 'Signalement invalide.' }
    return this.api.report(input)
  }
}

// Mock hors ligne pour travailler l'interface sans panel (npm run dev avec VITE_API_MODE=mock) et pour les tests
const delay = (ms = 220): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const DEMO_LINKED_AT = Date.now()
const demoAccount = (): AccountState => accountFromMe({
  user: { id: 'discord-demo', name: 'Eivar', avatar: null },
  steamId: '76561190000000000',
  application: { id: 'wl-demo', status: 'draft', updatedAt: new Date().toISOString(), reviewerNote: null },
  whitelisted: false,
  whitelistEnabled: { dev: false, main: true },
  ban: null,
  staffLevel: 50
}, DEMO_LINKED_AT)

const demoForm = (): ApplicationForm => ({
  enabled: true,
  intro: 'Présente ton personnage au conseil. Réponds avec soin : les réponses courtes ou copiées sont refusées.',
  questions: [
    { id: 'name', label: 'Nom et âge de ton personnage', type: 'short', required: true },
    { id: 'story', label: 'Son histoire en quelques lignes', type: 'long', required: true },
    { id: 'xp', label: 'Ton expérience du roleplay', type: 'long', required: false }
  ],
  application: { status: 'draft', steamId: null, answers: { name: 'Eivar, 24 hivers' }, reviewerNote: null, updatedAt: new Date().toISOString() },
  editable: true,
  steam: { steamId: '76561197960287930', source: 'active' }
})

export class MockPlatformApiClient implements PlatformApiClient {
  private account: AccountState = demoAccount()
  private form: ApplicationForm = demoForm()
  async restoreSession(): Promise<AccountState> { await delay(); return this.account }
  async refresh(): Promise<AccountState> { await delay(); return this.account }
  async loginWithDiscord(onLink: (link: LoginLink) => void): Promise<LoginResult> {
    onLink({ code: 'K7Q2M9XA', url: 'https://vinheim-admin.vercel.app/launcher/link?code=K7Q2M9XA', expiresAt: new Date(Date.now() + 600_000).toISOString() })
    await delay(600)
    this.account = demoAccount()
    return { ok: true, account: this.account }
  }
  async cancelLogin(): Promise<void> { await delay() }
  async logout(): Promise<AccountState> { await delay(); this.account = signedOutAccount('Compte Discord déconnecté.'); return this.account }
  async getWhitelist(): Promise<WhitelistApplication | null> { await delay(); return this.account.whitelist }
  async getApplication(): Promise<ApplicationLoadResult> { await delay(); return { ok: true, form: this.form } }
  async saveApplication(input: ApplicationSaveInput): Promise<ApplicationSaveResult> {
    await delay()
    const checked = checkApplication(this.form.questions, input, this.form.steam?.steamId ?? null)
    if (!checked.ok) return { ok: false, reason: 'invalid', message: checked.message }
    const status = input.submit ? 'submitted' : 'draft'
    const updatedAt = new Date().toISOString()
    this.form = { ...this.form, editable: !input.submit, application: { status, steamId: this.form.steam?.steamId ?? null, answers: checked.answers, reviewerNote: null, updatedAt } }
    this.account = { ...this.account, whitelist: this.account.whitelist ? { ...this.account.whitelist, status, updatedAt } : null }
    return { ok: true, form: this.form, account: this.account }
  }
  async report(input: ReportInput): Promise<ReportResult> {
    await delay()
    const checked = reportInputSchema.safeParse(input)
    return checked.success ? { ok: true, id: 'rep-demo' } : { ok: false, reason: 'invalid', message: checked.error.issues[0]?.message ?? 'Signalement invalide.' }
  }
}

