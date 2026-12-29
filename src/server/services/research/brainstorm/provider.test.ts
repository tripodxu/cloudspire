import { expect, setSystemTime, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SavedProviderSchema } from '../../../types/provider.js'
import { bindProject } from './project.js'
import { bindModel } from './provider.js'

const saved = SavedProviderSchema.parse({
  id: 'demo', presetId: 'custom', name: 'Only loopback', apiKey: 'fictional',
  baseUrl: 'http://127.0.0.1:1', models: { main: 'demo', opus: '', sonnet: '', haiku: '' },
})
const request = { stage: 'propose' as const, system: 'Policy', content: '合成文本 📚', maxOutputTokens: 2048 }

test('research transport rejects malformed and private failures without exposing response details', async () => {
  const prepared = await bindModel(saved, 'demo', () => true)!.prepare(request)
  const network = spyOn(globalThis, 'fetch')
  try {
    for (const failure of [
      () => new Response('private-response', { status: 401 }),
      () => new Response('{"private-response":'),
      () => Response.json({ content: [{ type: 'text', text: ['private-response'] }] }),
      () => new Response('private-response'.repeat(40_000)),
      () => { throw new TypeError('private-endpoint') },
    ]) {
      network.mockImplementation(Object.assign(async () => failure(), { preconnect() {} }))
      const error = await prepared!.send(new AbortController().signal).then(() => null, cause => cause)
      expect(error?.message).toBe('Model unavailable')
      expect(error?.cause).toBeUndefined()
      expect(JSON.stringify(error)).not.toContain('private')
    }
  } finally { network.mockRestore() }
})

test('research transport honors HTTP dates without surfacing upstream metadata', async () => {
  const prepared = await bindModel(saved, 'demo', () => true)!.prepare(request)
  const now = Date.parse('2026-01-01T00:00:00Z')
  const network = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, {
    status: 503, headers: { 'Retry-After': new Date(now + 3000).toUTCString() },
  }))
  try {
    setSystemTime(now)
    await expect(prepared!.send(new AbortController().signal)).rejects.toMatchObject({
      message: 'Model unavailable', delayMs: 3000,
    })
  } finally {
    setSystemTime()
    network.mockRestore()
  }
})

for (const format of ['anthropic', 'openai_chat', 'openai_responses'] as const) {
  test('metered ' + format + ' sends the reserved body once, counts caches and obeys the saved output limit', async () => {
    const wire: string[] = []
    let path = ''
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
      wire.push(await req.text())
      path = new URL(req.url).pathname
      const text = '<think>ignored</think> {"candidates":[]}'
      // At the default effort a reasoning endpoint can spend the entire
      // output allocation before producing any user-visible JSON.
      if (format === 'anthropic' && JSON.parse(wire.at(-1)!).thinking?.type !== 'disabled') {
        return Response.json({
          stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: 'not an answer' }],
          usage: { input_tokens: 23, output_tokens: 900 },
        })
      }
      if (format === 'anthropic') return Response.json({
        content: [{ type: 'text', text }],
        usage: { input_tokens: 13, cache_read_input_tokens: 8, cache_creation_input_tokens: 2, output_tokens: 11 },
      })
      if (format === 'openai_chat') return Response.json({
        choices: [{ message: { content: text } }],
        usage: { prompt_tokens: 23, completion_tokens: 11, prompt_tokens_details: { cached_tokens: 7 }, total_tokens: 34 },
      })
      return Response.json({
        output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
        usage: { input_tokens: 23, output_tokens: 11, input_tokens_details: { cached_tokens: 7 }, total_tokens: 34 },
      })
    } })
    try {
      let current = true
      const model = bindModel({
        ...saved, apiFormat: format, baseUrl: 'http://127.0.0.1:' + server.port,
        requestCompatibility: { maxOutputTokens: 900, outputTokenLimit: 1024 },
      }, 'demo', () => current)!
      const prepared = await model.prepare(request)
      expect(prepared?.outputLimit).toBe(900)
      expect(wire).toHaveLength(0)
      const result = await prepared!.send(new AbortController().signal)
      expect(result).toEqual({ text: '{"candidates":[]}', usage: { inputTokens: 23, outputTokens: 11 } })
      expect(wire).toEqual([prepared!.body])
      expect(path).toBe('/v1/' + (format === 'anthropic' ? 'messages' : format === 'openai_chat' ? 'chat/completions' : 'responses'))
      expect(prepared!.body).toContain(request.content)
      expect(prepared!.body).toContain('Policy')
      expect(JSON.parse(prepared!.body).tools).toBeUndefined()
      expect(prepared!.body).not.toContain('fictional')
      current = false
      expect(await model.prepare(request)).toBeNull()
      await expect(prepared!.send(new AbortController().signal)).rejects.toThrow()
      expect(wire.length).toBe(1)
    } finally { server.stop(true) }
  })
}

test('no redirects, no invisible retries, no unbounded output and no non-loopback plaintext endpoint', async () => {
  let calls = 0
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
    calls++
    return Response.redirect(new URL('/other', req.url), 307)
  } })
  try {
    const model = bindModel({ ...saved, baseUrl: 'http://127.0.0.1:' + server.port }, 'demo', () => true)!
    const prepared = await model.prepare(request)
    await expect(prepared!.send(new AbortController().signal)).rejects.toThrow()
    expect(calls).toBe(1)
    expect(bindModel({ ...saved, baseUrl: 'http://invalid.example' }, 'demo', () => true)).toBeUndefined()
    expect(bindModel({ ...saved, requestCompatibility: { outputTokenField: 'omit' } }, 'demo', () => true)).toBeUndefined()
  } finally { server.stop(true) }
})

test('project binding rejects switch, deletion and detached worktree reassignment even on the same session file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brainstorm-session-'))
  const other = mkdtempSync(join(tmpdir(), 'brainstorm-other-'))
  try {
    const filePath = join(dir, 'test.jsonl')
    writeFileSync(filePath, '{}\n')
    let workDir = dir
    let modelId = 'one'
    const bound = await bindProject(async () => ({
      filePath, projectDir: 'fixture', workDir, transcriptMessageCount: 0, customTitle: null,
    }), () => '', () => ({ modelId }))
    expect(await bound.renew!()).toBeTrue()
    modelId = 'other'
    expect(bound.current()).toBeFalse()
    modelId = 'one'
    workDir = other
    expect(await bound.renew!()).toBeFalse()
    rmSync(filePath)
    expect(bound.current()).toBeFalse()
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})
