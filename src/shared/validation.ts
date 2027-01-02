import { z } from 'zod'
import type { GameServerAddress, ResolvedServer, ServerChoice } from './contracts'

const port = z.number().int().min(1).max(65535)
// IP ou nom de domaine : aucun caractere de shell (l'adresse part dans l'URI steam://run)
const host = z.string().trim().min(1).max(253).regex(/^[a-zA-Z0-9.-]+$/)

export const launcherSettingsSchema = z.object({
  closeOnLaunch: z.boolean(),
  launchAtStartup: z.boolean(),
  updateChannel: z.enum(['stable', 'dev']),
  gameServer: z.enum(['main', 'dev']).catch('main'),
  autoUpdateMap: z.boolean().catch(true),
  boostFps: z.boolean().catch(false),
  shareDiag: z.enum(['ask', 'yes', 'no']).catch('ask'),
  language: z.literal('fr'),
  theme: z.literal('vinheim')
})

export const externalUrlSchema = z.string().url().refine(url => url.startsWith('https://discord.gg/') || url.startsWith('https://discord.com/'))

// Liens ouvrables dans le navigateur : Discord, et le panel du bot (actus, giveaways)
export function isAllowedExternalUrl(url: string, panelUrl: string): boolean {
  if (externalUrlSchema.safeParse(url).success) return true
  try {
    const target = new URL(url)
    const panel = new URL(panelUrl)
    return (target.protocol === 'https:' || target.hostname === 'localhost') && target.origin === panel.origin
  } catch { return false }
}

// Flux public du panel : tolerant (champ manquant = valeur vide) pour survivre aux evolutions du panel
const text = z.string().catch('')
const count = z.number().int().nonnegative().catch(0)
const isoDate = z.string().refine(value => !Number.isNaN(Date.parse(value)))

export const communityDataSchema = z.object({
  server: z.object({ name: text, icon: z.string().nullable().catch(null), memberCount: count, onlineCount: count }).catch({ name: '', icon: null, memberCount: 0, onlineCount: 0 }),
  discordInvite: text,
  motd: text,
  gameServer: z.object({ host, port, queryPort: port }).nullable().catch(null),
  downloadUrl: z.string().regex(/^https:\/\/\S+$/).catch(''),
  bot: z.object({ online: z.boolean().catch(false), ping: count, updatedAt: z.string().nullable().catch(null) }).catch({ online: false, ping: 0, updatedAt: null }),
  news: z.array(z.object({ id: z.string(), title: z.string(), excerpt: text, body: text, tag: z.string().catch('Serveur'), imageUrl: text, url: text, pinned: z.boolean().catch(false), publishedAt: isoDate })).catch([]),
  giveaways: z.array(z.object({ id: z.string(), prize: z.string(), endsAt: isoDate, entries: count, winnerCount: count, url: text })).catch([]),
  contest: z.object({ id: z.string(), name: z.string(), startsAt: isoDate, endsAt: isoDate, top: z.array(z.object({ userTag: text, total: count })).catch([]), url: text }).nullable().catch(null),
  gameStatus: z.array(z.object({ id: z.string(), name: text, online: z.boolean().catch(false), players: count, maxPlayers: count })).catch([])
})

// Adresse du serveur : celle du site (panel), sinon celle figee au build. Le joueur ne la regle pas.
// Le serveur DEV tourne sur la meme machine que MAIN : meme hote, ports du DEV.
export function resolveGameServer(panel: GameServerAddress | null | undefined, build: GameServerAddress, choice: ServerChoice = 'main', devPorts?: { port: number; queryPort: number }): ResolvedServer {
  const base = panel ? { ...panel, source: 'panel' as const } : { ...build, source: 'build' as const }
  return choice === 'dev' && devPorts ? { ...base, ...devPorts, choice } : { ...base, choice }
}

// Reponses du site pour le profil (tolerantes, comme le flux public)
export const linkStartSchema = z.object({ code: z.string().min(4), url: z.string().regex(/^https?:\/\/\S+$/) })
export const linkPollSchema = z.object({ status: z.enum(['pending', 'expired', 'ok']), token: z.string().optional() })
export const meSchema = z.object({
  user: z.object({ name: text, avatar: z.string().regex(/^https:\/\/\S+$/).nullable().catch(null) }),
  whitelisted: z.boolean().catch(false),
  whitelistEnabled: z.record(z.string(), z.boolean()).catch({}),
  staffLevel: count,
  steamId: z.string().nullable().catch(null),
  application: z.object({ status: z.string() }).nullable().catch(null),
  character: z.object({ name: text, level: count, clanName: z.string().nullable().catch(null) }).nullable().catch(null)
})
