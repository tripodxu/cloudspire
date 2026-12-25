import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { ApiError } from '../middleware/errorHandler.js'
import { normalizeJsonObject, readRecoverableJsonFile } from './recoverableJsonFile.js'
import { ensurePersistentStorageUpgraded } from './persistentStorageMigrations.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'

type CachedManagedSettings = {
  mtimeMs: number
  ctimeMs: number
  size: number
  ino: number
  value: Record<string, unknown>
}

export class ManagedSettingsService {
  private static writeLocks = new Map<string, Promise<void>>()
  private static readCache = new Map<string, CachedManagedSettings>()

  static clearReadCache(): void {
    this.readCache.clear()
  }

  static async drainForMigration(): Promise<void> {
    await Promise.all([...this.writeLocks.values()])
  }

  private getConfigDir(): string {
    return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  }

  private getSettingsPath(): string {
    return path.join(this.getConfigDir(), 'cloudspire', 'settings.json')
  }

  private async withWriteLock<T>(
    filePath: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const previousWrite = ManagedSettingsService.writeLocks.get(filePath) ?? Promise.resolve()
    const nextWrite = previousWrite.catch(() => {}).then(task)
    const trackedWrite = nextWrite.then(() => {}, () => {})

    ManagedSettingsService.writeLocks.set(filePath, trackedWrite)

    try {
      return await nextWrite
    } finally {
      if (ManagedSettingsService.writeLocks.get(filePath) === trackedWrite) {
        ManagedSettingsService.writeLocks.delete(filePath)
      }
    }
  }

  private async writeSettings(settings: Record<string, unknown>): Promise<void> {
    const filePath = this.getSettingsPath()
    const dir = path.dirname(filePath)
    const contents = JSON.stringify(settings, null, 2) + '\n'
    const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}`

    await fs.mkdir(dir, { recursive: true })

    try {
      await fs.writeFile(tmpFile, contents, 'utf-8')
      await fs.rename(tmpFile, filePath)
      ManagedSettingsService.readCache.delete(filePath)
      resetSettingsCache()
    } catch (error) {
      await fs.unlink(tmpFile).catch(() => {})
      throw ApiError.internal(`Failed to write settings.json: ${error}`)
    }
  }

  async readSettings(): Promise<Record<string, unknown>> {
    await ensurePersistentStorageUpgraded()
    const filePath = this.getSettingsPath()
    let fileStat: Omit<CachedManagedSettings, 'value'> | null = null
    try {
      const s = await fs.stat(filePath)
      fileStat = { mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, size: s.size, ino: s.ino }
      const cached = ManagedSettingsService.readCache.get(filePath)
      if (
        cached &&
        cached.mtimeMs === s.mtimeMs &&
        cached.ctimeMs === s.ctimeMs &&
        cached.size === s.size &&
        cached.ino === s.ino
      ) {
        return structuredClone(cached.value)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        ManagedSettingsService.readCache.delete(filePath)
      }
    }

    const loaded = await readRecoverableJsonFile({
      filePath,
      label: 'cloudspire managed settings',
      defaultValue: {},
      normalize: normalizeJsonObject,
    })
    if (fileStat) {
      ManagedSettingsService.readCache.set(filePath, {
        ...fileStat,
        value: structuredClone(loaded),
      })
    }
    return loaded
  }

  async updateSettings<T>(
    updater: (current: Record<string, unknown>) => Promise<{
      settings: Record<string, unknown>
      result: T
    }> | {
      settings: Record<string, unknown>
      result: T
    },
  ): Promise<T> {
    const filePath = this.getSettingsPath()
    return this.withWriteLock(filePath, async () => {
      const current = await this.readSettings()
      const { settings, result } = await updater(current)
      await this.writeSettings(settings)
      return result
    })
  }
}
