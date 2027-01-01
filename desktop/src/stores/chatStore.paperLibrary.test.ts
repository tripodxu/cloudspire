import { afterEach, expect, test, vi } from 'vitest'
import { sessionsApi } from '../api/sessions'
import { wsManager } from '../api/websocket'
import { createDefaultSessionState, useChatStore } from './chatStore'
import { bindSelectionScope, expireSelectionScope, getSelectionScope } from './selectionScope'

afterEach(() => {
  useChatStore.setState({ sessions: {} })
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const library = { name: 'paper-library', description: 'Check evidence' }
const ordinary = { name: 'paper-library-tools', description: 'Independent command' }
const project = { ...library, description: 'Local skill', source: 'project' as const, kind: 'skill' as const }
const revoked = { type: 'system_notification' as const, subtype: 'paper_library_revoked' }

function reader(id: string, chatState: 'idle' | 'streaming' = 'idle') {
  vi.useFakeTimers()
  const send = vi.spyOn(wsManager, 'send').mockImplementation(() => {})
  const online = vi.spyOn(wsManager, 'isConnected').mockReturnValue(true)
  const current = {
    ...createDefaultSessionState(), chatState, connectionState: 'connected' as const,
    historyBootstrapDisabled: true, slashCommands: [library],
  }
  useChatStore.setState({ sessions: { [id]: current, ordinary: { ...current } } })
  const binding = { ownerId: 'source', count: 2, paperScope: crypto.randomUUID() }
  bindSelectionScope(id, binding)
  const turns = () => send.mock.calls.filter(([, frame]) => frame.type === 'user_message')
  return { store: useChatStore.getState(), binding, turns, online }
}

const question = { content: 'Check Table 2', displayContent: 'Check Table 2' }

test('sends the current selection on every question and resend without copying its marker to history or ordinary chats', () => {
  const id = 'direct-reader'
  const { store, binding, turns } = reader(id)
  expect(store.sendMessage(id, question.content)).toBe(true)
  store.handleServerMessage(id, { type: 'user_message_replay', content: question.content })
  expect(store.sendMessage(id, 'Check the units too')).toBe(true)
  expect(store.sendMessage('ordinary', question.content)).toBe(true)
  expect(turns()).toMatchObject([
    [id, { content: question.content, paperScope: binding.paperScope }],
    [id, { content: 'Check the units too', paperScope: binding.paperScope }],
    ['ordinary', { content: question.content }],
  ])
  expect(turns()[2]![1]).not.toHaveProperty('paperScope')
  expect(JSON.stringify(store.getSession(id).messages)).not.toContain(binding.paperScope)
})

test.each(['idle', 'streaming'] as const)('keeps the original selection on queued edits and refuses a stale %s send', state => {
  const id = 'queued-' + state
  const { store, binding, turns } = reader(id, state)
  const first = store.queueUserMessage(id, question)
  store.updateQueuedUserMessage(id, first, 'Check Table 3')
  store.sendQueuedUserMessage(id, first)
  expect(turns()).toMatchObject([[id, { content: 'Check Table 3', paperScope: binding.paperScope }]])
  const second = store.queueUserMessage(id, question)
  const snapshot = store.getSession(id)
  bindSelectionScope(id, { ...binding, paperScope: crypto.randomUUID() })
  expect(store.getSession(id).queuedUserMessages).toEqual([])
  // Even a retained pre-reconnect queue cannot migrate to a replacement grant.
  useChatStore.setState({ sessions: { [id]: snapshot } })
  store.sendQueuedUserMessage(id, second)
  expect(turns()).toHaveLength(1)
  expect(store.getSession(id).queuedUserMessages).toEqual([])
})

test('rejects extra files and session references on direct sends, enqueue and mid-turn edits', () => {
  const id = 'limited-reader'
  const { store, turns } = reader(id, 'streaming')
  const attachments = [{ type: 'file' as const, path: '/fixture/other.pdf' }]
  const sessionReferences = [{ sessionId: 'ordinary' }]
  expect(store.sendMessage(id, question.content, attachments)).toBe(false)
  expect(store.sendMessage(id, question.content, [], { sessionReferences })).toBe(false)
  for (const extra of [{ attachments }, { sessionReferences }]) {
    store.queueUserMessage(id, { ...question, ...extra })
    expect(store.getSession(id).queuedUserMessages).toEqual([])
    const queued = store.queueUserMessage(id, question)
    store.updateQueuedUserMessage(id, queued, 'also check this', extra)
    store.sendQueuedUserMessage(id, queued)
    expect(store.getSession(id).queuedUserMessages).toEqual([])
  }
  expect(turns()).toEqual([])
  expect(store.getSession(id).messages).toEqual([])
})

test('does not reroute local requests or send the original queued question after a refused edit', () => {
  const id = 'reader-input'
  const { store, turns, binding } = reader(id, 'streaming')
  for (const text of ['用 Q:\\fixture\\other.pdf 核对图 2', '只在本机查看图 2', '/btw compare the results']) {
    expect(store.sendMessage(id, text)).toBe(false)
    store.queueUserMessage(id, { content: text, displayContent: text })
    expect(store.getSession(id).queuedUserMessages).toEqual([])
    const queued = store.queueUserMessage(id, question)
    store.updateQueuedUserMessage(id, queued, 'check the figure', { modelContent: text })
    store.sendQueuedUserMessage(id, queued)
    expect(store.getSession(id).queuedUserMessages).toEqual([])
  }
  const queued = store.queueUserMessage(id, question)
  store.updateQueuedUserMessage(id, queued, '/btw something else')
  store.sendQueuedUserMessage(id, queued)
  expect(turns()).toEqual([])
  const content = '图 2 中的降雨单位是 mm/h 吗？'
  expect(store.sendMessage(id, content)).toBe(true)
  expect(turns()).toMatchObject([[id, { content, paperScope: binding.paperScope }]])
})

test('only expires a matching grant and clears pending work without affecting other chats', () => {
  const id = 'revoked-reader'
  const { store, binding, turns } = reader(id)
  store.queueUserMessage(id, question)
  store.queueUserMessage('ordinary', question)
  store.handleServerMessage(id, { ...revoked, paperScope: 'older-grant' })
  expect(getSelectionScope(id)?.active).toBe(true)
  expect(store.getSession(id).slashCommands).toEqual([library])
  expect(store.getSession(id).queuedUserMessages).toHaveLength(1)
  store.handleServerMessage(id, { ...revoked, paperScope: binding.paperScope })
  expect(getSelectionScope(id)?.active).toBe(false)
  expect(store.getSession(id).queuedUserMessages).toEqual([])
  expect(store.getSession('ordinary').queuedUserMessages).toHaveLength(1)
  expect(store.sendMessage(id, question.content)).toBe(false)
  store.queueUserMessage(id, question)
  expect(store.getSession(id).queuedUserMessages).toEqual([])
  expect(turns()).toEqual([])
})

test('never buffers a disconnected selection in the transport and keeps ordinary reconnect behavior', () => {
  const id = 'offline-reader'
  const { store, online, turns } = reader(id)
  const queued = store.queueUserMessage(id, question)
  online.mockReturnValue(false)
  expect(store.sendMessage(id, question.content)).toBe(false)
  store.sendQueuedUserMessage(id, queued)
  expect(store.getSession(id).messages).toEqual([])
  expect(store.sendMessage('ordinary', question.content)).toBe(true)
  expect(turns()).toMatchObject([['ordinary', { content: question.content }]])
  expireSelectionScope(id)
  online.mockReturnValue(true)
  expect(store.sendMessage(id, question.content)).toBe(false)
  expect(store.getSession(id).queuedUserMessages).toEqual([])
})

test('a legacy notice still retires a reader without any slash commands', () => {
  const id = 'legacy-reader'
  const { store } = reader(id)
  useChatStore.setState({ sessions: { [id]: createDefaultSessionState() } })
  store.handleServerMessage(id, revoked)
  expect(getSelectionScope(id)?.active).toBe(false)
})

test('paper revocation discards delayed command discovery without another GET or a change to other sessions', async () => {
  const get = vi.spyOn(sessionsApi, 'getSlashCommands').mockResolvedValue({ commands: [library, ordinary] })
  const peer = { ...createDefaultSessionState(), slashCommands: [library] }
  useChatStore.setState({ sessions: {
    selected: { ...createDefaultSessionState(), slashCommands: [ordinary] },
    peer,
  } })
  const send = useChatStore.getState().handleServerMessage
  send('selected', { type: 'system_notification', subtype: 'slash_commands', data: [library] })
  expect(get).toHaveBeenCalledTimes(1)
  expect(useChatStore.getState().sessions.selected?.slashCommands).toContainEqual(library)
  send('selected', revoked)
  await Promise.resolve()
  expect(get).toHaveBeenCalledTimes(1)
  expect(useChatStore.getState().sessions.selected?.slashCommands).toEqual([ordinary])
  expect(useChatStore.getState().sessions.peer).toBe(peer)
})

test('the dedicated event leaves a user-defined skill with the same name intact', () => {
  const get = vi.spyOn(sessionsApi, 'getSlashCommands').mockResolvedValue({ commands: [] })
  useChatStore.setState({ sessions: { selected: {
    ...createDefaultSessionState(), slashCommands: [project, ordinary],
  } } })
  useChatStore.getState().handleServerMessage('selected', revoked)
  expect(get).not.toHaveBeenCalled()
  expect(useChatStore.getState().sessions.selected?.slashCommands).toEqual([project, ordinary])
})
