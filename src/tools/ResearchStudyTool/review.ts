import { z } from 'zod/v4'
import { fingerprint } from '../../services/research/context/history.js'
import type { collectStudyReceipts } from './receipts.js'
import { evidenceLink, receiptId } from './sources.js'

export const objective = z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/)
export const note = z.string().trim().min(2).max(600)
export const review = z.strictObject({
  action: z.literal('review'),
  resume: receiptId.optional().describe('Use the most recent repair.id to replace only flagged assessments. Omit for a complete review.'),
  assessments: z.array(z.strictObject({
    id: objective, verdict: z.enum(['supported', 'refuted', 'inconclusive', 'blocked']),
    claim: note, basis: evidenceLink.optional(), check: evidenceLink.optional(), limitation: note.optional(), change: note.optional(),
  })).min(1).max(8),
  deliveries: z.array(z.strictObject({ write: receiptId, read: receiptId })).max(12).optional(),
})
type History = ReturnType<typeof collectStudyReceipts>
type Review = z.infer<typeof review>
type Prior = { input: Review, id: string, index: number, replace: string[] }

function key(scope: string, input: Review) {
  return fingerprint(['review', scope, input]).slice(0, 24)
}

// This is a convenience for preparing a new request, never authorization
// for a verdict. All assessments and delivery receipts are checked again.
export function reviewRepair(history: History, input: Review, issues: { objective?: string }[]) {
  if (history.truncated || !history.turnScope || issues.some(issue => !issue.objective)) return
  const flagged = new Set(issues.map(issue => issue.objective))
  const ids = input.assessments.map(row => row.id)
  const keep = ids.filter(id => !flagged.has(id))
  if (!keep.length || !flagged.size) return
  return {
    id: key(history.turnScope, input), keep, replace: ids.filter(id => flagged.has(id)),
    next: 'Send one short review with resume set to this id and complete replacements for the flagged assessments only. Leave deliveries out. Every row will be rechecked.',
  }
}

function combine(input: Review, prior: Prior | undefined, before: number): Review | undefined {
  if (!input.resume) return input
  if (!prior || prior.index >= before || prior.id !== input.resume || input.deliveries !== undefined) return
  const updates = new Map(input.assessments.map(row => [row.id, row]))
  if (updates.size !== input.assessments.length || input.assessments.some(row => !prior.replace.includes(row.id))) return
  return { ...prior.input, resume: undefined, assessments: prior.input.assessments.map(row => updates.get(row.id) ?? row) }
}

export function fullReview(history: History, input: Review, before = Infinity) {
  if (!input.resume) return input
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
    const receipt = entry.result as { action?: string, status?: string, issues?: { objective?: string }[], repair?: unknown }
    if (!complete || receipt.action !== 'review' || receipt.status !== 'revise' || !receipt.repair ||
        !Array.isArray(receipt.issues) || receipt.issues.some(issue => !issue || typeof issue.objective !== 'string')) continue
    const expected = reviewRepair(history, complete, receipt.issues)
    if (!expected || fingerprint(receipt.repair) !== fingerprint(expected)) continue
    prior = { input: complete, id: expected.id, index: entry.index, replace: expected.replace }
  }
  return combine(input, prior, before)
}
