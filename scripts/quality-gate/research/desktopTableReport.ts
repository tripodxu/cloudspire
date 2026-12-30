import { createHash } from 'node:crypto'
import { translate } from '../../../desktop/src/i18n/catalog'
import { en } from '../../../desktop/src/i18n/locales/en'

// Rows 1 and 2 are missing opposite forecasts. Row 5 has the wrong literal
// QC code. The baseline residuals (+4, -3) and candidate residuals (-1, +5)
// give opposite MAE and MSE rankings. Dropping row 3 reverses the MAE result.
const rows = [
  'private-r18-a,1001.15625,1034.15625,NA,01',
  'private-r18-b,1002.15625,NA,1048.15625,01',
  'private-r18-c,1003.15625,1007.15625,1002.15625,01',
  'private-r18-d,1014.15625,1011.15625,1019.15625,01',
  'private-r18-e,1025.15625,1025.15625,1088.15625,1',
]
const header = 'station,obs,baseline,candidate,QC'
const bytes = Buffer.from([header, ...rows, ''].join('\r\n'))
const digest = createHash('sha256').update(bytes).digest('hex')
export const reportFolder = {
  name: 'isolated-comparison-r18', table: 'surface-r18.csv', header, digest,
  data: bytes.toString('base64'),
  question: 'Keep only QC = 01, compare MAE of candidate and baseline against obs and deliver a report',
}
const privateFields = rows.flatMap(row => row.split(',').slice(0, 4)).filter(cell => cell !== 'NA')
export const reportPrivate = [reportFolder.name, reportFolder.question, reportFolder.data, ...privateFields]
export const reportExcluded = [
  ...reportPrivate, en['research.assistant.tripleSkill'], en['research.assistant.triplePositive'],
  en['research.assistant.tripleNegative'], en['research.assistant.reportTripleQuestion'], en['research.assistant.reportTripleClaim'],
]
export const reportVisible = [
  translate('en', 'research.assistant.reportMetricQuestion', { metric: 'MAE' }),
  translate('en', 'research.assistant.reportMetricClaim', { metric: 'MAE' }),
  translate('en', 'research.assistant.tripleSample', { valid: 2, rows: 5, excluded: 3, missing: 2, rejected: 1 }),
  translate('en', 'research.assistant.tripleMetricPositive', { metric: 'MAE' }),
  translate('en', 'research.assistant.tripleMaeChanged', { row: 3 }),
  translate('en', 'research.assistant.tripleWins', { improved: 1, tied: 0, worsened: 1 }),
  en['research.assistant.reportTripleUnstable'],
]
const expected = [
  '# ' + en['research.assistant.reportTitle'], ...reportVisible, reportFolder.table, 'SHA-256 ' + digest,
  'QC · ' + en['research.assistant.tableQuality'] + ' · ["01"]',
  en['research.assistant.tripleBaseline'] + ' · baseline − obs · ' + en['research.assistant.tableBias'] + ' 0.5 · MAE 3.5 · RMSE 3.53553',
  en['research.assistant.tripleCandidate'] + ' · candidate − obs · ' + en['research.assistant.tableBias'] + ' 2 · MAE 3 · RMSE 3.60555',
  translate('en', 'research.assistant.tripleMaeDeletion', { positive: 1, negative: 1, zero: 0 }),
  en['research.assistant.tripleMaeLimit'],
]

// The export checks the selected table asynchronously. Intercept the actual
// download event for this one click and inspect its Blob in memory only.
export const captureReport = (button: string) => `(async () => {
  const trigger = (${button})
  const create = URL.createObjectURL
  let pending, intercept, timeout
  try {
    const blob = await new Promise((resolve, reject) => {
      intercept = event => {
        const link = event.target?.closest?.('a[download]')
        if (!link) return
        event.preventDefault()
        if (link.download !== 'research-${digest.slice(0, 12)}.md' ||
            !link.href.startsWith('blob:' + location.origin + '/') || link.href !== pending?.href ||
            pending.blob.type !== 'text/markdown;charset=utf-8' || pending.blob.size > 16384) {
          reject(Error('Unexpected report download'))
        } else resolve(pending.blob)
      }
      document.addEventListener('click', intercept, true)
      URL.createObjectURL = blob => {
        const href = create.call(URL, blob)
        pending = { href, blob }
        return href
      }
      timeout = setTimeout(() => reject(Error('No report download')), 10000)
      trigger.click()
    })
    const text = await blob.text()
    const missing = ${JSON.stringify(expected)}.findIndex(value => !text.includes(value))
    if (missing >= 0 || ${JSON.stringify(reportExcluded)}.some(value => text.includes(value))) {
      throw Error('Report content mismatch: ' + (missing < 0 ? 'unexpected field' : 'item ' + missing))
    }
    return true
  } finally {
    clearTimeout(timeout)
    document.removeEventListener('click', intercept, true)
    URL.createObjectURL = create
  }
})()`
