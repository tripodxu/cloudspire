import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BenchmarkRunReport } from './offline-benchmark'
import { aggregateRuns, parseInterleavedArgs } from './interleaved-benchmark'

function report(label: 'baseline' | 'candidate', peak: number, latency: number, index: number): BenchmarkRunReport {
  const scenarios = Object.fromEntries(['S2-index', 'S2-session-open', 'S3-turn-checkpoints'].map(name => [name, {
    status: 'passed',
    assertions: [{ name: 'shape', ok: true, detail: 'ok' }],
    metrics: {
      ...(name === 'S3-turn-checkpoints' ? { firstActionableMs: { value: latency, unit: 'ms', direction: 'lower', samples: [latency] } } : {}),
      ...(name === 'S2-session-open' ? { initialReadyMs: { value: latency, unit: 'ms', direction: 'lower', samples: [latency] } } : {}),
      peakPrivateBytes: { value: peak, unit: 'bytes', direction: 'lower', samples: [peak] },
    },
    requiredProcessClasses: ['host'],
    process: {
      samples: 2, windowSeconds: 1, cores: 4,
      peakPrivateBytes: peak, peakWorkingSetBytes: peak,
      steadyPrivateBytesMedian: peak, steadyWorkingSetBytesMedian: peak,
      cpuPercent: 1, cpuSecondsDelta: 0.01, readBytes: 0, writeBytes: 0,
      processCountMax: 1, handlesMax: 1, threadsMax: 1,
      byClassPeak: { host: { privateBytes: peak, workingSetBytes: peak, maxCount: 1 } },
    },
    extra: { index },
  }])) as BenchmarkRunReport['scenarios']
  return {
    schemaVersion: 1,
    label,
    commit: label === 'baseline' ? 'base' : 'candidate',
    startedAt: new Date(index).toISOString(),
    finishedAt: new Date(index + 1).toISOString(),
    command: 'test',
    exitCode: 0,
    options: { fixture: '/same', rounds: 1, warmup: 1, cold: false, coldSnapshot: null },
    environment: { platform: 'win32', arch: 'x64', runtime: 'test', version: 'test', cpus: 4, totalMem: 1, shell: 'test', buildTool: 'test', baseline: label === 'baseline' ? 'base' : null },
    assertions: [{ scenario: 'S2-index', name: 'shape', ok: true, detail: 'ok' }],
    scenarios,
  }
}

test('交错聚合取进程峰值中位数，而不是跨进程求和', () => {
  const aggregated = aggregateRuns('candidate', [
    report('candidate', 100, 10, 0),
    report('candidate', 300, 20, 1),
    report('candidate', 200, 30, 2),
  ], 3)
  expect(aggregated.scenarios['S2-index']!.process!.peakPrivateBytes).toBe(200)
  expect(aggregated.scenarios['S2-index']!.metrics.peakPrivateBytes!.value).toBe(200)
  expect(aggregated.scenarios['S3-turn-checkpoints']!.metrics.firstActionableMs!.value).toBe(20)
  expect(aggregated.scenarios['S2-session-open']!.process!.byClassPeak.host!.maxCount).toBe(1)
})

test('命令行允许创建尚不存在的输出目录，但要求固定输入存在', () => {
  const root = mkdtempSync(join(tmpdir(), 'cloudspire-interleaved-args-'))
  const baseline = join(root, 'baseline')
  const candidate = join(root, 'candidate')
  mkdirSync(baseline)
  mkdirSync(candidate)
  const fixture = join(root, 'fixture.jsonl')
  writeFileSync(fixture, '')
  const options = parseInterleavedArgs(['--baseline-root', baseline, '--candidate-root', candidate, '--fixture', fixture, '--out', join(root, 'new-output')])
  expect(options.out).toBe(join(root, 'new-output'))
  expect(options.processRounds).toBe(5)
  expect(parseInterleavedArgs(['--baseline-root', baseline, '--candidate-root', candidate, '--fixture', fixture, '--fixture-100k', fixture, '--out', join(root, 'out')]).fixture100k).toBe(fixture)
  expect(() => parseInterleavedArgs(['--baseline-root', baseline, '--candidate-root', candidate, '--fixture', fixture, '--fixture-100k', join(root, 'missing-100k'), '--out', join(root, 'out')])).toThrow('Required path is missing')
  expect(() => parseInterleavedArgs(['--baseline-root', baseline, '--candidate-root', candidate, '--fixture', join(root, 'missing'), '--out', join(root, 'out')])).toThrow('Required path is missing')
  expect(() => parseInterleavedArgs(['--baseline-root', baseline, '--candidate-root', candidate, '--fixture', fixture, '--out', join(root, 'out'), '--process-rounds', '4'])).toThrow('G7')
})

test('聚合拒绝缺失场景和失败断言', () => {
  const valid = report('candidate', 100, 10, 0)
  expect(() => aggregateRuns('candidate', [valid], 2)).toThrow('expected 2')
  const failed = report('candidate', 100, 10, 1)
  failed.scenarios['S2-index']!.assertions[0]!.ok = false
  failed.scenarios['S2-index']!.status = 'failed'
  expect(aggregateRuns('candidate', [valid, failed], 2).scenarios['S2-index']!.status).toBe('failed')
})
