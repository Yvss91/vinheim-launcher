import { z } from 'zod'
import type { AccountState, ApplicationQuestion, ApplicationSaveInput, Permission, ReportInput, UserRole, WhitelistStatus } from './contracts'
import { REPORT_CATEGORIES } from './contracts'

// Contrat v1 de l'API launcher du panel (7.BotDiscord/docs/launcher-api.md)

export const TOKEN_LIFETIME_MS = 30 * 24 * 3_600_000
export const LOGIN_POLL_INTERVAL_MS = 2_000
export const LOGIN_MAX_WAIT_MS = 10 * 60_000

const isoDate = z.string().refine(value => !Number.isNaN(Date.parse(value)))
const user = z.object({ id: z.string().min(1), name: z.string().catch(''), avatar: z.string().nullable().catch(null) })

export const linkStartSchema = z.object({ code: z.string().min(4).max(32), url: z.string().url(), expiresAt: isoDate.catch(() => new Date(Date.now() + LOGIN_MAX_WAIT_MS).toISOString()) })

export const linkPollSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }),
  z.object({ status: z.literal('expired') }),
  z.object({ status: z.literal('ok'), token: z.string().min(8), user })
])

const applicationStatus = z.enum(['draft', 'submitted', 'under_review', 'accepted', 'rejected', 'changes_requested'])

// Tolerant comme le flux public : un champ inconnu ou manquant ne casse pas la connexion
export const meSchema = z.object({
  user,
  steamId: z.string().nullable().catch(null),
  application: z.object({ id: z.string(), status: applicationStatus, updatedAt: isoDate.catch(() => new Date().toISOString()), reviewerNote: z.string().nullable().catch(null) }).nullable().catch(null),
  whitelisted: z.boolean().catch(false),
  whitelistEnabled: z.object({ dev: z.boolean().catch(false), main: z.boolean().catch(true) }).catch({ dev: false, main: true }),
  ban: z.object({ reason: z.string().catch(''), expiresAt: z.string().nullable().catch(null) }).nullable().catch(null),
  staffLevel: z.number().catch(0),
  // applyUrl : null depuis que la candidature se fait dans le launcher (ignore)
})
export type MeResponse = z.infer<typeof meSchema>

export const reportInputSchema = z.object({
  category: z.enum(REPORT_CATEGORIES.map(c => c.id) as [ReportInput['category'], ...ReportInput['category'][]]),
  text: z.string().trim().min(5, 'Le signalement doit faire au moins 5 caractères.').max(1000, 'Le signalement ne doit pas dépasser 1000 caractères.')
})

// Niveaux du panel (apps/admin/src/lib/levels.ts) : 10 animateur, 20 maitre du jeu, 30 moderateur, 40 admin, 50 fondateur
export function staffLabel(level: number): string {
  if (level >= 50) return 'Fondateur'
  if (level >= 40) return 'Admin'
  if (level >= 30) return 'Modérateur'
  if (level >= 20) return 'Maître du jeu'
  if (level >= 10) return 'Animateur'
  return ''
}

export function staffRoles(level: number): UserRole[] {
  if (level >= 40) return ['administrator']
  if (level >= 30) return ['moderator']
  if (level >= 10) return ['helper']
  return ['player']
}

// Permissions du launcher alignees sur les pages du panel : staff (10) voit le Conseil, joueurs a partir de 20,
// whitelist a partir de 30 (moderateur), modules Discord et serveur a partir de 40 (admin). Un banni perd launcher.use.
export function staffPermissions(level: number, banned: boolean): Permission[] {
  const permissions: Permission[] = banned ? [] : ['launcher.use']
  if (level >= 10) permissions.push('admin.view')
  if (level >= 20) permissions.push('admin.players')
  if (level >= 30) permissions.push('admin.whitelist')
  if (level >= 40) permissions.push('admin.discord', 'admin.server')
  return permissions
}

export function signedOutAccount(message = 'Connecte ton compte Discord pour suivre ta candidature.'): AccountState {
  return { status: 'signed-out', message, session: null, whitelist: null, whitelisted: false, whitelistEnabled: { dev: false, main: true }, steamId: null, ban: null, staffLevel: 0, staffLabel: '', remembered: true }
}

export function accountFromMe(me: MeResponse, linkedAt: number, remembered = true): AccountState {
  const level = Math.max(0, Math.floor(me.staffLevel))
  const banned = me.ban !== null && (me.ban.expiresAt === null || Number.isNaN(Date.parse(me.ban.expiresAt)) || Date.parse(me.ban.expiresAt) > Date.now())
  return {
    status: 'signed-in',
    message: 'Compte Discord connecté.',
    session: {
      userId: me.user.id,
      displayName: me.user.name || 'Viking',
      avatarUrl: me.user.avatar && /^https:\/\//.test(me.user.avatar) ? me.user.avatar : undefined,
      roles: staffRoles(level),
      permissions: staffPermissions(level, banned),
      accessTokenExpiresAt: new Date(linkedAt + TOKEN_LIFETIME_MS).toISOString()
    },
    whitelist: me.application ? { id: me.application.id, userId: me.user.id, discordId: me.user.id, status: me.application.status, updatedAt: me.application.updatedAt, reviewerNote: me.application.reviewerNote } : null,
    whitelisted: me.whitelisted,
    whitelistEnabled: me.whitelistEnabled,
    steamId: me.steamId,
    ban: banned ? me.ban : null,
    staffLevel: level,
    staffLabel: staffLabel(level),
    remembered
  }
}

// Ce que la page Whitelist affiche pour un etat de compte (etapes : 0 brouillon, 1 envoyee, 2 examen, 3 decision)
export type WhitelistView = {
  tone: 'ok' | 'amber' | 'red' | ''
  chip: string
  title: string
  text: string
  done: number
  current: number
  action: 'login' | 'apply' | 'edit' | 'none'
  actionLabel: string
}

const VIEWS: Record<WhitelistStatus, Omit<WhitelistView, 'text'> & { text: string }> = {
  draft: { tone: 'amber', chip: 'Brouillon', title: 'Ta candidature n’est pas encore envoyée', text: 'Termine-la ci-dessous puis envoie-la au conseil.', done: 0, current: 0, action: 'edit', actionLabel: 'Reprendre ma candidature' },
  submitted: { tone: 'amber', chip: 'Envoyée', title: 'Ta candidature a bien été reçue', text: 'Elle attend d’être prise en charge par le conseil.', done: 2, current: -1, action: 'none', actionLabel: '' },
  under_review: { tone: 'amber', chip: 'En cours d’examen', title: 'Le conseil étudie ton dossier', text: 'Tu seras prévenu sur Discord dès qu’une décision sera prise.', done: 2, current: 2, action: 'none', actionLabel: '' },
  changes_requested: { tone: 'amber', chip: 'Modifications demandées', title: 'Le conseil attend des précisions', text: 'Corrige ta candidature ci-dessous puis renvoie-la.', done: 2, current: 2, action: 'edit', actionLabel: 'Modifier ma candidature' },
  rejected: { tone: 'red', chip: 'Refusée', title: 'Ta candidature a été refusée', text: 'Le conseil n’a pas retenu ton dossier.', done: 3, current: 3, action: 'none', actionLabel: '' },
  accepted: { tone: 'ok', chip: 'Acceptée', title: 'Bienvenue à Vinheim', text: 'Ta candidature est acceptée : les portes du serveur te sont ouvertes.', done: 4, current: -1, action: 'none', actionLabel: '' }
}

export function whitelistView(account: AccountState | null): WhitelistView {
  if (!account) return { tone: '', chip: 'Chargement', title: 'Lecture de ton compte…', text: '', done: 0, current: -1, action: 'none', actionLabel: '' }
  if (account.status === 'signed-out' || !account.session) return { tone: '', chip: 'Non connecté', title: 'Connecte ton Discord', text: 'La candidature et son suivi passent par ton compte Discord.', done: 0, current: -1, action: 'login', actionLabel: 'Se connecter avec Discord' }
  const status = account.whitelisted ? 'accepted' : account.whitelist?.status
  if (!status) {
    const open = !account.whitelistEnabled.main
    return { tone: open ? 'ok' : '', chip: open ? 'Whitelist ouverte' : 'Aucune candidature', title: open ? 'Le serveur est ouvert à tous' : 'Dépose ta candidature', text: open ? 'La whitelist est désactivée pour l’instant : tu peux jouer sans candidature.' : 'Remplis le formulaire ci-dessous : ton compte Steam est détecté sur ce PC.', done: 0, current: open ? -1 : 0, action: 'apply', actionLabel: 'Déposer ma candidature' }
  }
  return { ...VIEWS[status] }
}

export function roleLabel(account: AccountState | null): string {
  if (!account?.session) return 'non connecté'
  return account.staffLabel || 'joueur'
}

// ---------- candidature RP (GET / PUT /api/launcher/application) ----------

export const STEAM_ID64_BASE = 76561197960265728n
export const steamId64Schema = z.string().regex(/^7656119\d{10}$/)

const applicationRecordSchema = z.object({
  status: applicationStatus,
  steamId: z.string().nullable().catch(null),
  answers: z.record(z.string(), z.string().catch('')).catch({}),
  reviewerNote: z.string().nullable().catch(null),
  updatedAt: isoDate.catch(() => new Date().toISOString())
})

export const applicationFormSchema = z.object({
  enabled: z.boolean().catch(false),
  intro: z.string().nullable().catch('').transform(value => value ?? ''),
  questions: z.array(z.object({ id: z.string().min(1), label: z.string().catch(''), type: z.enum(['short', 'long']).catch('long'), required: z.boolean().catch(false) })).catch([]),
  application: applicationRecordSchema.nullable().catch(null),
  editable: z.boolean().catch(false)
})

export const applicationSaveResponseSchema = z.object({ application: applicationRecordSchema.nullable().catch(null), editable: z.boolean().catch(false) })

export const ANSWER_MAX = { short: 200, long: 4000 } as const

// Controle avant envoi : reponses nettoyees (questions connues seulement) ; un envoi exige les obligatoires et le SteamID
export function checkApplication(questions: ApplicationQuestion[], input: ApplicationSaveInput, steamId: string | null): { ok: true; answers: Record<string, string> } | { ok: false; message: string } {
  const answers: Record<string, string> = {}
  for (const question of questions) {
    const value = (input.answers[question.id] ?? '').trim()
    if (value.length > ANSWER_MAX[question.type]) return { ok: false, message: `« ${question.label} » : ${ANSWER_MAX[question.type]} caractères au plus.` }
    if (input.submit && question.required && !value) return { ok: false, message: `Réponds à « ${question.label} » avant d’envoyer.` }
    if (value) answers[question.id] = value
  }
  if (input.submit && !(steamId && steamId64Schema.safeParse(steamId).success)) return { ok: false, message: 'Steam non détecté : lance Steam sur ce PC puis Actualiser.' }
  return { ok: true, answers }
}
