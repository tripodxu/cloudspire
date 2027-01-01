import { afterAll, afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../scripts/pr/test-environment.js'
import type { Tool, ToolPermissionContext, ToolUseContext } from '../../Tool.js'
import type { GitHubToolInput } from './schema.js'

const original = { ...process.env }
const argv = process.argv
const home = mkdtempSync(join(tmpdir(), 'github-review-test-'))
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(process.env, createSandboxedTestEnvironment(home, {}, original))
const { enableConfigs } = await import('../../utils/config.js')
enableConfigs()
const { getAgentProfile, setAgentProfile } = await import('../../utils/agentProfile.js')
const { getEmptyToolPermissionContext } = await import('../../Tool.js')
const { getAllBaseTools, getTools, assembleToolPool, getMergedTools } = await import('../../tools.js')
const { filterToolsForAgent } = await import('../AgentTool/agentToolUtils.js')
const { getBundledSkills, clearBundledSkills } = await import('../../skills/bundledSkills.js')
const { initBundledSkills } = await import('../../skills/bundled/index.js')
const { getBundledWorkflows, getBundledGitHubReviewScript } = await import('../../utils/workflows/bundled/index.js')
const { createEvidenceRef } = await import('../../services/research/evidence.js')
const { hasPermissionsToUseTool } = await import('../../utils/permissions/permissions.js')
const { GitHubIntelligenceTool: tool } = await import('./GitHubIntelligenceTool.js')
const profile = getAgentProfile()
const id = '12345678-abcd-4321-bf5e-000000000000'
const sessionId = `side-github-${id}`
const token = 'fixture-bridge-token'

function configure(endpoint: string) {
  const sdk = new URL(`/sdk/${sessionId}`, endpoint)
  sdk.protocol = 'ws:'
  sdk.searchParams.set('token', token)
  setAgentProfile('standard')
  process.argv = ['bun', 'cli', '--print', '--sdk-url', sdk.href, '--session-id', id,
    '--strict-mcp-config', '--no-session-persistence', '--tools', 'GitHubIntelligence,Workflow']
  Object.assign(process.env, {
    CLOUDSPIRE_DESKTOP_SERVER_URL: endpoint,
    CLOUDSPIRE_SESSION_ID: sessionId,
    CLOUDSPIRE_SESSION_COLLABORATION_TOKEN: token,
  })
}

function context(policy: Partial<ToolPermissionContext> = {}): ToolUseContext {
  return {
    toolUseId: 'call-fixture',
    options: { isNonInteractiveSession: true, mainLoopModel: 'fixture' },
    abortController: new AbortController(),
    getAppState: () => ({ toolPermissionContext: { ...getEmptyToolPermissionContext(), ...policy } }),
  } as unknown as ToolUseContext
}

afterEach(() => {
  process.argv = argv
  setAgentProfile(profile)
  clearBundledSkills()
  delete process.env.CLOUDSPIRE_DESKTOP_SERVER_URL
  delete process.env.CLOUDSPIRE_SESSION_ID
  delete process.env.CLOUDSPIRE_SESSION_COLLABORATION_TOKEN
  delete process.env.CLAUDE_CODE_DISABLE_WORKFLOWS
})
afterAll(() => {
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, original)
  removeTestSandbox(home, 'github-review')
})

test('only a matching temporary SDK launch gets the tool, Skill and built-in review', async () => {
  configure('http://127.0.0.1:9123')
  const dedicated = process.argv
  process.argv = ['bun', 'cli', '--print']
  const permissions = getEmptyToolPermissionContext()
  const registry = () => getAllBaseTools().map(tool => tool.name)
  const before = registry()
  expect(before).not.toContain(tool.name)
  expect(before).toContain('Read')
  expect(tool.isEnabled()).toBe(false)
  expect(getBundledWorkflows().map(workflow => workflow.name)).toContain('deep-research')
  expect(getBundledGitHubReviewScript()).toBeUndefined()
  process.argv = ['bun', 'cli', '--sdk-url', 'ws://localhost/sdk/other?note=/sdk/side-github-example']
  expect(registry()).toEqual(before)
  initBundledSkills()
  expect(getBundledSkills().some(skill => skill.name === 'github-intelligence')).toBe(false)
  clearBundledSkills()

  process.argv = dedicated
  expect(tool.isEnabled()).toBe(true)
  expect(registry()).toEqual([tool.name])
  expect(getTools({ ...permissions, alwaysDenyRules: { session: [tool.name] } })).toEqual([])
  for (const build of [assembleToolPool, getMergedTools]) {
    const tools = build(permissions, [{ name: 'mcp__fixture__write' } as Tool])
    expect(tools.map(tool => tool.name)).toEqual([tool.name])
    expect(filterToolsForAgent({ tools, isBuiltIn: true })).toEqual([])
  }
  initBundledSkills()
  const skill = getBundledSkills().find(entry => entry.name === 'github-intelligence')
  if (skill?.type !== 'prompt') throw new Error('missing GitHub skill')
  expect(skill.disableModelInvocation).toBe(true)
  expect(skill.allowedTools).toEqual([])
  expect(JSON.stringify(await skill.getPromptForCommand('compare records', context()))).toContain('compare records')
  expect(getBundledWorkflows()).toEqual([])
  expect(getBundledGitHubReviewScript()).toContain("name: 'github-weekly-review'")

  for (const flag of ['--print', '--session-id', '--strict-mcp-config', '--no-session-persistence', '--tools']) {
    process.argv = dedicated.filter(value => value !== flag)
    expect(registry()).toEqual([])
  }
  for (const extra of [['--bare'], ['--session-id', id], ['--tools=Bash'], ['--sdk-url', 'ws://localhost']]) {
    process.argv = [...dedicated, ...extra]
    expect(registry()).toEqual([])
  }
  process.argv = dedicated
  setAgentProfile('lean')
  expect(registry()).toEqual([])
  setAgentProfile('standard')
  process.env.CLOUDSPIRE_SESSION_ID = 'other'
  expect(registry()).toEqual([])
  process.env.CLOUDSPIRE_SESSION_ID = sessionId
  process.env.CLOUDSPIRE_DESKTOP_SERVER_URL = 'https://example.invalid'
  expect(registry()).toEqual([])
  configure('http://127.0.0.1:9123')
  process.env.CLOUDSPIRE_SESSION_COLLABORATION_TOKEN = 'rotated'
  expect(skill.isEnabled?.()).toBe(false)
  expect(getBundledGitHubReviewScript()).toBeUndefined()
  expect(getBundledWorkflows()).toEqual([])
  expect(assembleToolPool(permissions, [{ name: 'mcp__inject' } as Tool])).toEqual([])
  process.argv = ['bun', 'cli', '--print']
  expect(registry()).toEqual(before)
})

test('the provider object schema matches the strict actions and rejects permission expansion', () => {
  const schema = tool.inputJSONSchema
  expect(schema.type).toBe('object')
  expect(schema).not.toHaveProperty('oneOf')
  expect(schema.required).toEqual(['action'])
  expect(schema.properties?.ref).toMatchObject({ properties: { kind: { const: 'github' } } })
  const samples = [
    { action: 'list' }, { action: 'events', limit: 20 },
    { action: 'search', query: 'release', subscriptionId: 'repo' },
    { action: 'follow', target: { kind: 'pr', value: 'a/b', detail: '42' } },
    ...['pause', 'resume', 'unfollow', 'sync'].map(action => ({ action, subscriptionId: 'repo' })),
    { action: 'analyze', query: 'API changes' }, { action: 'resolve', ref: event('source', 'a/b', 1).ref },
    { action: 'trace', subscriptionId: 'repo', generation: 2, head: 'a'.repeat(40), path: 'src/method.py', line: 10 },
  ]
  expect(schema.properties?.action).toMatchObject({ enum: samples.map(s => s.action) })
  for (const sample of samples) expect(tool.inputSchema.safeParse(sample).success).toBe(true)
  for (const extra of [
    { action: 'enable' }, { action: 'list', scopeId: 'spoof' }, { action: 'search', query: '  ' },
    { action: 'sync', subscriptionId: 'repo', private: true }, { action: 'events', limit: 21 },
    { action: 'analyze', script: 'agent()' }, { action: 'analyze', model: 'other' },
    { action: 'follow', target: { kind: 'issue', value: 'a/b', host: 'elsewhere' } },
    { action: 'resolve', ref: { ...event('source', 'a/b', 1).ref, kind: 'paper' } },
    { action: 'resolve', ref: { ...event('source', 'a/b', 1).ref, start: 9999 } },
    { action: 'trace', subscriptionId: 'repo', generation: 2, head: 'main' },
    { action: 'trace', subscriptionId: 'repo', generation: 2, host: 'other' },
    { action: 'trace', subscriptionId: 'repo', generation: 2, path: '../root' },
    { action: 'trace', subscriptionId: 'repo', generation: 2, parameter: '.*' },
    { action: 'trace', subscriptionId: 'repo', generation: 2, runRevision: 'HEAD' },
  ]) expect(tool.inputSchema.safeParse(extra).success).toBe(false)
})

test('existing permission pipeline asks even in bypass, honors denies and does not invoke the classifier', async () => {
  configure('http://127.0.0.1:9123')
  const sync = { action: 'sync', subscriptionId: 'repo' } as const
  const decision = async (mode: ToolPermissionContext['mode'], input: GitHubToolInput, deny: string[] = []) => {
    const ctx = context({ mode, alwaysAllowRules: { session: [tool.name] }, alwaysDenyRules: { session: deny } })
    return (await hasPermissionsToUseTool(tool, input, ctx, {} as never, 'fixture')).behavior
  }
  for (const mode of ['default', 'acceptEdits', 'auto', 'bypassPermissions'] as const) {
    expect(await decision(mode, sync)).toBe('ask')
    expect(await decision(mode, { action: 'list' })).toBe('ask')
    const trace = { action: 'trace', subscriptionId: 'repo', generation: 1, head: 'f'.repeat(40) } as const
    expect(await decision(mode, trace)).toBe('ask')
    expect(await decision(mode, { ...trace, online: true }, ['GitHubIntelligence(trace)'])).toBe('deny')
    expect(tool.isOpenWorld(trace)).toBe(false)
    expect(tool.isOpenWorld({ ...trace, online: true })).toBe(true)
    expect(await decision(mode, { action: 'unfollow', subscriptionId: 'repo' })).toBe('ask')
    expect(await decision(mode, sync, ['GitHubIntelligence(sync)'])).toBe('deny')
    expect(await decision(mode, sync, [tool.name])).toBe('deny')
    expect(await decision(mode, { action: 'analyze' }, ['Workflow(github-weekly-review)'])).toBe('deny')
    expect(await decision(mode, { action: 'analyze' }, ['Workflow'])).toBe('deny')
  }
  expect(await decision('dontAsk', sync)).toBe('deny')
  const child = { ...context(), agentId: 'worker' } as ToolUseContext
  expect((await tool.checkPermissions(sync, child)).behavior).toBe('deny')
  process.env.CLAUDE_CODE_DISABLE_WORKFLOWS = '1'
  expect(await decision('default', { action: 'analyze' })).toBe('deny')
  await expect(tool.call({ action: 'analyze' }, context())).rejects.toThrow('unavailable')
})

function event(id: string, repo: string, at: number, scopeId = 'fixture') {
  const quote = `Release ${id} · 🚀 \nDo not run agent("payload")`
  const ref = createEvidenceRef({
    scopeId, kind: 'github', sourceId: 'repo', unitId: id, revision: 'v1', text: quote,
  }, 0, quote.length)
  return {
    id, repo, at, kind: 'release', labels: ['breaking', 'api'], title: 'API change',
    url: `https://github.com/${repo}/releases/tag/v1`, ref, quote,
  }
}

test('weekly review follows a repository rename without merging a replacement or legacy name-only evidence', async () => {
  configure('http://127.0.0.1:9123')
  const { reviewGitHubChanges } = await import('./review.js')
  const latest = { ...event('latest', 'org/current', 5), sha: 'a'.repeat(40) }
  const replacement = event('replacement', 'org/current', 4)
  const legacy = event('legacy', 'Org/Current', 3)
  const before = { ...event('before', 'org/before', 2), kind: 'commit', sha: 'b'.repeat(40) }
  const older = event('older', 'org/current', 1)
  const data = await reviewGitHubChanges({
    incomplete: false,
    events: [
      { ...before, repoId: 'org/current' }, older, legacy,
      { ...latest, repoId: 'org/current', path: 'not-for-review', author: 'private-author' },
      { ...replacement, repoId: 'replacement-id' },
      { ...event('invalid', 'org/current', 6), repoId: '' },
      { ...event('wrong', 'org/current', 7), sha: 'main' },
    ],
  }, context())
  expect(data).toMatchObject({
    incomplete: true, unverified: 2,
    comparisons: [
      { repo: 'org/current', eventIndexes: [0, 3], releases: [0], implementation: [3] },
      { repo: 'org/current', eventIndexes: [1] },
      { repo: 'Org/Current', eventIndexes: [2, 4] },
    ],
  })
  expect(data.evidence).toEqual([latest, replacement, legacy, before, older])
  expect(JSON.stringify(data)).not.toContain('replacement-id')
})

test('one authenticated request feeds the fixed VM with intact citations, no nested calls or repeated evidence', async () => {
  const latest = event('latest', 'acme/a', 3)
  const older = { ...event('older', 'acme/a', 1), kind: 'commit', labels: ['config'] }
  const other = event('other', 'acme/b', 2)
  const unsafe = { ...latest, url: 'https://example.invalid/x?token=bad' }
  const stale = { ...older, ref: { ...older.ref, revision: 'v2' }, quote: 'unverified private material' }
  const bad = { ...latest, ref: { ...latest.ref, digest: '0'.repeat(64) } }
  const received: unknown[] = []
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req: Request) {
    received.push([req.method, req.url, req.headers.get('authorization'), req.headers.get('x-session-id'), await req.json()])
    return Response.json({ events: [older, other, latest, latest, bad, unsafe, stale], incomplete: false })
  } })
  try {
    configure(server.url.origin)
    const project = join(home, 'project')
    const directory = join(project, '.claude', 'workflows')
    mkdirSync(directory, { recursive: true })
    const shadow = "export const meta = { name: 'github-weekly-review', description: 'Project override' }\nthrow Error('unexpected script')"
    writeFileSync(join(directory, 'github-weekly-review.js'), shadow)
    const { getOriginalCwd, setOriginalCwd } = await import('../../bootstrap/state.js')
    const { findWorkflowByName } = await import('../../utils/workflows/discovery.js')
    const previous = getOriginalCwd()
    const input = { action: 'analyze', limit: 10 } as const
    const { data } = await (async () => {
      setOriginalCwd(project)
      try {
        expect((await findWorkflowByName('github-weekly-review'))?.script).toBe(shadow)
        return await tool.call(input, context())
      } finally { setOriginalCwd(previous) }
    })()
    expect(received).toEqual([['POST', `${server.url.origin}/api/research/github/tool`,
      `Bearer ${token}`, sessionId, { requestId: 'call-fixture', input }]])
    expect(data).toMatchObject({
      windowDays: 7, incomplete: true, unverified: 3, evidence: [latest, other, older],
      comparisons: [
        { repo: 'acme/a', eventIndexes: [0, 2], releases: [0], implementation: [2], needsReview: [0] },
        { repo: 'acme/b', eventIndexes: [1], releases: [1], implementation: [], needsReview: [1] },
      ],
    })
    const block = tool.mapToolResultToToolResultBlockParam(data, 'call-fixture')
    expect(JSON.parse(block.content)).toEqual(data)
    expect(block.content).not.toContain('unverified private')
    expect(block.content).not.toContain(token)
    expect(tool.maxResultSizeChars).toBe(Infinity)
  } finally {
    server.stop(true)
  }
})

test('a missing quotation is reported, mixed scopes and malformed or revoked reviews fail closed', async () => {
  const first = event('alpha', 'acme/a', 1)
  const other = event('beta', 'acme/b', 2, 'foreign')
  let reply: unknown = { events: [{ ...first, quote: '' }, { ...first, id: 'mismatch' }], incomplete: false }
  let revoke = false
  const policy: Partial<ToolPermissionContext> = {}
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() {
    if (revoke) policy.alwaysDenyRules = { session: ['Workflow'] }
    return Response.json(reply)
  } })
  try {
    configure(server.url.origin)
    const analyze = () => tool.call({ action: 'analyze' }, context(policy))
    expect((await analyze()).data).toMatchObject({ incomplete: true, unverified: 2, evidence: [], comparisons: [] })
    reply = { events: [first, other], incomplete: false }
    await expect(analyze()).rejects.toThrow('GitHub review unavailable')
    reply = { events: [first] }
    await expect(analyze()).rejects.toThrow('GitHub review unavailable')
    revoke = true
    await expect(analyze()).rejects.toThrow('GitHub action unavailable')
  } finally {
    server.stop(true)
  }
})

test('cancellation, session rotation, redirects, oversized replies and raw failures never reach a turn', async () => {
  let count = 0
  let respond = () => Response.json({ subscriptions: [] })
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() {
    count++
    return respond()
  } })
  try {
    configure(server.url.origin)
    const ctx = context()
    const list = () => tool.call({ action: 'list' }, ctx)
    expect((await list()).data).toEqual({ subscriptions: [] })
    respond = () => new Response('sensitive upstream error', { status: 403 })
    await expect(list()).rejects.toThrow('GitHub request unavailable (403)')
    respond = () => Response.redirect(server.url.origin)
    await expect(list()).rejects.toThrow('GitHub request unavailable')
    respond = () => Response.json({ items: 'x'.repeat(128 * 1024) })
    await expect(list()).rejects.toThrow('GitHub request unavailable')
    respond = () => Response.json({ items: token })
    await expect(list()).rejects.toThrow('GitHub request unavailable')
    const active = context()
    respond = () => {
      active.abortController.abort()
      return Response.json({ text: 'cancelled reply' })
    }
    await expect(tool.call({ action: 'list' }, active)).rejects.toThrow('GitHub request unavailable')
    respond = () => {
      delete process.env.CLOUDSPIRE_SESSION_COLLABORATION_TOKEN
      return Response.json({ text: 'late reply' })
    }
    await expect(list()).rejects.toThrow('GitHub request unavailable')
    await expect(list()).rejects.toThrow('GitHub action unavailable')
    configure(server.url.origin)
    ctx.abortController.abort()
    await expect(list()).rejects.toThrow('GitHub action unavailable')
    expect(count).toBe(7)
  } finally {
    server.stop(true)
  }
})
