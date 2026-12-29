import { ipcMain } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import type { ZodError } from 'zod'
import { IPC, type SiteContent, type SiteReply } from '../shared/contracts'
import { admissionSchema, BUNDLED_CONTENT, creatorInput, offerInput, payReplySchema, quizInput, quizReplySchema, reportInput, saveInput, shopSchema, siteContentSchema, spaceSchema, voiceInput } from '../shared/pages'
import type { AccountService } from './services/AccountService'

// Pages internes du launcher : textes du site, whitelist, espace joueur, signalement. La fenetre demande une action
// precise, jamais une adresse ; le jeton du compte reste dans le processus principal (AccountService.authed).
type Deps = { account: AccountService; panelUrl: string; cacheFile: string; openUrl(url: string): Promise<void>; log(message: string): void }

const CONTENT_MAX_AGE_MS = 10 * 60_000
const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const refused = (error: ZodError): SiteReply<never> => ({ ok: false, error: error.issues[0]?.code === 'custom' || error.issues[0]?.code === 'too_small' ? error.issues[0].message : 'Demande refusée.', status: 400 })

/** Reglement et lore : site, sinon derniere copie du disque, sinon copie livree avec le launcher. */
export function contentReader({ panelUrl, cacheFile, log, http = fetch }: Pick<Deps, 'panelUrl' | 'cacheFile' | 'log'> & { http?: typeof fetch }): () => Promise<SiteContent> {
  let last: { at: number; data: SiteContent } | null = null
  return async () => {
    if (last && Date.now() - last.at < CONTENT_MAX_AGE_MS) return last.data
    try {
      const response = await http(`${panelUrl}/api/public/contenu`, { headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(8_000) })
      if (!response.ok) throw new Error(`site ${response.status}`)
      const data = siteContentSchema.parse(await response.json())
      last = { at: Date.now(), data }
      await writeFile(cacheFile, JSON.stringify(data), 'utf8').catch(() => undefined)
      return data
    } catch (error) {
      log(`Textes du site : ${error instanceof Error ? error.message : String(error)}`)
      if (last) return last.data
      try { return siteContentSchema.parse(JSON.parse(await readFile(cacheFile, 'utf8'))) } catch { return BUNDLED_CONTENT }
    }
  }
}

export function registerPages(deps: Deps): void {
  const { account } = deps
  const content = contentReader(deps)
  ipcMain.handle(IPC.contentGet, () => content())
  ipcMain.handle(IPC.profileLogout, () => account.logout())
  ipcMain.handle(IPC.spaceGet, () => account.authed('/api/launcher/space', data => spaceSchema.parse(data)))
  ipcMain.handle(IPC.shopGet, () => account.authed('/api/launcher/shop', data => shopSchema.parse(data)))
  ipcMain.handle(IPC.shopBuy, async (_event, raw: unknown) => {
    const input = offerInput.safeParse(raw)
    if (!input.success) return refused(input.error)
    const reply = await account.authed('/api/launcher/shop', data => payReplySchema.parse(data), json({ action: 'buy', offerId: input.data }))
    if (!reply.ok) return reply
    await deps.openUrl(`${deps.panelUrl}/paiement/${reply.data.url}`)
    return { ok: true, data: { paid: reply.data.paid } }
  })
  ipcMain.handle(IPC.shopStop, () => account.authed('/api/launcher/shop', () => null, json({ action: 'stop' })))
  ipcMain.handle(IPC.shopCreator, (_event, raw: unknown) => {
    const input = creatorInput.safeParse(raw)
    if (!input.success) return refused(input.error)
    return account.authed('/api/launcher/shop', () => null, json({ action: 'creator', code: input.data }))
  })
  ipcMain.handle(IPC.steamLink, () => deps.openUrl(`${deps.panelUrl}/launcher/steam`))
  ipcMain.handle(IPC.wlState, () => account.authed('/api/public/admission', data => admissionSchema.parse(data)))
  ipcMain.handle(IPC.wlSave, async (_event, raw: unknown) => {
    const input = saveInput.safeParse(raw)
    if (!input.success) return refused(input.error)
    const reply = await account.authed('/api/public/admission', () => null, json(input.data))
    if (reply.ok && input.data.submit) await account.current(true)
    return reply
  })
  ipcMain.handle(IPC.wlQuiz, (_event, raw: unknown) => {
    const input = quizInput.safeParse(raw)
    if (!input.success) return refused(input.error)
    // « blur » (fenetre quittee pendant le QCM) ne rend pas de question
    return account.authed('/api/public/admission/quiz', data => input.data?.action === 'blur' ? { state: 'running' } : quizReplySchema.parse(data).quiz, input.data ? json(input.data) : {})
  })
  ipcMain.handle(IPC.wlVoice, (_event, raw: unknown) => {
    const input = voiceInput.safeParse(raw)
    if (!input.success) return refused(input.error)
    const { bytes, mime, durationMs, device } = input.data
    return account.authed('/api/public/admission/voice', () => null, { method: 'POST', body: bytes, headers: { 'Content-Type': mime, 'x-duration-ms': String(durationMs), 'x-device': device.replace(/[^\x20-\x7e]/g, '').slice(0, 120) } })
  })
  ipcMain.handle(IPC.reportSend, (_event, raw: unknown) => {
    const input = reportInput.safeParse(raw)
    if (!input.success) return refused(input.error)
    return account.authed('/api/launcher/report', () => null, json(input.data))
  })
}
