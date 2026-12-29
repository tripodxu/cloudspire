import { digest, type StudySource } from './studySessionTools'

// Join the completed CLI blocks to the isolated tool log without retaining
// source text, tool arguments or generated code in the evaluation report.
type FileCall = { tool: string, failed?: boolean }
type Receipt = { tool: string, digest: string, status: string, result?: Record<string, unknown> }

export function createReadbackTrace() {
  let sequence = 0
  const started = new Map<FileCall, number>()
  const completed: { call: FileCall, start: number, end: number, digest: string }[] = []
  function start(call: FileCall) {
    if (call.tool === 'mcp__study__read' || call.tool === 'mcp__study__write') started.set(call, ++sequence)
  }
  function finish(call: FileCall, content: unknown) {
    const start = started.get(call)
    started.delete(call)
    if (!start || call.failed !== false) return
    const body = Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' ? content[0].text : content
    if (typeof body !== 'string') return
    completed.push({ call, start, end: ++sequence, digest: digest(body) })
  }

  function verified(file: StudySource, tools: Receipt[]) {
    const { name, bytes, text, sha256 } = file
    const readAs = 'output/' + name
    const characters = text.length
    const expected = digest(JSON.stringify({ kind: 'output', name, readAs, bytes, characters, sha256, executed: false }))
    const written = tools.findIndex(row => row.tool === 'write' && row.status === 'ok' && row.digest === expected)
    const ack = completed.find(item => item.call.tool === 'mcp__study__write' && !item.call.failed && item.digest === expected)
    if (written < 0 || !ack || !characters || digest(text) !== sha256 || Buffer.byteLength(text) !== bytes) return false

    // A write and a read requested together do not prove the model saw the
    // write receipt. A prefix, a final page or a read of a namesake input
    // cannot stand in for the entire output either.
    let position = 0
    for (const row of tools.slice(written + 1)) {
      if (row.status !== 'ok' || row.tool !== 'read' || row.result?.offset !== position) continue
      const length = row.result.length
      if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 || length > 12_000 ||
          position + length > characters) continue
      const next = position + length
      const body = { kind: 'output', name: readAs, bytes, characters, sha256, offset: position, length,
        next: next === characters ? null : next, executed: false }
      if (Object.entries(body).some(([key, value]) => row.result?.[key] !== value)) continue
      const hash = digest(JSON.stringify({ ...body, outputText: text.slice(position, next) }))
      if (hash !== row.digest || !completed.some(item => item.start > ack.end && item.call.tool === 'mcp__study__read' &&
          !item.call.failed && item.digest === hash)) continue
      position = next
      if (position === characters) return true
    }
    return false
  }
  return { start, finish, verified }
}
