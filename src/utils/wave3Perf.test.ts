import { afterEach, describe, expect, test } from 'bun:test'
import sharp from 'sharp'
import type { StdoutMessage } from '../entrypoints/sdk/controlTypes.js'
import {
  ensureStandaloneProviderProxy,
  stopStandaloneProviderProxyForTests,
} from '../server/proxy/standaloneProviderProxy.js'
import { shouldSampleEvent } from '../services/analytics/eventSampling.js'
import { WebSocketTransport } from '../cli/transports/WebSocketTransport.js'
import { CircularBuffer } from './CircularBuffer.js'
import {
  clearNormalizedImageCacheForTests,
  normalizeImagesForAPI,
} from './imageValidation.js'
import { selectableUserMessagesFilter } from './selectableUserMessagesFilter.js'
import { getDefaultSkillPollingIntervalMs } from './skills/skillChangeDetector.js'
import { getSerializedToolInputSchema } from './toolSchemaCache.js'

describe('Wave 3 CLI slimming and hot-path optimizations', () => {
  const originalEntrypoint = process.env.CLAUDE_CODE_ENTRYPOINT

  afterEach(() => {
    clearNormalizedImageCacheForTests()
    if (originalEntrypoint === undefined) {
      delete process.env.CLAUDE_CODE_ENTRYPOINT
    } else {
      process.env.CLAUDE_CODE_ENTRYPOINT = originalEntrypoint
    }
  })

  test('selectableUserMessagesFilter classifies user messages without loading React/Ink UI', () => {
    expect(
      selectableUserMessagesFilter({
        type: 'user',
        message: { role: 'user', content: 'Refactor the parser' },
      } as never),
    ).toBe(true)

    expect(
      selectableUserMessagesFilter({
        type: 'user',
        isMeta: true,
        message: { role: 'user', content: 'System injected context' },
      } as never),
    ).toBe(false)

    expect(
      selectableUserMessagesFilter({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'ok' }],
        },
      } as never),
    ).toBe(false)

    expect(
      selectableUserMessagesFilter({
        type: 'user',
        message: {
          role: 'user',
          content: '<local-command-stdout>done</local-command-stdout>',
        },
      } as never),
    ).toBe(false)
  })

  test('eventSampling pure leaf returns null when no sampling rule is configured', () => {
    expect(shouldSampleEvent('tengu_unconfigured_wave3_test_event')).toBeNull()
  })

  test('getSerializedToolInputSchema caches by schema object identity while isolating distinct schemas', () => {
    const schemaA = { type: 'object', properties: { path: { type: 'string' } } }
    const schemaB = { type: 'object', properties: { query: { type: 'string' } } }

    const firstA = getSerializedToolInputSchema(schemaA)
    const secondA = getSerializedToolInputSchema(schemaA)
    const firstB = getSerializedToolInputSchema(schemaB)

    expect(secondA).toBe(firstA)
    expect(firstA).toBe(JSON.stringify(schemaA))
    expect(firstB).toBe(JSON.stringify(schemaB))
    expect(firstB).not.toBe(firstA)
  })

  test('normalizeImagesForAPI reuses cached resize output across turns and isolates dimensionLimit keys', async () => {
    clearNormalizedImageCacheForTests()
    const rawPng = await sharp({
      create: { width: 2600, height: 80, channels: 3, background: '#2266aa' },
    })
      .png()
      .toBuffer()
    const imageBlock = {
      type: 'image' as const,
      source: {
        type: 'base64' as const,
        media_type: 'image/png' as const,
        data: rawPng.toString('base64'),
      },
    }

    const turn1 = await normalizeImagesForAPI([
      { message: { content: [imageBlock] } },
    ])
    const turn2 = await normalizeImagesForAPI([
      { message: { content: [imageBlock] } },
    ])

    const block1 = (turn1[0]!.message.content as Array<{ source: { data: string } }>)[0]!
    const block2 = (turn2[0]!.message.content as Array<{ source: { data: string } }>)[0]!
    expect(block2.source.data).toBe(block1.source.data)

    // With >20 images in history, dimensionLimit drops to 2000px — cache key must isolate it.
    const remote = Array.from({ length: 20 }, () => ({
      type: 'image' as const,
      source: { type: 'url' as const, url: 'https://fixture.invalid/a.png' },
    }))
    const manyTurn = await normalizeImagesForAPI([
      { message: { content: [imageBlock, ...remote] } },
    ])
    const manyBlock = (
      manyTurn[0]!.message.content as Array<{ type: string; source?: { data: string } }>
    ).find(b => b.type === 'image')!
    const manyMeta = await sharp(Buffer.from(manyBlock.source!.data, 'base64')).metadata()
    expect(manyMeta.width).toBeLessThanOrEqual(2000)
  })

  test('CircularBuffer.shift preserves FIFO ordering across wraparound', () => {
    const buf = new CircularBuffer<number>(3)
    buf.add(1)
    buf.add(2)
    buf.add(3)
    expect(buf.shift()).toBe(1)
    expect(buf.toArray()).toEqual([2, 3])
    buf.add(4)
    expect(buf.toArray()).toEqual([2, 3, 4])
    expect(buf.getRecent(2)).toEqual([3, 4])
    buf.add(5) // overwrites 2
    expect(buf.toArray()).toEqual([3, 4, 5])
    expect(buf.shift()).toBe(3)
    expect(buf.toArray()).toEqual([4, 5])
    expect(buf.shift()).toBe(4)
    expect(buf.shift()).toBe(5)
    expect(buf.shift()).toBeUndefined()
    expect(buf.length()).toBe(0)
  })

  test('WebSocketTransport enforces maxBufferBytes cap and clears buffer on close', async () => {
    const transport = new WebSocketTransport(
      new URL('ws://127.0.0.1:9999/ws'),
      {},
      'test-session',
      undefined,
      { autoReconnect: false, maxBufferBytes: 400 },
    )
    // Simulate connected state with a no-op socket so writes exercise the byte cap
    const sent: string[] = []
    ;(transport as unknown as { state: string; ws: { send: (d: string) => void; close: () => void } }).state = 'connected'
    ;(transport as unknown as { ws: { send: (d: string) => void; close: () => void; off: () => void } }).ws = {
      send: (d: string) => {
        sent.push(d)
      },
      close: () => {},
      off: () => {},
    }

    for (let i = 0; i < 6; i++) {
      await transport.write({
        type: 'assistant',
        uuid: `u-${i}`,
        payload: 'x'.repeat(120),
      } as unknown as StdoutMessage)
    }

    const internal = transport as unknown as {
      messageBuffer: CircularBuffer<{ uuid: string; bytes: number }>
      messageBufferBytes: number
    }
    expect(sent).toHaveLength(6)
    expect(internal.messageBufferBytes).toBeLessThanOrEqual(400)
    expect(internal.messageBuffer.length()).toBeLessThan(6)
    expect(internal.messageBuffer.length()).toBeGreaterThan(0)
    // Most recent message must still be retained for replay
    const retainedIds = internal.messageBuffer
      .toArray()
      .map(e => e.uuid)
    expect(retainedIds.at(-1)).toBe('u-5')

    transport.close()
    expect(internal.messageBuffer.length()).toBe(0)
    expect(internal.messageBufferBytes).toBe(0)
  })

  test('skillChangeDetector uses 15s polling in desktop headless mode and 2s otherwise', () => {
    delete process.env.CLAUDE_CODE_ENTRYPOINT
    expect(getDefaultSkillPollingIntervalMs()).toBe(2000)

    process.env.CLAUDE_CODE_ENTRYPOINT = 'claude-desktop'
    expect(getDefaultSkillPollingIntervalMs()).toBe(15_000)
  })

  test('standaloneProviderProxy serves /health without eagerly importing proxy handler', async () => {
    const port = ensureStandaloneProviderProxy()
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ status: 'ok' })
    } finally {
      stopStandaloneProviderProxyForTests()
    }
  })
})
