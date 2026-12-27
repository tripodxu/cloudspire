import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../pr/test-environment'
import { buildSandboxLaneEnv } from '../sandbox'
import type { MockReply, MockRequest } from '../mock-llm/scriptedModel'
import { startMockLlmServer } from '../mock-llm/server'
import type { CliProbe } from './cliProbe'
import { capture, type Mode, type Phase, type Sample, type Wire } from './cliReport'

const session = 'b998a0ce-ae70-4953-a49a-0ce833cc619a'
export const fixtureName = (n: number) => 'comparison-' + String(n).padStart(3, '0') + '.txt'
export const fixtureText = 'Deterministic sample ID R71902.'
const ack = (text = 'Confirmed.'): MockReply => ({
  kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text }],
})
type Hit = { body: Wire; reply: MockReply; phase: Phase; at: number; status: number }

export function disk(home: string) {
  const bucket = () => ({ files: 0, bytes: 0 })
  const categories = {
    transpiler: bucket(), research: bucket(), index: bucket(), jsonl: bucket(),
    settings: bucket(), json: bucket(), other: bucket(),
  }
  const records: Record<string, { count: number; bytes: number; keys: number; valueBytes: Record<string, number> }> = {}
  const totals = {
    files: 0, bytes: 0, indexBytes: 0, transpilerBytes: 0, transpilerFiles: 0,
    research: [] as ('directory' | 'file')[], categories, records,
  }
  // Only these fixed labels and byte counts may leave the synthetic home.
  // Record sizes include line endings. Value sizes exclude keys and separators.
  const kinds = new Set(['user', 'assistant', 'system', 'progress', 'attachment', 'queue-operation',
    'file-history-snapshot', 'last-prompt', 'custom-title', 'ai-title', 'summary', 'permission-mode'])
  const fields = new Set(['type', 'subtype', 'message', 'toolUseResult', 'timestamp', 'durationMs', 'version',
    'cwd', 'gitBranch', 'sessionId', 'uuid', 'parentUuid', 'requestId', 'permissionMode', 'operation', 'content',
    'isSidechain', 'promptId', 'entrypoint', 'sourceToolAssistantUUID', 'userType', 'slug',
    'contextScope', 'contextParallel', 'contextProjection'])
  function record(raw: string, settings: boolean) {
    let row: unknown
    let kind = settings ? 'settings' : 'other'
    try {
      row = JSON.parse(raw)
    } catch {
      kind = 'malformed'
    }
    const data: Record<string, unknown> = row && typeof row === 'object' && !Array.isArray(row)
      ? row as Record<string, unknown> : {}
    if (!settings && typeof data.type === 'string' && kinds.has(data.type)) kind = data.type
    const item: (typeof records)[string] = records[kind] ??= { count: 0, bytes: 0, keys: 0, valueBytes: {} }
    item.count++
    item.bytes += Buffer.byteLength(raw)
    for (const [name, value] of Object.entries(data)) {
      const label = fields.has(name) ? name : 'other'
      item.keys++
      item.valueBytes[label] = (item.valueBytes[label] ?? 0) + Buffer.byteLength(JSON.stringify(value))
    }
  }
  function visit(dir: string, inResearch = false) {
    for (const entry of readdirSync(join(home, dir), { withFileTypes: true })) {
      const name = dir + entry.name
      if (entry.isSymbolicLink()) continue
      const marker = /^(?:research|research-.+|github-intelligence)$/i.test(entry.name)
      if (marker) totals.research.push(entry.isDirectory() ? 'directory' : 'file')
      const research = inResearch || marker
      if (entry.isDirectory()) visit(name + '/', research)
      if (!entry.isFile()) continue
      const path = join(home, name)
      const size = statSync(path).size
      const index = /\.(?:sqlite(?:-wal|-shm)?|db)$/i.test(name)
      const category = name.startsWith('transpiler/') ? 'transpiler' : research ? 'research' : index ? 'index'
        : /\.jsonl$/i.test(name) ? 'jsonl' : /^(?:\.claude|settings(?:\.local)?)\.json$/i.test(entry.name)
          ? 'settings' : /\.json$/i.test(name) ? 'json' : 'other'
      totals.files++
      totals.bytes += size
      categories[category].files++
      categories[category].bytes += size
      if (index) totals.indexBytes += size
      if (category === 'jsonl') {
        for (const line of readFileSync(path, 'utf8').split(/(?<=\n)/)) if (line) record(line, false)
      } else if (category === 'settings') record(readFileSync(path, 'utf8'), true)
    }
  }
  visit('')
  totals.transpilerBytes = categories.transpiler.bytes
  totals.transpilerFiles = categories.transpiler.files
  return totals
}

function commonPrefix(a: Buffer | undefined, b: Buffer) {
  if (!a) return 0
  const length = Math.min(a.length, b.length)
  let n = 0
  while (n < length && a[n] === b[n]) n++
  return n
}

function bounded<T>(operation: Promise<T>, milliseconds: number, label: string) {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([operation, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error(label + ' timeout')), milliseconds)
  })]).finally(() => clearTimeout(timer))
}

type Active = {
  n: number
  prompt: string
  step: number
  read: boolean
  firstEnvelope?: number
  firstText?: number
  firstTextFrame?: Sample['firstTextFrame']
  outcome: ReturnType<typeof Promise.withResolvers<number>>
}

export async function startLane(root: string, home: string, project: string, mode: Mode, seeded: boolean) {
  let active: Active | undefined
  let probe: ReturnType<typeof Promise.withResolvers<CliProbe>> | undefined
  const traffic: Hit[] = []
  const initTools: string[][] = []
  const tasks: string[] = []
  const samples: Sample[] = []
  const server = startMockLlmServer((request: MockRequest): MockReply => {
    const at = performance.now()
    const tail = request.messages?.at(-1)?.content
    const last = JSON.stringify(tail ?? '')
    const record = (phase: Phase, reply: MockReply) => {
      traffic.push({ body: request, reply, phase, at, status: reply.kind === 'error' ? reply.status : 200 })
      return reply
    }
    if (last.includes('CRITICAL: Respond with TEXT ONLY')) return record('compact', ack('<summary>Fixture.</summary>'))
    const result = Array.isArray(tail) && tail.find(part => part.type === 'tool_result')
    if (!active || !request.tools?.length || (!last.includes(active.prompt) && !result)) {
      return record(/title/i.test(JSON.stringify(request.system)) ? 'title' : 'auxiliary', ack('Fixture summary'))
    }
    const step = active.step++
    if (mode === 'retry' && step === 0) {
      return record('main', { kind: 'error', status: 500, errorType: 'api_error', message: 'Synthetic retry' })
    }
    if (mode === 'fallback' && step === 0) {
      return record('main', { kind: 'error', status: 404, errorType: 'api_error', message: 'Fixture stream unavailable' })
    }
    if (mode === 'tool') {
      const id = 'fixture_read_' + active.n
      if (!step) {
        return record('main', { kind: 'message', stopReason: 'tool_use', content: [
          { type: 'tool_use', id, name: 'Read', input: { file_path: join(project, fixtureName(active.n)) } },
        ] })
      }
      active.read = !!result && !result.is_error && result.tool_use_id === id && last.includes(fixtureText)
      return record('tool', ack())
    }
    return record(step ? 'retry' : 'main', ack())
  })
  // Until startLane returns, its caller has no handle for the fixture.
  let initialDisk: ReturnType<typeof disk>
  let launch: number
  let child: Bun.Subprocess<'pipe', 'pipe', 'pipe'>
  try {
    const env = buildSandboxLaneEnv(home, {
      NODE_ENV: 'production', CI: '', CALLER_DIR: project, ANTHROPIC_BASE_URL: server.url,
      ANTHROPIC_API_KEY: 'fixture-loopback-only', CLOUDSPIRE_RESEARCH_CLI_PROBE: '1',
      CLOUDSPIRE_SKIP_DOTENV: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1',
      CLAUDE_CODE_LOCAL_BUILD_TIME: '2026-01-15T12:00:00.000Z',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000', CLAUDE_CODE_MANAGED_SETTINGS_PATH: join(home, 'managed'),
      BUN_CONFIG_AUTO_INSTALL: 'disable', BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(home, 'transpiler'),
      GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0', CLOUDSPIRE_RESEARCH_FIXED_SEED: seeded ? '1' : '0',
    }, createSandboxedTestEnvironment(home))
    initialDisk = disk(home)
    launch = performance.now()
    child = Bun.spawn([process.execPath, '--no-env-file', '--feature=TRANSCRIPT_CLASSIFIER', '--feature=POWERSHELL_AUTO_MODE',
      '--preload', join(root, 'preload.ts'), '--preload', join(import.meta.dir, 'cliProbe.ts'), join(root, 'src/entrypoints/cli.tsx'),
      '--print', '--model', 'mock-model', '--session-id', session,
      '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      ...(mode === 'temporary' ? ['--no-session-persistence'] : mode === 'bare' ? ['--bare'] : []),
    ], {
      cwd: project, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
      ipc(message) { probe?.resolve(message as CliProbe) },
    })
  } catch (error) {
    await server.stop()
    throw error
  }
  const errors = new Response(child.stderr).text()
  let readerError: Error | undefined
  const reader = (async () => {
    let partial = ''
    const decoder = new TextDecoder()
    for await (const chunk of child.stdout) {
      partial += decoder.decode(chunk, { stream: true })
      const lines = partial.split('\n')
      partial = lines.pop()!
      for (const line of lines) {
        if (!line.trim()) continue
        const now = performance.now()
        const frame = JSON.parse(line)
        if (frame.type === 'system' && frame.subtype === 'init') initTools.push(frame.tools)
        if (frame.type === 'system' && frame.subtype === 'task_started') tasks.push(frame.task_type ?? 'other')
        if (!active) continue
        active.firstEnvelope ??= now
        if (active.firstText === undefined) {
          const delta = frame.type === 'stream_event' && frame.event?.delta?.type === 'text_delta' && frame.event.delta.text
          const text = frame.type === 'assistant' && frame.message?.content?.some((part: { text?: string }) => part.text)
          if (delta || text) {
            active.firstText = now
            active.firstTextFrame = delta ? 'delta' : 'assistant'
          }
        }
        if (frame.type === 'result') {
          if (frame.is_error || frame.result !== 'Confirmed.') {
            active.outcome.reject(Error('Unexpected terminal frame: ' + String(frame.result).slice(0, 220)))
          } else active.outcome.resolve(now)
        }
      }
    }
    if ((partial + decoder.decode()).trim()) throw Error('Truncated stream-json output')
  })().catch(error => {
    readerError = error instanceof Error ? error : Error(String(error))
    active?.outcome.reject(readerError)
  })
  void child.exited.then(async code => {
    const error = Error('CLI ended (' + code + ') ' + (await errors).slice(-500))
    active?.outcome.reject(error)
    probe?.reject(error)
  })

  let previous: Buffer | undefined
  function drain(start: number) {
    server.requests.length = 0
    return traffic.splice(0).map(({ body, phase, status, at, reply }) => {
      let prefix = 0
      if (phase === 'main' || phase === 'retry' || phase === 'tool') {
        const wire = Buffer.from(JSON.stringify({ tools: body.tools, system: body.system, messages: body.messages }))
        prefix = commonPrefix(previous, wire)
        previous = wire
      }
      return capture(body, home, phase, status, at - start, prefix, reply)
    })
  }

  function snapshot(modules: boolean) {
    probe = Promise.withResolvers<CliProbe>()
    child.send(modules ? 'modules' : 'sample')
    return bounded(probe.promise, 3000, 'CLI counters')
  }

  async function send(n: number) {
    if (readerError) throw readerError
    // Exclude idle time spent waiting for the other process's turn. Keep
    // counters outside the timed stdin → terminal-frame section.
    const before = n ? await snapshot(false) : undefined
    const prompt = 'Acknowledge fixture sequence ' + String(n).padStart(3, '0') + '.'
    const turn: Active = { n, prompt, step: 0, read: false, outcome: Promise.withResolvers<number>() }
    active = turn
    const line = JSON.stringify({
      type: 'user', parent_tool_use_id: null, session_id: session,
      uuid: '41c12c30-5dd6-44ae-b972-' + String(n + 1).padStart(12, '0'),
      message: { role: 'user', content: prompt },
    }) + '\n'
    const start = performance.now()
    child.stdin.write(line)
    await child.stdin.flush()
    const end = await bounded(turn.outcome.promise, 15_000, 'CLI turn ' + n)
    active = undefined
    const probe = await snapshot(n === 0)
    const requests = drain(start)
    const main = requests.filter(item => ['main', 'tool', 'retry'].includes(item.phase))
    assert.equal(main.length, mode === 'tool' || mode === 'retry' || mode === 'fallback' ? 2 : 1, 'unexpected main request count')
    if (mode === 'retry') {
      assert.deepEqual(main.map(row => [row.status, row.stream]), [[500, true], [200, true]])
    }
    if (mode === 'fallback') {
      assert.deepEqual(main.map(row => [row.status, row.stream]), [[404, true], [200, false]])
    }
    if (mode === 'tool') assert.ok(turn.read, 'Read did not return the correct fixture and call id')
    assert.ok(turn.firstText && turn.firstTextFrame && turn.firstEnvelope, 'No text emitted by CLI')
    const count = (sample?: CliProbe) => Object.values(sample?.config ?? {}).reduce((a, b) => a + b, 0)
    samples.push({
      n, phase: n === 0 ? 'cold' : n <= 10 ? 'warmup' : 'measured', probe, requests,
      firstRequestMs: main[0]!.atMs, firstTextMs: turn.firstText - start, firstTextFrame: turn.firstTextFrame,
      elapsedMs: end - start, firstEnvelopeMs: turn.firstEnvelope - start, launchToSendMs: start - launch,
      configCalls: count(probe) - count(before), configSyncMs: probe.configSyncMs - (before?.configSyncMs ?? 0),
    })
  }

  async function stop() {
    try {
      const final = samples.length && child.exitCode === null ? await snapshot(true) : null
      if (child.exitCode === null) {
        child.stdin.end()
        child.disconnect()
        await bounded(child.exited, 5000, 'CLI shutdown')
      }
      await reader
      if (readerError) throw readerError
      const after = disk(home)
      return {
        exitCode: child.exitCode, samples, initTools, tasks, final, late: drain(launch),
        disk: { before: initialDisk, after, bytesAdded: after.bytes - initialDisk.bytes, filesAdded: after.files - initialDisk.files },
      }
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL')
        await child.exited
      }
      await server.stop()
    }
  }
  return { send, stop }
}

export type Lane = Awaited<ReturnType<Awaited<ReturnType<typeof startLane>>['stop']>>
