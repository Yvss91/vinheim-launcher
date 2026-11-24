import { describe, expect, it } from 'vitest'
import { accountIdToSteamId64, parseActiveUser, parseLoginUsers, parseSteamPath } from '../src/main/services/SteamAccountService'

describe('compte Steam du PC', () => {
  it('id de compte 32 bits -> SteamID64', () => {
    expect(accountIdToSteamId64(22202)).toBe('76561197960287930')
    expect(accountIdToSteamId64('1')).toBe('76561197960265729')
    expect(accountIdToSteamId64(0xffffffff)).toBe('76561202255233023')
    expect(accountIdToSteamId64(0)).toBeNull()
    expect(accountIdToSteamId64(-5)).toBeNull()
    expect(accountIdToSteamId64('abc')).toBeNull()
  })

  it('lit ActiveUser dans la sortie de reg query (0 = Steam ferme)', () => {
    expect(parseActiveUser('\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\\ActiveProcess\r\n    ActiveUser    REG_DWORD    0x56ba\r\n')).toBe(22202)
    expect(parseActiveUser('    ActiveUser    REG_DWORD    0x0\r\n')).toBeNull()
    expect(parseActiveUser('')).toBeNull()
  })

  it('lit SteamPath', () => {
    expect(parseSteamPath('    SteamPath    REG_SZ    c:/program files (x86)/steam\r\n')).toMatch(/steam$/)
    expect(parseSteamPath('')).toBeNull()
  })

  it('loginusers.vdf : utilisateur MostRecent', () => {
    const vdf = `"users"
{
	"76561197960287930"
	{
		"AccountName"		"eivar"
		"MostRecent"		"0"
	}
	"76561198000000001"
	{
		"AccountName"		"ragnar"
		"PersonaName"		"Ragnar"
		"MostRecent"		"1"
	}
}`
    expect(parseLoginUsers(vdf)).toBe('76561198000000001')
  })

  it('loginusers.vdf : un seul compte sans MostRecent, ou rien de sur', () => {
    expect(parseLoginUsers('"users"\n{\n\t"76561197960287930"\n\t{\n\t\t"AccountName"\t\t"eivar"\n\t}\n}')).toBe('76561197960287930')
    expect(parseLoginUsers('"users"\n{\n\t"76561197960287930"\n\t{\n\t}\n\t"76561198000000001"\n\t{\n\t}\n}')).toBeNull()
    expect(parseLoginUsers('')).toBeNull()
  })
})
