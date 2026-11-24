import { app, safeStorage } from 'electron'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { TokenRecord, TokenStore } from './AccountService'

// Jeton du launcher chiffre par Windows (safeStorage / DPAPI) dans %APPDATA%/vinheim-launcher.
// Sans chiffrement disponible, rien n'est ecrit en clair : le jeton reste en memoire jusqu'a la fermeture.
export class SecureStorageService implements TokenStore {
  constructor(private readonly fileName = 'account-token.bin') {}

  private get filePath(): string { return path.join(app.getPath('userData'), this.fileName) }

  async save(record: TokenRecord): Promise<boolean> {
    if (!safeStorage.isEncryptionAvailable()) { await this.clear(); return false }
    await writeFile(this.filePath, safeStorage.encryptString(JSON.stringify(record)))
    return true
  }

  async read(): Promise<TokenRecord | null> {
    try {
      if (!safeStorage.isEncryptionAvailable()) return null
      const raw = JSON.parse(safeStorage.decryptString(await readFile(this.filePath))) as Partial<TokenRecord>
      return typeof raw.token === 'string' && typeof raw.linkedAt === 'number' ? { token: raw.token, linkedAt: raw.linkedAt } : null
    } catch { return null }
  }

  async clear(): Promise<void> { await unlink(this.filePath).catch(() => undefined) }
}
