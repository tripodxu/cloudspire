import { z } from 'zod/v4'
import { needsChineseTranslation, type ResearchLanguage } from '../../../../../src/shared/researchLanguage'
import { trialInstant } from '../../../../../src/shared/researchLocalTrial'
import { currentResearchRequest, readResearchIndex, stripResearchGuidance } from '../../../../../src/shared/researchRequest'
import { qualifiedMeasurement, retainableExcerpt, retainableMeasurement, reviewCounts, reviewMethodsFor } from '../../../../../src/shared/researchReview'
import type { ResearchIndex } from '../../../../../src/shared/researchIndex'
import { launchPauseReason, type LaunchPause } from '../../../../../src/shared/researchLaunch'
import type { UIMessage } from '@/types/chat'
import type { TranslationKey } from '@/i18n'
import { studyMethodKey, studyResultSummary } from '@/components/chat/toolCallPresentation'
import { proof, receiptId, sourceHash, type StudyLink } from './studyTrace'
import type { StudyBranches } from './studyBranches'

export type { StudyLink } from './studyTrace'

type Call = Extract<UIMessage, { type: 'tool_use' }>
type Result = Extract<UIMessage, { type: 'tool_result' }>
const note = z.string().trim().min(2).max(600)
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/)
const objective = z.object({ id, question: note, alternative: note, test: note })
const accepted = z.object({ action: z.literal('plan'), status: z.literal('planned'), objectives: z.array(z.string()).max(8) })
const plan = z.object({
  action: z.literal('plan'), purpose: z.enum(['analysis', 'literature', 'design']), objectives: z.array(objective).min(1).max(8),
  deliverable: z.enum(['program', 'document', 'data', 'figure']).optional(),
})
const column = z.string().min(1).max(128)
const series = z.object({ series: z.object({ value: z.string().trim().pipe(column) }) })
const conditions = z.array(z.strictObject({
  column: z.string().trim().pipe(column),
  equals: z.string().min(1).max(128).refine(value => !!value.trim() && !/[\0\r\n"]/.test(value)),
})).min(1).max(8).refine(rows => new Set(rows.map(row => row.column)).size === rows.length)
  .transform(rows => JSON.stringify(rows.sort((a, b) => a.column < b.column ? -1 : a.column > b.column ? 1 : 0)))
const rowCount = z.int().min(1).max(100000)
const computedStatistics = z.union([
  z.object({ rows: rowCount }),
  z.object({ combined: z.object({ status: z.literal('computed'), value: z.number() }) }),
])
const filteredSeries = z.object({ source: receiptId, objective: id, series: z.object({ where: conditions }) })
const filteredResult = z.object({
  objective: id, sourceHash, statistics: z.looseObject({ rows: rowCount }),
  settings: z.object({ selection: z.object({ conditions, matchedRows: rowCount, totalRows: rowCount }) }),
})
const utc = z.string().min(1).max(32)
const metric = z.string().max(96).optional()
const link = z.object({
  id: receiptId, quote: z.string().optional(), paper: z.object({ title: z.string() }).optional(),
  metric, value: z.number().optional(), observation: z.object({ column, utc, value: z.number() }).optional(),
})
const relation = z.enum(['supports', 'contradicts', 'background', 'incomparable'])
const paper = link.extend({ relation, cohort: id.optional(), quote: z.string().min(1), paper: z.object({ title: z.string().min(1) }) })
const positions = z.array(z.int().min(0).max(7)).max(8)
const synthesis = z.object({
  groups: z.array(positions.min(1)).max(8), leads: positions, conflict: z.boolean(),
  supports: z.int(), contradicts: z.int(), background: z.int(), incomparable: z.int(),
})
const side = z.enum(['basis', 'check'])
const verdict = z.enum(['supported', 'refuted', 'inconclusive', 'blocked'])
const request = z.object({
  action: z.literal('review'), resume: receiptId.optional(),
  assessments: z.array(z.object({
    id, verdict, claim: note, limitation: note.optional(), basis: link.optional(), check: link.optional(),
    papers: z.array(paper).min(1).max(8).optional(), reuse: side.optional(),
  })).min(1).max(8),
})
const ticket = z.object({
  id: receiptId, keep: z.array(id).max(8), replace: z.array(id).min(1).max(8),
  reuse: z.array(z.object({ id, link: side })).max(8).optional(),
})
const revisions = z.object({
  issues: z.array(z.object({ objective: id, code: z.string().optional(), link: z.string().optional() })).min(1).max(256),
})
const correction = revisions.extend({ repair: ticket })
const recheck = z.object({ objectives: z.array(id).max(8) })
const changes = recheck.extend({ reports: z.array(receiptId).max(12).optional().catch(undefined) })
const trialRequest = z.object({
  objective: id, source: receiptId, step: z.enum(['control', 'repair', 'sensitivity', 'replication']), parent: receiptId.optional(),
})
const mismatch = z.enum(['format', 'sample', 'metric', 'value'])
const trialReply = z.object({
  trial: trialRequest.extend({ state: z.enum(['observed', 'failed', 'mismatch']), repairs: z.int().min(0).max(2),
    reason: mismatch.optional().catch(undefined) }),
  remaining: z.int().min(0).max(7).optional(),
})
const poll = z.object({
  id: receiptId, tool: z.literal('TaskOutput'), kind: z.literal('command'),
  state: z.enum(['ok', 'failed', 'pending', 'partial']), usable: z.boolean(),
})
const assessment = z.object({ id, verdict, links: z.array(proof).max(8), synthesis: synthesis.optional() })
type Rows = z.infer<typeof request>['assessments']
type Repair = { ticket: z.infer<typeof ticket>, rows: Rows }
type Verdict = z.infer<typeof verdict>
type RowCounts = { matchedRows: number; totalRows: number }
type Table = { hash: string; totalRows: number; conflict?: boolean }
type Selection = { table: Table; conditions: string; rows: RowCounts; statistics: Record<string, unknown> }
export type StudyDecision = {
  verdict: Verdict; method?: TranslationKey; selection?: RowCounts; links?: StudyLink[]
  conflict?: boolean; shared?: boolean; opposing?: boolean
}
type Calculation = { objective?: string | null; column?: string; selection?: Selection; hash?: string | null }
type TrialNotice = { key: TranslationKey; budget?: { repairs: number; remaining: number } }
export type StudyTrial = z.infer<typeof trialReply>['trial']
export type TrialFailure = {
  state: 'failed' | 'mismatch'
  step: z.infer<typeof trialRequest>['step']
  source: string
  repairs: number
  reason?: z.infer<typeof mismatch>
}
export type Objective = z.infer<typeof objective>
export function presentObjective(item: Objective, language: ResearchLanguage, translations?: ReadonlyMap<string, string>): Objective {
  const display = (text: string) =>
    needsChineseTranslation(text, language) ? translations?.get(text) || text : text
  return { id: item.id, question: display(item.question), alternative: display(item.alternative), test: display(item.test) }
}

export type StudyPath = {
  id: string
  question: string
  steps: { call: Call; result?: Result }[]
  objectives: Objective[]
  receipts: number
  pause?: LaunchPause
  job?: TranslationKey
  trials?: Map<string, TrialNotice>
  failures?: Map<string, TrialFailure[]>
  reportsExpired?: boolean
  fileRequested?: boolean
  review?: { status: 'unverified' | 'revise' } | { status: 'checked'; open: number; verdicts: Map<string, StudyDecision>; noReadBack: boolean }
  sourceIndex?: ResearchIndex
  awaiting?: boolean
}

function singleContent(result: Result): unknown {
  const data = result.content
  if (!Array.isArray(data)) return data
  if (data.length === 1 && data[0]?.type === 'text') return data[0].text
}

function receiptData(call: Call, result: Result) {
  if (result.isError || call.status === 'stopped' || call.isPending ||
      (call.originalToolUseId && result.originalToolUseId && call.originalToolUseId !== result.originalToolUseId)) return
  let data = singleContent(result)
  if (typeof data === 'string') {
    if (data.length > 32768) return
    try { data = JSON.parse(data) } catch { return }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return
  const action = (call.input as { action?: unknown } | null)?.action
  // Share the timeline's known action/status pairs. An unknown object or an
  // unpaired result is neither a receipt count nor a review decision.
  if (studyResultSummary(action, { content: data, isError: false }, key => key)) return data as Record<string, unknown>
}

function trialNotice(path: StudyPath, call: Call, data: Record<string, unknown>, branches?: StudyBranches) {
  const parsed = trialRequest.safeParse(call.input)
  if (!parsed.success || !path.objectives.some(goal => goal.id === parsed.data.objective)) return
  const input = parsed.data
  if ((input.step === 'control') !== !input.parent) return
  let notice: TrialNotice
  if (data.status === 'waiting' || data.status === 'incomplete') {
    notice = { key: data.status === 'waiting' ? 'study.trialWaiting' : 'research.plan.jobUnknown' }
  } else {
    const reply = trialReply.safeParse(data)
    if (data.status !== 'recorded' || !reply.success) return
    const { trial, remaining } = reply.data
    if (trial.objective !== input.objective || trial.source !== input.source || trial.step !== input.step ||
        trial.parent !== input.parent || (trial.step === 'repair') !== (trial.repairs > 0)) return
    notice = { key: trial.state === 'failed' ? 'study.trialFailed' :
      trial.state === 'mismatch' ? 'study.trialMismatch' : 'study.trialObserved' }
    if (remaining !== undefined) {
      if (remaining + trial.repairs > 7) return
      notice.budget = { repairs: trial.repairs, remaining }
    }
    branches?.trial(trial, notice.key)
    if (trial.state !== 'observed') {
      const { state, source, repairs, step, reason } = trial
      path.failures ??= new Map()
      const history = path.failures.get(input.objective) ?? []
      if (history.length < 8 && !history.some(row => row.source === source)) {
        history.push({ state, source, step, repairs, ...(state === 'mismatch' && reason && { reason }) })
        path.failures.set(input.objective, history)
      }
    }
  }
  path.trials ??= new Map()
  path.trials.set(input.objective, notice)
  return notice
}

// An inspection orders receipts newest first. Only a paired native poll
// can describe a job. Its output, task ID and command stay off the card.
function inspectJob(path: StudyPath, call: Call, data: Record<string, unknown>) {
  const input = call.input as { source?: unknown; offset?: unknown }
  if (input.source || input.offset || data.truncated || !Array.isArray(data.receipts) || data.receipts.length > 32) return
  const goals = recheck.safeParse(data)
  if (!goals.success || !sameIds(goals.data.objectives, path.objectives.map(goal => goal.id))) return
  for (const item of data.receipts) {
    const parsed = poll.safeParse(item)
    if (!parsed.success) continue
    const { state, usable } = parsed.data
    if (state === 'pending' || state === 'partial') {
      if (!usable) path.job = state === 'pending' ? 'study.trialWaiting' : 'research.plan.jobUnknown'
    } else delete path.job
    return
  }
}

function confirmedPlan(call: Call, data: unknown) {
  const parsed = plan.safeParse(call.input)
  if (!parsed.success) return
  const receipt = accepted.safeParse(data)
  const items = parsed.data.objectives
  if (!receipt.success || items.length !== receipt.data.objectives.length ||
      new Set(receipt.data.objectives).size !== items.length ||
      items.some((item, i) => item.id !== receipt.data.objectives[i])) return
  return parsed.data
}

function sameIds(values: string[], expected: string[]) {
  return values.length === expected.length && new Set(values).size === values.length && values.every(id => expected.includes(id))
}

function offeredRepair(rows: Rows, ids: string[], purpose: string, data: Record<string, unknown>): Repair | undefined {
  const parsed = correction.safeParse(data)
  if (!parsed.success) return
  const { repair, issues } = parsed.data
  if (!sameIds([...repair.keep, ...repair.replace], ids) ||
      !sameIds(repair.replace, [...new Set(issues.map(issue => issue.objective))])) return
  // The native tool can retain a paper link, an exact excerpt, or a measurement
  // for a new assessment. The original rejection itself is never a finding.
  for (const { id, link } of repair.reuse ?? []) {
    const row = rows.find(row => row.id === id)
    if (!row || !repair.replace.includes(id)) return
    if (link === 'basis' && retainableMeasurement(row, issues)) continue
    if (link === 'basis' && purpose === 'literature' && retainableExcerpt(row, issues)) continue
    const retained = row[link]
    const bad = new Set(issues.filter(issue => issue.objective === id && issue.link).map(issue => issue.link))
    if (!retained?.paper || !retained.quote || bad.size !== 1 || !bad.has(link === 'basis' ? 'check' : 'basis')) return
  }
  return { ticket: repair, rows }
}

// A repair replaces only named rows. Retained goals are still present in the
// native result. A patch alone, or a ticket from a different turn, proves nothing.
function requestedRows(input: unknown, ids: string[], prior?: Repair): Rows | undefined {
  const parsed = request.safeParse(input)
  if (!parsed.success) return
  const { assessments, resume } = parsed.data
  if (!sameIds(assessments.map(row => row.id), resume ? prior?.ticket.replace ?? [] : ids)) return
  if (!resume) return assessments.some(row => row.reuse) ? undefined : assessments
  if (!prior || prior.ticket.id !== resume) return
  const rows = prior.rows.slice()
  for (const row of assessments) {
    const index = rows.findIndex(item => item.id === row.id)
    if (index < 0) return
    const reuse = row.reuse
    if (reuse) {
      if (row.papers || row[reuse] || !rows[index]![reuse] ||
          !prior.ticket.reuse?.some(entry => entry.id === row.id && entry.link === reuse)) return
      const retained = rows[index]![reuse]!
      if (!retained.paper && !qualifiedMeasurement(row)) return
      row[reuse] = retained
    }
    rows[index] = row
  }
  return rows
}

function instant(label?: string) {
  return label && !label.endsWith('-00:00') ? trialInstant(label.replace(/(T\d\d:\d\d:\d\d)\.000Z$/, '$1Z')) : null
}

function seriesSelection(input: unknown, result: unknown, tables: Map<string, Table>): Selection | undefined {
  const call = filteredSeries.safeParse(input)
  const receipt = filteredResult.safeParse(result)
  if (!call.success || !receipt.success || call.data.objective !== receipt.data.objective) return
  const { source, series } = call.data
  const { settings, statistics, sourceHash } = receipt.data
  const { conditions, matchedRows, totalRows } = settings.selection
  if (series.where !== conditions || matchedRows !== statistics.rows || matchedRows > totalRows) return
  // One read receipt can only name one original table. Never reconcile a
  // conflicting history by picking the last size or by adding row counts.
  const table: Table = tables.get(source) ?? { hash: sourceHash, totalRows }
  if (table.hash !== sourceHash || table.totalRows !== totalRows) table.conflict = true
  tables.set(source, table)
  return { table, conditions, rows: { matchedRows, totalRows }, statistics }
}

function sameSelection(a?: Selection, b?: Selection) {
  return a && b && a.table === b.table && a.conditions === b.conditions && a.rows.matchedRows === b.rows.matchedRows
}

// The review can omit a value in its input. Its returned proof must still
// identify the original metric or point, with the original data row number.
function selectedMetric(link: z.infer<typeof proof>, selected: Selection) {
  if (!link.metric || link.value === undefined) return false
  let value: unknown = selected.statistics
  for (const key of link.metric.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return false
    const record = value as Record<string, unknown>
    if (link.via === 'observation' && key === 'value' &&
        (record.status !== 'ok' || record.row !== link.row || typeof link.row !== 'number' ||
          link.row > selected.rows.totalRows || typeof record.utc !== 'string' || instant(record.utc) !== instant(link.utc))) return false
    value = record[key]
  }
  return value === link.value
}

function selectedRows(links: z.infer<typeof proof>[], calculations: ReadonlyMap<string, Calculation>) {
  let sample: Selection | undefined
  for (const link of links) {
    if (link.via !== 'observation' && link.via !== 'calculation') continue
    const selected = calculations.get(link.id)?.selection
    if (!selected || selected.table.conflict || !selectedMetric(link, selected) || (sample && !sameSelection(sample, selected))) return
    sample = selected
  }
  return sample?.rows
}

// An ID can name many metrics or instants. Compare what the receipt actually
// returns. Point columns are carried by the preceding series call, not its proof.
function matches(ref: z.infer<typeof link> | undefined, result: z.infer<typeof proof>, goal: string, calculation?: Calculation) {
  if (!ref || ref.id !== result.id) return false
  if (calculation?.objective !== undefined && calculation.objective !== goal) return false
  if (ref.observation || result.via === 'observation') {
    if (!ref.observation || result.via !== 'observation' || ref.metric || ref.value !== undefined || ref.quote || ref.paper) return false
    const when = instant(ref.observation.utc)
    const name = calculation?.column
    return when !== null && when === instant(result.utc) && ref.observation.value === result.value &&
      (name === undefined || name === ref.observation.column)
  }
  if (ref.metric !== undefined || ref.value !== undefined || result.via === 'calculation') {
    return result.via === 'calculation' && !ref.quote && !ref.paper && ref.metric === result.metric &&
      (ref.value === undefined || ref.value === result.value)
  }
  return true
}

// A synthesis counts evidence groups. Multiple papers can reuse one sample,
// and a group can contain evidence in both directions. Validate the partition
// and its counts against the paired inputs before projecting either signal.
function paperSignals(papers: z.infer<typeof paper>[], review: z.infer<typeof assessment>) {
  const result = review.synthesis
  if (!result) return
  const { groups, leads, supports, contradicts, conflict } = result
  const indices = [...groups.flat(), ...leads]
  if (indices.length !== papers.length || new Set(indices).size !== papers.length ||
      indices.some(i => i >= papers.length || (review.links[i]!.via === 'paper') === leads.includes(i))) return
  for (const key of relation.options) {
    if (result[key] !== groups.filter(group => group.some(i => papers[i]!.relation === key)).length) return
  }
  const owners = new Map<string, number>()
  for (const [index, group] of groups.entries()) {
    for (const i of group) {
      const { id, cohort } = papers[i]!
      for (const key of cohort ? [id, 'cohort:' + cohort] : [id]) {
        if (owners.has(key) && owners.get(key) !== index) return
        owners.set(key, index)
      }
    }
  }
  if (conflict !== (supports > 0 && contradicts > 0) ||
      (review.verdict === 'supported' && (supports < 2 || conflict)) ||
      (review.verdict === 'refuted' && (contradicts < 2 || conflict))) return
  return { conflict, shared: groups.some(group => group.length > 1), opposing: contradicts > 0 }
}

function checkedReview(rows: Rows, data: Record<string, unknown>, purpose: string, calculations: ReadonlyMap<string, Calculation>): StudyPath['review'] {
  const counts = reviewCounts(data)
  if (!counts || counts.objectives !== rows.length || !Array.isArray(data.assessments)) return
  const verdicts = new Map<string, StudyDecision>()
  for (const item of data.assessments) {
    const parsed = assessment.safeParse(item)
    if (!parsed.success) return
    const { id, verdict, links } = parsed.data
    const row = rows.find(entry => entry.id === id)
    if (!row || row.verdict !== verdict || (row.papers && (purpose !== 'literature' || row.basis || row.check))) return
    const refs = row.papers ?? [row.basis, row.check].filter(Boolean)
    if (links.length !== refs.length || links.some((link, i) => !matches(refs[i], link, id, calculations.get(link.id))) ||
        (links.length && !counts.methods)) return
    const signals = row.papers && paperSignals(row.papers, parsed.data)
    if (row.papers ? !signals : parsed.data.synthesis) return
    if (row.reuse === 'basis' && row.basis?.quote && !row.basis.paper && links[0]?.via !== 'excerpt') return
    if (verdict === 'supported' || verdict === 'refuted') {
      if (new Set(links.map(link => link.id)).size < 2 ||
          (purpose === 'analysis' && !links.some(link => link.via === 'calculation' || link.via === 'program')) ||
          (purpose === 'literature' && links.filter(link => link.via === 'paper').length < 2)) return
    } else if (!row.limitation) return
    // Keep only the typed locations belonging to this objective. Never copy
    // the submitted claims, paths, commands or quoted text into a decision.
    const methods = reviewMethodsFor([item])
    const method = methods ? studyMethodKey(methods) : purpose === 'analysis' ? 'research.plan.noLinks' : undefined
    const selection = purpose === 'analysis' && selectedRows(links, calculations)
    for (const link of links) {
      if (link.via !== 'calculation' && link.via !== 'observation') continue
      const calculation = calculations.get(link.id)
      if (calculation?.objective === id && calculation.hash) link.sourceHash = calculation.hash
      const matched = link.locations?.find(place => place.rows)?.rows
      if (matched && (!selection || selection.matchedRows !== matched.length ||
          matched.at(-1)! > selection.totalRows)) delete link.locations
    }
    verdicts.set(id, { verdict, method, ...signals, ...(selection && { selection }), ...(links.length && { links }) })
  }
  return { status: 'checked', open: counts.blocked + counts.inconclusive, verdicts, noReadBack: data.readBack === 0 }
}

// A full inspection and a focused replay have independent observations.
// A later request replaces only a pending check of the very same scope.
function inspectionScope(call: Call) {
  const { source, offset } = call.input as { source?: unknown; offset?: unknown }
  if (offset !== undefined && offset !== 0) return
  return source === undefined ? '' : receiptId.safeParse(source).data
}

function inspectReview(path: StudyPath, source: string, data: Record<string, unknown>, branches?: StudyBranches) {
  const review = path.review
  if (review?.status !== 'checked') return
  const withdraw = (id: string) => {
    const prior = review.verdicts.get(id)?.verdict
    if (prior) branches?.withdraw(id)
    if (prior === 'supported' || prior === 'refuted') review.open++
    review.verdicts.delete(id)
    path.trials?.delete(id)
  }
  if (source) {
    // A focused replay can only identify one calculation. It never checks
    // the reports or the other sources in the review.
    if (data.status !== 'unavailable') return
    for (const [id, decision] of review.verdicts) {
      if (decision.links?.some(link => link.id === source &&
          (link.via === 'calculation' || link.via === 'observation'))) withdraw(id)
    }
    return
  }
  if (data.status !== 'working' || data.truncated) return
  const planned = path.objectives.map(row => row.id)
  const scope = recheck.safeParse(data)
  if (data.objectives !== undefined && (!scope.success || !sameIds(scope.data.objectives, planned))) return
  if (data.recheck === undefined) {
    if (scope.success && data.truncated === false) delete path.reportsExpired
    return
  }
  const affected = changes.safeParse(data.recheck)
  if (!affected.success || affected.data.objectives.some(id => !planned.includes(id))) return
  for (const id of affected.data.objectives) withdraw(id)
  if (affected.data.reports) path.reportsExpired = affected.data.reports.length > 0
}

// Read only this human research turn. Subagents, ordinary chat, unmatched
// results and the assistant's prose cannot create an accepted research plan.
export function studyPath(messages: readonly UIMessage[], branches?: StudyBranches): StudyPath | undefined {
  const start = messages.findLastIndex(item => item.type === 'user_text' && !item.pending && !item.optimisticQueued)
  const user = messages[start]
  if (user?.type !== 'user_text' || user.scheduledTask || user.teammateFrom || user.collaboration) return
  const raw = user.modelContent || user.content
  if (!currentResearchRequest(raw)) return
  const path: StudyPath = {
    id: user.id, question: stripResearchGuidance(user.content).content, steps: [], objectives: [], receipts: 0,
    sourceIndex: readResearchIndex(raw), awaiting: user.awaitingReplay,
  }
  const byId = new Map<string, StudyPath['steps'][number]>()
  const seen = new Set<string>()
  const shells = new Map<string, { original?: string; started: number; pause?: LaunchPause }>()
  const reviewing = new Set<string>()
  const inspections = new Map<string, Call>()
  const calculations = new Map<string, Calculation>()
  const tables = new Map<string, Table>()
  let active: Call | undefined, repair: Repair | undefined
  let jobInspection: Call | undefined, trialStarted = -1
  let purpose: string | undefined
  for (let i = start + 1; i < messages.length; i++) {
    const item = messages[i]!
    if (item.type === 'tool_use' && !item.parentToolUseId) {
      if (byId.has(item.toolUseId)) return
      if (seen.has(item.toolUseId)) shells.delete(item.toolUseId)
      if (item.toolName !== 'ResearchStudy') {
        if (purpose === 'analysis' && (item.toolName === 'Bash' || item.toolName === 'PowerShell') &&
            !seen.has(item.toolUseId) && item.toolUseId.trim() && item.toolUseId.length <= 512 &&
            !item.isPending && item.status !== 'stopped' && typeof (item.input as { command?: unknown } | null)?.command === 'string') {
          shells.set(item.toolUseId, { original: item.originalToolUseId, started: i })
        }
        seen.add(item.toolUseId)
        continue
      }
      if (!item.toolUseId.trim() || item.toolUseId.length > 512 || seen.has(item.toolUseId)) {
        if (purpose) path.review = { status: 'unverified' }
        active = undefined
        repair = undefined
        continue
      }
      const step = { call: item }
      path.steps.push(step)
      byId.set(item.toolUseId, step)
      const action = (item.input as { action?: string } | null)?.action
      if (purpose === 'analysis' && action === 'inspect') jobInspection = item
      if (action === 'trial') {
        trialStarted = i
        jobInspection = undefined
      }
      if (action === 'inspect' && path.review?.status === 'checked') {
        const scope = inspectionScope(item)
        if (scope !== undefined) inspections.set(scope, item)
      }
      if (purpose && action !== 'inspect' && action !== 'stage') {
        // Serial evidence gathering retires the verdict, not the repair.
        // Overlapping attempts cannot establish which rows were retained.
        if (active || action === 'plan') repair = undefined
        if (action === 'review') reviewing.add(item.toolUseId)
        active = reviewing.size > 1 ? undefined : item
        // Recomputing an explicitly withdrawn objective cannot certify it or
        // erase the independent findings retained by the same inspection.
        const objectiveId = (item.input as { objective?: unknown } | null)?.objective
        const replacing = purpose === 'analysis' && (action === 'analyze' || action === 'series') &&
          path.review?.status === 'checked' && typeof objectiveId === 'string' &&
          path.objectives.some(goal => goal.id === objectiveId) && !path.review.verdicts.has(objectiveId)
        if (!replacing) path.review = { status: 'unverified' }
      }
    } else if (item.type === 'tool_result' && !item.parentToolUseId) {
      const step = byId.get(item.toolUseId)
      if (!step) {
        // Do not turn assistant text, stdout or an unpaired error into a
        // receipt. Duplicate IDs withdraw even a previously matched notice.
        const shell = shells.get(item.toolUseId)
        if (shell && !shell.pause && item.isError === true && shell.original === item.originalToolUseId) {
          const reason = launchPauseReason(singleContent(item))
          if (reason) shell.pause = reason
          else shells.delete(item.toolUseId)
        } else shells.delete(item.toolUseId)
        seen.add(item.toolUseId)
        continue
      }
      if (step.result) return
      step.result = item
      const data = receiptData(step.call, item)
      const latest = active === step.call
      const prior = repair
      // As in fullReview, even a rejected review consumes the prior ticket.
      if (reviewing.delete(item.toolUseId)) repair = undefined
      if (latest) active = undefined
      if (!data) continue
      if (purpose === 'analysis') {
        if (latest && data.action === 'trial') {
          const notice = trialNotice(path, step.call, data, branches)
          if (notice && data.status === 'recorded') {
            for (const [id, shell] of shells) if (shell.started < trialStarted) shells.delete(id)
            delete path.job
          }
        }
        if (step.call === jobInspection && data.action === 'inspect' && data.status === 'working') inspectJob(path, step.call, data)
      }
      if (data.action === 'plan') {
        const goal = confirmedPlan(step.call, data)
        if (!goal) continue
        if (!purpose) {
          purpose = goal.purpose
          if (goal.deliverable) path.fileRequested = true
          path.objectives = goal.objectives
        }
      } else if ((data.action === 'series' || data.action === 'analyze') && data.status === 'computed' &&
                 typeof data.id === 'string' && receiptId.safeParse(data.id).success) {
        const calculation: Calculation = calculations.get(data.id) ?? {}
        const digest = sourceHash.safeParse(data.sourceHash)
        if (digest.success) {
          calculation.hash = calculation.hash === undefined || calculation.hash === digest.data ? digest.data : null
        }
        // Old receipts omit the objective. A known conflict stays invalid even if the ID recurs.
        for (const target of [(step.call.input as { objective?: unknown }).objective, data.objective]) {
          if (target === undefined) continue
          calculation.objective = typeof target === 'string' &&
            (calculation.objective === undefined || calculation.objective === target) ? target : null
        }
        let selected: Selection | undefined
        if (data.action === 'series') {
          const input = series.safeParse(step.call.input)
          if (input.success) {
            calculation.column = input.data.series.value
            selected = seriesSelection(step.call.input, data, tables)
          }
        }
        if (!calculations.has(data.id) || sameSelection(calculation.selection, selected)) calculation.selection = selected
        else delete calculation.selection
        calculations.set(data.id, calculation)
        const input = step.call.input as { objective?: unknown; source?: unknown }
        if (branches && latest && purpose === 'analysis' && path.review?.status === 'checked' &&
            digest.success && calculation.hash && computedStatistics.safeParse(data.statistics).success &&
            calculation.objective && calculation.objective === input.objective && calculation.objective === data.objective &&
            !path.review.verdicts.has(calculation.objective) && receiptId.safeParse(input.source).success) {
          branches.recomputed(calculation.objective)
        }
      } else if (data.action === 'inspect') {
        const scope = inspectionScope(step.call)
        if (scope !== undefined && inspections.get(scope) === step.call) {
          inspections.delete(scope)
          inspectReview(path, scope, data, branches)
        }
      } else if (data.action === 'review') {
        if (!purpose || !latest) continue
        const ids = path.objectives.map(item => item.id)
        const rows = requestedRows(step.call.input, ids, prior)
        if (data.status === 'revise') {
          path.review = { status: 'revise' }
          repair = rows && offeredRepair(rows, ids, purpose, data)
          if (branches && rows && (repair || data.repair === undefined)) {
            const issues = revisions.safeParse(data).data?.issues
            if (issues?.every(issue => ids.includes(issue.objective))) {
              for (const id of new Set(issues.map(issue => issue.objective))) {
                branches.revise(id, issues.filter(issue => issue.objective === id).map(issue => issue.code))
              }
            }
          }
        } else {
          const review = rows && checkedReview(rows, data, purpose, calculations)
          if (!review) continue
          // A delayed inspection of the prior review cannot retire fresh rows.
          inspections.clear()
          path.review = review
          if (branches && review.status === 'checked') {
            for (const [id, decision] of review.verdicts) branches.reviewed(id, decision)
          }
        }
      }
      path.receipts++
    }
  }
  // Preserve launch order even when errors arrive out of sequence.
  for (const shell of shells.values()) if (shell.pause) path.pause = shell.pause
  return path
}
