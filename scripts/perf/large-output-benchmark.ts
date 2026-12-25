/**
 * S4 large-output benchmark (plan §4 S4): exercises the history HTTP API with
 * 1, 10 and 50 MiB tool results and records bounded-response, digest, image
 * reference, cross-session isolation and cancel/retry evidence.
 *
 * Run: bun run scripts/perf/large-output-benchmark.ts --label candidate --out <dir>
 */
import { benchmarkServerCommand, measureBuild } from './packaged-build'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { cpus } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createQualityGateSandbox } from '../quality-gate/sandbox.js'
import { sanitizePath } from '../../src/utils/sessionStoragePortable.js'
import { startProcessTreeSampler, summarizeTreeSamples, type TreeSample } from './process-tree-sampler.js'

const SESSION_A = '00000000-0000-4000-8000-000000000004'
const SESSION_B = '00000000-0000-4000-8000-000000000005'
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const SIZES: Array<{ name: string; mib: number; toolUseId: string; multiBlock?: boolean }> = [
  { name: '1MiB', mib: 1, toolUseId: 's4-tool-1m' },
  { name: '10MiB', mib: 10, toolUseId: 's4-tool-10m' },
  { name: '9MiB-multiblock', mib: 9, toolUseId: 's4-tool-9m-multi', multiBlock: true },
  { name: '50MiB', mib: 50, toolUseId: 's4-tool-50m' },
]

type Assertion = { ok: boolean; detail: string }
type Timing = { name: string; ms: number; status: number | 'error'; bytes: number; omitted: number; pages: number }

function parseArgs() {
  const args = process.argv.slice(2)
  const value = (flag: string) => {
    const index = args.indexOf(flag)
    return index >= 0 ? args[index + 1] : undefined
  }
  return {
    appExe: value('--app-exe') ? resolve(value('--app-exe')!) : undefined,
    installer: value('--installer'),
    label: value('--label') ?? 'candidate',
    commit: value('--commit') ?? 'uncommitted',
    out: resolve(value('--out') ?? 'artifacts/perf/s4-large-output'),
  }
}

function sha256(text: string | Uint8Array) {
  return createHash('sha256').update(text).digest('hex')
}

function makeBody(mib: number) {
  const targetBytes = mib * 1024 * 1024
  const prefix = `S4_${mib}M_START|`
  const suffix = `|S4_${mib}M_END`
  // Mostly ASCII so byte length matches character length; the 1 MiB record also
  // carries multibyte text and one long line without newlines.
  const pattern = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n'
  let filler = pattern.repeat(Math.ceil(targetBytes / pattern.length)).slice(0, targetBytes - prefix.length - suffix.length)
  if (mib === 1) {
    const cjk = '大输出摘要测试🙂\n'.repeat(512)
    filler = `${cjk}${'x'.repeat(256 * 1024)}\n${filler.slice(cjk.length + 256 * 1024 + 1)}`
  }
  return `${prefix}${filler}${suffix}`
}

function record(line: Record<string, unknown>) {
  return `${JSON.stringify(line)}\n`
}

function writeFixtureLines(workDir: string) {
  const start = Date.parse('2026-01-01T00:00:00.000Z')
  let stamp = start
  const nextStamp = () => new Date(stamp += 1000).toISOString()
  const lines: Buffer[] = []
  const digests: Record<string, { sha256: string; bytes: number; lineBytes: number }> = {}
  lines.push(Buffer.from(record({ type: 'user', uuid: 's4-u-start', timestamp: nextStamp(), message: { role: 'user', content: 'S4 large output start' } })))
  for (const size of SIZES) {
    lines.push(Buffer.from(record({
      type: 'assistant',
      uuid: `s4-a-${size.mib}`,
      timestamp: nextStamp(),
      message: { role: 'assistant', content: [{ type: 'tool_use', id: size.toolUseId, name: 'Bash', input: { command: `emit-${size.mib}mib` } }] },
    })))
    const body = makeBody(size.mib)
    const blocks: Array<Record<string, unknown>> = size.multiBlock
      ? [
          { type: 'text', text: 'A'.repeat(5000) },
          { type: 'text', text: body },
        ]
      : [
          { type: 'text', text: body },
          ...(size.mib === 1 ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: TINY_PNG } }] : []),
        ]
    const expectedStreamed = size.multiBlock ? `${'A'.repeat(5000)}${body}` : body
    const line = record({
      type: 'user',
      uuid: `s4-u-result-${size.name}`,
      timestamp: nextStamp(),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: size.toolUseId, content: blocks }] },
    })
    lines.push(Buffer.from(line))
    digests[size.toolUseId] = { sha256: sha256(expectedStreamed), bytes: Buffer.byteLength(expectedStreamed), lineBytes: Buffer.byteLength(line) }
  }
  lines.push(Buffer.from(record({ type: 'user', uuid: 's4-u-tail', timestamp: nextStamp(), message: { role: 'user', content: 'S4 large output tail' } })))
  return { content: Buffer.concat(lines), digests }
}

async function freePort() {
  return new Promise<number>((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolvePort(port))
    })
  })
}

function collectStrings(value: unknown, out: string[], depth = 0) {
  if (depth > 12 || value === null || value === undefined) return
  if (typeof value === 'string') {
    out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1)
    return
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) collectStrings(item, out, depth + 1)
  }
}

async function getJson(url: string, init?: RequestInit) {
  const response = await fetch(url, init)
  const text = await response.text()
  return { response, text, bytes: Buffer.byteLength(text) }
}

type OversizedSummary = {
  byteStart: number
  byteEnd: number
  lineBytes: number
  uuid?: string
  initialCursor?: string
  toolUseId?: string
  headPreview: string
  tailPreview: string
}

async function walk(base: string, sessionId: string, mode: string, name: string, media?: string): Promise<{
  messages: unknown[]
  timings: Timing[]
  omitted: number
  pageIds: string[][]
  oversizedRecords: OversizedSummary[]
  sourceVersion: string
}> {
  const timings: Timing[] = []
  let cursor: string | null = null
  let pages = 0
  let omitted = 0
  let sourceVersion = ''
  const messages: unknown[] = []
  const pageIds: string[][] = []
  const oversizedByTool = new Map<string, OversizedSummary>()
  while (pages < 40) {
    const query = cursor
      ? new URLSearchParams(mode === 'full' ? { cursor, batch: 'large' } : { cursor, limit: '100' })
      : new URLSearchParams({ mode, limit: '100' })
    if (media) query.set('media', media)
    const started = performance.now()
    const { response, text, bytes } = await getJson(`${base}/api/sessions/${sessionId}/messages?${query}`)
    const ms = performance.now() - started
    const body = JSON.parse(text) as {
      messages?: unknown[]
      page?: {
        nextCursor?: string | null
        omittedOversizedEntries?: number
        sourceVersion?: string
        oversizedRecords?: OversizedSummary[]
      }
    }
    const pageOmitted = body.page?.omittedOversizedEntries ?? 0
    omitted += pageOmitted
    if (body.page?.sourceVersion) sourceVersion = body.page.sourceVersion
    for (const item of body.page?.oversizedRecords ?? []) {
      oversizedByTool.set(JSON.stringify([item.byteStart, item.toolUseId]), item)
    }
    timings.push({ name: `${name}#${pages + 1}`, ms, status: response.status, bytes, omitted: pageOmitted, pages: 1 })
    if (response.status !== 200) break
    const pageMessages = body.messages ?? []
    messages.push(...pageMessages)
    pageIds.push(pageMessages.map(message => {
      const value = message as { id?: unknown; uuid?: unknown }
      return typeof value.id === 'string' ? value.id : typeof value.uuid === 'string' ? value.uuid : ''
    }))
    pages++
    cursor = body.page?.nextCursor ?? null
    if (!cursor) break
  }
  return { messages, timings, omitted, pageIds, oversizedRecords: [...oversizedByTool.values()], sourceVersion }
}

async function main() {
  const options = parseArgs()
  mkdirSync(options.out, { recursive: true })
  const build = options.appExe ? measureBuild(options.appExe, options.commit, options.installer) : undefined
  const startedAt = Date.now()
  const sandbox = createQualityGateSandbox({ label: 'large-output' })
  const workDir = join(sandbox.home, 'workdir')
  mkdirSync(workDir, { recursive: true })
  const projectDir = join(sandbox.configDir, 'projects', sanitizePath(workDir))
  mkdirSync(projectDir, { recursive: true })
  const fixture = writeFixtureLines(workDir)
  const pathA = join(projectDir, `${SESSION_A}.jsonl`)
  const pathB = join(projectDir, `${SESSION_B}.jsonl`)
  writeFileSync(pathA, fixture.content)
  writeFileSync(pathB, record({ type: 'user', uuid: 's4-b-only', timestamp: '2026-01-01T00:05:00.000Z', message: { role: 'user', content: 'SESSION_B_ONLY_SECRET' } }))

  const assertions: Record<string, Assertion> = {}
  const timings: Timing[] = []
  const limitations: string[] = []
  let server: ReturnType<typeof Bun.spawn> | undefined
  let sampler: ReturnType<typeof startProcessTreeSampler> | undefined
  let samples: TreeSample[] = []
  let measurementIssues: string[] = []
  let pageOmitted = 0
  let pageIds: string[][] = []
  let fullOmitted = 0
  let pageBytes = 0
  let fullBytes = 0
  try {
    const port = await freePort()
    const base = `http://127.0.0.1:${port}`
    const logPath = join(sandbox.home, 'server.log')
    server = Bun.spawn(benchmarkServerCommand(port, options.appExe), {
      env: { ...sandbox.env, SERVER_PORT: String(port), CLAUDE_CLI_PATH: resolve('src/server/__tests__/fixtures/mock-sdk-cli.ts') },
      stdout: Bun.file(logPath),
      stderr: Bun.file(logPath),
    })
    const bootDeadline = Date.now() + 60_000
    while (true) {
      try { if ((await fetch(`${base}/health`)).ok) break } catch { /* boot */ }
      if (Date.now() > bootDeadline) throw new Error(`Server did not start; see ${logPath}`)
      await Bun.sleep(200)
    }
    sampler = startProcessTreeSampler({ rootPid: server.pid, intervalMs: 500, maxDurationMs: 180_000 })
    const warmDeadline = Date.now() + 10_000
    while (sampler.current().length === 0 && Date.now() < warmDeadline) await Bun.sleep(100)

    const pageWalk = await walk(base, SESSION_A, 'page', 'messages?mode=page&media=ref', 'ref')
    timings.push(...pageWalk.timings)
    pageOmitted = pageWalk.omitted
    pageIds = pageWalk.pageIds
    pageBytes = pageWalk.timings.reduce((sum, timing) => sum + timing.bytes, 0)
    const pageText = JSON.stringify(pageWalk.messages)
    const pageStrings: string[] = []
    collectStrings(pageWalk.messages, pageStrings)

    assertions['page-mode-bounded'] = {
      // A single semantic record up to 8 MiB may be returned whole on its own
      // page (the 1 MiB record here); the 10/50 MiB records must be omitted.
      ok: pageWalk.timings.every(timing => timing.status === 200) && pageWalk.timings.length < 40 && Math.max(...pageWalk.timings.map(timing => timing.bytes)) < 9 * 1024 * 1024,
      detail: `pages=${pageWalk.timings.length} totalBytes=${pageBytes} maxPageBytes=${Math.max(...pageWalk.timings.map(timing => timing.bytes))} bound=9MiB`,
    }
    assertions['oversized-records-flagged-not-silent'] = {
      ok: pageOmitted >= 2 && !pageText.includes('S4_10M_START|') && !pageText.includes('S4_50M_START|'),
      detail: `sealedOmitted=${pageOmitted} (expected 10MiB+50MiB), full sentinels absent=${!pageText.includes('S4_10M_START|') && !pageText.includes('S4_50M_START|')}`,
    }
    const orderA = pageText.indexOf('S4 large output start')
    const orderZ = pageText.indexOf('S4 large output tail')
    const expectedUuidOrder = ['s4-u-start', 's4-a-1', 's4-u-result-1MiB', 's4-a-10', 's4-a-9', 's4-a-50', 's4-u-tail']
    // The API returns newest cursor pages first; each page is chronological
    // oldest-first. Reassemble history order by walking pages back-to-front.
    const reconstructed = pageWalk.pageIds.slice().reverse().flat()
    const forward = JSON.stringify(reconstructed) === JSON.stringify(expectedUuidOrder)
    assertions['neighbor-messages-preserved-in-order'] = {
      ok: forward && pageWalk.messages.length === expectedUuidOrder.length && new Set(reconstructed).size === reconstructed.length && orderA >= 0 && orderZ >= 0,
      detail: `messages=${pageWalk.messages.length} unique=${new Set(reconstructed).size} reconstructed=${reconstructed.join(',')} pageIds=${JSON.stringify(pageWalk.pageIds)}`,
    }

    const fullWalk = await walk(base, SESSION_A, 'full', 'messages?mode=full')
    timings.push(...fullWalk.timings)
    fullOmitted = fullWalk.omitted
    fullBytes = fullWalk.timings.reduce((sum, timing) => sum + timing.bytes, 0)
    const fullStrings: string[] = []
    collectStrings(fullWalk.messages, fullStrings)
    const body1 = fullStrings.find(value => value.startsWith('S4_1M_START|') && value.endsWith('|S4_1M_END'))
    const expected1 = fixture.digests['s4-tool-1m']!
    const gotDigest = body1 ? sha256(body1) : ''
    assertions['1MiB-full-output-digest'] = {
      ok: Boolean(body1) && gotDigest === expected1.sha256 && Buffer.byteLength(body1!) === expected1.bytes && !body1!.includes('\uFFFD'),
      detail: `expected=${expected1.sha256} actual=${gotDigest} bytes=${body1 ? Buffer.byteLength(body1) : 0} utf8Replacement=${body1?.includes('\uFFFD') ?? true}`,
    }
    assertions['full-mode-bounded-for-oversized'] = {
      ok: fullWalk.timings.every(timing => timing.status === 200) && fullOmitted >= 2 && fullBytes < 16 * 1024 * 1024,
      detail: `pages=${fullWalk.timings.length} totalBytes=${fullBytes} omitted=${fullOmitted}`,
    }

    // Image reference from media=ref projection and cross-session denial.
    const refMatches = [...pageText.matchAll(/\/api\/sessions\/([^/"]+)\/tool-images\/([^/"]+)\/(\d+)/g)]
    const ownRef = refMatches.find(match => decodeURIComponent(match[1]!) === SESSION_A)
    let ownStatus = 0
    let ownContentType = ''
    let ownBytes = 0
    let otherStatus = 0
    if (ownRef) {
      const own = await fetch(`${base}${ownRef[0]}`)
      ownStatus = own.status
      ownContentType = own.headers.get('content-type') ?? ''
      ownBytes = (await own.arrayBuffer()).byteLength
      const otherUrl = `${base}${ownRef[0]!.replace(encodeURIComponent(SESSION_A), encodeURIComponent(SESSION_B))}`
      otherStatus = (await fetch(otherUrl)).status
    }
    assertions['image-ref-served-and-session-isolated'] = {
      ok: Boolean(ownRef) && ownStatus === 200 && ownContentType.startsWith('image/png') && ownBytes === Buffer.from(TINY_PNG, 'base64').byteLength && otherStatus >= 400,
      detail: ownRef ? `ref=${ownRef[0]} own=${ownStatus}/${ownContentType}/${ownBytes}b otherSession=${otherStatus}` : 'no image reference projected in page mode',
    }

    // Cancel mid-flight, then retry and compare digest.
    let abortError = ''
    const controller = new AbortController()
    const aborted = getJson(`${base}/api/sessions/${SESSION_A}/messages?mode=full`, { signal: controller.signal }).catch(error => {
      abortError = String(error)
      return null
    })
    setTimeout(() => controller.abort(), 1)
    await aborted
    const retried = await walk(base, SESSION_A, 'full', 'messages?mode=full(retry)')
    timings.push(...retried.timings)
    const retryStrings: string[] = []
    collectStrings(retried.messages, retryStrings)
    const retryBody1 = retryStrings.find(value => value.startsWith('S4_1M_START|') && value.endsWith('|S4_1M_END'))
    const healthy = (await fetch(`${base}/health`)).ok
    assertions['abort-then-retry-safe'] = {
      ok: Boolean(retryBody1) && sha256(retryBody1!) === expected1.sha256 && healthy && retried.timings.every(timing => timing.status === 200),
      detail: `abortError=${abortError ? 'observed' : 'request-finished-before-abort'} retryDigest=${retryBody1 ? sha256(retryBody1) : 'missing'} health=${healthy}`,
    }

    // Stream 9MiB multi-block, 10MiB and 50MiB oversized records through the bounded detail/expand API when available.
    const oversizedLocators = pageWalk.oversizedRecords.length > 0 ? pageWalk.oversizedRecords : fullWalk.oversizedRecords
    const oversizedTargets = SIZES.filter(size => size.mib >= 9)
    if (oversizedLocators.length >= oversizedTargets.length) {
      let crossSessionRejected = true
      for (const size of oversizedTargets) {
        const locator = oversizedLocators.find(item => item.toolUseId === size.toolUseId)
        if (!locator) {
          assertions[`${size.name}-oversized-detail-digest`] = { ok: false, detail: `locator missing for ${size.toolUseId}` }
          continue
        }
        const previewOk =
          (size.multiBlock ? locator.headPreview.includes('AAAAA') : locator.headPreview.includes(`S4_${size.mib}M_START|`)) &&
          locator.tailPreview.includes(`|S4_${size.mib}M_END`) &&
          !locator.headPreview.includes('\uFFFD') &&
          !locator.tailPreview.includes('\uFFFD')
        const crossRes = await fetch(
          `${base}/api/sessions/${SESSION_B}/messages/oversized?start=${locator.byteStart}&end=${locator.byteEnd}&length=4096`,
        )
        if (crossRes.status < 400) crossSessionRejected = false

        const hasher = createHash('sha256')
        let chunkCursor: string | null = locator.initialCursor ?? null
        let streamedBytes = 0
        let chunks = 0
        let maxChunkBytes = 0
        let sawReplacement = false
        let failedStatus = 0
        const expandStarted = performance.now()
        while (chunks < 120) {
          const qs = chunkCursor
            ? new URLSearchParams({ cursor: chunkCursor, length: String(1024 * 1024) })
            : new URLSearchParams({
                start: String(locator.byteStart),
                end: String(locator.byteEnd),
                offset: '0',
                length: String(1024 * 1024),
                sourceVersion: pageWalk.sourceVersion,
              })
          const { response, text } = await getJson(`${base}/api/sessions/${SESSION_A}/messages/oversized?${qs}`)
          if (response.status !== 200) { failedStatus = response.status; break }
          const body = JSON.parse(text) as { chunk: string; chunkBytes: number; hasMore: boolean; nextCursor: string | null }
          if (body.chunk.includes('\uFFFD')) sawReplacement = true
          hasher.update(body.chunk)
          streamedBytes += body.chunkBytes
          maxChunkBytes = Math.max(maxChunkBytes, body.chunkBytes)
          chunks++
          if (!body.hasMore) break
          chunkCursor = body.nextCursor
          if (!chunkCursor) break
        }
        const expandMs = performance.now() - expandStarted
        timings.push({ name: `oversized-expand-${size.name}`, ms: expandMs, status: failedStatus || 200, bytes: streamedBytes, omitted: 0, pages: chunks })
        const expected = fixture.digests[size.toolUseId]!
        const actualSha = hasher.digest('hex')
        assertions[`${size.name}-oversized-detail-digest`] = {
          ok:
            failedStatus === 0 &&
            previewOk &&
            !sawReplacement &&
            maxChunkBytes <= 1024 * 1024 &&
            streamedBytes === expected.bytes &&
            actualSha === expected.sha256,
          detail: `chunks=${chunks} ms=${expandMs.toFixed(1)} maxChunk=${maxChunkBytes} bytes=${streamedBytes}/${expected.bytes} shaMatch=${actualSha === expected.sha256} previewOk=${previewOk} utf8Replacement=${sawReplacement}`,
        }
      }
      assertions['oversized-detail-session-isolated'] = {
        ok: crossSessionRejected,
        detail: `crossSessionRejected=${crossSessionRejected}`,
      }
    } else {
      limitations.push('10MiB/50MiB tool results exceed HISTORY_SEMANTIC_RECORD_BYTES (8MiB): server did not expose page.oversizedRecords or /messages/oversized detail endpoint.')
    }

    // Let the 1 Hz sampler capture at least one snapshot after the request burst.
    if (sampler) {
      const baselineSamples = sampler.current().length
      const postDeadline = Date.now() + 6_000
      while (sampler.current().length <= baselineSamples && Date.now() < postDeadline) await Bun.sleep(100)
    }

    // On-disk records remain complete even when the HTTP page omits them.
    const diskFullStrings: string[] = []
    for (const size of SIZES) {
      const header = fixture.digests[size.toolUseId]!
      const present = fixture.content.includes(Buffer.from(`S4_${size.mib}M_START|`)) && fixture.content.includes(Buffer.from(`|S4_${size.mib}M_END`))
      diskFullStrings.push(`${size.name}:bytes=${header.bytes},lineBytes=${header.lineBytes},sha256=${header.sha256},complete=${present}`)
    }
    assertions['ons-disk-records-complete'] = {
      ok: SIZES.every(size => fixture.content.includes(Buffer.from(`S4_${size.mib}M_END`))),
      detail: diskFullStrings.join('; '),
    }
  } catch (error) {
    assertions['benchmark-completed'] = { ok: false, detail: String(error) }
  } finally {
    if (sampler) {
      try {
        samples = await sampler.stop()
        measurementIssues = sampler.measurementIssues()
      } catch (error) {
        measurementIssues = [String(error)]
      }
    }
    try { server?.kill() } catch { /* already gone */ }
  }

  const peakPrivate = samples.length ? Math.max(...samples.map(sample => sample.privateBytes)) : 0
  const summary = samples.length ? summarizeTreeSamples(samples, { cores: cpus().length }) : null
  assertions['private-working-set-sampling-complete'] = {
    ok: samples.length > 0 && measurementIssues.length === 0 && peakPrivate > 0,
    detail: `samples=${samples.length} peakPrivate=${peakPrivate} issues=${JSON.stringify(measurementIssues)}`,
  }
  const failed = Object.entries(assertions).filter(([, value]) => !value.ok).map(([name]) => name)
  const status = failed.length > 0 || measurementIssues.length > 0 ? 'failed' : (limitations.length > 0 ? 'partial' : 'passed')
  const report = {
    schemaVersion: 1,
    scenario: 'S4-large-output',
    label: options.label,
    commit: options.commit,
    runtime: build ? 'packaged-sidecar' : 'source',
    build,
    status,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    assertions,
    failed,
    limitations,
    measurements: {
      timings,
      pageBytes,
      pageOmitted,
      pageIds,
      fullBytes,
      fullOmitted,
      processTree: {
        samples: samples.length,
        peakPrivateBytes: peakPrivate,
        measurementIssues,
        summary,
      },
    },
    fixture: {
      path: pathA,
      totalBytes: fixture.content.byteLength,
      records: SIZES.length * 2 + 2,
      digests: Object.fromEntries(SIZES.map(size => [size.name, fixture.digests[size.toolUseId]])),
    },
  }
  writeFileSync(join(options.out, 'samples.json'), JSON.stringify(samples))
  writeFileSync(join(options.out, 'S4.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`S4 ${options.label}: ${status} assertions=${Object.keys(assertions).length - failed.length}/${Object.keys(assertions).length} duration=${((Date.now() - startedAt) / 1000).toFixed(1)}s peakPrivate=${(peakPrivate / 1048576).toFixed(1)}MiB`)
  if (status !== 'passed') process.exitCode = 1
}

await main()
