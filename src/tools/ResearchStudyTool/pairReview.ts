import { columnSpec, parseSample, type scoreTable } from './columns.js'

type Columns = Parameters<typeof scoreTable>[1]
type Sample = ReturnType<typeof parseSample>['sample']
type Half = { count: number, mae: number, bias: number }
export const pairReviewRelativeTolerance = 16 * Number.EPSILON
type PairReview = {
  verified: boolean
  discrepancies: string[]
  pairedRows: number
  excludedRows: number
  firstHalf?: Half
  secondHalf?: Half
  signRobustness?: 'positive' | 'negative' | 'zero' | 'sensitive'
}

// Every finite binary64 value is a signed integer times 2^-1074. Group its
// 53-bit significand by exponent. Only the final merge needs wide shifts,
// once per occupied exponent (at most 2046), never once per row.
type Bins = Map<number, bigint>
const bits = new DataView(new ArrayBuffer(8))

function parts(value: number) {
  bits.setFloat64(0, Math.abs(value))
  const high = bits.getUint32(0)
  const exponent = high >>> 20
  const fraction = (high & 0xfffff) * 2 ** 32 + bits.getUint32(4)
  const mantissa = exponent ? 2 ** 52 + fraction : fraction
  return { shift: Math.max(0, exponent - 1), units: BigInt(value < 0 ? -mantissa : mantissa) }
}

function add(bins: Bins, value: number) {
  const { shift, units } = parts(value)
  bins.set(shift, (bins.get(shift) ?? 0n) + units)
  return shift
}

function total(bins: Bins) {
  let sum = 0n
  for (const [shift, units] of bins) sum += units << BigInt(shift)
  return sum
}

function exact(value: number) {
  const { shift, units } = parts(value)
  return units << BigInt(shift)
}

// Round once, after division, including at the subnormal boundary. The
// numerator of a finite mean can exceed the binary64 range.
function average(sum: bigint, count: number) {
  const magnitude = sum < 0n ? -sum : sum
  const shift = Math.max(0, (magnitude / BigInt(count)).toString(2).length - 53)
  const denominator = BigInt(count) << BigInt(shift)
  let significand = magnitude / denominator
  const twice = 2n * (magnitude % denominator)
  if (twice > denominator || (twice === denominator && significand % 2n)) significand++
  return (sum < 0n ? -1 : 1) * Number(significand) * 2 ** (shift - 1074)
}

function partial() {
  const positive: Bins = new Map(), negative: Bins = new Map()
  return {
    add(error: number) { return add(error < 0 ? negative : positive, Math.abs(error)) },
    sums() {
      const plus = total(positive), minus = total(negative)
      return { signed: plus - minus, absolute: plus + minus }
    },
  }
}

function half(sums: { signed: bigint, absolute: bigint }, count: number): Half {
  return { count, bias: average(sums.signed, count), mae: average(sums.absolute, count) }
}

/** Recheck raw paired errors (estimate minus reference) on the same data.
 * The two halves follow valid input order. They are neither time windows
 * nor independent samples. A deletion that brings a nonzero bias to zero
 * also counts as sensitive. Calendar and three-series scores are out of scope. */
export function reviewPairs(
  text: string,
  columns: Columns,
  statistics: ReturnType<typeof scoreTable>,
): PairReview | undefined {
  const selected = columnSpec.safeParse(columns)
  if (!selected.success || selected.data.baseline || statistics?.aggregate !== undefined ||
      !statistics || statistics.baseline !== undefined) return
  let sample: Sample
  try {
    sample = parseSample(text, selected.data).sample
  } catch {
    return
  }

  return reviewSample(sample, selected.data, statistics)
}

function reviewSample(
  sample: Sample, columns: Columns, statistics: ReturnType<typeof scoreTable>, series: 'estimate' | 'baseline' = 'estimate',
): PairReview | undefined {
  if (!statistics.paired || !statistics.diagnostics?.reference || !statistics.diagnostics.estimate) return
  const n = sample.reference.length, middle = Math.floor(n / 2)
  let decimalSigned = 0n, decimalAbsolute = 0n
  const first = partial(), last = partial()
  const references: Bins = new Map(), estimates: Bins = new Map()
  let low = Infinity, high = -Infinity, minimum = Infinity, maximum = -Infinity
  let scaleShift = -1, scale = 0, squares = 0, correction = 0
  for (let i = 0; i < n; i++) {
    const x = sample.reference[i]!, y = sample.estimate[i]!
    const error = sample.residuals?.[series][i] ?? y - x
    if (sample.residuals) {
      const value = sample.residuals.units(i)[series]
      decimalSigned += value
      decimalAbsolute += magnitude(value)
    }
    if (!Number.isFinite(error)) return
    add(references, x)
    add(estimates, y)
    minimum = Math.min(minimum, x)
    maximum = Math.max(maximum, x)
    low = Math.min(low, error)
    high = Math.max(high, error)
    if (error === 0) continue
    const shift = (i < middle ? first : last).add(error)

    // Sum normalized squares with Kahan compensation. A power-of-two
    // scale keeps both very small and very large residuals representable.
    if (shift > scaleShift) {
      scaleShift = shift
      const nextScale = 2 ** (shift - 1022)
      const ratio = (scale / nextScale) ** 2
      squares *= ratio
      correction *= ratio
      scale = nextScale
    }
    const term = (error / scale) ** 2 - correction
    const next = squares + term
    correction = (next - squares) - term
    squares = next
  }

  const a = first.sums(), b = last.sums()
  const signed = a.signed + b.signed, absolute = a.absolute + b.absolute
  const reference = total(references), excludedRows = sample.rows - n
  const referenceMean = average(reference, n)
  const discrepancies: string[] = []
  function check(field: string, ok: boolean) {
    if (!ok) discrepancies.push(field)
  }
  function compare(field: string, given: number, expected: number) {
    // No absolute tolerance floor: a tiny but representable error is not zero.
    check(field, Number.isFinite(given) && Number.isFinite(expected) &&
      Math.abs(given - expected) <= pairReviewRelativeTolerance * Math.max(Math.abs(given), Math.abs(expected)))
  }
  check('column', statistics.column === columns.reference)
  check('compare', statistics.paired.compare === columns.estimate)
  check('rows', statistics.rows === sample.rows)
  check('valid', statistics.valid === n)
  check('missing', statistics.missing === excludedRows - (sample.qualityRejected ?? 0))
  check('qualityRejected', statistics.qualityRejected === sample.qualityRejected)
  check('uniqueKeys', statistics.uniqueKeys === (columns.keys ? true : null))
  check('minimum', statistics.minimum === minimum)
  check('maximum', statistics.maximum === maximum)
  compare('sum', statistics.sum, average(reference, 1))
  compare('mean', statistics.mean, referenceMean)
  compare('referenceMean', statistics.diagnostics.reference.mean, referenceMean)
  compare('estimateMean', statistics.diagnostics.estimate.mean, average(total(estimates), n))
  compare('maxAbsoluteError', statistics.diagnostics.estimate.maxAbsoluteError, Math.max(-low, high))
  compare('bias', statistics.paired.biasCompareMinusColumn, sample.residuals?.mean(decimalSigned) ?? average(signed, n))
  compare('mae', statistics.paired.mae, sample.residuals?.mean(decimalAbsolute) ?? average(absolute, n))
  compare('rmse', statistics.paired.rmse, scale * Math.sqrt(squares / n))

  const result: PairReview = { verified: !discrepancies.length, discrepancies, pairedRows: n, excludedRows }
  if (n >= 4) {
    result.firstHalf = half(a, middle)
    result.secondHalf = half(b, n - middle)
  }
  if (n >= 2) {
    // The smallest and largest leave-one-out sums remove the largest
    // and smallest errors respectively. Compare in exact units before rounding.
    result.signRobustness = absolute === 0n ? 'zero' : signed > exact(high) ? 'positive' :
      signed < exact(low) ? 'negative' : 'sensitive'
  }
  return result
}

function magnitude(n: bigint) {
  return n < 0n ? -n : n
}

function direction(difference: bigint) {
  return difference === 0n ? 'zero' : difference > 0n ? 'positive' : 'negative'
}

function skillSign(difference: bigint, control: bigint) {
  return control === 0n ? 'undefined' : direction(difference)
}

/** Recheck both forecasts on the *same* complete triples. Count the sign
 * of 1 - SSE(estimate)/SSE(baseline) after removing each original row.
 * Optionally compare MAE(baseline) - MAE(estimate) on those same rows.
 * This is a sensitivity check, not another sample or a significance test. */
export function reviewBaseline(
  text: string, columns: Columns, statistics: ReturnType<typeof scoreTable>, includeAbsolute = false,
) {
  const selected = columnSpec.safeParse(columns)
  if (!selected.success || !selected.data.baseline || statistics?.aggregate !== undefined ||
      !statistics?.paired || !statistics.baseline || !statistics.diagnostics?.baseline) return
  let sample: Sample
  try {
    sample = parseSample(text, selected.data).sample
  } catch {
    return
  }
  const { residuals } = sample
  if (!residuals) return
  const model = reviewSample(sample, selected.data, statistics)
  const control = reviewSample({ ...sample, estimate: sample.baseline },
    { ...selected.data, estimate: selected.data.baseline }, {
      ...statistics, paired: statistics.baseline,
      diagnostics: { ...statistics.diagnostics, estimate: statistics.diagnostics.baseline },
    }, 'baseline')
  if (!model || !control) return
  const discrepancies = [...model.discrepancies, ...control.discrepancies.map(key => 'baseline.' + key)]
  const at = (i: number) => {
    // Both errors use the same decimal scale for every retained row.
    // Form the margins before any conversion to a displayed number.
    const { baseline: baseError, estimate: modelError } = residuals.units(i)
    const baseline = baseError * baseError
    const absolute = includeAbsolute ? magnitude(baseError) - magnitude(modelError) : 0n
    return { baseline, gain: baseline - modelError * modelError, absolute }
  }
  const { pairedRows, excludedRows } = model
  let energy = 0n, gain = 0n, absoluteGain = 0n
  let improved = 0, worsened = 0
  for (let i = 0; i < pairedRows; i++) {
    const row = at(i)
    energy += row.baseline
    gain += row.gain
    if (includeAbsolute) absoluteGain += row.absolute
    if (row.gain > 0n) improved++
    if (row.gain < 0n) worsened++
  }
  // Compare by cross multiplication. A near-tie in the dimensionless
  // skill can lose precision when subtracting the ratio from one.
  const skill = statistics.mseSkill
  const size = magnitude(gain) > energy ? magnitude(gain) : energy
  const correct = energy === 0n ? skill === null : typeof skill === 'number' && Number.isFinite(skill) &&
    magnitude(exact(skill) * energy - exact(1) * gain) <= exact(pairReviewRelativeTolerance) * size
  if (!correct) discrepancies.push('mseSkill')

  const full = skillSign(gain, energy)
  const counts = { positive: 0, negative: 0, zero: 0, undefinedCount: 0 }
  // The common row count is positive even when the baseline is perfect.
  const absoluteDirection = direction(absoluteGain)
  const absoluteCounts = { positive: 0, negative: 0, zero: 0 }
  let firstAbsoluteChange: number | undefined
  let firstChangedRow: number | undefined
  if (pairedRows > 1) {
    for (let i = 0; i < pairedRows; i++) {
      const row = at(i)
      const sign = skillSign(gain - row.gain, energy - row.baseline)
      if (sign === 'undefined') counts.undefinedCount++
      else counts[sign]++
      if (sign !== full) firstChangedRow ??= sample.ordinals[i]
      if (includeAbsolute) {
        const after = direction(absoluteGain - row.absolute)
        absoluteCounts[after]++
        if (after !== absoluteDirection) firstAbsoluteChange ??= sample.ordinals[i]
      }
    }
  }
  return {
    verified: discrepancies.length === 0, discrepancies, pairedRows, excludedRows,
    improved, tied: pairedRows - improved - worsened, worsened, skillSign: full,
    ...(pairedRows > 1 && { leaveOneOut: { ...counts, ...(firstChangedRow && { firstChangedRow }) } }),
    ...(includeAbsolute && { absolute: {
      direction: absoluteDirection,
      ...(pairedRows > 1 && { leaveOneOut: {
        ...absoluteCounts, ...(firstAbsoluteChange && { firstChangedRow: firstAbsoluteChange }),
      } }),
    } }),
  }
}

// Check the exact order on the original common rows. Keep this sensitivity
// separate from the receipt's metric namespace and from independent evidence.
export function checkRawScores(text: string, columns: Columns, statistics: ReturnType<typeof scoreTable>) {
  if (!columns.baseline) return { raw: reviewPairs(text, columns, statistics) }
  const result = reviewBaseline(text, columns, statistics, true)
  if (!result?.absolute) return {}
  const { absolute, ...raw } = result
  const { direction, leaveOneOut } = absolute
  const order = (sign: typeof direction) => sign === 'positive' ? 'favors the estimate'
    : sign === 'negative' ? 'favors the baseline' : 'ties'
  const opposite = (direction === 'positive' && raw.skillSign === 'negative') ||
    (direction === 'negative' && raw.skillSign === 'positive')
  // With zero baseline error, both losses tie only for zero estimate error.
  // The ranking is still defined even though relative MSE skill is not.
  const squared = raw.skillSign === 'undefined' ? direction : raw.skillSign
  let note = ' On equal-weight raw triples before rounding, MAE ' + order(direction) + ' and RMSE ' + order(squared) + '.'
  if (raw.skillSign === 'undefined') note += ' MSE skill is undefined for a perfect baseline.'
  if (raw.skillSign === 'positive') note += ' A small skill gain need not be meaningful.'
  if (opposite) note += ' Retain both rankings.'
  if (leaveOneOut?.firstChangedRow) {
    const flips = direction === 'positive' ? leaveOneOut.negative : leaveOneOut.positive
    const ties = leaveOneOut.zero
    note += direction === 'zero' ? ' A single omission can break the MAE tie'
      : ' Across single-row omissions, MAE has ' + flips + (flips === 1 ? ' reversal' : ' reversals') +
        ' and ' + ties + (ties === 1 ? ' tie' : ' ties')
    note += ', first change at data row ' + leaveOneOut.firstChangedRow + '.'
  }
  if (raw.leaveOneOut?.firstChangedRow) note += ' For MSE skill, firstChangedRow flags a change of sign or availability.'
  return { raw, opposite, note: note + ' These checks use the same sample.' }
}

export function mixedErrorMeasures(first?: string, second?: string) {
  const absolute = (key?: string) => key === 'paired.mae' || key === 'baseline.mae'
  const squared = (key?: string) => key === 'mseSkill' || key === 'paired.rmse' || key === 'baseline.rmse'
  return (absolute(first) && squared(second)) || (absolute(second) && squared(first))
}
