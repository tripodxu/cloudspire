import { z } from 'zod/v4'
import { sharedTableSample, type TableSample } from './columns.js'
import { measurementConflict, type MeasuredTable } from './measurements.js'
import type { SeriesSpec } from './series.js'
import { compareSeries } from './seriesReplication.js'
import { knownInstant } from './timeAxis.js'
import { auditLink, evidenceLink, receiptId, studySources, type StudySources } from './sources.js'
import type { StudyReceipt } from './receipts.js'
import { eventBranch, type EventCase } from './weather.js'
import { note, objective } from './review.js'

export const programTrialSteps = 'Before a permitted analysis run, plan and check units, times, masks and sample counts. ' +
  'Use Write for authorized new or revised scripts only with available isolation. Otherwise use built-in calculations or identify the missing runner. Wait for a separate full Read of the exact script and read the original inputs. ' +
  'Run one direct interpreter command using PowerShell for Windows drive paths or Bash for POSIX paths. ' +
  'Use the same absolute script and input paths, literal arguments and brief stdout. ' +
  'No inline code, chained commands, pipes or redirection. Await completion (TaskOutput for a pending job), then inspect. Preserve two requests for review and delivery. Never resubmit a running case. ' +
  'Check programRead on the command receipt before trial. Start with step=control, objective and source=command id. A linked run alone cannot verify the science.'

const metric = evidenceLink.shape.metric.unwrap()
const report = z.strictObject({ sourceHash: z.string().regex(/^[a-f0-9]{12}$/), metric, value: z.number() })
export const trial = z.strictObject({
  action: z.literal('trial'), objective, source: receiptId,
  step: z.enum(['control', 'repair', 'sensitivity', 'replication'])
    .describe('Record one observed command after planning. Use repair after a failure, sensitivity for one change or replication for a separate case.'),
  parent: receiptId.optional().describe('Prior recorded command ID. Omit only for control.'),
  change: note.optional().describe('One specific correction, factor or new case. Omit for control.'),
  reproduce: z.strictObject({ id: receiptId, metric }).optional()
    .describe('Optional earlier analyze ID and path. The new command must emit one JSON object with sourceHash, metric and numeric value computed from the same input.'),
})
type Request = z.infer<typeof trial>
type Mismatch = 'format' | 'sample' | 'metric' | 'value'
type Entry = Pick<Request, 'objective' | 'source' | 'parent' | 'step' | 'reproduce'> & {
  state: 'observed' | 'failed' | 'mismatch'
  repairs: number
  reason?: Mismatch
  programRead?: string
  verification?: 'matched'
}
export type Trials = Map<string, { entry: Entry, index: number }>
type Sample = TableSample & { expired?: boolean, event?: EventCase, series?: SeriesSpec, measurement?: MeasuredTable }
type Context = { plan: { purpose: string }, index: number, trials: Trials, sources: StudySources,
  samples: ReadonlyMap<string, Sample> }
export const maxTrials = 8
export const maxRepairs = 2

function mismatch(text: string, hash: string, path: string, expected: number): Mismatch | undefined {
  let output: z.infer<typeof report>
  try { output = report.parse(JSON.parse(text)) } catch { return 'format' }
  if (output.sourceHash !== hash) return 'sample'
  if (output.metric !== path) return 'metric'
  // Permit rounding differences in independent floating-point implementations.
  if (Math.abs(expected - output.value) > 32 * Number.EPSILON * Math.max(Math.abs(expected), Math.abs(output.value))) return 'value'
}

// Only a metric computed on the requested endpoints has that time support.
// Changing a point request alongside a whole-series mean changes no sample.
function separateWindows(a: SeriesSpec | undefined, b: SeriesSpec | undefined, metric: string) {
  if (!a || !b || a.time !== b.time || a.value !== b.value || a.stamp !== b.stamp ||
      a.durationMinutes !== b.durationMinutes || a.stepMinutes !== b.stepMinutes || a.zone !== b.zone) return false
  if (metric === 'combined.value' && (a.combine?.column !== b.combine?.column ||
      a.combine?.operation !== b.combine?.operation)) return false
  function span(series: SeriesSpec) {
    const point = metric === 'combined.value' ? series.at?.[0] : undefined
    const change = metric === 'change.delta' ? series.change : undefined
    const from = knownInstant(change?.from ?? point)
    const to = knownInstant(change?.to ?? point)
    if (from === null || to === null) return
    const duration = (series.durationMinutes ?? 0) * 60_000
    return { start: series.stamp === 'end' ? from - duration : from, end: series.stamp === 'start' ? to + duration : to }
  }
  const left = span(a), right = span(b)
  if (!left || !right) return false
  // Adjacent accumulation windows can touch. An instantaneous endpoint
  // shared by two changes would reuse the same measurement.
  const [first, second] = left.start <= right.start ? [left, right] as const : [right, left] as const
  return a.stamp === 'instant' ? first.end < second.start : first.end <= second.start
}

function guidance(entry: Entry, remaining: number) {
  if (entry.verification) return 'The number agrees on this input only. Check units, masks, implementation and independent evidence separately.'
  if (entry.state === 'observed' && !entry.programRead && entry.repairs < maxRepairs && remaining) {
    return 'Missing programRead. This observation cannot verify a result. If permitted, read the entire program and original inputs, rerun directly and inspect. Record the new linked command as repair with this source as parent.'
  }
  if (entry.state === 'observed' && !entry.programRead) return 'Missing programRead. Stop this branch and report the execution gap.'
  if (entry.state === 'observed') return 'Check completion markers, actual output times, units and sample counts. Compare with the control and keep negative findings. A command receipt alone cannot certify a scientific result.'
  if (entry.repairs >= maxRepairs || !remaining) return 'Stop debugging this branch. Report the execution blocker and what remains untested.'
  if (entry.reason) return 'Reproduction mismatch. Check the reported field, input bytes, mask, units and formula. Repair and rerun on the same target.'
  return 'Read the error. Check paths, environment, input shape and time units. Repair one cause and rerun a small sample. Failure is not negative evidence.'
}

// A terminal command is an observation about execution. Neither a submitted
// job nor a successful process is a judgment on the scientific hypothesis.
export function recordTrial({ plan, index, trials, sources, samples }: Context, input: Request, started = Infinity,
  history?: readonly StudyReceipt[]) {
  const { objective, source, step, parent, change } = input
  const reject = (advice: string, code: 'execution' | 'alignment' | 'dependent' = 'execution') => ({
    status: 'revise' as const, issues: [{ code, objective, advice }],
  })
  const previous = parent ? trials.get(parent) : undefined
  // Editing a script retires its outputs as evidence, not the attempt or
  // disagreement already recorded. Replay the local command bindings as of
  // that checkpoint. Calculations and their input tables must still be current.
  const current = sources.get(source)
  const recheck = step === 'repair' && previous?.entry.verification === 'matched'
  const commands = history && ((current?.programOutput && !current.programRead) || recheck)
    ? studySources(history.filter(row => row.index < started &&
      (row.tool === 'Read' || row.kind === 'write' || row.kind === 'command')))
    : sources
  const receipt = commands.get(source)
  if (plan.purpose !== 'analysis' || receipt?.kind !== 'command' ||
      receipt.started <= index || receipt.index >= started || trials.has(source)) {
    return reject('Use inspect for a new main-turn Bash, PowerShell or associated TaskOutput result after the analysis plan.')
  }
  if (receipt.state === 'pending') return { status: 'waiting' as const, next: 'Check the existing job with TaskOutput. Do not relaunch it.' }
  if (receipt.state === 'partial') return { status: 'incomplete' as const, next: 'Recover complete output and terminal status before recording a run.' }

  const attempts = [...trials.values()].filter(row => row.entry.objective === objective)
  if (attempts.length >= maxTrials) return reject('Stop after eight recorded attempts on this objective. Report remaining uncertainty.')
  if (step === 'control') {
    if (attempts.length || parent || change) return reject('Start with one control per objective. Attach later attempts to their parent.')
  } else {
    if (!previous || previous.entry.objective !== objective || !change || receipt.started <= previous.index) {
      return reject('Record the parent first, then run one change on this objective and name it.')
    }
    if (step === 'repair') {
      const revised = recheck && previous.entry.programRead && commands.get(previous.entry.programRead)?.superseded
      // A successful unlinked observation can consume the only control.
      // Recover with a later linked run, never by relabelling the old output.
      const linked = !previous.entry.programRead && receipt.state === 'ok' && receipt.programRead && !receipt.superseded
      if ((previous.entry.state === 'observed' && !revised && !linked) || previous.entry.repairs >= maxRepairs ||
          attempts.some(row => row.entry.parent === parent)) {
        return reject('Repair a failed leaf, a missing programRead with a fresh linked run, or a verified leaf whose program changed. Stop after two consecutive repairs.')
      }
    } else if (previous.entry.state !== 'observed') {
      return reject('Resolve the execution failure before interpreting the science or varying a factor.')
    } else if (step === 'replication' && sources.get(previous.entry.source)?.requestDigest === receipt.requestDigest) {
      return reject('A repeat of the same command cannot establish another case. Identify the separate input in the invocation.')
    }
  }
  const inherited = step === 'repair' ? previous?.entry.reproduce : undefined
  const reproduce = input.reproduce ?? inherited
  const target = previous?.entry.reproduce
  if (target && (step === 'sensitivity' || step === 'replication')) {
    const prior = samples.get(target.id)
    if (reproduce && reproduce.metric !== target.metric) {
      return reject('Align the metric with the original calculation on this branch.', 'alignment')
    }
    if (!reproduce || !prior || prior.expired) {
      return reject('Keep the original metric and a current calculation on each verified branch.')
    }
    const next = samples.get(reproduce.id)
    if (!next || next.expired) return reject('Use a current calculation on the selected sample.')
    if (prior.event || next.event) {
      if (!prior.event || !next.event) return reject('Use a weather calculation for this experiment.')
      const problem = eventBranch(prior.event, next.event, step)
      if (problem) return reject(problem)
    } else {
      const first = sources.get(target.id), second = sources.get(reproduce.id)
      const comparison = compareSeries({ sample: prior, metric: target.metric, calculation: first },
        { sample: next, metric: reproduce.metric, calculation: second })
      if (step === 'replication') {
        const issue = comparison.alignment ??
          measurementConflict(prior.measurement, next.measurement, target.metric, reproduce.metric)
        if (issue) return reject(issue, 'alignment')
      }
      const shared = comparison.shared || (first?.parentDigest && first.parentDigest === second?.parentDigest) ||
        (first?.fileKey && first.fileKey === second?.fileKey) || sharedTableSample(prior, next)
      if (step === 'replication' && shared && !separateWindows(prior.series, next.series, target.metric)) {
        return reject('The calculations reuse observations. Use sensitivity for changed columns or a subset. Replicate on a separate case or disjoint measured windows.', 'dependent')
      }
      if (step === 'sensitivity' && !shared) {
        return reject('Keep the control input or an identifiable subset for sensitivity. Use replication for a separate case.')
      }
    }
  }
  let reason: Mismatch | undefined
  if (reproduce) {
    if (inherited && (inherited.id !== reproduce.id || inherited.metric !== reproduce.metric)) {
      return reject('Keep the same input and metric when repairing a reproduction.')
    }
    const calc = sources.get(reproduce.id)
    const proof = auditLink(reproduce, sources)
    if (calc?.kind !== 'calculation' || calc.scope === 'diagnostic' || !calc.sourceHash || calc.objective !== objective ||
        calc.index >= receipt.started || samples.get(calc.id)?.expired || 'code' in proof || proof.value === undefined) {
      return reject('Run the script after a current calculation for this objective. Specify its exact finite metric path.')
    }
    // A printed identifier or matching number alone cannot establish which
    // file was passed. Retain the failure branch for a genuine repair.
    if (receipt.state === 'ok') {
      if (!receipt.programRead || !receipt.programOutput || !calc.fileKey || !calc.parentDigest ||
          !receipt.argumentFiles?.includes(calc.fileKey) || !receipt.argumentDigests?.includes(calc.parentDigest)) {
        return reject('Read the exact program and original local table first. Invoke the program directly with that input path and inspect its completed output.')
      }
      reason = mismatch(receipt.text, calc.sourceHash, reproduce.metric, proof.value)
    }
  }
  const repairs = step === 'repair' && previous ? previous.entry.repairs + 1 : 0
  const entry: Entry = { objective, source, step, ...(parent && { parent }), repairs,
    state: receipt.state === 'failed' ? 'failed' : reason ? 'mismatch' : 'observed',
    ...(receipt.programRead && { programRead: receipt.programRead }),
    ...(reproduce && { reproduce }), ...(reason && { reason }),
    ...(reproduce && receipt.state === 'ok' && !reason && { verification: 'matched' as const }) }
  const remaining = maxTrials - attempts.length - 1
  return { status: 'recorded' as const, trial: entry, remaining, next: guidance(entry, remaining) }
}

// A repaired attempt retains its scientific role. Changing only a factor on
// the control case cannot turn it into corroboration on a second case.
export function trialCase(trials: Trials, id: string) {
  let entry = trials.get(id)?.entry
  while (entry && entry.step !== 'replication' && entry.parent) entry = trials.get(entry.parent)?.entry
  return entry
}

export function unresolvedMismatch(trials: Trials, objective: string) {
  const pending = new Set<string>()
  for (const { entry } of trials.values()) {
    if (entry.objective !== objective || !entry.reproduce) continue
    const key = entry.reproduce.id + ':' + entry.reproduce.metric
    if (entry.state === 'mismatch') pending.add(key)
    if (entry.verification === 'matched') pending.delete(key)
  }
  return pending.size > 0
}
