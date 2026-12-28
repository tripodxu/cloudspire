import { existsSync } from 'node:fs'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { createOfflineTestEnvironment, createSandboxedTestEnvironment } from '../../scripts/pr/test-environment'

// Use Git's MSYS shell directly. The Windows system bash.exe starts WSL,
// which cannot use the same fixture paths or command search path.
function fixtureBash() {
  if (process.platform !== 'win32') return '/bin/bash'
  const searchPath = createOfflineTestEnvironment({}).PATH ?? ''
  for (const dir of searchPath.split(path.delimiter)) {
    if (!path.isAbsolute(dir) || !existsSync(path.join(dir, 'git.exe'))) continue
    for (const parent of ['..', '../..']) {
      const bash = path.join(dir, parent, 'usr', 'bin', 'bash.exe')
      if (existsSync(bash)) return bash
    }
  }
  throw new Error('The macOS script fixtures require Git for Windows on PATH')
}

export function shellPath(filename: string) {
  if (process.platform !== 'win32') return filename
  return filename.replaceAll('\\', '/').replace(/^([a-z]):\//i, (_, drive: string) => '/' + drive.toLowerCase() + '/')
}

export async function copyFixtureScript(source: string, destination: string) {
  if (process.platform !== 'win32') return copyFile(source, destination)
  await writeFile(destination, (await readFile(source, 'utf8')).replaceAll('\r\n', '\n'))
}

export async function macosFixtureShell(root: string, fakeBin: string, commands: string[]) {
  const bash = fixtureBash()
  // Read the fakes through Bash, preserving their child-process exit status
  // even on filesystems where freshly written scripts are not executable.
  const shellEnvironment = path.join(root, 'fake-command-env.sh')
  await writeFile(shellEnvironment, commands
    .map(command => `${command}() { /bin/bash "\${TEST_FAKE_BIN_DIR}/${command}" "$@"; }`)
    .join('\n'), 'utf8')

  const windows = process.platform === 'win32'
  const env = createSandboxedTestEnvironment(root, {
    PATH: [fakeBin, windows ? path.dirname(bash) : process.env.PATH ?? ''].join(path.delimiter),
    HOME: shellPath(root),
    TMPDIR: shellPath(path.join(root, 'tmp')),
    BASH_ENV: shellPath(shellEnvironment),
    TEST_FAKE_BIN_DIR: shellPath(fakeBin),
  })
  return { bash, env }
}
