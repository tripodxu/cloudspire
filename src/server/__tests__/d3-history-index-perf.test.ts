import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createTranscriptReducerSession,
  reduceTranscriptWithLocators,
} from '../services/localIndex/transcriptReducer.js'
import { captureSourceFingerprint } from '../services/localIndex/sourceFingerprint.js'
import { streamBoundedHistory } from '../services/boundedSessionHistory.js'
import type { TranscriptChunk } from '../services/localIndex/types.js'

describe('D3 history, reducer session, and fingerprint deduplication regressions', () => {
  let tempDir = ''

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
      tempDir = ''
    }
  })

  it('produces bit-for-bit identical TranscriptProjection and locators between streaming reducer session and batch reduceTranscriptWithLocators', () => {
    const chunks: TranscriptChunk[] = []
    let offset = 0
    for (let i = 0; i < 600; i++) {
      const line = `${JSON.stringify({
        type: i % 2 === 0 ? 'user' : 'assistant',
        uuid: `msg-${i}`,
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
        message: i % 2 === 0
          ? { role: 'user', content: `Prompt ${i}` }
          : {
              id: `asst-${i}`,
              role: 'assistant',
              model: i % 4 === 1 ? 'claude-sonnet-5' : 'claude-opus-5-5',
              content: [{ type: 'text', text: `Reply ${i}` }],
              usage: { input_tokens: 10 + i, output_tokens: 5 },
            },
      })}\n`
      const byteLength = Buffer.byteLength(line, 'utf8')
      chunks.push({ text: line, byteStart: offset, byteLength, completeLine: true })
      offset += byteLength
    }

    const singleShot = reduceTranscriptWithLocators(chunks)

    const session = createTranscriptReducerSession()
    const streamedLocators = []
    for (let i = 0; i < chunks.length; i += 64) {
      streamedLocators.push(...session.push(chunks.slice(i, i + 64)))
    }
    const streamedProjection = session.finish()

    expect(streamedProjection).toEqual(singleShot.projection)
    expect(streamedLocators).toEqual(singleShot.locators)
  })

  it('deduplicates identical fingerprint windows for files <= 64 KiB and indexedBytes === size', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'cloudspire-d3-fp-'))
    const smallFile = join(tempDir, 'small.jsonl')
    const content = `${'{"type":"user","uuid":"u1"}\n'.repeat(100)}`
    await writeFile(smallFile, content, 'utf8')
    const bytes = Buffer.byteLength(content, 'utf8')

    const metrics = {
      filesOpened: 0,
      statCalls: 0,
      bytesRead: 0,
      sqlReads: 0,
      sqlWrites: 0,
      directoryEntriesRead: 0,
    }
    const fp = await captureSourceFingerprint({
      path: smallFile,
      indexedBytes: bytes,
      parserVersion: 1,
      metrics,
    })
    expect(fp.firstWindowHash).toBe(fp.lastWindowHash)
    expect(fp.lastWindowHash).toBe(fp.boundaryWindowHash)
    // All 3 windows end at the exact same offset for <=64 KiB file -> read only ONCE!
    expect(metrics.bytesRead).toBe(bytes)
  })

  it('streams lines wholly inside a 64 KiB chunk without losing line order or byte offsets', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'cloudspire-d3-stream-'))
    const filePath = join(tempDir, 'hist.jsonl')
    const lines = Array.from({ length: 120 }, (_, i) => JSON.stringify({ type: 'user', uuid: `u-${i}`, idx: i }))
    await writeFile(filePath, `${lines.join('\n')}\n`, 'utf8')

    const seen: Array<{ uuid: string; byteStart: number }> = []
    const res = await streamBoundedHistory(filePath, (entry, completeLine, byteStart) => {
      expect(completeLine).toBe(true)
      seen.push({ uuid: String(entry.uuid), byteStart })
    })
    expect(res.omittedRecords).toBe(0)
    expect(seen.length).toBe(120)
    expect(seen[0]).toEqual({ uuid: 'u-0', byteStart: 0 })
    expect(seen[119]?.uuid).toBe('u-119')
  })
})
