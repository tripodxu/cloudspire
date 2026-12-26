import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { measureBuild } from './packaged-build'
import { generateHistoryFixture, parseHistoryFixtureArgs } from './history-fixture'
import { classifyProcess, ProcessTreeTracker, summarizeTreeSamples, type ProcessSnapshot } from './process-tree-sampler'
import {
  BENCHMARK_NAME,
  BENCHMARK_SCHEMA_VERSION,
  type BenchmarkRunReport,
  type ScenarioResult,
  launchReadyMs,
} from './offline-benchmark'
import { compareReports, compareFiles, renderCompareMarkdown } from './compare-benchmarks'

function scenario(overrides: Partial<ScenarioResult> = {}): ScenarioResult {
  return {
    status: 'passed',
    assertions: [{ name: 'ok', ok: true }],
    metrics: {
      peakPrivateBytes: { value: 100 * 1048576, unit: 'bytes', direction: 'lower', samples: [100 * 1048576] },
      readyMedianMs: { value: 1000, unit: 'ms', direction: 'lower', samples: [1000] },
    },
    requiredProcessClasses: ['main'],
    process: {
      samples: 1, windowSeconds: 1, cores: 20,
      peakPrivateBytes: 100, peakWorkingSetBytes: 120,
      steadyPrivateBytesMedian: 90, steadyWorkingSetBytesMedian: 100,
      cpuPercent: 0.5, cpuSecondsDelta: 0.5, readBytes: 0, writeBytes: 0,
      processCountMax: 2, handlesMax: 100, threadsMax: 20,
      byClassPeak: { main: { privateBytes: 10, workingSetBytes: 12, maxCount: 1 } },
    },
    ...overrides,
  }
}

function report(overrides: Partial<BenchmarkRunReport> = {}): BenchmarkRunReport {
  return {
    schemaVersion: BENCHMARK_SCHEMA_VERSION,
    benchmark: BENCHMARK_NAME,
    label: 'test',
    commit: 'abc123',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:01:00.000Z',
    environment: {},
    options: { seed: 96, rounds: 5, warmup: 1, scenarios: ['index'], fixture: 'fixture.jsonl' },
    fixtures: {},
    scenarios: { index: scenario() },
    assertions: [{ scenario: 'index', name: 'ok', ok: true }],
    ...overrides,
  }
}

describe('offline benchmark comparator', () => {
  it('passes identical reports with 0% change and writes markdown', () => {
    const result = compareReports(report(), report())
    expect(result.valid).toBe(true)
    expect(result.rows.every(row => row.changePercent === 0)).toBe(true)
    const md = renderCompareMarkdown(result)
    expect(md).toContain('PASS')
    expect(md).toContain('peakPrivateBytes')
  })

  it('reports improvement with the documented formula', () => {
    const candidate = report({
      scenarios: {
        index: scenario({
          metrics: {
            peakPrivateBytes: { value: 50 * 1048576, unit: 'bytes', direction: 'lower', samples: [50 * 1048576] },
            readyMedianMs: { value: 1000, unit: 'ms', direction: 'lower', samples: [1000] },
          },
        }),
      },
    })
    const result = compareReports(report(), candidate)
    const row = result.rows.find(item => item.metric === 'peakPrivateBytes')!
    expect(row.changePercent).toBeCloseTo(50, 5)
    expect(row.status).toBe('improved')
    expect(result.valid).toBe(true)
  })

  it('fails non-zero on a memory increase beyond the threshold', () => {
    const candidate = report({
      scenarios: {
        index: scenario({
          metrics: { peakPrivateBytes: { value: 120 * 1048576, unit: 'bytes', direction: 'lower', samples: [120 * 1048576] } },
        }),
      },
    })
    const result = compareReports(report(), candidate)
    expect(result.valid).toBe(false)
    expect(result.errors.map(error => error.code)).toContain('regression')
    const dir = mkdtempSync(join(tmpdir(), 'compare-test-'))
    try {
      const baselinePath = join(dir, 'baseline.json')
      const candidatePath = join(dir, 'candidate.json')
      writeFileSync(baselinePath, JSON.stringify(report()))
      writeFileSync(candidatePath, JSON.stringify(candidate))
      const { exitCode } = compareFiles({ baselinePath, candidatePath, outDir: dir })
      expect(exitCode).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('returns non-zero for missing input files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'compare-missing-'))
    try {
      const { exitCode, result } = compareFiles({
        baselinePath: join(dir, 'nope-baseline.json'),
        candidatePath: join(dir, 'nope-candidate.json'),
        outDir: dir,
      })
      expect(exitCode).toBe(1)
      expect(result.errors.some(error => error.code === 'missing-input')).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('returns non-zero for wrong versions', () => {
    const candidate = report({ schemaVersion: 2 })
    const result = compareReports(report(), candidate)
    expect(result.valid).toBe(false)
    expect(result.errors.map(error => error.code)).toContain('wrong-version')
  })

  it('returns non-zero when a sample is missing', () => {
    const candidate = report({
      scenarios: {
        index: scenario({ metrics: { readyMedianMs: { value: 900, unit: 'ms', direction: 'lower', samples: [900] } } }),
      },
    })
    const result = compareReports(report(), candidate)
    expect(result.valid).toBe(false)
    expect(result.errors.some(error => error.code === 'missing-sample' && error.metric === 'peakPrivateBytes')).toBe(true)
    expect(result.rows.find(row => row.metric === 'peakPrivateBytes')?.status).toBe('missing')
  })

  it('returns non-zero when the process breakdown is missing', () => {
    const candidate = report({
      scenarios: { index: scenario({ process: undefined }) },
    })
    const result = compareReports(report(), candidate)
    expect(result.valid).toBe(false)
    expect(result.errors.map(error => error.code)).toContain('missing-process')

    const missingClass = report({
      scenarios: {
        index: scenario({
          requiredProcessClasses: ['main', 'service'],
          process: {
            ...scenario().process!,
            byClassPeak: { main: { privateBytes: 10, workingSetBytes: 12, maxCount: 1 } },
          },
        }),
      },
    })
    const second = compareReports(report(), missingClass)
    expect(second.errors.some(error => error.code === 'missing-process' && error.message.includes('service'))).toBe(true)
  })

  it('returns non-zero when a business assertion failed', () => {
    const candidate = report({
      scenarios: {
        index: scenario({ assertions: [{ name: 'corpus-validated', ok: false, detail: 'mismatch' }] }),
      },
    })
    const result = compareReports(report(), candidate)
    expect(result.valid).toBe(false)
    expect(result.errors.map(error => error.code)).toContain('assertion-failed')
  })

  it('reports absolute change without division when the baseline is zero', () => {
    const baseline = report({
      scenarios: {
        index: scenario({ metrics: { peakPrivateBytes: { value: 0, unit: 'bytes', direction: 'lower', samples: [0] } } }),
      },
    })
    const candidate = report({
      scenarios: {
        index: scenario({ metrics: { peakPrivateBytes: { value: 1024, unit: 'bytes', direction: 'lower', samples: [1024] } } }),
      },
    })
    const result = compareReports(baseline, candidate, { maxRegressionPercent: 2048 })
    const row = result.rows.find(item => item.metric === 'peakPrivateBytes')!
    expect(row.zeroBaseline).toBe(true)
    expect(row.changePercent).toBeNull()
    expect(row.absoluteChange).toBe(1024)
    expect(result.valid).toBe(true)
    expect(renderCompareMarkdown(result)).toContain('1024')
  })

  it('rejects zero-baseline regressions beyond the absolute threshold', () => {
    const baseline = report({ scenarios: { index: scenario({ metrics: { readyMedianMs: { value: 0, unit: 'ms', direction: 'lower', samples: [0] } } }) } })
    const candidate = report({ scenarios: { index: scenario({ metrics: { readyMedianMs: { value: 11, unit: 'ms', direction: 'lower', samples: [11] } } }) } })
    const result = compareReports(baseline, candidate)
    expect(result.valid).toBe(false)
    expect(result.rows.find(row => row.metric === 'readyMedianMs')?.withinThreshold).toBe(false)
    expect(result.errors.some(error => error.code === 'regression' && error.metric === 'readyMedianMs')).toBe(true)
  })

  it('rejects missing baseline samples and mismatched deterministic inputs', () => {
    const baseline = report({ scenarios: { index: scenario({ metrics: { readyMedianMs: { value: null, unit: 'ms', direction: 'lower', samples: [] } } }) } })
    const missing = compareReports(baseline, report())
    expect(missing.valid).toBe(false)
    expect(missing.errors.some(error => error.code === 'missing-sample' && error.message.startsWith('baseline'))).toBe(true)

    const mismatched = report({ options: { ...report().options, seed: 97 } })
    const result = compareReports(report(), mismatched)
    expect(result.valid).toBe(false)
    expect(result.errors.some(error => error.code === 'mismatched-input' && error.message.includes('seed'))).toBe(true)
  })

  it('rejects round-count mismatch, placeholder commit SHA, and unverified S1 minimize (Codex counterexample)', () => {
    const tenRoundBaseline = report({
      commit: 'd60676b04145c465399f163c1dbc0d4b919bf542',
      options: { seed: 96, rounds: 10, warmup: 1, scenarios: ['S0', 'S1'], fixture: 'fixture.jsonl' },
      scenarios: {
        S0: scenario({
          metrics: {
            readyMedianMs: { value: 2000, unit: 'ms', direction: 'lower', samples: Array(10).fill(2000) },
            readyMaxMs: { value: 2100, unit: 'ms', direction: 'lower', samples: Array(10).fill(2100) },
            peakPrivateBytes: { value: 400 * 1048576, unit: 'bytes', direction: 'lower', samples: Array(10).fill(400 * 1048576) },
          },
          extra: {
            rounds: [
              { round: 1, phase: 'warmup' },
              ...Array.from({ length: 10 }, (_, idx) => ({ round: idx + 2, phase: 'measured' })),
            ],
          },
        }),
        S1: scenario({
          extra: {
            minimize: { ok: true, hwnd: 1234, wasIconicBefore: false, isIconicAfter: true },
            launch: { errors: [] },
          },
        }),
      },
    })
    const spoofedCandidate = report({
      commit: 'wrong-build',
      options: { seed: 96, rounds: 10, warmup: 1, scenarios: ['S0', 'S1'], fixture: 'fixture.jsonl' },
      scenarios: {
        S0: scenario({
          metrics: {
            readyMedianMs: { value: 1500, unit: 'ms', direction: 'lower', samples: [1500] },
            readyMaxMs: { value: 1500, unit: 'ms', direction: 'lower', samples: [1500] },
            peakPrivateBytes: { value: 300 * 1048576, unit: 'bytes', direction: 'lower', samples: [300 * 1048576] },
          },
          extra: {
            rounds: [{ round: 1, phase: 'measured' }],
          },
        }),
        S1: scenario({
          extra: {
            minimize: { ok: false, hwnd: 0, wasIconicBefore: false, isIconicAfter: false },
            launch: { errors: ["minimize: Error: 'Browser.getWindowForTarget' wasn't found"] },
          },
        }),
      },
    })

    const compared = compareReports(tenRoundBaseline, spoofedCandidate)
    expect(compared.valid).toBe(false)
    expect(compared.errors.some(e => e.code === 'invalid-metadata')).toBe(true)
    expect(compared.errors.some(e => e.code === 'missing-sample' && e.scenario === 'S0')).toBe(true)
    expect(compared.errors.some(e => e.code === 'assertion-failed' && e.scenario === 'S1')).toBe(true)

    const dir = mkdtempSync(join(tmpdir(), 'compare-counterexample-'))
    try {
      const bPath = join(dir, 'baseline.json')
      const cPath = join(dir, 'candidate.json')
      writeFileSync(bPath, JSON.stringify(tenRoundBaseline))
      writeFileSync(cPath, JSON.stringify(spoofedCandidate))
      const { exitCode } = compareFiles({ baselinePath: bPath, candidatePath: cPath, outDir: dir })
      expect(exitCode).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('launch readiness', () => {
  it('requires window, input and health milestones', () => {
    expect(launchReadyMs(100, 200, 300)).toBe(300)
    expect(launchReadyMs(100, Number.POSITIVE_INFINITY, 300)).toBe(Number.POSITIVE_INFINITY)
    expect(launchReadyMs(100, 200, null)).toBe(Number.POSITIVE_INFINITY)
  })
})

describe('history fixture generator', () => {
  it('is byte-identical for the same seed and differs for another seed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'history-fixture-'))
    try {
      const first = await generateHistoryFixture({ messages: 40, seed: 96 }, join(dir, 'a.jsonl'))
      const second = await generateHistoryFixture({ messages: 40, seed: 96 }, join(dir, 'b.jsonl'))
      const other = await generateHistoryFixture({ messages: 40, seed: 97 }, join(dir, 'c.jsonl'))
      expect(first.manifest.sha256).toBe(second.manifest.sha256)
      expect(first.manifest.bytes).toBe(second.manifest.bytes)
      expect(first.manifest.expectedIds).toEqual(second.manifest.expectedIds)
      expect(first.manifest.sha256).not.toBe(other.manifest.sha256)
      expect(first.manifest.records).toBe(40)
      expect(first.manifest.expectedIds).toHaveLength(40)
      expect(first.manifest.expectedIdsDigest).toMatch(/^[a-f0-9]{64}$/)
      expect(first.manifest.toolCallCount).toBeGreaterThan(0)
      expect(first.manifest.toolResultCount).toBeGreaterThanOrEqual(first.manifest.toolCallCount - 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('parses CLI arguments with seed 096 preserved as 96', () => {
    const parsed = parseHistoryFixtureArgs(['--out', 'x', '--seed', '096', '--messages', '100,200'])
    expect(parsed.seed).toBe(96)
    expect(parsed.sizes).toEqual([100, 200])
  })
})

describe('process tree sampler aggregation', () => {
  const proc = (pid: number, ppid: number, overrides: Partial<ProcessSnapshot['processes'][number]> = {}) => ({
    pid, ppid, name: 'cloudspire.exe', cmd: '', created: '2026-01-01T00:00:00.000Z',
    ws: 1000, private: 800, handles: 10, threads: 2, cpu: 0, read: 0, write: 0, ...overrides,
  })

  it('classifies Electron helpers and sidecars', () => {
    expect(classifyProcess('cloudspire.exe', 'cloudspire.exe app.asar')).toBe('main')
    expect(classifyProcess('cloudspire.exe', 'cloudspire.exe --type=renderer')).toBe('renderer')
    expect(classifyProcess('cloudspire.exe', 'cloudspire.exe --type=gpu-process')).toBe('gpu')
    expect(classifyProcess('claude-sidecar.exe', 'claude-sidecar server --port 1')).toBe('service')
    expect(classifyProcess('rg.exe', 'rg')).toBe('helper')
    expect(classifyProcess('powershell.exe', 'powershell -File x')).toBe('sampler')
  })

  it('counts the bundled CLI separately without losing its resources from the tree', () => {
    const name = 'claude-sidecar-x86_64-pc-windows-msvc.exe'
    const exe = '"C:\\Program Files\\CloudSpire\\' + name + '"'
    const tracker = new ProcessTreeTracker(10)
    const sample = tracker.push({
      t: 0, wall: 0, root: 10,
      processes: [
        proc(10, 1, { name, cmd: exe + ' server --app-root "C:\\cli files"', private: 500 }),
        proc(11, 10, { name, cmd: exe + ' cli --app-root C:\\app', private: 300 }),
        proc(12, 10, { name, cmd: name + ' "cli" --print "--type=renderer"', private: 200 }),
      ],
    })
    expect(sample.byClass.service).toMatchObject({ count: 1, privateBytes: 500 })
    expect(sample.byClass.cli).toMatchObject({ count: 2, privateBytes: 500 })
    expect(sample.processCount).toBe(3)
    expect(sample.privateBytes).toBe(1000)
    expect(classifyProcess(name, exe + ' adapters --flag cli')).toBe('service')
    expect(classifyProcess(name, exe + ' cli-helper')).toBe('service')
    expect(classifyProcess(name, '')).toBe('service')
  })

  it('tracks descendants across exit, sums private bytes and accumulates CPU once', () => {
    const tracker = new ProcessTreeTracker(10)
    const first = tracker.push({
      t: 0, wall: 0, root: 10,
      processes: [
        proc(10, 1, { cpu: 1 }),
        proc(11, 10, { name: 'claude-sidecar.exe', cmd: 'claude-sidecar server', private: 500, ws: 600, cpu: 0.5, read: 900, write: 100 }),
        proc(99, 1, { name: 'unrelated.exe', private: 99999 }),
      ],
    })
    expect(first.processCount).toBe(2)
    expect(first.privateBytes).toBe(1300)
    expect(first.byClass.main.count).toBe(1)
    expect(first.byClass.service.count).toBe(1)
    expect(first.cpuSeconds).toBeCloseTo(1.5, 5)

    // Short-lived helper spawns and exits between samples; its last CPU is kept.
    const second = tracker.push({
      t: 1000, wall: 1000, root: 10,
      processes: [
        proc(10, 1, { cpu: 2.5 }),
        proc(12, 10, { name: 'rg.exe', cmd: 'rg', private: 300, ws: 350, cpu: 0.25, read: 40, write: 80 }),
      ],
    })
    expect(second.processCount).toBe(2)
    expect(second.privateBytes).toBe(1100)
    expect(second.byClass.helper.count).toBe(1)
    // The exited sidecar's last observed CPU (0.5s) remains part of the total.
    expect(second.cpuSeconds).toBeCloseTo(3.25, 5)
    expect(summarizeTreeSamples([first, second])).toMatchObject({ readBytes: 40, writeBytes: 80 })
    expect(second.processes.find(p => p.pid === 12)).toMatchObject({ readBytes: 40, writeBytes: 80 })

    // Pid reuse with a new creation time is a different process; the old CPU
    // does not shrink and the new process joins when its parent is a member.
    const third = tracker.push({
      t: 2000, wall: 2000, root: 10,
      processes: [
        proc(10, 1, { cpu: 3 }),
        proc(11, 10, { name: 'claude-sidecar.exe', created: '2026-01-01T00:01:00.000Z', private: 400, ws: 450, cpu: 0.1 }),
      ],
    })
    expect(third.cpuSeconds).toBeCloseTo(3.85, 5)
    expect(third.processCount).toBe(2)

    const summary = summarizeTreeSamples([first, second, third], { cores: 4 })
    expect(summary.peakPrivateBytes).toBe(1300)
    expect(summary.cpuPercent).toBeCloseTo(((3.85 - 1.5) / 2 / 4) * 100, 5)
    expect(summary.processCountMax).toBe(2)
    expect(summary.byClassPeak.service?.maxCount).toBe(1)
  })

  it('does not charge unrelated processes to a reused helper or root PID', () => {
    const tracker = new ProcessTreeTracker(10)
    tracker.push({
      t: 0, wall: 0, root: 10,
      processes: [proc(10, 1, { cpu: 1 }), proc(11, 10, { cpu: 2 }), proc(12, 11, { cpu: 3 })],
    })
    const later = { created: '2026-01-01T00:01:00.000Z', cpu: 99 }
    const reused = tracker.push({
      t: 60_000, wall: 60_000, root: 10,
      processes: [proc(30, 11, later), proc(12, 11, { cpu: 4 }), proc(11, 1, later), proc(10, 1, later), proc(31, 10, later)],
    })
    expect(reused.processes.map(p => p.pid)).toEqual([12])
    expect(reused.cpuSeconds).toBe(7)
    const after = tracker.push({
      t: 61_000, wall: 61_000, root: 10,
      processes: [proc(32, 11, later), proc(33, 12, later)],
    })
    expect(after.processes.map(p => p.pid)).toEqual([33])
  })

  it('keeps descendants first observed after their known parent exits', () => {
    const tracker = new ProcessTreeTracker(10)
    tracker.push({
      t: 0, wall: 0, root: 10,
      processes: [proc(10, 1), proc(11, 10, { name: 'claude-sidecar.exe' })],
    })
    const next = tracker.push({
      t: 100, wall: 100, root: 10,
      processes: [proc(10, 1), proc(12, 11, { name: 'rg.exe', private: 300, ws: 350 })],
    })
    expect(next.processes.map(process => process.pid)).toEqual([10, 12])
    expect(next.privateBytes).toBe(1100)
    expect(next.byClass.helper.count).toBe(1)
  })

  it('scopes CPU and processCountMax to the trailing steady window when cpuSteadyWindowOnly is set', () => {
    const tracker = new ProcessTreeTracker(10)
    const startup = tracker.push({
      t: 0, wall: 0, root: 10,
      processes: [
        proc(10, 1, { cpu: 10 }),
        proc(11, 10, { name: 'claude-sidecar.exe', cpu: 5 }),
        proc(12, 10, { name: 'helper.exe', cpu: 2 }),
      ],
    })
    const steady1 = tracker.push({
      t: 10_000, wall: 10_000, root: 10,
      processes: [proc(10, 1, { cpu: 10.1 }), proc(11, 10, { name: 'claude-sidecar.exe', cpu: 5.0 })],
    })
    const steady2 = tracker.push({
      t: 20_000, wall: 20_000, root: 10,
      processes: [proc(10, 1, { cpu: 10.3 }), proc(11, 10, { name: 'claude-sidecar.exe', cpu: 5.0 })],
    })
    const summary = summarizeTreeSamples([startup, steady1, steady2], {
      steadyWindowSeconds: 10,
      steadySkipInitialSeconds: 10,
      cpuSteadyWindowOnly: true,
      cores: 4,
    })
    expect(summary.processCountMax).toBe(2)
    expect(summary.cpuSecondsDelta).toBeCloseTo(0.2, 5)
    expect(summary.cpuPercent).toBeCloseTo((0.2 / 10 / 4) * 100, 5)
  })
})

it('requires pinned builds, full measured startup samples and both iconic checks', () => {
  const build = { commit: 'a'.repeat(40), packageSha256: 'b'.repeat(64), runtimeSha256: 'c'.repeat(64) }
  const baseline = report({
    commit: build.commit, build,
    options: { ...report().options, rounds: 1, warmup: 0, scenarios: ['S0', 'S1'] },
    scenarios: {
      S0: scenario({
        metrics: { ...scenario().metrics, firstReplyMs: { value: 20, unit: 'ms', direction: 'lower', samples: [20] } },
        extra: { rounds: [{ round: 1, phase: 'measured', samples: 5 }] },
      }),
      S1: scenario({ extra: {
        idleSeconds: 600, minimizedSeconds: 300,
        normal: { samples: 601, windowSeconds: 600 }, minimized: { samples: 300, windowSeconds: 299 },
        minimize: { ok: true, wasIconicBefore: false, isIconicAfter: true, isIconicAtEnd: true },
      } }),
    },
  })
  const options = { builds: { baseline: build, candidate: build } }
  expect(compareReports(baseline, baseline, options).valid).toBe(true)
  expect(compareReports(baseline, baseline).valid).toBe(false)
  for (const mutate of [
    (r: BenchmarkRunReport) => { delete r.scenarios.S0!.extra!.rounds },
    (r: BenchmarkRunReport) => { r.scenarios.S0!.metrics.readyMedianMs!.samples.push(1) },
    (r: BenchmarkRunReport) => { delete r.scenarios.S1!.extra!.minimize },
    (r: BenchmarkRunReport) => { r.scenarios.S1!.extra!.normal = { samples: 5, windowSeconds: 4 } },
    (r: BenchmarkRunReport) => { r.assertions[0]!.ok = false },
    (r: BenchmarkRunReport) => { r.scenarios.S1!.extra!.minimize = { ok: true, wasIconicBefore: false, isIconicAfter: true, isIconicAtEnd: false } },
    (r: BenchmarkRunReport) => { r.commit = 'f'.repeat(40) },
    (r: BenchmarkRunReport) => { r.build!.runtimeSha256 = 'e'.repeat(64) },
    (r: BenchmarkRunReport) => { r.build!.packageSha256 = 'd'.repeat(64) },
  ]) {
    const candidate = structuredClone(baseline)
    mutate(candidate)
    expect(compareReports(baseline, candidate, options).valid).toBe(false)
  }
})

it('binds changed application resources even when the Electron executable stays identical', () => {
  const dir = mkdtempSync(join(tmpdir(), 'packaged-build-'))
  try {
    const exe = join(dir, 'app.exe')
    const resource = join(dir, 'app.asar')
    writeFileSync(exe, 'electron')
    writeFileSync(resource, 'a')
    const first = measureBuild(exe, 'a'.repeat(40), exe)
    writeFileSync(resource, 'b')
    const second = measureBuild(exe, first.commit, exe)
    expect(first.packageSha256).toBe(second.packageSha256)
    expect(first.runtimeSha256).not.toBe(second.runtimeSha256)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
