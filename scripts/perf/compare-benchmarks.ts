/**
 * Offline benchmark comparator (W0).
 *
 * Consumes a baseline run.json and a candidate run.json produced by
 * scripts/perf/offline-benchmark.ts. Missing inputs, wrong schema versions,
 * missing samples, missing process breakdowns, failed assertions and
 * regressions (worse than the allowed percentage) all return a non-zero exit
 * code. Baseline zero values report the absolute change instead of dividing.
 *
 *   bun run scripts/perf/compare-benchmarks.ts \
 *     --baseline artifacts/perf/<sha>/baseline/run.json \
 *     --candidate artifacts/perf/<sha>/candidate/run.json \
 *     --builds artifacts/perf/<sha>/builds.json \
 *     --out artifacts/perf/<sha>
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { PackagedBuild } from './packaged-build'
import { dirname, join } from 'node:path'
import {
  BENCHMARK_NAME,
  BENCHMARK_SCHEMA_VERSION,
  type Assertion,
  type BenchmarkRunReport,
  type Metric,
  type ScenarioResult,
} from './offline-benchmark.js'

export type CompareError = {
  code: 'missing-input' | 'invalid-json' | 'wrong-version' | 'invalid-metadata' | 'mismatched-input' | 'missing-sample' | 'missing-process' | 'assertion-failed' | 'regression'
  message: string
  scenario?: string
  metric?: string
  detail?: unknown
}

export type ComparisonRow = {
  scenario: string
  metric: string
  unit: string
  direction: Metric['direction']
  baseline: number | null
  candidate: number | null
  absoluteChange: number | null
  changePercent: number | null
  zeroBaseline: boolean
  improvementPercent: number | null
  status: 'improved' | 'regressed' | 'unchanged' | 'absolute' | 'missing'
  thresholdPercent: number
  withinThreshold: boolean
}

export type CompareResult = {
  schemaVersion: 1
  baseline: { path: string; label: string; commit: string }
  candidate: { path: string; label: string; commit: string }
  thresholdPercent: number
  valid: boolean
  errors: CompareError[]
  rows: ComparisonRow[]
  scenarioStatus: Record<string, { status: string; assertionsFailed: number; missingProcessClasses: string[] }>
}

export type CompareOptions = {
  builds?: Record<'baseline' | 'candidate', Required<PackagedBuild>>
  baselinePath: string
  candidatePath: string
  outDir?: string
  maxRegressionPercent?: number
  requireScenarios?: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function checkReportShape(report: unknown): report is BenchmarkRunReport {
  return isRecord(report) && isRecord(report.scenarios) && isRecord(report.options) && Array.isArray(report.assertions)
}

function scenarioProcessMissing(scenario: ScenarioResult): string[] {
  const required = scenario.requiredProcessClasses ?? []
  if (required.length === 0) return []
  const missing: string[] = []
  const process = scenario.process
  if (!process || typeof process.processCountMax !== 'number' || process.processCountMax < 1) {
    return ['tree']
  }
  const peaks = process.byClassPeak ?? {}
  for (const cls of required) {
    const entry = (peaks as Record<string, { maxCount?: number } | undefined>)[cls]
    if (!entry || typeof entry.maxCount !== 'number' || entry.maxCount < 1) missing.push(cls)
  }
  return missing
}

/**
 * Pure comparison core. Feeding synthetic reports exercises every negative
 * case without spawning real benchmarks.
 */
export function compareReports(
  baseline: BenchmarkRunReport,
  candidate: BenchmarkRunReport,
  options: Partial<CompareOptions> = {},
): CompareResult {
  const threshold = options.maxRegressionPercent ?? 10
  const errors: CompareError[] = []
  const rows: ComparisonRow[] = []
  const scenarioStatus: CompareResult['scenarioStatus'] = {}

  const validateVersion = (report: BenchmarkRunReport, role: 'baseline' | 'candidate') => {
    if (report.schemaVersion !== BENCHMARK_SCHEMA_VERSION || report.benchmark !== BENCHMARK_NAME) {
      errors.push({
        code: 'wrong-version',
        message: `${role} report has schemaVersion=${String(report.schemaVersion)} benchmark=${String(report.benchmark)}; expected ${BENCHMARK_SCHEMA_VERSION}/${BENCHMARK_NAME}`,
      })
    }
    if (report.assertions?.some(assertion => assertion.ok !== true)) {
      errors.push({ code: 'assertion-failed', message: role + ' failed a report-level assertion' })
    }
    const commit = typeof report.commit === 'string' ? report.commit.trim() : ''
    if (report.scenarios?.S0 || report.scenarios?.S1) {
      const pin = options.builds?.[role]
      if (!pin || !/^[a-f0-9]{40}$/i.test(commit) || pin.commit !== commit ||
          report.build?.commit !== commit ||
          !(['packageSha256', 'runtimeSha256'] as const).every(key =>
            typeof pin[key] === 'string' && /^[a-f0-9]{64}$/i.test(pin[key]) &&
            typeof report.build?.[key] === 'string' && report.build[key].toLowerCase() === pin[key].toLowerCase())) {
        errors.push({ code: 'invalid-metadata', message: role + ' commit, installer or extracted runtime does not match --builds' })
      }
    }
    if (!commit || !/^[0-9a-f]{6,40}$/i.test(commit)) {
      errors.push({
        code: 'invalid-metadata',
        message: `${role} report has invalid or placeholder commit identity: ${JSON.stringify(report.commit ?? '')}`,
      })
    }
  }
  validateVersion(baseline, 'baseline')
  validateVersion(candidate, 'candidate')

  for (const option of ['seed', 'rounds', 'warmup', 'cold', 'warmCache'] as const) {
    if (baseline.options?.[option] !== candidate.options?.[option]) {
      errors.push({
        code: 'mismatched-input',
        message: `benchmark option ${option} differs: ${String(baseline.options?.[option])} != ${String(candidate.options?.[option])}`,
      })
    }
  }
  for (const fixtureName of new Set([...Object.keys(baseline.fixtures ?? {}), ...Object.keys(candidate.fixtures ?? {})])) {
    const baselineFixture = baseline.fixtures?.[fixtureName]
    const candidateFixture = candidate.fixtures?.[fixtureName]
    if (!baselineFixture || !candidateFixture || baselineFixture.sha256 !== candidateFixture.sha256 || baselineFixture.records !== candidateFixture.records) {
      errors.push({
        code: 'mismatched-input',
        message: `fixture ${fixtureName} is missing or differs between baseline and candidate`,
        detail: { baseline: baselineFixture ?? null, candidate: candidateFixture ?? null },
      })
    }
  }

  const requiredScenarios = options.requireScenarios ?? [...new Set([
    ...Object.keys(baseline.scenarios ?? {}), ...Object.keys(candidate.scenarios ?? {}),
    ...(baseline.options.scenarios ?? []).filter(name => name === 'S0' || name === 'S1'),
    ...(candidate.options.scenarios ?? []).filter(name => name === 'S0' || name === 'S1'),
  ])]
  if (!requiredScenarios.length) errors.push({ code: 'missing-sample', message: 'no scenarios recorded' })
  for (const scenarioName of requiredScenarios) {
    const baselineScenario = baseline.scenarios?.[scenarioName]
    const candidateScenario = candidate.scenarios?.[scenarioName]
    if (!baselineScenario) {
      errors.push({ code: 'missing-sample', message: `baseline is missing scenario ${scenarioName}`, scenario: scenarioName })
      continue
    }
    if (!candidateScenario) {
      errors.push({ code: 'missing-sample', message: `candidate is missing scenario ${scenarioName}`, scenario: scenarioName })
      continue
    }
    const failedAssertions: Assertion[] = [
      ...(baselineScenario.assertions ?? []).filter(item => !item.ok),
      ...(candidateScenario.assertions ?? []).filter(item => !item.ok),
    ]
    const missingBaseline = scenarioProcessMissing(baselineScenario)
    const missingCandidate = scenarioProcessMissing(candidateScenario)
    scenarioStatus[scenarioName] = {
      status: candidateScenario.status,
      assertionsFailed: failedAssertions.length,
      missingProcessClasses: missingCandidate,
    }
    if (failedAssertions.length > 0 || baselineScenario.status !== 'passed' || candidateScenario.status !== 'passed') {
      errors.push({
        code: 'assertion-failed',
        message: `scenario ${scenarioName} has failed assertions`,
        scenario: scenarioName,
        detail: {
          baselineStatus: baselineScenario.status,
          candidateStatus: candidateScenario.status,
          failed: failedAssertions.map(item => ({ name: item.name, detail: item.detail })),
          reason: candidateScenario.reason ?? baselineScenario.reason,
        },
      })
    }
    if (missingBaseline.length > 0) {
      errors.push({ code: 'missing-process', message: `baseline scenario ${scenarioName} is missing process breakdown: ${missingBaseline.join(', ')}`, scenario: scenarioName, detail: missingBaseline })
    }
    if (missingCandidate.length > 0) {
      errors.push({ code: 'missing-process', message: `candidate scenario ${scenarioName} is missing process breakdown: ${missingCandidate.join(', ')}`, scenario: scenarioName, detail: missingCandidate })
    }

    const validateRoundIntegrity = (
      role: 'baseline' | 'candidate',
      report: BenchmarkRunReport,
      scenario: ScenarioResult,
    ) => {
      const declaredRounds = report.options?.rounds
      const extra = isRecord(scenario.extra) ? scenario.extra : null
      if (scenarioName === 'S0') {
        for (const name of ['readyMedianMs', 'firstReplyMs', 'peakPrivateBytes']) {
          if (!scenario.metrics?.[name]) errors.push({ code: 'missing-sample', scenario: scenarioName, message: role + ' S0 missing ' + name })
        }
        const rounds = Array.isArray(extra?.rounds) ? extra.rounds : []
        const measured = rounds.filter(item => isRecord(item) && item.phase === 'measured')
        if (!Number.isSafeInteger(declaredRounds) || declaredRounds < 1 ||
            measured.length !== declaredRounds || rounds.length !== declaredRounds + report.options.warmup ||
            rounds.some((item, index) => !isRecord(item) || item.round !== index + 1 ||
              item.phase !== (index < report.options.warmup ? 'warmup' : 'measured')) ||
            measured.some((item, index) => item.round !== report.options.warmup + index + 1 ||
              !Number.isSafeInteger(item.samples) || item.samples < 1)) {
          errors.push({ code: 'missing-sample', scenario: scenarioName, message: role + ' S0 missing or incomplete measured rounds' })
        }
        for (const [name, metric] of Object.entries(scenario.metrics ?? {})) {
          if (metric?.samples?.length !== declaredRounds) {
            errors.push({ code: 'missing-sample', scenario: scenarioName, metric: name, message: role + ' S0 sample count mismatch for ' + name })
          }
        }
      }
      if (scenarioName === 'S1') {
        for (const key of ['normal', 'minimized']) {
          const durationKey = key === 'normal' ? 'idleSeconds' : 'minimizedSeconds'
          const seconds = extra?.[durationKey]
          if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 ||
              seconds !== baselineScenario.extra?.[durationKey]) {
            errors.push({ code: 'mismatched-input', scenario: scenarioName, message: role + ' S1 invalid or mismatched ' + durationKey })
          }
          const summary = extra?.[key]
          if (!isRecord(summary) || !Number.isSafeInteger(summary.samples) || Number(summary.samples) < 3 ||
              typeof summary.windowSeconds !== 'number' || !Number.isFinite(summary.windowSeconds) ||
              summary.windowSeconds < Number(seconds) - 3) {
            errors.push({ code: 'missing-sample', scenario: scenarioName, message: role + ' S1 incomplete ' + key + ' sampling' })
          }
        }
        const minimize = isRecord(extra?.minimize) ? extra.minimize : null
        if (minimize?.ok !== true || minimize.wasIconicBefore !== false || minimize.isIconicAfter !== true || minimize.isIconicAtEnd !== true) {
          errors.push({
            code: 'assertion-failed',
            message: `${role} scenario S1 minimized window state was not verified iconic`,
            scenario: scenarioName,
            detail: minimize,
          })
        }
        const launch = isRecord(extra?.launch) ? extra.launch : null
        const launchErrors = Array.isArray(launch?.errors) ? launch.errors.map(String) : []
        if (launchErrors.some(err => err.includes('Browser.getWindowForTarget') || err.startsWith('minimize:'))) {
          errors.push({
            code: 'assertion-failed',
            message: `${role} scenario S1 recorded minimize errors`,
            scenario: scenarioName,
            detail: launchErrors.filter(err => err.includes('Browser.getWindowForTarget') || err.startsWith('minimize:')),
          })
        }
      }
    }
    validateRoundIntegrity('baseline', baseline, baselineScenario)
    validateRoundIntegrity('candidate', candidate, candidateScenario)

    const baselineMetrics = baselineScenario.metrics ?? {}
    const candidateMetrics = candidateScenario.metrics ?? {}
    for (const [metricName, baselineMetric] of Object.entries(baselineMetrics)) {
      const candidateMetric = candidateMetrics[metricName]
      const missing = (metric: Metric | undefined) => !metric || metric.value === null || metric.value === undefined || !Number.isFinite(metric.value) || !Array.isArray(metric.samples) || metric.samples.length === 0 || metric.samples.some(sample => !Number.isFinite(sample))
      if (missing(baselineMetric) || missing(candidateMetric)) {
        const role = missing(baselineMetric) ? 'baseline' : 'candidate'
        errors.push({
          code: 'missing-sample',
          message: `${role} scenario ${scenarioName} is missing metric ${metricName}`,
          scenario: scenarioName,
          metric: metricName,
        })
        rows.push({
          scenario: scenarioName,
          metric: metricName,
          unit: candidateMetric?.unit ?? baselineMetric.unit,
          direction: candidateMetric?.direction ?? baselineMetric.direction,
          baseline: baselineMetric.value,
          candidate: candidateMetric?.value ?? null,
          absoluteChange: null,
          changePercent: null,
          zeroBaseline: baselineMetric.value === 0,
          improvementPercent: null,
          status: 'missing',
          thresholdPercent: threshold,
          withinThreshold: false,
        })
        continue
      }
      const b = baselineMetric.value
      const c = candidateMetric.value
      const direction = candidateMetric.direction ?? baselineMetric.direction
      const absoluteChange = typeof b === 'number' && typeof c === 'number' ? c - b : null
      if (typeof b !== 'number' || typeof c !== 'number') {
        errors.push({
          code: 'missing-sample',
          message: `${scenarioName}/${metricName} must contain finite numeric values`,
          scenario: scenarioName,
          metric: metricName,
        })
        rows.push({
          scenario: scenarioName, metric: metricName, unit: candidateMetric.unit ?? baselineMetric.unit, direction,
          baseline: b ?? null, candidate: c ?? null, absoluteChange, changePercent: null,
          zeroBaseline: false, improvementPercent: null, status: 'missing', thresholdPercent: threshold, withinThreshold: false,
        })
        continue
      }
      if (b === 0) {
        const worseBy = direction === 'lower' ? c - b : b - c
        const withinThreshold = worseBy <= threshold
        rows.push({
          scenario: scenarioName,
          metric: metricName,
          unit: candidateMetric.unit ?? baselineMetric.unit,
          direction,
          baseline: b,
          candidate: c,
          absoluteChange,
          changePercent: null,
          zeroBaseline: true,
          improvementPercent: null,
          status: 'absolute',
          thresholdPercent: threshold,
          withinThreshold,
        })
        if (!withinThreshold) {
          errors.push({
            code: 'regression',
            message: `${scenarioName}/${metricName} has zero baseline and worsened by ${worseBy} ${baselineMetric.unit} (absolute threshold ${threshold})`,
            scenario: scenarioName,
            metric: metricName,
            detail: { baseline: b, candidate: c, unit: baselineMetric.unit, direction, thresholdAbsolute: threshold },
          })
        }
        continue
      }
      const improvementPercent = direction === 'lower' ? ((b - c) / Math.abs(b)) * 100 : ((c - b) / Math.abs(b)) * 100
      const worseBy = -improvementPercent
      const status: ComparisonRow['status'] = improvementPercent > 0 ? 'improved' : improvementPercent < 0 ? 'regressed' : 'unchanged'
      const withinThreshold = worseBy <= threshold
      rows.push({
        scenario: scenarioName,
        metric: metricName,
        unit: candidateMetric.unit ?? baselineMetric.unit,
        direction,
        baseline: b,
        candidate: c,
        absoluteChange,
        changePercent: improvementPercent,
        zeroBaseline: false,
        improvementPercent,
        status,
        thresholdPercent: threshold,
        withinThreshold,
      })
      if (!withinThreshold && status === 'regressed') {
        errors.push({
          code: 'regression',
          message: `${scenarioName}/${metricName} regressed by ${worseBy.toFixed(2)}% (threshold ${threshold}%): ${b} -> ${c}`,
          scenario: scenarioName,
          metric: metricName,
          detail: { baseline: b, candidate: c, unit: baselineMetric.unit, direction, thresholdPercent: threshold },
        })
      }
    }
  }
  return {
    schemaVersion: 1,
    baseline: {
      path: options.baselinePath ?? '',
      label: baseline.label ?? '',
      commit: baseline.commit ?? '',
    },
    candidate: {
      path: options.candidatePath ?? '',
      label: candidate.label ?? '',
      commit: candidate.commit ?? '',
    },
    thresholdPercent: threshold,
    valid: errors.length === 0,
    errors,
    rows,
    scenarioStatus,
  }
}

export function renderCompareMarkdown(result: CompareResult): string {
  const lines: string[] = []
  lines.push('# Baseline vs candidate comparison')
  lines.push('')
  lines.push(`- Baseline: ${result.baseline.label || 'baseline'} @ ${result.baseline.commit || 'unknown'} (${result.baseline.path})`)
  lines.push(`- Candidate: ${result.candidate.label || 'candidate'} @ ${result.candidate.commit || 'unknown'} (${result.candidate.path})`)
  lines.push(`- Regression threshold: ${result.thresholdPercent}%`)
  lines.push(`- Result: ${result.valid ? 'PASS' : `FAIL (${result.errors.length} issue${result.errors.length === 1 ? '' : 's'})`}`)
  lines.push('')
  lines.push('| Scenario | Metric | Unit | Baseline | Candidate | Change | Change % | Status | Within threshold |')
  lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |')
  const fmt = (value: number | null, unit: string) => {
    if (value === null) return 'n/a'
    if (unit === 'bytes') return Math.abs(value) >= 1048576 ? `${(value / 1048576).toFixed(2)} MiB` : `${value} B`
    if (unit === 'percent') return `${value.toFixed(3)}%`
    if (unit === 'ms') return `${value.toFixed(2)} ms`
    return String(Number.isInteger(value) ? value : value.toFixed(2))
  }
  for (const row of result.rows) {
    const change = row.absoluteChange === null ? 'n/a' : fmt(row.absoluteChange, row.unit)
    const percent = row.changePercent === null ? 'n/a' : `${row.changePercent.toFixed(2)}%`
    lines.push(`| ${row.scenario} | ${row.metric} | ${row.unit} | ${fmt(row.baseline, row.unit)} | ${fmt(row.candidate, row.unit)} | ${change} | ${percent} | ${row.status} | ${row.withinThreshold ? 'yes' : 'no'} |`)
  }
  if (result.errors.length > 0) {
    lines.push('')
    lines.push('## Failures')
    lines.push('')
    for (const error of result.errors) {
      lines.push(`- [${error.code}] ${error.message}`)
    }
  }
  return `${lines.join('\n')}\n`
}

export function parseCompareArgs(argv: string[]) {
  let builds: CompareOptions['builds']
  let baselinePath = ''
  let candidatePath = ''
  let outDir = ''
  let maxRegressionPercent = 10
  const requireScenarios: string[] = []
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (arg === '--baseline') baselinePath = argv[++index] ?? ''
    else if (arg === '--candidate') candidatePath = argv[++index] ?? ''
    else if (arg === '--builds') builds = JSON.parse(readFileSync(argv[++index]!, 'utf8'))
    else if (arg === '--out') outDir = argv[++index] ?? ''
    else if (arg === '--max-regression-percent') {
      maxRegressionPercent = Number(argv[++index])
      if (!Number.isFinite(maxRegressionPercent) || maxRegressionPercent < 0) throw new Error('--max-regression-percent must be >= 0')
    } else if (arg === '--require-scenarios') {
      requireScenarios.push(...(argv[++index] ?? '').split(',').map(item => item.trim()).filter(Boolean))
    } else throw new Error(`Unknown argument: ${arg}`)
  }
  if (!baselinePath || !candidatePath) throw new Error('--baseline and --candidate are required')
  return { builds, baselinePath, candidatePath, outDir, maxRegressionPercent, requireScenarios }
}

export function compareFiles(options: CompareOptions): { result: CompareResult; exitCode: number } {
  const errors: CompareError[] = []
  let baseline: BenchmarkRunReport | undefined
  let candidate: BenchmarkRunReport | undefined
  for (const [role, path] of [['baseline', options.baselinePath], ['candidate', options.candidatePath]] as const) {
    if (!existsSync(path)) {
      errors.push({ code: 'missing-input', message: `${role} input not found: ${path}` })
      continue
    }
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
      if (role === 'baseline') baseline = parsed as BenchmarkRunReport
      else candidate = parsed as BenchmarkRunReport
    } catch (error) {
      errors.push({ code: 'invalid-json', message: `${role} input is not valid JSON: ${String(error)}` })
    }
  }
  let result: CompareResult
  if (errors.length > 0 || !baseline || !candidate) {
    result = {
      schemaVersion: 1,
      baseline: { path: options.baselinePath, label: baseline?.label ?? '', commit: baseline?.commit ?? '' },
      candidate: { path: options.candidatePath, label: candidate?.label ?? '', commit: candidate?.commit ?? '' },
      thresholdPercent: options.maxRegressionPercent ?? 10,
      valid: false,
      errors,
      rows: [],
      scenarioStatus: {},
    }
  } else if (!checkReportShape(baseline) || !checkReportShape(candidate)) {
    result = {
      schemaVersion: 1,
      baseline: { path: options.baselinePath, label: '', commit: '' },
      candidate: { path: options.candidatePath, label: '', commit: '' },
      thresholdPercent: options.maxRegressionPercent ?? 10,
      valid: false,
      errors: [{ code: 'wrong-version', message: 'report shape is not a benchmark run report' }],
      rows: [],
      scenarioStatus: {},
    }
  } else {
    result = compareReports(baseline, candidate, {
      builds: options.builds,
      baselinePath: options.baselinePath,
      candidatePath: options.candidatePath,
      maxRegressionPercent: options.maxRegressionPercent,
      requireScenarios: options.requireScenarios && options.requireScenarios.length > 0 ? options.requireScenarios : undefined,
    })
  }
  if (options.outDir) {
    mkdirSync(options.outDir, { recursive: true })
    writeFileSync(join(options.outDir, 'compare.json'), `${JSON.stringify(result, null, 2)}\n`)
    writeFileSync(join(options.outDir, 'compare.md'), renderCompareMarkdown(result))
  }
  return { result, exitCode: result.valid ? 0 : 1 }
}

export function main(argv: string[] = process.argv.slice(2)) {
  const options = parseCompareArgs(argv)
  const outDir = options.outDir || dirname(options.candidatePath)
  const { result, exitCode } = compareFiles({ ...options, outDir })
  process.stdout.write(`${result.valid ? 'comparison: PASS' : 'comparison: FAIL'} (${result.errors.length} issue(s)); wrote ${join(outDir, 'compare.md')}\n`)
  if (!result.valid) {
    for (const error of result.errors) process.stderr.write(`[${error.code}] ${error.message}\n`)
  }
  process.exitCode = exitCode
}

if (import.meta.main) {
  try {
    main()
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}