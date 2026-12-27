import { expect, test } from 'bun:test'
import { parse } from './desktop.js'
import { captureTrialExport, rainDigest, rainMarkdown } from './desktopTrial.js'
import { formatRecord } from '../../../desktop/src/pages/research/brainstorm/record.js'
import { report, view } from '../../../desktop/src/pages/research/brainstorm/report.fixture.js'
import { en } from '../../../desktop/src/i18n/locales/en.js'

test('the isolated local trial is opt-in and never implied by broader desktop modes', () => {
  expect(parse([])).toBe('help')
  expect(parse(['--preview'])).toBe('preview')
  expect(parse(['--full'])).toBe('both')
  for (const name of ['sources', 'permission', 'appearance'] as const) expect(parse(['--full', '--only', name])).toBe(name)
  for (const args of [['--trial', '--full'], ['--preview', '--trial'], ['--only', 'trial'], ['--full', '--only', 'trial']]) {
    expect(() => parse(args)).toThrow()
  }
  expect(parse(['--trial'])).toBe('trial')
})

test('trial smoke cancels downloads and accepts only the isolated sample record', async () => {
  const actual = formatRecord({
    ...view,
    report: {
      ...report, evidence: [report.evidence[0]!],
      localTrial: {
        spec: { version: 1, method: 'rain-24h', endTime: '2024-07-02T00:00Z', threshold: 30 },
        status: 'met', validRows: 24, expectedRows: 24, outsideRows: 0,
        issues: [], rain: { totalMm: 30 }, sourceDigest: rainDigest,
      },
    },
  }, key => en[key])
  expect(actual).toBe(rainMarkdown)
  const origin = 'http://127.0.0.1:1'
  const arm = new Function('document', 'location', 'URL', 'fetch', captureTrialExport)
  async function intercept(text: string, download: string, href = 'blob:' + origin + '/fixture') {
    const dataset = { trialExport: '' }
    let listener: (event: unknown) => Promise<void>
    let cancelled = false
    let reads = 0
    const url = { createObjectURL: (_blob: unknown) => 'blob:' + origin + '/fixture' }
    arm({
      documentElement: { dataset },
      addEventListener(type: string, handler: typeof listener, capture: boolean) {
        if (type === 'click' && capture) listener = handler
      },
    }, { origin }, url, () => { throw Error('The export check cannot fetch a URL') })
    url.createObjectURL({ text() { reads++; return Promise.resolve(text) } })
    const pending = listener!({
      target: { closest: () => ({ download, href }) },
      preventDefault: () => { cancelled = true },
    })
    expect(cancelled).toBeTrue()
    await pending
    return [dataset.trialExport, reads]
  }
  expect(await intercept(actual, 'local-trial.md')).toEqual(['verified', 1])
  expect(await intercept(actual + 'private', 'local-trial.md')).toEqual(['rejected', 1])
  expect(await intercept(actual, 'other.md')).toEqual(['rejected', 0])
  expect(await intercept(actual, 'local-trial.md', origin + '/raw')).toEqual(['rejected', 0])
  expect(await intercept(actual, 'local-trial.md', 'blob:' + origin + '/other')).toEqual(['rejected', 0])
})
