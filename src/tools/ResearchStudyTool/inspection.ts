import type { MeasurementSpec } from './measurements.js'
import type { measuredSeries, TimelineInput } from './seriesEvidence.js'
import type { StudySource } from './sources.js'
import type { TimeAxis } from './timeAxis.js'

type Detail = 'summary' | 'standard' | 'full'

// Reserve a complete record with its identifying fields and all warnings.
// The maximum serialized size remains inside the tool's character ceiling.
const pageBytes = { summary: 4096, standard: 8192, full: 20_000 }

export function inspectPage(header: object, receipts: object[], offset: number, total: number, detail: Detail = 'standard') {
  const info = { ...header, total }
  // "null" is at least as wide as a numeric offset in this turn (max 256).
  let bytes = Buffer.byteLength(JSON.stringify({ ...info, receipts: [], nextOffset: null }))
  let count = 0
  for (const row of receipts) {
    const next = bytes + Buffer.byteLength(JSON.stringify(row)) + Number(count > 0)
    if (count && next > pageBytes[detail]) break
    bytes = next
    count++
  }
  const end = offset + count
  return { ...info, receipts: receipts.slice(0, count), nextOffset: end < total ? end : null }
}

export function seriesSupport(input: TimelineInput, settings?: ReturnType<typeof measuredSeries>['settings']) {
  const { time, value, stamp, stepMinutes, zone, durationMinutes, threshold, combine, change } = input.series
  const selection = settings?.selection
  return { time, value, stamp, stepMinutes, zone, durationMinutes, threshold, change,
    ...(combine && { combine: { ...combine, ...settings?.combine } }),
    zoneProof: input.zoneProof?.id, windowProof: input.windowProof?.id,
    ...(selection && { selected: { totalRows: selection.totalRows, matchedRows: selection.matchedRows } }) }
}

export function tableSupport(time?: TimeAxis, pair?: MeasurementSpec, decisionLeadHours?: number) {
  if (!pair) return { time }
  const { start, end, statistic, unit } = pair.left
  const issuedAt = pair.right.issuedAt ?? pair.left.issuedAt
  return { time, start, end, statistic, unit, ...(issuedAt && { issuedAt, decisionLeadHours,
    timing: decisionLeadHours === undefined ? 'retrospective' : 'source-cutoff' }) }
}

export type Reopened = {
  original: string
  joined?: NonNullable<ReturnType<typeof import('./forecastJoin.js').joinForecasts>>['joined']
  method: 'analyze' | 'series'
  support: ReturnType<typeof tableSupport> | ReturnType<typeof seriesSupport>
}

// The caller has already reconstructed the computation from paired receipts.
// Only project its canonical statistics. Never use a stored preview as input.
export function inspectCalculation(row: StudySource, context: Reopened, mismatch: boolean,
  criterion?: { metric: string, op: string, value: number }, detail: Detail = 'summary') {
  const statistics = JSON.parse(row.text) as Record<string, unknown>
  const omitted: string[] = []
  const pointStatus: Record<string, number> = {}
  function omit(record: Record<string, unknown>, key: string, prefix = '') {
    if (!Object.hasOwn(record, key) || criterion?.metric.startsWith(prefix + key + '.')) return
    omitted.push(prefix + key)
    delete record[key]
  }
  if (detail !== 'full') {
    for (const prefix of ['', 'aggregate.']) {
      const record = prefix ? statistics.aggregate as Record<string, unknown> | undefined : statistics
      if (!record) continue
      omit(record, 'diagnostics', prefix)
      if (detail === 'summary') omit(record, 'ordering', prefix)
    }
    if (statistics.points && !statistics.combined) {
      const points = statistics.points as Record<string, { status: string }>
      for (const [id, { status }] of Object.entries(points)) {
        const count = (pointStatus[status] ?? 0) + 1
        pointStatus[status] = count
        // Retain every failed lookup and original request index in standard
        // mode. Extra successful points remain available with full detail.
        if (detail === 'standard' && status === 'ok' && count > 4) omit(points, id, 'points.')
      }
      if (detail === 'summary') omit(statistics, 'points')
    }
  }
  const calculation = { id: row.id, objective: row.objective, sourceHash: row.sourceHash, ...context, criterion,
    ...(row.scope && { scope: row.scope }), ...(mismatch && { reproductionMismatch: true }),
    ...(omitted.some(key => key.startsWith('points')) && { pointStatus }), statistics }
  return { action: 'inspect', status: 'working', detail, calculation, omitted,
    ...(row.scope === 'diagnostic' && { next: 'Diagnostic only. Use inconclusive with a limitation.' }) }
}
