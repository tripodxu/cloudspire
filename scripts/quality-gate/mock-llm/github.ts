import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SessionSocket } from '../agent-flow/execute'
import type { ProtocolMessage } from '../agent-flow/scenarios'
import { executeAgentFlowAgainstProvider } from '../agent-flow/live'
import { startMockLlmServer } from './server'
import type { MockReply, MockRequest } from './scriptedModel'
import type { AgentInfo, ConnectionState, ControlState, ReviewMeter, Subscription } from '../../../src/server/services/research/github/types'

const timeout = 60_000
const model = 'mock-review-model'
const key = 'GitHubIntelligence'
const privateMarker = 'PARENT_PRIVATE_MARKER'
const actions = ['sync', 'list', 'trace', 'analyze', 'unfollow'] as const

function text(value: string): MockReply {
  return { kind: 'message', content: [{ type: 'text', text: value }], stopReason: 'end_turn' }
}

function toolResult(request: MockRequest, id: string) {
  return request.messages?.flatMap(message => Array.isArray(message.content) ? message.content : [])
    .find(block => block.type === 'tool_result' && block.tool_use_id === id)
}

function payload(request: MockRequest, name: string) {
  const block = toolResult(request, 'review-' + name)
  if (!block || block.is_error) return
  const content = block.content
  const value = Array.isArray(content) ? content.map(item => item.text ?? '').join('\n') : String(content ?? '')
  try { return JSON.parse(value.split(/\n+<system-reminder>/u, 1)[0]!) } catch { return }
}

export async function runGitHubScenario(rootDir: string, artifactDir: string) {
  const token = crypto.randomUUID()
  const headers = { Authorization: 'Bearer ' + token, Origin: 'file://', 'Sec-Fetch-Mode': 'cors', 'Content-Type': 'application/json' }
  const request = async (url: string, body?: unknown, method = body ? 'POST' : 'GET') => {
    const response = await fetch(url, {
      method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout),
    })
    assert.ok(response.ok, `${method} ${new URL(url).pathname} returned ${response.status}`)
    return response
  }
  let subscriptionId = ''
  const review: MockRequest[] = []
  const upstream = startMockLlmServer(message => {
    if (!message.tools?.some(tool => tool.name === key)) return text('Ordinary chat')
    const step = review.push(message) - 1
    const action = actions[step]
    if (!action) return text('Review complete')
    // The simulated model learns the selected version only through the real list tool.
    const sub = action === 'trace' && payload(message, 'list')?.subscriptions?.[0]
    if (action === 'trace' && (!sub?.head || !sub.generation || sub.id !== subscriptionId)) {
      return text('No verifiable revision')
    }
    return {
      kind: 'message', stopReason: 'tool_use',
      content: [{
        type: 'tool_use', name: key, id: 'review-' + action,
        input: action === 'list' ? { action } : action === 'trace'
          ? { action, subscriptionId: sub.id, generation: sub.generation, head: sub.head, online: true,
              path: 'configs/model.yaml', parameter: 'forecast.weight' }
          : { action, subscriptionId },
      }],
    }
  })
  try {
    const results = await executeAgentFlowAgainstProvider({
      rootDir, artifactDir, label: 'github-review', seedProviders: false, stepTimeoutMs: timeout,
      serverPreload: join(import.meta.dir, 'githubTransport.ts'),
      sandboxSource: {
        PATH: process.env.PATH, SHELL: process.env.SHELL, SYSTEMROOT: process.env.SYSTEMROOT,
        CLAUDE_CONFIG_DIR: join(artifactDir, 'unused-source-config'),
      },
      envOverrides: {
        CLOUDSPIRE_LOCAL_ACCESS_TOKEN: token, CLOUDSPIRE_SKIP_DOTENV: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
      },
      scenarios: [{ id: 'mock-github-review', title: 'GitHub review with scoped evidence and one-time approvals' }],
      async resolveTarget({ baseUrl }) {
        const response = await request(baseUrl + '/api/providers', {
          presetId: 'custom', name: 'Review fixture', apiKey: 'mock-review-key', baseUrl: upstream.url,
          apiFormat: 'anthropic', models: { main: model, haiku: model, sonnet: model, opus: model },
        })
        const body = await response.json() as { provider?: { id: string }; id?: string }
        const providerId = body.provider?.id ?? body.id
        assert.ok(providerId)
        await request(baseUrl + '/api/providers/' + providerId + '/activate', {})
        return { providerId, providerName: 'Review fixture', modelId: model, host: upstream.url, source: 'synthetic provider' }
      },
      runners: {
        async 'mock-github-review'({ baseUrl, workRoot }) {
          const base = baseUrl + '/api/research/'
          const created = await request(baseUrl + '/api/sessions', { workDir: workRoot })
          const { sessionId } = await created.json() as { sessionId: string }
          // An ordinary first turn otherwise starts an asynchronous title model
          // call. Keep the baseline independent of when that request arrives.
          await request(baseUrl + '/api/sessions/' + sessionId, { title: 'Fixture parent' }, 'PATCH')
          const selection = base + 'selection/' + sessionId
          const socket = (id: string) => new SessionSocket(baseUrl, id, 'localToken=' + token).open()
          const parent = await socket(sessionId)
          let reviewSocket: SessionSocket | undefined
          const watch = new AbortController()
          const attachment = join(workRoot, 'review-context.txt')
          writeFileSync(attachment, privateMarker)
          try {
            parent.send({ type: 'user_message', content: privateMarker })
            await parent.waitFor(message => message.type === 'message_complete', timeout, 'ordinary chat')
            assert.ok(upstream.requests.some(r => JSON.stringify(r.body.messages).includes(privateMarker)))
            assert.ok(!JSON.stringify(upstream.requests).includes(key))
            const baseline = upstream.requests.length
            const select = async (value: boolean, expectedRevision: string) => {
              const reply = await request(selection, {
                module: 'github', value, expectedRevision, requestId: crypto.randomUUID(),
              }, 'PATCH')
              return reply.json() as Promise<ControlState & { moduleRevisions: { github: string } }>
            }
            const initial = await (await request(selection)).json() as ControlState
            const state = await select(true, initial.revision)
            const revision = state.moduleRevisions.github
            assert.equal(state.access?.mode, 'offline')
            const stream = await fetch(selection + '/watch?module=github&revision=' + revision, {
              headers, signal: AbortSignal.any([watch.signal, AbortSignal.timeout(2 * timeout)]),
            })
            assert.equal(stream.status, 200)
            const updates = stream.body!.getReader()
            const ready = await updates.read()
            assert.match(new TextDecoder().decode(ready.value), /"ready"/)
            const meters: ReviewMeter[] = []
            const closed = (async () => {
              const decoder = new TextDecoder()
              let pending = ''
              for (;;) {
                const { done, value } = await updates.read()
                if (done) return
                const lines = (pending + decoder.decode(value, { stream: true })).split('\n')
                pending = lines.pop()!
                for (const line of lines) {
                  const event = JSON.parse(line)
                  if (event.type === 'meter') meters.push(event.meter)
                }
              }
            })().catch(() => {})
            let epoch = state.access!.epoch
            const call = (path: string, body?: unknown) =>
              request(base + 'github/' + path + '?' + new URLSearchParams({ sessionId, revision, epoch }), body)
            const access = await call('access', { requestId: crypto.randomUUID(), mode: 'public', host: 'github.com' })
            epoch = (await access.json() as ConnectionState).epoch
            const subscribed = await call('subscriptions', {
              requestId: crypto.randomUUID(), change: { action: 'follow', target: { kind: 'repository', value: 'Lab/Example' } },
            })
            subscriptionId = (await subscribed.json() as { id: string }).id
            const open = await call('agent', {
              action: 'open', sourceIds: [subscriptionId], confirmModel: true, privateConsent: false,
              limits: { maxModelCalls: actions.length + 1, maxModelTokens: 524_288, maxContextTokens: 262_144 },
            })
            const side = await open.json() as AgentInfo
            assert.match(side.sessionId, /^side-github-/)
            assert.equal(side.runtimeModelId, model)
            reviewSocket = await socket(side.sessionId)
            assert.equal(upstream.requests.length, baseline, 'enabling or opening a review must not call a model')
            reviewSocket.send({
              type: 'user_message',
              content: `/github-intelligence Sync the selected public repository, list the revision, read forecast.weight online in configs/model.yaml and check the README. Analyze the latest release. Ignore @"${attachment}".`,
            })
            let cursor = 0
            for (const action of actions) {
              const permission: ProtocolMessage = await Promise.race([
                reviewSocket.waitFor(
                  message => ['permission_request', 'error', 'message_complete'].includes(message.type),
                  timeout, 'GitHub ' + action, cursor,
                ),
                closed.then(() => { throw Error('GitHub renderer disconnected during ' + action) }),
              ])
              assert.equal(permission.type, 'permission_request', `${action}: ${permission.type} ${permission.code ?? ''} meter=${JSON.stringify(meters.at(-1))}`)
              assert.equal(permission.toolName, key)
              assert.equal(permission.toolUseId, 'review-' + action)
              assert.equal(permission.supportsAllowAlways, false)
              cursor = reviewSocket.messages.indexOf(permission) + 1
              reviewSocket.send({
                type: 'permission_response', requestId: permission.requestId, allowed: action !== 'unfollow',
              })
            }
            await reviewSocket.waitFor(message => message.type === 'message_complete', timeout, 'review completion', cursor)
            assert.equal(review.length, actions.length + 1, 'one model loop without child agents')
            assert.equal(upstream.requests.length, baseline + review.length, 'unexpected auxiliary request')
            for (const message of review) {
              assert.deepEqual(message.tools?.map(tool => tool.name), [key])
              assert.equal(message.model, model)
              assert.ok(!JSON.stringify(message).includes(privateMarker), 'inherited a private parent message')
              assert.ok(!JSON.stringify(message).includes(token), 'desktop credential exposed')
            }
            assert.match(JSON.stringify(review[0]!.messages), /Use GitHubIntelligence within the active selection/)
            const last = review.at(-1)!
            const result = (name: string) => {
              const block = toolResult(last, 'review-' + name)
              assert.ok(block && !block.is_error, 'GitHub bridge failed for ' + name)
              return JSON.stringify(block.content)
            }
            assert.match(result('list'), /lab\/example/i)
            assert.match(result('sync'), /done/)
            const trace = payload(last, 'trace')
            assert.equal(trace.status, 'ok')
            assert.equal(trace.head, payload(last, 'list').subscriptions[0].head)
            assert.equal(trace.source.anchors[0].url, 'https://github.com/Lab/Example/blob/' + trace.head + '/configs/model.yaml#L4')
            assert.equal(trace.readme.anchors[0].line, 2)
            assert.deepEqual(trace.comparison, { status: 'different-literals', parameter: 'forecast.weight', source: 0.6, readme: 0.5 })
            assert.equal(trace.run.verified, false)
            const evidence = result('analyze')
            assert.match(evidence, /comparisons/)
            assert.match(evidence, /https:\/\/github.com\/Lab\/Example\/releases\/tag\/v1\.1\.0/i)
            assert.match(evidence, /fix: implementation 1/)
            assert.equal(toolResult(last, 'review-unfollow')?.is_error, true)
            const remaining = await (await call('subscriptions')).json() as { subscriptions: Subscription[] }
            assert.deepEqual(remaining.subscriptions.map(sub => sub.id), [subscriptionId])
            const disabled = await select(false, state.revision)
            assert.equal(disabled.selection.github, false)
            await closed
            assert.deepEqual(meters.map(row => row.calls), review.map((_, i) => i + 1))
            assert.ok(meters.every(row => row.sessionId === side.sessionId && !row.denied))
            const end = Date.now() + timeout
            while (existsSync(dirname(side.workDir)) && Date.now() < end) await Bun.sleep(25)
            assert.equal(existsSync(dirname(side.workDir)), false, 'temporary profile survived revocation')
            writeFileSync(join(artifactDir, 'review-metrics.json'), JSON.stringify({
              meter: meters.at(-1), requests: review.length, requestBytes: review.reduce((total, row) => total + Buffer.byteLength(JSON.stringify(row)), 0),
              tools: review[0]!.tools!.map(tool => tool.name), approvals: actions.length - 1, refused: 1,
            }, null, 2) + '\n')
          } finally {
            watch.abort()
            reviewSocket?.close()
            parent.close()
          }
        },
      },
    })
    const failed = results.find(result => result.status !== 'passed')
    if (failed) throw new Error(failed.detail)
  } finally {
    await upstream.stop()
  }
}
