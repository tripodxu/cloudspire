import { createHash } from 'node:crypto'
import { en } from '../../../desktop/src/i18n/locales/en'
import { zh } from '../../../desktop/src/i18n/locales/zh'

// Independent of the renderer sample builder and the report formatter.
export const rainSample = [
  'end_time,amount_mm',
  ...Array.from({ length: 23 }, (_, i) => '2024-07-01T' + String(i + 1).padStart(2, '0') + ':00Z,1'),
  '2024-07-02T00:00Z,7',
].join('\n')
export const rainDigest = createHash('sha256').update(rainSample).digest('hex')
const result = {
  spec: { version: 1, endTime: '2024-07-02T00:00Z', threshold: 30, method: 'rain-24h' },
  sourceDigest: rainDigest, status: 'met', validRows: 24, expectedRows: 24, outsideRows: 0, issues: [],
  rain: { totalMm: 30 },
}
export const rainMarkdown = [
  '# ' + en['research.brainstorm.trialResult.method.rain-24h'], '',
  en['research.brainstorm.trialResult.status.met'], '',
  en['research.brainstorm.trialResult.rule.rain-24h'], '',
  '```json', JSON.stringify(result, null, 2), '```', '',
].join('\n')

// The last candidate differs from the built-in sample. Its absolute errors
// are 1, 1, 1 and 2.75 K, so reusing the old draft would flip the verdict.
export const pairedSample = '\uFEFF' + [
  'issue_time\tvalid_time\tunit\tobs\tbaseline\tcandidate',
  '2024-06-30T18:00Z\t2024-07-01T06:00Z\tK\t280\t282\t281',
  '2024-07-01T00:00Z\t2024-07-01T12:00Z\tK\t281\t283\t282',
  '2024-07-01T06:00Z\t2024-07-01T18:00Z\tK\t282\t284\t283',
  '2024-07-01T12:00Z\t2024-07-02T00:00Z\tK\t283\t285\t285.75',
  '',
].join('\r\n')
export const pairedFileName = 'private-paired-trial.tsv'
export const pairedDigest = createHash('sha256').update(pairedSample).digest('hex')
const pairedSpec = {
  version: 1, endTime: '2024-07-02T00:00Z', threshold: 1, method: 'paired-mae', stepHours: 6, count: 4, unit: 'K',
}
export const pairedMarkdown = [
  '# ' + zh['research.brainstorm.trialResult.method.paired-mae'], '',
  zh['research.brainstorm.trialResult.status.not-met'], '',
  zh['research.brainstorm.trialResult.rule.paired-mae'], '',
  '```json', JSON.stringify({
    spec: pairedSpec,
    sourceDigest: pairedDigest, status: 'not-met', validRows: 4, expectedRows: 4, outsideRows: 0, issues: [],
    paired: { baselineMae: 2, candidateMae: 1.4375, reduction: 0.5625, leadHours: 12, baselineRmse: 2, candidateRmse: 1.625 },
  }, null, 2), '```', '',
].join('\n')

export function injectPairedFile(selector: string) {
  const bytes = Array.from(new TextEncoder().encode(pairedSample))
  return `(() => {
    const input = document.querySelector(${JSON.stringify(selector)})
    const transfer = new DataTransfer()
    const bytes = new Uint8Array(${JSON.stringify(bytes)})
    transfer.items.add(new File([bytes], ${JSON.stringify(pairedFileName)}, { type: 'text/tab-separated-values' }))
    input.files = transfer.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })()`
}

// Cancel every download in this disposable page before it reaches the OS.
// Read only the Blob actually assigned to the export link. No URL fetch.
const captureExport = (markdown: string, spec: object) => `(() => {
  const state = document.documentElement.dataset
  if (state.trialExport === 'armed') return
  if (state.trialExport) throw Error('Export capture already used')
  const create = URL.createObjectURL.bind(URL)
  let pending
  URL.createObjectURL = blob => {
    const href = create(blob)
    pending = { href, blob }
    return href
  }
  document.addEventListener('click', async event => {
    const link = event.target?.closest?.('a[download]')
    if (!link) return
    event.preventDefault()
    const plan = state.trialExport === 'armed'
    if (!plan) URL.createObjectURL = create
    if ((!plan && state.trialExport !== 'plan-verified') ||
        link.download !== (plan ? 'local-trial-plan.json' : 'local-trial.md') ||
        (plan && pending?.blob.type !== 'application/json;charset=utf-8') ||
        !link.href.startsWith('blob:' + location.origin + '/') || link.href !== pending?.href) {
      state.trialExport = 'rejected'
      state.trialFailure = 'target'
      return
    }
    state.trialExport = 'checking'
    try {
      // Blob.text() drops a leading BOM. Require an exact byte-for-byte export.
      const bytes = new Uint8Array(await pending.blob.arrayBuffer())
      const expected = new TextEncoder().encode(plan
        ? ${JSON.stringify(JSON.stringify(spec, null, 2) + '\n')} : ${JSON.stringify(markdown)})
      const matches = bytes.length === expected.length && bytes.every((value, i) => value === expected[i])
      if (state.trialExport === 'checking') state.trialExport = matches ? (plan ? 'plan-verified' : 'verified') : 'rejected'
      if (state.trialExport === 'rejected') state.trialFailure = 'content'
    } catch { state.trialExport = 'rejected'; state.trialFailure = 'read' }
    finally { pending = undefined }
  }, true)
  state.trialExport = 'armed'
})()`

export const captureTrialExport = captureExport(rainMarkdown, result.spec)
export const capturePairedExport = captureExport(pairedMarkdown, pairedSpec)

export function trialFixture(paired: boolean) {
  return paired
    ? { t: zh, sample: pairedSample, digest: pairedDigest, capture: capturePairedExport, prefix: 'trial-paired',
      status: zh['research.brainstorm.trialResult.status.not-met'], metrics: '0.5625 K|≥ 1 K|4 / 4|12 h' }
    : { t: en, sample: rainSample, digest: rainDigest, capture: captureTrialExport, prefix: 'trial',
      status: en['research.brainstorm.trialResult.status.met'], metrics: '30 mm|≥ 30 mm|24 / 24' }
}
