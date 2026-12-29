import { z } from 'zod/v4'

const name = z.string().trim().min(1).max(128)
export const columnSpec = z.strictObject({
  reference: name, estimate: name, baseline: name.optional(),
  keys: z.array(name).min(1).max(8).optional().describe('Columns forming one unique observation key, e.g. station and time'),
  missing: z.array(z.number()).max(16).optional().describe('Documented numeric fill values shared by these columns'),
})
type Columns = z.infer<typeof columnSpec>
type Sample = { reference: number[], estimate: number[], baseline: number[] }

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
function summarize(
  text: string,
  { reference, estimate, baseline, missing: fill, keys }: Partial<Columns> & { reference: string },
  sample?: Sample,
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
  const indices = names.map(key => fields.indexOf(key))
  const keyIndices = keys?.map(key => fields.indexOf(key))
  const seen = new Set<string>()
  const sum = accumulator(), model = errors(), control = errors()
  let minimum = Infinity, maximum = -Infinity, valid = 0
  for (const row of records) {
    const values = row.split(delimiter)
    if (values.length !== fields.length) throw Error('Inconsistent table width')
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
    if (numbers.includes(null)) continue
    const value = numbers[0]!
    sum.add(value)
    minimum = Math.min(minimum, value)
    maximum = Math.max(maximum, value)
    valid++
    if (estimate) model.add(numbers[1]! - value)
    if (baseline) control.add(numbers[2]! - value)
    if (sample) {
      sample.reference.push(value)
      sample.estimate.push(numbers[1]!)
      if (baseline) sample.baseline.push(numbers[2]!)
    }
  }
  if (!valid) throw Error('No usable rows on the common sample')
  const stats = {
    column: reference, rows: records.length, valid, missing: records.length - valid,
    minimum, maximum, sum: sum.value(), mean: sum.value() / valid,
    ...(estimate && { paired: model.finish(estimate, valid) }),
  }
  return { stats, uniqueKeys: keyIndices ? true : null,
    ...(baseline && { baseline: control.finish(baseline, valid), mseSkill: skill(model, control, valid) }) }
}

export function computeColumn(text: string, column: string, compare?: string) {
  return summarize(text, { reference: name.parse(column), estimate: name.optional().parse(compare) }).stats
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

/** Use the same valid rows for every series. Errors are estimate or baseline
 * minus reference. Population standard deviations divide by n. Pearson r is
 * relative to the reference, and null for fewer than two pairs or a constant
 * series. A perfect baseline has no defined MSE skill score. */
export function scoreTable(text: string, columns: Columns) {
  const sample: Sample = { reference: [], estimate: [], baseline: [] }
  const { stats, ...comparison } = summarize(text, columnSpec.parse(columns), sample)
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
  return { ...stats, ...comparison, diagnostics: {
    reference: reference.stats, estimate: compare(sample.estimate),
    ...(columns.baseline && { baseline: compare(sample.baseline) }),
  } }
}
