import { execFile, spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { areStorageWritesFrozen } from './storageMaintenance'
import {
  constants as fsConstants,
  closeSync,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  promises as fsPromises,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { isBrowserSafePort } from '../../src/lib/browserSafePort'
import { formatSidecarStartupTimeout } from '../../src/lib/sidecarStartupError'
import { redactDiagnosticText } from '../../../src/server/services/diagnosticRedaction'

export const SERVER_BIND_HOST = '0.0.0.0'
export const SERVER_CONTROL_HOST = '127.0.0.1'
export const SERVER_STARTUP_TIMEOUT_MS = 30_000
export const SERVER_STARTUP_LOG_LIMIT = 80
export const HOST_DIAGNOSTICS_LINE_LIMIT = 80
export const HOST_DIAGNOSTICS_BYTE_LIMIT = 256 * 1024
export const ELECTRON_DIAGNOSTICS_FILE_ENV = 'CLOUDSPIRE_ELECTRON_DIAGNOSTICS_FILE'
export const RIPGREP_PATH_ENV = 'CLOUDSPIRE_RIPGREP_PATH'
const HOST_DIAGNOSTICS_LINE_BYTE_LIMIT = 4096
const HOST_DIAGNOSTICS_FLUSH_DELAY_MS = 500
// Shared with the Tauri shell (src-tauri/src/lib.rs) so both desktop builds
// reuse the same sticky port across restarts (issue #767).
export const SERVER_STATE_FILE = 'desktop-server-state.json'
// Mirrors the server-side fixedPort range (h5AccessService MIN/MAX_FIXED_PORT).
const MIN_FIXED_PORT = 1024
const MAX_FIXED_PORT = 65535
const MAX_PORT_RESERVATION_ATTEMPTS = 128

export type SidecarChild = ChildProcessByStdio<Writable | null, Readable, Readable>

export type SidecarPlan = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
}

export type SpawnSidecarDeps = {
  existsSyncFn?: typeof existsSync
  spawnFn?: typeof spawn
}

const PROXY_ENV_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'http_proxy',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
] as const
export const SYSTEM_PROXY_BRIDGE_ENV = 'CLOUDSPIRE_SYSTEM_PROXY_URL'
export const SYSTEM_PROXY_ERROR_ENV = 'CLOUDSPIRE_SYSTEM_PROXY_ERROR'
const LOOPBACK_NO_PROXY_ENTRIES = ['localhost', '127.0.0.1', '::1'] as const

export function resolveHostTriple(platform = process.platform, arch = process.arch): string {
  if (platform === 'darwin' && arch === 'arm64') return 'aarch64-apple-darwin'
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-apple-darwin'
  if (platform === 'win32' && arch === 'arm64') return 'aarch64-pc-windows-msvc'
  if (platform === 'win32') return 'x86_64-pc-windows-msvc'
  if (platform === 'linux' && arch === 'arm64') return 'aarch64-unknown-linux-gnu'
  if (platform === 'linux') return 'x86_64-unknown-linux-gnu'
  throw new Error(`Unsupported Electron sidecar platform: ${platform}/${arch}`)
}

export function resolveSidecarExecutable(desktopRoot: string, triple = resolveHostTriple()): string {
  const base = path.join(desktopRoot, 'src-tauri', 'binaries', `claude-sidecar-${triple}`)
  return process.platform === 'win32' ? `${base}.exe` : base
}

export function resolveBundledRipgrepExecutable(
  desktopRoot: string,
  triple = resolveHostTriple(),
): string {
  const extension = triple.includes('windows') ? '.exe' : ''
  return path.join(desktopRoot, 'src-tauri', 'binaries', `rg${extension}`)
}

function withBundledRipgrepPath(
  env: NodeJS.ProcessEnv,
  desktopRoot: string,
): NodeJS.ProcessEnv {
  const bundledRipgrep = resolveBundledRipgrepExecutable(desktopRoot)
  const explicitRipgrep = env[RIPGREP_PATH_ENV]?.trim()
  const selectedRipgrep = explicitRipgrep && existsSync(explicitRipgrep)
    ? explicitRipgrep
    : existsSync(bundledRipgrep)
      ? bundledRipgrep
      : null
  if (!selectedRipgrep) return env

  const pathKey = process.platform === 'win32'
    ? Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'Path'
    : 'PATH'
  const currentPath = env[pathKey] ?? ''
  const ripgrepDirectory = path.dirname(selectedRipgrep)
  const nextPath = currentPath
    ? `${currentPath}${path.delimiter}${ripgrepDirectory}`
    : ripgrepDirectory

  return {
    ...env,
    [pathKey]: nextPath,
    [RIPGREP_PATH_ENV]: explicitRipgrep || bundledRipgrep,
  }
}

export function httpToWebSocketUrl(serverHttpUrl: string): string {
  if (serverHttpUrl.startsWith('http://')) return `ws://${serverHttpUrl.slice('http://'.length)}`
  if (serverHttpUrl.startsWith('https://')) return `wss://${serverHttpUrl.slice('https://'.length)}`
  return serverHttpUrl
}

export type ReserveLocalPortDeps = {
  reserveCandidate?: (bindHost: string) => Promise<number>
}

async function reserveLocalPortCandidate(bindHost: string): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', error => reject(error))
    server.listen(0, bindHost, () => {
      const address = server.address()
      server.close(() => {
        if (!address || typeof address === 'string') {
          reject(new Error('Could not resolve reserved local port'))
          return
        }
        resolve(address.port)
      })
    })
  })
}

export async function reserveLocalPort(
  bindHost = SERVER_BIND_HOST,
  deps: ReserveLocalPortDeps = {},
): Promise<number> {
  const reserveCandidate = deps.reserveCandidate ?? reserveLocalPortCandidate
  for (let attempt = 0; attempt < MAX_PORT_RESERVATION_ATTEMPTS; attempt++) {
    const port = await reserveCandidate(bindHost)
    if (isBrowserSafePort(port)) return port
    console.error(`[desktop] OS assigned browser-blocked server port ${port}; retrying`)
  }
  throw new Error('Could not reserve a browser-safe local port')
}

function canBindPort(bindHost: string, port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen(port, bindHost, () => {
      server.close(() => resolve(true))
    })
  })
}

export async function canBindPreferredServerPorts(
  bindHost = SERVER_BIND_HOST,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const preferred = preferredServerPorts(env)
  for (const port of preferred) {
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || !isBrowserSafePort(port)) {
      continue
    }
    return await canBindPort(bindHost, port)
  }
  return true
}

/**
 * Try the preferred ports in order (h5Access.fixedPort first, then the port
 * used by the previous run) and fall back to an OS-assigned random port when
 * all of them are taken, so the app always starts.
 */
export async function reserveServerPort(
  bindHost: string,
  preferred: number[],
): Promise<number> {
  for (const port of preferred) {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      console.error(`[desktop] preferred server port ${port} is invalid; skipping`)
      continue
    }
    if (!isBrowserSafePort(port)) {
      console.error(`[desktop] preferred server port ${port} is blocked by browser fetch; skipping`)
      continue
    }
    if (await canBindPort(bindHost, port)) return port
    console.error(`[desktop] preferred server port ${port} unavailable`)
  }
  return await reserveLocalPort(bindHost)
}

export type OrphanSidecarCleanupDeps = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** Read again after each OS query, as the server and adapters can restart. */
  getActivePids?: () => readonly number[]
  /** Only quit may reap our own children after stopAllAndWait. */
  includeOwnChildren?: boolean
  run?: typeof runCleanupCommand
}

export const ORPHAN_SIDECAR_EXE_ENV = 'CLOUDSPIRE_ORPHAN_SIDECAR_EXE'

function runCleanupCommand(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeout: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout, env }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })
}

function hasUnownedWindowsImage(output: string, imageName: string, active: ReadonlySet<number>): boolean {
  // tasklist /FO CSV starts with the image name and PID. If the row cannot
  // be parsed, let the full path and parent check below decide.
  for (const line of output.split(/\r?\n/)) {
    if (!line.toLowerCase().includes(imageName.toLowerCase())) continue
    const match = /^"[^"]+","(\d+)",/.exec(line)
    if (!match || !active.has(Number(match[1]))) return true
  }
  return false
}

// PowerShell treats smart quotes as delimiters. Pass the path and the candidate
// data through the environment, never through the script text.
const queryOrphansScript = `
$ErrorActionPreference = 'Stop'
$target = $env:CLOUDSPIRE_ORPHAN_SIDECAR_EXE
$procs = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,ExecutablePath,CreationDate
$alive = @{}
foreach ($p in $procs) { $alive[[int]$p.ProcessId] = $true }
foreach ($p in $procs) {
  if ($p.ExecutablePath -ine $target -or !$p.CreationDate) { continue }
  $parent = [int]$p.ParentProcessId
  if ($parent -eq ${process.pid}) {
    if ($env:CLOUDSPIRE_REAP_OWN_CHILDREN -ne '1') { continue }
  } elseif ($alive.ContainsKey($parent)) { continue }
  "$($p.ProcessId):$($parent):$($p.CreationDate.Ticks)"
}
`

// Hold a process handle while verifying the snapshot and running taskkill /T.
// This prevents the PID from being reused for a different process mid-kill.
const reapOrphansScript = `
$ErrorActionPreference = 'Stop'
foreach ($candidate in (ConvertFrom-Json $env:CLOUDSPIRE_ORPHAN_CANDIDATES)) {
  $proc = $null
  try {
    $proc = [System.Diagnostics.Process]::GetProcessById($candidate.pid)
    $null = $proc.Handle
    $p = Get-CimInstance Win32_Process -Filter "ProcessId = $($candidate.pid)"
    if (!$p -or $p.ExecutablePath -ine $env:CLOUDSPIRE_ORPHAN_SIDECAR_EXE) { continue }
    if ($p.CreationDate.Ticks -ne [long]$candidate.created -or $p.ParentProcessId -ne $candidate.parent) { continue }
    if ($p.ParentProcessId -ne ${process.pid} -and (Get-CimInstance Win32_Process -Filter "ProcessId = $($p.ParentProcessId)")) { continue }
    & $env:CLOUDSPIRE_ORPHAN_TASKKILL /F /T /PID $p.ProcessId > $null
    if ($LASTEXITCODE -eq 0) { $p.ProcessId }
  } catch {
    # A process can exit at any point during the sweep.
  } finally {
    if ($proc) { $proc.Dispose() }
  }
}
`

/** Reclaim this installation's stale server and gateway ports without blocking Electron. */
export async function killOrphanSidecarsAsync(
  desktopRoot: string,
  deps: OrphanSidecarCleanupDeps = {},
): Promise<number> {
  if ((deps.platform ?? process.platform) !== 'win32') return 0
  const env = deps.env ?? process.env
  const run = deps.run ?? runCleanupCommand
  const active = () => new Set([process.pid, ...(deps.getActivePids?.() ?? [])])
  const executable = resolveSidecarExecutable(desktopRoot)
  const imageName = path.win32.basename(executable)
  const systemRoot = getWindowsEnv(env, 'SystemRoot') ?? getWindowsEnv(env, 'windir') ?? 'C:\\Windows'
  const system32 = path.win32.join(systemRoot, 'System32')
  const powerShell = path.win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const psArgs = ['-NoProfile', '-NonInteractive', '-Command']
  const psEnv = {
    ...env,
    [ORPHAN_SIDECAR_EXE_ENV]: executable,
    CLOUDSPIRE_REAP_OWN_CHILDREN: deps.includeOwnChildren ? '1' : '0',
  }
  try {
    const tasks = await run(
      path.win32.join(system32, 'tasklist.exe'),
      ['/FI', 'IMAGENAME eq ' + imageName, '/NH', '/FO', 'CSV'],
      env,
      2_000,
    ).catch(() => null)
    if (tasks !== null && !hasUnownedWindowsImage(tasks, imageName, active())) return 0

    const output = await run(powerShell, [...psArgs, queryOrphansScript], psEnv, 5_000)
    const protectedPids = active()
    const candidates = new Map<number, { pid: number; parent: number; created: string }>()
    for (const line of output.split(/\r?\n/)) {
      const match = /^(\d+):(\d+):(\d+)$/.exec(line.trim())
      if (!match) continue
      const pid = Number(match[1])
      const parent = Number(match[2])
      if (!Number.isSafeInteger(pid) || pid <= 0 || protectedPids.has(pid)) continue
      if (!Number.isSafeInteger(parent) || (parent === process.pid && !deps.includeOwnChildren)) continue
      candidates.set(pid, { pid, parent, created: match[3]! })
    }
    if (!candidates.size) return 0
    const killed = await run(powerShell, [...psArgs, reapOrphansScript], {
      ...psEnv,
      CLOUDSPIRE_ORPHAN_CANDIDATES: JSON.stringify([...candidates.values()]),
      CLOUDSPIRE_ORPHAN_TASKKILL: path.win32.join(system32, 'taskkill.exe'),
    }, 5_000)
    const confirmed = new Set(killed.split(/\r?\n/).map(Number))
    return [...candidates.keys()].filter(pid => confirmed.has(pid)).length
  } catch {
    return 0
  }
}

export function claudeConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  homeDir = os.homedir(),
): string {
  return env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude')
}

export function electronHostDiagnosticsFile(
  env: NodeJS.ProcessEnv = process.env,
  homeDir = os.homedir(),
): string {
  return path.join(claudeConfigDir(env, homeDir), 'cloudspire', 'diagnostics', 'electron-host.log')
}

/** Parse h5Access.fixedPort out of cloudspire/settings.json contents. */
export function parseH5FixedPort(contents: string): number | null {
  let value: unknown
  try {
    value = JSON.parse(contents)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const h5Access = (value as Record<string, unknown>).h5Access
  if (!h5Access || typeof h5Access !== 'object') return null
  const port = (h5Access as Record<string, unknown>).fixedPort
  if (typeof port !== 'number' || !Number.isInteger(port)) return null
  return port >= MIN_FIXED_PORT && port <= MAX_FIXED_PORT && isBrowserSafePort(port) ? port : null
}

export function readH5FixedPort(env: NodeJS.ProcessEnv = process.env): number | null {
  try {
    const settingsPath = path.join(claudeConfigDir(env), 'cloudspire', 'settings.json')
    return parseH5FixedPort(readFileSync(settingsPath, 'utf-8'))
  } catch {
    return null
  }
}

export function readLastServerPort(env: NodeJS.ProcessEnv = process.env): number | null {
  try {
    const statePath = path.join(claudeConfigDir(env), SERVER_STATE_FILE)
    const state: unknown = JSON.parse(readFileSync(statePath, 'utf-8'))
    if (!state || typeof state !== 'object') return null
    const port = (state as Record<string, unknown>).lastPort
    if (typeof port !== 'number' || !Number.isInteger(port)) return null
    return isBrowserSafePort(port) ? port : null
  } catch {
    return null
  }
}

export function writeLastServerPort(port: number, env: NodeJS.ProcessEnv = process.env): void {
  try {
    const dir = claudeConfigDir(env)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, SERVER_STATE_FILE), `${JSON.stringify({ lastPort: port }, null, 2)}\n`, 'utf-8')
  } catch (error) {
    console.error('[desktop] failed to persist server state', error)
  }
}

/** Preferred ports for the next server start: explicit fixed port first, then the sticky last-used port. */
export function preferredServerPorts(env: NodeJS.ProcessEnv = process.env): number[] {
  const ports: number[] = []
  const fixedPort = readH5FixedPort(env)
  if (fixedPort !== null) ports.push(fixedPort)
  const lastPort = readLastServerPort(env)
  if (lastPort !== null && !ports.includes(lastPort)) ports.push(lastPort)
  return ports
}

export async function waitForServer(host: string, port: number, timeoutMs = SERVER_STARTUP_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs
  const healthUrl = `http://${host}:${port}/health`
  let lastError: Error | null = null
  const backoffMs = [25, 40, 60, 100, 150] as const
  let attempt = 0

  while (Date.now() < deadline) {
    try {
      await assertServerHealth(healthUrl, Math.min(500, Math.max(100, deadline - Date.now())))
      return
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }
    const delay = backoffMs[Math.min(attempt, backoffMs.length - 1)]!
    attempt += 1
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    await sleep(Math.min(delay, remaining))
  }

  // Which failure this is decides what the user can do about it: a port that
  // never opened means the sidecar is still before its bind, while an open port
  // with a silent /health means the event loop is busy (typically a local index
  // rebuild). Collapsing both into one message sent every reader of #1746 down
  // the wrong path.
  throw new Error(formatSidecarStartupTimeout({
    listening: await isPortListening(host, port),
    host,
    port,
    healthUrl,
    timeoutMs,
    lastProbeError: lastError?.message,
  }))
}

/** Best-effort TCP connect probe: distinguishes "not bound yet" from "busy". */
async function isPortListening(host: string, port: number): Promise<boolean> {
  return await new Promise<boolean>(resolve => {
    const socket = net.connect({ host, port })
    const settle = (listening: boolean) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(listening)
    }
    socket.setTimeout(500, () => settle(false))
    socket.once('connect', () => settle(true))
    socket.once('error', () => settle(false))
  })
}

async function assertServerHealth(healthUrl: string, timeoutMs: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = http.get(healthUrl, {
      agent: false,
      headers: {
        Accept: 'application/json',
        Connection: 'close',
      },
    }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(Buffer.from(chunk)))
      response.on('error', reject)
      response.on('end', () => {
        if (response.statusCode === undefined || response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`healthcheck returned ${response.statusCode ?? 'no status'}`))
          return
        }

        const contentType = response.headers['content-type'] ?? ''
        if (!contentType.toLowerCase().includes('application/json')) {
          reject(new Error(`healthcheck returned non-JSON response from ${healthUrl}`))
          return
        }

        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
          if (!body || typeof body !== 'object' || !('status' in body) || body.status !== 'ok') {
            reject(new Error(`healthcheck returned invalid response from ${healthUrl}`))
            return
          }
          resolve()
        } catch {
          reject(new Error(`healthcheck returned invalid response from ${healthUrl}`))
        }
      })
    })
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error(`healthcheck timed out after ${timeoutMs}ms`))
    })
    request.on('error', reject)
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function pushStartupLog(logs: string[], line: string) {
  const trimmed = sanitizeHostDiagnostic(line, os.homedir())
  if (!trimmed) return
  if (logs.length >= SERVER_STARTUP_LOG_LIMIT) logs.shift()
  logs.push(trimmed)
}

function boundHostDiagnosticLines(lines: readonly string[]): string[] {
  const boundedLines: string[] = []
  let retainedBytes = 0
  for (const entry of lines.slice(-HOST_DIAGNOSTICS_LINE_LIMIT).reverse()) {
    const entryBytes = Buffer.byteLength(entry, 'utf-8') + 1
    if (retainedBytes + entryBytes > HOST_DIAGNOSTICS_BYTE_LIMIT) break
    boundedLines.unshift(entry)
    retainedBytes += entryBytes
  }
  return boundedLines
}

function writeHostDiagnosticLinesSync(filePath: string, boundedLines: readonly string[]): void {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  let tempDescriptor: number | undefined
  try {
    const diagnosticsDir = path.dirname(filePath)
    ensurePrivateHostDiagnosticsDirectory(diagnosticsDir)
    assertRegularHostDiagnosticsFileOrMissing(filePath)
    const noFollow = process.platform === 'win32' ? 0 : fsConstants.O_NOFOLLOW
    tempDescriptor = openSync(
      tempPath,
      fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | noFollow,
      0o600,
    )
    if (!fstatSync(tempDescriptor).isFile()) {
      throw new Error(`Refusing non-regular Electron diagnostics file: ${tempPath}`)
    }
    if (process.platform !== 'win32') fchmodSync(tempDescriptor, 0o600)
    writeFileSync(tempDescriptor, `${boundedLines.join('\n')}\n`, 'utf-8')
    closeSync(tempDescriptor)
    tempDescriptor = undefined
    ensurePrivateHostDiagnosticsDirectory(diagnosticsDir)
    assertRegularHostDiagnosticsFileOrMissing(filePath)
    renameSync(tempPath, filePath)
  } catch {
    if (tempDescriptor !== undefined) {
      try {
        closeSync(tempDescriptor)
      } catch {
        // Best-effort cleanup must not mask the original diagnostics failure.
      }
    }
    try {
      rmSync(tempPath, { force: true })
    } catch {
      // Best-effort cleanup must not mask the original diagnostics failure.
    }
    console.error('[desktop] failed to persist Electron host diagnostics')
  }
}

async function ensurePrivateHostDiagnosticsDirectoryAsync(directory: string): Promise<void> {
  const parent = path.dirname(directory)
  const rootBoundary = path.basename(directory) === 'diagnostics' &&
      path.basename(parent) === 'cloudspire'
    ? path.dirname(parent)
    : parent
  await fsPromises.mkdir(rootBoundary, { recursive: true, mode: 0o700 })
  const boundaryStats = await fsPromises.lstat(rootBoundary)
  if (
    (!boundaryStats.isDirectory() && !boundaryStats.isSymbolicLink()) ||
    (boundaryStats.isSymbolicLink() && !(await fsPromises.stat(rootBoundary)).isDirectory())
  ) {
    throw new Error(`Refusing non-directory Electron diagnostics root: ${rootBoundary}`)
  }
  const rootRealPath = await fsPromises.realpath(rootBoundary)
  const relative = path.relative(rootBoundary, directory)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Refusing Electron diagnostics directory outside its managed root: ${directory}`)
  }

  let current = rootBoundary
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    let stats
    try {
      stats = await fsPromises.lstat(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      try {
        await fsPromises.mkdir(current, { mode: 0o700 })
      } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError
      }
      stats = await fsPromises.lstat(current)
    }
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link for Electron diagnostics directory: ${current}`)
    }
    if (!stats.isDirectory()) {
      throw new Error(`Refusing non-directory Electron diagnostics path: ${current}`)
    }
    const currentRealPath = await fsPromises.realpath(current)
    const realRelative = path.relative(rootRealPath, currentRealPath)
    if (
      realRelative === '..' ||
      realRelative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(realRelative)
    ) {
      throw new Error(`Refusing Electron diagnostics directory outside its managed root: ${current}`)
    }
  }

  const finalStats = await fsPromises.lstat(directory)
  if (finalStats.isSymbolicLink() || !finalStats.isDirectory()) {
    throw new Error(`Refusing unsafe Electron diagnostics directory: ${directory}`)
  }
  if (process.platform !== 'win32') {
    const handle = await fsPromises.open(
      directory,
      fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
    )
    try {
      if (!(await handle.stat()).isDirectory()) {
        throw new Error(`Refusing non-directory Electron diagnostics path: ${directory}`)
      }
      await handle.chmod(0o700)
    } finally {
      await handle.close()
    }
  }
}

async function assertRegularHostDiagnosticsFileOrMissingAsync(filePath: string): Promise<void> {
  try {
    const stats = await fsPromises.lstat(filePath)
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link for Electron diagnostics file: ${filePath}`)
    }
    if (!stats.isFile()) {
      throw new Error(`Refusing non-regular Electron diagnostics file: ${filePath}`)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function readHostDiagnosticsTailAsync(filePath: string): Promise<string> {
  let handle: Awaited<ReturnType<typeof fsPromises.open>> | undefined
  try {
    const noFollow = process.platform === 'win32' ? 0 : fsConstants.O_NOFOLLOW
    handle = await fsPromises.open(filePath, fsConstants.O_RDONLY | noFollow)
    const size = (await handle.stat()).size
    const length = Math.min(size, HOST_DIAGNOSTICS_BYTE_LIMIT)
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, size - length)
    const tail = buffer.subarray(0, bytesRead).toString('utf-8')
    if (size <= length) return tail
    const firstNewline = tail.indexOf('\n')
    return firstNewline >= 0 ? tail.slice(firstNewline + 1) : ''
  } catch {
    return ''
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

type BufferedHostDiagnosticState = {
  lines: string[]
  homeDir: string
  seededFromDisk: boolean
  dirty: boolean
  timer: ReturnType<typeof setTimeout> | null
  flushing: Promise<void> | null
}

const bufferedHostDiagnostics = new Map<string, BufferedHostDiagnosticState>()

async function flushBufferedHostDiagnosticsFile(
  filePath: string,
  state: BufferedHostDiagnosticState,
): Promise<void> {
  if (areStorageWritesFrozen()) {
    state.dirty = false
    return
  }
  while (state.dirty) {
    state.dirty = false
    const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
    let handle: Awaited<ReturnType<typeof fsPromises.open>> | undefined
    try {
      const diagnosticsDir = path.dirname(filePath)
      await ensurePrivateHostDiagnosticsDirectoryAsync(diagnosticsDir)
      await assertRegularHostDiagnosticsFileOrMissingAsync(filePath)
      if (!state.seededFromDisk) {
        const existing = await readHostDiagnosticsTailAsync(filePath)
        state.seededFromDisk = true
        if (existing.trimEnd()) {
          const prior = existing
            .trimEnd()
            .split('\n')
            .map(entry => sanitizeHostDiagnostic(entry, state.homeDir))
            .filter(Boolean)
          state.lines = boundHostDiagnosticLines([...prior, ...state.lines])
        }
      }
      const snapshot = boundHostDiagnosticLines(state.lines)
      state.lines = snapshot
      if (snapshot.length === 0) continue

      const noFollow = process.platform === 'win32' ? 0 : fsConstants.O_NOFOLLOW
      handle = await fsPromises.open(
        tempPath,
        fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | noFollow,
        0o600,
      )
      if (!(await handle.stat()).isFile()) {
        throw new Error(`Refusing non-regular Electron diagnostics file: ${tempPath}`)
      }
      if (process.platform !== 'win32') await handle.chmod(0o600)
      await handle.writeFile(`${snapshot.join('\n')}\n`, 'utf-8')
      await handle.close()
      handle = undefined
      await ensurePrivateHostDiagnosticsDirectoryAsync(diagnosticsDir)
      await assertRegularHostDiagnosticsFileOrMissingAsync(filePath)
      await fsPromises.rename(tempPath, filePath)
    } catch {
      if (handle !== undefined) {
        await handle.close().catch(() => undefined)
      }
      await fsPromises.rm(tempPath, { force: true }).catch(() => undefined)
      console.error('[desktop] failed to persist Electron host diagnostics')
      break
    }
  }
}

/**
 * Buffered async host diagnostics writer for high-frequency sidecar/renderer
 * logs. Batches bursts in an in-memory ring and flushes asynchronously to avoid
 * blocking Electron's main thread with 12 synchronous syscalls per log line.
 */
export function appendHostDiagnosticBuffered(
  filePath: string | undefined,
  line: string,
  { homeDir = os.homedir(), flushDelayMs = HOST_DIAGNOSTICS_FLUSH_DELAY_MS }: { homeDir?: string; flushDelayMs?: number } = {},
): void {
  if (areStorageWritesFrozen() || !filePath) return
  const sanitized = sanitizeHostDiagnostic(line, homeDir)
  if (!sanitized) return

  let state = bufferedHostDiagnostics.get(filePath)
  if (!state) {
    state = {
      lines: [],
      homeDir,
      seededFromDisk: false,
      dirty: false,
      timer: null,
      flushing: null,
    }
    bufferedHostDiagnostics.set(filePath, state)
  } else {
    state.homeDir = homeDir
  }
  state.lines.push(sanitized)
  if (state.lines.length > HOST_DIAGNOSTICS_LINE_LIMIT * 2) {
    state.lines = boundHostDiagnosticLines(state.lines)
  }
  state.dirty = true

  if (!state.timer && !state.flushing) {
    state.timer = setTimeout(() => {
      state.timer = null
      const pending = flushBufferedHostDiagnosticsFile(filePath, state).finally(() => {
        if (state.flushing === pending) state.flushing = null
        if (state.dirty && !state.timer) {
          state.timer = setTimeout(() => {
            state.timer = null
            void flushHostDiagnosticsAsync(filePath)
          }, flushDelayMs)
          state.timer.unref?.()
        }
      })
      state.flushing = pending
    }, flushDelayMs)
    state.timer.unref?.()
  }
}

export async function flushHostDiagnosticsAsync(filePath?: string): Promise<void> {
  const targets = filePath
    ? (bufferedHostDiagnostics.has(filePath) ? [[filePath, bufferedHostDiagnostics.get(filePath)!] as const] : [])
    : [...bufferedHostDiagnostics.entries()]
  await Promise.all(targets.map(async ([targetPath, state]) => {
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = null
    }
    if (state.flushing) await state.flushing
    if (!state.dirty) return
    const pending = flushBufferedHostDiagnosticsFile(targetPath, state).finally(() => {
      if (state.flushing === pending) state.flushing = null
    })
    state.flushing = pending
    await pending
  }))
}

export function flushHostDiagnosticsSync(filePath?: string): void {
  if (areStorageWritesFrozen()) return
  const targets = filePath
    ? (bufferedHostDiagnostics.has(filePath) ? [[filePath, bufferedHostDiagnostics.get(filePath)!] as const] : [])
    : [...bufferedHostDiagnostics.entries()]
  for (const [targetPath, state] of targets) {
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = null
    }
    if (!state.dirty) continue
    state.dirty = false
    try {
      if (!state.seededFromDisk) {
        const existing = readHostDiagnosticsTail(targetPath)
        state.seededFromDisk = true
        if (existing.trimEnd()) {
          const prior = existing
            .trimEnd()
            .split('\n')
            .map(entry => sanitizeHostDiagnostic(entry, state.homeDir))
            .filter(Boolean)
          state.lines = boundHostDiagnosticLines([...prior, ...state.lines])
        }
      }
      const bounded = boundHostDiagnosticLines(state.lines)
      state.lines = bounded
      if (bounded.length > 0) writeHostDiagnosticLinesSync(targetPath, bounded)
    } catch {
      console.error('[desktop] failed to persist Electron host diagnostics')
    }
  }
}

export function appendHostDiagnostic(
  filePath: string | undefined,
  line: string,
  { homeDir = os.homedir() }: { homeDir?: string } = {},
): void {
  if (areStorageWritesFrozen() || !filePath) return
  try {
    const sanitized = sanitizeHostDiagnostic(line, homeDir)
    if (!sanitized) return
    const pendingState = bufferedHostDiagnostics.get(filePath)
    if (pendingState?.timer) {
      clearTimeout(pendingState.timer)
      pendingState.timer = null
    }
    const existing = readHostDiagnosticsTail(filePath)
    const lines = existing.trimEnd()
      ? existing.trimEnd().split('\n').map(entry => sanitizeHostDiagnostic(entry, homeDir)).filter(Boolean)
      : []
    if (pendingState?.dirty && pendingState.lines.length > 0) {
      lines.push(...pendingState.lines)
      pendingState.dirty = false
    }
    lines.push(sanitized)
    const boundedLines = boundHostDiagnosticLines(lines)
    if (pendingState) {
      pendingState.lines = [...boundedLines]
      pendingState.seededFromDisk = true
    }
    writeHostDiagnosticLinesSync(filePath, boundedLines)
  } catch {
    console.error('[desktop] failed to persist Electron host diagnostics')
  }
}

function ensurePrivateHostDiagnosticsDirectory(directory: string): void {
  const parent = path.dirname(directory)
  const rootBoundary = path.basename(directory) === 'diagnostics' &&
      path.basename(parent) === 'cloudspire'
    ? path.dirname(parent)
    : parent
  mkdirSync(rootBoundary, { recursive: true, mode: 0o700 })
  const boundaryStats = lstatSync(rootBoundary)
  if (
    (!boundaryStats.isDirectory() && !boundaryStats.isSymbolicLink()) ||
    (boundaryStats.isSymbolicLink() && !statSync(rootBoundary).isDirectory())
  ) {
    throw new Error(`Refusing non-directory Electron diagnostics root: ${rootBoundary}`)
  }
  const rootRealPath = realpathSync(rootBoundary)
  const relative = path.relative(rootBoundary, directory)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Refusing Electron diagnostics directory outside its managed root: ${directory}`)
  }

  let current = rootBoundary
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    let stats
    try {
      stats = lstatSync(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      try {
        mkdirSync(current, { mode: 0o700 })
      } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError
      }
      stats = lstatSync(current)
    }
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link for Electron diagnostics directory: ${current}`)
    }
    if (!stats.isDirectory()) {
      throw new Error(`Refusing non-directory Electron diagnostics path: ${current}`)
    }
    const currentRealPath = realpathSync(current)
    const realRelative = path.relative(rootRealPath, currentRealPath)
    if (
      realRelative === '..' ||
      realRelative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(realRelative)
    ) {
      throw new Error(`Refusing Electron diagnostics directory outside its managed root: ${current}`)
    }
  }

  const finalStats = lstatSync(directory)
  if (finalStats.isSymbolicLink() || !finalStats.isDirectory()) {
    throw new Error(`Refusing unsafe Electron diagnostics directory: ${directory}`)
  }
  if (process.platform !== 'win32') {
    const descriptor = openSync(
      directory,
      fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
    )
    try {
      if (!fstatSync(descriptor).isDirectory()) {
        throw new Error(`Refusing non-directory Electron diagnostics path: ${directory}`)
      }
      fchmodSync(descriptor, 0o700)
    } finally {
      closeSync(descriptor)
    }
  }
}

function assertRegularHostDiagnosticsFileOrMissing(filePath: string): void {
  try {
    const stats = lstatSync(filePath)
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link for Electron diagnostics file: ${filePath}`)
    }
    if (!stats.isFile()) {
      throw new Error(`Refusing non-regular Electron diagnostics file: ${filePath}`)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function readHostDiagnosticsTail(filePath: string): string {
  let descriptor: number | undefined
  try {
    const noFollow = process.platform === 'win32' ? 0 : fsConstants.O_NOFOLLOW
    descriptor = openSync(filePath, fsConstants.O_RDONLY | noFollow)
    const size = fstatSync(descriptor).size
    const length = Math.min(size, HOST_DIAGNOSTICS_BYTE_LIMIT)
    const buffer = Buffer.alloc(length)
    const bytesRead = readSync(descriptor, buffer, 0, length, size - length)
    const tail = buffer.subarray(0, bytesRead).toString('utf-8')
    if (size <= length) return tail
    const firstNewline = tail.indexOf('\n')
    return firstNewline >= 0 ? tail.slice(firstNewline + 1) : ''
  } catch {
    return ''
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

export function sanitizeHostDiagnostic(line: string, homeDir = os.homedir()): string {
  let sanitized = redactDiagnosticText(line)
    .replace(/[\r\n]+/g, ' ')
    .replace(/https?:\/\/[^\s<>"')\]}]+/gi, candidate => sanitizeUrlUserinfo(candidate))
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(
      /\b((?:(?:[a-z0-9]+_)*(?:api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|session[_-]?token|password|secret))\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1[REDACTED]',
    )
    .replace(/\b(?:sk-(?:ant-api03-|proj-)?|ghp_|cloudspire_srv_|cch_srv_|cch_pair_)[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .trimEnd()
  if (homeDir) sanitized = sanitized.replaceAll(homeDir, '[HOME]')
  return truncateUtf8(sanitized, HOST_DIAGNOSTICS_LINE_BYTE_LIMIT)
}

function truncateUtf8(value: string, maxBytes: number): string {
  const buffer = Buffer.from(value, 'utf-8')
  if (buffer.byteLength <= maxBytes) return value
  return buffer.subarray(0, maxBytes).toString('utf-8').replace(/\uFFFD$/, '')
}

function sanitizeUrlUserinfo(candidate: string): string {
  try {
    const url = new URL(candidate)
    if (!url.username && !url.password) return candidate
    return `${url.protocol}//[REDACTED]@${url.host}${url.pathname}${url.search}${url.hash}`
  } catch {
    return '[REDACTED_URL]'
  }
}

export function formatStartupError(message: string, logs: string[]): string {
  const logText = logs.length > 0
    ? logs.join('\n')
    : 'No server stdout/stderr was captured before startup failed.'
  return `${message}\n\nRecent server logs:\n${logText}`
}

export function clearProxyEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...baseEnv }
  for (const key of PROXY_ENV_KEYS) delete env[key]
  delete env[SYSTEM_PROXY_BRIDGE_ENV]
  delete env[SYSTEM_PROXY_ERROR_ENV]
  const noProxy = mergeLoopbackNoProxy(env.no_proxy || env.NO_PROXY)
  return { ...env, NO_PROXY: noProxy, no_proxy: noProxy }
}

export function withSystemProxyBridgeEnv(
  baseEnv: NodeJS.ProcessEnv,
  bridgeUrl: string,
): NodeJS.ProcessEnv {
  return {
    ...clearProxyEnv(baseEnv),
    [SYSTEM_PROXY_BRIDGE_ENV]: bridgeUrl,
  }
}

export function withSystemProxyErrorEnv(
  baseEnv: NodeJS.ProcessEnv,
  error: unknown,
): NodeJS.ProcessEnv {
  const message = error instanceof Error ? error.message : String(error)
  const sanitized = sanitizeHostDiagnostic(message).replace(/\s+/g, ' ').trim()
    || 'unknown bridge startup error'
  return {
    ...clearProxyEnv(baseEnv),
    [SYSTEM_PROXY_ERROR_ENV]: `System proxy bridge unavailable: ${sanitized}`,
  }
}

export function withAdapterProxyBridgeEnv(
  baseEnv: NodeJS.ProcessEnv,
  bridgeUrl: string,
): NodeJS.ProcessEnv {
  const env = clearProxyEnv(baseEnv)
  return {
    ...env,
    HTTP_PROXY: bridgeUrl,
    HTTPS_PROXY: bridgeUrl,
    http_proxy: bridgeUrl,
    https_proxy: bridgeUrl,
    ALL_PROXY: bridgeUrl,
    all_proxy: bridgeUrl,
  }
}

function mergeLoopbackNoProxy(existing: string | undefined): string {
  const entries = (existing ?? '')
    .split(/[,\s]+/)
    .map(entry => entry.trim())
    .filter(Boolean)
  // A wildcard already includes loopback. Keep it standalone so sidecar and
  // adapter proxy clients retain its bypass-all meaning.
  if (entries.includes('*')) return '*'
  const lowerEntries = new Set(entries.map(entry => entry.toLowerCase()))

  for (const entry of LOOPBACK_NO_PROXY_ENTRIES) {
    if (!lowerEntries.has(entry.toLowerCase())) entries.push(entry)
  }

  return entries.join(',')
}

// The agent's PowerShellTool reads this env var to honor the user's chosen shell
// (mirrors src/utils/shell/powershellDetection.ts). Without it the agent would
// re-autodetect PowerShell instead of using the shell the user picked in the UI.
export const POWERSHELL_PATH_OVERRIDE_ENV = 'CLAUDE_CODE_POWERSHELL_PATH'

/**
 * Map a resolved Windows shell path to a PowerShell override for the sidecar env.
 * Returns the path only on Windows when it points at pwsh/powershell, so that a
 * cmd.exe or non-PowerShell custom shell selection does not get misreported as a
 * PowerShell override. Matches the consumer's isPowerShellExecutablePath check.
 */
export function windowsPowerShellOverride(
  shellPath: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform !== 'win32') return null
  const trimmed = shellPath?.trim()
  if (!trimmed) return null
  const base = trimmed.split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, '')
  return base === 'pwsh' || base === 'powershell' ? trimmed : null
}

export function buildSidecarEnv(baseEnv: NodeJS.ProcessEnv, h5DistDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    CLAUDE_H5_AUTO_PUBLIC_URL: '1',
    CLAUDE_H5_DIST_DIR: h5DistDir,
  }
  const configDir = baseEnv.CLAUDE_CONFIG_DIR
  if (configDir) {
    const cacheDir = path.join(configDir, 'Cache')
    mkdirSync(cacheDir, { recursive: true })
    env.CLAUDE_CONFIG_DIR = configDir
    env.XDG_CACHE_HOME = cacheDir
  }
  return env
}

export function createServerPlan({
  desktopRoot,
  appRoot,
  port,
  bindHost = SERVER_BIND_HOST,
  h5DistDir = path.join(desktopRoot, 'dist'),
  env = process.env,
}: {
  desktopRoot: string
  appRoot: string
  port: number
  bindHost?: string
  h5DistDir?: string
  env?: NodeJS.ProcessEnv
}): SidecarPlan {
  return {
    command: resolveSidecarExecutable(desktopRoot),
    args: ['server', '--app-root', appRoot, '--host', bindHost, '--port', String(port)],
    env: buildSidecarEnv(withBundledRipgrepPath(env, desktopRoot), h5DistDir),
  }
}

/** IM adapters the sidecar can start; mirrors `ADAPTERS` in claude-sidecar.ts. */
export const ADAPTER_FLAGS = [
  '--feishu',
  '--telegram',
  '--wechat',
  '--dingtalk',
  '--whatsapp',
  '--wecom',
  '--qq',
  '--slack',
] as const

export type AdapterFlag = (typeof ADAPTER_FLAGS)[number]

export function createAdapterPlan({
  desktopRoot,
  appRoot,
  serverUrl,
  flag,
  h5DistDir = path.join(desktopRoot, 'dist'),
  env = process.env,
}: {
  desktopRoot: string
  appRoot: string
  serverUrl: string
  flag: AdapterFlag
  h5DistDir?: string
  env?: NodeJS.ProcessEnv
}): SidecarPlan {
  return {
    command: resolveSidecarExecutable(desktopRoot),
    args: ['adapters', '--app-root', appRoot, flag],
    env: {
      ...buildSidecarEnv(withBundledRipgrepPath(env, desktopRoot), h5DistDir),
      ADAPTER_SERVER_URL: httpToWebSocketUrl(serverUrl),
    },
  }
}

// Synchronous spawn errors that mean the sidecar file exists but the OS refused
// to run it (Node reports EACCES/ENOENT asynchronously instead). On Windows
// EFTYPE is ERROR_BAD_EXE_FORMAT: a truncated or replaced binary, typically
// left by an interrupted install or a security tool (#1486).
const UNEXECUTABLE_SIDECAR_ERROR_CODES = new Set(['EFTYPE', 'ENOEXEC', 'EPERM', 'EBUSY', 'UNKNOWN'])

export function spawnSidecar(plan: SidecarPlan, deps: SpawnSidecarDeps = {}): SidecarChild {
  const exists = deps.existsSyncFn ?? existsSync
  if (!exists(plan.command)) {
    throw new Error(`Electron sidecar binary not found: ${plan.command}. Run "cd desktop && bun run build:sidecars" first.`)
  }
  try {
    return (deps.spawnFn ?? spawn)(plan.command, plan.args, {
      env: plan.env,
      stdio: [plan.env.CLOUDSPIRE_MIGRATION_CONTROL === '1' && plan.args[0] === 'adapters' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }) as SidecarChild
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (typeof code !== 'string' || !UNEXECUTABLE_SIDECAR_ERROR_CODES.has(code)) throw error
    throw new Error(
      `Electron sidecar could not be executed (${code}): ${plan.command}. The file may be damaged, incomplete, or blocked by security software. Reinstall cloudspire with the full installer, and allow its install directory in your security software if this keeps happening.`,
      { cause: error },
    )
  }
}

export type KillSidecarDeps = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  spawnAsync?: typeof spawn
  spawnSyncFn?: typeof spawnSync
}

function getWindowsEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const normalizedName = name.toLowerCase()
  return Object.entries(env)
    .find(([key, value]) => key.toLowerCase() === normalizedName && value)?.[1]
}

export function resolveWindowsTaskkillExecutable(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = getWindowsEnv(env, 'SystemRoot') ?? getWindowsEnv(env, 'windir')
  return systemRoot
    ? path.win32.join(systemRoot, 'System32', 'taskkill.exe')
    : 'taskkill.exe'
}

function fallbackToDirectSidecarKill(child: SidecarChild, error: unknown) {
  console.error('[desktop] taskkill failed; falling back to direct sidecar termination', error)
  try {
    child.kill()
  } catch (fallbackError) {
    console.error('[desktop] direct sidecar termination failed', fallbackError)
  }
}

/**
 * Terminate a sidecar process. On Windows we shell out to `taskkill /T` to also
 * reap the child process tree (the Bun sidecar spawns workers). Pass `sync=true`
 * during app shutdown so the kill completes before the process exits — otherwise
 * the async `taskkill` is fire-and-forget and can leave orphaned processes.
 */
export function killSidecar(child: SidecarChild, sync = false, deps: KillSidecarDeps = {}) {
  const platform = deps.platform ?? process.platform
  if (platform === 'win32' && child.pid) {
    const command = resolveWindowsTaskkillExecutable(deps.env)
    const args = ['/F', '/T', '/PID', String(child.pid)]
    const options = { stdio: 'ignore', windowsHide: true } as const
    if (sync) {
      try {
        const result = (deps.spawnSyncFn ?? spawnSync)(command, args, options)
        if (result.error) fallbackToDirectSidecarKill(child, result.error)
      } catch (error) {
        fallbackToDirectSidecarKill(child, error)
      }
    } else {
      try {
        const killer = (deps.spawnAsync ?? spawn)(command, args, options)
        killer.once('error', error => fallbackToDirectSidecarKill(child, error))
      } catch (error) {
        fallbackToDirectSidecarKill(child, error)
      }
    }
    return
  }
  child.kill()
}
