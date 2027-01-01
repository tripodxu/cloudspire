import { table, type TableSample } from './columns.js'
import type { MeasurementSpec } from './measurements.js'
import { seriesDimension } from './seriesDimension.js'
import { spatialRows } from './spatialRows.js'
import { knownInstant, type TimeAxis } from './timeAxis.js'

// Only give a clock a role when the selected key actually names it.
// A generic "time" could be issue, model step or observation time.
function clockName(key: string) {
  return key.normalize('NFKC').toLowerCase().replace(/[ _-]/g, '').replace(/utc$/, '')
}

export function clockRole(key: string) {
  const name = clockName(key)
  if (seriesDimension(name) === 'initialization' || /^(?:issuetime|issuedat|起报时刻|起報時刻)$/u.test(name)) return 'issued'
  if (/^(?:(?:valid|verification|observation)time|validat|(?:(?:预报|預報)?有效|观测|觀測)(?:时刻|时间|時刻|時間))$/u.test(name)) return 'valid'
}

export function sourceTime(label: string) {
  return label.length <= 32 ? knownInstant(label.replace(/^(\d{4}-\d\d-\d\d) /, '$1T')) : null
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
      const time = sourceTime(label)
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

// Only clocks bound to an actual selected forecast column constrain that
// product. An unselected issue_time may refer to a different run in a wide
// table. Arrival of the verifying observation is not an input to a forecast.
function forecastRole(field: string, product: string) {
  if (!field.startsWith(product + '_')) return
  return forecastClockRole(field.slice(product.length + 1))
}

export function forecastClockRole(suffix: string) {
  switch (clockName(suffix)) {
    case 'leadhours': return 'lead'
    case 'windowstart': return 'start'
    case 'windowend': return 'end'
    case 'availableat': return 'available'
    case 'inputsavailableat': return 'inputs'
    case 'revisedat': return 'revision'
    default: return clockRole(suffix)
  }
}

export function decisionKey(field: string) {
  return ['decisiontime', 'forecastcutoff', '业务截止时间'].includes(clockName(field))
}

type Columns = NonNullable<TableSample['columns']>
export function productTimeKey(key: string, columns: Columns) {
  return decisionKey(key) || [columns.reference, columns.estimate, columns.baseline]
    .some(product => product && forecastRole(key, product))
}

// One row must represent one cell at a single verification instant or
// interval. A timestamp in the key must not hide duplicate cells.
export function gridWindow(text: string, columns: Columns, pair: MeasurementSpec): { issue: string } | { validTime: string } {
  const { left, right } = pair
  if (left.space?.support !== 'grid' || right.space?.support !== 'grid' ||
      !left.kind || left.kind === 'forecast' || right.kind !== 'forecast') {
    return { issue: 'Use a documented observed or analyzed grid and forecast on the same grid for cell area scores.' }
  }
  if (left.statistic === 'instant' && left.start && knownInstant(left.start) !== knownInstant(left.end)) {
    return { issue: 'Select one common valid instant before spatial weighting.' }
  }
  const temporal = (key: string) => clockRole(key) || productTimeKey(key, columns)
  if (!columns.keys?.length || columns.keys.some(temporal) || temporal(columns.cellArea!)) {
    return { issue: 'Use only spatial cell keys and a separate area column. Keep clocks outside the cell identity.' }
  }
  const { fields, records, cells } = table(text, columns.keys)
  const valid = fields.filter(key => clockRole(key) === 'valid')
  if (valid.length !== 1) return { issue: 'Supply one common valid_time column for this grid window.' }
  const check = spatialRows(fields, columns.keys, left.space, 'table')
  for (const row of records) check(cells(row))
  return { validTime: valid[0]! }
}

type Field = MeasurementSpec['left']
type ForecastClock = Partial<Record<NonNullable<ReturnType<typeof forecastRole>>, number>> & { reference?: Field }
type Timing = { issue: string } | { timing: 'retrospective' } | { timing: 'source-cutoff', decisionLeadHours: number }

// The verifying product may arrive later. Its own lead and initialization
// still have to identify an observation or a contemporaneous analysis.
export function referenceTimeIssue(field: Field, valid: number | null | undefined, init?: string, lead?: string) {
  if (lead !== undefined && !/^0+(?:\.0+)?$/.test(lead)) {
    return 'The verifying reference declares a nonzero or invalid forecast lead. Check the original product before scoring.'
  }
  if (init !== undefined && ((field.kind !== 'analysis' && field.kind !== 'reanalysis') ||
      valid == null || sourceTime(init) !== valid)) {
    return 'Only an analysis initialized at its valid time can carry an initialization as the verifying reference.'
  }
}

export function forecastTableTiming(text: string, columns: Columns,
  pair: MeasurementSpec, eventTime?: string, axis?: TimeAxis): Timing | undefined {
  const issued = knownInstant(pair.right.issuedAt ?? pair.left.issuedAt)
  const { fields, records, cells } = table(text)
  const products = [columns.estimate, columns.reference, columns.baseline]
  const deadlines = fields.flatMap((name, index) => decisionKey(name) ? [index] : [])
  if (issued === null) {
    if (deadlines.length && products.some(name => name && fields.some(field => forecastRole(field, name) === 'issued'))) {
      return { issue: 'Declare the selected forecast and its original initialization before testing a decision cutoff.' }
    }
    return
  }
  const start = knownInstant(pair.left.start ?? pair.left.end)!
  const end = knownInstant(pair.left.end)!
  if (deadlines.length > 1) return { issue: 'Use one unambiguous decision time for the forecast comparison.' }
  const cutoff = deadlines[0]
  // Calendar validation covers each aggregation label separately. Whole-day
  // and month labels are not UTC instants, nor is a start stamp a valid end.
  const multiple = !!axis || (pair.left.statistic === 'instant' && start !== end)
  if (multiple && cutoff !== undefined) {
    return { issue: 'Split operational comparisons by valid window and lead. Score calendar aggregates separately.' }
  }
  const common = axis
    ? axis.stamp === 'instant' || axis.stamp === 'end' ? fields.indexOf(axis.column) : -1
    : fields.indexOf(eventTime ?? 'valid_time')
  const clocks: ForecastClock[] = []
  if (eventTime && (decisionKey(eventTime) || clockRole(eventTime) === 'issued' || products.some(name => {
    const role = name && forecastRole(eventTime, name)
    return role && role !== 'end' && role !== 'valid'
  }))) return { issue: 'Use the valid time of the observation, not an initialization, arrival or decision time.' }
  for (const name of products) {
    if (!name) continue
    const product = name === columns.estimate ? pair.right : name === columns.reference ? pair.left : undefined
    const forecast = !product || !!product.issuedAt
    const clock: ForecastClock = {}
    for (const [index, field] of fields.entries()) {
      const role = forecastRole(field, name)
      if (!role) continue
      if (!forecast && (role === 'available' || role === 'inputs' || role === 'revision')) continue
      if (clock[role] !== undefined) return { issue: 'Resolve duplicate forecast time columns for the same product.' }
      clock[role] = index
    }
    if (cutoff !== undefined) {
      if (forecast && (clock.issued === undefined || clock.available === undefined)) {
        return { issue: 'For a decision time, use original <forecast>_init_time and <forecast>_available_at columns for every forecast including the baseline.' }
      }
      if (forecast && pair.left.statistic !== 'instant' && clock.start === undefined) {
        return { issue: 'Verify each forecast window start in the original table before comparing at a decision time.' }
      }
      if (common === cutoff || (common < 0 && clock.valid === undefined && clock.end === undefined)) {
        return { issue: 'Bind the decision to a valid_time or product window end in the source.' }
      }
    }
    if (Object.keys(clock).length) {
      if (!forecast) clock.reference = product
      clocks.push(clock)
    }
  }
  if (!clocks.length && common < 0) return { timing: 'retrospective' }
  let decision: number | undefined
  let first = Infinity, last = -Infinity
  for (const record of records) {
    const row = cells(record)
    const time = (index: number) => sourceTime(row[index]!.trim())
    if (cutoff !== undefined) {
      const stamp = time(cutoff)
      if (stamp === null || stamp < issued || stamp > start || (decision !== undefined && stamp !== decision)) {
        return { issue: 'Use a single UTC decision time between initialization and the start of verification. Split different decisions.' }
      }
      decision = stamp
    }
    let valid = common >= 0 ? time(common) : multiple ? undefined : end
    let from = multiple ? undefined : start
    if (valid === null || (valid !== undefined && (valid < start || valid > end || (!multiple && valid !== end)))) {
      return { issue: 'Match the source valid_time to the forecast target in UTC. Split distinct verification windows.' }
    }
    for (const clock of clocks) {
      if (!clock.reference && clock.issued !== undefined && time(clock.issued) !== issued) {
        return { issue: 'Match the original forecast and baseline initialization and valid window in UTC. Split different runs or windows.' }
      }
      for (const index of [clock.valid, clock.end, clock.start]) {
        if (index === undefined) continue
        const stamp = time(index)
        const expected: number | undefined = index === clock.start ? from : valid
        if (stamp === null || stamp < start || stamp > end || (expected !== undefined && stamp !== expected)) {
          return { issue: 'Match the actual valid window across the observation, forecast and baseline.' }
        }
        if (index === clock.start) from = stamp
        else valid = stamp
      }
    }
    if (valid !== undefined) {
      if (from !== undefined && from > valid) return { issue: 'Check the order of the verification window boundaries.' }
      first = Math.min(first, valid)
      last = Math.max(last, valid)
    }
    for (const clock of clocks) {
      if (clock.reference) {
        const issue = referenceTimeIssue(clock.reference, valid,
          clock.issued === undefined ? undefined : row[clock.issued]!.trim(),
          clock.lead === undefined ? undefined : row[clock.lead]!.trim())
        if (issue) return { issue }
        continue
      }
      if (clock.lead !== undefined) {
        const hours = row[clock.lead]!.trim()
        if (valid === undefined || !/^\d+(?:\.\d+)?$/.test(hours) || Number(hours) !== (valid - issued) / 3_600_000) {
          return { issue: 'Match forecast and baseline lead hours to the verified initialization and valid time.' }
        }
      }
      if (decision === undefined || clock.available === undefined) continue
      const available = time(clock.available)
      const revision = clock.revision === undefined ? available : time(clock.revision)
      const inputs = clock.inputs === undefined ? undefined : time(clock.inputs)
      if (available === null || available < issued || available > decision || revision === null || revision < issued || revision > decision ||
          inputs === null || (inputs !== undefined && inputs > Math.max(available, revision))) {
        return { issue: 'Check actual availability, inputs and revisions of both forecasts against the decision time with explicit UTC offsets. Exclude late versions.' }
      }
    }
  }
  if (multiple && pair.left.statistic === 'instant' && first !== Infinity && (first !== start || last !== end)) {
    return { issue: 'Match the first and last valid instants to the declared forecast range.' }
  }
  return decision === undefined ? { timing: 'retrospective' }
    : { timing: 'source-cutoff', decisionLeadHours: (end - decision) / 3_600_000 }
}
