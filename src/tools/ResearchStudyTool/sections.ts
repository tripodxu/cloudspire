import { isAbsolute, resolve } from 'node:path'
import { z } from 'zod/v4'
import { fingerprint } from '../../services/research/context/history.js'
import { advanceDraft, reviseDraft, type Draft } from './drafts.js'
import { dependencyKey, type collectStudyReceipts } from './receipts.js'
import { receiptId, studySources, type StudySources } from './sources.js'

type History = ReturnType<typeof collectStudyReceipts>

export const section = z.strictObject({
  action: z.literal('stage'),
  file_path: z.string().max(4096).refine(path => isAbsolute(path) && !/[\0\r\n]/u.test(path))
    .describe('Absolute path for the eventual Write. Keep it identical across parts.'),
  text: z.string().min(1).max(8192).optional().describe('One complete small section, at most 8192 UTF-8 bytes. Include separators.'),
  after: receiptId.optional().describe('Previous stage id for this path. Omit for the first part.'),
  source: receiptId.optional(),
  edits: z.array(z.strictObject({
    old_string: z.string().min(1).max(8192), new_string: z.string().max(8192),
  })).min(1).max(12).optional().describe('First stage only. Instead of text, use a complete native Read receipt as source and exact non-overlapping replacements in that original. Different output path.'),
}).refine(input => input.text !== undefined
  ? input.source === undefined && input.edits === undefined
  : !!input.source && !!input.edits && input.after === undefined,
  'Provide text with optional after, or source and edits alone.')

type Section = z.infer<typeof section>

function acknowledgment(draft: Draft) {
  return { action: 'stage', status: 'staged', id: draft.id, parts: draft.parts, bytes: draft.bytes, saved: false,
    next: 'Append a small part in a separate stage call using after with this id. When complete, submit Write with only file_path and study_draft set to the latest id. Read it back after successful creation. Do not print the id.' }
}

type Stored = Draft & { index: number }

function alreadyWritten(history: History, path: string) {
  const artifact = fingerprint(['file', path])
  return history.receipts.some(item => item.kind === 'write' && item.state !== 'failed' && item.artifact === artifact)
}

// Never read a file here. Only the visible, complete Read snapshot from
// this turn may seed a new draft. If its version becomes stale before
// submission, reconstruction must no longer authorize that draft id.
function revise(input: Section, scope: string, sources: StudySources, before: number) {
  if (!input.source || !input.edits) return
  const source = sources.get(input.source)
  if (!source || source.index >= before || source.tool !== 'Read' || source.kind !== 'read' ||
      !source.complete || source.state !== 'ok' || source.superseded || !source.fileKey ||
      source.fileKey === dependencyKey(resolve(input.file_path))) return
  return reviseDraft(scope, input.file_path, source.text, input.edits)
}

// Replay only completed request/result pairs since a verified main-turn plan.
// No global storage, filesystem operations or recovery of elided text.
export function currentDrafts(history: History, planIndex: number) {
  const drafts = new Map<string, Stored>()
  let sources: StudySources | undefined
  if (!history.available || history.truncated || !history.turnScope) return drafts
  for (const { input, result, started, index } of history.checkpoints) {
    if (started <= planIndex || (result as { status?: string }).status !== 'staged') continue
    const parsed = section.safeParse(input)
    if (!parsed.success) continue
    const { file_path: path, text, after } = parsed.data
    const previous = drafts.get(path)
    if (previous ? previous.index >= started : drafts.size >= 12) continue
    const draft = text !== undefined
      ? advanceDraft(history.turnScope, path, text, after, previous)
      : !previous && revise(parsed.data, history.turnScope, sources ??= studySources(history.receipts), started)
    if (!draft || fingerprint(acknowledgment(draft)) !== fingerprint(result)) continue
    drafts.set(path, { ...draft, index })
  }
  for (const path of drafts.keys()) if (alreadyWritten(history, path)) drafts.delete(path)
  return drafts
}

export function stageSection(input: Section, history: History, planIndex: number) {
  const drafts = currentDrafts(history, planIndex)
  const previous = drafts.get(input.file_path)
  let draft: Draft | undefined
  if (history.available && !history.truncated && history.turnScope && (previous || drafts.size < 12) &&
      !alreadyWritten(history, input.file_path)) {
    if (input.text !== undefined) draft = advanceDraft(history.turnScope, input.file_path, input.text, input.after, previous)
    else if (!previous) draft = revise(input, history.turnScope, studySources(history.receipts), Infinity)
  }
  if (!draft && input.edits) return { action: 'stage', status: 'revise', saved: false,
    next: 'Use a fresh output path and a complete current native Read id. Each old_string must occur exactly once in the original. Keep edits separate and under 8192 UTF-8 bytes total. Nothing was saved.' }
  if (!draft) return { action: 'stage', status: 'revise', saved: false,
    next: 'Choose an unwritten target. Keep the path exact and check the latest id with inspect. Use one separate, nonempty part at a time, at most 8192 UTF-8 bytes per part, 32 parts and 128 KiB per file. A missing history cannot be recovered.' }
  return acknowledgment(draft)
}
