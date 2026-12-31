import { seriesRows, sharedTableSample, type TableSample } from './columns.js'
import type { SeriesSpec } from './series.js'
import type { StudySource } from './sources.js'
import { knownInstant } from './timeAxis.js'

type Target = {
  sample?: TableSample & { series?: SeriesSpec }
  calculation?: StudySource
  metric?: string
}

// A path in the output is not a metric definition. Compare only settings
// which affect the two cited quantities. Models may use different columns.
function mismatch(a: SeriesSpec, b: SeriesSpec, metric: string) {
  if (metric === 'combined.value' && a.combine && b.combine) {
    if (a.combine.operation !== b.combine.operation) return 'Align the arithmetic operation on both cases.'
    if (!['sum', 'product', 'magnitude'].includes(a.combine.operation) &&
        a.value === b.combine.column && b.value === a.combine.column) return 'Align the operand order on both cases.'
  }
  if (metric === 'change.delta' && a.change && b.change) {
    const length = (change: NonNullable<SeriesSpec['change']>) => knownInstant(change.to)! - knownInstant(change.from)!
    if (length(a.change) !== length(b.change)) return 'Align the elapsed time between the two measurements.'
  }
  if (metric.startsWith('threshold.') && a.threshold && b.threshold &&
      (a.threshold.value !== b.threshold.value || (metric !== 'threshold.equal' && a.threshold.op !== b.threshold.op))) {
    return 'Align the threshold and comparison operator on both cases.'
  }
  if ((metric === 'change.delta' || metric.startsWith('threshold.')) && a.durationMinutes !== b.durationMinutes) {
    return 'Align the observation windows on both cases.'
  }
}

type Point = { status: string, row: number, utc: string, start?: string }

// Row ordinals come only from the calculation reconstructed by restore.
// Never infer a measured window from an incidental at[] on a global score.
function points({ calculation, metric }: Target) {
  if (calculation?.kind !== 'calculation' || !metric) return []
  const stats = JSON.parse(calculation.text) as {
    change?: { status: string, from: Point, to: Point }
    points?: Record<string, Point>
  }
  if (metric === 'change.delta' && stats.change?.status === 'computed') return [stats.change.from, stats.change.to]
  const key = metric === 'combined.value' ? 'p0' : /^points\.(p\d+)\.value$/.exec(metric)?.[1]
  const point = key && stats.points?.[key]
  return point && point.status === 'ok' ? [point] : []
}

type Comparison = { alignment?: string, shared?: boolean, differentSites?: boolean }

export function compareSeries(left: Target, right: Target): Comparison {
  const a = left.sample?.series, b = right.sample?.series
  if (!a || !b) return {}
  const alignment = left.metric && left.metric === right.metric ? mismatch(a, b, left.metric) : undefined
  const first = points(left), second = points(right)
  const overlap = a.durationMinutes === b.durationMinutes &&
    first.some(x => second.some(y => (x.start ?? x.utc) === (y.start ?? y.utc)))
  const sameSummary = !!left.calculation && left.calculation.digest === right.calculation?.digest
  if (!overlap && !sameSummary) return { alignment }
  const l = seriesRows(left.sample!.text, a), r = seriesRows(right.sample!.text, b)
  if (!overlap) {
    const firstSite = l.singleSite(), secondSite = r.singleSite()
    return { alignment, differentSites: !!firstSite && !!secondSite && firstSite !== secondSite }
  }
  // A single coincident value at an unknown site is insufficient. Require
  // a matching station, both endpoints, or the entire paired calculation.
  const xs = first.map(l.selected), ys = second.map(r.selected)
  const differentSites = xs.every(x => x.site && ys.every(y => y.site && x.site !== y.site))
  if (differentSites) return { alignment, differentSites }
  const matches = xs.flatMap(x => ys.filter(y => x.time === y.time && sharedTableSample(x.sample, y.sample))
    .map(y => !!x.site && x.site === y.site))
  const paired = left.metric === 'combined.value' && right.metric === 'combined.value'
  return { alignment, shared: matches.includes(true) || matches.length >= (paired ? 1 : 2) }
}
