import { expect, test } from 'bun:test'
import { createStudyTiming, reviewedStudyTiming } from './studyTiming'

const started = Date.parse('2026-01-01T00:00:00.000Z')
const forecast = {
  tool: 'ResearchStudy', action: 'analyze', status: 'computed', failed: false,
  sourceHash: '9'.repeat(12), statistics: { rows: 5, valid: 3 },
}
const summary = { tool: 'mcp__study__summarize', failed: false }
function result(ms: number, durationMs: unknown) {
  return {
    parent_tool_use_id: null, timestamp: new Date(started + ms).toISOString(),
    durationMs, message: { content: [{ type: 'tool_result', content: 'private measurements' }] },
  }
}

test('call ordinals survive interleaving, and the first valid time requires independent confirmation', () => {
  const timer = createStudyTiming(started)
  const read = { tool: 'mcp__study__read', failed: false }
  const failed = { ...forecast, failed: true, status: 'error' }
  const retry = { ...forecast, status: 'revise' }
  const diagnostic = { ...forecast, scope: 'diagnostic' }
  const calls = [read, failed, retry, diagnostic, forecast, summary]
  timer.finish(read, result(12, 10))
  timer.finish(failed, result(30, 2))
  timer.finish(retry, result(40, 8))
  timer.finish(diagnostic, result(65, 0))
  timer.finish(summary, result(92, 19))
  timer.finish(forecast, result(95, 20))
  const timing = timer.report(calls, 110, true)
  expect(timing.calculations.map(item => item.call)).toEqual([2, 3, 4, 5, 6])
  expect(JSON.stringify(timing)).not.toMatch(/private|forecast|2026|ResearchStudy|timestamp/)
  const report = { calls, timing, status: 'completed', elapsedMs: 110 }
  expect(reviewedStudyTiming(report)).toEqual({ computeMs: 49 })
  expect(reviewedStudyTiming(report, [5])).toEqual({ computeMs: 49, firstValidMs: 95 })
  expect(reviewedStudyTiming(report, [5, 6])).toEqual({ computeMs: 49, firstValidMs: 92 })
  for (const index of [0, 1, 2, 3, 4, 5.1, 7]) expect(() => reviewedStudyTiming(report, [index])).toThrow()
})

test('a missing or ambiguous measurement is unknown, never a free calculation', () => {
  const timer = createStudyTiming(started)
  const legacy = { calls: [forecast], status: 'completed', elapsedMs: 100 }
  expect(reviewedStudyTiming(legacy)).toEqual({})
  expect(timer.report([], 100, true)).toEqual({ computeMs: 0, calculations: [] })
  expect(timer.report([], 100, false)).not.toHaveProperty('computeMs')
  for (const frame of [
    { ...result(60, 1), isReplay: true }, { ...result(60, 1), parent_tool_use_id: 'child' },
    { ...result(60, 1), message: { content: [{}, {}] } }, result(60, -1), result(60, 63), result(60, undefined),
  ]) {
    const probe = createStudyTiming(started)
    probe.finish(summary, result(42, 2))
    probe.finish(forecast, frame)
    expect(probe.report([forecast, summary], 100, true)).not.toHaveProperty('computeMs')
  }
  for (const offset of [-5, 101]) {
    timer.finish(summary, result(42, 2))
    timer.finish(forecast, result(offset, 3))
    const timing = timer.report([forecast, summary], 100, true)
    expect(reviewedStudyTiming({ ...legacy, calls: [forecast, summary], timing }, [1, 2]))
      .not.toHaveProperty('firstValidMs')
  }
  expect(timer.report([summary, { ...forecast, failed: undefined }], 100, true)).not.toHaveProperty('computeMs')
})

test('a conflicting timestamp or a result without any usable rows cannot establish first validity', () => {
  const timer = createStudyTiming(started)
  timer.finish(forecast, result(20, 40))
  const calls = [forecast]
  const report = { calls, elapsedMs: 100, status: 'completed', timing: timer.report(calls, 100, true) }
  expect(reviewedStudyTiming(report, [1])).toEqual({})
  expect(() => reviewedStudyTiming(report, [1, 2])).toThrow()
  const empty = { ...forecast, statistics: { rows: 5, valid: 0 } }
  expect(() => reviewedStudyTiming({ ...report, calls: [empty] }, [1])).toThrow()
})
