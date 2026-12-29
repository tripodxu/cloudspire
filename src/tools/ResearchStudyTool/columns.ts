import { z } from 'zod/v4'
import { groupTimeAxis, type TimeAxis } from './timeAxis.js'

const name = z.string().trim().min(1).max(128)
export const columnSpec = z.strictObject({
  reference: name, estimate: name, baseline: name.optional(),
  keys: z.array(name).min(1).max(8).optional().describe('Columns forming one unique observation key, e.g. station and time'),
  missing: z.array(z.number()).max(16).optional().describe('Documented numeric fill values shared by these columns'),
})
type Columns = z.infer<typeof columnSpec>
type Sample = { reference: number[], estimate: number[], baseline: number[], ordinals: number[], rows: number }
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

function missing(value: string) {
  return !value || /^(?:NA|N\/A|null|NaN)$/i.test(value)
}

// Intentionally strict. Quoted CSV, mixed sentinels or unequal support
// require upstream decoding/alignment with the user's approved tools.
function parseSample(
  text: string,
  { reference, estimate, baseline, missing: fill, keys }: Selection,
  axis?: TimeAxis,
) {
  const [header, ...records] = text.replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/)
  const delimiter = header?.includes('\t') ? '\t' : ','
  const fields = header?.split(delimiter).map(value => value.trim()) ?? []
  const names = [reference, ...estimate ? [estimate] : [], ...baseline ? [baseline] : []]
  const selected = [...names, ...keys ?? []]
  if (text.includes('"') || fields.includes('') || new Set(fields).size !== fields.length ||
      new Set(selected).size !== selected.length || selected.some(key => !fields.includes(key))) {
    throw Error('Need unquoted CSV/TSV with unique headers and distinct matching columns')
  }
  const timeIndex = axis ? fields.indexOf(axis.column) : -1
  if (axis && (timeIndex < 0 || names.includes(axis.column))) throw Error('Select an independent time column')
  const indices = names.map(key => fields.indexOf(key))
  const keyIndices = keys?.map(key => fields.indexOf(key))
  const seen = new Set<string>()
  const sample: Sample = { reference: [], estimate: [], baseline: [], ordinals: [], rows: records.length }
  const timestamps: string[] = []
  for (const [index, row] of records.entries()) {
    const values = row.split(delimiter)
    if (values.length !== fields.length) throw Error('Inconsistent table width')
    if (axis) timestamps.push(values[timeIndex]!.trim())
    if (keyIndices) {
      const key = keyIndices.map(index => values[index]!.trim())
      const token = JSON.stringify(key)
      if (key.some(missing) || seen.has(token)) throw Error('Missing or duplicate observation keys')
      seen.add(token)
    }
    const numbers = indices.map(index => {
      const raw = values[index]!.trim()
      if (missing(raw)) return null
      const value = Number(raw)
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(value) ||
          (value === 0 && /^[^eE]*[1-9]/.test(raw))) {
        throw Error('Expected finite decimal observations')
      }
      return fill?.includes(value) ? null : value
    })
    if (numbers.includes(null)) {
      if (axis) throw Error('A calendar aggregation cannot silently skip missing observations')
      continue
    }
    sample.ordinals.push(index + 1)
    sample.reference.push(numbers[0]!)
    if (estimate) sample.estimate.push(numbers[1]!)
    if (baseline) sample.baseline.push(numbers[2]!)
  }
  if (!sample.reference.length) throw Error('No usable rows on the common sample')
  return { sample, timestamps }
}

function summarize(sample: Sample, { reference, estimate, baseline, keys }: Selection) {
  const sum = accumulator(), model = errors(), control = errors()
  const valid = sample.reference.length
  let minimum = Infinity, maximum = -Infinity
  for (const [index, value] of sample.reference.entries()) {
    sum.add(value)
    minimum = Math.min(minimum, value)
    maximum = Math.max(maximum, value)
    if (estimate) model.add(sample.estimate[index]! - value)
    if (baseline) control.add(sample.baseline[index]! - value)
  }
  const stats = {
    column: reference, rows: sample.rows, valid, missing: sample.rows - valid,
    minimum, maximum, sum: sum.value(), mean: sum.value() / valid,
    ...(estimate && { paired: model.finish(estimate, valid) }),
  }
  return { stats, uniqueKeys: keys ? true : null,
    ...(baseline && { baseline: control.finish(baseline, valid), mseSkill: skill(model, control, valid) }) }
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
    const value = estimate - ref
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

function score(sample: Sample, columns: Columns) {
  const { stats, ...comparison } = summarize(sample, columns)
  const reference = distribution(sample.reference)
  function compare(values: number[]) {
    const series = distribution(values)
    const product = accumulator()
    let maxAbsoluteError = 0
    for (let i = 0; i < values.length; i++) {
      product.add(reference.centered(i) * series.centered(i))
      maxAbsoluteError = Math.max(maxAbsoluteError, Math.abs(values[i]! - sample.reference[i]!))
    }
    const norm = Math.sqrt(reference.energy * series.energy)
    const pearson = values.length < 2 || !norm ? null : Math.max(-1, Math.min(1, product.value() / norm))
    return { ...series.stats, pearson, maxAbsoluteError }
  }
  return { ...stats, ...comparison, differences: signedDifferences(sample), diagnostics: {
    reference: reference.stats, estimate: compare(sample.estimate),
    ...(columns.baseline && { baseline: compare(sample.baseline) }),
  } }
}

/** Use the same valid rows for every series. Errors are estimate or baseline
 * minus reference. Population standard deviations divide by n. Pearson r is
 * relative to the reference, and null for fewer than two pairs or a constant
 * series. A perfect baseline has no defined MSE skill score. */
export function scoreTable(text: string, columns: Columns, time?: TimeAxis) {
  const selected = columnSpec.parse(columns)
  const { sample, timestamps } = parseSample(text, selected, time)
  const stats = score(sample, selected)
  if (!time) return { ...stats, aggregate: undefined }
  const { groups, labels, interval, reduction } = groupTimeAxis(time, timestamps)
  const reduce = (values: number[]) => groups.map(indices => {
    const total = accumulator()
    for (const index of indices) total.add(values[index]!)
    return total.value(reduction === 'mean' ? indices.length : 1)
  })
  const aggregate = score({
    reference: reduce(sample.reference), estimate: reduce(sample.estimate),
    baseline: selected.baseline ? reduce(sample.baseline) : [],
    ordinals: groups.map((_, index) => index + 1), rows: groups.length,
  }, selected)
  return { ...stats, aggregate: { ...aggregate, first: labels[0], last: labels.at(-1), interval, reduction } }
}
