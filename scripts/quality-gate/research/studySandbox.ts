import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { removeTestSandbox } from '../../pr/test-environment'

const transient = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'])

export function createStudySandbox() {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'cloudspire-study-'))
  const original = lstatSync(home, { bigint: true })
  function stillOwned() {
    const current = lstatSync(home, { bigint: true, throwIfNoEntry: false })
    if (!current) return false
    if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino ||
        current.birthtimeNs !== original.birthtimeNs || relative(home, realpathSync(home))) {
      throw Error('Study sandbox changed')
    }
    return true
  }

  async function cleanup(warn: (message: string) => void = console.warn, pause = (ms: number) => Bun.sleep(ms)) {
    // The CLI has exited, but Windows can still hold its MCP child's cwd.
    // Recheck ownership after every wait, even if rm already removed some files.
    try {
      for (const delay of [100, 200, 400, 800, 1600]) {
        try {
          if (!stillOwned()) return
          rmSync(home, { recursive: true, force: true })
          return
        } catch (error) {
          if (!transient.has((error as NodeJS.ErrnoException)?.code ?? '')) break
          await pause(delay)
        }
      }
      // Preserve the shared read-only tree and cache junction repair, and its final warning.
      if (stillOwned()) removeTestSandbox(home, 'study-session', warn)
    } catch {
      warn(`study-session: skipped cleanup, sandbox changed or could not be verified: ${home}`)
    }
  }
  return { home, cleanup }
}
