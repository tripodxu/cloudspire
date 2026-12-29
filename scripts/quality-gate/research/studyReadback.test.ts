import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTestSandbox } from '../../pr/test-environment'
import { createStudyTools, digest } from './studySessionTools'
import { createReadbackTrace } from './studyReadback'

test('readback needs every saved byte, consistent tool digests and a write acknowledgment before the request', () => {
  const root = mkdtempSync(join(tmpdir(), 'study-readback-'))
  try {
    const tools = createStudyTools([], root)
    const text = '\uFEFF' + 'x'.repeat(11_998) + '🌨️' + 'rain'
    const file = { name: 'note.md', text, bytes: Buffer.byteLength(text), sha256: digest(text) }
    const write = tools.write(file.name, text)
    const first = tools.read(write.readAs, 0)
    const last = tools.read(write.readAs, first.next!)
    expect(first.next).toBe(11_999)
    const rows = [write, first, last].map((result, index) => ({
      tool: index === 0 ? 'write' : 'read', status: 'ok', digest: digest(JSON.stringify(result)),
      result: Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'outputText')),
    }))
    const capture = (early = false, failed = false, unrelated = false) => {
      const trace = createReadbackTrace()
      const writer = { tool: 'mcp__study__write', failed: false }
      const reader = { tool: unrelated ? 'mcp__other__read' : 'mcp__study__read', failed }
      const tail = { tool: 'mcp__study__read', failed: false }
      trace.start(writer)
      if (early) trace.start(reader)
      trace.finish(writer, JSON.stringify(write))
      if (!early) trace.start(reader)
      trace.finish(reader, [{ type: 'text', text: JSON.stringify(first) }])
      trace.start(tail)
      trace.finish(tail, JSON.stringify(last))
      return trace
    }
    const trace = capture()
    expect(trace.verified(file, rows)).toBe(true)
    expect(trace.verified(file, rows.slice(0, 2))).toBe(false)
    expect(trace.verified(file, [rows[0]!, rows[2]!])).toBe(false)
    expect(trace.verified(file, [rows[0]!, rows[1]!, { ...rows[2]!, digest: digest('changed') }])).toBe(false)
    expect(trace.verified({ ...file, text: text.slice(1) }, rows)).toBe(false)
    expect(capture(true).verified(file, rows)).toBe(false)
    expect(capture(false, true).verified(file, rows)).toBe(false)
    expect(capture(false, false, true).verified(file, rows)).toBe(false)
  } finally {
    removeTestSandbox(root, 'study-readback')
  }
})
