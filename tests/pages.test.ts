import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AdmissionState, MapState, Profile, ProfileState } from '../src/shared/contracts'
import { admissionSchema, BUNDLED_CONTENT, currentStep, endsIn, isMapInstalled, isPatch, levelVerdict, loreBeats, mapAllowed, parseBody, parsePatch, PAY_LINK_MS, payPhase, payReplySchema, playerGate, playtime, reportInput, searchRules, shopSchema, spaceSchema, voiceInput, wlSteps } from '../src/shared/pages'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

const linked = (over: Partial<Profile> = {}): ProfileState => ({ status: 'linked', profile: { name: 'Bjorn', avatar: null, whitelisted: false, whitelistOff: false, staff: false, steamLinked: true, application: null, character: null, ...over } })
const q = (id: string, section: string, required = true): AdmissionState['questions'][number] => ({ id, section, label: id, type: 'long', options: [], required })
const wl = (over: Partial<AdmissionState> = {}): AdmissionState => ({
  gate: 'form', inDiscord: true, steamLinked: true, name: 'Bjorn', invite: '', intro: '', application: null,
  questions: [q('histoire', 'background'), q('pourquoi', 'motivations'), q('age', 'inconnue', false)],
  quiz: { state: 'none', score: null, total: null, retryAt: null, count: 10, seconds: 15, pass: 8 },
  voice: { enabled: true, sentence: 'Le vent tourne.', maxSeconds: 20, has: false, durationMs: 0 }, ...over
})

describe('acces du joueur', () => {
  it('whitelist, serveur ouvert : jeu ouvert ; un staff candidate comme les autres', () => {
    for (const over of [{ whitelisted: true }, { whitelistOff: true }, { application: 'accepted' }]) expect(playerGate(linked(over), false)).toBe('open')
  })
  it('chaque etat du dossier', () => {
    expect(['draft', 'changes_requested', 'rejected', null].map(application => playerGate(linked({ application }), true))).toEqual(['apply', 'apply', 'apply', 'apply'])
    expect(['submitted', 'under_review', 'written_ok'].map(application => playerGate(linked({ application }), true))).toEqual(['wait', 'wait', 'oral'])
  })
  it('un staff non whiteliste candidate, et l’etat de la candidature passe avant un profil en retard', () => {
    expect(playerGate(linked({ staff: true }), true)).toBe('apply')
    expect(playerGate(linked(), true, { gate: 'whitelisted', application: null })).toBe('open')
    expect(playerGate(linked({ application: 'draft' }), true, { gate: 'status', application: { status: 'written_ok', answers: {}, reviewerNote: null, updatedAt: '' } })).toBe('oral')
    expect(playerGate(linked({ application: 'draft' }), true, { gate: 'form', application: null })).toBe('apply')
  })
  it('compte pas lie : un joueur qui a la carte joue comme avant, un nouveau venu candidate, site coupe = pas de blocage', () => {
    expect(playerGate({ status: 'none' }, true)).toBe('open')
    expect(playerGate({ status: 'none' }, false)).toBe('login')
    expect(playerGate({ status: 'linking' }, false)).toBe('login')
    expect(playerGate({ status: 'none', offline: true }, false)).toBe('open')
  })
  it('la carte attend l’ecrit, sauf si elle est deja la', () => {
    expect(mapAllowed(linked(), false)).toBe(false)
    expect(mapAllowed(linked({ application: 'submitted' }), false)).toBe(false)
    expect(mapAllowed(linked({ application: 'written_ok' }), false)).toBe(false)
    expect(mapAllowed(linked({ whitelisted: true }), false)).toBe(true)
    expect(mapAllowed(linked(), true)).toBe(true)
    expect(isMapInstalled({ status: 'missing', installed: null } as MapState)).toBe(false)
    expect(isMapInstalled({ status: 'missing', installed: 'v3' } as MapState)).toBe(true)
    expect(isMapInstalled({ status: 'checking' })).toBe(true)
  })
})

describe('candidature', () => {
  it('etapes : une par partie du dossier, section inconnue dans Autres', () => {
    expect(wlSteps(wl()).map(s => s.label)).toEqual(['Connexion', 'QCM', 'Test micro', 'Background', 'Motivations', 'Autres', 'Envoi'])
    expect(wlSteps(wl({ quiz: { ...wl().quiz, state: 'off' }, voice: { ...wl().voice, enabled: false } })).map(s => s.key)).toEqual(['connect', 'background', 'motivations', 'autre', 'send'])
  })
  it('reprend a la premiere etape a faire', () => {
    const passed = { quiz: { ...wl().quiz, state: 'passed' as const }, voice: { ...wl().voice, has: true } }
    expect(currentStep(wl({ gate: 'connect' }))).toBe(0)
    expect(currentStep(wl())).toBe(1)
    expect(currentStep(wl({ quiz: passed.quiz }))).toBe(2)
    expect(currentStep(wl(passed), { histoire: '  ' })).toBe(3)
    expect(currentStep(wl(passed), { histoire: 'x' })).toBe(4)
    expect(currentStep(wl(passed), { histoire: 'x', pourquoi: 'y' })).toBe(6)
  })
  it('avis sur le micro', () => {
    expect([levelVerdict(0.01, 0, 0.5), levelVerdict(0.05, 0, 0.5), levelVerdict(0.9, 0.1, 0.5), levelVerdict(0.5, 0, 0.5)]).toEqual(['silence', 'faible', 'sature', 'bon'])
  })
  it('refuse un enregistrement vide, trop lourd ou d’un autre type', () => {
    const take = { bytes: new ArrayBuffer(5000), mime: 'audio/webm;codecs=opus', durationMs: 9000, device: 'Micro' }
    expect(voiceInput.safeParse(take).success).toBe(true)
    expect(voiceInput.safeParse({ ...take, bytes: new ArrayBuffer(0) }).success).toBe(false)
    expect(voiceInput.safeParse({ ...take, bytes: new ArrayBuffer(1_500_001) }).success).toBe(false)
    expect(voiceInput.safeParse({ ...take, mime: 'text/html' }).success).toBe(false)
    expect(reportInput.safeParse({ text: ' ok ', category: 'bug' }).success).toBe(false)
  })
  it('lit la reponse du site et n’accepte qu’un lien https pour le salon', () => {
    const { gate, quiz } = admissionSchema.parse({ authenticated: true, ...wl(), staff: false, linkedSteam: '765', history: [] })
    expect([gate, quiz.count]).toEqual(['form', 10])
    const space = { steamLinked: true, player: null, sessionCount: 0, sessions: [], clan: null, whitelist: { whitelisted: false, status: 'written_ok', label: 'Écrit validé' }, purchases: [], oral: { when: 'Ce soir', note: '', at: '' }, waitingRoomUrl: 'javascript:alert(1)' }
    expect(spaceSchema.parse(space)).toMatchObject({ oral: { when: 'Ce soir' }, waitingRoomUrl: null })
  })
})

describe('textes', () => {
  it('reglement et lore livres avec le launcher', () => {
    expect(BUNDLED_CONTENT.rules.length).toBe(8)
    expect(BUNDLED_CONTENT.lore.length).toBe(8)
  })
  it('recherche sans accents, tous les mots', () => {
    expect(searchRules(BUNDLED_CONTENT, 'METAGAMING').length).toBeGreaterThan(0)
    expect(searchRules(BUNDLED_CONTENT, 'piller').some(r => /pillage/i.test(r.chapter + r.title + r.text))).toBe(true)
    expect(searchRules(BUNDLED_CONTENT, 'metagaming zzzz')).toEqual([])
    expect(searchRules(BUNDLED_CONTENT, ' ')).toEqual([])
  })
  it('patch notes : etiquette et rubriques', () => {
    expect([isPatch({ tag: 'Patch Notes' }), isPatch({ tag: 'patch' }), isPatch({ tag: 'Mise à jour' }), isPatch({})]).toEqual([true, true, false, false])
    expect(parsePatch('## Nouveautés :\n- Flèches de feu\n• Codex\n\nCorrigé\n- Le blanc des yeux')).toEqual([{ title: 'Nouveau', items: ['Flèches de feu', 'Codex'] }, { title: 'Corrigé', items: ['Le blanc des yeux'] }])
    expect(parsePatch('Une ligne libre')).toEqual([{ title: 'Changements', items: ['Une ligne libre'] }])
  })
  it('corps d’une actu, durees', () => {
    expect(parseBody('Bonjour\n- un\n- deux\nFin')).toEqual([{ t: 'p', text: 'Bonjour' }, { t: 'ul', items: ['un', 'deux'] }, { t: 'p', text: 'Fin' }])
    const now = new Date('2026-12-29T12:00:00Z')
    expect([endsIn('2027-01-01T12:00:00Z', now), endsIn('2026-12-29T14:00:00Z', now), endsIn('2026-12-01T00:00:00Z', now)]).toEqual(['Finit dans 3 jours', 'Finit dans 2 h', 'Terminé'])
    expect([playtime(151200), playtime(11520), playtime(1500)]).toEqual(['42 h', '3 h 12', '25 min'])
  })
  it('site, puis copie du disque, puis copie livree', async () => {
    const { contentReader } = await import('../src/main/pages')
    const cacheFile = path.join(await mkdtemp(path.join(tmpdir(), 'vinheim-')), 'textes.json')
    const live = { ...BUNDLED_CONTENT, rulesUpdated: '2027-01-05' }
    const down = (async () => { throw new Error('coupe') }) as unknown as typeof fetch
    const deps = { panelUrl: 'https://site.test', cacheFile, log: () => undefined }
    expect((await contentReader({ ...deps, http: down })()).rulesUpdated).toBe(BUNDLED_CONTENT.rulesUpdated)
    expect((await contentReader({ ...deps, http: (async () => Response.json(live)) as unknown as typeof fetch })()).rulesUpdated).toBe('2027-01-05')
    expect((await contentReader({ ...deps, http: down })()).rulesUpdated).toBe('2027-01-05')
  })
})

describe('boutique', () => {
  it('lien de paiement : seul un jeton du site passe', () => {
    expect(payReplySchema.parse({ url: 'https://vinheim.fr/paiement/abcDEF2345', paid: 2 })).toEqual({ url: 'abcDEF2345', paid: 2 })
    for (const url of ['https://vinheim.fr/paiement/../x', 'javascript:alert(1)', 'https://vinheim.fr/paiement/merci?x=/', '']) expect(payReplySchema.safeParse({ url, paid: 0 }).success).toBe(false)
  })
  it('achat arrive, en attente ou lien expire', () => {
    expect(payPhase(1, 1, 0, 60_000)).toBe('wait')
    expect(payPhase(1, 2, 0, 60_000)).toBe('done')
    expect(payPhase(1, 1, 0, PAY_LINK_MS + 1)).toBe('expired')
    expect(payPhase(1, 2, 0, PAY_LINK_MS + 1)).toBe('done')
  })
  it('reponse du site toleree, images https seulement', () => {
    const shop = shopSchema.parse({ visible: true, amber: [{ id: '900000001', amount: 500, price: '4,99 €', image: 'http://x/y.png' }], subs: 'casse' })
    expect(shop).toMatchObject({ visible: true, open: false, subs: [], sub: null, paid: 0 })
    expect(shop.amber[0]?.image).toBeNull()
  })
})

describe('lore : une idee a la fois', () => {
  it('garde tout le texte, sans pas trop long', () => {
    for (const chapter of BUNDLED_CONTENT.lore) {
      const beats = loreBeats(chapter)
      const all = beats.map(b => [b.title, b.text, b.title ? b.quote : ''].join(' ')).join(' ').replace(/\s+/g, ' ')
      for (const b of chapter.blocks) for (const word of b.text.split(/\s+/)) expect(all).toContain(word)
      expect(beats.every(b => b.text && b.text.length <= 340)).toBe(true)
    }
  })
})
