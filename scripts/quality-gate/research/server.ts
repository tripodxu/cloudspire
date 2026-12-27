import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir, totalmem } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { executeAgentFlowAgainstProvider, type LiveContext } from '../agent-flow/live.js'
import { startMockLlmServer } from '../mock-llm/server.js'
import { removeSandboxDirectory } from '../sandbox.js'
import { RESEARCH_BASE, researchEvidenceDirectory, withBaseline } from './baseline.js'
import { fixtureName, fixtureText } from './cliRuntime.js'
import { compareHot, returnedRead, wireSummary } from './meter.js'

const timeout = 15_000
const model = 'mock-baseline-model'
const cases = ['ordinary', 'tool', 'retry'] as const
type Mode = typeof cases[number]
type Sample = {
  firstRequestMs: number
  firstTextMs: number
  turnMs: number
  requests: ReturnType<typeof wireSummary>[]
  traffic: { phase: string; status: string; system: number; messages: number; tools: number; estimate: number }[]
  fields?: Record<string, string>[]
}
type Step = (index: number) => Promise<Sample>
type Probe = {
  maxRssKiB: number
  cpuUs: number
  enhanced: string[]
  rejected: number
  reads: Record<string, number>
  moduleCount: number
}
type Side = { readyMs: number; bytesBefore: number; bytesAfter: number; moduleBytes: number; resources?: Probe }
function bytes(root: string): number {
  if (!existsSync(root)) return 0
  return readdirSync(root, { withFileTypes: true }).reduce((size, item) => {
    const path = join(root, item.name)
    if (item.isSymbolicLink()) throw new Error('Unexpected symlink in synthetic state')
    return size + (item.isDirectory() ? bytes(path) : statSync(path).size)
  }, 0)
}

async function openSocket(base: string, id: string, token: string) {
  const socket = new WebSocket(base.replace(/^http/, 'ws') + '/ws/' + id + '?localToken=' + token)
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No connected frame')), timeout)
      socket.onerror = () => { clearTimeout(timer); reject(new Error('Loopback connection failed')) }
      socket.onmessage = event => {
        if (JSON.parse(String(event.data)).type === 'connected') {
          clearTimeout(timer)
          resolve()
        }
      }
    })
    return socket
  } catch (error) {
    socket.close()
    throw error
  }
}

// Timestamp frames directly. A polling loop with a 25 ms sleep would swamp the 2 ms floor.
function turn(socket: WebSocket, content: string, start: number) {
  return new Promise<{ firstTextMs: number; turnMs: number }>((resolve, reject) => {
    let firstTextMs: number | undefined
    const fail = (message: string) => {
      clearTimeout(timer)
      reject(new Error(message))
    }
    const timer = setTimeout(() => fail('No completed response'), timeout)
    socket.onerror = () => fail('Loopback socket failed')
    socket.onmessage = event => {
      const received = performance.now() - start
      const { type, text, requestId, toolName } = JSON.parse(String(event.data))
      if (type === 'error') return fail('Server reported a turn error')
      if (type === 'permission_request') {
        if (toolName !== 'Read') return fail('Unexpected permission')
        socket.send(JSON.stringify({ type: 'permission_response', requestId, allowed: true, rule: 'fixture-read' }))
      }
      if (type === 'content_delta' && typeof text === 'string' && text) firstTextMs ??= received
      if (type === 'message_complete') {
        clearTimeout(timer)
        if (firstTextMs === undefined) return fail('No visible text')
        resolve({ firstTextMs, turnMs: received })
      }
    }
    socket.send(JSON.stringify({ type: 'user_message', content }))
  })
}

async function withServer(
  rootDir: string, directory: string, mode: Mode, full: boolean, info: Side, run: (step: Step) => Promise<void>,
) {
  const token = crypto.randomUUID()
  let index = 0
  let attempt = 0
  let first = 0
  let seen = 0
  const upstream = startMockLlmServer(body => {
    if (!body.tools?.some(tool => tool.name === 'Read')) {
      return { kind: 'message', content: [{ type: 'text', text: 'Fixture auxiliary' }], stopReason: 'end_turn' }
    }
    if (attempt++ === 0) {
      first = performance.now()
      if (mode === 'retry') return { kind: 'error', status: 500, errorType: 'api_error', message: 'Synthetic retry' }
      if (mode === 'tool') return {
        kind: 'message', stopReason: 'tool_use', content: [{
          type: 'tool_use', name: 'Read', id: 'read-' + index, input: { file_path: fixtureName(index) },
        }],
      }
    }
    return { kind: 'message', content: [{ type: 'text', text: 'Complete' }], stopReason: 'end_turn' }
  })
  const stats = join(directory, 'server-stats.json')
  const request = async (url: string, body: unknown, method = 'POST') => {
    const response = await fetch(url, {
      method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
    })
    assert.ok(response.ok, new URL(url).pathname + ' returned ' + response.status)
    return response
  }
  const start = performance.now()
  try {
    const results = await executeAgentFlowAgainstProvider({
      rootDir, artifactDir: directory, label: 'research-closed', seedProviders: false, stepTimeoutMs: timeout,
      serverPreload: join(import.meta.dir, 'serverProbe.ts'),
      sandboxSource: {
        PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, SHELL: process.env.SHELL,
        CLAUDE_CONFIG_DIR: join(directory, 'empty-guard'),
      },
      envOverrides: {
        CLOUDSPIRE_LOCAL_ACCESS_TOKEN: token, CLOUDSPIRE_RESEARCH_SERVER_STATS: stats,
        CLOUDSPIRE_SKIP_DOTENV: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1',
        DISABLE_ERROR_REPORTING: '1', BUN_CONFIG_AUTO_INSTALL: 'disable', CLAUDE_CODE_MAX_RETRIES: '1',
      },
      scenarios: [{ id: 'closed', title: 'Ordinary local chat ' + mode }],
      async resolveTarget({ baseUrl }) {
        info.readyMs = performance.now() - start
        const response = await request(baseUrl + '/api/providers', {
          presetId: 'custom', name: 'Synthetic provider', apiKey: 'mock-local-key', baseUrl: upstream.url,
          apiFormat: 'anthropic', models: { main: model, haiku: model, sonnet: model, opus: model },
        })
        const data = await response.json() as { id?: string; provider?: { id: string } }
        const providerId = data.provider?.id ?? data.id
        assert.ok(providerId)
        await request(baseUrl + '/api/providers/' + providerId + '/activate', {})
        return { providerId, providerName: 'Synthetic provider', modelId: model, host: upstream.url, source: 'loopback' }
      },
      runners: {
        async closed({ baseUrl, configDir, workRoot }: LiveContext) {
          for (let n = 0; n < (full && mode === 'tool' ? 61 : 1); n++) {
            writeFileSync(join(workRoot, fixtureName(n)), fixtureText)
          }
          const created = await request(baseUrl + '/api/sessions', { workDir: workRoot })
          const { sessionId } = await created.json() as { sessionId: string }
          await request(baseUrl + '/api/sessions/' + sessionId, { title: 'Pinned fixture' }, 'PATCH')
          const socket = await openSocket(baseUrl, sessionId, token)
          info.bytesBefore = bytes(configDir)
          try {
            await run(async i => {
              index = i
              first = 0
              attempt = 0
              const mark = seen
              const start = performance.now()
              const time = await turn(socket, 'Probe number ' + i, start)
              const requests = upstream.requests.slice(mark)
              seen += requests.length
              const main = requests.filter(r => r.body.tools?.some(tool => tool.name === 'Read'))
              assert.ok(first >= start, 'No main request')
              assert.equal(attempt, mode === 'ordinary' ? 1 : 2, 'Unexpected main-model request count')
              if (mode === 'tool') {
                assert.ok(returnedRead(main[1]?.body, 'read-' + i, fixtureText), 'Missing or stale Read result')
              }
              if (mode === 'retry') {
                assert.equal(main[0]?.outcome, 'error', 'First attempt must fail')
                assert.ok(main.every(request => request.stream), 'Expected a streaming retry')
              }
              assert.equal(main.at(-1)?.outcome, 'completed', 'Main response did not complete')
              const fields: Record<string, string>[] = []
              return {
                fields,
                firstRequestMs: first - start, ...time,
                traffic: requests.map(request => {
                  const { body } = request
                  const phase = request === main[0] ? 'main' : request === main[1] ? mode
                    : /title/i.test(JSON.stringify(body.system)) ? 'title' : 'auxiliary'
                  const sizes = [body.system, body.messages, body.tools].map(value => JSON.stringify(value ?? null))
                  return {
                    phase, status: request.outcome, system: Buffer.byteLength(sizes[0]!),
                    messages: Buffer.byteLength(sizes[1]!), tools: Buffer.byteLength(sizes[2]!),
                    estimate: Math.ceil(sizes.join('').length / 4),
                  }
                }),
                requests: requests.map(({ body }, order) => wireSummary(body, [
                  [workRoot, '<project>'], [configDir, '<config>'], [dirname(configDir), '<home>'],
                  [sessionId, '<session>'], [rootDir, '<checkout>'],
                  [basename(workRoot), '<project-name>'], [basename(dirname(configDir)), '<home-name>'],
                ], (name, text) => { (fields[order] ??= {})[name] = text })),
              }
            })
          } finally {
            socket.close()
            info.bytesAfter = bytes(configDir)
            info.moduleBytes = bytes(join(configDir, 'cloudspire', 'research'))
          }
        },
      },
    })
    if (results[0]?.status !== 'passed') {
      const log = readFileSync(join(directory, 'server.log'), 'utf8')
      const cause = log.split(/\r?\n/).filter(line => /error:|Cannot find|not found/i.test(line)).at(-1)
      throw new Error([results[0]?.detail ?? 'No run', cause?.replaceAll(token, '<token>')].filter(Boolean).join(' '))
    }
    info.resources = JSON.parse(readFileSync(stats, 'utf8')) as Probe
    assert.ok(info.resources.moduleCount > 0, 'Module cache not observable')
    assert.equal(info.resources.rejected, 0, 'Non-loopback fetch attempted')
    assert.deepEqual(info.resources.enhanced, [], 'Enhanced code loaded in default chat')
    assert.equal(info.moduleBytes, 0, 'Research storage was created')
    assert.equal(seen, upstream.requests.length, 'Unattributed requests after the final turn')
    assert.equal(upstream.imageRequests.length + upstream.searchRequests.length, 0)
  } finally {
    await upstream.stop()
  }
}

async function compare(baseline: string, candidate: string, mode: Mode, full: boolean) {
  const directory = mkdtempSync(join(tmpdir(), 'research-closed-'))
  const side = (): Side => ({ readyMs: 0, bytesBefore: 0, bytesAfter: 0, moduleBytes: 0 })
  const before = side()
  const after = side()
  const pairs: Array<{ baseline: Sample; candidate: Sample; equal: boolean }> = []
  const report: Record<string, unknown> = {
    mode, full, bun: Bun.version, platform: process.platform, arch: process.arch,
    base: RESEARCH_BASE, cpu: cpus()[0]?.model, ramBytes: totalmem(), baseline: before, candidate: after, pairs,
  }
  try {
    await withServer(baseline, join(directory, 'a'), mode, full, before, async oldStep => {
      await withServer(candidate, join(directory, 'b'), mode, full, after, async newStep => {
        for (let index = 0; index < (full ? 61 : 1); index++) {
          const a = index % 2 === 0
          const first = await (a ? oldStep : newStep)(index)
          const second = await (a ? newStep : oldStep)(index)
          if (JSON.stringify(first.requests) !== JSON.stringify(second.requests)) {
            for (const [i, values] of first.fields!.entries()) {
              for (const [name, a] of Object.entries(values)) {
                const b = second.fields?.[i]?.[name] ?? ''
                if (a === b) continue
                let offset = 0
                while (a[offset] === b[offset] && offset < a.length) offset++
                console.error('Fixture mismatch', index, name, offset,
                  [a, b].map(t => t.slice(Math.max(0, offset - 24), offset + 50)))
              }
            }
          }
          delete first.fields
          delete second.fields
          pairs.push({
            baseline: a ? first : second, candidate: a ? second : first,
            equal: JSON.stringify(first.requests) === JSON.stringify(second.requests)
              && JSON.stringify(first.traffic) === JSON.stringify(second.traffic),
          })
        }
      })
    })
    const mismatches = pairs.flatMap((pair, i) => pair.equal ? [] : [i])
    report.mismatches = mismatches
    const hot = pairs.slice(11)
    const times = full ? Object.fromEntries((['firstRequestMs', 'firstTextMs', 'turnMs'] as const).map(field =>
      [field, compareHot(hot.map(pair => pair.baseline[field]), hot.map(pair => pair.candidate[field]))])) : null
    Object.assign(report, { times, cold: 1, warmup: full ? 10 : 0, hot: hot.length })
    console.log(JSON.stringify({ mode, full, pairs: pairs.length, mismatches, before, after, times, firstPair: pairs[0] }))
    assert.equal(mismatches.length, 0, 'Final requests changed')
    if (times) assert.ok(Object.values(times).every(metric => metric.passed), 'p95 limit exceeded')
    report.completed = true
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    try {
      const out = process.env.CLOUDSPIRE_RESEARCH_EVIDENCE
        ? await researchEvidenceDirectory()
        : mkdtempSync(join(await researchEvidenceDirectory(), 'server-'))
      writeFileSync(join(out, 'server-' + mode + '.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
      console.log('Server evidence', out)
    } finally { await removeSandboxDirectory(directory) }
  }
}

if (import.meta.main) {
  const [flag, mode, ...rest] = process.argv.slice(2)
  if (!flag || flag === '--help') {
    console.log('bun --no-env-file scripts/quality-gate/research/server.ts --smoke ordinary|retry|tool OR --full [mode]')
  } else {
    if (rest.length || !['--full', '--smoke'].includes(flag) || (!mode && flag === '--smoke') ||
        (mode && !cases.includes(mode as Mode))) throw new Error('Use --help')
    await withBaseline(async (baseline, candidate) => {
      for (const name of cases) {
        if (mode && name !== mode) continue
        try { await compare(baseline, candidate, name, flag === '--full') }
        catch (error) {
          console.error(name, error)
          process.exitCode = 1
        }
      }
    })
  }
}
