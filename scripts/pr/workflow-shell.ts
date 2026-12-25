import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'

// Windows' system32/bash.exe is the WSL launcher. Run the actual workflow
// with the shell from Git for Windows and keep its fixture paths on this host.
function resolveBash() {
  if (process.platform === 'win32') {
    const git = Bun.which('git')
    if (git) {
      const bash = join(dirname(git), '..', 'bin', 'bash.exe')
      if (existsSync(bash)) return bash
    }
  }
  return 'bash'
}

export const workflowBash = resolveBash()

export function workflowPath(fixtureBin?: string) {
  const commands = workflowBash === 'bash' ? null : join(dirname(workflowBash), '..', 'usr', 'bin')
  return [fixtureBin, commands, process.env.PATH].filter(Boolean).join(delimiter)
}
