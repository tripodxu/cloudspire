import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../scripts/pr/test-environment.js'

const original = { ...process.env }
const argv = process.argv
const home = mkdtempSync(join(tmpdir(), 'github-dispatch-'))
const env = createSandboxedTestEnvironment(home, {}, original)
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(process.env, env)
const { getAgentProfile, setAgentProfile } = await import('../../utils/agentProfile.js')
const { buildGitHubDispatch, modelEstimate } = await import('./dispatch.js')
const profile = getAgentProfile()
const id = '16667777-1111-4567-8354-123456789012'
const session = 'side-github-' + id
const endpoint = 'http://127.0.0.1:4567'
const token = 'synthetic-only'
const url = 'https://fixture.invalid/v1/messages'
const init = {
  method: 'POST',
  headers: { Authorization: 'Bearer provider-only', 'x-cloudspire-trace-agent-id': 'private' },
  body: JSON.stringify({ messages: [{ role: 'user', content: '重要变更' }], max_tokens: 512 }),
}
const sent: { url: string; init?: RequestInit }[] = []
let onFetch = () => new Response(null, { status: 204 })
let restore: () => void
beforeEach(() => {
  setAgentProfile('standard')
  process.argv = ['bun', 'cli', '--print', '--sdk-url', `ws://127.0.0.1:4567/sdk/${session}?token=${token}`,
    '--session-id', id, '--strict-mcp-config', '--no-session-persistence', '--tools', 'GitHubIntelligence,Workflow']
  Object.assign(process.env, {
    CLOUDSPIRE_DESKTOP_SERVER_URL: endpoint, CLOUDSPIRE_SESSION_ID: session,
    CLOUDSPIRE_SESSION_COLLABORATION_TOKEN: token,
  })
  sent.length = 0
  onFetch = () => new Response(null, { status: 204 })
  const dispatch = async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), init })
    return onFetch()
  }
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(dispatch, {
    preconnect() { throw new Error('Unexpected preconnect') },
  }))
  restore = () => fetch.mockRestore()
})
afterEach(() => {
  restore()
  process.argv = argv
  setAgentProfile(profile)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
})
afterAll(() => {
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, original)
  removeTestSandbox(home, 'github-dispatch')
})

test('bound the final UTF-8 request for each wire protocol and decline missing or ambiguous output limits', () => {
  for (const cap of [
    { max_tokens: 17 }, { max_completion_tokens: 17 }, { max_output_tokens: 17 },
    { generationConfig: { maxOutputTokens: 17 } }, { inferenceConfig: { maxTokens: 17 } },
  ]) {
    const body = JSON.stringify({ ...cap, input: '例子' })
    const expected = { inputBytes: Buffer.byteLength(body), maxOutput: 17 }
    expect(modelEstimate(body)).toEqual(expected)
    expect(modelEstimate(new TextEncoder().encode(body))).toEqual(expected)
  }
  for (const bad of [
    'private echos', undefined, new Uint8Array([255]), JSON.stringify({ input: 'private' }),
    ...[{ max_tokens: null }, { max_tokens: 0 }, { max_tokens: '5' }, { max_tokens: 1.5 },
      { max_tokens: 1, max_output_tokens: 2 }, { max_tokens: 2, n: 2 }, { max_tokens: 5, best_of: 2 },
      { generationConfig: { maxOutputTokens: 1, candidateCount: 2 } }].map(body => JSON.stringify(body)),
  ]) expect(() => modelEstimate(bad)).toThrow('Missing or invalid model output limit')
})

test('every direct retry obtains a fresh local grant, sends only counts and filters upstream echoes', async () => {
  let sends = 0
  const signal = new AbortController().signal
  const run = buildGitHubDispatch(async (input, options) => {
    sends++
    expect(input).toBe(url)
    expect(options?.signal).toBe(signal)
    expect(options?.redirect).toBe('error')
    const headers = new Headers(options?.headers)
    expect(headers.get('authorization')).toBe('Bearer provider-only')
    expect(headers.has('x-session-id')).toBe(false)
    expect(headers.has('x-cloudspire-trace-agent-id')).toBe(false)
    return new Response('private echo', { status: 429, headers: { 'retry-after': '7' } })
  })
  const first = await run(url, { ...init, signal })
  expect(first.status).toBe(429)
  expect(first.headers.get('retry-after')).toBe('7')
  expect(await first.text()).not.toContain('private echo')
  onFetch = () => new Response('private error', { status: 403 })
  const next = await run(url, { ...init, signal })
  expect(next.status).toBe(403)
  expect(next.headers.get('x-should-retry')).toBe('false')
  expect(await next.text()).not.toContain('private error')
  expect(sends).toBe(1)
  expect(sent).toHaveLength(2)
  for (const attempt of sent) {
    expect(attempt.url).toBe(endpoint + '/api/research/github/admit')
    expect(attempt.init).toMatchObject({ method: 'POST', redirect: 'error', proxy: false })
    expect(new Headers(attempt.init?.headers).get('authorization')).toBe('Bearer ' + token)
    expect(new Headers(attempt.init?.headers).get('x-session-id')).toBe(session)
    expect(JSON.parse(String(attempt.init?.body))).toEqual({ inputBytes: Buffer.byteLength(init.body), maxOutput: 512 })
  }
})

test('missing evidence of authorization or cancellation before dispatch fails closed', async () => {
  let sends = 0
  const run = buildGitHubDispatch(async () => { sends++; return new Response() })
  expect((await run(url, { ...init, body: '{}' })).status).toBe(403)
  expect((await run(endpoint + '/proxy/v1/messages', init)).status).toBe(403)
  expect(sent).toHaveLength(0)
  const abort = new AbortController()
  onFetch = () => { abort.abort(); return new Response(null, { status: 204 }) }
  expect((await run(url, { ...init, signal: abort.signal })).status).toBe(403)
  expect(sent[0]?.init?.signal?.aborted).toBe(true)
  onFetch = () => {
    process.env.CLOUDSPIRE_SESSION_COLLABORATION_TOKEN = 'rotated'
    return new Response(null, { status: 204 })
  }
  expect((await run(url, init)).status).toBe(403)
  expect((await run(url, init)).status).toBe(403)
  expect(sent).toHaveLength(2)
  expect(sends).toBe(0)
})

test('only the exact host-managed provider URL receives local credentials and no duplicate admission', async () => {
  const provider = endpoint + '/proxy/providers/fixture'
  Object.assign(process.env, {
    ANTHROPIC_API_KEY: 'proxy-managed', ANTHROPIC_BASE_URL: provider, CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
  })
  const run = buildGitHubDispatch(async () => { throw new Error('must not send directly') })
  for (const target of [url, provider + '/v1/files', provider + '-other/v1/messages', endpoint + '/proxy/v1/messages']) {
    expect((await run(target, init)).status).toBe(403)
  }
  const target = provider + '/v1/messages?beta=true'
  onFetch = () => Response.json({ ok: true })
  const response = await run(target, { ...init, headers: {
    ...init.headers, 'x-claude-code-session-id': 'private', 'x-api-key': 'placeholder',
    'x-cloudspire-output-budget-source': 'default',
  } })
  expect(response.status).toBe(200)
  expect(sent).toHaveLength(1)
  expect(sent[0]?.url).toBe(target)
  expect(sent[0]?.init).toMatchObject({ proxy: false, redirect: 'error', body: init.body })
  const headers = new Headers(sent[0]?.init?.headers)
  expect(headers.get('authorization')).toBe('Bearer ' + token)
  expect(headers.get('x-session-id')).toBe(session)
  for (const key of ['x-api-key', 'x-claude-code-session-id', 'x-cloudspire-output-budget-source', 'x-cloudspire-trace-agent-id']) {
    expect(headers.has(key)).toBe(false)
  }
})
