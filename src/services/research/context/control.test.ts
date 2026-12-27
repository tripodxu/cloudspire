import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getSessionId, getSessionProjectDir, isSessionPersistenceDisabled, setSessionPersistenceDisabled, switchSession } from '../../../bootstrap/state.js'
import { getAgentProfile, setAgentProfile } from '../../../utils/agentProfile.js'
import { runWithCwdOverride } from '../../../utils/cwd.js'
import { getCloudspireDir } from '../../../utils/envUtils.js'
import { MODEL_CONTEXT_WINDOWS_ENV_KEY, MODEL_MAX_OUTPUT_TOKENS_ENV_KEY } from '../../../utils/model/modelContextWindows.js'
import { createCompactBoundaryMessage } from '../../../utils/messages.js'
import { ContextControl, isDesktopSession } from './control.js'
import type { HistoryRow } from './history.js'

const sessionId = getSessionId()
const generation = crypto.randomUUID()
const url = 'ws://127.0.0.1:45678/sdk/' + sessionId + '?token=fake-local'
const model = 'fixture-model'
const host = { sdkUrl: url, messages: [], model: () => model, allowed: () => true }
const selected = { version: 1, memory: 'billion-context' }
const page = { after: 0, limit: 50 }
const previous = new Map<string, string | undefined>()
const profile = getAgentProfile()
const noSave = isSessionPersistenceDisabled()
let root: string

function env(key: string, value: string) {
  if (!previous.has(key)) previous.set(key, process.env[key])
  process.env[key] = value
}

function request(operation: string, payload: unknown = null) {
  return { subtype: 'research_context', version: 1, generation, sessionId, operation, payload }
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'context-sdk-')))
  env('HOME', root)
  env('USERPROFILE', root)
  env('CLAUDE_CONFIG_DIR', join(root, '.claude'))
  env('CLOUDSPIRE_SESSION_ID', sessionId)
  env('CLOUDSPIRE_SESSION_COLLABORATION_TOKEN', 'fake-local')
  env('CLOUDSPIRE_DESKTOP_SERVER_URL', 'http://127.0.0.1:45678')
  env('CLAUDE_CODE_MAX_OUTPUT_TOKENS', '4096')
  env(MODEL_CONTEXT_WINDOWS_ENV_KEY, JSON.stringify({ [model]: 32000 }))
  env(MODEL_MAX_OUTPUT_TOKENS_ENV_KEY, JSON.stringify({ [model]: 4096 }))
  env('CLAUDE_CODE_SIMPLE', '0')
  env('CLAUDE_CODE_DISABLE_AUTO_MEMORY', '0')
  const { enableConfigs } = await import('../../../utils/config.js')
  enableConfigs()
})
afterEach(() => {
  setAgentProfile(profile)
  setSessionPersistenceDisabled(noSave)
  env('CLAUDE_CODE_SIMPLE', '0')
  env('CLAUDE_CODE_DISABLE_AUTO_MEMORY', '0')
})
afterAll(async () => {
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await rm(root, { recursive: true, force: true })
})

test('only matching host, session, version, selection and strict SDK payload may enter the engine', async () => {
  expect(isDesktopSession(url, sessionId)).toBe(true)
  for (const invalid of [undefined, 'invalid', url + '1', url.replace('/sdk/', '/other/'),
    url.replace('127.0.0.1', 'localhost'), url.replace('ws:', 'http:'), url + '&token=second',
  ]) expect(isDesktopSession(invalid, sessionId)).toBe(false)
  expect(isDesktopSession(url, crypto.randomUUID())).toBe(false)
  env('CLOUDSPIRE_DESKTOP_SERVER_URL', 'http://example.invalid:45678')
  expect(isDesktopSession(url.replace('127.0.0.1', 'example.invalid'), sessionId)).toBe(false)
  env('CLOUDSPIRE_DESKTOP_SERVER_URL', 'http://127.0.0.1:45678')
  const control = new ContextControl(host)
  for (const payload of [null, {}, { memory: 'billion-context' }, { ...selected, unknown: true },
    { ...selected, version: 2 }, { version: 1, papers: true }, { version: 1, memory: true },
  ]) expect((await control.handle(request('select', payload))).status).toBe('unavailable')
  for (const invalid of [{ version: 0 }, { extra: true }, { generation: '' }, { sessionId: crypto.randomUUID() }]) {
    expect((await control.handle({ ...request('select', selected), ...invalid })).status).toBe('unavailable')
  }
  expect(control.inactive).toBe(true)
  expect(existsSync(join(getCloudspireDir(), 'research'))).toBe(false)
})

test('disabled auto-memory, bare, lean, ephemeral and denied sessions fail closed before opening any store', async () => {
  const control = new ContextControl(host)
  const select = request('select', selected)
  env('CLAUDE_CODE_DISABLE_AUTO_MEMORY', '1')
  expect((await control.handle(select)).status).toBe('unavailable')
  env('CLAUDE_CODE_DISABLE_AUTO_MEMORY', '0')
  env('CLAUDE_CODE_SIMPLE', '1')
  expect((await control.handle(select)).status).toBe('unavailable')
  env('CLAUDE_CODE_SIMPLE', '0')
  setAgentProfile('lean')
  expect((await control.handle(select)).status).toBe('unavailable')
  setAgentProfile('standard')
  setSessionPersistenceDisabled(true)
  expect((await control.handle(select)).status).toBe('unavailable')
  expect(control.inactive).toBe(true)
  setSessionPersistenceDisabled(false)
  const denied = new ContextControl({ ...host, allowed: () => false })
  expect((await denied.handle(select)).status).toBe('unavailable')
  expect(existsSync(join(getCloudspireDir(), 'research'))).toBe(false)
})

test('a one-shot grant cannot move to a model chosen after preparation', async () => {
  await runWithCwdOverride(root, async () => {
    let current = model
    const control = new ContextControl({ ...host, model: () => current })
    expect((await control.handle(request('select', selected))).status).toBe('selected')
    const uuid = crypto.randomUUID()
    expect((await control.handle(request('turn', { uuid, authorized: true }))).status).toBe('ready')
    current = 'different-model'
    expect(control.take(uuid, new AbortController().signal)).toBeUndefined()
    current = model
    expect(control.take(uuid, new AbortController().signal)).toBeUndefined()
    control.disable()
  })
})

test('revocation preempts a queued selection, a grant binds exactly one prompt and cannot be replayed', async () => {
  await runWithCwdOverride(root, async () => {
    const control = new ContextControl(host)
    const select = request('select', selected)
    const pending = control.handle(select)
    expect((await control.handle(request('disable'))).status).toBe('disabled')
    expect((await pending).status).toBe('unavailable')
    expect(control.inactive).toBe(true)
    expect((await control.handle(select)).status).toBe('selected')
    expect(await control.handle(request('state', page))).toMatchObject({ sessionId, version: 1, recent: [] })
    const uuid = crypto.randomUUID()
    const turn = request('turn', { uuid, authorized: true })
    expect((await control.handle(turn)).status).toBe('ready')
    const signal = new AbortController().signal
    expect(control.take(crypto.randomUUID(), signal)).toBeUndefined()
    expect(control.take(uuid, signal)).toBeDefined()
    expect(control.take(uuid, signal)).toBeUndefined()
    await control.handle({ ...request('disable'), generation: crypto.randomUUID() })
    expect(control.inactive).toBe(false)
    expect((await control.handle(turn)).status).toBe('ready')
    expect(control.take(uuid, AbortSignal.abort())).toBeUndefined()
    expect(control.take(uuid, signal)).toBeUndefined()
    env('CLAUDE_CODE_DISABLE_AUTO_MEMORY', '1')
    expect((await control.handle(request('state', page))).status).toBe('unavailable')
    expect(control.inactive).toBe(true)
    expect(existsSync(join(getCloudspireDir(), 'research'))).toBe(false)
  })
})

test('a live compact boundary uses the flushed SDK leaf and cannot be changed after a concurrent revoke', async () => {
  await runWithCwdOverride(root, async () => {
    const directory = await mkdtemp(join(root, 'sdk-project-'))
    const previous = getSessionProjectDir()
    const messages: HistoryRow[] = []
    const control = new ContextControl({ ...host, messages })
    switchSession(sessionId, directory)
    try {
      expect((await control.handle(request('select', selected))).status).toBe('selected')
      const uuid = crypto.randomUUID()
      expect((await control.handle(request('turn', { uuid, authorized: false }))).status).toBe('ready')
      const turn = control.take(uuid, new AbortController().signal)!
      const question = { uuid, type: 'user', message: { content: 'original' }, parentUuid: null, isSidechain: false, sessionId }
      await writeFile(join(directory, sessionId + '.jsonl'), JSON.stringify(question) + '\n')
      const transient = crypto.randomUUID()
      messages.push(question, { type: 'attachment', uuid: transient, attachment: { type: 'date_change', newDate: '2025-06-30' } })
      const boundary = createCompactBoundaryMessage('auto', 64000, transient)
      expect((await turn.boundary(boundary, messages)).logicalParentUuid).toBe(uuid)
      expect(boundary.logicalParentUuid).toBe(transient)
      const revoked = turn.boundary(boundary, messages)
      await control.handle(request('disable'))
      expect(await revoked).toBe(boundary)
      expect(await turn.boundary(boundary, messages)).toBe(boundary)
    } finally {
      control.disable()
      switchSession(sessionId, previous)
    }
  })
})

test('a repository appearing during a session invalidates the previous selection immediately', async () => {
  const project = await mkdtemp(join(root, 'new-project-'))
  await runWithCwdOverride(project, async () => {
    const control = new ContextControl(host)
    try {
      expect((await control.handle(request('select', selected))).status).toBe('selected')
      await mkdir(join(project, '.git'))
      await writeFile(join(project, '.git', 'HEAD'), 'ref: refs/heads/fixture\n')
      expect((await control.handle(request('state', page))).status).toBe('unavailable')
      expect(control.inactive).toBe(true)
    } finally {
      control.disable()
    }
  })
})

test('two detached revisions cannot share HEAD history or stamped project records after reselecting', async () => {
  const project = await mkdtemp(join(root, 'detached-'))
  const directory = await mkdtemp(join(root, 'detached-log-'))
  const path = join(directory, sessionId + '.jsonl')
  const head = join(project, '.git', 'HEAD')
  await mkdir(join(project, '.git'))
  await writeFile(head, 'a'.repeat(40))
  const previous = getSessionProjectDir()
  await runWithCwdOverride(project, async () => {
    const messages: HistoryRow[] = []
    const control = new ContextControl({ ...host, messages })
    switchSession(sessionId, directory)
    try {
      const row = { uuid: crypto.randomUUID(), type: 'user', message: { content: 'legacy unknown revision' },
        parentUuid: null, isSidechain: false, sessionId, gitBranch: 'HEAD', cwd: project }
      await writeFile(path, JSON.stringify(row) + '\n')
      messages.push(row)
      expect((await control.handle(request('select', selected))).status).toBe('selected')
      expect(await control.handle(request('state', page))).toMatchObject({ recent: [], incomplete: true })
      const uuid = crypto.randomUUID()
      expect((await control.handle(request('turn', { uuid, authorized: false }))).status).toBe('ready')
      const turn = control.take(uuid, new AbortController().signal)!
      const readScope = turn.transcriptScope!
      const scope = await readScope()
      expect(scope).toMatch(/^v1\.[a-f0-9]{64}$/)
      const item = { ...row, uuid, parentUuid: row.uuid, message: { content: 'current revision only' }, contextScope: scope }
      await writeFile(path, JSON.stringify(row) + '\n' + JSON.stringify(item) + '\n')
      messages.push(item)
      expect(await control.handle(request('state', page))).toMatchObject({ recent: [{ excerpt: 'current revision only' }] })
      await writeFile(head, 'b'.repeat(40))
      expect(await turn.transcriptScope!()).not.toBe(scope)
      expect((await control.handle(request('state', page))).status).toBe('unavailable')
      expect((await control.handle(request('select', selected))).status).toBe('selected')
      expect(await control.handle(request('state', page))).toMatchObject({ recent: [], incomplete: true })
      await writeFile(head, 'a'.repeat(40))
      expect((await control.handle(request('select', selected))).status).toBe('selected')
      expect(await control.handle(request('state', page))).toMatchObject({ recent: [{ excerpt: 'current revision only' }] })
      control.disable()
      expect(turn.transcriptScope).toBeUndefined()
      expect(await readScope()).toBeUndefined()
    } finally {
      control.disable()
      switchSession(sessionId, previous)
    }
  })
})

test('only the memory bit can open a real SDK context across all 32 host choices', async () => {
  await runWithCwdOverride(root, async () => {
    const control = new ContextControl(host)
    try {
      for (let mask = 0; mask < 32; mask++) {
        const enabled = Boolean(mask & 1)
        const choice = {
          version: 1, memory: enabled ? 'billion-context' : 'standard',
          insights: Boolean(mask & 2), papers: Boolean(mask & 4),
          github: Boolean(mask & 8), brainstorm: Boolean(mask & 16),
        }
        const result = await control.handle(request('select', choice))
        expect(result.status).toBe(enabled ? 'selected' : 'unavailable')
        expect(control.inactive).toBe(!enabled)
        if (enabled) {
          expect(await control.handle(request('state', page))).toMatchObject({ recent: [], lastRequest: null })
          expect((await control.handle(request('disable'))).status).toBe('disabled')
        }
        expect(control.inactive).toBe(true)
      }
      expect(existsSync(join(getCloudspireDir(), 'research'))).toBe(false)
    } finally {
      control.disable()
    }
  })
})

test('headless SDK acknowledges a real local selection and clears it before any further controls', async () => {
  await runWithCwdOverride(root, async () => {
    const { __runHeadlessStreamingForTests } = await import('../../../cli/print.js')
    const { StructuredIO } = await import('../../../cli/structuredIO.js')
    const { Stream } = await import('../../../utils/stream.js')
    const { getDefaultAppState } = await import('../../../state/AppStateStore.js')
    const { clearCommandQueue } = await import('../../../utils/messageQueueManager.js')
    const bootstrap = await import('../../../bootstrap/state.js')
    const oldModel = bootstrap.getMainLoopModelOverride()
    const interactive = bootstrap.getIsInteractive()
    const originalFetch = globalThis.fetch
    const network: string[] = []
    globalThis.fetch = ((..._args: unknown[]) => {
      network.push('unexpected')
      throw new Error('Selection is a local control')
    }) as unknown as typeof fetch
    bootstrap.setIsInteractive(false)
    bootstrap.setMainLoopModelOverride(model)
    clearCommandQueue()
    const input = new Stream<string>()
    let app = getDefaultAppState()
    const out = __runHeadlessStreamingForTests(new StructuredIO(input), [], [], [], [], (() => undefined) as never, {},
      () => app, update => { app = update(app) }, [], {
        outputFormat: 'stream-json', sdkUrl: url, verbose: false, jsonSchema: undefined,
        permissionPromptToolName: undefined, allowedTools: undefined, thinkingConfig: undefined,
        maxTurns: undefined, maxBudgetUsd: undefined, taskBudget: undefined, systemPrompt: undefined,
        appendSystemPrompt: undefined, userSpecifiedModel: model, fallbackModel: undefined,
      })
    const stream = out[Symbol.asyncIterator]()
    async function send(operation: string, payload: unknown = null) {
      const id = crypto.randomUUID()
      input.enqueue(JSON.stringify({ type: 'control_request', request_id: id, request: request(operation, payload) }) + '\n')
      while (true) {
        const next = await stream.next()
        if (next.done) throw new Error('Missing SDK reply')
        if (next.value.type !== 'control_response') continue
        const result = next.value.response
        expect(result.request_id).toBe(id)
        return result
      }
    }
    try {
      expect(await send('state', page)).toMatchObject({ subtype: 'error' })
      expect(await send('select', { ...selected, version: 2 })).toMatchObject({ subtype: 'error' })
      expect(await send('select', selected)).toMatchObject({ subtype: 'success', response: { status: 'selected', generation } })
      expect(await send('state', page)).toMatchObject({ subtype: 'success', response: { sessionId, recent: [], lastRequest: null } })
      expect(await send('turn', { uuid: crypto.randomUUID(), authorized: true })).toMatchObject({ response: { status: 'ready' } })
      // An unavailable citation keeps the engine alive. A disabled memory
      // setting invalidates the entire connection, including pending grants.
      expect(await send('command', {})).toMatchObject({ subtype: 'success', response: { status: 'unavailable' } })
      expect(await send('state', page)).toMatchObject({ subtype: 'success' })
      env('CLAUDE_CODE_DISABLE_AUTO_MEMORY', '1')
      expect(await send('command', {})).toMatchObject({ subtype: 'error' })
      env('CLAUDE_CODE_DISABLE_AUTO_MEMORY', '0')
      expect(await send('state', page)).toMatchObject({ subtype: 'error' })
      expect(await send('select', selected)).toMatchObject({ subtype: 'success' })
      expect(await send('disable')).toMatchObject({ response: { status: 'disabled', generation } })
      expect(await send('state', page)).toMatchObject({ subtype: 'error' })
      expect(await send('disable')).toMatchObject({ response: { status: 'disabled', generation } })
      expect(network).toEqual([])
      expect(existsSync(join(getCloudspireDir(), 'research'))).toBe(false)
    } finally {
      input.done()
      await stream.return?.()
      clearCommandQueue()
      bootstrap.setMainLoopModelOverride(oldModel)
      bootstrap.setIsInteractive(interactive)
      globalThis.fetch = originalFetch
    }
  })
})
