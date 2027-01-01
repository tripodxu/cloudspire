import { z } from 'zod/v4'
import { fingerprint } from '../../services/research/context/history.js'
import { qualifiedMeasurement, retainableExcerpt, retainableMeasurement } from '../../shared/researchReview.js'
import { affectedGoals, verifiedReadBack, type collectStudyReceipts } from './receipts.js'
import { verifiedStudyPlan } from './publications.js'
import { evidenceLink, locatePaperQuote, paperFinding, receiptId, studySources, type StudySources } from './sources.js'

export const objective = z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/)
export const note = z.string().trim().min(2).max(600)
function reviewSchema(link: typeof evidenceLink) {
  return z.strictObject({
    action: z.literal('review'),
    resume: receiptId.optional().describe('Use the most recent repair.id to replace only flagged assessments. Omit for a complete review.'),
    assessments: z.array(z.strictObject({
      id: objective, verdict: z.enum(['supported', 'refuted', 'inconclusive', 'blocked']),
      reuse: z.enum(['basis', 'check']).optional().describe('Only with resume. Omit the listed side to retain and recheck it. For one sample use reuse=basis, inconclusive and a limitation without check.'),
      papers: z.array(paperFinding).min(1).max(8).optional()
        .describe('Literature only. Use instead of basis/check to compare original papers against the same claim.'),
      claim: note, basis: link.optional(), check: link.optional(), limitation: note.optional(), change: note.optional(),
    })).min(1).max(8),
    deliveries: z.array(z.strictObject({
      write: receiptId, read: receiptId,
      objectives: z.array(objective).min(1).max(8).optional()
        .describe('For a separate report, list the plan IDs it covers. Omit for the whole study.'),
    })).max(12).optional(),
  })
}

export const review = reviewSchema(evidenceLink)
// Only the invocation boundary can pass a mistyped ID to targeted feedback.
// Provider schemas, successful reviews and all history replay stay strict.
export const reviewInvocation = reviewSchema(evidenceLink.extend({ id: z.string().max(128) }))

type History = ReturnType<typeof collectStudyReceipts>
type Review = z.infer<typeof review>
type Side = 'basis' | 'check'
export type ReviewLink = Side | `papers[${number}]`

// Rebuild dependencies from the current turn. They can withhold a report,
// never certify a verdict or turn a stale file into a successful readback.
export type ReviewHistory = {
  accepted: { input: Review, started: number, readBack: number }[]
  corrections: { objective: string, computed: number, corrected: number }[]
}
type Report = { text: string, written: number, first: number, objectives?: string[], changes: Set<string> }
export function bindReportScope(report: Report | undefined, scope: string[] | undefined, required: string[]) {
  if (!scope) return true
  if (!report || new Set(scope).size !== scope.length || scope.some(id => !required.includes(id))) return false
  const prior = report.objectives
  if (prior && (prior.length !== scope.length || scope.some(id => !prior.includes(id)))) return false
  report.objectives = scope
  return true
}

export function outdatedReports(reports: Map<string, Report>) {
  const ids = new Set<string>()
  for (const [id, report] of reports) {
    if (report.objectives ? report.objectives.some(goal => report.changes.has(goal)) : report.changes.size) ids.add(id)
  }
  return ids
}

export function reviewFiles(
  history: History, start: number, sources: StudySources, previous: ReviewHistory, stale: (id: string) => boolean,
) {
  const checked = new Map<string, string>()
  const reports = new Map<string, Report>()
  let objectives: string[] = []
  if (history.truncated) return { checked, reports, objectives }
  const writes = new Map(history.receipts.filter(row => row.kind === 'write' && row.started > start)
    .map(row => [row.id, row]))
  for (const read of history.receipts) {
    const write = read.writtenBy && writes.get(read.writtenBy)
    if (!write || !verifiedReadBack(write, read) || sources.get(read.id)?.superseded) continue
    checked.set(read.id, write.id)
    if (write.document && !reports.has(write.id)) {
      reports.set(write.id, { text: read.text, written: write.started, first: read.index, changes: new Set() })
    }
  }
  for (const { input, started, readBack } of previous.accepted) {
    objectives = affectedGoals(input.assessments, stale)
    if (!readBack) continue
    for (const [id, report] of reports) {
      if (report.first >= started) continue
      const delivery = input.deliveries?.find(item => item.write === id && checked.get(item.read) === id)
      if (input.deliveries && !delivery) continue
      // Legacy reviews cover every goal. A new declaration cannot remove
      // a dependency from a report that has not itself been replaced.
      report.objectives ??= delivery?.objectives ?? input.assessments.map(row => row.id)
      for (const goal of objectives) report.changes.add(goal)
    }
  }
  // The source may have changed before the first review. A document
  // prepared between the score and that correction still needs a check.
  for (const report of reports.values()) {
    for (const change of previous.corrections) {
      if (change.computed < report.written && change.corrected >= report.written) report.changes.add(change.objective)
    }
  }
  return { checked, reports, objectives }
}
type RepairIssue = { objective?: string, code?: string, link?: ReviewLink }
type Prior = { input: Review, id: string, index: number, replace: string[], reuse?: { id: string, link: Side }[] }

function key(scope: string, input: Review) {
  return fingerprint(['review', scope, input]).slice(0, 24)
}

// Reconstruct only the originals that were visible when the failed
// review started. Later edits must be checked by the new assessment,
// without granting a previously unavailable ticket on replay.
function excerptLinks(history: History, input: Review, issues: RepairIssue[], before: number) {
  const candidates = input.assessments.filter(row => retainableExcerpt(row, issues))
  if (!candidates.length) return []
  const plan = history.checkpoints.find(entry => entry.index < before && verifiedStudyPlan(entry))
  if (!plan || (plan.input as { purpose?: string }).purpose !== 'literature') return []
  const sources = studySources(history.receipts.filter(row => row.index < before))
  return candidates.flatMap(({ id, basis }) => {
    const source = basis && sources.get(basis.id)
    if (!basis || !source || source.started <= plan.index || !locatePaperQuote(basis, sources)) return []
    return [{ id, link: 'basis' as const }]
  })
}

// This is a convenience for preparing a new request, never authorization
// for a verdict. All assessments and delivery receipts are checked again.
export function reviewRepair(
  history: History, input: Review, issues: RepairIssue[], allowReuse = true, before = Infinity,
) {
  if (history.truncated || !history.turnScope || issues.some(issue => !issue.objective)) return
  const flagged = new Set(issues.map(issue => issue.objective))
  const ids = input.assessments.map(row => row.id)
  const keep = ids.filter(id => !flagged.has(id))
  // Offer only the unaffected paper link opposite a failed link in this
  // same comparison. No claims, excerpts or source identifiers are copied
  // into the response, and no evidence is restored implicitly.
  const paperLinks = allowReuse ? input.assessments.flatMap(row => {
    const bad = new Set(issues.filter(issue => issue.objective === row.id && issue.link).map(issue => issue.link))
    if (row.papers || bad.size !== 1 || !(bad.has('basis') || bad.has('check'))) return []
    const link: Side = bad.has('check') ? 'basis' : 'check'
    return row[link]?.paper && row[link]?.quote ? [{ id: row.id, link }] : []
  }) : []
  // Preserve the exact shape and instructions of all previously issued tickets.
  const measurements = !allowReuse || paperLinks.length ? [] : input.assessments
    .filter(row => retainableMeasurement(row, issues))
    .map(row => ({ id: row.id, link: 'basis' as const }))
  const reuse = paperLinks.length ? paperLinks : measurements.length ? measurements
    : allowReuse ? excerptLinks(history, input, issues, before) : []
  if (!flagged.size || (!keep.length && !reuse.length)) return
  return {
    id: key(history.turnScope, input), keep, replace: ids.filter(id => flagged.has(id)),
    ...(reuse.length && { reuse }),
    next: 'Send one short review with resume set to this id and complete replacements for the flagged assessments only. Leave deliveries out. Every row will be rechecked.' +
      (paperLinks.length ? ' To retain a listed paper link, set reuse on that replacement to the listed side and omit that side. Correct or remove the bad link.'
        : measurements.length ? ' For a listed measurement, set reuse to basis with verdict inconclusive and a limitation. Omit basis and check. An observation is not independent confirmation.'
        : reuse.length ? ' For each listed excerpt from one paper, use just id, verdict=inconclusive, claim, limitation and reuse=basis. Omit basis and check. Preserve contrary evidence and identify the missing independent test.' : ''),
  }
}

function combine(input: Review, prior: Prior | undefined, before: number): Review | undefined {
  if (!input.resume) return input.assessments.some(row => row.reuse) ? undefined : input
  if (!prior || prior.index >= before || prior.id !== input.resume || input.deliveries !== undefined) return
  const updates = new Map<string, Review['assessments'][number]>()
  for (const { reuse, ...row } of input.assessments) {
    if (updates.has(row.id) || !prior.replace.includes(row.id)) return
    if (reuse) {
      if (row.papers || row[reuse] || !prior.reuse?.some(item => item.id === row.id && item.link === reuse)) return
      const previous = prior.input.assessments.find(item => item.id === row.id)?.[reuse]
      if (!previous) return
      if (!(previous.paper && previous.quote) && (reuse !== 'basis' || !qualifiedMeasurement(row))) return
      row[reuse] = previous
    }
    updates.set(row.id, row)
  }
  if (updates.size !== prior.replace.length) return
  return { ...prior.input, resume: undefined, assessments: prior.input.assessments.map(row => updates.get(row.id) ?? row) }
}

export function fullReview(history: History, input: Review, before = Infinity) {
  if (!input.resume) return combine(input, undefined, before)
  if (history.truncated || !history.available || !history.turnScope) return
  if (before === Infinity && history.reviewPending !== undefined && history.pendingRepair !== fingerprint(input.resume)) return
  // An unsuccessful attempt consumes earlier repairs even though it cannot
  // supply a checkpoint. Later failures must not rewrite historical reviews.
  const failed = history.reviewFailures?.findLast(started => started < before) ?? -1
  let prior: Prior | undefined
  for (const entry of history.checkpoints) {
    if (entry.started <= failed || entry.index >= before || (entry.input as { action?: string }).action !== 'review') continue
    const parsed = review.safeParse(entry.input)
    const complete = parsed.success && combine(parsed.data, prior, entry.started)
    prior = undefined
    const receipt = entry.result as { action?: string, status?: string, issues?: RepairIssue[], repair?: unknown }
    if (!complete || receipt.action !== 'review' || receipt.status !== 'revise' || !receipt.repair ||
        !Array.isArray(receipt.issues) || receipt.issues.some(issue => !issue || typeof issue.objective !== 'string' ||
          (issue.link !== undefined && issue.link !== 'basis' && issue.link !== 'check' &&
            (typeof issue.link !== 'string' || !/^papers\[[0-7]\]$/.test(issue.link))))) continue
    // Older receipts issued whole-row tickets only. They never authorize
    // link reuse, even if the same review would now offer it.
    const expected = reviewRepair(history, complete, receipt.issues, Object.hasOwn(receipt.repair, 'reuse'), entry.started)
    if (!expected || fingerprint(receipt.repair) !== fingerprint(expected)) continue
    prior = { input: complete, ...expected, index: entry.index }
  }
  return combine(input, prior, before)
}
