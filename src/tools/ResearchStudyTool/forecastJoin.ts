import type { TableSample } from './columns.js'
import { joinForecastTables } from './forecastTables.js'
import type { MeasurementSpec } from './measurements.js'
import { usable, type StudySource, type StudySources } from './sources.js'
import { TimeCoverageError } from './timeAxis.js'

type Columns = NonNullable<TableSample['columns']>

// Only this CLI boundary may resolve a receipt to an authorized original.
export function joinForecasts(reference: StudySource, ids: { estimate: string, baseline: string },
  sources: StudySources, selected: Columns, pair: MeasurementSpec, before = Infinity) {
  function read(id: string) {
    const row = sources.get(id)
    if (row?.kind !== 'read' || !row.complete || !row.sourceHash || !usable(row) || row.index >= before) return
    return row
  }
  const estimate = read(ids.estimate), baseline = read(ids.baseline)
  if (!estimate || !baseline || read(reference.id) !== reference ||
      new Set([reference, estimate, baseline].map(row => row.fileKey ?? row.artifact ?? row.digest)).size !== 3) return
  const original = ({ id, text, sourceHash }: StudySource) => ({ id, text, sourceHash: sourceHash! })
  const view = joinForecastTables(original(reference), original(estimate), original(baseline), selected, pair)
  // Keep space for statistics and warnings in the tool's 20k character result.
  if (JSON.stringify(view.joined).length > 12_000) {
    throw new TimeCoverageError('Split this verification into smaller documented spatial groups to preserve original row references.')
  }
  const forecasts = [estimate, baseline].map(({ digest, fileKey, artifact }) => ({ digest, fileKey, artifact }))
  return { ...view, forecasts }
}
