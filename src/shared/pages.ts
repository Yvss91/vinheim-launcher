import { z } from 'zod'
import type { AdmissionState, MapState, NewsItem, PlayerSpace, ProfileState, ShopState, SiteContent } from './contracts'
import bundled from './textes.json'

// Logique des pages internes du launcher (actualites, patch notes, reglement, lore, whitelist, mon espace) :
// fonctions pures, testees dans tests/pages.test.ts.

// ------------------------------------------------------------------ Textes (reglement et lore)
const rule = z.object({ title: z.string().min(1), text: z.string().min(1), example: z.string().optional() })
export const siteContentSchema = z.object({
  rulesUpdated: z.string().catch(''),
  rules: z.array(z.object({ id: z.string(), title: z.string(), rules: z.array(rule).min(1) })).min(1),
  lore: z.array(z.object({
    id: z.string(), label: z.string(), title: z.string(), lead: z.string(),
    view: z.enum(['overview', 'west', 'east', 'tingnes']).catch('overview'),
    blocks: z.array(z.object({ t: z.enum(['p', 'h', 'q']).catch('p'), text: z.string() }))
  })).min(1)
})
// Copie livree avec le launcher : les textes restent lisibles hors ligne et avant la mise a jour du site
export const BUNDLED_CONTENT: SiteContent = siteContentSchema.parse(bundled)

const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

export type RuleHit = { chapter: string; title: string; text: string; example?: string }
/** Recherche dans tout le reglement, sans accents ni majuscules, sur le debut des mots ; tous les mots doivent y etre. */
export function searchRules(content: SiteContent, query: string): RuleHit[] {
  // Fin du mot coupee : « piller » trouve aussi « pillage »
  const words = plain(query).split(/\s+/).filter(Boolean).map(w => w.length > 5 ? w.slice(0, -2) : w)
  if (!words.length) return []
  return content.rules.flatMap(c => c.rules
    .filter(r => { const hay = plain(`${c.title} ${r.title} ${r.text} ${r.example ?? ''}`); return words.every(w => hay.includes(w)) })
    .map(r => ({ chapter: c.title, ...r })))
}

// ------------------------------------------------------------------ Actualites et patch notes
/** Une actu du panel avec l'etiquette « Patch Notes » (ou « Patch ») va dans la page Patch Notes. */
export const isPatch = (n: Pick<NewsItem, 'tag'>): boolean => /^patch( ?notes?)?$/.test(plain(n.tag ?? '').trim())

export type PatchGroup = { title: string; items: string[] }
const HEADINGS: Array<[RegExp, string]> = [[/^(nouveau|nouveautes?|ajouts?|ajoute)$/, 'Nouveau'], [/^(ameliore|ameliorations?|change|changements?)$/, 'Amélioré'], [/^(corrige|corrections?|correctifs?)$/, 'Corrigé']]

/** Corps d'une note de patch : lignes « Nouveau », « Amélioré », « Corrigé », puis une ligne par changement. */
export function parsePatch(body: string): PatchGroup[] {
  const groups: PatchGroup[] = []
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/\*\*/g, '').trim()
    if (!line) continue
    const key = plain(line.replace(/^#+\s*/, '').replace(/\s*:$/, ''))
    const title = HEADINGS.find(([re]) => re.test(key))?.[1]
    if (title) {
      if (!groups.some(g => g.title === title)) groups.push({ title, items: [] })
      groups.push(...groups.splice(groups.findIndex(g => g.title === title), 1))
      continue
    }
    if (!groups.length) groups.push({ title: 'Changements', items: [] })
    groups[groups.length - 1]!.items.push(line.replace(/^[-•*]\s*/, ''))
  }
  return groups.filter(g => g.items.length)
}

export type TextBlock = { t: 'p'; text: string } | { t: 'ul'; items: string[] }
/** Corps d'une actu : paragraphes et listes a tirets, sans aucune balise. */
export function parseBody(body: string): TextBlock[] {
  const out: TextBlock[] = []
  for (const raw of body.replace(/\*\*/g, '').split(/\r?\n/)) {
    const line = raw.replace(/^#+\s*/, '').trim()
    if (!line) continue
    const item = /^[-•*]\s+(.*)$/.exec(line)?.[1]
    const last = out[out.length - 1]
    if (item === undefined) out.push({ t: 'p', text: line })
    else if (last?.t === 'ul') last.items.push(item)
    else out.push({ t: 'ul', items: [item] })
  }
  return out
}

export function frenchDay(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' as const } : {}) })
}

export function endsIn(iso: string, now = new Date()): string {
  const h = Math.ceil((Date.parse(iso) - now.getTime()) / 3_600_000)
  if (!(h > 0)) return 'Terminé'
  if (h < 24) return `Finit dans ${h} h`
  const d = Math.round(h / 24)
  return `Finit dans ${d} jour${d > 1 ? 's' : ''}`
}

export function playtime(seconds: number): string {
  const min = Math.max(0, Math.round(seconds / 60))
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  return h >= 24 || min % 60 === 0 ? `${h} h` : `${h} h ${String(min % 60).padStart(2, '0')}`
}

// ------------------------------------------------------------------ Acces du joueur
// open = JOUER comme avant ; login = nouveau venu sans compte lie ; apply = dossier a remplir ou corriger ;
// wait = dossier chez la douane ; oral = ecrit valide, reste l'oral
export type PlayerGate = 'open' | 'login' | 'apply' | 'wait' | 'oral'

/** `mapInstalled` : un joueur qui a deja la carte et n'a jamais lie son compte joue comme avant. Le serveur de jeu
 *  tranche toujours : cet etat ne sert qu'a l'affichage et au moment ou la carte se telecharge. */
export function playerGate(state: ProfileState, mapInstalled: boolean, wl: Pick<AdmissionState, 'gate' | 'application'> | null = null): PlayerGate {
  if (state.status !== 'linked') return mapInstalled || (state.status === 'none' && state.offline) ? 'open' : 'login'
  // Un membre du staff candidate comme un joueur (Yassi, 2026-12-18). L'etat lu sur la candidature passe avant le
  // profil : il connait aussi la whitelist donnee par le compte Discord.
  const p = wl?.gate === 'whitelisted' ? { ...state.profile, whitelisted: true } : wl?.gate === 'status' || wl?.gate === 'form' ? { ...state.profile, application: wl.application?.status ?? null } : state.profile
  if (p.whitelisted || p.whitelistOff || p.application === 'accepted') return 'open'
  if (p.application === 'written_ok') return 'oral'
  return p.application === 'submitted' || p.application === 'under_review' ? 'wait' : 'apply'
}

/** La carte (plusieurs Go) attend que l'ecrit soit valide ; une carte deja installee se met toujours a jour. */
export const mapAllowed = (state: ProfileState, mapInstalled: boolean): boolean => {
  const gate = playerGate(state, mapInstalled)
  return mapInstalled || gate === 'open' || gate === 'oral'
}

/** Carte presente sur le PC, meme ancienne. Tant qu'on ne sait pas (verification en cours), on ne bloque rien. */
export const isMapInstalled = (map: MapState): boolean => map.status === 'missing' ? map.installed !== null : true

// ------------------------------------------------------------------ Etapes de la candidature
type Question = AdmissionState['questions'][number]
export type WlStep = { key: string; label: string; questions?: Question[] }
const SECTIONS: Array<[string, string]> = [['notions', 'Notions'], ['background', 'Background'], ['motivations', 'Motivations'], ['projets', 'Projets'], ['hrp', 'Hors RP'], ['rp', 'En RP'], ['autre', 'Autres']]

/** Memes etapes que la page du site : comptes, QCM, test micro, une etape par partie du dossier, envoi. */
export function wlSteps(s: Pick<AdmissionState, 'questions' | 'quiz' | 'voice'>): WlStep[] {
  const known = new Set(SECTIONS.map(([id]) => id))
  const of = (q: Question): string => q.section && known.has(q.section) ? q.section : 'autre'
  return [
    { key: 'connect', label: 'Connexion' },
    ...(s.quiz.state !== 'off' ? [{ key: 'quiz', label: 'QCM' }] : []),
    ...(s.voice.enabled ? [{ key: 'voice', label: 'Test micro' }] : []),
    ...SECTIONS.map(([key, label]) => ({ key, label, questions: s.questions.filter(q => of(q) === key) })).filter(x => x.questions.length > 0),
    { key: 'send', label: 'Envoi' }
  ]
}

export const missingAnswers = (questions: Question[], answers: Record<string, string>): string[] => questions.filter(q => q.required && !answers[q.id]?.trim()).map(q => q.id)

/** Premiere etape a faire : on reprend ou l'on s'etait arrete. */
export function currentStep(s: AdmissionState, answers: Record<string, string> = s.application?.answers ?? {}): number {
  const steps = wlSteps(s)
  if (s.gate === 'connect') return 0
  const at = steps.findIndex(x => (x.key === 'quiz' && s.quiz.state !== 'passed') || (x.key === 'voice' && !s.voice.has) || (x.questions && missingAnswers(x.questions, answers).length > 0))
  return at < 0 ? steps.length - 1 : at
}

export type LevelVerdict = 'silence' | 'faible' | 'bon' | 'sature'
/** Avis sur l'enregistrement, memes seuils que le site : crete (0-1), part saturee, part ou l'on parle. */
export function levelVerdict(peak: number, clipped: number, voiced: number): LevelVerdict {
  if (peak < 0.02 || voiced < 0.05) return 'silence'
  if (clipped > 0.02) return 'sature'
  if (peak < 0.12) return 'faible'
  return 'bon'
}

// ------------------------------------------------------------------ Reponses du site (tolerantes)
const str = z.string().catch('')
const num = z.number().catch(0)
const nstr = z.string().nullable().catch(null)
const https = z.string().regex(/^https:\/\/\S+$/).nullable().catch(null)

export const admissionSchema = z.object({
  gate: z.enum(['connect', 'whitelisted', 'status', 'closed', 'form']),
  inDiscord: z.boolean().catch(false),
  steamLinked: z.boolean().catch(false),
  name: nstr,
  invite: str,
  intro: str,
  questions: z.array(z.object({ id: z.string(), section: z.string().optional(), label: z.string(), type: z.enum(['short', 'long', 'choice']).catch('long'), options: z.array(z.string()).catch([]), required: z.boolean().catch(false) })),
  application: z.object({ status: z.string(), answers: z.record(z.string(), z.string().catch('')).catch({}), reviewerNote: nstr, updatedAt: str }).nullable().catch(null),
  quiz: z.object({ state: z.enum(['off', 'none', 'running', 'passed', 'failed']), score: z.number().nullable().catch(null), total: z.number().nullable().catch(null), retryAt: nstr, count: num, seconds: num, pass: num }),
  voice: z.object({ enabled: z.boolean().catch(false), sentence: str, maxSeconds: num, has: z.boolean().catch(false), durationMs: num })
}) satisfies z.ZodType<AdmissionState>

export const quizReplySchema = z.object({
  quiz: z.object({
    state: z.string(), index: z.number().optional(), total: z.number().optional(), seconds: z.number().optional(), leftMs: z.number().optional(),
    question: z.object({ q: z.string(), answers: z.array(z.string()) }).nullable().optional(), score: z.number().optional(), pass: z.number().optional()
  })
})

export const spaceSchema = z.object({
  steamLinked: z.boolean().catch(false),
  player: z.object({ name: str, profession: nstr, level: num, playtimeSec: num, clanName: nstr }).nullable().catch(null),
  sessionCount: num,
  sessions: z.array(z.object({ id: z.string(), start: z.string(), end: nstr, durationSec: num })).catch([]),
  clan: z.object({ name: str, members: z.array(z.object({ name: str, online: z.boolean().catch(false), level: num, profession: nstr, me: z.boolean().catch(false) })).catch([]) }).nullable().catch(null),
  whitelist: z.object({ whitelisted: z.boolean().catch(false), status: str, label: str }).catch({ whitelisted: false, status: 'none', label: '' }),
  purchases: z.array(z.object({ id: z.string(), at: z.string(), label: str, amount: z.number().nullable().catch(null), currency: nstr, status: str })).catch([]),
  oral: z.object({ when: z.string(), note: str, at: z.string() }).nullable().catch(null),
  waitingRoomUrl: https
}) satisfies z.ZodType<PlayerSpace>

export const shopSchema = z.object({
  visible: z.boolean().catch(false),
  open: z.boolean().catch(false),
  steamLinked: z.boolean().catch(false),
  blocked: z.boolean().catch(false),
  amber: z.array(z.object({ id: z.string(), amount: z.number(), price: str, best: z.boolean().catch(false), bonus: num, image: https })).catch([]),
  subs: z.array(z.object({ id: nstr, tier: z.string(), label: z.string(), price: str, perks: z.array(z.string()).catch([]), image: https })).catch([]),
  sub: z.object({ tier: z.string(), end: z.string(), stopping: z.boolean().catch(false) }).nullable().catch(null),
  creator: nstr,
  paid: num
}) satisfies z.ZodType<ShopState>
export const offerInput = z.string().regex(/^\d{1,20}$/)
export const creatorInput = z.string().trim().max(32)
/** Lien rendu par le site : seul le jeton est garde, l'adresse est toujours celle du site officiel. */
export const payReplySchema = z.object({ url: z.string().transform((url, ctx) => /\/paiement\/([A-Za-z0-9]{10})$/.exec(url)?.[1] ?? (ctx.addIssue('lien de paiement illisible'), z.NEVER)), paid: num })

/** Le lien de paiement du site vit 30 minutes. */
export const PAY_LINK_MS = 30 * 60_000
export type PayPhase = 'wait' | 'done' | 'expired'
/** Un achat de plus qu'au depart = le paiement est passe, meme si le lien a expire entre-temps. */
export const payPhase = (before: number, paid: number, openedAt: number, now: number): PayPhase => paid > before ? 'done' : now - openedAt > PAY_LINK_MS ? 'expired' : 'wait'

// ------------------------------------------------------------------ Demandes de la fenetre, verifiees avant envoi au site
export const saveInput = z.object({ answers: z.record(z.string().max(40), z.string().max(4000)), submit: z.boolean() })
export const quizInput = z.object({ action: z.enum(['start', 'answer', 'blur']), choice: z.number().int().min(0).max(3).nullable().optional(), index: z.number().int().min(0).optional() }).nullable()
export const VOICE_MAX_BYTES = 1_500_000
export const voiceInput = z.object({ bytes: z.instanceof(ArrayBuffer).refine(b => b.byteLength > 0 && b.byteLength <= VOICE_MAX_BYTES), mime: z.string().regex(/^audio\/[\w.+-]+(;\s*codecs=[\w.,+-]+)?$/), durationMs: z.number().int().min(0).max(120_000), device: z.string().max(200) })
export const reportInput = z.object({ text: z.string().trim().min(5, 'Décris le problème en quelques mots.').max(1000), category: z.enum(['joueur', 'bug', 'autre']) })

// ------------------------------------------------------------------ Lore : une idee a la fois
export type LoreBeat = { title?: string; text: string; quote?: string }
/** Decoupe un chapitre en pas courts, sans rien couper du texte : intro, puis un pas par lieu ou par idee. */
export function loreBeats(chapter: SiteContent['lore'][number], max = 240): LoreBeat[] {
  const beats: LoreBeat[] = [{ text: chapter.lead }]
  let title: string | undefined
  for (const block of chapter.blocks) {
    const now = beats[beats.length - 1]!
    if (block.t === 'h') { title = block.text; beats.push({ title, text: '' }) }
    else if (title) { if (block.t === 'q') now.quote = block.text; else now.text = now.text ? `${now.text} ${block.text}` : block.text }
    else if (block.t === 'q' && plain(block.text).replace('.', '') === plain(chapter.title)) beats.push({ text: block.text })
    else if (block.t === 'q') beats.push({ text: block.text, quote: block.text })
    else {
      // Une phrase ne se coupe jamais ; les phrases courtes se regroupent
      let fresh = true
      for (const phrase of block.text.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) ?? [block.text]) {
        const line = phrase.trim(), cur = beats[beats.length - 1]!
        const short = cur.text.length + line.length < (fresh ? max * 0.7 : max)
        if (beats.length > 1 && !cur.quote && short) cur.text += (fresh ? '\n' : ' ') + line
        else beats.push({ text: line })
        fresh = false
      }
    }
  }
  return beats
}
