import { z } from 'zod/v4'
import { reviewCitationAdvice } from '../../shared/researchProse.js'
import { analysisGoal, requestsAnalysis } from '../../shared/analysisRequest.js'
import type { Message } from '../../types/message.js'
import { fingerprint } from '../../services/research/context/history.js'
import { columnSpec, scoreTable, sharedTableSample, type TableSample } from './columns.js'
import { checkRawScores, mixedErrorMeasures, pairReviewRelativeTolerance } from './pairReview.js'
import { timeAxisSpec, TimeCoverageError } from './timeAxis.js'
import { joinForecasts } from './forecastJoin.js'
import { compareMeasurements, measurementConflict, measurementSpec, type MeasuredTable } from './measurements.js'
import { forecastTableTiming, gridWindow, measurementKeyIssue } from './measurementKeys.js'
import { collectStudyReceipts, currentPrompt, STUDY_TOOL_NAME } from './receipts.js'
import { locateReview } from './reviewLocations.js'
import { programStep, resultCheck } from './fileStep.js'
import { checkReportCitations } from './publications.js'
import { sampleRows } from './rowReferences.js'
import { paperSampleKeys, paperStatements } from './paperScope.js'
import { analysisScopeIssue } from './analysisScope.js'
import { currentDrafts, section, stageSection } from './sections.js'
import { inspectCalculation, inspectPage, seriesSupport, tableSupport, type Reopened } from './inspection.js'
import { comparisons } from './series.js'
import { measuredSeries, seriesSignature, timeEvidence, timelineInput, type TimelineInput } from './seriesEvidence.js'
import { selectSeriesRows } from './seriesSelection.js'
import { compareSeries } from './seriesReplication.js'
import { discoverySummary, plannedSearch, searchProgress, validSearches } from './discovery.js'
import { programTrialSteps, recordTrial, trial, trialCase, unresolvedMismatch, type Trials } from './experiments.js'
import { eventAdvice, eventAlignment, eventCase, eventColumns, eventReview, eventSpec, scoreEventTable, type EventCase } from './weather.js'
import { bindReportScope, fullReview, note, objective, outdatedReports, review, reviewFiles, reviewInvocation, reviewRepair,
  type ReviewHistory, type ReviewLink } from './review.js'
import { auditLink, calculationReads, evidenceLink, forecastSources, originalTables, paperFinding, receiptId, shareTable,
  studySources, usable, usableForCheck, type StudySource, type StudySources } from './sources.js'

const criterion = z.strictObject({
  metric: evidenceLink.shape.metric.unwrap().describe('Same outcome path in both results, e.g. change.delta or paired.mae.'),
  op: z.enum(['gt', 'gte', 'lt', 'lte']),
  value: z.number(),
}).describe('Analysis only. Register a quantitative prediction on a computed outcome before testing. Both cases must use this exact metric and cutoff. Omit for open exploration and event skill.')
const plan = z.strictObject({
  action: z.literal('plan'), purpose: z.enum(['literature', 'analysis', 'design'])
    .describe('literature: verify published evidence, including arithmetic from reported figures alone. analysis: test data or run an experiment. design: propose a protocol.'),
  deliverable: z.enum(['program', 'document', 'data', 'figure']).optional()
    .describe('Only if the user requested a file, identify the primary output. Omit for chat or read-only work.'),
  objectives: z.array(z.strictObject({
    id: objective, question: note, test: note, alternative: note,
    searches: z.array(plannedSearch).min(1).max(4).optional()
      .describe('Literature only, if public search is permitted. Plan distinct public queries, up to eight overall. Never include private terms. No searches are executed here.'),
    criterion: criterion.optional(),
    event: eventSpec.optional().describe('Analysis only. Predeclare event skill for a common forecast window, one station or cell per row.'),
    matchFields: z.boolean().optional().describe('True when comparing physical measurements or forecasts'),
  })).min(1).max(8),
})
const compare = z.strictObject({
  action: z.literal('compare'), objective, comparison: measurementSpec, source: receiptId.optional(),
  alsoFor: z.array(objective).min(1).max(7).optional().describe('Other objectives comparing exactly the same table. Requires its source read ID.'),
})
const analyze = z.strictObject({
  action: z.literal('analyze'), objective, source: receiptId, columns: columnSpec,
  time: timeAxisSpec.optional(), comparison: measurementSpec.optional(),
  forecastSources: forecastSources.optional(),
})
const opening = [
  plan, z.strictObject({
    action: z.literal('inspect'), offset: z.int().min(0).max(256).optional(), source: receiptId.optional(),
    detail: z.enum(['summary', 'standard', 'full']).optional()
      .describe('Up to 8/32/32 receipts and priority/10/20 leads. Follow nextOffset. source=calculation id reopens one summary by default. Omit offset.'),
  }).refine(input => !input.source || input.offset === undefined, 'Choose a calculation or a list offset.'),
] as const
export const openingStudyInput = z.discriminatedUnion('action', opening)
const steps = [...opening, compare, analyze, timelineInput, trial] as const
export const baseStudyInput = z.discriminatedUnion('action', [...steps, review])
export const studyInput = z.discriminatedUnion('action', [...steps, review, section])
export const studyInvocation = z.discriminatedUnion('action', [...steps, reviewInvocation, section])
type StudyAction = z.infer<typeof studyInput>
type Plan = z.infer<typeof plan>
type Assessment = z.infer<typeof review>['assessments'][number]
type History = ReturnType<typeof collectStudyReceipts>
type Statistics = ReturnType<typeof scoreTable> & { event?: ReturnType<typeof scoreEventTable>['event'] }
type State = {
  plan: Plan
  index: number
  sources: StudySources
  reopened?: Reopened
  trials: Trials
  rejectedReproductions: Set<string>
  disputes: Map<string, { since: number, evidence: Map<string, string> }>
  samples: Map<string, TableSample & {
    series?: TimelineInput['series']
    oppositeErrorRanks?: boolean
    measurement?: MeasuredTable
    bound: boolean, expired?: boolean, clocks?: Map<string, string>, anchors?: string[], event?: EventCase, binding?: string,
  }>
  comparisons: Map<string, { input: z.infer<typeof compare>, index: number }>
  verdicts: Map<string, { verdict: Assessment['verdict'], index: number }>
  previous: ReviewHistory
}
type IssueCode = 'plan' | 'objective' | 'alignment' | 'coverage' | 'table' | 'source' | 'quote' | 'identity' |
  'execution' | 'dependent' | 'reversal' | 'limitation' | 'delivery' | 'truncated' | 'citation' | 'conflict' | 'unlinked'
type Issue = { code: IssueCode, objective?: string, link?: ReviewLink, advice: string }
const revise = (code: IssueCode, advice: string, id?: string) =>
  ({ status: 'revise' as const, issues: [{ code, advice, ...(id && { objective: id }) }] })

function validPlan(input: Plan) {
  return validSearches(input.purpose, input.objectives) &&
    new Set(input.objectives.map(row => row.id)).size === input.objectives.length &&
    input.objectives.every(row => {
      if (!row.criterion) return !row.event || input.purpose === 'analysis'
      const { metric } = row.criterion
      return input.purpose === 'analysis' && !row.event && !metric.startsWith('points.') && !metric.endsWith('.row') &&
        !['threshold.value', 'stepMinutes', 'durationMinutes', 'change.elapsedMinutes'].includes(metric)
    })
}

function alignment(state: State, id: string, partialGrid = false) {
  const current = state.comparisons.get(id)
  const goal = state.plan.objectives.find(row => row.id === id)
  if (current) {
    const result = compareMeasurements(current.input.comparison)
    // Preserve a partial-area diagnostic only when missing cells are the
    // sole problem. Conversion is unavailable on incomplete comparisons.
    const { left, right } = current.input.comparison
    if (partialGrid && result.status === 'incomplete' && left.unit === right.unit &&
        left.statistic === right.statistic && result.issues.every(issue => issue.code === 'coverage')) return
    if (result.status !== 'compatible') return result.issues.map(row => row.advice).filter((value, i, all) => all.indexOf(value) === i).slice(0, 3).join(' ')
    if (result.conversion?.scale !== 1 || result.conversion.offset !== 0) {
      return 'Apply the reported conversion to the data and compare the aligned units before scoring.'
    }
    if (goal?.event && !current.input.source) return 'Bind the event comparison to the exact table source.'
  } else if (goal?.matchFields || goal?.event) {
    return 'No comparison for this objective. Include comparison with analyze or compare this exact objective first.'
  }
}

// Keep the latest comparison as the default for a new analysis. A correction
// only supersedes scores for the affected source. An unbound comparison
// cannot identify a table, so it invalidates the entire objective.
function bindComparison(state: State, id: string, input: z.infer<typeof compare>, index: number) {
  const source = input.source && state.sources.get(input.source)
  const binding = source && fingerprint([source.digest, input.comparison])
  for (const [key, sample] of state.samples) {
    // A change of forecast column can share the comparison and control.
    if (binding && sample.binding === binding) continue
    const score = state.sources.get(key)
    if (score?.objective === id && (!source || !sample.bound || score.parentDigest === source.digest ||
        (source.artifact && source.artifact === score.artifact))) sample.expired = true
  }
  state.comparisons.set(id, { input, index })
}

function bindAnalysis(state: State, input: z.infer<typeof analyze>, index: number) {
  if (input.comparison) bindComparison(state, input.objective, {
    action: 'compare', source: input.source, comparison: input.comparison, objective: input.objective,
  }, index)
}

function calculate(input: z.infer<typeof analyze>, state: State, started?: number) {
  bindAnalysis(state, input, started ?? state.index)
  const issue = alignment(state, input.objective, !!input.columns.cellArea)
  if (issue) return revise('alignment', issue, input.objective)
  const bound = state.comparisons.get(input.objective)?.input.source
  if (bound && input.source !== bound) return revise('source', 'The comparison covers another source. Check this table separately.', input.objective)
  const source = state.sources.get(input.source)
  if (!source || !usable(source) || source.kind !== 'read' || !source.complete) {
    return revise('source', 'Use inspect to select an intact original CSV/TSV read, not a range, generated file, search or command.')
  }
  try {
    const pair = state.comparisons.get(input.objective)?.input.comparison
    const event = state.plan.objectives.find(item => item.id === input.objective)?.event
    if (input.forecastSources && (!pair || !bound || input.time || (event && event.validTime !== 'valid_time'))) {
      return revise('alignment', 'Bind the comparison to the observation source. Use one common valid_time and no calendar aggregation for separate forecasts.', input.objective)
    }
    const selection = event ? eventColumns(input.columns, event) : input.columns
    const linked = input.forecastSources && pair && joinForecasts(source, input.forecastSources, state.sources, selection, pair, started)
    if (input.forecastSources && !linked) {
      return revise('source', 'Use three distinct complete original read IDs from before this calculation. Reread a replaced source.', input.objective)
    }
    const columns = linked?.columns ?? selection
    const text = linked?.text ?? source.text
    if (columns.cellArea && (event || input.time || !bound || !pair)) {
      return revise('alignment', 'Bind a grid comparison to this source. Keep spatial weighting separate from events and calendar aggregation.', input.objective)
    }
    const grid = columns.cellArea && pair ? gridWindow(text, columns, pair) : undefined
    if (grid && 'issue' in grid) return revise('alignment', grid.issue, input.objective)
    if (event) {
      const error = eventAlignment(event, pair, columns)
      if (error) return revise('alignment', error, input.objective)
      if (input.time) return revise('alignment', 'Use one common verification window per event table. Aggregate separately before scoring.', input.objective)
    }
    if (input.time && pair && (input.time.stamp === 'instant') !== (pair.left.statistic === 'instant')) {
      return revise('alignment', 'Match point observations to instant stamps. Use start or end stamps for interval measurements, or complete calendar days or months.')
    }
    if (input.time?.reduction === 'sum' && (input.time.stamp === 'instant' || (pair &&
        (pair.left.statistic !== 'accumulation' || pair.right.statistic !== 'accumulation')))) {
      return revise('alignment', 'Sum only documented non-overlapping amounts. Convert rates or use means as appropriate.')
    }
    if (pair) {
      const problem = measurementKeyIssue(text, columns.keys, pair, input.time?.column)
      if (problem) return revise('coverage', problem, input.objective)
    }
    const forecast = pair && forecastTableTiming(text, columns, pair, event?.validTime ?? grid?.validTime, input.time)
    if (forecast && 'issue' in forecast) return revise('coverage', forecast.issue, input.objective)
    const timing = !forecast ? '' : forecast.timing === 'source-cutoff'
      ? 'Source cutoff checked against recorded availability only. This does not verify provenance or complete input history. '
      : 'Retrospective only. Without source decision and availability times, do not claim operational skill. '
    // Alignment already requires both fields to cover the same UTC range.
    const statistics: Statistics = event && pair ? scoreEventTable(text, columns, event, pair.left.end)
      : scoreTable(text, columns, input.time, pair?.left)
    if (pair && (pair.left.coverage?.expected !== statistics.rows || pair.right.coverage?.expected !== statistics.rows ||
        pair.left.coverage?.valid !== statistics.valid || pair.right.coverage?.valid !== statistics.valid)) {
      return revise('coverage', 'Measured row counts disagree with declared coverage. Reconcile gaps on a common sample. Check the requested source hash and scope, then compare again.')
    }
    // Keep the recheck inside this calculation. It inherits the same source,
    // comparison validity and receipt ID, including during history replay.
    const { raw, opposite, note: errorCheck } = checkRawScores(text, columns, { ...statistics, aggregate: undefined })
    if (!raw?.verified) {
      const reason = raw ? 'Disagreement on ' + raw.discrepancies.join(', ') + '.' : 'Could not reproduce the raw pairs.'
      return revise('table', reason + ' Check the common rows and numerical precision before using these scores.', input.objective)
    }
    // The aligned view uses distinct internal aliases, even when all three
    // files call their measured column "value". Report the original names.
    if (linked) {
      statistics.column = selection.reference
      if (statistics.paired) statistics.paired.compare = selection.estimate
      if (statistics.baseline) statistics.baseline.compare = selection.baseline!
    }
    // The arithmetic tolerance is metadata, not a citable measured value.
    const check = { ...raw, scope: 'raw', independent: false,
      tolerance: 'absolute difference <= ' + pairReviewRelativeTolerance + ' times the larger magnitude' +
        (input.columns.baseline ? '. For MSE skill use max(1, absolute recomputed skill).' : '') }
    const partial = statistics.byArea && statistics.valid < statistics.rows
    const weighting = statistics.byArea
      ? 'byArea uses only the listed cells. Check the area unit and the grid footprint against the source. ' +
        (statistics.byArea.orderChanged ? 'The ranking changes with area weighting. Report both scores and explain the sensitivity. ' : '') +
        (partial ? 'Incomplete coverage. Use inconclusive with the byArea coverage and limitations of the shared cells. ' : '')
      : ''
    // Include separately supplied forecast metadata in the calculation identity.
    const identity = linked ? [input, source.digest, linked.forecasts.map(row => row.digest), pair, event] :
      event ? [{ ...input, columns, comparison: pair }, source.digest, event] : [input, source.digest]
    return { status: 'computed' as const, id: fingerprint(identity).slice(0, 24), sourceHash: source.sourceHash,
      ...(linked && { joined: linked.joined }),
      ...(started !== undefined && linked && { linked }),
      ...(partial && { scope: 'diagnostic' as const }),
      // Replay-only guards. Neither a sensitivity nor a forecast horizon
      // creates a new citable metric on an existing calculation.
      ...(started !== undefined && opposite && { oppositeErrorRanks: true }),
      ...(started !== undefined && forecast?.timing === 'source-cutoff' && { decisionLeadHours: forecast.decisionLeadHours }),
      statistics: input.columns.baseline ? { ...statistics, baselineReview: check } : { ...statistics, pairReview: check },
      next: timing + weighting + (linked
        ? 'Follow observation rows in order. joined.estimate.rows and joined.baseline.rows locate the corresponding one-based forecast rows. '
        : '') + (statistics.event
        ? eventAdvice(statistics.event) + ' The raw arithmetic check is on the same inputs. It does not verify event skill independently.'
        : 'Differences are estimate minus reference. Row 1 is the first data row or first chronological bucket. Inspect support and exclusions.' +
        ' Same-sample recheck covers raw counts, means, bias, MAE and RMSE.' +
        (errorCheck ?? ' Halves follow valid input order. signRobustness tests deleting one pair at a time.') +
        (pair && !linked && !grid && !input.time ? ' Row counts alone do not verify the declared time coverage. Check the source timestamps.' : '') +
        ' Challenge with a distinct check and cite a numeric metric path in review.') }
  } catch (error) {
    if (error instanceof TimeCoverageError) return revise('coverage', error.message, input.objective)
    return revise('table', error instanceof Error ? error.message : 'Inspect numeric columns and missing values.')
  }
}

function calculateSeries(input: TimelineInput, state: State, before = Infinity) {
  const goal = state.plan.objectives.find(item => item.id === input.objective)
  const comparison = state.comparisons.get(input.objective)
  const diagnostic = !!(comparison || goal?.matchFields)
  // A raw difference can describe two fields even when their footprints
  // differ. It cannot stand in for a paired score or an event test.
  if (goal?.event || (diagnostic && (!input.series.combine || input.series.change || input.series.threshold))) {
    return revise('alignment', 'A single series cannot test paired measurements. Use analyze on aligned columns.' +
      (goal?.event ? '' : ' To describe two raw values only, use series.at with one instant and series.combine. Omit change and threshold.'), input.objective)
  }
  if (comparison?.input.source && input.source !== comparison.input.source) {
    return revise('source', 'The comparison covers another source. Check this table separately.', input.objective)
  }
  const table = state.sources.get(input.source)
  if (!table || !usable(table) || table.kind !== 'read' || !table.complete || table.index >= before) {
    return revise('source', 'Choose an intact original CSV or TSV read. Generated, ranged and future reads cannot be used.', input.objective)
  }
  const anchors = timeEvidence(input, state.sources, before)
  if (!anchors) {
    return revise('alignment', 'Locate an original definition naming the time field and fixed offset for unzoned labels. For windows, locate the value field, direction and duration together. Without that evidence report only the available labels or mark the test blocked.', input.objective)
  }
  try {
    const { statistics, settings } = measuredSeries(table.text, input)
    if (diagnostic) {
      if (!('combined' in statistics) || !statistics.points) {
        return revise('alignment', 'Use one exact instant and two fields for raw arithmetic.', input.objective)
      }
      return { status: 'computed' as const, scope: 'diagnostic' as const,
        id: fingerprint([input, table.digest, 'diagnostic']).slice(0, 24), sourceHash: table.sourceHash,
        statistics: { points: statistics.points, combined: statistics.combined,
          ...(settings.selection && { rows: statistics.rows }) }, settings,
        next: 'Raw arithmetic only. Check both field definitions, their units and the row at this UTC instant. ' +
          'Use metric combined.value only if computed, with verdict inconclusive and a limitation. ' +
          'The calculation does not establish comparability, skill, persistence or independent evidence.' }
    }
    return { status: 'computed' as const, id: fingerprint([input, table.digest]).slice(0, 24), sourceHash: table.sourceHash,
      statistics, settings, next: (input.series.at
        ? 'Check points in request order. For each cited reading use observation with this value column, the returned utc and its observed value. Never transfer a value between columns or timestamps. '
        : '') + (input.series.combine
        ? 'Use combined.value only if computed. Report the two source fields in order, their units, operation, row and instant. This is one derived quantity on the same sample. '
        : '') + (input.series.change
        ? 'Use change.delta only when change.status is computed. It is the later value minus the earlier value. Report unavailable endpoints and gaps. A difference alone cannot show a continuous trend. '
        : '') + 'The first and last observed matches only locate samples. Keep row labels separate from windows. Gaps can hide additional matches. Do not infer exact event times or causality. Check the source definitions and competing explanations.' }
  } catch (error) {
    return revise('table', error instanceof Error ? error.message : 'Check the time axis and numeric values.', input.objective)
  }
}

// Row maps use one-based original ordinals. Missing maps cover the entire
// input. A change of interpretation only retires overlapping observations.
function intersects(a?: readonly number[], b?: readonly number[]) {
  if (!a || !b) return true
  let i = 0, j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) return true
    if (a[i]! < b[j]!) i++
    else j++
  }
  return false
}

function bindSeries(input: TimelineInput, state: State, original: StudySource, index: number, sourceRows?: readonly number[]) {
  const clocks = new Map([[input.series.value, seriesSignature(input)]])
  const second = input.series.combine?.column
  if (second) clocks.set(second, seriesSignature(input, second))
  const anchors = timeEvidence(input, state.sources, index)
  for (const [id, sample] of state.samples) {
    const existing = state.sources.get(id)
    if (!sample.clocks || existing?.objective !== input.objective ||
        (existing.parentDigest !== original.digest && (!original.artifact || original.artifact !== existing.artifact))) continue
    if (existing.parentDigest === original.digest && !intersects(sample.sourceRows, sourceRows)) continue
    for (const [field, signature] of clocks) {
      if (sample.clocks.has(field) && sample.clocks.get(field) !== signature) sample.expired = true
    }
  }
  return { text: original.text, series: input.series, bound: false, clocks, anchors, sourceRows }
}

function registerTrial(state: State, input: z.infer<typeof trial>, history: History, started = Infinity) {
  const result = recordTrial(state, input, started, started === Infinity ? undefined : history.receipts)
  // Check the resolved trial so a repair may still inherit its parent's target.
  // A later request cannot alter a registration already verified on replay.
  if (result.status === 'recorded' && !result.trial.reproduce && history.trialRequests?.some(row =>
    row.hasTarget && row.source === input.source && row.started > state.index && row.started <= started)) {
    return revise('execution', 'This command was submitted for reproduction. Restore the calculation ID and metric in reproduce or use a new run.', input.objective)
  }
  return result
}

// Reconstruct exclusively from successful tool pairs in the current turn.
// A user-supplied JSON report or a model-authored string cannot restore state.
function restore(history: History, sources: StudySources, focus?: string) {
  let state: State | undefined
  for (const entry of history.checkpoints) {
    const parsed = studyInput.safeParse(entry.input)
    if (!parsed.success) continue
    const input = parsed.data
    const output = entry.result as Record<string, unknown>
    if (output.action !== input.action) continue
    if (input.action === 'plan' && output.status === 'planned' && validPlan(input) && !state) {
      // A missing, damaged or rejected trial cannot turn its command back
      // into independent evidence. Only a replayable registration clears it.
      const rejectedReproductions = new Set(history.trialRequests?.filter(row =>
        row.started > entry.index && (sources.get(row.source)?.index ?? Infinity) < row.started).map(row => row.source))
      state = { plan: input, index: entry.index, sources, trials: new Map(), rejectedReproductions, disputes: new Map(),
        samples: new Map(), comparisons: new Map(), verdicts: new Map(), previous: { accepted: [], corrections: [] } }
    }
    if (!state) continue
    if (input.action === 'trial' && output.status === 'recorded' && output.trial && !state.trials.has(input.source) &&
        state.plan.objectives.some(row => row.id === input.objective)) {
      const result = registerTrial(state, input, history, entry.started)
      if (result.status === 'recorded' && fingerprint(result.trial) === fingerprint(output.trial)) {
        state.trials.set(input.source, { entry: result.trial, index: entry.index })
        state.rejectedReproductions.delete(input.source)
      }
    }
    if (input.action === 'compare' && output.status === compareMeasurements(input.comparison).status) {
      for (const id of [input.objective, ...input.alsoFor ?? []]) {
        bindComparison(state, id, input, entry.index)
      }
    }
    if (input.action === 'review') {
      const resolved = fullReview(history, input, entry.started)
      if (resolved && (output.status === 'reviewed' || output.status === 'partial') &&
          resolved.assessments.every(item => state!.plan.objectives.some(goal => goal.id === item.id))) {
        state.previous.accepted.push({ input: resolved, started: entry.started,
          readBack: typeof output.readBack === 'number' ? output.readBack : 0 })
      }
      for (const row of resolved?.assessments ?? []) {
        if (output.status === 'reviewed' || output.status === 'partial') {
          state.verdicts.set(row.id, { verdict: row.verdict, index: entry.index })
        }
        if (state.plan.purpose === 'literature' && row.papers && !row.basis && !row.check) {
          rememberDispute(state, row.id, row.papers, entry.started)
        }
      }
    }
    if (input.action !== 'analyze' && input.action !== 'series') continue
    if (input.action === 'analyze' && output.status === 'revise') bindAnalysis(state, input, entry.index)
    // Older calculations only identified the objective in the request.
    // Reject a conflicting result label before it can enter the evidence set.
    if (output.status !== 'computed' || ('objective' in output && output.objective !== input.objective)) continue
    const original = sources.get(input.source)
    if (!original || original.index >= entry.started || state.index >= entry.started) continue
    if (input.action === 'analyze' && !input.comparison && (state.comparisons.get(input.objective)?.index ?? state.index) >= entry.started) continue
    for (const id of calculationReads(input)) {
      const corrected = sources.get(id)?.supersededAt
      if (corrected !== undefined && corrected > entry.index) {
        state.previous.corrections.push({ objective: input.objective, computed: entry.index, corrected })
      }
    }
    const result = input.action === 'series' ? calculateSeries(input, state, entry.started) : calculate(input, state, entry.started)
    if ('settings' in result && fingerprint(result.settings) !== fingerprint(output.settings ?? null)) continue
    const scope = 'scope' in result ? result.scope : undefined
    if (scope !== output.scope) continue
    if (result.status !== 'computed' || result.id !== output.id || !output.statistics || typeof output.statistics !== 'object') continue
    const linked = 'linked' in result ? result.linked : undefined
    if (linked && (output.sourceHash !== original.sourceHash || fingerprint(linked.joined) !== fingerprint(output.joined ?? null))) continue
    // Older three-column receipts have no baseline recheck. Recompute all
    // scores and match their original payload before accepting any metric.
    // Never make a new sensitivity field citable on an old receipt.
    let recorded: object = result.statistics
    if ('baselineReview' in result.statistics && !Object.hasOwn(output.statistics, 'baselineReview')) {
      const { baselineReview: _, ...legacy } = result.statistics
      recorded = legacy
    }
    if (fingerprint(recorded) !== fingerprint(output.statistics)) continue
    if (sources.has(result.id) && !state.samples.has(result.id)) continue
    // Recalculation can restore validity after a correction. Re-reading the
    // same bytes or re-submitting a score cannot turn it into a new test.
    // Choosing different labels from the same series cannot turn a prior
    // calculation into a new experiment for a verdict reversal.
    const spec = state.plan.objectives.find(row => row.id === input.objective)?.event
    const sourceRows = input.action === 'series' && input.series.where
      ? selectSeriesRows(original.text, input.series).sourceRows : undefined
    // Reordering equivalent predicates cannot create a new experiment.
    const requestDigest = input.action === 'series' ? fingerprint([input.objective, original.digest,
      { ...input.series, at: undefined, combine: undefined, where: sourceRows }])
      : fingerprint([input.objective, original.digest, spec ? eventColumns(input.columns, spec) : input.columns, input.time,
        ...linked?.forecasts.map(row => row.digest) ?? []])
    const prior = [...sources.values()].find(row => row.kind === 'calculation' && row.requestDigest === requestDigest)
    if (input.action === 'series') {
      state.samples.set(result.id, bindSeries(input, state, original, entry.started, sourceRows))
    } else {
      const columns = spec ? eventColumns(input.columns, spec) : input.columns
      const comparison = state.comparisons.get(input.objective)?.input
      const decisionLeadHours = 'decisionLeadHours' in result ? result.decisionLeadHours : undefined
      const event = 'event' in result.statistics ? result.statistics.event : undefined
      state.samples.set(result.id, { text: linked?.text ?? original.text, columns: linked?.columns ?? columns, time: input.time?.column,
        bound: comparison?.source === input.source,
        ...('oppositeErrorRanks' in result && result.oppositeErrorRanks && { oppositeErrorRanks: true }),
        ...(!event && comparison && { measurement: { comparison: comparison.comparison, time: input.time, decisionLeadHours } }),
        ...(event && comparison && {
          event: eventCase(comparison.comparison, columns, event, original.digest, original.text, decisionLeadHours),
          binding: fingerprint([original.digest, comparison.comparison]),
        }) })
    }
    // Capture the original definitions at this point in the verified replay.
    // A later comparison may refer to a different table or window.
    if (focus === result.id) {
      state.reopened = { method: input.action, original: input.source,
        ...(linked && { joined: linked.joined }),
        support: input.action === 'series'
          ? seriesSupport(input, 'settings' in result ? result.settings : undefined)
          : tableSupport(input.time, state.comparisons.get(input.objective)?.input.comparison,
            'decisionLeadHours' in result ? result.decisionLeadHours : undefined) }
    }
    const text = JSON.stringify(recorded)
    sources.set(result.id, { id: result.id, tool: STUDY_TOOL_NAME, kind: 'calculation', state: 'ok',
      index: entry.index, started: prior?.started ?? entry.started, text, digest: fingerprint(text), requestDigest,
      ...(scope && { scope }),
      ...(input.action === 'series' && input.series.at && { observedColumn: input.series.value }),
      ...(linked && { forecasts: linked.forecasts }),
      ...(sourceRows && sourceRows.length <= 32 && { matchedRows: sourceRows }),
      tableInputs: calculationReads(input), parentDigest: original.digest, sourceHash: original.sourceHash, artifact: original.artifact,
      fileKey: original.fileKey, objective: input.objective })
  }
  return state
}

// Replay the original reads, time evidence and calculations before using
// their row positions. Keep the display's receipt map immutable.
export function studyRowAnchors(history: History, sources: StudySources, planIndex: number) {
  const state = restore(history, new Map(sources))
  return state?.index === planIndex && state.plan.purpose === 'analysis'
    ? sampleRows(state.samples, state.sources) : []
}

// Two different scripts cannot corroborate one another solely because
// their output text differs. Require separately observed inputs, and reject
// the same path or a renamed copy even for a raw or calculated cross-check.
function sharesInput(a: StudySource, b: StudySource) {
  if (a.kind !== 'command') return false
  if (b.kind === 'command') {
    return !a.argumentDigests?.length || !b.argumentDigests?.length ||
      !!a.argumentFiles?.some(key => b.argumentFiles?.includes(key)) ||
      a.argumentDigests.some(digest => b.argumentDigests?.includes(digest))
  }
  return originalTables(b).some(row => (row.fileKey && a.argumentFiles?.includes(row.fileKey)) ||
    a.argumentDigests?.includes(row.digest))
}

function compareEvidence(a: StudySource, b: StudySource, state: State, basis?: string, check?: string) {
  // A linked recheck still uses the original sample, including any
  // dependencies that cannot be inferred from the command line alone.
  const target = (item: StudySource, metric?: string) => {
    const link = state.trials.get(item.id)?.entry.reproduce
    const calculation = link ? state.sources.get(link.id) ?? item : item
    return { calculation, metric: link?.metric ?? metric, sample: state.samples.get(calculation.id) }
  }
  const left = target(a, basis), right = target(b, check)
  const series = compareSeries(left, right)
  const alignment = series.alignment ??
    measurementConflict(left.sample?.measurement, right.sample?.measurement, left.metric, right.metric)
  return { alignment, independent: !series.shared && !sharesInput(a, b) && !sharesInput(b, a) &&
    distinct(left.calculation, right.calculation, state, series.differentSites) }
}

function distinct(a: StudySource, b: StudySource, state: State, differentSites = false) {
  if (sharesInput(a, b) || sharesInput(b, a)) return false
  if (a.requestDigest === b.requestDigest || (!differentSites && a.digest === b.digest) || shareTable(a, b)) return false
  const dependsOn = (item: StudySource, other: StudySource) => state.samples.get(item.id)?.anchors?.some(
    key => key === other.digest || key === other.artifact || key === other.parentDigest)
  if (dependsOn(a, b) || dependsOn(b, a)) return false
  const sample = (item: StudySource) => state.samples.get(item.id) ??
    (item.kind === 'read' && item.complete && usable(item) ? { text: item.text } : undefined)
  const left = sample(a), right = sample(b)
  return !left || !right || !sharedTableSample(left, right)
}

function execution(row: StudySource, since: number) {
  return row.scope !== 'diagnostic' && row.started > since &&
    (row.kind === 'calculation' || (row.kind === 'command' && !!row.programRead))
}

// Each registered reproduction runs after its own aligned calculation.
// A comparison for another table cannot rewind that transaction. Unbound
// commands still have to follow the latest alignment of this objective.
function analysisExecution(state: State, item: StudySource, objective?: string) {
  if (item.kind === 'calculation') return execution(item, state.index)
  const trial = state.trials.get(item.id)?.entry
  if (trial?.verification === 'matched' && trial.objective === objective && trial.reproduce) {
    const score = state.sources.get(trial.reproduce.id)
    return !!score && score.objective === objective && !invalidReproduction(state, item.id) && execution(item, score.started)
  }
  const since = objective ? state.comparisons.get(objective)?.index ?? state.index : state.index
  return execution(item, since)
}

type Located = Parameters<typeof paperSampleKeys>[0] & { workKeys?: string[] }

function paperDependency(links: Located[], sources: StudySources) {
  const samples = links.map(link => paperSampleKeys(link, sources))
  return (a: number, b: number) => links[a]?.workKeys?.some(key => links[b]?.workKeys?.includes(key)) ||
    [...samples[a] ?? []].some(key => samples[b]?.has(key))
}

// Group by observed dependence, never by agreement. A revision can connect two
// previously separate groups (same article as one, same sample as the other).
function synthesize(papers: z.infer<typeof paperFinding>[], links: Located[], state: State,
  dependent: ReturnType<typeof paperDependency>) {
  const groups: number[][] = []
  const leads: number[] = []
  for (const [i, paper] of papers.entries()) {
    if (links[i]?.section !== 'body') { leads.push(i); continue }
    const connected = (j: number) => {
      const other = papers[j]!
      return (paper.cohort && paper.cohort === other.cohort) || dependent(i, j) ||
        !distinct(state.sources.get(paper.id)!, state.sources.get(other.id)!, state)
    }
    const group = [i]
    for (let j = groups.length - 1; j >= 0; j--) {
      if (groups[j]!.some(connected)) group.unshift(...groups.splice(j, 1)[0]!)
    }
    groups.push(group.sort((a, b) => a - b))
  }
  groups.sort((a, b) => a[0]! - b[0]!)
  const count = (relation: string) => groups.filter(group => group.some(i => papers[i]!.relation === relation)).length
  const supports = count('supports'), contradicts = count('contradicts')
  return { groups, leads, supports, contradicts, background: count('background'), incomparable: count('incomparable'),
    conflict: supports > 0 && contradicts > 0 }
}

function invalidReproduction(state: State, id: string) {
  const trial = state.trials.get(id)?.entry
  return trial?.state === 'mismatch' || (!!trial?.programRead && state.sources.get(id)?.programRead !== trial.programRead) ||
    (trial?.reproduce && state.samples.get(trial.reproduce.id)?.expired)
}

// A later abbreviated review must not erase an already located counterexample.
// Keep only receipt identifiers and directions, never raw quotes in state.
function rememberDispute(state: State, objective: string, papers: z.infer<typeof paperFinding>[], before: number) {
  if (!papers.some(row => row.relation === 'supports') || !papers.some(row => row.relation === 'contradicts')) return
  const found: [string, string][] = []
  for (const row of papers) {
    if (row.relation !== 'supports' && row.relation !== 'contradicts') continue
    const source = state.sources.get(row.id)
    if (!source || source.index >= before) continue
    const link = auditLink(row, state.sources)
    if (!('code' in link) && link.section === 'body') found.push([row.id, row.relation])
  }
  if (new Set(found.map(([, direction]) => direction)).size < 2) return
  const dispute = state.disputes.get(objective) ?? { since: before, evidence: new Map<string, string>() }
  for (const [id, direction] of found) dispute.evidence.set(id + ':' + direction, id)
  dispute.since = before
  state.disputes.set(objective, dispute)
}

function unresolvedDispute(state: State, row: Assessment) {
  const dispute = state.disputes.get(row.id)
  if (!dispute) return false
  const direction = row.verdict === 'supported' ? 'supports' : 'contradicts'
  const opposite = direction === 'supports' ? 'contradicts' : 'supports'
  // Scope exclusions must be explicit and accompanied by a fresh check.
  const papers = row.papers
  if (!row.change || !papers?.some(link => link.relation === direction &&
      (state.sources.get(link.id)?.started ?? -1) > dispute.since)) return true
  return [...dispute.evidence].some(([key, id]) => key.endsWith(':' + opposite) &&
    !papers.some(link => link.id === id && link.relation === 'incomparable'))
}

// Only the latest replay of this exact statistic can corroborate its value.
// Link to the observed invocation without counting a new independent sample.
function sameInputRun(state: State, id: string, metric: string) {
  const run = [...state.trials.values()].findLast(({ entry }) =>
    entry.reproduce?.id === id && entry.reproduce.metric === metric)?.entry
  if (run?.verification !== 'matched') return
  const source = state.sources.get(run.source)
  if (source && usableForCheck(source)) return run.source
}

// A criterion is a prediction about every tested case of one objective.
// Reconstruct scores from current receipts, including counterexamples the
// proposed review omitted. Never use a model-provided value as the result.
function criterionIssue(rule: z.infer<typeof criterion>, state: State, row: Assessment,
  links: readonly { via: string, metric?: string, value?: number }[]) {
  const { metric, op, value } = rule
  if (links.length !== 2 || links.some(link => link.via !== 'calculation' || link.metric !== metric || link.value === undefined)) {
    return 'Cite the planned metric ' + metric + ' in both calculation links or keep the finding inconclusive.'
  }
  for (const [id, sample] of state.samples) {
    const score = state.sources.get(id)
    if (sample.expired || score?.objective !== row.id || score.scope === 'diagnostic') continue
    const proof = auditLink({ id, metric }, state.sources)
    if ('code' in proof || proof.value === undefined) continue
    if (comparisons[op](proof.value, value) !== (row.verdict === 'supported')) {
      return 'Calculation ' + id + ' gives ' + metric + '=' + proof.value + '. Check the registered rule ' +
        op + ' ' + value + ' before rounding. If tests disagree, preserve both and use inconclusive with a limitation.'
    }
  }
}

function assess(row: Assessment, state: State, issues: Issue[]) {
  const warn = (code: IssueCode, advice: string, link?: Issue['link']) =>
    issues.push({ objective: row.id, code, advice, ...(link && { link }) })
  const decisive = row.verdict === 'supported' || row.verdict === 'refuted'
  const evidence = row.papers ?? [row.basis, row.check]
  if (row.papers && (state.plan.purpose !== 'literature' || row.basis || row.check)) {
    warn('objective', 'Use papers only for a literature objective and omit basis and check.')
  }
  const citation = reviewCitationAdvice(row, () => evidence.flatMap(link => link?.paper ? [link.paper.title] : []))
  if (citation) warn('citation', citation)
  const links = evidence.flatMap((link, index) => {
    if (!link) return []
    const role: Issue['link'] = row.papers ? `papers[${index}]` : index ? 'check' : 'basis'
    const item = state.sources.get(link.id)
    const trial = item?.kind === 'command' && trialCase(state.trials, item.id)
    if (trial && trial.objective !== row.id) warn('objective', 'Use the execution recorded for this objective.', role)
    if (decisive && item?.kind === 'command' && state.rejectedReproductions.has(item.id)) {
      warn('execution', 'This reproduction was not confirmed. Align the inputs and register the corrected trial or qualify the result.', role)
    }
    if (item?.kind === 'calculation') {
      if (item.objective !== row.id) {
        warn('objective', 'This calculation belongs to another objective. A shared comparison does not share scores. Select or analyze a score for this objective.', role)
      } else if (decisive && item.scope === 'diagnostic') {
        warn('alignment', 'A diagnostic cannot support or refute a physical comparison. Use a qualified finding or run an aligned test.', role)
      } else if (state.samples.get(item.id)?.expired) {
        warn('objective', 'A subsequent comparison or change of time support superseded this calculation. Check the definitions and recompute.', role)
      }
    }
    // A bad metric and a stale or misplaced receipt are independent errors.
    if (item && invalidReproduction(state, item.id)) {
      warn('execution', 'This reproduction disagrees with the calculation or uses superseded metadata. Repair and recheck the same sample.', role)
    }
    const proof = auditLink(link, state.sources)
    if ('code' in proof) { warn(proof.code, proof.error, role); return [] }
    if (decisive && proof.section === 'abstract') warn('identity', 'Locate evidence in the body of the paper. An abstract alone is a lead.', role)
    // Attribute each individual link. A result elsewhere in this turn cannot
    // turn a quoted number, single observation or program listing into a test.
    const via = proof.row !== undefined ? 'observation' : proof.metric ? 'calculation'
      : proof.programRead ? 'program' : proof.section === 'body' ? 'paper' : 'excerpt'
    const run = via === 'calculation' && proof.metric && sameInputRun(state, proof.id, proof.metric)
    return [{ ...proof, via, ...(item?.scope && { scope: item.scope }), ...(run && { sameInputRun: run }),
      ...(row.papers && { relation: row.papers[index]!.relation }) }]
  })
  const review = state.plan.purpose === 'literature' && links.length === evidence.length
    ? paperStatements(row.claim, links.map((link, index) => ({ ...link, identity: evidence[index]?.paper })),
      state.sources, row.verdict === 'supported')
    : undefined
  if (review?.issue) warn('alignment', review.issue)
  const dependent = paperDependency(links, state.sources)
  const synthesis = row.papers && links.length === row.papers.length ? synthesize(row.papers, links, state, dependent) : undefined
  if (!decisive) {
    if (!row.limitation) warn('limitation', 'Name the missing evidence or uncertainty and the next discriminating check.')
  } else {
    const a = row.basis && state.sources.get(row.basis.id)
    const b = row.check && state.sources.get(row.check.id)
    const primary = a && trialCase(state.trials, a.id)
    const secondary = b && trialCase(state.trials, b.id)
    if (primary && primary === secondary) {
      warn('dependent', 'A sensitivity run or repair on one case is not an independent replication.')
    }
    if (unresolvedMismatch(state.trials, row.id)) {
      warn('conflict', 'Reconcile the recorded code mismatch against the same calculation or keep the finding inconclusive.')
    }
    const goal = state.plan.objectives.find(item => item.id === row.id)
    if (goal?.criterion) {
      const problem = criterionIssue(goal.criterion, state, row, links)
      if (problem) warn('conflict', problem)
    }
    const event = goal?.event
    if (event) {
      const cases = [...state.samples].flatMap(([id, sample]) =>
        sample.event && !sample.expired && state.sources.get(id)?.objective === row.id ? [sample.event] : [])
      const problem = eventReview(event, cases, a && state.samples.get(a.id)?.event, b && state.samples.get(b.id)?.event,
        row.basis?.metric, row.check?.metric, row.verdict === 'supported')
      if (problem) warn('conflict', problem)
    }
    if (!synthesis?.conflict && unresolvedDispute(state, row)) {
      warn('conflict', 'Earlier body evidence disagreed. Retain the opposing source. If its scope is incomparable, give the reason in change and add a new check. Otherwise keep the finding inconclusive.')
    }
    const pair = !row.papers && a && b ? compareEvidence(a, b, state, links[0]?.metric, links[1]?.metric) : undefined
    if (row.papers) {
      if (synthesis?.conflict) {
        warn('conflict', 'Preserve both directions. Use inconclusive and compare the methods, samples and scope before resolving this claim.')
      } else if (synthesis && (row.verdict === 'supported' ? synthesis.supports : synthesis.contradicts) < 2) {
        warn('dependent', 'Locate two distinct body evidence groups in the stated direction. Background, reused samples and incomparable results cannot corroborate a claim.')
      }
    } else if (!pair?.independent || dependent(0, 1)) {
      warn('dependent', 'Provide both primary evidence and a different cross-check. A copy, subset or rescoring of the same sample is not independent.')
    }
    if (state.plan.purpose === 'literature' && !row.papers && (!row.basis?.paper || !row.check?.paper)) {
      warn('identity', 'Locate each paper in original text with title and identifier before citing findings.')
    }
    // Repair the definition first. An interpretation based on mismatched
    // tests would otherwise generate a second warning for the same error.
    const issue = alignment(state, row.id) ?? pair?.alignment
    if (issue) warn('alignment', issue)
    if (state.plan.purpose === 'analysis') {
      if (!issue && pair?.independent && !goal?.criterion && !event && links.length === 2 &&
          mixedErrorMeasures(links[0]?.metric, links[1]?.metric) &&
          links.every(link => link.via === 'calculation' && !link.scope && !state.samples.get(link.id)?.expired) &&
          links.some(link => state.samples.get(link.id)?.oppositeErrorRanks)) {
        warn('conflict', 'MAE and RMSE rank the estimate and baseline in opposite orders on a cited sample. ' +
          'Check the same measure on both cases and report the disagreement. Keep mixed evidence inconclusive.')
      }
      if (!issue && row.verdict === 'supported' && links.length === evidence.length) {
        const problem = analysisScopeIssue(row.claim, links, state.samples, state.sources)
        if (problem) warn('alignment', problem)
      }
      const unlinked = [a, b].some(item => item?.kind === 'command' && !analysisExecution(state, item, row.id))
      if (unlinked || ![a, b].some(item => item && analysisExecution(state, item, row.id))) {
        warn('execution', 'Use an in-tool calculation or a completed run linked to a prior full program Read after planning and alignment. Ordinary command output cannot verify an analysis. Without a run use inconclusive with a basis and limitation, or blocked with a limitation.')
      }
    }
    const earlier = state.verdicts.get(row.id)
    const decisiveSources = row.papers?.filter(link => link.relation === (row.verdict === 'supported' ? 'supports' : 'contradicts'))
      .map(link => state.sources.get(link.id)) ?? [a, b]
    if (earlier && earlier.verdict !== row.verdict && (!row.change || !decisiveSources.some(item =>
      item && (state.plan.purpose === 'analysis' ? execution(item, earlier.index) : item.started > earlier.index)))) {
      warn('reversal', 'Explain what changed and repeat the test with new evidence before reversing the verdict.')
    }
  }
  const statements = review?.statements
  const cases = links.flatMap(link => state.samples.get(link.id)?.event?.summary ?? [])
  return { id: row.id, verdict: row.verdict, links: links.map(({ workKeys: _, ...link }) => link),
    ...(statements && { statements }), ...(synthesis && { synthesis }), ...(cases.length > 0 && { cases }) }
}

export type ReviewedAssessment = ReturnType<typeof assess>

// Recovery is a projection of successful calculations reconstructed above.
// Exclude arbitrary tool strings, null diagnostics and superseded scores.
function numericPaths(statistics: unknown) {
  const paths: string[] = []
  function visit(value: unknown, path: string) {
    if (typeof value === 'number' && Number.isFinite(value)) paths.push(path)
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (!path && key === 'points') continue // These require column + UTC + value.
        visit(child, path ? path + '.' + key : key)
      }
    }
  }
  visit(statistics, '')
  return paths
}

// A formula reference is a locator only. The next review replays the inputs,
// verifies the objective and enforces independence as it does for hand-written links.
function basisOptions(result: { id: string, statistics: object, scope?: string }, goal: Plan['objectives'][number]) {
  const stats = result.statistics
  const candidates = result.scope === 'diagnostic'
    ? ['combined.value', 'byArea.coverage']
    : goal.criterion ? [goal.criterion.metric]
    : goal.event ? ['event.delta.' + goal.event.metric]
    : 'change' in stats || 'combined' in stats || 'threshold' in stats
      ? ['change.delta', 'combined.value', 'threshold.matches']
      : 'points' in stats ? [] // A point requires a checked observation link, not a scalar metric.
      : 'byArea' in stats ? ['byArea.mseSkill', 'mseSkill', 'byArea.estimate.rmse']
      : 'paired' in stats ? ['mseSkill', 'paired.mae', 'paired.rmse']
      : ['min.value', 'max.value', 'mean']
  const available = new Set(numericPaths(stats))
  return candidates.filter(metric => available.has(metric)).map(metric => ({ id: result.id, metric }))
}

// A diagnostic can locate arithmetic even while physical alignment is unresolved.
// Replayed calculation metadata only. Do not expose raw cells or infer a verdict.
function diagnosticLink(item: StudySource) {
  const { combined, points, byArea } = JSON.parse(item.text)
  if (Number.isFinite(byArea?.coverage)) {
    return [{ operation: 'area coverage', sourceHash: item.sourceHash, link: { id: item.id, metric: 'byArea.coverage' } }]
  }
  if (combined?.status !== 'computed' || !Number.isFinite(combined.value) || points?.p0?.status !== 'ok') return []
  return [{ row: points.p0.row, operation: combined.operation, sourceHash: item.sourceHash,
    link: { id: item.id, metric: 'combined.value' } }]
}

// A checked invocation can be registered, but only a recorded trial assigns
// it to an objective. Never expose the command, its output or the file path.
function programRuns(state: State, objective?: string) {
  if (state.plan.purpose !== 'analysis') return []
  return [...state.sources.values()].reverse().flatMap(item => {
    if (item.kind !== 'command' || !item.programRead || !usableForCheck(item) ||
        !analysisExecution(state, item, objective) || invalidReproduction(state, item.id)) return []
    const trial = state.trials.get(item.id)?.entry
    if (trial?.objective !== objective || (trial && trial.state !== 'observed')) return []
    if (trial && (item.text.trim().length < 6 || !/[\p{L}\p{N}]/u.test(item.text))) return []
    return [{ id: item.id, programRead: item.programRead }]
  }).slice(0, 2)
}

function reviewRepairs(state: State, issues: Issue[], assessed: ReviewedAssessment[] = []) {
  if (state.plan.purpose !== 'analysis') return []
  const objectives = new Set(issues.flatMap(issue =>
    issue.objective && ((issue.link && ['objective', 'quote', 'source'].includes(issue.code)) ||
      ['dependent', 'alignment', 'execution', 'unlinked'].includes(issue.code)) ? [issue.objective] : []))
  if (!objectives.size) return []
  const results = [...state.sources.values()].filter(item =>
    item.kind === 'calculation' && usableForCheck(item) && state.samples.has(item.id) && !state.samples.get(item.id)?.expired)
    .sort((a, b) => b.index - a.index)
  // The full tool response must stay below the transport's 20k character
  // limit even when an entire multi-objective review has to be revised.
  let budget = Math.min(7500, 16_000 - JSON.stringify(issues).length)
  if (budget <= 0) return []
  return [...objectives].map(objective => {
    const current = results.filter(item => item.objective === objective)
    const diagnostics = current.filter(item => item.scope === 'diagnostic').flatMap(diagnosticLink).slice(0, 2)
    const aligned = !alignment(state, objective)
    const candidates = aligned ? current.filter(item => !item.scope) : []
    const runs = aligned ? programRuns(state, objective) : []
    const calculations = candidates.slice(0, 2).map(item => {
      const metrics = numericPaths(JSON.parse(item.text))
      const size = JSON.stringify(metrics).length
      const hint = size <= budget ? { metrics } : {}
      if (size <= budget) budget -= size
      return { id: item.id, sourceHash: item.sourceHash, ...hint }
    })
    // A bad cross-check does not invalidate a verified measurement. Keep
    // one audited path, never a value or prose supplied with a failed call.
    // The corrected row is still checked from scratch in the next review.
    const prior = assessed.find(row => row.id === objective)?.links.find(link =>
      link.via === 'calculation' && link.metric && calculations.some(item => item.id === link.id))
    const checkedMetric = prior?.metric && { id: prior.id, metric: prior.metric }
    return { objective, ...(checkedMetric && { checkedMetric }), calculations,
      ...(diagnostics.length && { diagnostics }), ...(runs.length && { runs }) }
  })
}

// Offer one correction per objective and evidence set. The model may still
// decline a mismatched result. A changed claim or another inspect is not
// new evidence, and a previous hint cannot grant a link or a verdict.
function unlinkedResults(state: State, history: History, rows: ReviewedAssessment[]) {
  if (state.plan.purpose !== 'analysis' || history.truncated) return []
  const gaps: Issue[] = rows.filter(row => !row.links.length &&
    (row.verdict === 'inconclusive' || row.verdict === 'blocked')).map(row => ({
    objective: row.id, code: 'unlinked',
    advice: 'This objective has a result but no evidence link. If it addresses this claim, retain a basis with inconclusive and a limitation. Missing independent evidence does not erase the observation. If unrelated, explain the gap without a link.',
  }))
  if (!gaps.length) return []
  const offered = new Map<string, number>()
  // Older reviews could already have declined the same evidence without
  // receiving a correction. Keep their partial verdict on a repeated call.
  for (const { input, started } of state.previous.accepted) {
    for (const row of input.assessments) {
      if (!row.basis && !row.check && !row.papers &&
          (row.verdict === 'blocked' || row.verdict === 'inconclusive')) offered.set(row.id, started)
    }
  }
  for (const { result, started } of history.checkpoints) {
    const prior = result as { action?: string, status?: string, issues?: Issue[] }
    if (prior.action !== 'review' || prior.status !== 'revise' || !Array.isArray(prior.issues)) continue
    for (const issue of prior.issues) {
      if (issue?.code === 'unlinked' && issue.objective && started > (offered.get(issue.objective) ?? state.index)) {
        offered.set(issue.objective, started)
      }
    }
  }
  const repairs = reviewRepairs(state, gaps)
  return gaps.filter((_, i) => {
    const { objective, calculations, diagnostics, runs } = repairs[i]!
    const since = offered.get(objective) ?? state.index
    return calculations.some(row => state.sources.get(row.id)!.started > since) ||
      diagnostics?.some(row => state.sources.get(row.link.id)!.started > since) ||
      runs?.some(row => state.trials.get(row.id)!.index > since)
  })
}

const diagnosticAdvice = 'Copy a matching diagnostics.link exactly into basis or check. Check the scope and operation. Use inconclusive with a limitation. A diagnostic cannot confirm a physical claim or independent replication.'

function currentFiles(history: History, state: State) {
  return reviewFiles(history, state.index, state.sources, state.previous, id => {
    const item = state.sources.get(id)
    return !item || !usableForCheck(item) || !!state.samples.get(id)?.expired || !!invalidReproduction(state, id)
  })
}

function reviewStudy(request: z.infer<typeof review>, state: State, history: History) {
  const required = state.plan.objectives.map(item => item.id)
  // Return a correction, never a checkpoint or reusable ticket for malformed evidence.
  const mistaken: Issue[] = []
  for (const row of request.assessments) {
    for (const link of ['basis', 'check'] as const) {
      if (row[link] && !receiptId.safeParse(row[link].id).success) {
        mistaken.push({ code: 'source', link, ...(required.includes(row.id) && { objective: row.id }),
          advice: 'Copy the exact 24-character lowercase hex receipt id. A sourceHash, objective name or abbreviated ID cannot identify evidence.' })
      }
    }
  }
  if (mistaken.length) {
    const repairs = reviewRepairs(state, mistaken)
    return { status: 'revise', issues: mistaken, restart: { reason: 'references', required },
      ...(repairs.length && { repairs }),
      next: 'Submit every planned objective again without resume. Inspect original receipts if needed. Never guess an ID. Omit unverified links and specify the limitation.' +
        (repairs.some(row => row.diagnostics) ? ' ' + diagnosticAdvice : '') }
  }
  const input = fullReview(history, request)
  // Never carry claims from a malformed review or echo an unplanned identifier.
  // A rejected repair consumes its ticket. Start again from the original plan.
  if (!input) return {
    ...revise('objective', 'The repair could not be applied. Omit resume and send every required assessment once in a new review.'),
    restart: { reason: 'resume', required },
  }
  if (input.assessments.reduce((n, row) => n + (row.papers?.length ?? 0), 0) > 32) {
    return revise('coverage', 'Use at most 32 paper findings across this review. Disclose omitted evidence and retain contrary findings.')
  }
  const ids = input.assessments.map(item => item.id)
  const missing = required.filter(id => !ids.includes(id))
  if (missing.length || ids.length !== required.length) {
    return {
      ...revise('objective', 'Submit a complete review without resume. Use each required ID exactly once, including negative and missing results.'),
      restart: { reason: 'objectives', required, missing,
        duplicate: required.filter(id => ids.indexOf(id) !== ids.lastIndexOf(id)),
        unexpected: ids.filter(id => !required.includes(id)).length },
    }
  }
  const issues: Issue[] = []
  const assessments = input.assessments.map(row => assess(row, state, issues))
  const blocked = assessments.filter(item => item.verdict === 'blocked').length
  const partial = assessments.some(item => item.verdict === 'inconclusive' || item.verdict === 'blocked')
  if (history.truncated && assessments.some(item => item.verdict === 'supported' || item.verdict === 'refuted')) issues.push({ code: 'truncated', advice: 'The evidence window is incomplete. Recover the missing evidence or qualify the conclusion.' })
  // Count only matching native writes and later reads from this plan. An
  // omitted deliveries array must not hide a successful read or infer that
  // every requested artifact exists. An explicit list is checked verbatim.
  const { checked, reports } = currentFiles(history, state)
  const artifacts = new Set(input.deliveries ? [] : checked.values())
  for (const item of input.deliveries ?? []) {
    if (checked.get(item.read) !== item.write) {
      issues.push({ code: 'delivery', advice: 'Verify the complete file after its last Write, in a separate Read. Its text must match the saved content.' })
    } else if (!bindReportScope(reports.get(item.write), item.objectives, required)) {
      issues.push({ code: 'delivery', advice: 'Only a report can name distinct planned objectives. Keep its reviewed scope or write and verify a replacement.' })
    } else artifacts.add(item.write)
  }
  const outdated = outdatedReports(reports)
  if (!issues.length && [...artifacts].some(id => outdated.has(id))) {
    issues.push({ code: 'delivery', advice: 'Evidence behind a saved report changed. Inspect recheck.reports, update and read back affected reports if authorized, or list only current deliveries (use [] for none) and disclose the gap.' })
  }
  // A correct review of the source articles must not clear an unrelated
  // citation in a saved report. The artifact remains untouched for repair.
  if (!issues.length && [...reports].some(([write, report]) => {
    if (!artifacts.has(write)) return false
    const covers = (row: { id: string }) => !report.objectives || report.objectives.includes(row.id)
    return !checkReportCitations([report.text], input.assessments.filter(covers), assessments.filter(covers),
      state.sources, state.plan.purpose, () => sampleRows(state.samples, state.sources))
  })) {
    issues.push({ code: 'citation', advice: 'Check citations, quotations, line numbers and measurement scope against the original body passages in this review. ' +
      (state.plan.purpose === 'analysis' ? 'Check UTC and one-based data rows. Descriptive measurements alone cannot rule out anomalies or establish causality. ' : '') +
      'Correct the saved report if permitted and read it back. Otherwise disclose the unresolved file.' })
  }
  if (!issues.length && partial) issues.push(...unlinkedResults(state, history, assessments))
  if (issues.length) {
    const repairs = reviewRepairs(state, issues, assessments)
    const repair = reviewRepair(history, input, issues)
    const next = [
      !repair && 'No repair ticket. Submit all objectives without resume. Correct or remove invalid evidence links.',
      repairs.some(row => row.checkedMetric) && 'If checkedMetric fits this objective, use a listed reuse=basis and omit basis, or copy checkedMetric into basis without reuse. For one sample use inconclusive with a limitation and omit check. State what the sample shows separately. Recomputing it cannot give independent confirmation.',
      repairs.some(row => row.diagnostics) && diagnosticAdvice,
      repairs.some(row => row.runs) && 'For a matching run, use its id and a unique exact output quote in basis. A program run alone cannot verify a metric or establish independent replication.',
      repairs.some(row => row.calculations.length) && 'Use a listed calculation only for its objective and sample. Set metric to one matching numeric path, without statistics. Remove invalid links even from qualified claims. If none fits, recompute or mark blocked with a specific limitation.',
    ].filter(Boolean).join(' ')
    return { status: 'revise', issues, blocked, ...(repair && { repair }), ...(repairs.length && { repairs }), ...(next && { next }) }
  }
  const citesRun = assessments.some(row => row.links.some(link => link.via === 'program' || link.sameInputRun))
  const citesBody = assessments.some(row => row.links.some(link => link.section === 'body'))
  const empty = partial && state.plan.purpose === 'analysis' && assessments.every(row => !row.links.length)
  const unregisteredRuns = empty ? programRuns(state) : []
  const prior = empty && history.checkpoints.findLast(row => (row.input as { action?: string }).action === 'review')
  const previous = prior && review.safeParse(prior.input)
  const repeated = previous && previous.success && fingerprint(previous.data) === fingerprint(request)
  return { status: partial ? 'partial' : 'reviewed', assessments, blocked, readBack: artifacts.size,
    ...(unregisteredRuns.length && { unregisteredRuns }),
    next: (repeated ? 'Do not resubmit this unchanged review. Report the gap unless new evidence is available. ' : '') +
      (unregisteredRuns.length ? 'Check unregisteredRuns against the intended inputs and program. Only if applicable, record trial using source = run id and the actual objective. Registration cannot supply independent data. ' : '') +
      (state.plan.purpose === 'analysis'
      ? 'Use via on each link. Excerpts and observations show what was read. Only a calculation names a computed metric. A program links to an actual run. Only sameInputRun confirms agreement on that metric and input. Label other numbers unverified. ' +
        'Report the actual sample, transformation and validation split. Neither a non-detection nor a lack of predictive gain alone rules out a mechanism. '
      : '') + (citesRun ? resultCheck + ' ' : '') +
      (assessments.some(row => row.statements)
        ? 'statements checks claim sentences against body passages. Link indices start at zero. Distinguish exact wording, compatible measurements and your own interpretations. Recheck synthesis across passages. Do not report unlocated values as findings. '
        : '') +
      (assessments.some(row => row.synthesis)
        ? 'Synthesis groups and leads use zero-based link indices. Relations are proposed. Compare methods, samples, baselines and uncertainty. Groups do not prove independence. '
        : '') +
      (assessments.some(row => row.cases)
        ? 'Report event counts, missed events, tradeoffs and deletion sensitivity. Limit conclusions to the observed windows. Different windows can share a weather system. '
        : '') +
      (state.plan.purpose === 'literature'
        ? 'Use the printed byline without expanding or rearranging names. Do not infer subgroup composition from marginal totals. Label assumptions and keep unverifiable allocations out of the findings. '
        : '') +
      (citesBody ? 'Give each original its exact title, year and printed DOI when available. For a direct quote, copy the accepted quote field verbatim from the matching review input. Keep source and one-based receipt lines (line–endLine) together, one source per item. Paraphrase without quotation marks if unsure. Never infer printed pages or authors. Match each number to its population, variable, aggregation and time span. Distinguish sampling, event separation, duration and reporting windows. Limit claims to the scope shared by both sources. A proposed test must cover the claim. Separate shared inputs from independent checks. ' : '') +
      (partial ? 'Review is partial. Name the unresolved objectives, what is missing and the next test. ' : '') +
      'Report supported, contradicted and unresolved findings separately with source locations, assumptions and reproducible steps. Receipt checks do not establish scientific truth.' }
}

export function runStudyAction(input: StudyAction, messages: readonly Message[], agentId?: string): Record<string, unknown> {
  const focus = input.action === 'inspect' ? input.source : undefined
  const screen = input.action === 'review' || (input.action === 'inspect' && !input.offset && !focus)
  const history = collectStudyReceipts(messages, agentId, screen)
  const { action } = input
  if (!history.available) return { action, status: 'unavailable', next: 'No intact main research turn. Re-read sources in the main conversation.' }
  const sources = studySources(history.receipts)
  const state = restore(history, sources, focus)
  if (input.action === 'inspect' && focus) {
    const row = sources.get(focus)
    const sample = state?.samples.get(focus)
    if (history.truncated || !state?.reopened || !sample || sample.expired || row?.kind !== 'calculation' ||
        !row.objective || !usableForCheck(row) || invalidReproduction(state, focus)) {
      return { action, status: 'unavailable', next: 'Inspect current receipt IDs. Re-read the original and recompute if needed.' }
    }
    const goal = state.plan.objectives.find(item => item.id === row.objective)
    return inspectCalculation(row, state.reopened, unresolvedMismatch(state.trials, row.objective), goal?.criterion, input.detail)
  }
  const screening = screen && state?.plan.purpose === 'literature'
    ? searchProgress(state.plan.objectives, history.receipts, state.index, history.truncated) : []
  if (input.action === 'inspect') {
    const offset = input.offset ?? 0
    const pageSize = input.detail === 'summary' ? 8 : 32
    const drafts = state ? [...currentDrafts(history, state.index).values()].map(({ id, parts, bytes }) => ({ id, parts, bytes })) : []
    const items = [...sources.values()].sort((a, b) => b.index - a.index)
    const files = !offset && state && (state.previous.accepted.length || state.previous.corrections.length)
      ? currentFiles(history, state) : undefined
    const outdated = files ? [...outdatedReports(files.reports)] : []
    const unregisteredRuns = !offset && state ? programRuns(state) : []
    const header = { action, status: state ? 'working' : 'idle', truncated: history.truncated,
      objectives: state?.plan.objectives.map(row => row.id) ?? [],
      ...(drafts.length > 0 && { drafts }),
      ...(unregisteredRuns.length && { unregisteredRuns }),
      ...(files && (files.objectives.length || outdated.length) && { recheck: {
        objectives: files.objectives, reports: outdated.slice(0, 12),
        next: 'Recheck affected objectives and their saved reports. Keep independent results. Report any unverified files.',
      } }),
      ...(!offset && state?.trials.size && { trials: [...state.trials.values()].slice(-8).map(row => row.entry) }),
      ...(!offset && state?.plan.purpose === 'literature' && { discovery: discoverySummary(history.receipts, history.truncated, screening, input.detail) }),
      ...(screening.length && { screening }),
      pendingComparisons: state?.plan.objectives.filter(row => alignment(state, row.id)).map(row => row.id) ?? [],
    }
    const receipts = items.slice(offset, offset + pageSize).map(row => ({
      id: row.id, tool: row.tool, kind: row.kind, state: row.state,
      usable: usableForCheck(row) && !state?.samples.get(row.id)?.expired && !(state && invalidReproduction(state, row.id)),
      ...(state?.samples.get(row.id)?.event && { event: state.samples.get(row.id)?.event?.summary }),
      ...(row.kind === 'calculation' && { objective: row.objective, sourceHash: row.sourceHash }),
      ...(row.scope && { scope: row.scope }),
      ...(row.programRead && { programRead: row.programRead }),
      ...(row.kind === 'read' && { complete: !!row.complete, generated: !!row.generated, ...(row.sourceHash && { sourceHash: row.sourceHash }) }),
    }))
    return inspectPage(header, receipts, offset, items.length, input.detail)
  }
  if (input.action === 'plan') {
    if (!state && !history.truncated && input.purpose === 'design' && requestsAnalysis(currentPrompt(messages))) {
      return { action, ...revise('plan', analysisGoal) }
    }
    if (!validPlan(input) || (state && fingerprint(state.plan) !== fingerprint(input))) {
      const advice = !validSearches(input.purpose, input.objectives)
        ? 'Use up to eight distinct nonblank public queries only for a literature review with permission to search. Omit searches for local work.'
        : 'Keep the original plan and unique objective IDs. Only analysis can use a criterion on a computed outcome or an event, one per objective. Do not use parameters or row positions as predictions. Record corrections and negative results in review.'
      return { action, ...revise('plan', advice) }
    }
    return { action, status: 'planned', objectives: input.objectives.map(row => row.id),
      ...(input.deliverable && { delivery: input.deliverable === 'program'
        ? programStep + ' Save only when authorized. Verify by a separate read. A saved program has not yet run.'
        : (input.deliverable === 'document' ? resultCheck + ' ' : '') +
          'Keep the requested file small and complete. Use the permitted writer, verify by a separate read, then review. A draft is unsaved. Report missing outputs and unexecuted code.' }),
      next: input.deliverable === 'program'
        ? 'Use only the data required for this test. Keep the original objectives for review. Mark any unexecuted work explicitly.'
        : input.purpose === 'literature'
        ? (input.objectives.some(row => row.searches)
          ? 'Run each permitted query with WebSearch after this plan. Inspect planned directions and 1-based hit positions. Prioritize distinct originals across directions. Do not infer a paper stance from a query. Disclose missed, empty, partial or failed searches. '
          : '') + 'Find primary studies, replications and contrary results. Search hits and references are leads. Read original papers. Use papers to group findings by claim and shared sample. Use inspect for receipt IDs. On each paper link copy the exact title and identifier from its header and a short unique body phrase retaining the subject and qualifiers. Ordinary line wraps may be spaces. Preserve hyphens, signs and units. A quotation establishes what was reported, not independent confirmation.'
        : input.purpose === 'design'
          ? 'Describe controls, validation data, stopping rules and a low-cost falsifier. Distinguish evidence against a specified effect from insufficient precision. Do not run the experiment.'
          : 'Inventory permitted sources and check metadata. Run the smallest test that could change the answer. ' +
            'Define the outcome scale and a result that would count against the prediction before testing. Check units, coverage and missing values against observed zeros. Hold the sample and other settings fixed for a one-factor sensitivity check. ' +
            'If data are absent or unsuitable, keep analysis, review as blocked and specify scope, checks made and minimum missing input. ' +
            'Use inspect for receipt IDs. ' + programTrialSteps + ' ' +
            (input.objectives.some(row => row.event)
              ? 'Use analyze for one common valid time per table. Specify a baseline and unique site keys. Verify units, issue time, lead and accumulation resets before scoring. '
              : '') + 'Review every objective, including failures and negative evidence.' }
  }
  if (!state) return { action, ...revise('plan', 'Start by recording one plan with stable objective IDs.') }
  if (input.action === 'stage') return stageSection(input, history, state.index)
  if (input.action === 'review') {
    const result = reviewStudy(input, state, history)
    const coverage = screening.length ? { screening,
      coverageNote: 'Report which planned directions were searched after the plan and any gaps. Search hits are leads only. An empty result cannot rule out other findings.' } : {}
    if (!('assessments' in result)) return { action, ...result, ...coverage }
    return locateReview({ action, ...result, ...coverage }, sources)
  }
  const goal = state.plan.objectives.find(row => row.id === input.objective)
  if (!goal) return { action, ...revise('objective', 'Use the objective ID from plan.') }
  if (input.action === 'compare') {
    const ids = [input.objective, ...input.alsoFor ?? []]
    const bound = input.source && sources.get(input.source)
    if (new Set(ids).size !== ids.length || ids.some(id => !state.plan.objectives.some(row => row.id === id))) {
      return { action, ...revise('objective', 'Choose distinct objectives from the plan for this comparison.') }
    }
    if ((input.alsoFor || input.source) && (!bound || bound.kind !== 'read' || !usable(bound) || !bound.complete)) {
      return { action, ...revise('source', 'Use the same complete original read ID when sharing a comparison.') }
    }
    return { action, objectives: ids, ...compareMeasurements(input.comparison) }
  }
  if (input.action === 'trial') return { action, ...registerTrial(state, input, history) }
  const result = input.action === 'series' ? calculateSeries(input, state) : calculate(input, state)
  if (result.status !== 'computed') return { action, ...result }
  const options = basisOptions(result, goal)
  return { action, objective: input.objective, ...result, ...(options.length && { basisOptions: options }),
    next: result.next + (options.length ? ' Copy one relevant basisOptions entry as basis, without quote.' : '') +
      ' Cite only for this objective. One sample can establish a measurement. For wider claims use inconclusive with one basis, a limitation and no check.' }
}
