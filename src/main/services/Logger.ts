import { app } from 'electron'
import { appendFile, mkdir } from 'node:fs/promises'
import path from 'node:path'

export class Logger {
  private get file(): string { return path.join(app.getPath('userData'), 'logs', 'launcher.log') }

  async write(level: 'debug' | 'info' | 'warning' | 'error', message: string): Promise<void> {
    const safe = message.replace(/(token|secret|password)=\S+/gi, '$1=[REDACTED]')
    await mkdir(path.dirname(this.file), { recursive: true })
    await appendFile(this.file, `${new Date().toISOString()} [${level.toUpperCase()}] ${safe}\n`, 'utf8')
  }

  getPath(): string { return this.file }
}
