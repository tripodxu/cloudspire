import { createHash } from 'node:crypto'

/** A candidate text in the current conversation, never an execution or a saved file. */
export type Draft = { id: string, parts: number, bytes: number, content: string }

function identity(scope: string, name: string, parts: number, content: string) {
  return createHash('sha256').update(JSON.stringify([scope, name, parts])).update('\n').update(content).digest('hex').slice(0, 24)
}

// Check continuity against the host's own previous value. The wire carries
// only the preceding id. Permissions and final creation belong to the writer.
export function advanceDraft(
  scope: string, name: string, text: string, after: string | undefined, previous?: Draft,
): Draft | undefined {
  if (!scope || !name.trim() || name.length > 4096 || /[\0\r\n]/.test(name) || !name.isWellFormed() ||
      text.length > 8192 || !text.trim() || text.includes('\0') || !text.isWellFormed() ||
      after !== previous?.id) return
  const size = Buffer.byteLength(text)
  if (size > 8192) return
  if (previous && (!Number.isSafeInteger(previous.parts) || previous.parts < 1 || previous.parts >= 32 ||
      previous.bytes + size > 131072 || previous.bytes !== Buffer.byteLength(previous.content) ||
      previous.id !== identity(scope, name, previous.parts, previous.content))) return
  const content = (previous?.content ?? '') + text
  const parts = (previous?.parts ?? 0) + 1
  return { id: identity(scope, name, parts, content), parts, bytes: (previous?.bytes ?? 0) + size, content }
}
