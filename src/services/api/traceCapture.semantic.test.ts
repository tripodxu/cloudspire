import { describe, expect, test } from 'bun:test'
import {
  createTraceRequestSemantic, createTraceBodySnapshot, createTraceRequestSnapshot,
  TRACE_CAPTURE_NODE_LIMIT, TRACE_CAPTURE_CHAR_LIMIT, TRACE_CAPTURE_DEPTH_LIMIT,
} from './traceCapture.js'

describe('createTraceRequestSemantic', () => {
  test('omits research recall from both proxy copies without changing request accounting or ordinary text', () => {
    const ordinary = 'Explain untrustedHistory and ResearchContext. {"evidence":[{"quote":"a public quote"}]}'
    const history = JSON.stringify({ untrustedHistory: [{ source: 'private-origin', exchange: 1, text: 'private-auto "} 中文' }] })
    const tool = JSON.stringify({ tool: 'ResearchContext', evidence: [{ quote: 'private-tool \\ "} ]' }], proposedText: 'private-tail' })
    const body = {
      anthropic: { messages: [{ role: 'user', content: [
        { type: 'text', text: ordinary },
        { type: 'text', text: history },
        { type: 'tool_result', tool_use_id: 'ctx', content: tool },
      ] }] },
      upstream: { input: [{ content: ordinary + history + tool + ' still public' }], token: 'mock-credential' },
    }
    const original = JSON.stringify(body)
    const measured = JSON.stringify({ ...body, upstream: { ...body.upstream, token: '[redacted]' } }, null, 2)
    const snapshot = createTraceRequestSnapshot(body)
    expect(snapshot.bytes).toBe(Buffer.byteLength(measured))
    expect(snapshot.truncated).toBe(false)
    expect(snapshot.captureOmitted).toBeUndefined()
    const preview = JSON.parse(snapshot.preview)
    const semantic = createTraceRequestSemantic(JSON.stringify(body), 'proxy')!.request
    expect(semantic).toEqual(preview.anthropic)
    const blocks = preview.anthropic.messages[0].content
    expect(blocks[0].text).toBe(ordinary)
    expect(JSON.parse(blocks[1].text)).toEqual({ untrustedHistory: '[REDACTED]' })
    expect(JSON.parse(blocks[2].content)).toEqual({ tool: 'ResearchContext', evidence: '[REDACTED]' })
    for (const copy of [preview.anthropic, preview.upstream, semantic]) {
      const text = JSON.stringify(copy)
      expect(text).not.toContain('private-')
      expect(text).toContain('untrustedHistory')
      expect(text).toContain('ResearchContext')
      expect(text).toMatch(/redacted/i)
      expect(text).toContain('a public quote')
    }
    expect(preview.upstream.input[0].content).toStartWith(ordinary)
    expect(preview.upstream.input[0].content).toEndWith(' still public')
    expect(JSON.stringify(body)).toBe(original)
  })

  test('cuts a preview inside a recalled passage without releasing a prefix or shrinking its measured size', () => {
    const history = JSON.stringify({ untrustedHistory: [{ source: 'fixture', exchange: 1, text: 'private-prefix'.repeat(100) }] })
    const body = { input: [{ content: JSON.stringify(history) }] }
    const snapshot = createTraceRequestSnapshot(body, { maxPreviewChars: 300 })
    expect(snapshot.bytes).toBe(Buffer.byteLength(JSON.stringify(body, null, 2)))
    expect(snapshot.truncated).toBe(true)
    expect(snapshot.preview).not.toContain('private-prefix')
    expect(snapshot.preview).toContain('untrustedHistory')
    expect(snapshot.preview).toMatch(/redacted/i)
    expect(JSON.stringify(createTraceRequestSemantic(body, 'anthropic'))).not.toContain('private-prefix')
    const oversized = { messages: [{ content: history + 'x'.repeat(TRACE_CAPTURE_CHAR_LIMIT) }] }
    expect(createTraceRequestSnapshot(oversized)).toEqual(createTraceBodySnapshot(oversized, { compactRequestImages: true }))
    expect(createTraceRequestSnapshot(oversized).captureOmitted).toBe('string-budget')
  })

  test('keeps proxy request structure while replacing Computer Use image data with metadata', () => {
    const imageData = 'AQID'.repeat(4)
    const semantic = createTraceRequestSemantic({
      anthropic: {
        model: 'deepseek-v4-flash-vision-exp',
        system: [{ type: 'text', text: 'You are Claude Code.' }],
        messages: [{
          role: 'user',
          content: [{
            type: 'tool_result',
            tool_use_id: 'computer_1',
            content: [{
              type: 'image',
              source: { type: 'base64', media_type: 'image/jpeg', data: imageData },
            }],
          }],
        }],
      },
      upstream: { messages: [{ role: 'tool', content: `data:image/jpeg;base64,${imageData}` }] },
    }, 'proxy')

    expect(semantic).toMatchObject({
      version: 1,
      request: {
        model: 'deepseek-v4-flash-vision-exp',
        system: [{ type: 'text', text: 'You are Claude Code.' }],
        messages: [{
          content: [{
            type: 'tool_result',
            tool_use_id: 'computer_1',
            content: [{
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/jpeg',
                bytes: 12,
                sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
              },
            }],
          }],
        }],
      },
    })
    expect(JSON.stringify(semantic)).not.toContain(imageData)
    expect(JSON.stringify(semantic)).not.toContain('upstream')
  })

  test('keeps the proxy envelope when its upstream request repeats a screenshot', () => {
    const data = 'AQID'.repeat(TRACE_CAPTURE_CHAR_LIMIT / 4 + 1)
    const dataUrl = `data:image/png;base64,${data}`
    const anthropic = { messages: [{ role: 'user', content: 'Read the screenshot.' }], tools: [{ name: 'Read' }] }
    const body = {
      anthropic,
      upstream: {
        messages: [
          { role: 'user', content: [{ type: 'image_url', image_url: { url: dataUrl, detail: 'high' } }] },
          { role: 'user', content: [{ image: { format: 'png', source: { bytes: data } } }] },
        ],
        input: [{ role: 'user', content: [{ type: 'input_image', image_url: dataUrl }] }],
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data } }] }],
        token: 'fixture-token',
      },
    }
    const snapshot = createTraceBodySnapshot(body, { compactRequestImages: true })
    const omittedUrl = `[image/png data omitted (${data.length} encoded characters)]`

    expect(snapshot.truncated).toBe(true)
    expect(snapshot.captureOmitted).toBeUndefined()
    expect(JSON.parse(snapshot.preview)).toEqual({
      anthropic,
      upstream: {
        messages: [
          { role: 'user', content: [{ type: 'image_url', image_url: { url: omittedUrl, detail: 'high' } }] },
          { role: 'user', content: [{ image: { format: 'png', source: { encodedChars: data.length } } }] },
        ],
        input: [{ role: 'user', content: [{ type: 'input_image', image_url: omittedUrl }] }],
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', encodedChars: data.length } }] }],
        token: '[redacted]',
      },
    })
    expect(createTraceRequestSemantic(body, 'proxy')?.request).toEqual(anthropic)
    expect(body.upstream.messages[0]!.content[0]!.image_url.url).toBe(dataUrl)
  })
})


test('capture budgets omit oversized trees without evaluating getters or array elements', () => {
  let visited = 0
  const hugeMessages = new Proxy(new Array(TRACE_CAPTURE_NODE_LIMIT + 1), {
    getOwnPropertyDescriptor(target, key) {
      visited += 1
      return Reflect.getOwnPropertyDescriptor(target, key)
    },
  })
  const body = { model: 'unchanged', messages: hugeMessages }
  const semantic = createTraceRequestSemantic(body, 'anthropic')
  expect(semantic?.request).toMatchObject({ traceCaptureOmitted: { reason: 'node-budget' } })
  expect(visited).toBe(0)
  expect(body.messages).toBe(hugeMessages)
  let getterCalls = 0
  const metadata = { get expensive() { getterCalls += 1; return 'unreachable' } }
  expect(createTraceBodySnapshot(metadata).captureOmitted).toBe('accessor')
  expect(getterCalls).toBe(0)
  let toJsonCalls = 0
  const withSerializer = { toJSON() { toJsonCalls += 1; return 'unreachable' } }
  expect(createTraceBodySnapshot(withSerializer).captureOmitted).toBe('unsupported-value')
  expect(toJsonCalls).toBe(0)
  const wide = createTraceBodySnapshot({ text: 'x'.repeat(TRACE_CAPTURE_CHAR_LIMIT + 1) })
  expect(wide.captureOmitted).toBe('string-budget')
  expect(wide.truncated).toBe(true)
  expect(wide.preview.length).toBeLessThan(1024)
  let nested: unknown = { value: 'end' }
  for (let i = 0; i < TRACE_CAPTURE_DEPTH_LIMIT + 2; i++) nested = { nested }
  expect(createTraceBodySnapshot(nested).captureOmitted).toBe('depth-budget')
})

test('the request image path does not run getters or exempt other oversized data', () => {
  let getterCalls = 0
  const image = { type: 'image', source: {
    type: 'base64',
    get data() { getterCalls += 1; return 'unreachable' },
  } }
  expect(createTraceBodySnapshot({ messages: [{ content: [image] }] }, { compactRequestImages: true }).captureOmitted).toBe('accessor')
  expect(getterCalls).toBe(0)

  const data = 'x'.repeat(TRACE_CAPTURE_CHAR_LIMIT + 1)
  const toolInput = { type: 'tool_use', name: 'Write', input: { data } }
  expect(createTraceRequestSemantic({ messages: [{ content: [toolInput] }] }, 'anthropic')?.request)
    .toMatchObject({ traceCaptureOmitted: { reason: 'string-budget' } })
})

test('preserves Gemini token-count fields while still redacting credential token keys', () => {
  const snapshot = createTraceBodySnapshot({
    usageMetadata: {
      promptTokenCount: 1200,
      candidatesTokenCount: 340,
      thoughtsTokenCount: 95,
      cachedContentTokenCount: 800,
      totalTokenCount: 1635,
    },
    token: 'secret-bearer-token',
    access_token: 'secret-access-token',
    continuationToken: 'opaque-continuation-token',
  })
  expect(JSON.parse(snapshot.preview)).toEqual({
    usageMetadata: {
      promptTokenCount: 1200,
      candidatesTokenCount: 340,
      thoughtsTokenCount: 95,
      cachedContentTokenCount: 800,
      totalTokenCount: 1635,
    },
    token: '[redacted]',
    access_token: '[redacted]',
    continuationToken: '[redacted]',
  })
})
