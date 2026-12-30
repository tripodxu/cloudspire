import { z } from 'zod/v4'
import { fingerprint } from '../../services/research/context/history.js'
import type { collectStudyReceipts } from './receipts.js'
import { evidenceLink, paperFinding, receiptId } from './sources.js'

export const objective = z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/)
export const note = z.string().trim().min(2).max(600)
function reviewSchema(link: typeof evidenceLink) {
  return z.strictObject({
    action: z.literal('review'),
    resume: receiptId.optional().describe('Use the most recent repair.id to replace only flagged assessments. Omit for a complete review.'),
    assessments: z.array(z.strictObject({
      id: objective, verdict: z.enum(['supported', 'refuted', 'inconclusive', 'blocked']),
      reuse: z.enum(['basis', 'check']).optional().describe('Only with resume. Keep the listed original paper link for this objective and omit that field. It will be rechecked.'),
      papers: z.array(paperFinding).min(1).max(8).optional()
        .describe('Literature only. Use instead of basis/check to compare original papers against the same claim.'),
      claim: note, basis: link.optional(), check: link.optional(), limitation: note.optional(), change: note.optional(),
    })).min(1).max(8),
    deliveries: z.array(z.strictObject({ write: receiptId, read: receiptId })).max(12).optional(),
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
type Prior = { input: Review, id: string, index: number, replace: string[], reuse?: { id: string, link: Side }[] }

function key(scope: string, input: Review) {
  return fingerprint(['review', scope, input]).slice(0, 24)
}

// This is a convenience for preparing a new request, never authorization
// for a verdict. All assessments and delivery receipts are checked again.
export function reviewRepair(
  history: History, input: Review, issues: { objective?: string, link?: ReviewLink }[], allowReuse = true,
) {
  if (history.truncated || !history.turnScope || issues.some(issue => !issue.objective)) return
  const flagged = new Set(issues.map(issue => issue.objective))
  const ids = input.assessments.map(row => row.id)
  const keep = ids.filter(id => !flagged.has(id))
  // Offer only the unaffected paper link opposite a failed link in this
  // same comparison. No claims, excerpts or source identifiers are copied
  // into the response, and no evidence is restored implicitly.
  const reuse = allowReuse ? input.assessments.flatMap(row => {
    const bad = new Set(issues.filter(issue => issue.objective === row.id && issue.link).map(issue => issue.link))
    if (row.papers || bad.size !== 1 || !(bad.has('basis') || bad.has('check'))) return []
    const link: Side = bad.has('check') ? 'basis' : 'check'
    return row[link]?.paper && row[link]?.quote ? [{ id: row.id, link }] : []
  }) : []
  if (!flagged.size || (!keep.length && !reuse.length)) return
  return {
    id: key(history.turnScope, input), keep, replace: ids.filter(id => flagged.has(id)),
    ...(reuse.length && { reuse }),
    next: 'Send one short review with resume set to this id and complete replacements for the flagged assessments only. Leave deliveries out. Every row will be rechecked.' +
      (reuse.length ? ' To retain a listed paper link, set reuse on that replacement to the listed side and omit that side. Correct or remove the bad link.' : ''),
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
      if (!previous?.paper || !previous.quote) return
      row[reuse] = previous
    }
    updates.set(row.id, row)
  }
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
    const receipt = entry.result as { action?: string, status?: string, issues?: { objective?: string, link?: ReviewLink }[], repair?: unknown }
    if (!complete || receipt.action !== 'review' || receipt.status !== 'revise' || !receipt.repair ||
        !Array.isArray(receipt.issues) || receipt.issues.some(issue => !issue || typeof issue.objective !== 'string' ||
          (issue.link !== undefined && issue.link !== 'basis' && issue.link !== 'check' &&
            (typeof issue.link !== 'string' || !/^papers\[[0-7]\]$/.test(issue.link))))) continue
    // Older receipts issued whole-row tickets only. They never authorize
    // link reuse, even if the same review would now offer it.
    const expected = reviewRepair(history, complete, receipt.issues, Object.hasOwn(receipt.repair, 'reuse'))
    if (!expected || fingerprint(receipt.repair) !== fingerprint(expected)) continue
    prior = { input: complete, ...expected, index: entry.index }
  }
  return combine(input, prior, before)
}
