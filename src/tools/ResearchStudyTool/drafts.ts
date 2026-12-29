import { createHash } from 'node:crypto'

/** A candidate text in the current conversation, never an execution or a saved file. */
export type Draft = { id: string, parts: number, bytes: number, content: string }

const maxPartBytes = 8192
const maxDraftBytes = 128 * 1024

function identity(scope: string, name: string, parts: number, content: string) {
  return createHash('sha256').update(JSON.stringify([scope, name, parts])).update('\n').update(content).digest('hex').slice(0, 24)
}

function validTarget(scope: string, name: string) {
  return !!scope && name.length <= 4096 && !!name.trim() && !/[\0\r\n]/.test(name) && name.isWellFormed()
}

function textBytes(text: string, limit: number) {
  if (text.length > limit || text.includes('\0') || !text.isWellFormed()) return
  const bytes = Buffer.byteLength(text)
  return bytes <= limit ? bytes : undefined
}

// Check continuity against the host's own previous value. The wire carries
// only the preceding id. Permissions and final creation belong to the writer.
export function advanceDraft(
  scope: string, name: string, text: string, after: string | undefined, previous?: Draft,
): Draft | undefined {
  if (!validTarget(scope, name) || after !== previous?.id) return
  const size = textBytes(text, maxPartBytes)
  if (!size || !text.trim()) return
  if (previous && (!Number.isSafeInteger(previous.parts) || previous.parts < 1 || previous.parts >= 32 ||
      previous.bytes + size > maxDraftBytes || previous.bytes !== Buffer.byteLength(previous.content) ||
      previous.id !== identity(scope, name, previous.parts, previous.content))) return
  const content = (previous?.content ?? '') + text
  const parts = (previous?.parts ?? 0) + 1
  return { id: identity(scope, name, parts, content), parts, bytes: (previous?.bytes ?? 0) + size, content }
}

// Match all edits against the same original. Inserted text is literal and
// never participates in subsequent searches.
export function reviseDraft(
  scope: string, name: string, source: string, edits: readonly { old_string: string, new_string: string }[],
): Draft | undefined {
  if (!validTarget(scope, name) || edits.length < 1 || edits.length > 12 ||
      !textBytes(source, maxDraftBytes) || !source.trim()) return
  let remaining = maxPartBytes
  const spans: { start: number, end: number, text: string }[] = []
  for (const { old_string: old, new_string: text } of edits) {
    const removed = textBytes(old, remaining)
    if (!removed || !old.trim() || old === text) return
    const added = textBytes(text, remaining - removed)
    if (added === undefined) return
    remaining -= removed + added
    const start = source.indexOf(old)
    if (start < 0 || source.indexOf(old, start + 1) !== -1) return
    spans.push({ start, end: start + old.length, text })
  }
  let cursor = 0
  const pieces: string[] = []
  for (const { start, end, text } of spans.sort((a, b) => a.start - b.start)) {
    if (start < cursor) return
    pieces.push(source.slice(cursor, start), text)
    cursor = end
  }
  pieces.push(source.slice(cursor))
  const content = pieces.join('')
  const bytes = textBytes(content, maxDraftBytes)
  if (!bytes || !content.trim() || content === source) return
  return { id: identity(scope, name, 1, content), parts: 1, bytes, content }
}
