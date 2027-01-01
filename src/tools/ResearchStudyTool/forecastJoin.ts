import { missing, observationNumber, table, type TableSample } from './columns.js'
import { decisionKey, forecastClockRole, sourceTime } from './measurementKeys.js'
import type { MeasurementSpec } from './measurements.js'
import { seriesDimension } from './seriesDimension.js'
import { usable, type StudySource, type StudySources } from './sources.js'
import { TimeCoverageError } from './timeAxis.js'

type Columns = NonNullable<TableSample['columns']>
type Field = MeasurementSpec['left']
type Clock = NonNullable<ReturnType<typeof forecastClockRole>>
type Role = Clock | 'decision' | 'unit' | 'variable' | 'statistic'

function requireCoverage(ok: unknown, message: string): asserts ok {
  if (!ok) throw new TimeCoverageError(message)
}

function role(field: string, value: string): Role | undefined {
  if (decisionKey(field)) return 'decision'
  const name = field.startsWith(value + '_') ? field.slice(value.length + 1) : field
  if (name === 'unit' || name === 'variable' || name === 'statistic') return name
  // Split products may have ordinary clock names or the usual column prefix.
  return forecastClockRole(name)
}

const spatialName = (key: string) => key.toLowerCase().replace(/[ _-]/g, '')
const latitude = (key: string) => /^(?:lat|latitude|纬度|緯度)$/u.test(spatialName(key))
const longitude = (key: string) => /^(?:lon|longitude|经度|經度)$/u.test(spatialName(key))
const cell = (key: string) => /^(?:(?:grid)?cell|grid)(?:id|index|no)?$/u.test(spatialName(key))

// Supplemental coordinates must match, but cannot make a duplicated station
// or cell look unique. Never coerce a station identifier to a number.
function spatialIdentity(keys: string[], field: Field) {
  if (field.space?.support === 'station') {
    const station = keys.find(key => seriesDimension(key) === 'site' && !/name|名/iu.test(key))
    if (station) return [station]
  }
  if (field.space?.support === 'grid') {
    const id = keys.find(cell)
    if (id) return [id]
    const lat = keys.find(latitude), lon = keys.find(longitude)
    if (lat && lon) return [lat, lon]
  }
  throw new TimeCoverageError('Use a common station ID or grid cell key. A station name alone cannot align observations.')
}

const clocks = { issued: 'init_time', available: 'available_at', inputs: 'inputs_available_at',
  revision: 'revised_at', lead: 'lead_hours', start: 'window_start' } as const

function readProduct(source: StudySource, value: string, field: Field, keys: string[], identity: string[],
  alias: string, extra: string[] = []) {
  const { fields, records, cells } = table(source.text, [value, ...keys, ...extra])
  const forecast = field.kind === 'forecast'
  const index = new Map<Role, number>()
  for (const [i, name] of fields.entries()) {
    const key = role(name, value)
    if (key) {
      requireCoverage(!index.has(key) && ![value, ...keys, ...extra].includes(name),
        'Use distinct, unambiguous source columns for units, decision and forecast clocks.')
      index.set(key, i)
    } else if (seriesDimension(name) || latitude(name) || longitude(name) || cell(name)) {
      requireCoverage(keys.includes(name), 'Include all station, cell, location and level identifiers in the common keys.')
    }
  }
  requireCoverage(index.has('unit') && index.has('valid') && (field.statistic === 'instant' || index.has('start')),
    'Each original requires unit, valid_time and, for interval values, window_start.')
  if (forecast) {
    requireCoverage(index.has('issued') && index.has('decision') && index.has('available'),
      'Each forecast requires init_time, available_at and decision_time with UTC offsets.')
  } else {
    requireCoverage(!index.has('issued'), 'Do not use a forecast initialization as a verifying observation.')
  }
  const retained = forecast ? Object.entries(clocks).filter(([key]) => index.has(key as Clock)) : []
  const columns = [alias, ...extra, ...retained.map(([, name]) => alias + '_' + name)]
  const measurement = [value, ...extra].map(name => fields.indexOf(name))
  const keyIndices = keys.map(name => fields.indexOf(name))
  const unique = identity.map(name => fields.indexOf(name))
  const lat = fields.findIndex(latitude), lon = fields.findIndex(longitude)
  const seen = new Set<string>(), locations = new Set<string>()
  const rows = new Map<string, { ordinal: number, keys: string[], valid: string, decision?: string, values: string[] }>()
  for (const [i, row] of records.entries()) {
    const parts = cells(row)
    const get = (key: Role) => parts[index.get(key)!]?.trim()
    const labels = keyIndices.map(n => parts[n]!.trim())
    const id = JSON.stringify(unique.map(n => parts[n]!.trim()))
    requireCoverage(!labels.some(missing) && !seen.has(id), 'Missing or duplicate station or cell in a forecast comparison.')
    seen.add(id)
    if (lat >= 0 && lon >= 0) {
      const y = observationNumber(parts[lat]!), x = observationNumber(parts[lon]!)
      const west = field.space?.longitude === '0..360' ? 0 : -180
      const east = field.space?.longitude === '-180..180' ? 180 : 360
      requireCoverage(y !== null && x !== null && Math.abs(y) <= 90 && x >= west && x <= east,
        'Check the latitude and longitude ranges of the selected rows.')
      // Check duplicated cells, including the longitude seam, without
      // silently rounding two source labels into a cross-file match.
      const location = JSON.stringify([y, x < 0 ? x + 360 : x === 360 ? 0 : x])
      if (field.space?.support === 'grid') {
        requireCoverage(!locations.has(location), 'Duplicate coordinates on this grid. Check the longitude seam.')
        locations.add(location)
      }
    }
    requireCoverage(get('unit') === field.unit && (!index.has('variable') || get('variable') === field.variable) &&
      (!index.has('statistic') || get('statistic') === field.statistic),
    'Match the physical variable, statistic and exact source units before joining forecasts.')
    const valid = get('valid')!
    requireCoverage(sourceTime(valid) === sourceTime(field.end) &&
      (!index.has('end') || sourceTime(get('end')!) === sourceTime(field.end)) &&
      (!index.has('start') || sourceTime(get('start')!) === sourceTime(field.start ?? field.end)),
    'The UTC valid time and interval boundaries must match in all three originals.')
    const values = [...measurement.map(n => parts[n]!), ...retained.map(([key]) => get(key as Clock)!)]
    rows.set(JSON.stringify(labels), { ordinal: i + 1, keys: labels, valid, decision: get('decision'), values })
  }
  return { rows, columns, origin: { source: source.id, sourceHash: source.sourceHash, column: value } }
}

// Build only an in-memory view of authorized originals, in observation order.
// Reuse the ordinary table scorer, forecast clock checks and exact residuals.
// A row number in the score always refers to the original observation table.
export function joinForecasts(reference: StudySource, ids: { estimate: string, baseline: string },
  sources: StudySources, selected: Columns, pair: MeasurementSpec, before = Infinity) {
  function read(id: string) {
    const row = sources.get(id)
    if (row?.kind !== 'read' || !row.complete || !row.sourceHash || !usable(row) || row.index >= before) return
    return row
  }
  const estimate = read(ids.estimate), baseline = read(ids.baseline)
  if (!estimate || !baseline || !read(reference.id) ||
      new Set([reference, estimate, baseline].map(row => row.fileKey ?? row.artifact ?? row.digest)).size !== 3) return
  const { keys, cellArea, quality } = selected
  const { left, right } = pair
  requireCoverage(selected.baseline && keys?.length && left.kind && left.kind !== 'forecast' &&
    right.kind === 'forecast' && left.unit === right.unit && left.statistic === right.statistic &&
    (left.statistic !== 'instant' || !left.start || sourceTime(left.start) === sourceTime(left.end)),
  'Use observations or analyses, two forecasts and spatial keys for one verification window in the same unit.')
  const identity = spatialIdentity(keys, left)
  const columns = { ...selected, reference: '__reference', estimate: '__estimate', baseline: '__baseline' }
  const extras = [...quality ? [quality.column] : [], ...cellArea ? [cellArea] : []]
  const refs = readProduct(reference, selected.reference, left, keys, identity, columns.reference, extras)
  const model = readProduct(estimate, selected.estimate, right, keys, identity, columns.estimate)
  const control = readProduct(baseline, selected.baseline, right, keys, identity, columns.baseline)
  requireCoverage(refs.rows.size && refs.rows.size === model.rows.size && refs.rows.size === control.rows.size,
    'Use the same complete set of stations or cells in the three sources. No extra or absent rows can be dropped.')
  const line = (values: string[]) => {
    requireCoverage(!values.some(value => /[\t\r\n\0]/.test(value)), 'Ambiguous delimiters in the selected original fields.')
    return values.join('\t')
  }
  const records = [line([...keys, 'valid_time', 'decision_time', ...refs.columns, ...model.columns, ...control.columns])]
  const estimateRows: number[] = [], baselineRows: number[] = []
  for (const [key, observed] of refs.rows) {
    const a = model.rows.get(key), b = control.rows.get(key)
    requireCoverage(a && b, 'Match exact station or cell identifiers and coordinates in all three originals.')
    const cutoff = sourceTime(a.decision!)
    requireCoverage(cutoff !== null && cutoff === sourceTime(b.decision!) &&
      (observed.decision === undefined || cutoff === sourceTime(observed.decision)),
    'Use the same decision time for both original forecasts.')
    records.push(line([...observed.keys, observed.valid, a.decision!, ...observed.values, ...a.values, ...b.values]))
    estimateRows.push(a.ordinal)
    baselineRows.push(b.ordinal)
  }
  const joined = { keys, reference: refs.origin, estimate: { ...model.origin, rows: estimateRows },
    baseline: { ...control.origin, rows: baselineRows } }
  // Keep space for statistics and warnings in the tool's 20k character result.
  requireCoverage(JSON.stringify(joined).length <= 12_000, 'Split this verification into smaller documented spatial groups to preserve original row references.')
  const forecasts = [estimate, baseline].map(({ digest, fileKey, artifact }) => ({ digest, fileKey, artifact }))
  return { joined, columns, text: records.join('\n'), forecasts }
}
