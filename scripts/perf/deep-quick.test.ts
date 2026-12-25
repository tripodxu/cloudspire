import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertDistinctBuilds,
  comparePairedMetric,
  createIsolatedAppEnv,
  computeExitCode,
  computeImprovementPct,
  GATE_BUDGET_SECONDS,
  MAX_SINGLE_GATE_SECONDS,
  MAX_TOTAL_DEADLINE_SECONDS,
  parseDeepQuickArgs,
  type BuildManifest,
  type GateOutcome,
} from './deep-quick'

function makeManifest(overrides: Partial<BuildManifest> = {}): BuildManifest {
  return {
    schemaVersion: 1,
    label: 'B',
    commit: '6d3e4e12a8e82e3a74cecc175109a4268a3d735d',
    installer: 'C:\\fake\\setup.exe',
    installDir: 'C:\\fake\\app',
    appExe: 'C:\\fake\\app\\cloudspire.exe',
    packageSha256: 'a'.repeat(64),
    runtimeSha256: 'b'.repeat(64),
    signed: false,
    hostKind: 'electron',
    platform: 'win32',
    arch: 'x64',
    ...overrides,
  }
}

function makeOutcome(gate: GateOutcome['gate'], status: GateOutcome['status']): GateOutcome {
  return {
    gate,
    status,
    mode: 'simulated',
    budgetSeconds: GATE_BUDGET_SECONDS[gate],
    startedAt: '2026-12-25T00:00:00.000Z',
    finishedAt: '2026-12-25T00:00:01.000Z',
    elapsedMs: 1000,
    assertions: [{ name: 'ok', ok: status === 'passed', mode: 'simulated' }],
    passedCount: status === 'passed' ? 1 : 0,
    failedCount: status === 'passed' ? 0 : 1,
    skippedOrUncovered: [],
    commands: [],
    evidence: [],
    summary: {},
  }
}

describe('packaged performance decisions', () => {
  test('rejects the observed reply regression even on faster starts', () => {
    expect(comparePairedMetric([640, 744], [948, 813], 0, 20).status).toBe('failed')
    expect(comparePairedMetric([453, 469], [456, 457], 15, 0).status).toBe('inconclusive')
    expect(comparePairedMetric([100, 100], [90, 91], 15, 0).status).toBe('inconclusive')
    expect(comparePairedMetric([100, 100], [70, 75], 15, 0).status).toBe('passed')
    expect(comparePairedMetric([100, 100], [0, 85], 15, 0).status).toBe('inconclusive')
    expect(comparePairedMetric([100], [80], 15, 0).status).toBe('inconclusive')
  })
  test('isolates provider discovery and user PATH changes on both installations', () => {
    const home = mkdtempSync(join(tmpdir(), 'cloudspire-q2-'))
    try {
      const env = createIsolatedAppEnv(home)
      expect(env.CLOUDSPIRE_DISABLE_USER_PATH_CHANGES).toBe('1')
      expect(env.HOME).toBe(home)
      expect(env.CLAUDE_CONFIG_DIR).toBe(join(home, '.claude'))
      expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('deep-quick-v1 budgets and argument validation', () => {
  test('enforces <= 90s per gate and <= 500s sum inside 600s total budget', () => {
    const sum = Object.values(GATE_BUDGET_SECONDS).reduce((a, b) => a + b, 0)
    expect(MAX_SINGLE_GATE_SECONDS).toBe(90)
    expect(MAX_TOTAL_DEADLINE_SECONDS).toBe(600)
    for (const budget of Object.values(GATE_BUDGET_SECONDS)) {
      expect(budget).toBeLessThanOrEqual(90)
    }
    expect(sum).toBe(500)
  })

  test('rejects over-limit deadline, empty gates, unknown gates, and missing manifests', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cloudspire-dq-args-'))
    try {
      const bPath = join(dir, 'B.json')
      const cPath = join(dir, 'C.json')
      writeFileSync(bPath, JSON.stringify(makeManifest()))
      writeFileSync(cPath, JSON.stringify(makeManifest({ label: 'C', packageSha256: 'c'.repeat(64), runtimeSha256: 'd'.repeat(64) })))

      expect(() =>
        parseDeepQuickArgs([
          '--baseline-manifest', bPath,
          '--candidate-manifest', cPath,
          '--deadline-seconds', '601',
          '--out', join(dir, 'out'),
        ]),
      ).toThrow(/deadline-seconds/)

      expect(() =>
        parseDeepQuickArgs([
          '--baseline-manifest', bPath,
          '--candidate-manifest', cPath,
          '--gates', '',
          '--out', join(dir, 'out'),
        ]),
      ).toThrow(/gates must not be empty/)

      expect(() =>
        parseDeepQuickArgs([
          '--baseline-manifest', bPath,
          '--candidate-manifest', cPath,
          '--gates', 'Q9',
          '--out', join(dir, 'out'),
        ]),
      ).toThrow(/Unknown gate/)

      expect(() =>
        parseDeepQuickArgs([
          '--baseline-manifest', join(dir, 'missing.json'),
          '--candidate-manifest', cPath,
          '--out', join(dir, 'out'),
        ]),
      ).toThrow(/Baseline manifest not found/)

      const parsed = parseDeepQuickArgs([
        '--baseline-manifest', bPath,
        '--candidate-manifest', cPath,
        '--seed', '096',
        '--deadline-seconds', '600',
        '--gates', 'Q0,Q1',
        '--out', join(dir, 'out'),
      ])
      expect(parsed.seed).toBe(96)
      expect(parsed.gates).toEqual(['Q0', 'Q1'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('rejects using the same package for baseline and candidate', () => {
    const b = makeManifest()
    expect(assertDistinctBuilds(b, b).ok).toBe(false)
    const c = makeManifest({ label: 'C', packageSha256: 'c'.repeat(64), runtimeSha256: 'd'.repeat(64) })
    expect(assertDistinctBuilds(b, c).ok).toBe(true)
  })

  test('maps gate outcomes and user-state mutations to exit codes 0 / 1 / 2', () => {
    expect(computeExitCode([makeOutcome('Q0', 'passed'), makeOutcome('Q1', 'passed')], [])).toBe(0)
    expect(computeExitCode([makeOutcome('Q0', 'passed'), makeOutcome('Q1', 'failed')], [])).toBe(1)
    expect(computeExitCode([makeOutcome('Q0', 'passed'), makeOutcome('Q2', 'timeout')], [])).toBe(2)
    expect(computeExitCode([makeOutcome('Q0', 'passed'), makeOutcome('Q2', 'blocked')], [])).toBe(2)
    expect(computeExitCode([makeOutcome('Q0', 'passed'), makeOutcome('Q2', 'inconclusive')], [])).toBe(2)
    expect(computeExitCode([makeOutcome('Q0', 'passed')], ['~/.claude/settings.json'])).toBe(1)
  })

  test('computes (B - C) / B * 100% improvement formula and returns null for zero baseline', () => {
    expect(computeImprovementPct(200, 150, 'lower')).toBeCloseTo(25, 6)
    expect(computeImprovementPct(200, 220, 'lower')).toBeCloseTo(-10, 6)
    expect(computeImprovementPct(0, 10, 'lower')).toBeNull()
  })
})
