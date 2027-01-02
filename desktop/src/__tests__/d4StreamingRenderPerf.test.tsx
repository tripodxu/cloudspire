import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom'
import { act, render, screen } from '@testing-library/react'
import { useTabStore } from '@/stores/tabStore'
import { createDefaultSessionState, useChatStore } from '@/stores/chatStore'
import { AssistantMessage } from '@/components/chat/AssistantMessage'
import { CodeViewer } from '@/components/chat/CodeViewer'
import { wsManager } from '@/api/websocket'
import { installHiddenSessionRelease } from '@/stores/hiddenSessionRelease'

function seedConnectedSession(sessionId: string) {
  useTabStore.setState({
    tabs: [{ sessionId, title: 'D4 Test', type: 'session', status: 'running' }],
    activeTabId: sessionId,
  })
  useChatStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      [sessionId]: {
        ...createDefaultSessionState(),
        connectionState: 'connected',
        historyHydrated: true,
        historyStatus: 'ready',
        historyBootstrapDisabled: true,
        chatState: 'streaming',
      },
    },
  }))
}

describe('D4 rendering, delta batching, and store guard regressions', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useTabStore.setState({ tabs: [], activeTabId: null })
    useChatStore.setState({ sessions: {} })
  })

  afterEach(() => {
    for (const session of Object.values(useChatStore.getState().sessions)) {
      if (session.elapsedTimer) clearInterval(session.elapsedTimer)
    }
    useChatStore.setState({ sessions: {} })
    useTabStore.setState({ tabs: [], activeTabId: null })
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('skips redundant subscriber notifications in tabStore.updateTabStatus and updateTabTitle when unchanged', () => {
    useTabStore.setState({
      tabs: [{ sessionId: 's1', title: 'Alpha', type: 'session', status: 'idle' }],
      activeTabId: 's1',
    })
    let notifications = 0
    const unsub = useTabStore.subscribe(() => { notifications += 1 })

    try {
      useTabStore.getState().updateTabStatus('s1', 'idle')
      useTabStore.getState().updateTabTitle('s1', 'Alpha')
      useTabStore.getState().updateTabStatus('missing', 'running')
      expect(notifications).toBe(0)

      useTabStore.getState().updateTabStatus('s1', 'running')
      expect(notifications).toBe(1)
      useTabStore.getState().updateTabStatus('s1', 'running')
      expect(notifications).toBe(1)

      useTabStore.getState().updateTabTitle('s1', 'Beta')
      expect(notifications).toBe(2)
      useTabStore.getState().updateTabTitle('s1', 'Beta')
      expect(notifications).toBe(2)
    } finally {
      unsub()
    }
  })

  it('only enumerates the session map for the immutable copy when flushing a stream across five tabs', () => {
    const ids = ['live', 'approval', 'terminal', 'team', 'idle']
    const sid = 'live'
    seedConnectedSession(sid)
    useTabStore.setState({
      tabs: ids.map(sessionId => ({ sessionId, title: sessionId, type: 'session', status: 'idle' })),
      activeTabId: sid,
    })
    const original = useChatStore.getState().sessions
    const sessions = { ...original }
    for (const id of ids.slice(1)) sessions[id] = createDefaultSessionState()
    useChatStore.setState({ sessions })
    const uninstall = installHiddenSessionRelease(useChatStore, { inactiveTabIdleMs: 180_000 })
    try {
      const send = (text: string) => useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text })
      send('first ')
      const enumerated = vi.fn(Reflect.ownKeys)
      const prior = useChatStore.getState().sessions
      useChatStore.setState({ sessions: new Proxy<typeof prior>(prior, { ownKeys: enumerated }) })
      enumerated.mockClear()
      for (let i = 0; i < 199; i++) send('文')
      vi.advanceTimersByTime(50)
      // Steady-state streaming text flushes update the isolated streamingSlotStore
      // and mutate the live session slot in place without copying the sessions map.
      expect(enumerated).toHaveBeenCalledTimes(0)
      const updated = useChatStore.getState().sessions
      expect(updated[sid]?.streamingText).toBe('first ' + '文'.repeat(199))
      for (const id of ids.slice(1)) expect(updated[id]).toBe(prior[id])
    } finally {
      uninstall()
    }
  })

  it('coalesces 200 text deltas while flushing cleanly at permission and message_complete boundaries', () => {
    const sid = 'd4-stream-session'
    vi.spyOn(wsManager, 'connect').mockImplementation(() => {})
    vi.spyOn(wsManager, 'send').mockImplementation(() => {})
    seedConnectedSession(sid)

    let storeCommits = 0
    const unsub = useChatStore.subscribe(() => { storeCommits += 1 })

    try {
      const expectedParts: string[] = []
      act(() => {
        useChatStore.getState().handleServerMessage(sid, {
          type: 'content_start',
          blockType: 'text',
        })
        for (let i = 0; i < 100; i++) {
          const piece = `chunk-${i} `
          expectedParts.push(piece)
          useChatStore.getState().handleServerMessage(sid, {
            type: 'content_delta',
            text: piece,
          })
        }
      })
      // 100 synchronous deltas must be coalesced into far fewer store commits (< 10).
      expect(storeCommits).toBeLessThan(10)

      // Permission boundary MUST synchronously flush buffered text before showing approval.
      act(() => {
        useChatStore.getState().handleServerMessage(sid, {
          type: 'permission_request',
          requestId: 'req-d4-1',
          toolName: 'Bash',
          input: { command: 'echo hi' },
        })
      })
      const afterPerm = useChatStore.getState().sessions[sid]!
      expect(afterPerm.chatState).toBe('permission_pending')
      const textAfterPerm = (afterPerm.streamingText || '') +
        afterPerm.messages.filter(m => m.type === 'assistant_text').map(m => m.content).join('')
      expect(textAfterPerm).toContain('chunk-99')

      // Next 100 deltas followed by message_complete commit full text in exact order.
      const secondHalf: string[] = []
      act(() => {
        for (let i = 100; i < 200; i++) {
          const piece = `tail-${i} `
          secondHalf.push(piece)
          useChatStore.getState().handleServerMessage(sid, {
            type: 'content_delta',
            text: piece,
          })
        }
        useChatStore.getState().handleServerMessage(sid, {
          type: 'message_complete',
          usage: { input_tokens: 50, output_tokens: 200 },
        })
      })
      const finalSession = useChatStore.getState().sessions[sid]!
      expect(finalSession.chatState).toBe('idle')
      expect(finalSession.streamingText).toBe('')
      const combined = finalSession.messages
        .filter(m => m.type === 'assistant_text')
        .map(m => m.content)
        .join('')
      expect(combined).toContain(expectedParts.join('').trim())
      expect(combined).toContain(secondHalf.join('').trim())
    } finally {
      unsub()
    }
  })

  it('releases rendered and buffered tool input together when the transcript is cleared', () => {
    const sid = 'd4-clear-tool'
    seedConnectedSession(sid)
    const store = useChatStore.getState()
    store.handleServerMessage(sid, { type: 'content_start', blockType: 'tool_use', toolUseId: 'id', toolName: 'Write' })
    store.handleServerMessage(sid, { type: 'content_delta', toolInput: '{"text":"part' })
    vi.advanceTimersByTime(50)
    expect(useChatStore.getState().sessions[sid]?.streamingToolInput).toBe('{"text":"part')
    store.handleServerMessage(sid, { type: 'content_delta', toolInput: 'ial"}' })
    store.clearMessages(sid)
    vi.advanceTimersByTime(100)
    expect(useChatStore.getState().sessions[sid]).toMatchObject({
      messages: [], streamingToolInput: '', streamingResponseChars: 0, activeToolUseId: null, activeToolName: null,
    })
  })

  it('cancels pending streaming text delta timer on clearMessages so stale chunks cannot leak', () => {
    const sid = 'd4-clear-session'
    seedConnectedSession(sid)

    act(() => {
      useChatStore.getState().handleServerMessage(sid, {
        type: 'content_start',
        blockType: 'text',
      })
      useChatStore.getState().handleServerMessage(sid, {
        type: 'content_delta',
        text: 'stale-before-clear',
      })
      useChatStore.getState().clearMessages(sid)
      vi.advanceTimersByTime(100)
    })

    const session = useChatStore.getState().sessions[sid]!
    expect(session.messages).toEqual([])
    expect(session.streamingText).toBe('')
  })

  it('segments multi-paragraph streaming AssistantMessage above minSegmentChars and settles cleanly on completion', () => {
    const longFirstParagraph = `Paragraph one settled content. ${'alpha beta gamma delta '.repeat(100)}`
    const longStreaming = [
      longFirstParagraph,
      '',
      'Paragraph two settled content.',
      '',
      'Live tail still typing...',
    ].join('\n')

    const { container, rerender } = render(
      <AssistantMessage content={longStreaming} isStreaming />,
    )
    const segHost = container.querySelector('[data-assistant-streaming-segments]')
    expect(segHost).not.toBeNull()
    expect(Number(segHost?.getAttribute('data-assistant-streaming-segments'))).toBeGreaterThanOrEqual(1)
    expect(screen.getByText(/Paragraph one settled content/)).toBeInTheDocument()
    expect(screen.getByText(/Live tail still typing/)).toBeInTheDocument()

    rerender(<AssistantMessage content={longStreaming} isStreaming={false} />)
    expect(container.querySelector('[data-assistant-streaming-segments]')).toBeNull()
    expect(screen.getByText(/Paragraph one settled content/)).toBeInTheDocument()
    expect(screen.getByText(/Live tail still typing/)).toBeInTheDocument()
  })

  it('keeps CodeViewer on Prism while streaming without mounting Shiki container', () => {
    const { container } = render(
      <CodeViewer code={'const x = 1\nconsole.log(x)'} language="ts" streaming />,
    )
    expect(container.querySelector('[data-highlight-engine="shiki"]')).toBeNull()
    expect(container.textContent).toContain('const x = 1')
  })
})
