// Only called for numeric cells on the same accepted, complete forecast row.
// Align the written decimals before subtraction. Converting the endpoints
// to binary first can turn symmetric errors into a win or a loss.
function decimalCell(raw: string) {
  const [value, exponent] = raw.trim().split(/[eE]/)
  const point = value!.indexOf('.')
  const places = point < 0 ? 0 : value!.length - point - 1
  const digits = value!.replace(/^[+-]/, '').replace('.', '').replace(/^0+/, '')
  if (!digits) return { coefficient: 0n, power: 0 }
  let end = digits.length
  while (digits[end - 1] === '0') end--
  // Bound integer growth for untrusted cells. This covers even the exact
  // decimal expansion of finite binary64 measurements.
  if (end > 768) throw Error('Excessive decimal precision')
  const coefficient = BigInt(digits.slice(0, end))
  return {
    coefficient: value!.startsWith('-') ? -coefficient : coefficient,
    power: Number(exponent ?? 0) - places + digits.length - end,
  }
}

// Do the division before converting either operand to binary64. The
// decimal exponent can be much larger in magnitude than the answer.
function quotient(n: bigint, d: bigint, power = 0) {
  if (!n) return 0
  const places = d === 1n ? 0 : Math.max(0, 21 + String(d).length - String(n).length)
  const digits = places ? n * 10n ** BigInt(places) / d : n / d
  const result = Number(digits + 'e' + (power - places))
  if (!Number.isFinite(result)) throw Error('Numeric overflow')
  return result || 0
}

type Row = { estimate: bigint, baseline: bigint, power: number }

// Keep the original precision per row. A single very small value should
// not inflate every row held in memory. Only numbers enter the report.
export class ForecastResiduals {
  readonly estimate: number[] = []
  readonly baseline: number[] = []
  private readonly rows: Row[] = []
  private common = Infinity
  private divisor = 1n

  add(observation: string, prediction: string, control: string) {
    const x = decimalCell(observation)
    const y = decimalCell(prediction)
    const z = decimalCell(control)
    const power = Math.min(x.power, y.power, z.power)
    const align = (cell: typeof x) => cell.coefficient * 10n ** BigInt(cell.power - power)
    const reference = align(x)
    this.append({ estimate: align(y) - reference, baseline: align(z) - reference, power })
  }

  private append(row: Row) {
    const a = quotient(row.estimate, this.divisor, row.power)
    const b = quotient(row.baseline, this.divisor, row.power)
    if ((!a && row.estimate) || (!b && row.baseline)) throw Error('Forecast difference is outside numeric range')
    this.estimate.push(a)
    this.baseline.push(b)
    this.rows.push(row)
    this.common = Math.min(this.common, row.power)
  }

  units(index: number) {
    const row = this.rows[index]!
    if (row.power === this.common) return row
    const scale = 10n ** BigInt(row.power - this.common)
    return { estimate: row.estimate * scale, baseline: row.baseline * scale }
  }

  // Subtraction commutes with sums and means. Use the same calendar
  // buckets as the original observations, including months of unequal length.
  aggregate(groups: number[][], reduction: 'mean' | 'sum') {
    const result = new ForecastResiduals()
    const lengths = new Set(groups.map(group => group.length))
    const denominator = reduction === 'sum' ? 1n : [...lengths].reduce((d, n) => d * BigInt(n), 1n)
    result.divisor = this.divisor * denominator
    for (const group of groups) {
      let estimate = 0n, baseline = 0n
      for (const i of group) {
        const row = this.units(i)
        estimate += row.estimate
        baseline += row.baseline
      }
      const factor = reduction === 'sum' ? 1n : denominator / BigInt(group.length)
      result.append({ estimate: estimate * factor, baseline: baseline * factor, power: this.common })
    }
    return result
  }

  mean(total: bigint) {
    return quotient(total, this.divisor * BigInt(this.rows.length), this.common)
  }

  scores() {
    const sums = () => ({ signed: 0n, absolute: 0n, square: 0n })
    const add = (total: ReturnType<typeof sums>, value: bigint) => {
      total.signed += value
      total.absolute += value < 0n ? -value : value
      total.square += value * value
    }
    const a = sums(), b = sums()
    for (let i = 0; i < this.rows.length; i++) {
      const row = this.units(i)
      add(a, row.estimate)
      add(b, row.baseline)
    }
    const metrics = (total: typeof a) => ({
      biasCompareMinusColumn: this.mean(total.signed),
      mae: this.mean(total.absolute),
    })
    // Retain the established 1 - ratio rounding for ordinary scores.
    // Near a tie, subtract the integers first to preserve a real margin.
    const skill = b.square ? 1 - quotient(a.square, b.square) : null
    return {
      estimate: metrics(a), baseline: metrics(b),
      mseSkill: skill === 0 ? quotient(b.square - a.square, b.square) : skill,
    }
  }
}
