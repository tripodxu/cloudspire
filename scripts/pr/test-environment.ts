import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const SAFE_INHERITED_ENV_NAMES = new Set([
  'CI',
  'COMSPEC',
  'GITHUB_ACTIONS',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'NUMBER_OF_PROCESSORS',
  'OS',
  'PATH',
  'PATHEXT',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER',
  'RUNNER_ARCH',
  'RUNNER_OS',
  'SHELL',
  'SYSTEMROOT',
  'TEMP',
  'TERM',
  'TMP',
  'TMPDIR',
  'TZ',
  'USERPROFILE',
  'WINDIR',
])

export function createOfflineTestEnvironment(
  overrides: Record<string, string>,
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const environment: Record<string, string> = {}
  for (const safeName of SAFE_INHERITED_ENV_NAMES) {
    const entry = Object.entries(source).find(([name]) => name.toUpperCase() === safeName)
    if (entry?.[1] !== undefined) {
      environment[safeName] = entry[1]
    }
  }

  return {
    ...environment,
    ...overrides,
  }
}

export function createSandboxedTestEnvironment(
  sandboxHome: string,
  overrides: Record<string, string> = {},
  source: NodeJS.ProcessEnv = process.env,
) {
  const configHome = join(sandboxHome, '.config')
  const dataHome = join(sandboxHome, '.local', 'share')
  const cacheHome = join(sandboxHome, '.cache')
  const stateHome = join(sandboxHome, '.local', 'state')
  const tempHome = join(sandboxHome, 'tmp')
  for (const directory of [configHome, dataHome, cacheHome, stateHome, tempHome]) {
    mkdirSync(directory, { recursive: true })
  }

  return createOfflineTestEnvironment({
    HOME: sandboxHome,
    // 允许进程内服务端用例确认 Bun 启动时缓存的 homedir 也在沙箱中。
    CLOUDSPIRE_TEST_HOME: sandboxHome,
    USERPROFILE: sandboxHome,
    APPDATA: configHome,
    LOCALAPPDATA: join(sandboxHome, '.local'),
    XDG_CONFIG_HOME: configHome,
    XDG_DATA_HOME: dataHome,
    XDG_CACHE_HOME: cacheHome,
    XDG_STATE_HOME: stateHome,
    CODEX_HOME: join(sandboxHome, '.codex'),
    GH_CONFIG_DIR: join(configHome, 'gh'),
    CLAUDE_CONFIG_DIR: join(sandboxHome, '.claude'),
    TEMP: tempHome,
    TMP: tempHome,
    TMPDIR: tempHome,
    BUN_OPTIONS: '--no-env-file',
    CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV: '1',
    NODE_ENV: 'test',
    ...overrides,
  }, source)
}

// Native Windows tests and Edge can both create a protected compatibility
// junction in the temporary profile. Never traverse a linked parent or
// recursively remove the link target.
export function detachBrowserCacheJunction(home: string) {
  let parent = home
  for (const part of ['AppData', 'Local', 'Microsoft', 'Windows', 'INetCache', 'Content.IE5']) {
    if (!lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) return
    parent = join(parent, part)
  }
  if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(parent)
}

function openDirectoryTree(directory: string) {
  const stat = lstatSync(directory)
  if (!stat.isDirectory()) return
  if ((stat.mode & 0o700) !== 0o700) chmodSync(directory, stat.mode | 0o700)
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) openDirectoryTree(join(directory, entry.name))
  }
}

/**
 * Remove a lane's sandbox HOME without letting a test's leftovers turn a finished,
 * passing run red. A read-only directory left under the sandboxed TMPDIR blocks a
 * plain recursive rm on POSIX, so open the tree up (never following links) and
 * retry; anything still in the way (macOS runners have reported EROFS) becomes a
 * warning. The sandbox lives under the OS temp dir, so nothing user-owned leaks.
 */
export function removeTestSandbox(directory: string, label: string, warn: (message: string) => void = console.warn) {
  let checkCacheJunction = false
  try {
    rmSync(directory, { recursive: true, force: true })
    return
  } catch (error) {
    checkCacheJunction = process.platform === 'win32' && (error as NodeJS.ErrnoException)?.code === 'EPERM'
  }
  try {
    if (checkCacheJunction) detachBrowserCacheJunction(directory)
    openDirectoryTree(directory)
    rmSync(directory, { recursive: true, force: true })
  } catch (error) {
    const prefix = process.env.GITHUB_ACTIONS === 'true' ? '::warning::' : ''
    warn(`${prefix}${label}: could not remove test sandbox ${directory}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
