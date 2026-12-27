import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { wsManager } from '@/api/websocket'
import { createDefaultSessionState, useChatStore } from './chatStore'
import { useTabStore } from './tabStore'

vi.mock('@/lib/desktopNotifications', () => ({ notifyDesktop: vi.fn() }))
vi.mock('@/lib/completionSound', () => ({ playCompletionSound: vi.fn() }))

const session = (id = 'a') => useChatStore.getState().sessions[id]!
const delta = (text: string, id = 'a') =>
  useChatStore.getState().handleServerMessage(id, { type: 'content_delta', text })

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(wsManager, 'send').mockImplementation(() => {})
  vi.spyOn(wsManager, 'isConnected').mockReturnValue(true)
  useTabStore.setState({ activeTabId: 'a', tabs: ['a', 'b'].map(sessionId => ({
    sessionId, title: 'Same', type: 'session', status: 'running',
  })) })
  const create = () => ({
    ...createDefaultSessionState(), chatState: 'streaming' as const,
    connectionState: 'connected' as const, historyBootstrapDisabled: true,
  })
  useChatStore.setState({ sessions: { a: create(), b: create() } })
})

afterEach(() => {
  // Drain any pending module-level delta even if an assertion interrupted a turn.
  vi.advanceTimersByTime(60)
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  useChatStore.setState({ sessions: {}, unreadCompletions: new Map() })
  useTabStore.setState({ tabs: [], activeTabId: null })
})

it('shows only the opening active chunk immediately and never overtakes an earlier background chunk on switch', () => {
  const previous = session()
  delta('')
  delta('A')
  expect(session().streamingText).toBe('A')
  expect(previous.streamingText).toBe('')
  delta('B')
  delta('C')
  delta('1', 'b')
  useTabStore.setState({ activeTabId: 'b' })
  delta('2', 'b')
  vi.advanceTimersByTime(49)
  expect(session().streamingText).toBe('A')
  expect(session('b').streamingText).toBe('')
  vi.advanceTimersByTime(1)
  expect(session()).toMatchObject({ streamingText: 'ABC', streamingResponseChars: 3 })
  expect(session('b')).toMatchObject({ streamingText: '12', streamingResponseChars: 2 })
})

it('commits both the visible and queued fragments exactly once on completion before the timer', () => {
  delta('First ')
  delta('second')
  useTabStore.setState({ activeTabId: 'b' })
  useChatStore.getState().handleServerMessage('a', {
    type: 'message_complete', usage: { input_tokens: 1, output_tokens: 1 },
  })
  vi.advanceTimersByTime(60)
  expect(session().messages).toMatchObject([{ type: 'assistant_text', content: 'First second' }])
  expect(session().streamingText).toBe('')
  expect(session('b').messages).toHaveLength(0)
})

it('keeps the visible and queued text before the stop marker and ignores late deltas', () => {
  delta('First ')
  delta('second')
  useChatStore.getState().stopGeneration('a')
  delta('late')
  vi.advanceTimersByTime(60)
  expect(session().messages).toMatchObject([
    { type: 'assistant_text', content: 'First second' },
    { type: 'system', generationStopped: true },
  ])
  expect(session().streamingText).toBe('')
})

it('flushes in order across a tool boundary without publishing partial tool input early', () => {
  delta('First ')
  delta('second')
  const { handleServerMessage } = useChatStore.getState()
  handleServerMessage('a', { type: 'content_start', blockType: 'tool_use', toolName: 'Read', toolUseId: 'read' })
  handleServerMessage('a', { type: 'content_delta', toolInput: '{"file_path":' })
  expect(session().messages).toMatchObject([
    { type: 'assistant_text', content: 'First second' },
    { type: 'tool_use', toolUseId: 'read', partialInput: '' },
  ])
  vi.advanceTimersByTime(50)
  expect(session().streamingText).toBe('')
  expect(session().streamingToolInput).toBe('{"file_path":')
})
