import { expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getSessionId, getSessionProjectDir, switchSession } from '../../../bootstrap/state.js'
import { getEmptyToolPermissionContext } from '../../../Tool.js'
import { ContextControl } from '../../../services/research/context/control.js'
import type { HistoryRow } from '../../../services/research/context/history.js'
import { runWithCwdOverride } from '../../../utils/cwd.js'
import type { CacheSafeParams } from '../../../utils/forkedAgent.js'
import { MODEL_CONTEXT_WINDOWS_ENV_KEY, MODEL_MAX_OUTPUT_TOKENS_ENV_KEY } from '../../../utils/model/modelContextWindows.js'
import { sanitizePath } from '../../../utils/path.js'
import { handleApiRequest } from '../../router.js'
import { conversationService } from '../../services/conversationService.js'
import { researchLifecycle } from '../../services/research/lifecycle.js'

function until<T>(step: Promise<T>, label: string) {
  let timeout: ReturnType<typeof setTimeout>
  return Promise.race([
    step,
    new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(Error('No ' + label)), 2000)
    }),
  ]).finally(() => clearTimeout(timeout))
}

function delayedRead() {
  return {
    received: Promise.withResolvers<AbortSignal>(),
    release: Promise.withResolvers<void>(),
    interrupted: Promise.withResolvers<void>(),
  }
}

// Use the real router, SDK controller, transcript, context ledger and timeline.
// Replace only the child process transport so a response can be held exactly
// between a real engine read and its delivery to the desktop.
test('insights and context share a session but keep independent read, grant and revoke lifetimes', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cs07-inspector-')))
  const id = getSessionId()
  const previousProject = getSessionProjectDir()
  const model = 'fixture-model'
  const token = crypto.randomUUID()
  const cwd = join(root, 'project')
  const config = join(root, '.claude')
  const folder = join(config, 'projects', sanitizePath(cwd))
  const transcript = join(folder, id + '.jsonl')
  const env: Record<string, string> = {
    HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: config,
    CLOUDSPIRE_SESSION_ID: id, CLOUDSPIRE_LOCAL_ACCESS_TOKEN: token,
    CLOUDSPIRE_DESKTOP_SERVER_URL: 'http://127.0.0.1:45678',
    CLOUDSPIRE_SESSION_COLLABORATION_TOKEN: 'fixture-session',
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: '4096',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0', CLAUDE_CODE_SIMPLE: '0',
    [MODEL_CONTEXT_WINDOWS_ENV_KEY]: JSON.stringify({ [model]: 32_000 }),
    [MODEL_MAX_OUTPUT_TOKENS_ENV_KEY]: JSON.stringify({ [model]: 4096 }),
  }
  const previous = Object.keys(env).map(key => [key, process.env[key]] as const)
  const messages: HistoryRow[] = []
  const shared = { sessionId: id, cwd, isSidechain: false, timestamp: '2026-02-14T09:00:00.000Z' }
  const usage = { input_tokens: 20, output_tokens: 7, cache_creation_input_tokens: 2, cache_read_input_tokens: 3 }
  for (let n = 0; n < 36; n++) {
    const uuid = crypto.randomUUID()
    const question = { ...shared, type: 'user', uuid, parentUuid: messages.at(-1)?.uuid ?? null,
      message: { role: 'user', content: 'Review batch ' + n } }
    const answer = { ...shared, type: 'assistant', uuid: crypto.randomUUID(), parentUuid: uuid,
      requestId: 'req-' + n, message: { id: 'msg-' + n, role: 'assistant', model, usage,
        content: [{ type: 'text', text: 'Report ' + n + ' alignment'.repeat(90) }] } }
    messages.push(question, answer)
  }
  const original = messages.map(row => JSON.stringify(row) + '\n').join('')
  const control = new ContextControl({
    sdkUrl: 'ws://127.0.0.1:45678/sdk/' + id + '?token=fixture-session',
    model: () => model, allowed: () => true, messages,
  })
  let gate: ReturnType<typeof delayedRead> | undefined
  const transport = spyOn(conversationService, 'requestControl').mockImplementation(async (session, packet, _, signal, valid) => {
    if (session !== id || !signal || !valid?.()) throw Error('Invalid control target')
    const result = await control.handle(packet)
    if (packet.operation === 'state' && gate) {
      const read = gate
      gate = undefined
      signal.addEventListener('abort', () => read.interrupted.resolve(), { once: true })
      read.received.resolve(signal)
      await read.release.promise
    }
    return result
  })
  const spies = [
    transport, spyOn(conversationService, 'getSessionInstanceId').mockReturnValue(42),
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue(cwd),
    spyOn(conversationService, 'getSessionRuntimeSelection').mockReturnValue({ modelId: model, providerId: null }),
  ]
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch: req => runWithCwdOverride(cwd, () => handleApiRequest(req, new URL(req.url), {
      requestKind: 'local-trusted', localRenderer: true,
    })),
  })
  const call = (path: string, data?: object, signal?: AbortSignal) => fetch(server.url + 'api/research/' + path, {
    method: data ? path.startsWith('selection/') ? 'PATCH' : 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + token, origin: 'file://', 'sec-fetch-mode': 'cors', 'content-type': 'application/json' },
    body: JSON.stringify(data), signal: signal ?? AbortSignal.timeout(3000),
  })
  async function ok(path: string, data?: object) {
    const response = await call(path, data)
    const result = await response.json()
    expect(response.status, JSON.stringify(result).slice(0, 240)).toBe(200)
    return result
  }
  const select = async (module: string, value: string | boolean) => {
    const path = 'selection/' + id
    const current = await ok(path)
    return ok(path, { module, value, expectedRevision: current.revision, requestId: crypto.randomUUID() })
  }
  const context = 'context/' + id + '/'
  const state = context + 'state'
  const commands = context + 'commands'
  try {
    Object.assign(process.env, env)
    await mkdir(cwd)
    await mkdir(folder, { recursive: true })
    await writeFile(transcript, original)
    switchSession(id, folder)
    const { enableConfigs } = await import('../../../utils/config.js')
    enableConfigs()
    const insights = await select('insights', true)
    const timeline = 'insights/' + id + '/events?limit=2&revision=' + insights.moduleRevisions.insights
    const first = await ok(timeline)
    expect(first.events.at(-1)).toMatchObject({ requestId: 'req-35', usage: { input: 20, read: 3, write: 2, output: 7 } })
    expect((await call(state)).status).toBe(403)
    expect(transport).not.toHaveBeenCalled()
    const enabled = await select('memory', 'billion-context')
    expect(enabled.selection).toMatchObject({ memory: 'billion-context', insights: true })
    expect(enabled.moduleRevisions.insights).toBe(insights.moduleRevisions.insights)
    expect((await ok(timeline + '&cursor=' + first.cursor)).events.at(-1).requestId).toBe('req-34')

    // A closed tab must cancel one in-flight HTTP GET without dropping the
    // user's one-shot grant, even if the SDK has already computed its result.
    const grant = await ok(context + 'authorize', {
      requestId: crypto.randomUUID(), expectedRevision: enabled.moduleRevisions.memory,
    })
    expect(grant.authorized).toBe(true)
    const cancelled = gate = delayedRead()
    const controller = new AbortController()
    const pending = call(state, undefined, controller.signal).catch(error => error.name)
    try {
      const requestSignal = await until(cancelled.received.promise, 'context state command')
      controller.abort()
      expect(await pending).toBe('AbortError')
      await until(cancelled.interrupted.promise, 'context state cancellation')
      expect(requestSignal.aborted).toBe(true)
    } finally {
      cancelled.release.resolve()
    }
    const after = await ok('selection/' + id)
    expect(after.authorized).toBe(true)
    expect(after.moduleRevisions.memory).toBe(grant.revision)
    const latest = await ok(state)
    expect(latest.nextGroupOffset).toBe(32)
    const older = await ok(state + '?groupOffset=32')
    expect(older.recent).toHaveLength(4)
    const candidate = older.recent[2]
    expect(candidate.canPreview).toBe(true)
    const command = (action: string, expectedRevision: string, previewId?: string) => ({
      action, expectedRevision, requestId: crypto.randomUUID(), sessionId: id,
      ...(previewId ? { previewId } : { refs: [candidate.ref] }),
    })
    const receipt = await ok(commands, command('preview-compact', latest.revision))
    expect(receipt.estimatedDeltaTokens).toBeLessThan(0)
    const apply = command('apply-compact', latest.revision, receipt.previewId)
    expect((await call(commands, apply)).status).toBe(409)
    const preview = await ok(context + 'previews/' + receipt.previewId)
    expect(preview.groups[0].proposedText).toContain('Report 2')
    const applied = await ok(commands, apply)
    expect(await ok(commands, apply)).toEqual(applied)
    const race = await Promise.all([call(commands, command('restore', applied.revision)),
      call(commands, command('restore', applied.revision))])
    expect(race.map(item => item.status).sort()).toEqual([200, 409])
    const page = await ok(state + '?limit=1')
    expect(page.events).toMatchObject([{ action: 'apply-compact', sequence: 1 }])
    const next = await ok(state + '?after=' + page.nextAfter)
    expect(next.events).toMatchObject([{ action: 'restore', sequence: 2 }])
    expect(next.nextAfter).toBeNull()
    messages.splice(4)
    const rewound = await ok(state)
    expect(rewound.recent).toHaveLength(2)
    expect(rewound.plan).toEqual([])
    expect(rewound.events.every((event: { refs: unknown[] }) => event.refs.length === 0)).toBe(true)
    expect(await readFile(transcript, 'utf8')).toBe(original)

    const revoked = gate = delayedRead()
    const late = call(state)
    try {
      const requestSignal = await until(revoked.received.promise, 'context state command before revocation')
      await select('memory', 'standard')
      expect(requestSignal.aborted).toBe(true)
      expect(control.inactive).toBe(true)
    } finally {
      revoked.release.resolve()
    }
    const hidden = await late
    expect(hidden.ok).toBe(false)
    expect(await hidden.text()).not.toContain('Review batch')
    expect((await ok(timeline)).revision).toBe(insights.moduleRevisions.insights)
    const resumed = await select('memory', 'billion-context')
    await ok(context + 'authorize', {
      requestId: crypto.randomUUID(), expectedRevision: resumed.moduleRevisions.memory,
    })
    researchLifecycle.disconnect!(id, 'tab-idle')
    expect(control.inactive).toBe(true)
    const paused = await ok('selection/' + id)
    expect(paused).toMatchObject({
      authorized: false, pending: true, selection: { memory: 'billion-context', insights: true },
    })
    expect(paused.moduleRevisions.insights).not.toBe(insights.moduleRevisions.insights)
    expect((await call(timeline)).status).toBe(409)
    // Drive the same admission, UUID handoff and request preparation used by
    // an ordinary user turn. No model transport is invoked.
    const nextRequest = () => runWithCwdOverride(cwd, async () => {
      const uuid = crypto.randomUUID()
      const content = 'Resume the discussion'
      const prepare = conversationService.contextTurns?.get(id)?.claim(content)
      expect(prepare).toBeDefined()
      await prepare!(uuid, () => true)
      const abortController = new AbortController()
      const turn = control.take(uuid, abortController.signal)
      expect(turn).toBeDefined()
      expect(control.take(uuid, abortController.signal)).toBeUndefined()
      const cache = {
        systemPrompt: ['fixture'], userContext: {}, systemContext: {},
        forkContextMessages: [{ type: 'user', uuid, message: { role: 'user', content } }],
        toolUseContext: {
          abortController, options: { mainLoopModel: model, tools: [], agentDefinitions: { activeAgents: [] } },
          getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext() }),
        },
      } as unknown as CacheSafeParams
      const projection = await turn!.prepare(cache, model)
      expect(cache.toolUseContext.options.tools).toBeEmpty()
      return projection?.tool?.name
    })
    expect(await nextRequest()).toBeUndefined()
    const attached = await ok('selection/' + id)
    expect(attached).toMatchObject({ pending: false, authorized: false, selection: { memory: 'billion-context' } })
    expect(transport.mock.calls.at(-1)?.[1]).toMatchObject({ operation: 'turn', payload: { authorized: false } })
    await ok(context + 'authorize', { requestId: crypto.randomUUID(), expectedRevision: attached.moduleRevisions.memory })
    expect(await nextRequest()).toBe('ResearchContext')
    expect((await ok('selection/' + id)).authorized).toBe(false)
    expect(await nextRequest()).toBeUndefined()
    researchLifecycle.disconnect!(id)
    expect(control.inactive).toBe(true)
    const disconnected = await ok('selection/' + id)
    expect(disconnected).toMatchObject({ authorized: false, selection: { memory: 'standard', insights: false } })
    expect((await call(timeline)).status).toBe(403)
    const reopened = await select('insights', true)
    expect(reopened.moduleRevisions.insights).not.toBe(insights.moduleRevisions.insights)
    expect((await call(timeline)).status).toBe(409)
    const fresh = 'insights/' + id + '/events?limit=2&revision=' + reopened.moduleRevisions.insights
    expect((await call(fresh + '&cursor=' + first.cursor)).status).toBe(409)
    expect((await ok(fresh)).events).toHaveLength(2)
    await select('insights', false)
    expect((await call(fresh)).status).toBe(403)
  } finally {
    gate?.release.resolve()
    await server.stop(true)
    researchLifecycle.revoke?.(id)
    control.disable()
    for (const spy of spies) spy.mockRestore()
    switchSession(id, previousProject)
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  }
})
