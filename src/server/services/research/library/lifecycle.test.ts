import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eagerParseCliFlag } from '../../../../utils/cliArgs.js'
import { captureHooksConfigSnapshot, getHooksConfigFromSnapshot, resetHooksConfigSnapshot,
  shouldAllowManagedHooksOnly, shouldDisableAllHooksIncludingManaged } from '../../../../utils/hooks/hooksConfigSnapshot.js'
import * as settings from '../../../../utils/settings/settings.js'
import {
  __markActiveTurnForTests, __resetWebSocketHandlerStateForTests, getSlashCommands, updateSessionSlashCommands,
  ensureCliSessionStartedForControl, getSessionTurnState, getSessionChatActivityState, handleWebSocket,
  isSessionObservedByRemoteClient, stopSessionTurn, submitScheduledTaskTurn, submitSessionTurn, type SessionConnection,
} from '../../../ws/handler.js'
import { ConversationService, conversationService } from '../../conversationService.js'
import { sessionService } from '../../sessionService.js'
import { SettingsService } from '../../settingsService.js'
import { emitSessionTurnEvent, observeSessionTurns } from '../../sessionTurnEvents.js'
import { LOCAL_ACCESS_TOKEN_ENV } from '../../../localAccessAuth.js'
import type { ServerMessage } from '../../../ws/events.js'
import { handleApiRequest } from '../../../router.js'
import { researchLifecycle } from '../lifecycle.js'
import { createSyntheticPdf } from './pdfFixture.js'
import { PaperHost, paperHost } from './host.js'
import { importPaper, importRecords, importSchema } from './ingest.js'
import { bindPaperLaunch, clearPaperSession, isPaperSession, markPaperSession } from './sdk.js'

const owner = 'paper-test-owner'
const chat = 'paper-test-chat'
const sdk = 'ws://127.0.0.1:1/sdk/' + chat + '?token=fixture'
const args = () => ['--print', '--sdk-url', sdk, '--session-id', chat]

afterEach(() => {
  emitSessionTurnEvent({ type: 'deleted', sessionId: owner })
  clearPaperSession(chat)
  __resetWebSocketHandlerStateForTests()
  mock.restore()
})

test('a figure permission cannot be widened, replayed or accepted after revocation', () => {
  const service = new ConversationService()
  const sent: string[] = []
  const session = {
    pendingPermissionRequests: new Map(), outputCallbacks: [], sdkMessages: [], sdkMessageBytes: 0,
    pendingOutbound: sent, seenSdkMessageUuids: new Set<string>(),
  }
  const sessions = (service as unknown as { sessions: Map<string, typeof session> }).sessions
  sessions.set(chat, session)
  markPaperSession(chat, crypto.randomUUID(), tmpdir())
  const request = (id: string, action: string) => service.handleSdkPayload(chat, JSON.stringify({
    type: 'control_request', request_id: id,
    request: { subtype: 'can_use_tool', tool_name: 'ResearchLibrary', input: { action } },
  }))
  request('crop', 'inspectFigure')
  expect(service.respondToPermission(chat, 'crop', true, 'always')).toBe(false)
  expect(service.respondToPermission(chat, 'crop', true, undefined, { action: 'inspectFigure' })).toBe(false)
  expect(service.respondToPermission(chat, 'crop', true, undefined, undefined, undefined, [{}])).toBe(false)
  expect(service.respondToPermission(chat, 'crop', true, undefined, undefined, undefined, undefined, true)).toBe(false)
  expect(sent).toEqual([])
  expect(service.getPendingPermissionRequests(chat)).toMatchObject([{ requestId: 'crop', supportsAllowAlways: false }])
  expect(service.respondToPermission(chat, 'crop', true)).toBe(true)
  expect(service.respondToPermission(chat, 'crop', true)).toBe(false)
  expect(JSON.parse(sent[0]!).response.response).toEqual({ behavior: 'allow', updatedInput: {} })
  request('note', 'note')
  expect(service.getPendingPermissionRequests(chat)[0]?.supportsAllowAlways).toBeUndefined()
  expect(service.respondToPermission(chat, 'note', false)).toBe(true)
  request('stale', 'inspectFigure')
  clearPaperSession(chat)
  expect(service.respondToPermission(chat, 'stale', true)).toBe(false)
  expect(sent).toHaveLength(2)
})

test('ordinary launches stay unchanged and a dedicated launch preserves policy and inline restrictions', () => {
  const ordinary = args()
  expect(bindPaperLaunch(ordinary, chat, tmpdir())).toBeUndefined()
  expect(ordinary).toEqual(args())
  markPaperSession(chat, crypto.randomUUID(), tmpdir())
  const extra = { permissions: { deny: ['WebFetch'] }, disableAllHooks: false }
  for (const prior of [[], ['--settings', JSON.stringify(extra)], ['--settings=' + JSON.stringify(extra)]]) {
    const launch = [...args(), ...prior]
    expect(bindPaperLaunch(launch, chat, tmpdir())).toBe(true)
    expect(JSON.parse(eagerParseCliFlag('--settings', launch)!)).toEqual({
      ...(prior.length ? extra : {}), disableAllHooks: true,
    })
    expect(launch.slice(-3)).toEqual(['--strict-mcp-config', '--tools', 'ResearchLibrary,Workflow'])
  }
  for (const prior of [['--settings', 'unread.json'], ['--settings', '{}', '--settings={}'], ['--settings={invalid}']]) {
    const launch = [...args(), ...prior]
    expect(bindPaperLaunch(launch, chat, tmpdir())).toBeUndefined()
    expect(launch).toEqual([...args(), ...prior])
  }
})

test('the CLI flag suppresses unmanaged hooks without disabling an administrator hook or administrator ban', () => {
  markPaperSession(chat, crypto.randomUUID(), tmpdir())
  const launch = args()
  bindPaperLaunch(launch, chat, tmpdir())
  const flags = JSON.parse(eagerParseCliFlag('--settings', launch)!)
  const managed = { PermissionRequest: [{ matcher: 'ResearchLibrary', hooks: [] }] }
  const policy = spyOn(settings, 'getSettingsForSource').mockReturnValue({ hooks: managed })
  spyOn(settings, 'getSettings_DEPRECATED').mockReturnValue({ ...flags, hooks: { PreToolUse: [] } })
  try {
    captureHooksConfigSnapshot()
    expect(getHooksConfigFromSnapshot()).toEqual(managed)
    expect(shouldAllowManagedHooksOnly()).toBe(true)
    expect(shouldDisableAllHooksIncludingManaged()).toBe(false)
    policy.mockReturnValue({ disableAllHooks: true, hooks: managed })
    captureHooksConfigSnapshot()
    expect(getHooksConfigFromSnapshot()).toEqual({})
    expect(shouldDisableAllHooksIncludingManaged()).toBe(true)
  } finally {
    resetHooksConfigSnapshot()
  }
})

function activation() {
  const timers = spyOn(globalThis, 'setTimeout')
  const cleared = spyOn(globalThis, 'clearTimeout')
  const host = new PaperHost({
    async workspace() {
      return { scopeId: 'local-project', cwd: tmpdir(), home: tmpdir(), canStartChat: false, async external() { throw Error() } }
    },
    stop() { throw Error('No paired chat') },
  })
  const enable = (requestId: string, expectedRevision = 'off') =>
    host.select(owner, { module: 'papers', value: true, expectedRevision, requestId })
  return { host, enable, timers, cleared }
}

test('an activation without a renderer expires even if its lost receipt is replayed', async () => {
  const { host, enable, timers } = activation()
  expect(host.state(owner).selection.papers).toBe(false)
  expect(timers).not.toHaveBeenCalled()
  const { revision } = await enable('lost')
  expect((await enable('lost')).revision).toBe(revision)
  expect(timers).toHaveBeenCalledTimes(1)
  const [expire, delay] = timers.mock.calls[0]!
  expect(delay).toBe(30_000)
  expect(host.state(owner).selection.papers).toBe(true)
  expire()
  expect(host.state(owner).selection.papers).toBe(false)
  await expect(host.assertCurrent(owner, revision)).rejects.toThrow()
  expect(() => host.watch(owner, revision, new AbortController().signal)).toThrow()
  await expect(enable('lost')).rejects.toThrow()
  expect(timers).toHaveBeenCalledTimes(1)
})

test('only the matching watch retires its activation deadline, and closed grants leave no timer', async () => {
  const { host, enable, timers, cleared } = activation()
  const first = await enable('first')
  const next = await enable('next', first.revision)
  expect(timers).toHaveBeenCalledTimes(2)
  expect(timers.mock.results[0]!.value).toBe(cleared.mock.calls[0]?.[0])
  const controller = new AbortController()
  expect(() => host.watch(owner, first.revision, controller.signal)).toThrow()
  expect(cleared).toHaveBeenCalledTimes(1)
  const stream = host.watch(owner, next.revision, controller.signal)
  expect(timers.mock.results[1]!.value).toBe(cleared.mock.calls[1]?.[0])
  // A queued callback from either activation must not end a watched reader.
  timers.mock.calls[0]![0]()
  timers.mock.calls[1]![0]()
  await host.assertCurrent(owner, next.revision)
  await stream.cancel()
  expect(host.state(owner).selection.papers).toBe(false)
  const final = await enable('final', host.state(owner).revision)
  await host.select(owner, { module: 'papers', value: false, expectedRevision: final.revision, requestId: 'disable' })
  expect(timers.mock.results[2]!.value).toBe(cleared.mock.calls[2]?.[0])
  expect(timers).toHaveBeenCalledTimes(3)
})

async function paired(home: string) {
  const host = new PaperHost({
    async workspace() {
      return { scopeId: 'local-project', cwd: home, home, canStartChat: true, async external() { throw Error('No external files') } }
    },
    stop(sessionId, paperScope) { stopSessionTurn(sessionId, { paperRevoked: true, paperScope }) },
  })
  const { revision } = await host.select(owner, { module: 'papers', value: true, expectedRevision: 'off', requestId: 'enable' })
  const watch = host.watch(owner, revision, new AbortController().signal)
  const op = await host.access(owner, revision, new AbortController().signal, true)
  const { id, revision: record } = importRecords(op, { requestId: 'entry', input: '10.1234/off', format: 'auto' }).items[0]!
  const picks = [{ id, revision: record, sourceId: id }]
  host.choose(owner, op, picks, 'choose')
  op.store.close()
  const selected = await host.access(owner, revision, new AbortController().signal)
  try {
    await host.allowChat(owner, selected, chat, 'pair', picks)
  } finally {
    selected.store.close()
  }
  expect(isPaperSession(chat)).toBe(true)
  return { host, watch, close: () => host.select(owner, { module: 'papers', value: false, expectedRevision: revision, requestId: 'close' }) }
}

test('evidence consumers and a paired chat end when their desktop watch disconnects', async () => {
  const home = mkdtempSync(join(tmpdir(), 'paper-lease-'))
  try {
    const { host, watch } = await paired(home)
    const { revision, picks } = host.state(owner)
    const run = host.withSource({
      sessionId: owner, revision, expectedPicks: picks, signal: new AbortController().signal,
    }, async () => {
      await watch.cancel()
      return 'discard this stale result'
    })
    await expect(run).rejects.toThrow()
    expect(host.state(owner).selection.papers).toBe(false)
    expect(isPaperSession(chat)).toBe(false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

function readerSocket() {
  const sent: ServerMessage[] = []
  const socket = {
    data: { sessionId: chat, channel: 'client', sdkToken: null, connectedAt: 0, serverHost: '127.0.0.1', serverPort: 1, localRenderer: true },
    send(text: string) { sent.push(JSON.parse(text)); return 1 },
    close() {},
  } as SessionConnection
  handleWebSocket.open(socket)
  const ask = (paperScope: unknown) => handleWebSocket.message(socket, JSON.stringify({
    type: 'user_message', content: 'Look up a citation', paperScope,
  }))
  return { socket, sent, ask }
}

test('a stale scoped message after reconnect cannot start ordinary chat or borrow a later grant', async () => {
  const start = spyOn(conversationService, 'startSession').mockRejectedValue(Error('Unexpected startup'))
  const send = spyOn(conversationService, 'sendMessage').mockResolvedValue(false)
  spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)
  const { sent, ask } = readerSocket()
  const stale = crypto.randomUUID()
  const event = { type: 'system_notification', subtype: 'paper_library_revoked' } as const
  ask(stale)
  expect(sent).toContainEqual({ ...event, paperScope: stale })
  const grant = crypto.randomUUID()
  const valid = markPaperSession(chat, grant, tmpdir())
  for (const scope of [stale, null, '', { scope: valid }, '/private/path', grant]) {
    sent.length = 0
    ask(scope)
    expect(sent).toContainEqual(scope === stale ? { ...event, paperScope: stale } : event)
    expect(JSON.stringify(sent)).not.toContain('/private/path')
    expect(JSON.stringify(sent)).not.toContain(grant)
    expect(isPaperSession(chat)).toBe(true)
  }
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(getSessionTurnState(chat)).toBe('idle')
  expect(start).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

test('the last SDK write check blocks a retired scope and permits unmarked ordinary history', async () => {
  const scope = markPaperSession(chat, crypto.randomUUID(), tmpdir())
  const { sent, ask } = readerSocket()
  spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)
  spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Fixture')
  spyOn(conversationService, 'hasSession').mockReturnValue(true)
  const checks: boolean[] = []
  spyOn(conversationService, 'sendMessage').mockImplementation(async (_id, _text, _files, options) => {
    if (!checks.length) {
      checks.push(options?.canSend?.() === true)
      await Promise.resolve()
      clearPaperSession(chat)
    }
    checks.push(options?.canSend?.() === true)
    return false // No live SDK connection in this fixture.
  })
  ask(scope)
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(checks).toEqual([true, false])
  expect(sent).toContainEqual({ type: 'system_notification', subtype: 'paper_library_revoked', paperScope: scope })
  expect(getSessionTurnState(chat)).toBe('idle')
  sent.length = 0
  ask(undefined)
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(checks).toEqual([true, false, true])
  stopSessionTurn(chat)
  expect(sent.some(m => m.type === 'system_notification' && m.subtype === 'paper_library_revoked')).toBe(false)
})

test('a replacement while admission is awaiting rejects both the scoped turn and its queued successor', async () => {
  const old = markPaperSession(chat, crypto.randomUUID(), tmpdir())
  const start = spyOn(conversationService, 'startSession').mockRejectedValue(Error('Unexpected startup'))
  const send = spyOn(conversationService, 'sendMessage').mockResolvedValue(false)
  spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)
  const { sent, ask } = readerSocket()
  ask(old)
  ask(old)
  expect(getSessionTurnState(chat)).toBe('blocked')
  const current = markPaperSession(chat, crypto.randomUUID(), tmpdir())
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(current).not.toBe(old)
  expect(sent.filter(m => m.type === 'system_notification' && m.subtype === 'paper_library_revoked')).toEqual(
    Array(2).fill({ type: 'system_notification', subtype: 'paper_library_revoked', paperScope: old }))
  expect(getSessionTurnState(chat)).toBe('idle')
  expect(start).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

for (const mode of ['before-send', 'permission', 'user-stop'] as const) {
  test('revocation settles the WS turn exactly once and allows ordinary resume: ' + mode, async () => {
    const home = mkdtempSync(join(tmpdir(), 'paper-stop-'))
    const stopped = mock(() => {})
    const off = observeSessionTurns(event => { if (event.type === 'stopped' && event.sessionId === chat) stopped() })
    try {
      const { host, close } = await paired(home)
      const { socket, sent, ask } = readerSocket()
      const { paperScope } = host.state(owner)
      if (!paperScope) throw Error('Expected the paired chat scope')
      const launch = args()
      expect(bindPaperLaunch(launch, chat, home)).toBe(true)
      expect(new URL(launch[2]!).searchParams.get('paperGrant')).not.toBe(paperScope)
      expect(launch.join(' ')).not.toContain(paperScope)
      await expect(host.toolAccess(chat, paperScope, new AbortController().signal)).rejects.toThrow('No paper grant')
      let live = mode !== 'before-send'
      spyOn(conversationService, 'hasSession').mockImplementation(() => live)
      spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
      spyOn(conversationService, 'getPendingPermissionRequests').mockImplementation(() => live
        ? [{ requestId: 'approval', input: {}, toolName: 'ResearchLibrary' }] : [])
      const stop = spyOn(conversationService, 'stopSession').mockImplementation(() => { live = false; return true })
      const start = spyOn(conversationService, 'startSession').mockRejectedValue(Error('Unexpected startup'))
      const send = spyOn(conversationService, 'sendMessage').mockResolvedValue(false)
      spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)
      if (live) updateSessionSlashCommands(chat, ['paper-library', 'ordinary'], { notifyClient: false })
      if (live) __markActiveTurnForTests(chat)
      else {
        ask(paperScope)
        ask(paperScope)
      }
      expect(getSessionTurnState(chat)).toBe('blocked')
      if (mode === 'user-stop') handleWebSocket.message(socket, '{"type":"stop_generation"}')
      else await close()
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(start).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
      if (mode !== 'before-send') expect(getSlashCommands(chat)).toEqual([{ name: 'ordinary', description: '' }])
      expect(sent).toContainEqual({ type: 'system_notification', subtype: 'paper_library_revoked', paperScope })
      expect(sent).not.toContainEqual(expect.objectContaining({ subtype: 'slash_commands' }))
      expect(stopped).toHaveBeenCalledTimes(1)
      expect(stop).toHaveBeenCalledTimes(1)
      expect(stop).toHaveBeenCalledWith(chat, { keepTeamWorkers: true })
      expect(sent).toContainEqual({ type: 'status', state: 'idle' })
      if (mode !== 'before-send') expect(sent).toContainEqual({
        type: 'permission_resolved', requestId: 'approval', permissionType: 'tool', allowed: false,
      })
      expect(isPaperSession(chat)).toBe(false)
      expect(host.state(owner).chatId).toBeUndefined()
      expect(host.state(owner).paperScope).toBeUndefined()
      expect(getSessionTurnState(chat)).toBe('idle')
      expect(getSessionChatActivityState(chat)).toBe('idle')
      const resume = ['--resume', chat, '--sdk-url', sdk]
      bindPaperLaunch(resume, chat, home)
      expect(resume).toEqual(['--resume', chat, '--sdk-url', sdk])
      if (mode === 'user-stop') await close()
      expect(stop).toHaveBeenCalledTimes(1)
    } finally {
      off()
      rmSync(home, { recursive: true, force: true })
    }
  })
}

test('a grant revoked while launch metadata is loading never falls back to an ordinary startup', async () => {
  const cwd = tmpdir()
  markPaperSession(chat, crypto.randomUUID(), cwd)
  spyOn(SettingsService.prototype, 'getNextPromptSuggestionsEnabled').mockResolvedValue(false)
  spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
    workDir: cwd, filePath: join(cwd, 'unused.jsonl'), projectDir: 'fixture', transcriptMessageCount: 0, customTitle: null,
  })
  const clear = spyOn(sessionService, 'clearSessionTranscript').mockRejectedValue(Error('Unexpected transcript edit'))
  const start = conversationService.startSession(chat, cwd, sdk)
  clearPaperSession(chat)
  await expect(start).rejects.toMatchObject({ code: 'CLI_SESSION_CONFLICT' })
  expect(clear).not.toHaveBeenCalled()
})

test('a selected chat refuses remote observation, collaboration and scheduled turns before queueing input', async () => {
  markPaperSession(chat, crypto.randomUUID(), tmpdir())
  const close = mock(() => {})
  const send = mock(() => 1)
  const start = spyOn(conversationService, 'startSession').mockRejectedValue(Error('Unexpected startup'))
  const submit = spyOn(conversationService, 'requestControl').mockRejectedValue(Error('Unexpected control request'))
  const endpoint = { serverHost: '127.0.0.1', serverPort: 1, messageId: 'scheduled' }
  handleWebSocket.open({
    data: { ...endpoint, sessionId: chat, remoteClient: true, channel: 'client', sdkToken: null, connectedAt: 0 },
    send, close,
  })
  expect(close).toHaveBeenCalledWith(1008, 'Local paper selection')
  expect(send).not.toHaveBeenCalled()
  expect(isSessionObservedByRemoteClient(chat)).toBe(false)
  await expect(submitSessionTurn(chat, 'Send the quote', { ...endpoint, sourceSessionId: owner }))
    .rejects.toThrow('only available to the local reader')
  const beforeSend = mock(async () => true)
  await expect(submitScheduledTaskTurn(chat, 'Run next step', {
    ...endpoint, beforeSend, scheduledTask: { taskId: 'fixture', runId: 'r1', taskName: 'test', scheduledFor: '2025-01-01T00:00:00Z' },
  })).rejects.toThrow('only available to the local reader')
  expect(beforeSend).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
  expect(getSessionTurnState(chat)).toBe('idle')
})

test('a control startup cannot transfer a revoked paper grant to a later pairing', async () => {
  const cwd = tmpdir()
  markPaperSession(chat, crypto.randomUUID(), cwd)
  spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
    workDir: cwd, filePath: join(cwd, 'unused.jsonl'), projectDir: 'fixture', transcriptMessageCount: 0,
    customTitle: null, permissionMode: 'default', runtimeModelId: 'mock-model',
  })
  spyOn(conversationService, 'hasSession').mockReturnValue(false)
  const start = spyOn(conversationService, 'startSession').mockRejectedValue(Error('Unexpected startup'))
  const pending = ensureCliSessionStartedForControl(chat, new URL('http://127.0.0.1:1'))
  clearPaperSession(chat)
  markPaperSession(chat, crypto.randomUUID(), cwd)
  await expect(pending).rejects.toMatchObject({ code: 'CLI_SESSION_CONFLICT' })
  expect(start).not.toHaveBeenCalled()
})

test('the local route follows the actual workspace and drops the grant on project replacement or renderer exit', async () => {
  const home = mkdtempSync(join(tmpdir(), 'papers-route-'))
  const originalConfig = process.env.CLAUDE_CONFIG_DIR
  const originalToken = process.env[LOCAL_ACCESS_TOKEN_ENV]
  const token = 'temporary-paper-desktop'
  const session = crypto.randomUUID()
  const location = 'selection/' + session
  const project = join(home, 'workspace')
  const replacement = join(home, 'replacement')
  const signal = new AbortController().signal
  type Snapshot = { revision: string; moduleRevisions: { papers: string } }
  const call = async (action: string, revision = 'off', intent?: boolean, remote = false) => {
    const url = new URL('http://127.0.0.1/api/research/' + action)
    if (action === location + '/watch') url.search = '?module=papers&revision=' + revision
    else if (action === 'papers/' + location + '/watch') url.search = '?revision=' + revision
    else if (action !== location) url.search = '?sessionId=' + session + '&revision=' + revision
    return handleApiRequest(new Request(url, {
      method: intent === undefined ? 'GET' : 'PATCH',
      headers: {
        Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Origin: 'file://', 'Sec-Fetch-Mode': 'cors',
      },
      body: intent === undefined ? undefined : JSON.stringify({
        module: 'papers', value: intent, requestId: crypto.randomUUID(), expectedRevision: revision,
      }),
    }), url, { requestKind: 'local-trusted', localRenderer: true, remoteBrowser: remote })
  }
  try {
    process.env.CLAUDE_CONFIG_DIR = join(home, 'config')
    process.env[LOCAL_ACCESS_TOKEN_ENV] = token
    mkdirSync(project)
    mkdirSync(replacement)
    const pdf = createSyntheticPdf([['Methods', 'Local evidence']])
    writeFileSync(join(project, 'local.pdf'), pdf)
    writeFileSync(join(replacement, 'local.pdf'), pdf)
    const directory = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', 'fixture')
    mkdirSync(directory, { recursive: true })
    const filePath = join(directory, session + '.jsonl')
    writeFileSync(filePath, '{}\n')
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      workDir: project, filePath, projectDir: 'fixture', transcriptMessageCount: 0,
      customTitle: null, permissionMode: 'default',
    })
    const cwd = spyOn(conversationService, 'getSessionWorkDir').mockReturnValue(project)
    expect((await call('unavailable-resource/' + location, 'off')).status).toBe(404)
    const initial = await (await call(location)).json() as Snapshot
    expect((await call(location, initial.revision, true, true)).status).toBe(403)
    expect(paperHost.state(session).selection.papers).toBe(false)
    const enabled = await call(location, initial.revision, true)
    expect(enabled.status).toBe(200)
    const revision = (await enabled.json() as Snapshot).moduleRevisions.papers
    const first = await call(location + '/watch', revision)
    expect(first.status).toBe(200)
    const reader = first.body!.getReader()
    expect((await reader.read()).value).toEqual(new Uint8Array([1]))
    expect((await call(location + '/watch', revision)).status).toBe(409)
    expect(paperHost.state(session).revision).toBe(revision)
    const op = await paperHost.access(session, revision, signal, true)
    let url: string
    try {
      const item = (await importPaper(op, importSchema.parse({
        requestId: 'real-workspace', pdf: { storage: 'external', relative: 'local.pdf' },
      }))).items[0]!
      const paper = op.store.require(item.id)
      const file = paper.attachments[0]!
      url = 'papers/file/' + file.sourceId
      paperHost.choose(session, op, [{
        id: item.id, sourceId: file.sourceId, revision: item.revision, sourceRevision: file.revision,
      }], 'first')
    } finally {
      op.store.close()
    }
    const current = await call(url, revision)
    expect(current.headers.get('Content-Type')).toBe('application/pdf')
    expect(Buffer.from(await current.arrayBuffer())).toEqual(Buffer.from(pdf))
    cwd.mockReturnValue(replacement)
    expect((await call(url, revision)).status).toBe(403)
    expect(paperHost.state(session).selection.papers).toBe(false)
    expect((await reader.read()).done).toBe(true)
    const disabled = await (await call(location)).json() as Snapshot
    const restored = await call(location, disabled.revision, true)
    expect(restored.status).toBe(200)
    const next = (await restored.json() as Snapshot).moduleRevisions.papers
    expect(next).not.toBe(revision)
    expect((await call(url, next)).status).toBe(403)
    const watch = await call('papers/' + location + '/watch', next)
    expect(watch.status).toBe(200)
    const legacy = watch.body!.getReader()
    expect((await legacy.read()).value).toEqual(new Uint8Array([1]))
    expect((await call(url, revision)).status).toBe(403)
    expect((await call('papers/capabilities', next)).status).toBe(200)
    await legacy.cancel()
    expect(paperHost.state(session).selection.papers).toBe(false)
    expect((await call(url, next)).status).toBe(403)
  } finally {
    researchLifecycle.revoke?.(session)
    emitSessionTurnEvent({ type: 'deleted', sessionId: session })
    if (originalToken === undefined) delete process.env[LOCAL_ACCESS_TOKEN_ENV]
    else process.env[LOCAL_ACCESS_TOKEN_ENV] = originalToken
    if (originalConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = originalConfig
    rmSync(home, { recursive: true, force: true })
  }
})

test('aborting an in-flight workspace lookup cannot re-enable a withdrawn grant', async () => {
  const controller = new AbortController()
  const host = new PaperHost({
    async workspace() {
      controller.abort()
      return { scopeId: 'project', cwd: tmpdir(), home: tmpdir(), canStartChat: true, async external() { throw Error() } }
    },
    stop() {},
  })
  await expect(host.select(owner, {
    module: 'papers', value: true, expectedRevision: 'off', requestId: 'pending',
  }, controller.signal)).rejects.toThrow()
  expect(host.state(owner).selection.papers).toBe(false)
})
