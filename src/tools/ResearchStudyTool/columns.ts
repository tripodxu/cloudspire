import { z } from 'zod/v4'
import { ForecastResiduals } from './forecastResiduals.js'
import { seriesDimension } from './seriesDimension.js'
import { groupTimeAxis, knownInstant, type TimeAxis, type TimeWindow } from './timeAxis.js'

const name = z.string().trim().min(1).max(128)
const quality = z.strictObject({
  column: name,
  allow: z.array(z.string().min(1).max(64).refine(code =>
    code === code.trim() && !missing(code) && !/[\0\r\n\t",]/.test(code), 'Use non-missing literal quality codes'))
    .min(1).max(16).refine(codes => new Set(codes).size === codes.length, 'Quality codes must be unique'),
}).describe('Use only documented, accepted row flags. Match exact text including case and leading zeros. Never infer a code.').optional()
export const columnSpec = z.strictObject({
  reference: name, estimate: name, baseline: name.optional(),
  cellArea: name.optional().describe('Documented positive cell areas in one common unit. One valid window, unique grid cell keys and a baseline. Reports byArea in addition to equal-row scores.'),
  keys: z.array(name).min(1).max(8).optional().describe('Columns forming one unique observation key, e.g. station and time'),
  missing: z.array(z.number()).max(16).optional().describe('Documented numeric fill values shared by these columns'),
  quality,
}).refine(({ quality, reference, estimate, baseline, keys, cellArea }) => !quality ||
  ![reference, estimate, baseline, cellArea, ...keys ?? []].includes(quality.column), 'Use a separate quality column')
  .refine(({ cellArea, reference, estimate, baseline, keys }) => !cellArea ||
    (!!baseline && !!keys?.length && ![reference, estimate, baseline, ...keys].includes(cellArea)),
  'Use distinct grid cell keys, two forecasts, one reference and a separate cell area column')
type Columns = z.infer<typeof columnSpec>
export type ColumnQuality = NonNullable<Columns['quality']>
type Sample = {
  reference: number[], estimate: number[], baseline: number[], ordinals: number[], rows: number,
  qualityRejected?: number, residuals?: ForecastResiduals,
  areas?: string[]
}
type Selection = Partial<Columns> & { reference: string }

function finite(value: number) {
  if (!Number.isFinite(value)) throw Error('Numeric overflow')
  return value
}

// Compensated accumulation matters for signed anomalies and residuals.
function accumulator() {
  let sum = 0, correction = 0, scale = 1
  function rescale(factor: number) {
    sum *= factor
    correction *= factor
  }
  return {
    add(value: number) {
      value /= scale
      let next = sum + value
      // A partial sum can overflow even when its final mean or sum is finite.
      if (!Number.isFinite(next)) {
        rescale(0.5)
        scale *= 2
        value *= 0.5
        next = sum + value
      }
      correction += Math.abs(sum) >= Math.abs(value) ? (sum - next) + value : (value - next) + sum
      sum = next
    },
    rescale,
    value(count = 1) { return finite((sum + correction) / count * scale) },
  }
}

// Binary scaling keeps ordinary arithmetic unchanged. Square the normalized
// residual and restore its units only after taking the square root.
function scaleFor(magnitude: number) {
  return magnitude === 0 ? 1 : 2 ** Math.min(1023, Math.floor(Math.log2(magnitude)))
}

function errors() {
  const signed = accumulator(), absolute = accumulator(), square = accumulator()
  let scale = 0
  return {
    add(error: number) {
      if (error === 0) return
      const magnitude = Math.abs(finite(error))
      signed.add(error)
      absolute.add(magnitude)
      if (magnitude >= 2 * scale) {
        const next = scaleFor(magnitude)
        const ratio = scale / next
        square.rescale(ratio * ratio)
        scale = next
      }
      const normalized = error / scale
      square.add(normalized * normalized)
    },
    squared(count: number) { return { scale, mse: square.value() / count } },
    finish(compare: string, count: number) {
      return { compare, biasCompareMinusColumn: signed.value(count),
        mae: absolute.value(count), rmse: finite(Math.sqrt(square.value(count)) * scale) }
    },
  }
}

function skill(model: ReturnType<typeof errors>, control: ReturnType<typeof errors>, count: number) {
  const a = model.squared(count), b = control.squared(count)
  if (!b.scale) return null
  const ratio = a.scale / b.scale
  return finite(1 - a.mse / b.mse * ratio * ratio)
}

export function missing(value: string) {
  return !value || /^(?:NA|N\/A|null|NaN)$/i.test(value)
}

function decimal(raw: string) {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return null
  const value = Number(raw)
  if (!Number.isFinite(value) || (value === 0 && /^[^eE]*[1-9]/.test(raw))) return null
  return value
}

// Apply the same decimal and fill rules to full samples and selected operands.
export function observationNumber(cell: string, fill?: readonly number[]) {
  const raw = cell.trim()
  if (missing(raw)) return null
  const value = decimal(raw)
  if (value === null) throw Error('Expected finite decimal observations')
  return fill?.includes(value) ? null : value
}

// Quoted CSV and ambiguous headers require upstream decoding.
export function table(text: string, selected: string[] = []) {
  const [header, ...records] = text.replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/)
  const delimiter = header?.includes('\t') ? '\t' : ','
  const fields = header?.split(delimiter).map(value => value.trim()) ?? []
  if (text.includes('"') || fields.includes('') || new Set(fields).size !== fields.length ||
      new Set(selected).size !== selected.length || selected.some(key => !fields.includes(key))) {
    throw Error('Need unquoted CSV/TSV with unique headers and distinct matching columns')
  }
  function cells(row: string) {
    const values = row.split(delimiter)
    if (values.length !== fields.length) throw Error('Inconsistent table width')
    return values
  }
  return { fields, records, cells }
}

export type TableSample = {
  text: string
  sourceRows?: readonly number[]
  columns?: Columns
  time?: string
  series?: {
    time: string, value: string, missing?: readonly number[], quality?: Columns['quality'], combine?: { column: string },
  }
}

// Keep the whole row for projection checks. Explicit site IDs stay textual:
// neither a measured column nor a missing label can identify a station.
export function seriesRows(text: string, series: NonNullable<TableSample['series']>, sourceRows?: readonly number[]) {
  const { fields, cells, records } = table(text)
  const measurements = [series.time, series.value, series.combine?.column, series.quality?.column]
  const station = fields.findIndex(name => !measurements.includes(name) &&
    seriesDimension(name) === 'site')
  const clock = fields.indexOf(series.time)
  function siteOf(values: string[]) {
    const label = values[station]?.trim()
    return label && !missing(label) ? label : undefined
  }
  function* selectedCells() {
    if (sourceRows) {
      for (const row of sourceRows) yield cells(records[row - 1]!)
    } else {
      for (const record of records) yield cells(record)
    }
  }
  function* observations() {
    if (station < 0) return
    const value = fields.indexOf(series.value)
    const quality = series.quality && fields.indexOf(series.quality.column)
    for (const row of selectedCells()) {
      if (series.quality && quality !== undefined && !series.quality.allow.includes(row[quality]!)) continue
      if (observationNumber(row[value]!, series.missing) !== null) yield { label: row[clock]!.trim(), site: siteOf(row) }
    }
  }
  function singleSite() {
    if (station < 0) return
    let site: string | undefined
    for (const values of selectedCells()) {
      const label = siteOf(values)
      if (!label || (site && site !== label)) return
      site = label
    }
    return site
  }
  function selected(point: { row: number, utc: string, start?: string }) {
    const values = cells(records[point.row - 1]!)
    const time = point.start ?? point.utc
    values[clock] = time.replace(/\.000Z$/, 'Z')
    return { time, site: siteOf(values), sample: { text: fields.join('\t') + '\n' + values.join('\t'), series } }
  }
  return { selected, singleSite, observations }
}

// Local labels match literally. Only a known explicit offset identifies a
// UTC instant. A time key alone must be unique even in an unscored read.
function seriesKey(raw: string, seen?: Set<string | number>) {
  const key = raw.length <= 32 && /(?:Z|[+-]\d\d:\d\d)$/.test(raw)
    ? knownInstant(raw.replace(' ', 'T')) : raw
  if (seen) {
    if (missing(raw) || raw.length > 32 || key === null || seen.has(key)) throw Error('Ambiguous series time')
    seen.add(key)
  }
  return key ?? raw
}

// This only detects copies of a scored table or a verifiable row/column
// projection. A failed match says nothing about upstream independence.
export function sharedTableSample(a: TableSample, b: TableSample) {
  const selected = a.series ?? b.series
  if ((!selected && !a.columns && !b.columns) || [a, b].some(({ text }) =>
    text.length > 1_048_576 || text.includes('\0') || /\r(?!\n)/.test(text))) return false
  try {
    // Changing a cell weight or a quality mask does not create independent observations.
    // Never drop a field that either selection uses for data or identity.
    const flags = new Set<string>()
    for (const { columns, series } of [a, b]) {
      const flag = columns?.quality ?? series?.quality
      if (flag) flags.add(flag.column)
      if (columns?.cellArea) flags.add(columns.cellArea)
    }
    for (const { columns, series, time } of [a, b]) {
      for (const field of [columns?.reference, columns?.estimate, columns?.baseline, ...columns?.keys ?? [],
        time, series?.time, series?.value, series?.combine?.column]) if (field) flags.delete(field)
    }
    const tables = [a, b].map(source => {
      const parsed = table(source.text)
      // Compare only the replayed selection. A second station in the original
      // can repeat a valid time or move these observations to different rows.
      const records = source.sourceRows?.map(row => parsed.records[row - 1]!) ?? parsed.records
      return { ...parsed, records, names: parsed.fields.filter(field => !flags.has(field)) }
    })
    if (tables.some(t => !t.records.length || t.fields.length > 256 ||
        t.records.length * t.fields.length > 100_000)) return false
    tables.sort((x, y) => x.records.length - y.records.length || x.names.length - y.names.length)
    const small = tables[0]!, large = tables[1]!
    const fields = small.names
    if (!fields.every(name => large.fields.includes(name))) return false
    const numeric = new Set<string>()
    const fills = new Set<number>()
    let keyed = false
    for (const { columns, time } of [a, b]) {
      if (!columns) continue
      const { reference, estimate, baseline, keys, missing: sentinels } = columns
      for (const value of sentinels ?? []) fills.add(value)
      for (const name of [reference, estimate, baseline]) if (name && fields.includes(name)) numeric.add(name)
      const ids = [...(keys ?? []), ...(time ? [time] : [])]
      if (ids.length && ids.every(name => fields.includes(name))) keyed = true
    }
    // A wider table selected as a series may still contain a complete scored
    // projection even when the smaller table omits the series time column.
    const scored = numeric.size > 0 && (keyed || (numeric.size >= 2 &&
      (small.records.length > 1 || large.records.length === 1)))
    // A derived statistic depends on both inputs. A projection of either
    // observed column is still a copy, even if its operand order changed.
    const seriesValues = [selected?.value, selected?.combine?.column].filter((field): field is string =>
      !!selected && !!field && field !== selected.time && fields.includes(field) && fields.includes(selected.time) &&
      [a, b].every(({ series: s }) => !s ||
        (s.time === selected.time && (s.value === field || s.combine?.column === field))))
    const series = seriesValues.length ? selected : undefined
    if (!scored) {
      if (!series) return false
      for (const field of seriesValues) numeric.add(field)
      for (const entry of [a, b]) for (const code of entry.series?.missing ?? []) fills.add(code)
    }

    // Retain multiplicities. Text identifiers such as 001 are distinct
    // from 1, even though 1.0 and 1e0 on a scored axis are equivalent.
    let observed = false
    const remaining = new Map<string, number>()
    for (const current of [small, large]) {
      const indices = fields.map(name => current.fields.indexOf(name))
      const times = !scored && series ? new Set<string | number>() : undefined
      for (const row of current.records) {
        const cells = current.cells(row)
        const values = indices.map((index, i) => {
          const raw = cells[index]!.trim()
          if (!numeric.has(fields[i]!)) return series?.time === fields[i] ? seriesKey(raw, times) : raw
          if (missing(raw)) return null
          const value = decimal(raw)
          // A rejected row can contain a nonnumeric placeholder. Preserve it
          // literally for copy detection without counting it as an observation.
          if (value === null && flags.size) return raw
          if (value === null) throw Error('Not a numeric sample')
          if (current === small && (scored || seriesValues.includes(fields[i]!)) && !fills.has(value)) observed = true
          return value
        })
        const key = JSON.stringify(values)
        const count = remaining.get(key) ?? 0
        if (current === small) remaining.set(key, count + 1)
        else if (count === 1) remaining.delete(key)
        else if (count > 1) remaining.set(key, count - 1)
      }
    }
    return observed && !remaining.size
  } catch {
    // Prose or malformed tables cannot establish a tabular relationship.
    return false
  }
}

type ColumnProfile = {
  name: string, valid: number, missing: number, numeric: boolean,
  min?: number, max?: number, mean?: number,
}

/** Count non-missing cells independently. A mixed column has no numeric
 * summary. Never infer a sentinel, unit, time axis or role from a heading. */
export function inspectTable(
  text: string, fill: readonly number[] = [], quality?: ColumnQuality,
): { rows: number, columns: ColumnProfile[], qualityRejected?: number } {
  const markers = columnSpec.shape.missing.parse(fill) ?? []
  if (text.includes('\0') || /\r(?!\n)/.test(text)) throw Error('Expected plain text with LF or CRLF line endings')
  const rule = columnSpec.shape.quality.parse(quality)
  const { fields, records, cells } = table(text, rule ? [rule.column] : [])
  if (!records.length) throw Error('Expected data rows after the header')
  const flag = rule ? fields.indexOf(rule.column) : -1
  const accepted = rule && new Set(rule.allow)
  let rejected = 0
  const profiles = fields.map(name => ({
    name, valid: 0, numeric: true, min: Infinity, max: -Infinity, sum: accumulator(),
  }))
  for (const row of records) {
    const values = cells(row)
    if (accepted && !accepted.has(values[flag]!)) {
      rejected++
      continue
    }
    for (const [index, cell] of values.entries()) {
      if (index === flag) {
        profiles[index]!.valid++
        profiles[index]!.numeric = false
        continue
      }
      const raw = cell.trim()
      if (missing(raw)) continue
      const column = profiles[index]!
      const value = decimal(raw)
      if (value !== null && markers.includes(value)) continue
      column.valid++
      if (!column.numeric) continue
      if (value === null) {
        column.numeric = false
        continue
      }
      column.min = Math.min(column.min, value)
      column.max = Math.max(column.max, value)
      column.sum.add(value)
    }
  }
  const rows = records.length
  const columns = profiles.map(({ name, valid, numeric, min, max, sum }) => {
    const counts = { name, valid, missing: rows - rejected - valid }
    if (!numeric || valid === 0) return { ...counts, numeric: false }
    // Rounding after rescaling can put a mean one ULP outside the column.
    const mean = Math.max(min, Math.min(max, sum.value(valid)))
    return { ...counts, numeric: true, min, max, mean }
  })
  return { rows, columns, ...(rule && { qualityRejected: rejected }) }
}

export function parseSample(
  text: string,
  { reference, estimate, baseline, missing: fill, keys, quality, cellArea }: Selection,
  axis?: Pick<TimeAxis, 'column'>,
) {
  const names = [reference, ...estimate ? [estimate] : [], ...baseline ? [baseline] : []]
  const { fields, records, cells } = table(text, [...names, ...keys ?? [], ...quality ? [quality.column] : [],
    ...cellArea ? [cellArea] : []])
  if (axis && cellArea) throw Error('Score one grid window at a time before temporal aggregation')
  const timeIndex = axis ? fields.indexOf(axis.column) : -1
  if (axis && (timeIndex < 0 || names.includes(axis.column) || axis.column === quality?.column)) {
    throw Error('Select an independent time column')
  }
  const flagIndex = quality ? fields.indexOf(quality.column) : -1
  const accepted = quality && new Set(quality.allow)
  let rejected = 0
  const indices = names.map(key => fields.indexOf(key))
  const keyIndices = keys?.map(key => fields.indexOf(key))
  const seen = new Set<string>()
  const sample: Sample = { reference: [], estimate: [], baseline: [], ordinals: [], rows: records.length }
  const areaIndex = cellArea ? fields.indexOf(cellArea) : -1
  if (cellArea) sample.areas = []
  if (baseline) sample.residuals = new ForecastResiduals()
  const timestamps: string[] = []
  for (const [index, row] of records.entries()) {
    const values = cells(row)
    if (axis) timestamps.push(values[timeIndex]!.trim())
    if (keyIndices) {
      const key = keyIndices.map(index => values[index]!.trim())
      const token = JSON.stringify(key)
      if (key.some(missing) || seen.has(token)) throw Error('Missing or duplicate observation keys')
      seen.add(token)
    }
    // A rejected or missing forecast still represents part of the listed
    // grid. Losing its area here would silently inflate domain coverage.
    if (sample.areas) {
      const raw = values[areaIndex]!
      const area = observationNumber(raw, fill)
      if (area === null || area <= 0) throw Error('Each listed grid cell needs a finite positive area in the same unit')
      sample.areas.push(raw)
    }
    // Check the full row and observation key first. A rejected observation
    // is not also a missing measurement, even if its value is a placeholder.
    if (accepted && !accepted.has(values[flagIndex]!)) {
      if (axis) throw Error('A calendar aggregation cannot silently skip quality exclusions')
      rejected++
      continue
    }
    const numbers = indices.map(index => observationNumber(values[index]!, fill))
    if (numbers.includes(null)) {
      if (axis) throw Error('A calendar aggregation cannot silently skip missing observations')
      continue
    }
    sample.ordinals.push(index + 1)
    sample.reference.push(numbers[0]!)
    if (estimate) sample.estimate.push(numbers[1]!)
    if (baseline) {
      sample.baseline.push(numbers[2]!)
      sample.residuals!.add(values[indices[0]!]!, values[indices[1]!]!, values[indices[2]!]!)
    }
  }
  if (!sample.reference.length) throw Error('No usable rows on the common sample')
  if (quality) sample.qualityRejected = rejected
  return { sample, timestamps }
}

export function sampleCounts({ reference, rows, qualityRejected }: Sample) {
  const valid = reference.length
  return { rows, valid, missing: rows - valid - (qualityRejected ?? 0),
    ...(qualityRejected !== undefined && { qualityRejected }) }
}

function summarize(sample: Sample, { reference, estimate, baseline, keys }: Selection) {
  const sum = accumulator(), model = errors(), control = errors()
  const valid = sample.reference.length
  let minimum = Infinity, maximum = -Infinity
  for (const [index, value] of sample.reference.entries()) {
    sum.add(value)
    minimum = Math.min(minimum, value)
    maximum = Math.max(maximum, value)
    if (estimate) model.add(sample.residuals?.estimate[index] ?? sample.estimate[index]! - value)
    if (baseline) control.add(sample.residuals?.baseline[index] ?? sample.baseline[index]! - value)
  }
  const scores = sample.residuals?.scores()
  const stats = {
    column: reference, ...sampleCounts(sample),
    minimum, maximum, sum: sum.value(), mean: sum.value() / valid,
    ...(estimate && { paired: { ...model.finish(estimate, valid), ...scores?.estimate } }),
  }
  return { stats, uniqueKeys: keys ? true : null,
    ...(baseline && {
      baseline: { ...control.finish(baseline, valid), ...scores?.baseline },
      mseSkill: scores ? scores.mseSkill : skill(model, control, valid),
    }) }
}

export function computeColumn(text: string, column: string, compare?: string) {
  const selection = { reference: name.parse(column), estimate: name.optional().parse(compare) }
  return summarize(parseSample(text, selection).sample, selection).stats
}

// Center differences from one observation to preserve variations smaller
// than the spacing of a large rounded mean. Scale each series independently.
function distribution(values: number[]) {
  let maximum = 0
  for (const value of values) maximum = Math.max(maximum, Math.abs(value))
  const scale = scaleFor(maximum)
  const anchor = values[0]! / scale
  const total = accumulator(), shifted = accumulator(), squares = accumulator()
  for (const value of values) {
    total.add(value)
    shifted.add(value / scale - anchor)
  }
  const offset = shifted.value() / values.length
  const centered = (index: number) => (values[index]! / scale - anchor) - offset
  for (let i = 0; i < values.length; i++) squares.add(centered(i) ** 2)
  const energy = squares.value()
  const mean = total.value(values.length)
  const populationStdDev = finite(Math.sqrt(energy / values.length) * scale)
  return { centered, energy, stats: { mean, populationStdDev } }
}

function signedDifferences(sample: Sample) {
  let negative = 0, positive = 0, oppositeSigns = 0
  let minimum = { value: Infinity, row: 0 }
  let maximum = { value: -Infinity, row: 0 }
  for (const [index, ref] of sample.reference.entries()) {
    const estimate = sample.estimate[index]!
    const value = sample.residuals?.estimate[index] ?? estimate - ref
    const row = sample.ordinals[index]!
    if (value < 0) negative++
    if (value > 0) positive++
    if (Math.sign(estimate) * Math.sign(ref) < 0) oppositeSigns++
    if (value < minimum.value) minimum = { value, row }
    if (value > maximum.value) maximum = { value, row }
  }
  return { direction: 'estimate - reference', negative, zero: sample.reference.length - negative - positive,
    positive, oppositeSigns, minimum, maximum }
}

// Only absorb rounding noise at the pair's own scale. An absolute floor
// would erase genuine order near zero. Close pairs need not be transitive.
function tied(a: number, b: number) {
  return Math.abs(a - b) <= 8 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b))
}

// Classify all unordered row pairs in O(n log n) time and O(n) space.
// Sort strictly, then find each value's own tie interval with moving bounds.
function ordering({ reference, estimate }: Sample) {
  const n = reference.length
  const pairs = n * (n - 1) / 2
  const rows = Array.from(estimate.keys()).sort((a, b) => estimate[a]! - estimate[b]!)
  const rank = new Uint32Array(n), lower = new Uint32Array(n), upper = new Uint32Array(n)
  let left = 0, right = 0, estimateTies = 0
  for (const [i, row] of rows.entries()) {
    const value = estimate[row]!
    while (left < i && !tied(estimate[rows[left]!]!, value)) left++
    while (right < n && tied(estimate[rows[right]!]!, value)) right++
    rank[row] = i
    lower[row] = left
    upper[row] = right
    estimateTies += i - left
  }

  // The Fenwick tree holds estimate ranks of rows whose references are
  // strictly smaller than the current one. Prefix counts exclude the end.
  rows.sort((a, b) => reference[a]! - reference[b]!)
  const tree = new Uint32Array(n + 1)
  function prefix(end: number) {
    let count = 0
    for (let k = end; k > 0; k -= k & -k) count += tree[k]!
    return count
  }
  let smaller = 0, concordant = 0, discordant = 0, tiedEstimate = 0
  for (const [i, row] of rows.entries()) {
    while (smaller < i && !tied(reference[rows[smaller]!]!, reference[row]!)) {
      const position = rank[rows[smaller]!]! + 1
      for (let k = position; k <= n; k += k & -k) tree[k] = tree[k]! + 1
      smaller++
    }
    const below = prefix(lower[row]!), through = prefix(upper[row]!)
    concordant += below
    discordant += smaller - through
    tiedEstimate += through - below
  }
  // Estimate ties not encountered in the strict-reference sweep tie both.
  const tiedBoth = estimateTies - tiedEstimate
  const tiedReference = pairs - concordant - discordant - estimateTies
  return { concordant, discordant, tiedReference, tiedEstimate, tiedBoth, pairs }
}

export function scoreSample(sample: Sample, columns: Columns) {
  const { stats, ...comparison } = summarize(sample, columns)
  const reference = distribution(sample.reference)
  function compare(values: number[], residuals?: number[]) {
    const series = distribution(values)
    const product = accumulator()
    let maxAbsoluteError = 0
    for (let i = 0; i < values.length; i++) {
      product.add(reference.centered(i) * series.centered(i))
      maxAbsoluteError = Math.max(maxAbsoluteError, Math.abs(residuals?.[i] ?? values[i]! - sample.reference[i]!))
    }
    const norm = Math.sqrt(reference.energy * series.energy)
    const pearson = values.length < 2 || !norm ? null : Math.max(-1, Math.min(1, product.value() / norm))
    return { ...series.stats, pearson, maxAbsoluteError }
  }
  const byArea = columns.cellArea && sample.areas && sample.residuals
    ? { column: columns.cellArea, ...sample.residuals.byArea(sample.areas, sample.ordinals) } : undefined
  return { ...stats, ...comparison, ...(byArea && { byArea }), differences: signedDifferences(sample), ordering: ordering(sample), diagnostics: {
    reference: reference.stats, estimate: compare(sample.estimate, sample.residuals?.estimate),
    ...(columns.baseline && { baseline: compare(sample.baseline, sample.residuals?.baseline) }),
  } }
}

/** Use the same valid rows for every series. Errors are estimate or baseline
 * minus reference. Population standard deviations divide by n. Pearson r is
 * relative to the reference, and null for fewer than two pairs or a constant
 * series. A perfect baseline has no defined MSE skill score. */
export function scoreTable(text: string, columns: Columns, time?: TimeAxis, window?: TimeWindow) {
  const selected = columnSpec.parse(columns)
  const { sample, timestamps } = parseSample(text, selected, time)
  const stats = scoreSample(sample, selected)
  if (!time) return { ...stats, aggregate: undefined }
  const { groups, labels, interval, reduction } = groupTimeAxis(time, timestamps, window)
  const reduce = (values: number[]) => groups.map(indices => {
    const total = accumulator()
    for (const index of indices) total.add(values[index]!)
    return total.value(reduction === 'mean' ? indices.length : 1)
  })
  const aggregate = scoreSample({
    reference: reduce(sample.reference), estimate: reduce(sample.estimate),
    baseline: selected.baseline ? reduce(sample.baseline) : [],
    residuals: sample.residuals?.aggregate(groups, reduction),
    ordinals: groups.map((_, index) => index + 1), rows: groups.length,
  }, selected)
  return { ...stats, aggregate: { ...aggregate, first: labels[0], last: labels[labels.length - 1], interval, reduction } }
}
