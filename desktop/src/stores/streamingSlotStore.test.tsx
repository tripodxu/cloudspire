import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom'
import { act, cleanup, render, screen } from '@testing-library/react'
import { useShallow } from 'zustand/react/shallow'
import { wsManager } from '@/api/websocket'
import { MessageList } from '@/components/chat/MessageList'
import { StreamingTextTail } from '@/components/chat/StreamingTextTail'
import { createDefaultSessionState, useChatStore } from '@/stores/chatStore'
import {
  clearStreamingSlot,
  patchStreamingSlot,
  resetStreamingSlotStore,
  setStreamingSlot,
  useStreamingSlotStore,
} from '@/stores/streamingSlotStore'
import { useTabStore } from '@/stores/tabStore'

function seedStreamingSession(sessionId: string) {
  useTabStore.setState({
    tabs: [{ sessionId, title: 'Streaming Isolation Test', type: 'session', status: 'running' }],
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

describe('streamingSlotStore and 20 Hz streaming isolation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(wsManager, 'connect').mockImplementation(() => {})
    vi.spyOn(wsManager, 'send').mockImplementation(() => {})
    vi.spyOn(wsManager, 'disconnect').mockImplementation(() => {})
    useTabStore.setState({ tabs: [], activeTabId: null })
    useChatStore.setState({ sessions: {} })
    resetStreamingSlotStore()
  })

  afterEach(() => {
    cleanup()
    for (const session of Object.values(useChatStore.getState().sessions)) {
      if (session.elapsedTimer) clearInterval(session.elapsedTimer)
    }
    useChatStore.setState({ sessions: {} })
    useTabStore.setState({ tabs: [], activeTabId: null })
    resetStreamingSlotStore()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('tracks per-session slots, skips no-op writes, and prunes empty slots', () => {
    const listener = vi.fn()
    const unsubscribe = useStreamingSlotStore.subscribe(listener)
    try {
      setStreamingSlot('s1', { streamingText: 'hello', streamingToolInput: '', streamingResponseChars: 5 })
      setStreamingSlot('s1', { streamingText: 'hello', streamingToolInput: '', streamingResponseChars: 5 })
      expect(listener).toHaveBeenCalledTimes(1)
      expect(useStreamingSlotStore.getState().bySession.s1).toEqual({
        streamingText: 'hello',
        streamingToolInput: '',
        streamingResponseChars: 5,
      })

      patchStreamingSlot('s1', { streamingText: 'hello world', streamingResponseChars: 11 })
      patchStreamingSlot('s1', { streamingText: 'hello world' })
      expect(listener).toHaveBeenCalledTimes(2)
      expect(useStreamingSlotStore.getState().bySession.s1?.streamingText).toBe('hello world')

      setStreamingSlot('s1', { streamingText: '', streamingToolInput: '', streamingResponseChars: 0 })
      expect(listener).toHaveBeenCalledTimes(3)
      expect(useStreamingSlotStore.getState().bySession.s1).toBeUndefined()

      clearStreamingSlot('s1')
      expect(listener).toHaveBeenCalledTimes(3)
    } finally {
      unsubscribe()
    }
  })

  it('isolates steady-state text delta flushes to the leaf subscriber without notifying useChatStore', () => {
    const sid = 'stream-iso-1'
    seedStreamingSession(sid)

    let parentRenders = 0
    let leafRenders = 0

    function LeafObserver({ sessionId }: { sessionId: string }) {
      leafRenders += 1
      const text = useStreamingSlotStore((s) => s.bySession[sessionId]?.streamingText ?? '')
      return <div data-testid="leaf-text">{text}</div>
    }

    function ParentHarness({ sessionId }: { sessionId: string }) {
      parentRenders += 1
      const { hasStreamingText, chatState } = useChatStore(useShallow((s) => {
        const sess = s.sessions[sessionId]
        return {
          hasStreamingText: Boolean(sess?.streamingText),
          chatState: sess?.chatState ?? 'idle',
        }
      }))
      return (
        <div data-testid="parent-state" data-has-streaming={String(hasStreamingText)} data-chat-state={chatState}>
          {hasStreamingText && (
            <>
              <LeafObserver sessionId={sessionId} />
              <StreamingTextTail
                sessionId={sessionId}
                isStreaming={chatState === 'streaming'}
                railPosition="end"
                railClassName="chat-turn-rail chat-turn-rail--end"
                navigationKey="streaming-assistant-message"
              />
            </>
          )}
        </div>
      )
    }

    render(<ParentHarness sessionId={sid} />)
    expect(screen.getByTestId('parent-state')).toHaveAttribute('data-has-streaming', 'false')
    expect(parentRenders).toBe(1)
    expect(leafRenders).toBe(0)

    const chatStoreListener = vi.fn()
    const unsubscribeChat = useChatStore.subscribe(chatStoreListener)
    try {
      // Transition '' -> 'a' MUST notify useChatStore so hasStreamingText flips true.
      act(() => {
        useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: 'a' })
      })
      expect(chatStoreListener).toHaveBeenCalledTimes(2) // content_delta + ensureElapsedTimer
      expect(screen.getByTestId('parent-state')).toHaveAttribute('data-has-streaming', 'true')
      expect(screen.getByTestId('leaf-text')).toHaveTextContent('a')
      expect(useChatStore.getState().sessions[sid]?.streamingText).toBe('a')
      expect(useStreamingSlotStore.getState().bySession[sid]?.streamingText).toBe('a')

      const parentRendersAfterStart = parentRenders
      const leafRendersAfterStart = leafRenders
      chatStoreListener.mockClear()

      // Steady-state 50ms delta flushes ('a' -> 'ab' -> 'abc') must NOT notify
      // useChatStore or re-render ParentHarness, while updating leaf & store state.
      act(() => {
        useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: 'b' })
        vi.advanceTimersByTime(50)
      })
      act(() => {
        useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: 'c' })
        vi.advanceTimersByTime(50)
      })

      expect(chatStoreListener).toHaveBeenCalledTimes(0)
      expect(parentRenders).toBe(parentRendersAfterStart)
      expect(leafRenders).toBe(leafRendersAfterStart + 2)
      expect(screen.getByTestId('leaf-text')).toHaveTextContent('abc')
      expect(useChatStore.getState().sessions[sid]?.streamingText).toBe('abc')
      expect(useChatStore.getState().sessions[sid]?.streamingResponseChars).toBe(3)
      expect(useStreamingSlotStore.getState().bySession[sid]).toEqual({
        streamingText: 'abc',
        streamingToolInput: '',
        streamingResponseChars: 3,
      })

      // Transition 'abc' -> '' on message_complete MUST notify useChatStore,
      // flip hasStreamingText back to false, commit message, and clear slot.
      act(() => {
        useChatStore.getState().handleServerMessage(sid, {
          type: 'message_complete',
          usage: { input_tokens: 10, output_tokens: 3 },
        })
      })

      expect(chatStoreListener).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('parent-state')).toHaveAttribute('data-has-streaming', 'false')
      expect(useChatStore.getState().sessions[sid]?.streamingText).toBe('')
      expect(useChatStore.getState().sessions[sid]?.messages.at(-1)).toMatchObject({
        type: 'assistant_text',
        content: 'abc',
      })
      expect(useStreamingSlotStore.getState().bySession[sid]?.streamingText ?? '').toBe('')
    } finally {
      unsubscribeChat()
    }
  })

  it('notifies useChatStore when leading whitespace transitions to visible streaming text, then stays isolated', () => {
    const sid = 'stream-whitespace-transition'
    seedStreamingSession(sid)

    // Ensure elapsedTimer is already attached so only streaming commits notify useChatStore.
    const chatStoreListener = vi.fn()
    const unsubscribeChat = useChatStore.subscribe(chatStoreListener)
    try {
      act(() => {
        useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: '\n  ' })
      })
      expect(chatStoreListener).toHaveBeenCalled()
      chatStoreListener.mockClear()

      // Additional whitespace stays invisible -> hot path (0 useChatStore notifications).
      act(() => {
        useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: '  ' })
        vi.advanceTimersByTime(50)
      })
      expect(chatStoreListener).toHaveBeenCalledTimes(0)
      expect(useChatStore.getState().sessions[sid]?.streamingText).toBe('\n    ')

      // Whitespace -> visible text MUST notify useChatStore so MessageList mounts StreamingTextTail.
      act(() => {
        useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: 'hello' })
        vi.advanceTimersByTime(50)
      })
      expect(chatStoreListener).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[sid]?.streamingText).toBe('\n    hello')
      chatStoreListener.mockClear()

      // Subsequent visible chunks stay isolated on hot path (0 useChatStore notifications).
      act(() => {
        useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: ' world' })
        vi.advanceTimersByTime(50)
      })
      expect(chatStoreListener).toHaveBeenCalledTimes(0)
      expect(useChatStore.getState().sessions[sid]?.streamingText).toBe('\n    hello world')
      expect(useStreamingSlotStore.getState().bySession[sid]?.streamingText).toBe('\n    hello world')
    } finally {
      unsubscribeChat()
    }
  })

  it('clears streamingSlotStore on clearMessages and disconnectSession', () => {
    const sid = 'stream-cleanup'
    seedStreamingSession(sid)

    act(() => {
      useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: 'hello' })
      useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: ' world' })
      vi.advanceTimersByTime(50)
    })
    expect(useStreamingSlotStore.getState().bySession[sid]?.streamingText).toBe('hello world')

    act(() => {
      useChatStore.getState().clearMessages(sid)
    })
    expect(useStreamingSlotStore.getState().bySession[sid]).toBeUndefined()

    act(() => {
      useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: 'again' })
    })
    expect(useStreamingSlotStore.getState().bySession[sid]?.streamingText).toBe('again')

    act(() => {
      useChatStore.getState().disconnectSession(sid)
    })
    expect(useStreamingSlotStore.getState().bySession[sid]).toBeUndefined()
  })

  it('renders StreamingTextTail only for non-whitespace text and updates on slot patches', () => {
    const sid = 'tail-render'
    const { container } = render(
      <StreamingTextTail
        sessionId={sid}
        isStreaming
        railPosition="end"
        railClassName="chat-turn-rail chat-turn-rail--end"
        navigationKey="streaming-assistant-message"
      />,
    )
    expect(container.firstChild).toBeNull()

    act(() => {
      patchStreamingSlot(sid, { streamingText: '  \n  ' })
    })
    expect(container.firstChild).toBeNull()

    act(() => {
      patchStreamingSlot(sid, { streamingText: 'Live streaming tail' })
    })
    const wrapper = container.querySelector('[data-chat-render-item-key="streaming-assistant-message"]')
    expect(wrapper).toHaveAttribute('data-turn-rail', 'end')
    expect(screen.getByText('Live streaming tail')).toBeInTheDocument()
  })

  it('updates real MessageList streaming tail and sticky-bottom auto-scroll with zero useChatStore notifications', () => {
    const sid = 'message-list-iso'
    seedStreamingSession(sid)

    const queuedFrames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
      queuedFrames.push(callback)
      return queuedFrames.length
    }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const flushFrames = () => {
      const callbacks = queuedFrames.splice(0)
      act(() => {
        for (const callback of callbacks) callback(performance.now())
      })
    }

    const { container } = render(<MessageList sessionId={sid} />)
    const scroller = container.querySelector('.overflow-y-auto') as HTMLDivElement
    let scrollTop = 600
    let scrollHeight = 1000
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 })
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value },
    })
    flushFrames()

    // Opening chunk commits through useChatStore so MessageList mounts StreamingTextTail.
    act(() => {
      useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: 'Hello' })
    })
    expect(container.querySelector('[data-chat-render-item-key="streaming-assistant-message"]')).toBeTruthy()
    expect(screen.getByText('Hello')).toBeInTheDocument()

    const chatStoreListener = vi.fn()
    const unsubscribeChat = useChatStore.subscribe(chatStoreListener)
    try {
      scrollHeight = 1240
      for (let i = 1; i <= 5; i += 1) {
        act(() => {
          useChatStore.getState().handleServerMessage(sid, { type: 'content_delta', text: ` chunk-${i}` })
          vi.advanceTimersByTime(50)
        })
      }

      // Zero useChatStore notifications across all 5 steady-state flushes.
      expect(chatStoreListener).toHaveBeenCalledTimes(0)
      expect(screen.getByText('Hello chunk-1 chunk-2 chunk-3 chunk-4 chunk-5')).toBeInTheDocument()

      // Sticky-bottom live follow ran via streamingSlotStore subscriber outside React render.
      flushFrames()
      expect(scrollTop).toBe(840)

      // Completion notifies useChatStore, commits finalized message, and unmounts StreamingTextTail.
      act(() => {
        useChatStore.getState().handleServerMessage(sid, {
          type: 'message_complete',
          usage: { input_tokens: 10, output_tokens: 25 },
        })
      })
      expect(chatStoreListener).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[data-chat-render-item-key="streaming-assistant-message"]')).toBeNull()
      expect(screen.getByText('Hello chunk-1 chunk-2 chunk-3 chunk-4 chunk-5')).toBeInTheDocument()
      expect(useStreamingSlotStore.getState().bySession[sid]?.streamingText ?? '').toBe('')
    } finally {
      unsubscribeChat()
    }
  })
})
