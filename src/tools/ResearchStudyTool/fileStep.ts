import { createHash } from 'node:crypto'
import type { collectStudyReceipts, StudyReceipt } from './receipts.js'

type History = ReturnType<typeof collectStudyReceipts>
type Page = {
  name?: string, kind?: string, sha256?: string, readAs?: string, saved?: boolean,
  offset?: number, next?: number | null, outputText?: string, executed?: boolean,
}
type Pending = {
  writer: string, readAs: string, hash: string, index: number,
  offset: number, digest: ReturnType<typeof createHash>,
}

// A connector can acknowledge output in multiple pages. Use that only to
// schedule another read, never as scientific evidence or proof of execution.
function page(row: StudyReceipt): Page | undefined {
  if (row.state !== 'ok' || row.kind !== 'other' || !row.tool.startsWith('mcp__')) return
  try {
    const value = JSON.parse(row.text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* unrelated connector result */ }
}

function readBack(pending: Pending, row: StudyReceipt, data: Page) {
  if (row.tool !== pending.writer.slice(0, -5) + 'read' || row.started <= pending.index ||
      data.kind !== 'output' || data.name !== pending.readAs || data.sha256 !== pending.hash ||
      data.executed !== false || typeof data.outputText !== 'string' || !data.outputText) return false
  if (data.offset === 0) {
    pending.offset = 0
    pending.digest = createHash('sha256')
  }
  if (data.offset !== pending.offset) return false
  const end = data.offset + data.outputText.length
  if (data.next !== null && data.next !== end) return false
  pending.digest.update(data.outputText)
  pending.index = row.index
  pending.offset = end
  return data.next === null && pending.digest.copy().digest('hex') === pending.hash
}

function artifactStatus(receipts: StudyReceipt[], plan: number, writers: Set<string>, staged: number) {
  const native = new Map<string, number>()
  const pending = new Map<string, Pending>()
  let written = -1, draft = staged, failed = -1
  for (const row of receipts) {
    if (row.started <= plan) continue
    if (row.kind === 'write' && row.artifact) {
      if (row.state !== 'ok') { failed = row.index; continue }
      native.set(row.artifact, row.index)
      written = row.index
    } else if (row.kind === 'read' && row.artifact && row.complete && row.state === 'ok' &&
        row.started > (native.get(row.artifact) ?? Infinity)) {
      native.delete(row.artifact)
    } else if (writers.has(row.tool)) {
      const output = page(row)
      if (row.state !== 'ok') failed = row.index
      if (output?.kind === 'draft' && output.saved === false) draft = row.index
      if (output?.kind !== 'output' || output.executed !== false || typeof output.readAs !== 'string' ||
          !output.readAs || typeof output.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(output.sha256)) continue
      pending.set(JSON.stringify([row.tool, output.readAs]), {
        writer: row.tool, readAs: output.readAs, hash: output.sha256, index: row.index,
        offset: 0, digest: createHash('sha256'),
      })
      written = row.index
    } else if (pending.size && row.tool.endsWith('__read')) {
      const data = page(row)
      if (!data) continue
      const key = JSON.stringify([row.tool.slice(0, -4) + 'write', data.name])
      const output = pending.get(key)
      if (output && readBack(output, row, data)) pending.delete(key)
    }
  }
  if (failed > Math.max(written, draft)) return 'failed'
  if (draft > written) return 'draft'
  if (native.size || pending.size) return 'read'
  return written > plan ? 'checked' : 'needed'
}

// The model marks a file goal when planning a user-requested deliverable.
// This only affects reminders. It cannot select a path or authorize any I/O.
export function fileStep(history: History, tools: readonly { name: string }[], remaining?: number) {
  if (remaining === 1 || history.truncated || !history.available) return
  const plan = history.checkpoints.find(item => (item.result as { status?: string }).status === 'planned')
  const goal = (plan?.input as { deliverable?: unknown } | undefined)?.deliverable
  if (!plan || (goal !== 'program' && goal !== 'document' && goal !== 'data' && goal !== 'figure')) return
  const { verifiedStudyPlan } = require('./publications.js') as typeof import('./publications.js')
  if (!verifiedStudyPlan(plan)) return
  const names = new Set(tools.map(tool => tool.name))
  const writers = new Set([...names].filter(name => name.startsWith('mcp__') && name.endsWith('__write') &&
    names.has(name.slice(0, -5) + 'read')))
  if (!writers.size && !(names.has('Write') && names.has('Read'))) return
  const staged = history.checkpoints.findLast(item => {
    const result = item.result as { action?: string, status?: string, saved?: boolean }
    return item.started > plan.index && result.action === 'stage' && result.status === 'staged' && result.saved === false
  })
  const status = artifactStatus(history.receipts, plan.index, writers, staged?.index ?? -1)
  if (status === 'checked') return
  if (status === 'failed') return 'A file operation did not succeed. Do not repeat a denied operation. Disclose any missing deliverable.'
  if (status === 'read') return 'Read back the saved artifact through the last page now. A saved program is unexecuted until run. Never count your output as independent evidence.'
  if (status === 'draft') return 'The draft is unsaved. Complete or commit it using the same writer before reading it back. Report any missing parts.'
  const item = goal === 'program' ? 'smallest runnable program' : 'smallest useful file'
  return (remaining && remaining <= 5 ? 'Stop expanding the analysis. ' : '') +
    'If the user requested a file and writing is permitted, save the ' + item +
    ' as soon as its inputs are clear. Prefer one short write, then a separate readback. Reserve time for review and the final answer.'
}
