import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { compareReports, renderCompareMarkdown } from './compare-benchmarks'
import { median, type TreeSummary } from './process-tree-sampler'
import { gitInfo, type BenchmarkRunReport, type Metric, type ScenarioResult, type Assertion } from './offline-benchmark'

const SCENARIOS = ['S2-index', 'S2-session-open', 'S3-turn-checkpoints'] as const

type Label = 'candidate' | 'baseline'
type RunnerOptions = {
  baselineRoot: string
  candidateRoot: string
  fixture: string
  fixture100k?: string
  out: string
  processRounds: number
  rounds: number
  warmup: number
}

function positiveInteger(value: string | undefined, fallback: number) {
  const parsed = value === undefined ? fallback : Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(`Expected a positive integer, received ${value}`)
  return parsed
}

export function parseInterleavedArgs(argv: string[]): RunnerOptions {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index]!
    if (!key.startsWith('--')) throw new Error(`Unknown argument: ${key}`)
    const value = argv[++index]
    if (value === undefined) throw new Error(`${key} requires a value`)
    values.set(key, value)
  }
  const options: RunnerOptions = {
    baselineRoot: resolve(values.get('--baseline-root') ?? ''),
    candidateRoot: resolve(values.get('--candidate-root') ?? process.cwd()),
    fixture: resolve(values.get('--fixture') ?? ''),
    fixture100k: values.has('--fixture-100k') ? resolve(values.get('--fixture-100k')!) : undefined,
    out: resolve(values.get('--out') ?? ''),
    processRounds: positiveInteger(values.get('--process-rounds'), 5),
    rounds: positiveInteger(values.get('--rounds'), 5),
    warmup: positiveInteger(values.get('--warmup'), 1),
  }
  if (options.processRounds < 5 || options.rounds < 5) throw new Error('G7 requires at least five process runs and five measured rounds')
  for (const path of [options.baselineRoot, options.candidateRoot, options.fixture, ...(options.fixture100k ? [options.fixture100k] : [])]) {
    if (!existsSync(path)) throw new Error(`Required path is missing: ${path}`)
  }
  return options
}

function aggregateProcess(summaries: TreeSummary[]): TreeSummary | undefined {
  if (summaries.length === 0) return undefined
  const scalar = (key: keyof TreeSummary) => median(summaries.map(summary => Number(summary[key])))
  const byClassPeak: TreeSummary['byClassPeak'] = {}
  for (const cls of new Set(summaries.flatMap(summary => Object.keys(summary.byClassPeak)))) {
    const entries = summaries.flatMap(summary => summary.byClassPeak[cls] ? [summary.byClassPeak[cls]!] : [])
    byClassPeak[cls] = {
      privateBytes: scalarEntries(entries, 'privateBytes'),
      workingSetBytes: scalarEntries(entries, 'workingSetBytes'),
      maxCount: scalarEntries(entries, 'maxCount'),
    }
  }
  return {
    samples: summaries.reduce((sum, summary) => sum + summary.samples, 0),
    windowSeconds: summaries.reduce((sum, summary) => sum + summary.windowSeconds, 0),
    cores: summaries[0]!.cores,
    peakPrivateBytes: scalar('peakPrivateBytes'),
    peakWorkingSetBytes: scalar('peakWorkingSetBytes'),
    steadyPrivateBytesMedian: scalar('steadyPrivateBytesMedian'),
    steadyWorkingSetBytesMedian: scalar('steadyWorkingSetBytesMedian'),
    cpuPercent: scalar('cpuPercent'),
    cpuSecondsDelta: scalar('cpuSecondsDelta'),
    readBytes: scalar('readBytes'),
    writeBytes: scalar('writeBytes'),
    processCountMax: scalar('processCountMax'),
    handlesMax: scalar('handlesMax'),
    threadsMax: scalar('threadsMax'),
    byClassPeak,
  }
}

function scalarEntries(entries: Array<{ privateBytes: number; workingSetBytes: number; maxCount: number }>, key: 'privateBytes' | 'workingSetBytes' | 'maxCount') {
  return median(entries.map(entry => entry[key]))
}

export function aggregateRuns(label: Label, runs: BenchmarkRunReport[], processRuns: number): BenchmarkRunReport {
  if (runs.length !== processRuns) throw new Error(`${label} has ${runs.length} runs; expected ${processRuns}`)
  const first = runs[0]!
  if (runs.some(run => run.commit !== first.commit || run.options.rounds !== first.options.rounds)) {
    throw new Error(label + ' has inconsistent commits or round counts')
  }
  const last = structuredClone(runs.at(-1)!)
  last.label = label
  last.startedAt = first.startedAt
  last.finishedAt = new Date().toISOString()
  last.assertions = []
  last.scenarios = {}
  for (const scenarioName of SCENARIOS) {
    const source = runs.map(run => run.scenarios[scenarioName]).filter((scenario): scenario is ScenarioResult => Boolean(scenario))
    if (source.length !== runs.length) throw new Error(`${label}/${scenarioName} is missing from one or more runs`)
    const metricNames = new Set(source.flatMap(scenario => Object.keys(scenario.metrics)))
    const metrics: Record<string, Metric> = {}
    for (const metricName of metricNames) {
      const entries = source.map(scenario => scenario.metrics[metricName])
      if (entries.some(entry => !entry)) throw new Error(`${label}/${scenarioName}/${metricName} is missing`)
      const samples = entries.flatMap(entry => entry!.samples)
      if (samples.length !== runs.length * first.options.rounds && !metricName.startsWith('request:') && !['peakPrivateBytes', 'peakWorkingSetBytes'].includes(metricName)) {
        // Local-index listMaxMs intentionally reports only its measured maximum.
        if (samples.length === 0) throw new Error(`${label}/${scenarioName}/${metricName} has no samples`)
      }
      const sampleMedian = median(samples)
      metrics[metricName] = {
        value: samples.length ? sampleMedian : null,
        unit: entries[0]!.unit,
        direction: entries[0]!.direction,
        samples,
        note: `median of ${samples.length} measured samples from ${runs.length} interleaved process runs`,
      }
    }
    const assertions: Assertion[] = [...new Set(source.flatMap(scenario => scenario.assertions.map(assertion => assertion.name)))].map(name => ({
      name,
      ok: source.every(scenario => scenario.assertions.some(assertion => assertion.name === name && assertion.ok)),
      detail: `${source.length} process runs`,
    }))
    const scenario: ScenarioResult = {
      status: source.every(entry => entry.status === 'passed') && assertions.every(assertion => assertion.ok) ? 'passed' : 'failed',
      assertions,
      metrics,
      requiredProcessClasses: [...new Set(source.flatMap(entry => entry.requiredProcessClasses ?? []))],
      extra: {
        aggregation: 'median of valid measured samples; process peak is median of per-process peaks',
        processRuns: runs.length,
        individualRuns: runs.map((run, index) => ({ sequence: index + 1, startedAt: run.startedAt, finishedAt: run.finishedAt, commit: run.commit })),
      },
    }
    const process = aggregateProcess(source.flatMap(entry => entry.process ? [entry.process] : []))
    if (process) scenario.process = process
    last.scenarios[scenarioName] = scenario
    for (const assertion of assertions) last.assertions.push({ scenario: scenarioName, ...assertion })
  }
  return last
}

async function execute(label: Label, sequence: number, options: RunnerOptions) {
  const root = label === 'baseline' ? options.baselineRoot : options.candidateRoot
  const { sha } = gitInfo(root)
  if (!/^[a-f0-9]{40}$/i.test(sha)) throw new Error('Cannot identify checkout: ' + root)
  const runOut = join(options.out, 'runs', `${String(sequence).padStart(2, '0')}-${label}`)
  mkdirSync(runOut, { recursive: true })
  const args = [
    join(root, 'scripts', 'perf', 'offline-benchmark.ts'),
    '--label', label,
    '--commit', sha,
    '--scenarios', SCENARIOS.join(','),
    '--fixture', options.fixture,
    ...(options.fixture100k ? ['--fixture-100k', options.fixture100k] : []),
    '--out', runOut,
    '--rounds', String(options.rounds),
    '--warmup', String(options.warmup),
  ]
  const startedAt = new Date().toISOString()
  const exitCode = await new Promise<number>((resolveExit, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.once('error', reject)
    child.once('exit', code => {
      writeFileSync(join(runOut, 'stdout.log'), stdout)
      writeFileSync(join(runOut, 'stderr.log'), stderr)
      resolveExit(code ?? -1)
    })
  })
  const reportPath = join(runOut, 'run.json')
  if (exitCode !== 0 || !existsSync(reportPath)) throw new Error(`${label} sequence ${sequence} failed with exit ${exitCode}; see ${runOut}`)
  const report = JSON.parse(readFileSync(reportPath, 'utf8')) as BenchmarkRunReport
  if (report.assertions.some(assertion => !assertion.ok) || SCENARIOS.some(name => report.scenarios[name]?.status !== 'passed')) {
    throw new Error(`${label} sequence ${sequence} contains failed assertions; see ${runOut}`)
  }
  return {
    label,
    sequence,
    root,
    startedAt,
    finishedAt: new Date().toISOString(),
    exitCode,
    args,
    report,
  }
}

export async function main() {
  const options = parseInterleavedArgs(process.argv.slice(2))
  mkdirSync(options.out, { recursive: true })
  const schedule: Label[] = []
  while (schedule.filter(label => label === 'candidate').length < options.processRounds || schedule.filter(label => label === 'baseline').length < options.processRounds) {
    for (const label of ['candidate', 'baseline', 'baseline', 'candidate'] as const) {
      if (schedule.filter(item => item === label).length < options.processRounds) schedule.push(label)
    }
  }
  const results: Array<Awaited<ReturnType<typeof execute>>> = []
  for (const [index, label] of schedule.entries()) {
    console.log(`[interleaved] ${index + 1}/${schedule.length}: ${label}`)
    results.push(await execute(label, index + 1, options))
    writeFileSync(join(options.out, 'progress.json'), `${JSON.stringify({ options, schedule, completed: results.map(({ report, ...result }) => ({ ...result, report: join(options.out, 'runs', `${String(result.sequence).padStart(2, '0')}-${result.label}`, 'run.json') })) }, null, 2)}\n`)
  }
  const baseline = aggregateRuns('baseline', results.filter(result => result.label === 'baseline').map(result => result.report), options.processRounds)
  const candidate = aggregateRuns('candidate', results.filter(result => result.label === 'candidate').map(result => result.report), options.processRounds)
  mkdirSync(join(options.out, 'baseline'), { recursive: true })
  mkdirSync(join(options.out, 'candidate'), { recursive: true })
  writeFileSync(join(options.out, 'baseline', 'run.json'), `${JSON.stringify(baseline, null, 2)}\n`)
  writeFileSync(join(options.out, 'candidate', 'run.json'), `${JSON.stringify(candidate, null, 2)}\n`)
  const comparison = compareReports(baseline, candidate, { requireScenarios: [...SCENARIOS] })
  writeFileSync(join(options.out, 'compare.json'), `${JSON.stringify(comparison, null, 2)}\n`)
  writeFileSync(join(options.out, 'compare.md'), renderCompareMarkdown(comparison))
  console.log(`[interleaved] completed; valid=${comparison.valid}`)
  if (!comparison.valid) process.exitCode = 1
}

if (import.meta.main) await main()
