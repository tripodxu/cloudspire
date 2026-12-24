/**
 * Replays the requests the desktop sends when a session is opened, against a
 * real server booted in a quality-gate sandbox, and reports how long each one
 * takes. Local diagnostic only: it is not part of any PR lane.
 *
 *   bun run scripts/perf/session-open-benchmark.ts --transcript a.jsonl [--transcript b.jsonl] [--rounds 2] [--sidebar]
 *
 * Each `--transcript` is copied (read-only) into the sandbox and concatenated
 * into one session, with `sessionId`/`cwd` rewritten so nothing points back at
 * the source. The sandbox is deleted afterwards.
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { createQualityGateSandbox } from '../quality-gate/sandbox.js'
import { sanitizePath } from '../../src/utils/sessionStoragePortable.js'

const REQUEST_TIMEOUT_MS = 120_000
const SESSION_ID = '0b0e1c5e-5e55-4a11-9b0b-0000000b0e1c'

type Timing = { name: string; ms: number; status: number | 'timeout' | 'error'; bytes: number }

function parseArgs(argv: string[]) {
  const transcripts: string[] = []
  let rounds = 2
  let sidebar = false
  let keep = false
  let json: string | undefined
  let warmup = 0
  let checkpoints = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--transcript') transcripts.push(resolve(argv[++index]!))
    else if (arg === '--rounds') rounds = Number(argv[++index])
    else if (arg === '--warmup') warmup = Number(argv[++index])
    else if (arg === '--json') json = resolve(argv[++index]!)
    else if (arg === '--sidebar') sidebar = true
    else if (arg === '--checkpoints') checkpoints = true
    else if (arg === '--keep') keep = true
    else throw new Error(`Unknown argument: ${arg}`)
  }
  if (transcripts.length === 0) throw new Error('Pass at least one --transcript <path>')
  if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error('--rounds must be a positive integer')
  if (!Number.isSafeInteger(warmup) || warmup < 0) throw new Error('--warmup must be a non-negative integer')
  return { transcripts, rounds, sidebar, keep, json, warmup, checkpoints }
}

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolvePort(typeof address === 'object' && address ? address.port : 0))
    })
  })
}

async function copyTranscripts(sources: string[], target: string, workDir: string) {
  const output = createWriteStream(target)
  let records = 0
  let conversation = 0
  for (const source of sources) {
    const lines = createInterface({ input: createReadStream(source), crlfDelay: Infinity })
    for await (const line of lines) {
      if (!line.trim()) continue
      let text = line
      try {
        const entry = JSON.parse(line) as Record<string, unknown>
        if ('sessionId' in entry) entry.sessionId = SESSION_ID
        if ('cwd' in entry) entry.cwd = workDir
        const message = entry.message as { role?: unknown } | undefined
        if ((entry.type === 'user' || entry.type === 'assistant') && message?.role) conversation++
        text = JSON.stringify(entry)
      } catch {
        // Keep malformed lines byte-for-byte; the server must tolerate them.
      }
      if (!output.write(text + '\n')) await new Promise(done => output.once('drain', done))
      records++
    }
  }
  await new Promise<void>((done, reject) => output.end((error?: Error | null) => error ? reject(error) : done()))
  return { records, conversation, bytes: (await stat(target)).size }
}

async function timed(base: string, name: string, path: string): Promise<{ timing: Timing; body: unknown }> {
  const started = performance.now()
  try {
    const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    const text = await response.text()
    let body: unknown = null
    try { body = JSON.parse(text) } catch { /* non-JSON error bodies are still timed */ }
    return { timing: { name, ms: performance.now() - started, status: response.status, bytes: text.length }, body }
  } catch (error) {
    const status = (error as Error).name === 'TimeoutError' ? 'timeout' : 'error'
    return { timing: { name, ms: performance.now() - started, status, bytes: 0 }, body: null }
  }
}

type HistoryPage = { messages?: unknown[]; page?: { nextCursor?: string | null } }

export function validateHistoryPages(pages: Array<{ status: number | 'timeout' | 'error'; body: unknown }>, expectedIds: string[]) {
  const ids: string[] = []
  const cursors: string[] = []
  const failures: string[] = []
  const seenCursors = new Set<string>()
  for (const [index, page] of pages.entries()) {
    if (page.status !== 200) {
      failures.push(`page ${index + 1} returned ${page.status}`)
      continue
    }
    if (!page.body || typeof page.body !== 'object' || !Array.isArray((page.body as HistoryPage).messages)) {
      failures.push(`page ${index + 1} has no messages array`)
      continue
    }
    for (const message of (page.body as HistoryPage).messages!) {
      if (!message || typeof message !== 'object' || typeof (message as { id?: unknown }).id !== 'string') {
        failures.push(`page ${index + 1} contains a message without a string id`)
        continue
      }
      if ('sessionId' in message && (message as { sessionId?: unknown }).sessionId !== SESSION_ID) {
        failures.push(`message ${(message as { id: string }).id} has the wrong session identity`)
      }
      ids.push((message as { id: string }).id)
    }
    const nextCursor = (page.body as HistoryPage).page?.nextCursor ?? null
    if (nextCursor !== null && typeof nextCursor !== 'string') failures.push(`page ${index + 1} has an invalid cursor`)
    if (typeof nextCursor === 'string') {
      if (seenCursors.has(nextCursor)) failures.push(`cursor cycle detected at ${nextCursor}`)
      seenCursors.add(nextCursor)
      cursors.push(nextCursor)
    }
  }
  if (expectedIds.length === 0) failures.push('fixture manifest expectedIds is missing')
  if (new Set(ids).size !== ids.length) failures.push('history contains duplicate message ids')
  if (ids.length !== expectedIds.length || ids.some((id, index) => id !== expectedIds[index])) failures.push(`history id sequence differs: expected ${expectedIds.length}, received ${ids.length}`)
  return {
    ids,
    cursors,
    failures,
    idsDigest: createHash('sha256').update(ids.join('\n')).digest('hex'),
    expectedIdsDigest: createHash('sha256').update(expectedIds.join('\n')).digest('hex'),
  }
}

export function validateCheckpointSequence(body: unknown, expectedUserIds: string[]) {
  const failures: string[] = []
  const checkpoints = body && typeof body === 'object' && Array.isArray((body as { checkpoints?: unknown[] }).checkpoints)
    ? (body as { checkpoints: Array<{ target?: { targetUserMessageId?: unknown; userMessageIndex?: unknown } }> }).checkpoints
    : []
  if (!body || typeof body !== 'object' || !Array.isArray((body as { checkpoints?: unknown[] }).checkpoints)) failures.push('turn-checkpoints response has no checkpoints array')
  const ids = checkpoints.map(checkpoint => typeof checkpoint?.target?.targetUserMessageId === 'string' ? checkpoint.target.targetUserMessageId : '')
  if (ids.some(id => !id) || ids.length !== expectedUserIds.length || ids.some((id, index) => id !== expectedUserIds[index])) failures.push(`checkpoint turn sequence differs: expected ${expectedUserIds.length}, received ${ids.length}`)
  checkpoints.forEach((checkpoint, index) => {
    if (checkpoint.target?.userMessageIndex !== index) failures.push(`checkpoint ${index} has invalid userMessageIndex ${String(checkpoint.target?.userMessageIndex)}`)
  })
  return { ids, failures }
}

/** Mirrors desktop/src/api/sessions.ts getFullHistory: mode=full, then every cursor page. */
export async function fullHistory(base: string, timings: Timing[], expectedIds: string[]) {
  const started = performance.now()
  const first = await timed(base, 'messages?mode=full', `/api/sessions/${SESSION_ID}/messages?mode=full`)
  timings.push(first.timing)
  let cursor = (first.body as HistoryPage | null)?.page?.nextCursor ?? null
  let messages = (first.body as HistoryPage | null)?.messages?.length ?? 0
  let pages = 0
  let slowestPage = 0
  let failed = first.timing.status !== 200
  const historyPages = [{ status: first.timing.status, body: first.body }]
  while (cursor && !failed) {
    if (pages > expectedIds.length + 1) {
      failed = true
      break
    }
    const page = await timed(base, 'messages?cursor', `/api/sessions/${SESSION_ID}/messages?${new URLSearchParams({ cursor })}`)
    pages++
    historyPages.push({ status: page.timing.status, body: page.body })
    slowestPage = Math.max(slowestPage, page.timing.ms)
    if (page.timing.status !== 200) {
      timings.push(page.timing)
      failed = true
      break
    }
    messages += (page.body as HistoryPage | null)?.messages?.length ?? 0
    cursor = (page.body as HistoryPage | null)?.page?.nextCursor ?? null
  }
  const validation = validateHistoryPages(historyPages, expectedIds)
  if (validation.failures.length > 0) failed = true
  timings.push({ name: `history total (${pages} cursor pages, slowest ${Math.round(slowestPage)}ms, ${messages} msgs)`, ms: performance.now() - started, status: failed ? 'error' : 200, bytes: 0 })
  return { ...validation, messages }
}

async function openSession(base: string, sidebar: boolean, expectedIds: string[], expectedCheckpointUserIds: string[]) {
  const timings: Timing[] = []
  const id = SESSION_ID
  let history: Awaited<ReturnType<typeof fullHistory>> | undefined
  const burst: Array<Promise<void>> = [
    fullHistory(base, timings, expectedIds).then(result => { history = result }),
    ...[
      ['summary', `/api/sessions/${id}/summary`],
      ['git-info', `/api/sessions/${id}/git-info`],
      ['slash-commands', `/api/sessions/${id}/slash-commands`],
      ['chat/status', `/api/sessions/${id}/chat/status`],
      ['inspection(context)', `/api/sessions/${id}/inspection?includeContext=1&contextOnly=1`],
      ['workspace/status#1', `/api/sessions/${id}/workspace/status`],
      ['team plan', `/api/teams/session/${id}/plan`],
    ].map(([name, path]) => timed(base, name!, path!).then(result => { timings.push(result.timing) })),
  ]
  if (sidebar) burst.push(timed(base, 'sidebar list', '/api/sessions?limit=60&perProjectLimit=6').then(result => { timings.push(result.timing) }))
  await Promise.all(burst)
  // MessageList asks for these only after history is ready.
  const postHistory = await Promise.all([
    timed(base, 'turn-checkpoints', `/api/sessions/${id}/turn-checkpoints`),
    timed(base, 'workspace/status#2', `/api/sessions/${id}/workspace/status`),
  ])
  for (const result of postHistory) timings.push(result.timing)
  const checkpoints = validateCheckpointSequence(postHistory[0]!.body, expectedCheckpointUserIds)
  return { timings, checkpoints, history: history ?? { ids: [], cursors: [], failures: ['history promise did not complete'], idsDigest: '', expectedIdsDigest: '', messages: 0 } }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  for (const transcript of options.transcripts) {
    if (!existsSync(transcript)) throw new Error(`Transcript not found: ${transcript}`)
  }
  const manifestPath = options.transcripts.length === 1 ? `${options.transcripts[0]}.manifest.json` : undefined
  const fixtureManifest = manifestPath && existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, 'utf8')) as { expectedIds?: string[]; expectedCheckpointUserIds?: string[]; records?: number; sha256?: string; seed?: number }
    : undefined
  const expectedIds = Array.isArray(fixtureManifest?.expectedIds) ? fixtureManifest.expectedIds.filter((id): id is string => typeof id === 'string') : []
  const expectedCheckpointUserIds = Array.isArray(fixtureManifest?.expectedCheckpointUserIds) ? fixtureManifest.expectedCheckpointUserIds.filter((id): id is string => typeof id === 'string') : []
  const sandbox = createQualityGateSandbox({ label: 'session-open' })
  const workDir = join(sandbox.home, 'workdir')
  mkdirSync(workDir, { recursive: true })
  const projectDir = join(sandbox.configDir, 'projects', sanitizePath(workDir))
  mkdirSync(projectDir, { recursive: true })
  const target = join(projectDir, `${SESSION_ID}.jsonl`)
  let server: ReturnType<typeof Bun.spawn> | undefined
  try {
    const copied = await copyTranscripts(options.transcripts, target, workDir)
    console.log(`transcript: ${copied.records} records, ${copied.conversation} conversation messages, ${(copied.bytes / 1048576).toFixed(1)} MiB`)

    const port = await freePort()
    const base = `http://127.0.0.1:${port}`
    const logPath = join(sandbox.home, 'server.log')
    server = Bun.spawn(['bun', 'run', 'src/server/index.ts', '--host', '127.0.0.1', '--port', String(port)], {
      env: { ...sandbox.env, SERVER_PORT: String(port), CLAUDE_CLI_PATH: resolve('src/server/__tests__/fixtures/mock-sdk-cli.ts') },
      stdout: Bun.file(logPath),
      stderr: Bun.file(logPath),
    })
    const bootDeadline = Date.now() + 60_000
    while (true) {
      try {
        if ((await fetch(`${base}/health`)).ok) break
      } catch { /* not listening yet */ }
      if (Date.now() > bootDeadline) throw new Error(`Server did not start; see ${logPath}`)
      await Bun.sleep(200)
    }

    const roundReports: Array<{ phase: 'warmup' | 'measured'; round: number; wallMs: number; timings: Timing[]; history: Awaited<ReturnType<typeof fullHistory>>; checkpoints: ReturnType<typeof validateCheckpointSequence> }> = []
    for (let round = 1; round <= options.warmup + options.rounds; round++) {
      const phase = round <= options.warmup ? 'warmup' : 'measured'
      const started = performance.now()
      const { timings, history, checkpoints } = await openSession(base, options.sidebar, expectedIds, expectedCheckpointUserIds)
      const wallMs = performance.now() - started
      roundReports.push({ phase, round: phase === 'warmup' ? round : round - options.warmup, wallMs, timings, history, checkpoints })
      console.log(`\n${phase} round ${phase === 'warmup' ? round : round - options.warmup}: ${(wallMs / 1000).toFixed(1)}s wall`)
      for (const timing of [...timings].sort((a, b) => b.ms - a.ms)) {
        const flag = timing.status === 'timeout' || timing.ms >= REQUEST_TIMEOUT_MS ? '  <-- exceeds 120s' : ''
        console.log(`  ${(timing.ms / 1000).toFixed(2).padStart(8)}s  ${String(timing.status).padEnd(7)} ${timing.name}${flag}`)
      }
    }

    const measured = roundReports.filter(report => report.phase === 'measured')
    const requestNames = [...new Set(measured.flatMap(report => report.timings.map(timing => timing.name)))]
    const median = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b)
      const middle = Math.floor(sorted.length / 2)
      return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!
    }
    const summary = {
      wallMs: { median: median(measured.map(report => report.wallMs)) },
      requests: Object.fromEntries(requestNames.map(name => {
        const values = measured.flatMap(report => report.timings.filter(timing => timing.name === name))
        return [name, {
          samples: values.length,
          statuses: [...new Set(values.map(value => value.status))],
          medianMs: median(values.map(value => value.ms)),
          maxMs: Math.max(...values.map(value => value.ms)),
        }]
      })),
    }
    const failures = roundReports.flatMap(report => report.timings
      .filter(timing => timing.status !== 200)
      .map(timing => ({ phase: report.phase, round: report.round, name: timing.name, status: timing.status, ms: timing.ms })))
    const output = {
      schemaVersion: 1,
      benchmark: 'session-open',
      fixture: {
        files: options.transcripts,
        records: copied.records,
        conversationMessages: copied.conversation,
        bytes: copied.bytes,
        seed: fixtureManifest?.seed ?? null,
        expectedIds: expectedIds.length,
        expectedIdsDigest: createHash('sha256').update(expectedIds.join('\n')).digest('hex'),
        manifest: manifestPath ?? null,
      },
      options: { rounds: options.rounds, warmup: options.warmup, sidebar: options.sidebar },
      reports: roundReports,
      summary,
      assertions: [
        { name: 'all-requests-http-200', ok: failures.length === 0, detail: failures.length ? failures : 'ok' },
        { name: 'history-loaded', ok: (summary.requests['messages?mode=full']?.samples ?? 0) === options.rounds && measured.every(report => report.history.messages === expectedIds.length), detail: `rounds=${options.rounds} expectedIds=${expectedIds.length}` },
        { name: 'history-exact-id-sequence', ok: measured.length === options.rounds && measured.every(report => report.history.failures.length === 0 && report.history.idsDigest === report.history.expectedIdsDigest), detail: measured.map(report => ({ round: report.round, failures: report.history.failures, idsDigest: report.history.idsDigest, expectedIdsDigest: report.history.expectedIdsDigest, cursors: report.history.cursors.length })) },
        { name: 'checkpoint-turn-sequence', ok: measured.length === options.rounds && measured.every(report => report.checkpoints.failures.length === 0), detail: measured.map(report => ({ round: report.round, expectedTurns: expectedCheckpointUserIds.length, actualTurns: report.checkpoints.ids.length, failures: report.checkpoints.failures })) },
        { name: 'fixture-record-count', ok: fixtureManifest?.records === copied.records, detail: { expected: fixtureManifest?.records ?? null, actual: copied.records } },
      ],
      failures,
    }
    if (options.json) {
      await Bun.write(options.json, `${JSON.stringify(output, null, 2)}\n`)
    }
    if (output.assertions.some(assertion => !assertion.ok)) {
      console.error(`\n${failures.length} request(s) failed business assertions: ${failures.map(failure => `${failure.name}=${String(failure.status)}`).join(', ')}`)
      process.exitCode = 1
    }

    const diagnostics = join(sandbox.configDir, 'cloudspire', 'diagnostics', 'diagnostics.jsonl')
    if (existsSync(diagnostics)) {
      const stalls = readFileSync(diagnostics, 'utf8').split('\n').filter(line => line.includes('event_loop'))
      if (stalls.length) console.log(`\nevent-loop stall diagnostics: ${stalls.length}`)
    }
  } finally {
    server?.kill()
    await server?.exited
    const mutations = sandbox.detectUserStateMutations()
    if (mutations.length) console.error(`Real user state changed: ${mutations.join(', ')}`)
    if (options.keep) console.log(`sandbox kept at ${sandbox.home}`)
    else sandbox.cleanup()
    if (mutations.length) process.exitCode = 1
  }
}

if (import.meta.main) await main()
