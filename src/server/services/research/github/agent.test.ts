import { expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import fs, { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../../../scripts/pr/test-environment.js'
import { resetSettingsCache } from '../../../../utils/settings/settingsCache.js'
import type { ServerMessage } from '../../../ws/events.js'

async function eventually(predicate: () => boolean, label: string) {
  const timeout = Date.now() + 10_000
  while (!predicate()) {
    if (Date.now() > timeout) throw new Error(label)
    await Bun.sleep(10)
  }
}

test('GitHub opens only a local, isolated, consent-bound side conversation and drains on revocation', async () => {
  const original = { ...process.env }
  const home = await mkdtemp(join(tmpdir(), 'github-agent-'))
  const managed = join(home, 'managed')
  const local = 'fixture-desktop'
  const cli = join(import.meta.dir, '../../../__tests__/fixtures/mock-sdk-cli.ts')
  const environment = createSandboxedTestEnvironment(home, {
    USER_TYPE: 'ant', CLAUDE_CODE_MANAGED_SETTINGS_PATH: managed,
    CLAUDE_CLI_PATH: cli, CLOUDSPIRE_LOCAL_ACCESS_TOKEN: local,
    GITHUB_TOKEN: 'fixture-github', GH_TOKEN: 'fixture-gh', CLAUDE_DANGEROUS_MODE: '1',
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1',
  })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, environment)
  const cancel = new AbortController()
  let socket: WebSocket | undefined
  let server: ReturnType<typeof Bun.serve> | undefined
  let upstream: ReturnType<typeof Bun.serve> | undefined
  let shutdown: (() => Promise<void>) | undefined
  let restore: (() => void) | undefined
  let clearPolicy: (() => void) | undefined
  try {
    // HOME does not redirect machine policy. Both managed paths are memoized
    // separately and must resolve inside the fixture before the server starts.
    const { getManagedFilePath, getManagedSettingsDropInDir } = await import('../../../../utils/settings/managedPath.js')
    clearPolicy = () => {
      getManagedFilePath.cache.clear?.()
      getManagedSettingsDropInDir.cache.clear?.()
      resetSettingsCache()
    }
    clearPolicy()
    expect(getManagedFilePath()).toBe(managed)
    expect(getManagedSettingsDropInDir()).toBe(join(managed, 'managed-settings.d'))
    await mkdir(managed)
    const project = join(home, 'parent')
    await mkdir(join(project, '.claude'), { recursive: true })
    await writeFile(join(project, '.claude', 'settings.json'), JSON.stringify({
      permissions: { deny: ['GitHubIntelligence(pause)'] },
      env: { GH_TOKEN: 'project-token' },
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'project-hook' }] }] },
    }))
    const runtime = await import('../../../index.js')
    const { ProviderService } = await import('../../providerService.js')
    const { conversationService } = await import('../../conversationService.js')
    const { sessionService } = await import('../../sessionService.js')
    const { getSideChat } = await import('../../sideChatRegistry.js')
    const { submitSessionTurn, submitScheduledTaskTurn } = await import('../../../ws/handler.js')
    const agent = await import('./agent.js')
    shutdown = runtime.stopServerRuntimeForShutdown
    server = runtime.startServer(0, '127.0.0.1')
    const base = `http://127.0.0.1:${server.port}`
    const sends: Upstream[] = []
    upstream = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      async fetch(request: Request) {
        const body = await request.text()
        sends.push({ url: request.url, headers: request.headers, body })
        if (JSON.parse(body).reasoning_effort) {
          return Response.json({ error: {
            param: 'reasoning_effort', message: 'Unrecognized request argument supplied: reasoning_effort. private echo',
          } }, { status: 400 })
        }
        return Response.json({ id: 'fixture', choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })
      },
    })
    const providers = new ProviderService()
    const provider = await providers.addProvider({
      presetId: 'custom', name: 'Fixture', baseUrl: `http://127.0.0.1:${upstream.port}/v1`, apiKey: 'fake-provider',
      apiFormat: 'openai_chat', runtimeKind: 'anthropic_compatible',
      models: { main: 'fixture-review', opus: 'fixture-review', sonnet: 'fixture-review', haiku: 'fixture-review' },
    })
    await providers.activateProvider(provider.id)
    const response = await fetch(base + '/api/sessions', {
      method: 'POST', body: JSON.stringify({ workDir: project }),
      headers: { Authorization: 'Bearer ' + local, 'Content-Type': 'application/json' },
    })
    expect(response.status).toBeLessThan(300)
    const parent = (await response.json() as { sessionId: string }).sessionId
    await expect(agent.openGitHubAgent('side-other', cancel.signal)).rejects.toThrow()
    await expect(agent.openGitHubAgent(parent, AbortSignal.abort())).rejects.toThrow()

    const { getSettingsForSource } = await import('../../../../utils/settings/settings.js')
    const policy = join(managed, 'managed-settings.json')
    await writeFile(policy, JSON.stringify({ env: { FIXTURE_POLICY: 'restricted' } }))
    resetSettingsCache()
    expect(getSettingsForSource('policySettings')?.env?.FIXTURE_POLICY).toBe('restricted')
    await expect(agent.openGitHubAgent(parent, cancel.signal)).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' })
    await writeFile(policy, '{}')
    resetSettingsCache()
    expect(getSettingsForSource('policySettings')).toBeNull()

    let renewals = 0
    const side = await agent.openGitHubAgent(parent, cancel.signal, async signal => {
      signal.throwIfAborted()
      renewals++
    })
    const id = side.sessionId
    const root = dirname(side.workDir)
    expect(id).toStartWith('side-github-')
    expect(getSideChat(id)).toMatchObject({ resumePath: '', resumeAt: '', started: false, parentSessionId: parent })
    expect(side.runtimeProviderId).toBe(provider.id)
    expect(side.runtimeModelId).toBe('fixture-review')
    expect(side.workDir).not.toStartWith(project)
    expect(await readdir(side.workDir)).toEqual([])
    const settings = await readFile(join(root, 'profile', 'settings.json'), 'utf8')
    expect(JSON.parse(settings)).toMatchObject({
      disableAllHooks: true, permissions: { deny: ['GitHubIntelligence(pause)'] },
    })
    expect(settings).not.toContain('project-hook')
    expect(settings).not.toContain('project-token')
    expect(conversationService.hasSession(id)).toBe(false)
    await expect(conversationService.startSession(id, project, 'ws://localhost/sdk/wrong')).rejects.toThrow()
    const endpoint = { serverHost: '127.0.0.1', serverPort: server.port!, messageId: crypto.randomUUID() }
    await expect(submitSessionTurn(id, 'delegated', { ...endpoint, sourceSessionId: parent })).rejects.toThrow()
    await expect(submitScheduledTaskTurn(id, 'scheduled', { ...endpoint, scheduledTask: {} as never })).rejects.toThrow()
    expect((await fetch(base + '/ws/' + id)).status).toBe(403)
    for (const path of ['/api/research/github/tool', '/api/research/github/admit', '/proxy/providers/fixture/v1/messages']) {
      expect((await fetch(base + path, {
        method: 'POST', headers: { Authorization: 'Bearer ' + local, 'X-Session-Id': id },
      })).status).toBe(401)
    }
    expect((await fetch(base + '/api/session-collaboration/send', {
      method: 'POST', headers: { Authorization: 'Bearer ' + local, 'X-Session-Id': id },
    })).status).toBe(403)
    const events: ServerMessage[] = []
    socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws/${id}?localToken=${local}`)
    socket.onmessage = event => events.push(JSON.parse(String(event.data)))
    const send = (message: unknown) => socket!.send(JSON.stringify(message))
    await eventually(() => events.some(event => event.type === 'connected'), 'side connection')
    send({ type: 'prewarm_session' })
    send({ type: 'set_runtime_config', providerId: null, modelId: 'alternate' })
    send({ type: 'set_permission_mode', mode: 'bypassPermissions' })
    send({ type: 'user_message', content: '/other' })
    send({ type: 'user_message', content: 'credential ghp_fakefake' })
    send({ type: 'user_message', content: '!pwd' })
    send({ type: 'user_message', content: 'file', attachments: [{ type: 'file', path: 'project.txt' }] })
    send({ type: 'user_message', content: 'parent', sessionReferences: [{ sessionId: parent }] })
    await eventually(() => events.filter(e => e.type === 'error' && e.code === 'GITHUB_REVIEW_DENIED').length === 7, 'input guards')
    expect(conversationService.hasSession(id)).toBe(false)
    expect(renewals).toBe(0)

    const input = { action: 'sync', subscriptionId: 'repo-test' } as const
    const step = () => send({ type: 'user_message', content: 'MOCK_TOOL ' + JSON.stringify({ tool: 'GitHubIntelligence', input }) })
    const requests = () => events.filter(e => e.type === 'permission_request')
    const completed = () => events.filter(e => e.type === 'message_complete').length
    const spawn = spyOn(Bun, 'spawn')
    restore = () => spawn.mockRestore()
    step()
    await eventually(() => requests().length === 1, 'pending GitHub approval')
    const call = spawn.mock.calls.find((args: readonly unknown[]) => Array.isArray(args[0]) && args[0].includes('--sdk-url'))
    if (!call || !Array.isArray(call[0])) throw new Error('missing SDK launch')
    const args = call[0]
    const child = call[1] as { env: Record<string, string>; cwd: string }
    expect(args).toEqual(expect.arrayContaining([
      '--no-session-persistence', '--strict-mcp-config', '--no-computer-use', '--no-chrome', '--tools', 'GitHubIntelligence,Workflow',
    ]))
    for (const flag of ['--resume', '--fork-session', '--dangerously-skip-permissions', '--add-dir']) expect(args).not.toContain(flag)
    expect(child.cwd).toBe(side.workDir)
    expect(child.env.HOME).toBe(root)
    expect(child.env.CLAUDE_CONFIG_DIR).toBe(join(root, 'profile'))
    expect(child.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBe('1')
    expect(child.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1')
    expect(child.env.CLAUDE_CODE_DISABLE_ATTACHMENTS).toBe('1')
    expect(child.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe('8192')
    expect(child.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST).toBe('1')
    expect(child.env.CLOUDSPIRE_DESKTOP_SERVER_URL).toBe(base)
    expect(child.env.ANTHROPIC_API_KEY).toBe('proxy-managed')
    expect(child.env.ANTHROPIC_BASE_URL).toBe(base + '/proxy/providers/' + provider.id)
    expect(child.env.GH_TOKEN).toBeUndefined()
    expect(child.env.GITHUB_TOKEN).toBeUndefined()
    expect(child.env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN).toBeUndefined()
    expect(await conversationService.sendMessage(id, 'synthetic')).toBe(false)
    expect(await conversationService.setPermissionMode(id, 'bypassPermissions')).toBe(false)
    expect(conversationService.setFastMode(id, true)).toBe(false)
    expect(conversationService.setMaxThinkingTokens(id, 1024)).toBe(false)
    await expect(conversationService.requestControl(id, { subtype: 'enqueue_session_message' })).rejects.toThrow()
    restore()
    await verifyModelAdmission(base, id, child.env.CLOUDSPIRE_SESSION_COLLABORATION_TOKEN!, provider.id, sends)
    const first = requests()[0]!
    expect(first.supportsAllowAlways).toBe(false)
    expect(conversationService.respondToPermission(id, first.requestId, true, undefined, input)).toBe(false)
    expect(agent.consumeGitHubApproval(id, first.toolUseId!, input)).toBe(false)
    const respond = (requestId: string, fields: Record<string, unknown> = {}) =>
      send({ type: 'permission_response', requestId, allowed: true, ...fields })
    respond(first.requestId, { rule: 'always' })
    respond(first.requestId, { updatedInput: { action: 'list' } })
    respond(first.requestId, { permissionUpdates: [{ type: 'setMode' }] })
    await eventually(() => events.filter(e => e.type === 'error' && e.code === 'PERMISSION_RESPONSE_INVALID').length === 3, 'invalid approvals')
    expect(agent.consumeGitHubApproval(id, first.toolUseId!, input)).toBe(false)
    expect(conversationService.getPendingPermissionRequests(id)).toHaveLength(1)
    const originalResponse = conversationService.respondToPermission.bind(conversationService)
    const outcomes: (AbortSignal | false)[] = []
    const approved = spyOn(conversationService, 'respondToPermission').mockImplementation((...args: Parameters<typeof originalResponse>) => {
      const pending = requests().find(r => r.requestId === args[1])!
      const sent = originalResponse(...args)
      if (sent && args[2]) {
        const toolId = pending.toolUseId!
        outcomes.push(agent.consumeGitHubApproval(parent, toolId, input))
        outcomes.push(agent.consumeGitHubApproval(id, toolId, pending === first ? input : { ...input, subscriptionId: 'changed' }))
        outcomes.push(agent.consumeGitHubApproval(id, toolId, input))
      }
      return sent
    })
    restore = () => approved.mockRestore()
    respond(first.requestId)
    await eventually(() => completed() === 1, 'allow once')
    expect(outcomes).toEqual([false, expect.any(AbortSignal), false])
    const consumed = outcomes[1]
    expect(consumed && consumed.aborted).toBe(true)
    step()
    await eventually(() => requests().length === 2, 'new approval per call')
    respond(requests()[1]!.requestId)
    await eventually(() => completed() === 2, 'changed input rejected')
    expect(outcomes.slice(3)).toEqual([false, false, false])
    for (const blocked of [
      { tool: 'Read', input: { file_path: 'private.txt' } },
      { tool: 'Workflow', input: { script: 'agent()' } },
      { tool: 'GitHubIntelligence', input: { ...input, action: 'pause' } },
    ]) {
      const before = completed()
      send({ type: 'user_message', content: 'MOCK_TOOL ' + JSON.stringify(blocked) })
      await eventually(() => completed() > before, 'automatic denial of unavailable tool')
      expect(requests()).toHaveLength(2)
    }
    step()
    await eventually(() => requests().length === 3, 'pending on revoke')
    await writeFile(join(project, '.claude', 'settings.json'), JSON.stringify({
      permissions: { deny: ['GitHubIntelligence(*)'] },
    }))
    respond(requests()[2]!.requestId)
    await eventually(() => events.filter(e => e.type === 'error' && e.code === 'PERMISSION_RESPONSE_INVALID').length === 4, 'permissions rechecked')
    expect(outcomes).toHaveLength(6)
    expect(renewals).toBe(6)
    expect(agent.consumeGitHubApproval(id, requests()[2]!.toolUseId!, input)).toBe(false)
    cancel.abort()
    expect(agent.gitHubAgentAvailable(id)).toBe(false)
    await agent.closeGitHubAgent(id)
    expect(conversationService.hasSession(id)).toBe(false)
    expect(getSideChat(id)).toBeUndefined()
    expect(existsSync(root)).toBe(false)
    expect(await sessionService.getSessionLaunchInfo(id)).toBeNull()
    expect(await sessionService.getSessionLaunchInfo(parent)).toMatchObject({ workDir: project })
    restore()

    const revoke = new AbortController()
    const second = await agent.openGitHubAgent(parent, revoke.signal, async () => {
      throw new Error('Access changed')
    })
    const previous = events.length
    socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws/${second.sessionId}?localToken=${local}`)
    socket.onmessage = event => events.push(JSON.parse(String(event.data)))
    await eventually(() => events.slice(previous).some(e => e.type === 'connected'), 'second review')
    send({ type: 'user_message', content: 'Private follow-up' })
    await eventually(() => !agent.gitHubAgentAvailable(second.sessionId), 'credential renewal rejected')
    await agent.closeGitHubAgent(second.sessionId)
    expect(events.slice(previous).some(e => e.type === 'user_message_replay' || e.type === 'permission_request')).toBe(false)
    expect(conversationService.hasSession(second.sessionId)).toBe(false)
    expect(existsSync(dirname(second.workDir))).toBe(false)
    await writeFile(join(project, '.claude', 'settings.json'), '{}')
    await verifyTurnCancellationAndCleanup(parent, agent, conversationService, getSideChat)
  } finally {
    restore?.()
    cancel.abort()
    socket?.close()
    await shutdown?.()
    server?.stop(true)
    upstream?.stop(true)
    clearPolicy?.()
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, original)
    removeTestSandbox(home, 'github-agent')
  }
}, 40_000)

type Upstream = { url: string; headers: Headers; body: string }

async function verifyModelAdmission(
  base: string, id: string, token: string, provider: string, sends: Upstream[],
) {
  const { githubHost } = await import('./host.js')
  const { traceCaptureService } = await import('../../traceCaptureService.js')
  const { diagnosticsService } = await import('../../diagnosticsService.js')
  const trace = spyOn(traceCaptureService, 'recordCall')
  const diagnostics = spyOn(diagnosticsService, 'recordEvent')
  const admissions: unknown[] = []
  let rejectAt = 0
  const grant = spyOn(githubHost, 'admit').mockImplementation(async (
    caller: string, signal: AbortSignal, estimate: { inputBytes: number; maxOutput: number },
  ) => {
    signal.throwIfAborted()
    admissions.push({ caller, estimate })
    if (admissions.length === rejectAt) throw new Error('Private denial')
  })
  try {
    const headers = {
      Authorization: 'Bearer ' + token, 'X-Session-Id': id, 'Content-Type': 'application/json',
      'X-Cloudspire-Trace-Session-Id': 'private-review', 'X-Claude-Code-Session-Id': 'private-session',
    }
    const post = (path: string, body: unknown) =>
      fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) })
    const direct = '/api/research/github/admit'
    const estimate = { inputBytes: 20, maxOutput: 33 }
    expect((await post(direct, { ...estimate, text: 'private' })).status).toBe(403)
    expect((await post(direct, estimate)).status).toBe(204)
    expect(admissions).toEqual([{ caller: id, estimate }])
    admissions.length = 0
    const path = `/proxy/providers/${provider}/v1/messages?beta=true`
    const body = {
      model: 'fixture-review', max_tokens: 96, output_config: { effort: 'high' },
      messages: [{ role: 'user', content: 'private evidence' }],
    }
    expect((await post(path.replace(provider, 'other'), body)).status).toBe(403)
    expect(admissions).toHaveLength(0)
    expect(sends).toHaveLength(0)
    // The first wire send returns a compatibility refusal. The retry must
    // independently renew access even though the CLI made one local request.
    rejectAt = 2
    const refused = await post(path, body)
    expect(refused.status).toBe(403)
    expect(await refused.text()).not.toContain('Private denial')
    expect(admissions).toHaveLength(2)
    expect(sends).toHaveLength(1)
    expect(admissions[0]).toEqual({
      caller: id, estimate: { inputBytes: Buffer.byteLength(sends[0]!.body), maxOutput: 96 },
    })
    rejectAt = 0
    const allowed = await post(path, body)
    expect(allowed.status).toBe(200)
    expect(admissions).toHaveLength(4)
    expect(sends).toHaveLength(3)
    expect(sends[1]?.body).toContain('reasoning_effort')
    expect(sends[2]?.body).not.toContain('reasoning_effort')
    for (const send of sends) {
      expect(send.url).toEndWith('/chat/completions')
      expect(send.headers.get('authorization')).toBe('Bearer fake-provider')
      for (const key of ['x-session-id', 'x-claude-code-session-id', 'x-cloudspire-trace-session-id']) {
        expect(send.headers.has(key)).toBe(false)
      }
    }
    expect(trace).not.toHaveBeenCalled()
    expect(JSON.stringify(diagnostics.mock.calls)).not.toContain('private echo')
  } finally {
    grant.mockRestore()
    trace.mockRestore()
    diagnostics.mockRestore()
  }
}

async function verifyTurnCancellationAndCleanup(
  parent: string,
  agent: typeof import('./agent.js'),
  conversation: typeof import('../../conversationService.js').conversationService,
  getSideChat: typeof import('../../sideChatRegistry.js').getSideChat,
) {
  const lifetime = new AbortController()
  const side = await agent.openGitHubAgent(parent, lifetime.signal)
  const id = side.sessionId
  const input = { action: 'sync', subscriptionId: 'repo-test' } as const
  const request = { requestId: 'request', toolUseId: 'tool', toolName: 'GitHubIntelligence', input }
  const consume = () => agent.consumeGitHubApproval(id, request.toolUseId, input)
  expect(agent.githubDispatchScope(id)).toBeUndefined()
  agent.beginGitHubTurn(id, 'turn')
  for (const [provider, global, expected] of [['500000', '', '8192'], ['4096', '', '4096'], ['4096', '2048', '2048']] as const) {
    const env: Record<string, string> = {
      CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS: provider, CLAUDE_CODE_MAX_OUTPUT_TOKENS: global,
      CLAUDE_CODE_MODEL_MAX_OUTPUT_TOKENS: '{"fixture-review":1024}',
    }
    agent.isolateGitHubChild(id, env)
    expect(env.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe(expected)
    expect(env.CLAUDE_CODE_MODEL_MAX_OUTPUT_TOKENS).toBe('{"fixture-review":1024}')
  }
  expect(agent.githubDispatchScope(id)).toBeUndefined()
  expect(await agent.dispatchGitHubTurn(id, 'turn')).toBe(true)
  const scope = agent.githubDispatchScope(id)
  expect(scope?.providerId).toBe(side.runtimeProviderId)
  expect(scope?.signal.aborted).toBe(false)
  expect(consume()).toBe(false)
  expect(agent.approveGitHubRequest(id, request)).toBe(true)
  agent.cancelGitHubApproval(id, request.requestId)
  expect(consume()).toBe(false)
  expect(agent.approveGitHubRequest(id, request)).toBe(true)
  const signal = consume()
  if (!signal) throw new Error('Expected an authorized tool signal')
  expect(consume()).toBe(false)
  expect(scope?.signal).toBe(signal)
  const inFlight = AbortSignal.any([signal, lifetime.signal])
  agent.endGitHubTurn(id, 'stale')
  expect(inFlight.aborted).toBe(false)
  agent.endGitHubTurn(id, 'turn')
  expect(inFlight.aborted).toBe(true)
  expect(scope?.signal.aborted).toBe(true)
  expect(agent.githubDispatchScope(id)).toBeUndefined()
  expect(lifetime.signal.aborted).toBe(false)

  // Unconfirmed process exit still blocks migration. A later attempt must
  // drain the same revoked process before touching the review's directory.
  const failure = spyOn(conversation, 'stopSessionAndWait').mockRejectedValueOnce(new Error('Exit unconfirmed'))
  try {
    await expect(agent.closeGitHubAgent(id)).rejects.toThrow('Exit unconfirmed')
    expect(agent.gitHubAgentAvailable(id)).toBe(false)
    expect(getSideChat(id)?.closed).toBe(true)
    expect(existsSync(side.workDir)).toBe(true)
  } finally {
    failure.mockRestore()
  }

  const other = await agent.openGitHubAgent(parent, lifetime.signal)
  const temporary = dirname(side.workDir)
  const locked = dirname(other.workDir)
  let transientAttempts = 0
  let permanentAttempts = 0
  const remove = fs.rm.bind(fs)
  const busy = spyOn(fs, 'rm').mockImplementation(async (...args: Parameters<typeof remove>) => {
    if (args[0] === temporary && ++transientAttempts < 3) throw Object.assign(new Error('Busy'), { code: 'EBUSY' })
    if (args[0] === locked) {
      permanentAttempts++
      throw Object.assign(new Error('Sensitive path ' + locked), { code: 'EPERM' })
    }
    return remove(...args)
  })
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await agent.closeGitHubAgents()
    expect(transientAttempts).toBe(3)
    expect(permanentAttempts).toBe(3)
    expect(existsSync(temporary)).toBe(false)
    expect(getSideChat(other.sessionId)).toBeUndefined()
    expect(warn).toHaveBeenCalledWith('[GitHub review] Temporary profile cleanup failed')
    expect(JSON.stringify(warn.mock.calls)).not.toContain(locked)
    await agent.closeGitHubAgents()
    expect(permanentAttempts).toBe(3)
  } finally {
    busy.mockRestore()
    warn.mockRestore()
    lifetime.abort()
    await remove(locked, { recursive: true, force: true })
  }
}
