import { table } from './columns.js'
import type { MeasurementSpec } from './measurements.js'
import { seriesDimension } from './seriesDimension.js'
import { knownInstant } from './timeAxis.js'

// Only give a clock a role when the selected key actually names it.
// A generic "time" could be issue, model step or observation time.
function clockRole(key: string) {
  const name = key.normalize('NFKC').toLowerCase().replace(/[ _-]/g, '').replace(/utc$/, '')
  if (seriesDimension(name) === 'initialization' || /^(?:issuetime|issuedat|起报时刻|起報時刻)$/u.test(name)) return 'issued'
  if (/^(?:(?:valid|verification|observation)time|validat|(?:(?:预报|預報)?有效|观测|觀測)(?:时刻|时间|時刻|時間))$/u.test(name)) return 'valid'
}

export function measurementKeyIssue(text: string, keys: string[] | undefined, pair: MeasurementSpec, calendar?: string) {
  const issued = knownInstant(pair.left.issuedAt ?? pair.right.issuedAt)
  if (issued !== null && calendar && clockRole(calendar) === 'issued') {
    return 'Aggregate by valid time, not the forecast issue time.'
  }
  if (!keys?.length) return
  const clocks = keys.map(key => {
    if (key === calendar) return // groupTimeAxis checks its labels and calendar boundaries.
    const role = clockRole(key)
    return role === 'issued' && issued === null ? undefined : role
  })
  if (!clocks.some(Boolean)) return
  const { fields, records, cells } = table(text, keys)
  const indices = keys.map(key => fields.indexOf(key))
  const start = knownInstant(pair.left.start ?? pair.left.end)!, end = knownInstant(pair.left.end)!
  const seen = new Set<string>()
  let first = Infinity, last = -Infinity
  for (const row of records) {
    const values = cells(row)
    const key = indices.map(index => values[index]!.trim())
    let valid: number | undefined
    for (const [index, role] of clocks.entries()) {
      if (!role) continue
      const label = key[index]!
      const time = label.length <= 32 ? knownInstant(label.replace(/^(\d{4}-\d\d-\d\d) /, '$1T')) : null
      if (time === null) return 'Use explicit UTC offsets on selected valid and issue time keys.'
      if (role === 'issued') {
        if (time !== issued) return 'Match the issue key to the declared forecast initialization. Separate different forecast runs.'
      } else {
        if (time < start || time > end || (valid !== undefined && time !== valid)) {
          return 'Match each selected valid time to the declared UTC window. Check forecast lead and issue time separately.'
        }
        valid = time
        first = Math.min(first, time)
        last = Math.max(last, time)
      }
      key[index] = String(time)
    }
    const token = JSON.stringify(key)
    if (seen.has(token)) return 'Duplicate observation keys after UTC alignment. Check station identifiers and time offsets.'
    seen.add(token)
  }
  // Instants include both endpoints. An interval label alone does not
  // establish whether it denotes the start or the end of its window.
  if (pair.left.statistic === 'instant' && clocks.includes('valid') && (first !== start || last !== end)) {
    return 'Match the first and last observed valid instants to the declared UTC range.'
  }
}
