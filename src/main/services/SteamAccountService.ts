import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { SteamAccount } from '../../shared/contracts'

// Compte Steam connecte sur ce PC : JOUER exige que Steam soit ouvert (source 'active').
// 1. HKCU\Software\Valve\Steam\ActiveProcess\ActiveUser = id de compte 32 bits (0 si Steam est ferme)
// 2. sinon <SteamPath>/config/loginusers.vdf : l'utilisateur marque MostRecent "1"

const STEAM_ID64_BASE = 76561197960265728n
const steamId64Schema = z.string().regex(/^7656119\d{10}$/)

export function accountIdToSteamId64(accountId: number | string): string | null {
  const id = typeof accountId === 'number' ? accountId : Number(accountId)
  if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff) return null
  return (STEAM_ID64_BASE + BigInt(id)).toString()
}

// Sortie de `reg query ... /v ActiveUser` : "ActiveUser    REG_DWORD    0x1a2b3c4d"
export function parseActiveUser(output: string): number | null {
  const match = /ActiveUser\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(output)
  if (!match?.[1]) return null
  const id = parseInt(match[1], 16)
  return id > 0 ? id : null
}

export function parseSteamPath(output: string): string | null {
  const match = /SteamPath\s+REG_SZ\s+(.+)/.exec(output)
  return match?.[1] ? path.normalize(match[1].trim()) : null
}

// loginusers.vdf : "users" { "7656119..." { "AccountName" "..." "MostRecent" "1" ... } ... }
export function parseLoginUsers(vdf: string): string | null {
  let fallback: string | null = null
  for (const match of vdf.matchAll(/"(\d{17})"\s*\{([^{}]*)\}/g)) {
    const [, steamId, body] = match
    if (!steamId || !steamId64Schema.safeParse(steamId).success) continue
    if (/"MostRecent"\s+"1"/i.test(body ?? '')) return steamId
    fallback ??= steamId
  }
  // Un seul compte enregistre : c'est lui, meme sans MostRecent
  return [...vdf.matchAll(/"(\d{17})"\s*\{/g)].length === 1 ? fallback : null
}

function reg(key: string, value: string): string {
  try { return execFileSync('reg', ['query', key, '/v', value], { encoding: 'utf8', windowsHide: true, timeout: 3_000 }) } catch { return '' }
}

export function detectSteamAccount(): SteamAccount {
  if (process.platform !== 'win32') return null
  const active = parseActiveUser(reg('HKCU\\Software\\Valve\\Steam\\ActiveProcess', 'ActiveUser'))
  const activeId = active ? accountIdToSteamId64(active) : null
  if (activeId) return { steamId: activeId, source: 'active' }
  const steamPath = parseSteamPath(reg('HKCU\\Software\\Valve\\Steam', 'SteamPath'))
  if (!steamPath) return null
  try {
    const recent = parseLoginUsers(readFileSync(path.join(steamPath, 'config', 'loginusers.vdf'), 'utf8'))
    return recent ? { steamId: recent, source: 'recent' } : null
  } catch { return null }
}
