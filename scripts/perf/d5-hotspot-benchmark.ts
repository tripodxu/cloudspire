import { performance } from 'node:perf_hooks'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  readBoundedHistoryPage,
  readOversizedHistoryRecordChunk,
  summarizeOversizedHistoryRecord,
} from '../../src/server/services/boundedSessionHistory.js'
import {
  createTranscriptReducerSession,
  reduceTranscriptWithLocators,
} from '../../src/server/services/localIndex/transcriptReducer.js'

const fixturePath = resolve('artifacts/perf/fixtures/history-10000.jsonl')

function buildSynthetic32MiB(): Buffer {
  const line = `${JSON.stringify({
    type: 'assistant',
    uuid: 'u-bench-0001',
    timestamp: '2026-04-01T12:00:00.000Z',
    message: {
      id: 'msg-bench-0001',
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [{ type: 'text', text: 'x'.repeat(800) }],
      usage: { input_tokens: 120, output_tokens: 45 },
    },
  })}\n`
  const lineBuf = Buffer.from(line, 'utf8')
  const repeats = Math.ceil((32 * 1024 * 1024) / lineBuf.length)
  return Buffer.concat(Array.from({ length: repeats }, () => lineBuf))
}

function benchNativeLineScan(buf: Buffer) {
  // Warmup
  let count = 0
  let pos = 0
  while ((pos = buf.indexOf(10, pos)) !== -1) {
    count++
    pos++
  }

  const forwardRuns: number[] = []
  for (let r = 0; r < 7; r++) {
    const t0 = performance.now()
    let c = 0
    let p = 0
    while ((p = buf.indexOf(10, p)) !== -1) {
      c++
      p++
    }
    forwardRuns.push(performance.now() - t0)
    if (c !== count) throw new Error('line count mismatch')
  }

  const reverseRuns: number[] = []
  for (let r = 0; r < 7; r++) {
    const t0 = performance.now()
    let c = 0
    let p = buf.length - 1
    while (p >= 0) {
      const idx = buf.lastIndexOf(10, p)
      if (idx === -1) break
      c++
      p = idx - 1
    }
    reverseRuns.push(performance.now() - t0)
    if (c !== count) throw new Error('reverse line count mismatch')
  }

  const median = (arr: number[]) => [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)]!
  const fwdMs = median(forwardRuns)
  const revMs = median(reverseRuns)
  const gib = buf.length / (1024 ** 3)
  return {
    bytes: buf.length,
    lines: count,
    forwardMedianMs: Number(fwdMs.toFixed(3)),
    forwardGiBps: Number((gib / (fwdMs / 1000)).toFixed(2)),
    reverseMedianMs: Number(revMs.toFixed(3)),
    reverseGiBps: Number((gib / (revMs / 1000)).toFixed(2)),
  }
}

function benchTranscriptReducer(raw: string) {
  const lines = raw.split('\n').filter((l) => l.trim().length > 0)
  let offset = 0
  const chunks = lines.map((line) => {
    const byteLength = Buffer.byteLength(line, 'utf8') + 1
    const chunk = {
      text: line,
      byteStart: offset,
      byteLength,
      completeLine: true,
    }
    offset += byteLength
    return chunk
  })
  const baseOptions = { isSubagent: false }

  const BATCH = 256
  // Compare two calling patterns of the same checkout, not two builds.
  const batchedLocators = []
  const sessionLocators = []
  const t0 = performance.now()
  let legacyProjection = undefined as ReturnType<typeof reduceTranscriptWithLocators>['projection'] | undefined
  for (let i = 0; i < chunks.length; i += BATCH) {
    const result = reduceTranscriptWithLocators(
      chunks.slice(i, i + BATCH),
      legacyProjection,
      baseOptions,
    )
    legacyProjection = result.projection
    batchedLocators.push(...result.locators)
  }
  const legacyMs = performance.now() - t0

  // D3 stateful createTranscriptReducerSession (mutates in-place, materializes once)
  const t1 = performance.now()
  const session = createTranscriptReducerSession(undefined, baseOptions)
  for (let i = 0; i < chunks.length; i += BATCH) {
    sessionLocators.push(...session.push(chunks.slice(i, i + BATCH), baseOptions))
  }
  const statefulProjection = session.finish()
  const statefulMs = performance.now() - t1

  const identical = JSON.stringify(legacyProjection) === JSON.stringify(statefulProjection)
    && JSON.stringify(batchedLocators) === JSON.stringify(sessionLocators)
  if (!identical) {
    throw new Error('D3 stateful reducer diverged from legacy reducer')
  }

  return {
    lines: chunks.length,
    locators: sessionLocators.length,
    batchSize: BATCH,
    legacyBatchedMs: Number(legacyMs.toFixed(2)),
    statefulSessionMs: Number(statefulMs.toFixed(2)),
    speedupRatio: Number((legacyMs / Math.max(0.01, statefulMs)).toFixed(2)),
    bitIdentical: identical,
  }
}

export async function verifyOversizedReadback(path: string, expected: string) {
  const start = performance.now()
  const page = await readBoundedHistoryPage(path, {
    budget: { bytes: 256 * 1024 }, limit: 50, captureOversized: true,
  })
  if (page.oversized?.length !== 1 || page.entries.length !== 0) {
    throw new Error('Expected exactly one oversized record')
  }
  const summary = await summarizeOversizedHistoryRecord(path, page.oversized[0]!)
  const inspectMs = performance.now() - start
  if (summary.toolUseId !== 'tu-1' || !expected.startsWith(summary.headPreview) || !expected.endsWith(summary.tailPreview)) {
    throw new Error('Unexpected oversized tool result or preview')
  }
  const expectedBytes = Buffer.byteLength(expected)
  const digest = createHash('sha256')
  const readStart = performance.now()
  let cursor = summary.initialCursor
  let bytes = 0
  let chunks = 0
  do {
    const part = await readOversizedHistoryRecordChunk(path, {
      byteStart: summary.byteStart, byteEnd: summary.byteEnd, cursor,
    })
    if (part.offset !== bytes || !part.chunkBytes || part.chunkBytes !== Buffer.byteLength(part.chunk)
      || part.hasMore !== Boolean(part.nextCursor) || bytes + part.chunkBytes > expectedBytes) {
      throw new Error('Oversized chunk bounds or cursor mismatch')
    }
    digest.update(part.chunk)
    bytes += part.chunkBytes
    chunks++
    cursor = part.nextCursor ?? undefined
  } while (cursor)
  const sha256 = digest.digest('hex')
  if (bytes !== expectedBytes || sha256 !== createHash('sha256').update(expected).digest('hex')) {
    throw new Error('Oversized payload digest mismatch')
  }
  return {
    oversized10MiBInspectMs: Number(inspectMs.toFixed(2)),
    oversizedReadbackMs: Number((performance.now() - readStart).toFixed(2)),
    oversizedRecordsDetected: page.oversized.length,
    readback: { bytes, chunks, sha256 },
  }
}

export async function benchBoundedHistory(pathToFile: string) {
  const options = { budget: { bytes: 256 * 1024 }, limit: 120 }
  const tCold0 = performance.now()
  const page1 = await readBoundedHistoryPage(pathToFile, options)
  const coldMs = performance.now() - tCold0

  const warmRuns: number[] = []
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now()
    const page = await readBoundedHistoryPage(pathToFile, options)
    warmRuns.push(performance.now() - t0)
    if (!page.entries.length || page.entries.length > options.limit || page.entries.length !== page1.entries.length) {
      throw new Error('Unexpected bounded history page size')
    }
  }
  warmRuns.sort((a, b) => a - b)

  // Oversized 10 MiB JSONL single-record inspection (pure-integer inspectRecord)
  const tmpDir = mkdtempSync(join(tmpdir(), 'd5-oversized-'))
  try {
    const bigPath = join(tmpDir, 'oversized.jsonl')
    const suffix = '\n"末尾"\\'
    const hugePayload = 'A'.repeat(10 * 1024 * 1024 - Buffer.byteLength(suffix)) + suffix
    writeFileSync(
      bigPath,
      `${JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: hugePayload }] } })}\n`,
    )
    return {
      fixtureEntriesReturned: page1.entries.length,
      firstTailPageMs: Number(coldMs.toFixed(2)),
      warmTailPageMedianMs: Number(warmRuns[2]!.toFixed(2)),
      ...await verifyOversizedReadback(bigPath, hugePayload),
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

export async function runHotspotBenchmark() {
  const scan = benchNativeLineScan(buildSynthetic32MiB())
  const rawFixture = readFileSync(fixturePath, 'utf8')
  const fixtureSha256 = createHash('sha256').update(rawFixture).digest('hex')
  const fixture = JSON.parse(readFileSync(fixturePath + '.manifest.json', 'utf8'))
  if (fixture.sha256 !== fixtureSha256 || fixture.records !== 10000) throw new Error('Invalid 10k fixture identity')
  const reducer = benchTranscriptReducer(rawFixture)
  if (reducer.lines !== fixture.records) throw new Error('Unexpected fixture record count')
  const history = await benchBoundedHistory(fixturePath)
  return {
    schemaVersion: 2,
    timestamp: new Date().toISOString(),
    runtime: 'bun ' + Bun.version,
    platform: process.platform + '-' + process.arch,
    fixtureSha256,
    scope: 'Same-checkout TypeScript microbenchmark. No Rust or cross-process comparison.',
    benchmarks: { nativeLineScan32MiB: scan, transcriptReducer10k: reducer, boundedHistory: history },
  }
}

if (import.meta.main) console.log(JSON.stringify(await runHotspotBenchmark(), null, 2))
