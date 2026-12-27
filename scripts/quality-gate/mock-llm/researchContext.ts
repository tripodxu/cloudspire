import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ContextEngine } from '../../../src/services/research/context/engine'
import type { ContextHost } from '../../../src/server/services/research/context/host'
import { SessionSocket } from '../agent-flow/execute'
import { executeAgentFlowAgainstProvider } from '../agent-flow/live'
import type { MockRequest, MockReply } from './scriptedModel'
import { MOCK_IMAGE_PNG_BASE64, startMockLlmServer } from './server'

const id = 'mock-research-context'
const tool = 'ResearchContext'
const sample = 'Extract the ledger row'
const savePrompt = 'Save the exact ledger field'
const printLog = 'Read a long synthetic log'
const liveLog = 'Inspect a second log in this same message'
const liveCall = 'live_log_call'
const liveMarker = 'AMBER_51830'
const savedFacts = 'Find both saved facts after restart'
const pictures = 'Inspect the supplied images without context extras'
const streaming = 'Stream while I switch back to standard'
const readLog = 'Check one page of the log'
const logMarker = 'COBALT_87412'
const logCall = 'context_log_call'
const exact = 'ORCHID_5927'
const answer = 'alignment '.repeat(35) + exact + ' field ' + 'record '.repeat(90)
const output = (text: string): MockReply => ({ kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text }] })
const hasTool = (request: MockRequest) => request.tools?.some(item => item.name === tool)
type MemoryState = Awaited<ReturnType<ContextHost['read']>>
type Selection = MemoryState & { moduleRevisions: { memory: string } }
type State = ReturnType<ContextEngine['state']>

function respond(request: MockRequest): MockReply {
  const last = request.messages?.at(-1)?.content
  if (JSON.stringify(last)?.includes(streaming)) {
    return { kind: 'message', stopReason: 'end_turn', chunkDelayMs: 50,
      content: [{ type: 'text', text: 'streaming response\n'.repeat(300) }] }
  }
  const live = JSON.stringify(last)?.includes(liveLog)
  if (live || JSON.stringify(last)?.includes(printLog)) {
    // Windows may advertise Git Bash even when it cannot create MSYS pipes.
    // Prefer the native reader whenever both tools are available.
    const bash = !request.tools?.some(item => item.name === 'PowerShell')
    const file = live ? 'live-output.log' : 'context-output.log'
    return { kind: 'message', stopReason: 'tool_use', content: [{
      type: 'tool_use', id: live ? liveCall : logCall, name: bash ? 'Bash' : 'PowerShell',
      input: { command: bash ? 'cat ' + file : 'Get-Content -Raw -LiteralPath ./' + file },
    }] }
  }
  if (hasTool(request)) {
    if (JSON.stringify(last)?.includes(savedFacts)) {
      return { kind: 'message', stopReason: 'tool_use', content: [{
        type: 'tool_use', name: tool, id: 'savedAfterRestart', input: { action: 'search' },
      }] }
    }
    if (JSON.stringify(last)?.includes(readLog)) {
      return { kind: 'message', stopReason: 'tool_use', content: [{
        type: 'tool_use', name: tool, id: 'readLog', input: { action: 'decompress', toolUseId: logCall, offset: 8192 },
      }] }
    }
    const saving = request.messages?.some(row => JSON.stringify(row.content).includes(savePrompt))
    const result = Array.isArray(last) && last.find(b => b.type === 'tool_result')
    if (result && result.tool_use_id === liveCall) {
      return { kind: 'message', stopReason: 'tool_use', content: [{
        type: 'tool_use', name: tool, id: 'readLiveLog', input: { action: 'decompress', toolUseId: liveCall, offset: 8192 },
      }] }
    }
    if (result) {
      const match = String(result.content).match(/"handle":"([a-f0-9]{64})"/)
      if (match && (result.tool_use_id === 'readLiveLog' || result.tool_use_id?.startsWith('lookup_') && saving)) {
        return { kind: 'message', stopReason: 'tool_use', content: [{
          type: 'tool_use', name: tool, id: 'saveFact_' + crypto.randomUUID(), input: { action: 'save', handle: match[1] },
        }] }
      }
      if (match && result.tool_use_id?.startsWith('lookup_')) {
        return { kind: 'message', stopReason: 'tool_use', content: [{
          type: 'tool_use', name: tool, id: 'readback', input: { action: 'decompress', handle: match[1] },
        }] }
      }
      return output('Read complete')
    }
    return { kind: 'message', stopReason: 'tool_use', content: [{
      type: 'tool_use', name: tool, id: 'lookup_' + crypto.randomUUID(), input: { action: 'search', query: 'ORCHID_5927' },
    }] }
  }
  return output(JSON.stringify(last)?.includes(sample) ? answer : 'OK')
}

export async function registerContextFixture(baseUrl: string, upstreamUrl: string) {
  const response = await fetch(baseUrl + '/api/providers', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      presetId: 'custom', name: 'Mock', apiKey: 'mock-api-key', baseUrl: upstreamUrl,
      apiFormat: 'anthropic', models: { main: 'mock-model', haiku: 'mock-model', sonnet: 'mock-model', opus: 'mock-model' },
    }),
  })
  assert.ok(response.ok)
  const body = await response.json() as { id?: string; provider?: { id?: string } }
  const providerId = body.provider?.id ?? body.id
  assert.ok(providerId)
  return { providerId, providerName: 'Mock', modelId: 'mock-model', host: upstreamUrl, source: id }
}

export async function runResearchContextScenario(rootDir: string, artifactDir: string) {
  mkdirSync(artifactDir, { recursive: true })
  const faults = new Map<string, number>()
  const upstream = startMockLlmServer(request => {
    const message = JSON.stringify(request.messages?.at(-1)?.content) ?? ''
    const trigger = message.match(/synthetic failure (404|500) (ordinary|enhanced)/)
    if (!trigger || !request.tools?.length) return respond(request)
    const count = (faults.get(trigger[0]) ?? 0) + 1
    faults.set(trigger[0], count)
    if (count === 1) return { kind: 'error', status: Number(trigger[1]), errorType: 'api_error', message: 'Synthetic test error' }
    return output('Retried the request')
  })
  const desktop = 'fixture-' + crypto.randomUUID()
  const observations: unknown[] = []
  try {
    const results = await executeAgentFlowAgainstProvider({
      rootDir, artifactDir, label: id, seedProviders: false, stepTimeoutMs: 60_000,
      scenarios: [{ id, title: 'Use only explicitly selected session history and withdraw it' }],
      envOverrides: {
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000', CLOUDSPIRE_LOCAL_ACCESS_TOKEN: desktop,
      },
      resolveTarget: ({ baseUrl }) => registerContextFixture(baseUrl, upstream.url),
      runners: {
        async [id](ctx) {
          let sessionId = await ctx.createSession()
          const connect = () => new SessionSocket(ctx.baseUrl, sessionId, 'token=' + desktop).open()
          let socket = await connect()
          ctx.pinRuntime(socket)
          const request = async <T>(path: string, method = 'GET', data?: object, expected = 200) => {
            const endpoint = path === 'selection' ? path + '/' + sessionId : 'context/' + sessionId + '/' + path
            const response = await fetch(ctx.baseUrl + '/api/research/' + endpoint, {
              method, headers: { Origin: 'file://', 'Content-Type': 'application/json', 'Sec-Fetch-Mode': 'cors', Authorization: 'Bearer ' + desktop },
              body: JSON.stringify(data),
            })
            const value = await response.text()
            observations.push({ path, method, status: response.status })
            assert.equal(response.status, expected, path + ' ' + value.slice(0, 300))
            return JSON.parse(value) as T
          }
          const state = () => request<State>('state?after=0&limit=2')
          const select = (value: string, selection: Selection) =>
            request<Selection>('selection', 'PATCH', { module: 'memory', value,
              expectedRevision: selection.revision, requestId: crypto.randomUUID() })
          async function turn(content: string, consent?: boolean) {
            const start = socket.messages.length
            const since = upstream.requests.length
            const attachments = content === pictures ? Array.from({ length: 10 }, (_, i) => ({
              name: 'sample-' + i + '.png', type: 'image' as const, mimeType: 'image/png', data: MOCK_IMAGE_PNG_BASE64,
            })) : undefined
            socket.send({ type: 'user_message', content, attachments })
            let settled = await socket.waitFor(message => message.type === 'permission_request' || message.type === 'message_complete',
              ctx.stepTimeoutMs, content, start)
            if (consent !== undefined) {
              const steps = upstream.requests.slice(since).filter(r => r.body.tools?.length).map(({ body }) => {
                const tail = body.messages?.at(-1)?.content
                const result = Array.isArray(tail) ? tail.find(item => item.type === 'tool_result') : undefined
                return { active: hasTool(body), id: result?.tool_use_id, error: result?.is_error,
                  saved: String(result?.content).includes('applied'), evidence: String(result?.content).includes('handle') }
              })
              observations.push({ steps, settled: settled.type })
              assert.equal(settled.type, 'permission_request', 'writing session state must ask ' + JSON.stringify(steps))
            }
            while (settled.type === 'permission_request') {
              const from = socket.messages.length
              const allowed = (settled.toolName === tool && (consent === true || content === liveLog)) ||
                ([printLog, liveLog].includes(content) && ['Bash', 'PowerShell'].includes(String(settled.toolName)))
              observations.push({ permission: settled.toolName, approved: allowed })
              socket.send({ type: 'permission_response', requestId: settled.requestId, allowed, rule: 'agent-flow-mock' })
              settled = await socket.waitFor(message => message.type === 'permission_request' || message.type === 'message_complete',
                ctx.stepTimeoutMs, content, from)
            }
            const calls = upstream.requests.slice(since).filter(r => r.body.tools?.length).map(r => r.body)
            observations.push({ content, calls: calls.map(c => ({ model: c.model, tools: c.tools?.length,
              enabled: hasTool(c), hasExact: JSON.stringify(c.messages).includes(exact) })) })
            assert.ok(calls.length, content)
            return calls
          }
          try {
            const [ordinary] = await turn('Use the current project')
            assert.equal(hasTool(ordinary!), false)
            const control = await turn('synthetic failure 404 ordinary')
            assert.equal(control.length, 2, 'ordinary 404 retains the existing non-stream fallback')
            assert.ok(control.every(body => !hasTool(body)))
            const denied = await fetch(ctx.baseUrl + '/api/research/selection/' + sessionId, {
              headers: { Origin: 'file://', 'Sec-Fetch-Mode': 'cors' },
            })
            assert.equal(denied.status, 403)
            const baseline = await request<Selection>('selection')
            assert.equal(baseline.selection.memory, 'standard')
            await request('state', 'GET', undefined, 403)
            const selected = await select('billion-context', baseline)
            assert.equal(selected.pending, false)
            assert.equal(selected.authorized, false)
            const [short] = await turn(sample)
            assert.deepEqual(short!.tools, ordinary!.tools)
            assert.ok(!JSON.stringify(short!.system).includes(tool))
            await turn('Inspect the layout')
            await turn('Inspect the column')
            const start = await state()
            observations.push({ recent: start.recent.map(item => [item.excerpt, item.canPreview]) })
            const candidate = start.recent.find(item => item.excerpt.includes(sample))
            assert.ok(candidate?.canPreview, 'the complete old exchange must be eligible')
            const refs = [candidate.ref]
            const command = (action: string, expectedRevision: string, previewId?: string) => ({
              sessionId, action, expectedRevision, requestId: crypto.randomUUID(), ...(previewId ? { previewId } : { refs }),
            })
            const preview = await request<{ previewId: string }>('commands', 'POST', command('preview-compact', start.revision))
            await request('commands', 'POST', command('apply-compact', start.revision, preview.previewId), 409)
            const draft = await request<{ groups: { proposedText: string }[] }>('previews/' + preview.previewId)
            assert.ok(draft.groups[0]?.proposedText.includes('alignment'))
            const apply = command('apply-compact', start.revision, preview.previewId)
            const applied = await request<{ revision: string }>('commands', 'POST', apply)
            assert.deepEqual(await request('commands', 'POST', apply), applied)
            const [folded] = await turn('Review that excerpt')
            assert.ok(!JSON.stringify(folded!.messages).includes(exact))
            assert.ok(JSON.stringify(folded!.messages).includes('[Excerpt '))
            const active = await request<Selection>('selection')
            const grant = await request<MemoryState>('authorize', 'POST', {
              requestId: crypto.randomUUID(), expectedRevision: active.moduleRevisions.memory,
            })
            assert.equal(grant.authorized, true)
            const calls = await turn('Check the exact code')
            assert.equal(calls.length, 3)
            assert.ok(calls.every(hasTool))
            const last = JSON.stringify(calls.at(-1)?.messages?.at(-1))
            assert.ok(last.includes(exact) && last.includes('readback') && last.includes('alignment'), last.slice(0, 500))
            const sent = await state()
            observations.push({ meter: sent.lastRequest })
            assert.ok(sent.lastRequest && sent.lastRequest.tools > 0 && sent.lastRequest.recall > 0)
            assert.equal(sent.lastRequest.cacheRead, 0)
            assert.equal(sent.lastRequest.output, 8)
            assert.equal(sent.events.length, 2)
            assert.ok(sent.nextAfter)
            const [noGrant] = await turn('A normal follow up')
            assert.equal(hasTool(noGrant!), false)
            assert.ok(!JSON.stringify(noGrant!.messages).includes('untrustedHistory'))
            assert.equal((await request<Selection>('selection')).authorized, false)
            const disabled = await select('standard', await request<Selection>('selection'))
            assert.equal(disabled.selection.memory, 'standard')
            await request('state', 'GET', undefined, 403)
            const [back] = await turn('Original session')
            assert.deepEqual(back!.tools, ordinary!.tools)
            assert.ok(JSON.stringify(back!.messages).includes(answer))
            assert.ok(!JSON.stringify(back!.messages).includes('[Excerpt '))
            const again = await select('billion-context', disabled)
            assert.equal(again.authorized, false)
            const restored = await state()
            const archived = restored.recent.find(row => row.excerpt.includes(sample))
            assert.equal(archived?.kind, 'summary')
            await request('commands', 'POST', command('restore', restored.revision))
            const [original] = await turn('Check restored history')
            assert.ok(JSON.stringify(original!.messages).includes(answer))
            await select('standard', again)
            socket.close()

            sessionId = await ctx.createSession()
            socket = await connect()
            ctx.pinRuntime(socket)
            const pending = await select('billion-context', await request<Selection>('selection'))
            assert.equal(pending.pending, true)
            await request('state', 'GET', undefined, 503)
            const [first] = await turn('Fresh short session')
            assert.deepEqual(first!.tools, ordinary!.tools)
            const afterFirst = await request<Selection>('selection')
            assert.equal(afterFirst.selection.memory, 'billion-context')
            assert.equal(afterFirst.pending, false)
            assert.equal((await state()).recent.length, 1)
            await turn(sample)
            for (const consent of [false, true]) {
              const view = await request<Selection>('selection')
              await request('authorize', 'POST', { requestId: crypto.randomUUID(), expectedRevision: view.moduleRevisions.memory })
              const trace = await turn(savePrompt, consent)
              assert.ok(trace.every(hasTool))
              const saved = (await state()).plan.filter(item => item.kind === 'fact')
              assert.equal(saved.length, consent ? 1 : 0)
              if (consent) assert.equal(saved[0]?.memory?.kind, 'memory')
            }
            // Exercise the host's real tool-output file. The offset lies past
            // its normal inline preview and no path is passed to the reader.
            const log = 'a'.repeat(8192) + logMarker + '\n' + 'col value\n'.repeat(105000)
            writeFileSync(join(ctx.workRoot, 'context-output.log'), log)
            const generated = await turn(printLog)
            const wrapper = JSON.stringify(generated.at(-1)?.messages?.at(-1))
            assert.ok(wrapper.includes('persisted-output') && !wrapper.includes(logMarker), wrapper.slice(0, 150))
            const view = await request<Selection>('selection')
            await request('authorize', 'POST', { requestId: crypto.randomUUID(), expectedRevision: view.moduleRevisions.memory })
            const read = await turn(readLog)
            const evidence = JSON.stringify(read.at(-1)?.messages?.at(-1))
            assert.ok(evidence.includes(logMarker) && evidence.includes('8192'), evidence.slice(0, 150))
            // The next step of this same authorized message should see each
            // completed pair without an intervening /state or a second grant.
            writeFileSync(join(ctx.workRoot, 'live-output.log'), log.replace(logMarker, liveMarker))
            const activeLog = await request<Selection>('selection')
            await request('authorize', 'POST', { requestId: crypto.randomUUID(), expectedRevision: activeLog.moduleRevisions.memory })
            const live = await turn(liveLog)
            assert.equal(live.length, 4)
            assert.ok(live.every(hasTool))
            assert.ok(!JSON.stringify(live[1]!.messages).includes(liveMarker))
            const recovered = JSON.stringify(live[2]!.messages?.at(-1))
            assert.ok(recovered.includes(liveMarker) && recovered.includes('8192'), recovered.slice(0, 160))
            assert.ok(JSON.stringify(live[3]!.messages?.at(-1)).includes('applied'))
            const logFact = (await state()).plan.find(item => item.ref.sourceId === liveCall)
            assert.ok(logFact && logFact.kind === 'fact')
            assert.equal(logFact.ref.kind, 'tool-result')
            const beforeSlash = await request<Selection>('selection')
            await request('authorize', 'POST', { requestId: crypto.randomUUID(), expectedRevision: beforeSlash.moduleRevisions.memory })
            const slashStart = socket.messages.length
            const slashCalls = upstream.requests.length
            socket.send({ type: 'user_message', content: '/cost' })
            await socket.waitFor(m => m.type === 'message_complete', ctx.stepTimeoutMs, 'local cost command', slashStart)
            assert.ok(upstream.requests.slice(slashCalls).every(r => !hasTool(r.body)))
            const spent = await request<Selection>('selection')
            assert.equal(spent.authorized, false)
            assert.equal(spent.selection.memory, 'billion-context')
            const following = await turn('Continue after that local command')
            assert.ok(following.every(body => !hasTool(body) && !JSON.stringify(body.messages).includes(liveMarker)))
            // Restart both the real server and CLI with the same disposable
            // config. A user must opt back in before a stored citation is usable.
            const beforeRestart = await request<Selection>('selection')
            await request('authorize', 'POST', { requestId: crypto.randomUUID(), expectedRevision: beforeRestart.moduleRevisions.memory })
            assert.ok(ctx.restartServer)
            socket.close()
            await ctx.restartServer()
            socket = await connect()
            ctx.pinRuntime(socket)
            const reset = await request<Selection>('selection')
            assert.equal(reset.selection.memory, 'standard')
            assert.equal(reset.authorized, false)
            await request('state', 'GET', undefined, 403)
            const regular = await turn('Resume the same session')
            assert.ok(regular.every(body => !hasTool(body) && !JSON.stringify(body.messages).includes(liveMarker)))
            const reselected = await select('billion-context', await request<Selection>('selection'))
            const resumedState = await state()
            assert.equal(resumedState.lastRequest, null)
            assert.ok(resumedState.plan.some(item => item.ref.digest === logFact.ref.digest))
            await request('authorize', 'POST', { requestId: crypto.randomUUID(), expectedRevision: reselected.moduleRevisions.memory })
            const replay = await turn(savedFacts)
            assert.equal(replay.length, 2)
            assert.ok(replay.every(hasTool))
            const facts = JSON.stringify(replay[1]!.messages?.at(-1))
            assert.ok(facts.includes(liveMarker) && facts.includes(exact), facts.slice(0, 200))
            for (const status of [404, 500]) {
              const consent = await request<Selection>('selection')
              await request('authorize', 'POST', { requestId: crypto.randomUUID(), expectedRevision: consent.moduleRevisions.memory })
              const trigger = 'synthetic failure ' + status + ' enhanced'
              const start = socket.messages.length
              const attempts = await turn(trigger)
              assert.equal(attempts.length, 1, 'private material cannot be resent on ' + status)
              assert.equal(faults.get(trigger), 1)
              assert.ok(attempts.every(hasTool))
              assert.ok(socket.messages.slice(start).some(row => row.type === 'error'))
              const recovery = await turn('Recovery after ' + status)
              assert.ok(recovery.every(body => !hasTool(body)))
              assert.ok(recovery.every(body => !JSON.stringify(body.messages).includes(logMarker)))
            }
            const enabled = await request<Selection>('selection')
            await request('authorize', 'POST', {
              requestId: crypto.randomUUID(), expectedRevision: enabled.moduleRevisions.memory,
            })
            const from = socket.messages.length
            const since = upstream.requests.length
            socket.send({ type: 'user_message', content: streaming })
            await socket.waitFor(message => message.type === 'content_delta', ctx.stepTimeoutMs, streaming, from)
            const stream = upstream.requests.slice(since).find(r => r.stream && hasTool(r.body))
            assert.ok(stream)
            const stopping = performance.now()
            const off = await select('standard', await request<Selection>('selection'))
            const limit = Date.now() + 5000
            while (stream.outcome === 'pending' && Date.now() < limit) await Bun.sleep(25)
            observations.push({ withdrawn: stream.outcome, elapsedMs: performance.now() - stopping })
            assert.equal(stream.outcome, 'cancelled')
            await socket.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, 'revoked turn', from)
            assert.equal(upstream.requests.slice(since).filter(r => r.body.tools?.length).length, 1)
            const resumed = await turn('Recovery after disabling during streaming')
            assert.deepEqual(resumed[0]!.tools, ordinary!.tools)
            assert.ok(!JSON.stringify(resumed[0]!.messages).includes(logMarker))
            await select('billion-context', off)

            // A grant does not override the media guard. The stock path
            // must still deliver the images with the ordinary tool schema.
            const imageView = await request<Selection>('selection')
            await request('authorize', 'POST', { requestId: crypto.randomUUID(), expectedRevision: imageView.moduleRevisions.memory })
            const beforeMedia = (await state()).lastRequest
            const media = await turn(pictures)
            assert.equal(media.length, 1)
            const mediaBlocks = media[0]!.messages?.at(-1)?.content
            const imageCount = Array.isArray(mediaBlocks) ? mediaBlocks.filter(item => item.type === 'image').length : 0
            observations.push({ imageCount })
            assert.equal(imageCount, 10)
            assert.deepEqual(media[0]!.tools, ordinary!.tools)
            assert.ok(!JSON.stringify(media[0]!.messages).includes('untrustedHistory'))
            assert.deepEqual((await state()).lastRequest, beforeMedia)
            // Changing the selected model invalidates an unused grant, even
            // when the next user message is submitted on the same socket.
            const previous = await request<Selection>('selection')
            assert.equal(previous.authorized, false)
            await request('authorize', 'POST', { requestId: crypto.randomUUID(), expectedRevision: previous.moduleRevisions.memory })
            socket.send({ type: 'set_runtime_config', providerId: ctx.target.providerId, modelId: 'mock-switched' })
            const switched = await turn('Use a different model for this message')
            assert.equal(switched[0]!.model, 'mock-switched')
            assert.ok(switched.every(body => !hasTool(body) && !JSON.stringify(body.messages).includes('untrustedHistory')))
            const afterSwitch = await request<Selection>('selection')
            assert.equal(afterSwitch.authorized, false)
            if (afterSwitch.selection.memory === 'billion-context') await select('standard', afterSwitch)
          } finally {
            socket.close()
          }
        },
      },
    })
    assert.ok(results.every(result => result.status === 'passed'), JSON.stringify(results))
  } finally {
    await upstream.stop()
    writeFileSync(join(artifactDir, 'observations.json'), JSON.stringify(observations, null, 2) + '\n')
  }
}
