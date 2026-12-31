import { expect, test } from 'bun:test'
import { checkDriverSyntax, screenResult } from './insightsScreen'

test('screen measurements require every sample and reject invalid timings', () => {
  checkDriverSyntax()
  expect(screenResult([240, 120, 80], 3)).toEqual({ values: [240, 120, 80] })
  for (const bad of [[240], [240, -1], [240, 60_000], [240, NaN], [240, '80']]) {
    expect(screenResult(bad, 2)).toEqual({ values: [], failure: { reason: 'invalid-renderer-report' } })
  }
})

test('screen evidence names the failed control without accepting text or a partial run', () => {
  const interrupted = {
    step: 'window', round: 55, completed: 54, reason: 'control-timeout',
    dialog: true, panel: false, composition: false, remaining: false, retry: true, visible: true,
    mounted: true, trigger: 'ready', exception: 'none',
  }
  expect(screenResult(interrupted, 61)).toEqual({ values: [], failure: interrupted })
  for (const invalid of [
    { ...interrupted, completed: 56 }, { ...interrupted, round: 62 },
    { ...interrupted, detail: 'private content' }, { ...interrupted, step: 'private content' },
  ]) {
    expect(screenResult(invalid, 61)).toEqual({ values: [], failure: { reason: 'invalid-renderer-report' } })
  }
})
