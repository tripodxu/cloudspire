import { isAbsolute } from 'node:path'
import { z } from 'zod/v4'
import { fingerprint } from '../../services/research/context/history.js'
import { advanceDraft, type Draft } from './drafts.js'
import type { collectStudyReceipts } from './receipts.js'
import { receiptId } from './sources.js'

type History = ReturnType<typeof collectStudyReceipts>

export const section = z.strictObject({
  action: z.literal('stage'),
  file_path: z.string().max(4096).refine(path => isAbsolute(path) && !/[\0\r\n]/u.test(path))
    .describe('Absolute path for the eventual Write. Keep it identical across parts.'),
  text: z.string().min(1).max(8192).describe('One complete small section, at most 8192 UTF-8 bytes. Include separators.'),
  after: receiptId.optional().describe('Previous stage id for this path. Omit for the first part.'),
})

function acknowledgment(draft: Draft) {
  return { action: 'stage', status: 'staged', id: draft.id, parts: draft.parts, bytes: draft.bytes, saved: false,
    next: 'Append a small part in a separate stage call using after with this id. When complete, submit Write with only file_path and study_draft set to the latest id. Read it back after successful creation. Do not print the id.' }
}

type Stored = Draft & { index: number }

function alreadyWritten(history: History, path: string) {
  const artifact = fingerprint(['file', path])
  return history.receipts.some(item => item.kind === 'write' && item.state !== 'failed' && item.artifact === artifact)
}

// Replay only completed request/result pairs since a verified main-turn plan.
// No global storage, filesystem operations or recovery of elided text.
export function currentDrafts(history: History, planIndex: number) {
  const drafts = new Map<string, Stored>()
  if (!history.available || history.truncated || !history.draftScope) return drafts
  for (const { input, result, started, index } of history.checkpoints) {
    if (started <= planIndex || (result as { status?: string }).status !== 'staged') continue
    const parsed = section.safeParse(input)
    if (!parsed.success) continue
    const { file_path: path, text, after } = parsed.data
    const previous = drafts.get(path)
    if (previous ? previous.index >= started : drafts.size >= 12) continue
    const draft = advanceDraft(history.draftScope, path, text, after, previous)
    if (!draft || fingerprint(acknowledgment(draft)) !== fingerprint(result)) continue
    drafts.set(path, { ...draft, index })
  }
  for (const path of drafts.keys()) if (alreadyWritten(history, path)) drafts.delete(path)
  return drafts
}

export function stageSection(input: z.infer<typeof section>, history: History, planIndex: number) {
  const drafts = currentDrafts(history, planIndex)
  const previous = drafts.get(input.file_path)
  const draft = history.available && !history.truncated && history.draftScope && (previous || drafts.size < 12) &&
    !alreadyWritten(history, input.file_path)
    ? advanceDraft(history.draftScope, input.file_path, input.text, input.after, previous) : undefined
  if (!draft) return { action: 'stage', status: 'revise', saved: false,
    next: 'Choose an unwritten target. Keep the path exact and check the latest id with inspect. Use one separate, nonempty part at a time, at most 8192 UTF-8 bytes per part, 32 parts and 128 KiB per file. A missing history cannot be recovered.' }
  return acknowledgment(draft)
}
