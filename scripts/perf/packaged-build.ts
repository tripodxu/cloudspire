import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

export type PackagedBuild = {
  commit: string
  packageSha256?: string
  runtimeSha256: string
}

// Electron's executable can be identical across releases. Include resources,
// sidecars and the relative file names of the entire extracted distribution.
export function measureBuild(exe: string, commit: string, installer?: string): PackagedBuild {
  if (!existsSync(exe)) throw new Error('Missing executable: ' + exe)
  const root = dirname(exe)
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort()
  const digest = createHash('sha256')
  const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
  for (const file of files) digest.update(JSON.stringify([file, hash(join(root, file))]) + '\n')
  return {
    commit,
    ...(installer ? { packageSha256: hash(installer) } : {}),
    runtimeSha256: digest.digest('hex'),
  }
}

export function benchmarkServerCommand(port: number, exe?: string) {
  const args = ['--host', '127.0.0.1', '--port', String(port)]
  if (!exe) return ['bun', 'run', 'src/server/index.ts', ...args]
  const app = join(dirname(exe), 'resources', 'app.asar.unpacked')
  const sidecar = join(app, 'src-tauri', 'binaries', 'claude-sidecar-x86_64-pc-windows-msvc.exe')
  if (!existsSync(sidecar)) throw new Error('Missing Windows x64 sidecar: ' + sidecar)
  return [sidecar, 'server', '--app-root', app, ...args]
}
