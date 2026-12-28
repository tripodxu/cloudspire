import * as fs from 'node:fs/promises'

// A reader can briefly block replacement on Windows. Retry the atomic
// rename only, keeping the previous receipt or run log intact until commit.
export async function replaceScheduledTaskFile(temporary: string, target: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(temporary, target)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (process.platform !== 'win32' || attempt >= 3 || (code !== 'EPERM' && code !== 'EBUSY')) throw error
      await Bun.sleep(10 * 2 ** attempt)
    }
  }
}
