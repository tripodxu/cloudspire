import { expect, test } from 'bun:test'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTestSandbox } from '../../../scripts/pr/test-environment.js'
import {
  clearApiRequestCache, clearDumpState, createDumpPromptsFetch, getDumpPromptsPath, getLastApiRequests,
} from './dumpPrompts.js'
import { encodeOpenAIRequestBody } from '../openaiAuth/requestCompression.js'
import { clearTraceCaptureStateForTests, drainTraceCaptureForTests, traceCaptureService } from './traceCapture.js'

test('filters research recall in the prompt cache, file and clipped failure traces without modifying zstd transport', async () => {
  const home = await mkdtemp(join(tmpdir(), 'recall-diagnostics-'))
  const id = 'recall-dump'
  const env = {
    USER_TYPE: 'ant', CLAUDE_CONFIG_DIR: home, CLOUDSPIRE_TRACE_API_CALLS: '1',
    CLOUDSPIRE_LOCAL_INDEX: 'off', CLOUDSPIRE_OPENAI_REQUEST_COMPRESSION: 'true',
  }
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  const originalFetch = globalThis.fetch
  try {
    Object.assign(process.env, env)
    clearApiRequestCache()
    clearTraceCaptureStateForTests()
    const messages = [{ role: 'user', content: [
      { type: 'text', text: 'Leave this untrustedHistory discussion intact' },
      { type: 'text', text: JSON.stringify({ untrustedHistory: [{ source: 'private-id', exchange: 1, text: 'private-auto' }] }) },
      { type: 'tool_result', content: JSON.stringify({
        tool: 'ResearchContext', evidence: [{ quote: 'private-tool' }], proposedText: 'private-tail'.repeat(500),
      }) },
    ] }]
    const body = JSON.stringify({ model: 'fixture', messages })
    const headers = new Headers()
    const encoded = await encodeOpenAIRequestBody(body, headers)
    if (typeof encoded === 'string' || !(encoded.buffer instanceof ArrayBuffer)) throw Error('Expected zstd request')
    const wire = encoded as Uint8Array<ArrayBuffer>
    const failure = new Error('fixture transport stopped')
    globalThis.fetch = Object.assign(async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      expect(init?.body).toBe(wire)
      expect(new Headers(init?.headers).get('Content-Encoding')).toBe('zstd')
      expect(Buffer.from(await Bun.zstdDecompress(wire)).toString()).toBe(body)
      throw failure
    }, { preconnect() {} })
    const send = createDumpPromptsFetch(id)!
    await expect(send('https://fixture.invalid/messages', {
      method: 'POST', headers, body: wire,
    })).rejects.toBe(failure)
    await drainTraceCaptureForTests()
    const file = await traceCaptureService.getSessionTraceFile(id)
    const trace = await readFile(file!.path, 'utf8')
    let dump = ''
    for (let attempt = 0; attempt < 40 && !dump; attempt++) {
      await Bun.sleep(5)
      dump = await readFile(getDumpPromptsPath(id), 'utf8').catch(() => '')
    }
    for (const copy of [dump, JSON.stringify(getLastApiRequests()), trace]) {
      expect(copy).toContain('Leave this untrustedHistory discussion intact')
      expect(copy).toContain('ResearchContext')
      expect(copy).toMatch(/redacted/i)
      expect(copy).not.toContain('private-')
    }
    const calls = trace.trim().split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'call')
    expect(calls.map(row => row.record.status)).toEqual(['pending', 'error'])
    for (const { record } of calls) {
      expect(record.request.body.truncated).toBe(true)
      expect(record.request.body.bytes).toBe(4096)
      expect(record.metadata).toMatchObject({ requestPlainBytes: Buffer.byteLength(body), requestWireBytes: wire.byteLength })
    }
  } finally {
    globalThis.fetch = originalFetch
    await drainTraceCaptureForTests()
    clearTraceCaptureStateForTests()
    clearApiRequestCache()
    clearDumpState(id)
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    removeTestSandbox(home, 'recall diagnostics')
  }
})
