import { describe, expect, it } from 'vitest'
import { accountFromMe, meSchema, staffPermissions, staffRoles, whitelistView } from '../src/shared/account'
import type { AccountState } from '../src/shared/contracts'

// Regles partagees du compte (lecture de /me du panel). Le mini launcher n'a plus de compte ni de candidature :
// les tests de AccountService et du client IPC sont partis avec ce code (branche mini-launcher).

const me = (over: Record<string, unknown> = {}) => ({
  user: { id: '123', name: 'Ragnar', avatar: 'https://cdn.discordapp.com/a.png' },
  steamId: '76561198000000000',
  application: { id: 'app1', status: 'under_review', updatedAt: '2026-10-19T10:00:00.000Z', reviewerNote: null },
  whitelisted: false,
  whitelistEnabled: { dev: false, main: true },
  ban: null,
  staffLevel: 0,
  applyUrl: null,
  ...over
})

describe('correspondance /me -> types du launcher', () => {
  it('niveaux du panel -> roles et permissions', () => {
    expect(staffRoles(0)).toEqual(['player'])
    expect(staffRoles(10)).toEqual(['helper'])
    expect(staffRoles(20)).toEqual(['helper'])
    expect(staffRoles(30)).toEqual(['moderator'])
    expect(staffRoles(50)).toEqual(['administrator'])
    expect(staffPermissions(0, false)).toEqual(['launcher.use'])
    expect(staffPermissions(10, false)).toContain('admin.view')
    expect(staffPermissions(30, false)).toContain('admin.whitelist')
    expect(staffPermissions(30, false)).not.toContain('admin.server')
    expect(staffPermissions(40, true)).not.toContain('launcher.use')
  })

  it('ban actif garde, ban expire ignore', () => {
    const active = accountFromMe(meSchema.parse(me({ ban: { reason: 'Triche', expiresAt: null } })), 0)
    expect(active.ban?.reason).toBe('Triche')
    expect(active.session?.permissions).not.toContain('launcher.use')
    const expired = accountFromMe(meSchema.parse(me({ ban: { reason: 'Vieux', expiresAt: '2000-01-01T00:00:00.000Z' } })), 0)
    expect(expired.ban).toBeNull()
  })

  it('tolere un /me incomplet', () => {
    const parsed = meSchema.parse({ user: { id: '1', name: 'A', avatar: null }, application: { id: 'x', status: 'inconnu' } })
    expect(parsed.application).toBeNull()
    expect(parsed.whitelistEnabled).toEqual({ dev: false, main: true })
  })

  it('statuts de candidature -> page Whitelist', () => {
    const base = accountFromMe(meSchema.parse(me()), 0)
    const view = (over: Partial<AccountState>) => whitelistView({ ...base, ...over })
    expect(whitelistView(null).action).toBe('none')
    expect(view({ status: 'signed-out', session: null }).action).toBe('login')
    expect(view({ whitelist: null }).action).toBe('apply')
    expect(view({ whitelist: null, whitelistEnabled: { dev: false, main: false } }).chip).toBe('Whitelist ouverte')
    for (const status of ['draft', 'submitted', 'under_review', 'accepted', 'rejected', 'changes_requested'] as const) {
      expect(view({ whitelist: { ...base.whitelist!, status } }).chip).toBeTruthy()
    }
    expect(view({ whitelist: { ...base.whitelist!, status: 'changes_requested' } }).action).toBe('edit')
    expect(view({ whitelist: null, whitelisted: true }).tone).toBe('ok')
  })
})
