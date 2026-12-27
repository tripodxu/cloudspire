// bun --no-env-file src/services/research/context/__tests__/toolOutput.bench.ts [--full]
// All fixtures and product imports run in a child with disposable user state.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative, sep } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../../../scripts/pr/test-environment.js'

const width = 4096
const signal = new AbortController().signal

function record(index: number) {
  return ('entry=' + index + ' file=source.ts event=probe ').padEnd(width - 1, '.') + '\n'
}

function quantiles(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b)
  return { n: times.length, p50: sorted[24], p95: sorted[47], max: sorted.at(-1) }
}

async function sample(mib: number, passes: number) {
  const home = process.env.CLOUDSPIRE_TEST_HOME
  assert(home && basename(home).startsWith('context-output-bench-'))
  assert(process.env.CLAUDE_CONFIG_DIR === join(home, '.claude'))
  const { buildLargeToolResultMessage, getToolResultsDir, persistToolResult } = await import('../../../../utils/toolResultStorage.js')
  const { readFileRange } = await import('../../../../utils/fsOperations.js')
  const { createToolOutputReader } = await import('../toolOutput.js')
  const directory = getToolResultsDir()
  assert(relative(home, directory).startsWith('.claude' + sep))
  const sourceId = 'sample' + mib
  const size = mib * 1024 * 1024
  const pages = size / width
  const startTime = performance.now()
  const cpu = process.cpuUsage()
  const rssStart = process.memoryUsage.rss()
  let peakRss = rssStart
  function trackMemory() {
    peakRss = Math.max(peakRss, process.memoryUsage.rss())
  }

  let payload = Array.from({ length: pages }, (_, index) => record(index)).join('')
  const digest = createHash('sha256').update(payload).digest('hex')
  const initial = await persistToolResult(payload, sourceId)
  assert('filepath' in initial)
  const { filepath } = initial
  const diskBefore = await stat(filepath)
  assert.equal(diskBefore.size, size)
  const seedAndWriteMs = performance.now() - startTime
  const repeatStart = performance.now()
  for (let i = 0; i < 10; i++) {
    assert.deepEqual(await persistToolResult(payload, sourceId), initial)
  }
  const repeatWritesMs = performance.now() - repeatStart
  trackMemory()
  payload = ''
  Bun.gc(true)
  const rssReadStart = process.memoryUsage.rss()
  let peakRandomReadRss = rssReadStart

  const notice = buildLargeToolResultMessage(initial)
  const reader = createToolOutputReader({
    directory, scopeId: 'benchmark', visible: id => id === sourceId, notice: () => notice,
  })
  const ranged: number[] = []
  const paged: number[] = []
  let revision: string | undefined
  async function measure(index: number, enhanced: boolean) {
    const offset = index * width
    const start = performance.now()
    if (!enhanced) {
      const page = await readFileRange(filepath, offset, width)
      const elapsed = performance.now() - start
      assert.equal(page?.content, record(index))
      return elapsed
    }
    const page = await reader.page(sourceId, offset, signal, revision)
    const elapsed = performance.now() - start
    assert(page.status === 'ok')
    revision ??= page.ref.revision
    assert.equal(page.quote, record(index))
    assert.equal(page.bytes, width)
    assert.equal(page.totalBytes, size)
    assert.equal(page.nextByteOffset, offset + width === size ? null : offset + width)
    return elapsed
  }
  const firstRangeMs = await measure(0, false)
  const firstPageMs = await measure(0, true)
  for (let i = -10; i < 50; i++) {
    // Revisit the same five positions ten times, including both ends.
    const index = Math.floor((pages - 1) * ((i + 10) % 5) / 4)
    for (const enhanced of i % 2 === 0 ? [true, false] : [false, true]) {
      const elapsed = await measure(index, enhanced)
      if (i >= 0) (enhanced ? paged : ranged).push(elapsed)
    }
    peakRandomReadRss = Math.max(peakRandomReadRss, process.memoryUsage.rss())
  }
  peakRss = Math.max(peakRss, peakRandomReadRss)
  const streamStart = performance.now()
  for (let i = 0; i < 10; i++) {
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(filepath, { highWaterMark: 1024 * 1024 })) {
      hash.update(bytes)
      trackMemory()
    }
    assert.equal(hash.digest('hex'), digest)
  }
  const fullStreamMs = performance.now() - streamStart
  const pageStart = performance.now()
  for (let i = 0; i < passes; i++) {
    const hash = createHash('sha256')
    let offset: number | null = 0
    while (offset !== null) {
      const page = await reader.page(sourceId, offset, signal, revision)
      assert(page.status === 'ok')
      hash.update(page.quote)
      if (offset % (1024 * 1024) === 0) trackMemory()
      offset = page.nextByteOffset
    }
    assert.equal(hash.digest('hex'), digest)
  }
  const fullPageMs = performance.now() - pageStart
  const diskAfter = await stat(filepath)
  assert.equal(diskAfter.size, diskBefore.size)
  assert.equal(diskAfter.mtimeMs, diskBefore.mtimeMs)
  assert.equal((await readdir(directory)).length, 1)
  trackMemory()
  return {
    mib, bun: Bun.version, seedAndWriteMs, repeatWritesMs, firstRangeMs, firstPageMs,
    readFileRangeMs: quantiles(ranged), pageMs: quantiles(paged),
    streamPasses: 10, fullStreamMs, pagePasses: passes, fullPageMs,
    elapsedMs: performance.now() - startTime, cpuUs: process.cpuUsage(cpu),
    rssStart, rssReadStart, peakRandomReadRss, peakRss, rssEnd: process.memoryUsage.rss(),
    diskBytes: diskAfter.size, repeatDiskGrowth: diskAfter.size - diskBefore.size,
  }
}

if (import.meta.main) {
  const mib = Number(process.argv[3])
  if (process.argv[2] === '--child') {
    assert([1, 10, 100].includes(mib))
    console.log(JSON.stringify(await sample(mib, process.argv.includes('--full') ? 10 : 1)))
  } else {
    for (const size of [1, 10, 100]) {
      const home = await mkdtemp(join(tmpdir(), 'context-output-bench-'))
      try {
        const args = [process.execPath, '--no-env-file', import.meta.path, '--child', String(size)]
        if (process.argv.includes('--full')) args.push('--full')
        const child = Bun.spawn(args, {
          env: createSandboxedTestEnvironment(home), stdout: 'inherit', stderr: 'inherit',
        })
        assert.equal(await child.exited, 0)
      } finally {
        removeTestSandbox(home, 'tool-output-benchmark')
      }
    }
  }
}
