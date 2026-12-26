import { strict as assert } from 'node:assert'
import { lstat, readFile, realpath, symlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

function lacksSymlinkPrivilege(error: unknown): boolean {
  return process.platform === 'win32' && (error as NodeJS.ErrnoException)?.code === 'EPERM'
}

/** Prefer symlinks and require a verifiable directory alias on Windows. */
export async function linkFixtureDirectory(target: string, alias: string): Promise<void> {
  try {
    await symlink(target, alias, 'dir')
  } catch (error) {
    if (!lacksSymlinkPrivilege(error)) throw error
    await symlink(target, alias, 'junction')
  }
  assert.ok((await lstat(alias)).isSymbolicLink())
  assert.equal(await realpath(alias), await realpath(target))
}

/** For realpath-based file matching only. Never substitute a parent
 * junction in a test of how an operation handles a symlink at the file itself. */
export async function linkReadableFileFixture(target: string, alias: string): Promise<string> {
  let file = alias
  try {
    await symlink(target, alias, 'file')
  } catch (error) {
    if (!lacksSymlinkPrivilege(error)) throw error
    const parent = alias + '.parent'
    await linkFixtureDirectory(dirname(target), parent)
    file = join(parent, basename(target))
  }
  assert.notEqual(file, target)
  assert.equal(await realpath(file), await realpath(target))
  assert.deepEqual(await readFile(file), await readFile(target))
  return file
}
