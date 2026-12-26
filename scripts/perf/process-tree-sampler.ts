/**
 * External process-tree sampler and pure aggregation helpers.
 *
 * The sampler runs outside the measured process tree and emits one snapshot
 * per tick. Each snapshot carries every visible process with PID, parent PID,
 * creation time, working set, private bytes, handle/thread counts, cumulative
 * CPU seconds and cumulative I/O bytes. Tree attribution is done on the Node
 * side so it can be unit tested with synthetic snapshots.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

export type ProcessSample = {
  pid: number
  ppid: number
  name: string
  cmd: string
  created: string
  ws: number
  private: number
  handles: number
  threads: number
  cpu: number
  read: number
  write: number
}

export type ProcessSnapshot = {
  t: number
  wall: number
  root: number
  processes: ProcessSample[]
  measurement?: {
    privateWorkingSetSource: string
    matched: number
    total: number
    missingPids: number[]
    exitedBeforeMeasurement?: number[]
    error?: string
  }
  error?: string
}

export type ProcessClass =
  | 'main'
  | 'renderer'
  | 'gpu'
  | 'utility'
  | 'service'
  | 'cli'
  | 'helper'
  | 'sampler'
  | 'other'

export type ClassTotals = {
  count: number
  privateBytes: number
  workingSetBytes: number
}

export type TreeSample = {
  t: number
  wall: number
  privateBytes: number
  workingSetBytes: number
  handles: number
  threads: number
  processCount: number
  /** Cumulative CPU seconds across every member process observed so far. */
  cpuSeconds: number
  readBytes: number
  writeBytes: number
  byClass: Record<ProcessClass, ClassTotals>
  processes: Array<{ pid: number; ppid: number; name: string; cls: ProcessClass; privateBytes: number; workingSetBytes: number; cpuSeconds: number; readBytes: number; writeBytes: number; handles: number; threads: number }>
}

export type TreeSummary = {
  samples: number
  windowSeconds: number
  cores: number
  peakPrivateBytes: number
  peakWorkingSetBytes: number
  steadyPrivateBytesMedian: number
  steadyWorkingSetBytesMedian: number
  cpuPercent: number
  cpuSecondsDelta: number
  readBytes: number
  writeBytes: number
  processCountMax: number
  handlesMax: number
  threadsMax: number
  byClassPeak: Record<string, { privateBytes: number; workingSetBytes: number; maxCount: number }>
}

const PROCESS_CLASSES: ProcessClass[] = [
  'main',
  'renderer',
  'gpu',
  'utility',
  'service',
  'cli',
  'helper',
  'sampler',
  'other',
]

export function classifyProcess(name: string, commandLine: string): ProcessClass {
  const lowerName = name.toLowerCase()
  const lowerCmd = commandLine.toLowerCase()
  if (lowerName.startsWith('powershell') || lowerName.startsWith('pwsh') || lowerName === 'sample-windows-processes.ps1') {
    return 'sampler'
  }
  if (lowerName.startsWith('claude-sidecar')) {
    // The same image hosts multiple modes. Inspect only the positional
    // mode after argv[0], never the prompt or a later --app-root value.
    return /^\s*(?:"[^"]+"|\S+)\s+(?:"cli"|cli)(?=\s|$)/.test(lowerCmd) ? 'cli' : 'service'
  }
  if (lowerCmd.includes('--type=renderer')) return 'renderer'
  if (lowerCmd.includes('--type=gpu-process')) return 'gpu'
  if (lowerCmd.includes('--type=utility') || lowerCmd.includes('--type=zygote')) return 'utility'
  if (lowerName.includes('sidecar')) return 'service'
  if (lowerName.includes('cloudflared') || lowerName.includes('agent-desktop')) return 'helper'
  if (lowerName === 'rg.exe' || lowerName === 'rg' || lowerName === 'conhost.exe' || lowerName === 'openconsole.exe') {
    return 'helper'
  }
  if (lowerName.includes('claude') || lowerName.includes('codex')) return 'cli'
  if (
    lowerName === 'cloudspire.exe' ||
    lowerName === 'electron.exe' ||
    lowerCmd.includes('electron-dist') ||
    lowerCmd.includes('app.asar')
  ) {
    if (lowerCmd.includes('--type=')) return 'utility'
    return 'main'
  }
  if (lowerName === 'node.exe' || lowerName === 'bun.exe' || lowerName === 'bun') return 'cli'
  return 'other'
}

function emptyClassTotals(): Record<ProcessClass, ClassTotals> {
  return Object.fromEntries(
    PROCESS_CLASSES.map(cls => [cls, { count: 0, privateBytes: 0, workingSetBytes: 0 }]),
  ) as Record<ProcessClass, ClassTotals>
}

function processKey(process: ProcessSample): string {
  return `${process.pid}:${process.created}`
}

/**
 * Tracks process-tree membership across snapshots. A process joins the tree
 * when it is the root or its parent is already a member, and stays a member
 * after exiting so cumulative CPU and peak accounting include short-lived
 * helpers. PID reuse is distinguished by creation time.
 */
export class ProcessTreeTracker {
  private readonly rootPids: ReadonlySet<number>
  private readonly members = new Set<string>()
  private readonly rootKeys = new Map<number, string>()
  private previousPids = new Set<number>()
  private readonly lastCpu = new Map<string, number>()
  private readonly lastRead = new Map<string, number>()
  private readonly lastWrite = new Map<string, number>()

  constructor(rootPid: number | readonly number[]) {
    this.rootPids = new Set(Array.isArray(rootPid) ? rootPid : [rootPid])
  }

  push(snapshot: ProcessSnapshot, excludePids: ReadonlySet<number> = new Set()): TreeSample {
    // A PID can be recycled many times during a soak. Only the first root
    // identity is trusted. A child can outlive its parent between snapshots,
    // but a different live owner of that PID must not inherit membership.
    const current = new Map(snapshot.processes.map(p => [p.pid, p]))
    const livePids = new Set<number>()
    for (const p of snapshot.processes) {
      if (this.rootPids.has(p.pid) && !this.rootKeys.has(p.pid)) this.rootKeys.set(p.pid, processKey(p))
    }
    // Iterate until no new member is discovered: parents can appear in any
    // order inside one Win32_Process snapshot.
    let added = true
    while (added) {
      added = false
      for (const process of snapshot.processes) {
        if (excludePids.has(process.pid)) continue
        const key = processKey(process)
        if (livePids.has(process.pid)) continue
        const parent = current.get(process.ppid)
        const fromTree = parent
          ? livePids.has(parent.pid) && !(Date.parse(parent.created) > Date.parse(process.created))
          : this.previousPids.has(process.ppid)
        if (this.members.has(key) || this.rootKeys.get(process.pid) === key || fromTree) {
          this.members.add(key)
          livePids.add(process.pid)
          added = true
        }
      }
    }

    this.previousPids = livePids
    const byClass = emptyClassTotals()
    const included: TreeSample['processes'] = []
    let privateBytes = 0
    let workingSetBytes = 0
    let handles = 0
    let threads = 0
    let readBytes = 0
    let writeBytes = 0
    for (const process of snapshot.processes) {
      if (excludePids.has(process.pid)) continue
      const key = processKey(process)
      if (!this.members.has(key)) continue
      const cls = classifyProcess(process.name, process.cmd)
      if (cls === 'sampler') continue
      const priorCpu = this.lastCpu.get(key) ?? 0
      const cpu = Math.max(priorCpu, process.cpu)
      this.lastCpu.set(key, cpu)
      const priorRead = this.lastRead.get(key) ?? 0
      const read = Math.max(priorRead, process.read)
      this.lastRead.set(key, read)
      const priorWrite = this.lastWrite.get(key) ?? 0
      const write = Math.max(priorWrite, process.write)
      this.lastWrite.set(key, write)
      privateBytes += process.private
      workingSetBytes += process.ws
      handles += process.handles
      threads += process.threads
      byClass[cls].count += 1
      byClass[cls].privateBytes += process.private
      byClass[cls].workingSetBytes += process.ws
      included.push({
        pid: process.pid,
        ppid: process.ppid,
        name: process.name,
        cls,
        privateBytes: process.private,
        workingSetBytes: process.ws,
        cpuSeconds: cpu,
        readBytes: read,
        writeBytes: write,
        handles: process.handles,
        threads: process.threads,
      })
    }
    let cpuSeconds = 0
    for (const cpu of this.lastCpu.values()) cpuSeconds += cpu
    // Exited processes still contributed I/O to the measurement window.
    for (const read of this.lastRead.values()) readBytes += read
    for (const write of this.lastWrite.values()) writeBytes += write
    return {
      t: snapshot.t,
      wall: snapshot.wall,
      privateBytes,
      workingSetBytes,
      handles,
      threads,
      processCount: included.length,
      cpuSeconds,
      readBytes,
      writeBytes,
      byClass,
      processes: included,
    }
  }
}

export function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!
}

/**
 * Summarises a run of tree samples. `steadyWindowSeconds` selects the trailing
 * window for steady-state medians; `startT`/`endT` select the CPU/I/O window.
 */
export function summarizeTreeSamples(
  samples: TreeSample[],
  options: {
    steadyWindowSeconds?: number
    cores?: number
    steadySkipInitialSeconds?: number
    cpuSteadyWindowOnly?: boolean
  } = {},
): TreeSummary {
  if (samples.length === 0) throw new Error('cannot summarize an empty sample set')
  const cores = options.cores ?? cpus().length
  const wallStart = samples[0]!.wall
  const wallEnd = samples[samples.length - 1]!.wall
  const windowSeconds = Math.max(0, (wallEnd - wallStart) / 1000)
  const windowSamples = (options.steadyWindowSeconds ?? windowSeconds) > 0
    ? samples.filter(sample => {
        const fromStart = (sample.wall - wallStart) / 1000
        const fromEnd = (wallEnd - sample.wall) / 1000
        const skip = options.steadySkipInitialSeconds ?? 0
        return fromStart >= skip && fromEnd <= (options.steadyWindowSeconds ?? windowSeconds)
      })
    : samples
  const steady = windowSamples.length > 0 ? windowSamples : samples
  let peakPrivateBytes = 0
  let peakWorkingSetBytes = 0
  let processCountMax = 0
  let handlesMax = 0
  let threadsMax = 0
  const byClassPeak: TreeSummary['byClassPeak'] = {}
  for (const sample of samples) {
    peakPrivateBytes = Math.max(peakPrivateBytes, sample.privateBytes)
    peakWorkingSetBytes = Math.max(peakWorkingSetBytes, sample.workingSetBytes)
    processCountMax = Math.max(processCountMax, sample.processCount)
    handlesMax = Math.max(handlesMax, sample.handles)
    threadsMax = Math.max(threadsMax, sample.threads)
    for (const cls of PROCESS_CLASSES) {
      const totals = sample.byClass[cls]
      if (!totals || totals.count === 0) continue
      const entry = byClassPeak[cls] ?? { privateBytes: 0, workingSetBytes: 0, maxCount: 0 }
      entry.privateBytes = Math.max(entry.privateBytes, totals.privateBytes)
      entry.workingSetBytes = Math.max(entry.workingSetBytes, totals.workingSetBytes)
      entry.maxCount = Math.max(entry.maxCount, totals.count)
      byClassPeak[cls] = entry
    }
  }
  const cpuSource = options.cpuSteadyWindowOnly && steady.length >= 2 ? steady : samples
  const steadyProcessCountMax = cpuSource.reduce((max, sample) => Math.max(max, sample.processCount), 0)
  const cpuWallSeconds = Math.max(0, (cpuSource[cpuSource.length - 1]!.wall - cpuSource[0]!.wall) / 1000)
  const cpuStart = cpuSource[0]!.cpuSeconds
  const cpuEnd = cpuSource[cpuSource.length - 1]!.cpuSeconds
  const cpuSecondsDelta = Math.max(0, cpuEnd - cpuStart)
  const readBytes = Math.max(0, cpuSource[cpuSource.length - 1]!.readBytes - cpuSource[0]!.readBytes)
  const writeBytes = Math.max(0, cpuSource[cpuSource.length - 1]!.writeBytes - cpuSource[0]!.writeBytes)
  return {
    samples: samples.length,
    windowSeconds,
    cores,
    peakPrivateBytes,
    peakWorkingSetBytes,
    steadyPrivateBytesMedian: Math.round(median(steady.map(sample => sample.privateBytes))),
    steadyWorkingSetBytesMedian: Math.round(median(steady.map(sample => sample.workingSetBytes))),
    cpuPercent: cpuWallSeconds > 0 ? (cpuSecondsDelta / cpuWallSeconds / cores) * 100 : 0,
    cpuSecondsDelta,
    readBytes,
    writeBytes,
    processCountMax: options.cpuSteadyWindowOnly ? steadyProcessCountMax : processCountMax,
    handlesMax,
    threadsMax,
    byClassPeak,
  }
}

export type SamplerHandle = {
  tracker: ProcessTreeTracker
  rootPid: number
  startedAt: number
  /** Stops the sampler and resolves with every tree sample collected. */
  stop(): Promise<TreeSample[]>
  /** Snapshot of samples collected so far without stopping. */
  current(): TreeSample[]
  /** Optional raw snapshots for evidence. */
  rawSnapshots(): ProcessSnapshot[]
  measurementIssues(): string[]
}

export type StartSamplerOptions = {
  rootPid: number
  /** Optional multi-root list sampled together at the exact same timestamp (§5.1). */
  rootPids?: number[]
  intervalMs?: number
  fastIntervalMs?: number
  fastForMs?: number
  maxDurationMs?: number
  excludePids?: number[]
}

/** Spawns the external sampler and turns its JSON lines into tree samples. */
export function startProcessTreeSampler(options: StartSamplerOptions): SamplerHandle {
  const rootPid = options.rootPid
  const trackedRoots = options.rootPids?.length ? options.rootPids : [rootPid]
  const trackedRootSet = new Set(trackedRoots)
  const exclude = new Set<number>([process.pid, options.rootPid ? process.ppid : 0, ...(options.excludePids ?? [])])
  const sanitizedExclude = new Set([...exclude].filter(pid => pid > 0 && !trackedRootSet.has(pid)))
  const tracker = new ProcessTreeTracker(trackedRoots)
  const samples: TreeSample[] = []
  const raw: ProcessSnapshot[] = []
  const measurementIssues: string[] = []
  const startedAt = Date.now()
  const scriptPath = join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'sample-windows-processes.ps1')
  let child: ChildProcess | undefined
  let stopReading: (() => void) | undefined
  const done = new Promise<void>(resolveDone => {
    if (process.platform === 'win32') {
      const args = [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        '-RootPid',
        String(rootPid),
        '-IntervalMs',
        String(options.intervalMs ?? 1000),
        '-FastIntervalMs',
        String(options.fastIntervalMs ?? 200),
        '-FastForMs',
        String(options.fastForMs ?? 0),
        '-MaxDurationMs',
        String(options.maxDurationMs ?? 0),
      ]
      child = spawn('powershell.exe', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      const reader = createInterface({ input: child.stdout! })
      reader.on('line', line => {
        if (!line.trim().startsWith('{')) return
        try {
          const snapshot = JSON.parse(line) as ProcessSnapshot
          if (!Array.isArray(snapshot.processes)) return
          raw.push(snapshot)
          const treeSample = tracker.push(snapshot, sanitizedExclude)
          samples.push(treeSample)
          if (snapshot.error) measurementIssues.push(snapshot.error)
          if (!snapshot.measurement || snapshot.measurement.privateWorkingSetSource !== 'Win32_PerfRawData_PerfProc_Process.WorkingSetPrivate') {
            measurementIssues.push('Windows Private Working Set measurement is missing')
          } else {
            if (snapshot.measurement.error) measurementIssues.push(snapshot.measurement.error)
            const includedPids = new Set(treeSample.processes.map(process => process.pid))
            const missing = snapshot.measurement.missingPids.filter(pid => includedPids.has(pid))
            if (missing.length > 0) measurementIssues.push(`Private Working Set missing for measured PIDs: ${missing.join(',')}`)
          }
        } catch (error) {
          measurementIssues.push(`Invalid process sample: ${String(error)}`)
        }
      })
      stopReading = () => reader.close()
      child.once('exit', () => resolveDone())
      child.once('error', () => resolveDone())
    } else {
      let stopped = false
      const loop = async () => {
        while (!stopped) {
          const snapshot = await sampleProcfs(rootPid)
          raw.push(snapshot)
          samples.push(tracker.push(snapshot, sanitizedExclude))
          await new Promise(done => setTimeout(done, options.intervalMs ?? 1000))
        }
        resolveDone()
      }
      stopReading = () => { stopped = true }
      void loop()
    }
  })
  return {
    tracker,
    rootPid,
    startedAt,
    current: () => samples,
    rawSnapshots: () => raw,
    measurementIssues: () => [...new Set(measurementIssues)],
    stop: async () => {
      stopReading?.()
      if (child && child.exitCode === null) {
        child.kill()
      }
      await done
      return samples
    },
  }
}

async function sampleProcfs(rootPid: number): Promise<ProcessSnapshot> {
  const wall = Date.now()
  const processes: ProcessSample[] = []
  const entries = await readdir('/proc').catch(() => [] as string[])
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue
    const pid = Number(entry)
    try {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
      const closeParen = stat.lastIndexOf(')')
      const name = stat.slice(stat.indexOf('(') + 1, closeParen)
      const fields = stat.slice(closeParen + 2).split(' ')
      const ppid = Number(fields[1])
      const ticks = Number(fields[11]) + Number(fields[12])
      const rssPages = Number(fields[21])
      const cmdline = (await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')).replace(/\0/g, ' ').trim()
      const pageSize = 4096
      const cpuSeconds = ticks / 100
      processes.push({
        pid,
        ppid,
        name,
        cmd: cmdline,
        created: '',
        ws: rssPages * pageSize,
        private: rssPages * pageSize,
        handles: 0,
        threads: Number(fields[17]),
        cpu: cpuSeconds,
        read: 0,
        write: 0,
      })
    } catch {
      // Process exited between readdir and read.
    }
  }
  return { t: 0, wall, root: rootPid, processes }
}
