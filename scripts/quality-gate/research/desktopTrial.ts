import { createHash } from 'node:crypto'
import { en } from '../../../desktop/src/i18n/locales/en'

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

// Cancel every download in this disposable page before it reaches the OS.
// Read only the Blob actually assigned to the export link. No URL fetch.
export const captureTrialExport = `(() => {
  const state = document.documentElement.dataset
  state.trialExport = 'armed'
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
    URL.createObjectURL = create
    if (state.trialExport !== 'armed' || link.download !== 'local-trial.md' ||
        !link.href.startsWith('blob:' + location.origin + '/') || link.href !== pending?.href) {
      state.trialExport = 'rejected'
      state.trialFailure = 'target'
      return
    }
    state.trialExport = 'checking'
    try {
      const text = await pending.blob.text()
      if (state.trialExport === 'checking') state.trialExport =
        text === ${JSON.stringify(rainMarkdown)} ? 'verified' : 'rejected'
      if (state.trialExport === 'rejected') state.trialFailure = 'content'
    } catch { state.trialExport = 'rejected'; state.trialFailure = 'read' }
    finally { pending = undefined }
  }, true)
})()`
