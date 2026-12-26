import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionsApi, type SessionHistoryPage } from '@/api/sessions'
import { wsManager } from '@/api/websocket'
import { useCLITaskStore } from '@/stores/cliTaskStore'
import { MessageList, resetSessionScrollSnapshotsForTests } from '@/components/chat/MessageList'
import { dropSession as dropVirtualHeightSession, getHeightsForSession } from '@/components/chat/virtualHeightCache'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { ensureKatexLoaded, getLoadedKatex, subscribeKatexLoaded } from '@/components/markdown/katexLoader'
import { Section, resetTraceSectionState } from '@/components/trajectory/detail/Section'
import { ThemeDiyStudioHost } from '@/features/themeDiy/ThemeDiyStudioHost'
import {
  ensureLocaleLoaded,
  getLocaleCatalogRevision,
  isLocaleLoaded,
  preloadAllLocales,
  subscribeLocaleCatalog,
  translate,
} from '@/i18n/catalog'
import { t, useTranslation } from '@/i18n'
import { useChatStore, type PerSessionState } from '@/stores/chatStore'
import { useCustomThemeStore } from '@/stores/customThemeStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import type { UIMessage } from '@/types/chat'

function makeSession(overrides: Partial<PerSessionState> = {}): PerSessionState {
  return {
    messages: [],
    chatState: 'idle',
    connectionState: 'connected',
    historyStatus: 'ready',
    historyHydrated: true,
    streamingText: '',
    streamingToolInput: '',
    activeToolUseId: null,
    activeToolName: null,
    activeThinkingId: null,
    pendingPermission: null,
    pendingComputerUsePermission: null,
    tokenUsage: { input_tokens: 0, output_tokens: 0 },
    streamingResponseChars: 0,
    elapsedSeconds: 0,
    statusVerb: '',
    apiRetry: null,
    slashCommands: [],
    agentTaskNotifications: {},
    elapsedTimer: null,
    composerPrefill: null,
    ...overrides,
  }
}

describe('desktop performance optimizations regression & coverage', () => {
  beforeEach(() => {
    resetSessionScrollSnapshotsForTests()
    resetTraceSectionState()
    useCustomThemeStore.setState({ studioOpen: false })
    useChatStore.setState({ sessions: {}, pendingMessageJumps: {} })
    useTabStore.setState({ tabs: [], activeTabId: null })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useChatStore.setState({ sessions: {}, pendingMessageJumps: {} })
    useTabStore.setState({ tabs: [], activeTabId: null })
    useCustomThemeStore.setState({ studioOpen: false })
  })

  it('requests, consumes (with nonce matching), and cleans up pending message jumps', () => {
    const store = useChatStore.getState()
    store.requestMessageJump('s-jump', { messageId: 'm-1', query: 'needle', snippet: 'needle' })
    const jump = useChatStore.getState().pendingMessageJumps['s-jump']
    expect(jump).toMatchObject({ messageId: 'm-1', query: 'needle', snippet: 'needle' })

    // Mismatched nonce leaves the pending jump intact.
    store.consumeMessageJump('s-jump', jump!.nonce + 99)
    expect(useChatStore.getState().pendingMessageJumps['s-jump']).toEqual(jump)

    // Matching nonce clears it.
    store.consumeMessageJump('s-jump', jump!.nonce)
    expect(useChatStore.getState().pendingMessageJumps['s-jump']).toBeUndefined()

    // Consuming a missing jump is a no-op; deleteSession removes active jumps and height cache.
    store.consumeMessageJump('s-jump')
    store.requestMessageJump('s-del', { query: 'findme' })
    getHeightsForSession('s-del').set('k1', 120)
    useChatStore.setState((s) => ({
      sessions: { ...s.sessions, 's-del': makeSession() },
    }))
    store.disconnectSession('s-del')
    expect(useChatStore.getState().pendingMessageJumps['s-del']).toBeUndefined()
    expect(getHeightsForSession('s-del').size).toBe(0)
  })

  it.each(['ordinary', 'oversized', 'empty'])('applies the %s tail atomically on warm reconnect', async (kind) => {
    for (const method of ['clearHandlers', 'connect', 'disconnect'] as const) {
      vi.spyOn(wsManager, method).mockImplementation(() => {})
    }
    vi.spyOn(wsManager, 'onConnectionState').mockReturnValue(() => {})
    vi.spyOn(wsManager, 'onMessage').mockReturnValue(() => {})
    vi.spyOn(useCLITaskStore.getState(), 'fetchSessionTasks').mockResolvedValue()
    vi.spyOn(sessionsApi, 'getSlashCommands').mockResolvedValue({ commands: [] })
    const full = vi.spyOn(sessionsApi, 'getFullHistory').mockResolvedValue({ messages: [] })
    const page = {
      nextCursor: null, hasMore: false, historyComplete: true, sourceVersion: 'v1',
      scannedBytes: 128, omittedOversizedEntries: 0, tailCursor: 'old', tailComplete: true,
    }
    const records = ['tool-a', 'tool-b'].map(toolUseId => ({
      byteStart: 128, byteEnd: 9_442_315, lineBytes: 9_442_187,
      headPreview: '', tailPreview: '', toolUseId, initialCursor: toolUseId,
    }))
    const sid = 'warm-' + kind
    const timestamp = '2026-12-24T00:00:00Z'
    const reply = { id: 'reply', type: 'assistant' as const, timestamp, content: [{ type: 'text', text: 'answer' }] }
    vi.spyOn(sessionsApi, 'getHistoryPage').mockResolvedValue({
      messages: kind === 'ordinary' ? [
        { id: 'cached', type: 'user', timestamp, content: 'same prompt' },
        { id: 'new', type: 'user', timestamp, content: 'same prompt' },
        reply, reply,
      ] : [],
      page: {
        ...page, sourceVersion: 'v2', tailCursor: 'new',
        ...(kind === 'oversized' ? { omittedOversizedEntries: 1, oversizedRecords: records } : {}),
      },
    })
    useChatStore.setState({ sessions: { [sid]: makeSession({
      messages: [{ id: 'live', transcriptMessageId: 'cached', type: 'user_text', content: 'same prompt', timestamp: 1 }],
      historyPage: page,
    }) } })
    const store = useChatStore.getState()
    store.disconnectSession(sid, { keepTranscript: true })
    store.connectToSession(sid)
    await waitFor(() => expect(useChatStore.getState().sessions[sid]?.historyPage?.tailCursor).toBe('new'))
    const session = useChatStore.getState().sessions[sid]!
    store.disconnectSession(sid)
    expect(full).not.toHaveBeenCalled()
    expect(session.messages.map(message => message.id)).toEqual(
      kind === 'ordinary' ? ['live', 'new', 'reply-block-0'] : ['live'],
    )
    if (kind === 'oversized') {
      expect(session.historyPage).toMatchObject({ historyComplete: false, omittedOversizedEntries: 1, oversizedRecords: records })
    }
  })

  it('refreshes completed transcript history incrementally via tailCursor and falls back cleanly', async () => {
    const basePage: NonNullable<SessionHistoryPage['page']> = {
      nextCursor: null,
      tailCursor: 'tail-1',
      tailComplete: true,
      hasMore: false,
      historyComplete: true,
      sourceVersion: 'v1',
      scannedBytes: 128,
      omittedOversizedEntries: 0,
    }
    const existingMsg: UIMessage = {
      id: 'u-1',
      transcriptMessageId: 'u-1',
      type: 'user_text',
      content: 'hello',
      timestamp: 1,
    }

    // 1) Incremental tail with new messages avoids getFullHistory.
    const getHistoryPageSpy = vi.spyOn(sessionsApi, 'getHistoryPage')
    const getFullHistorySpy = vi.spyOn(sessionsApi, 'getFullHistory').mockResolvedValue({
      messages: [
        { id: 'u-1', type: 'user', timestamp: '2026-12-24T00:00:00Z', content: 'hello' },
        { id: 'a-1', type: 'assistant', timestamp: '2026-12-24T00:00:01Z', content: [{ type: 'text', text: 'world' }] },
      ],
      page: { ...basePage, tailCursor: 'tail-full' },
    })

    useChatStore.setState({
      sessions: {
        's-tail': makeSession({
          chatState: 'streaming',
          messages: [existingMsg],
          historyPage: basePage,
        }),
      },
    })

    getHistoryPageSpy.mockResolvedValueOnce({
      messages: [
        { id: 'a-1', type: 'assistant', timestamp: '2026-12-24T00:00:01Z', content: [{ type: 'text', text: 'world' }] },
      ],
      page: { ...basePage, tailCursor: 'tail-2', sourceVersion: 'v2' },
    })
    useChatStore.getState().handleServerMessage('s-tail', {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    await waitFor(() => {
      expect(useChatStore.getState().sessions['s-tail']?.historyPage?.tailCursor).toBe('tail-2')
    })
    expect(getFullHistorySpy).not.toHaveBeenCalled()

    // 2) Incremental tail with 0 new messages updates tailCursor directly.
    getHistoryPageSpy.mockResolvedValueOnce({
      messages: [],
      page: { ...basePage, tailCursor: 'tail-3', sourceVersion: 'v3' },
    })
    useChatStore.getState().handleServerMessage('s-tail', {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    await waitFor(() => {
      expect(useChatStore.getState().sessions['s-tail']?.historyPage?.tailCursor).toBe('tail-3')
    })
    expect(getFullHistorySpy).not.toHaveBeenCalled()

    // 3) tailComplete: false falls back to getFullHistory.
    getHistoryPageSpy.mockResolvedValueOnce({
      messages: [],
      page: { ...basePage, tailCursor: 'tail-4', tailComplete: false },
    })
    useChatStore.getState().handleServerMessage('s-tail', {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    await waitFor(() => {
      expect(getFullHistorySpy).toHaveBeenCalledTimes(1)
    })

    // 4) getHistoryPage error falls back to getFullHistory.
    useChatStore.setState((s) => ({
      sessions: {
        ...s.sessions,
        's-tail': {
          ...s.sessions['s-tail']!,
          historyPage: { ...basePage, tailCursor: 'tail-err' },
        },
      },
    }))
    getHistoryPageSpy.mockRejectedValueOnce(new Error('409 history changed'))
    useChatStore.getState().handleServerMessage('s-tail', {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    await waitFor(() => {
      expect(getFullHistorySpy).toHaveBeenCalledTimes(2)
    })
  })

  it('flushes pending streaming text and thinking deltas on permission and computer-use permission requests', () => {
    useChatStore.setState({
      sessions: {
        's-perm': makeSession({
          chatState: 'streaming',
          streamingText: 'Partial assistant answer',
          messages: [{ id: 'u1', type: 'user_text', content: 'run bash', timestamp: 1 }],
        }),
      },
    })

    useChatStore.getState().handleServerMessage('s-perm', {
      type: 'permission_request',
      requestId: 'req-1',
      toolName: 'Bash',
      input: { command: 'echo hi' },
      toolUseId: 'tu-1',
    })
    const afterPerm = useChatStore.getState().sessions['s-perm']!
    expect(afterPerm.streamingText).toBe('')
    expect(afterPerm.messages.some((m) => m.type === 'assistant_text' && m.content === 'Partial assistant answer')).toBe(true)
    expect(afterPerm.messages.some((m) => m.type === 'permission_request' && m.requestId === 'req-1')).toBe(true)

    useChatStore.setState((s) => ({
      sessions: {
        ...s.sessions,
        's-perm': {
          ...s.sessions['s-perm']!,
          streamingText: 'Before computer use',
        },
      },
    }))
    useChatStore.getState().handleServerMessage('s-perm', {
      type: 'computer_use_permission_request',
      requestId: 'cu-1',
      request: {
        reason: 'click button',
        apps: [],
        screenshot: null,
        flags: {},
      },
    } as never)
    const afterCu = useChatStore.getState().sessions['s-perm']!
    expect(afterCu.streamingText).toBe('')
    expect(afterCu.messages.some((m) => m.type === 'assistant_text' && m.content === 'Before computer use')).toBe(true)
  })

  it('evicts inactive durable history caches and drops virtual height caches when switching tabs over budget', () => {
    const bigText = 'x'.repeat(2 * 1024 * 1024)
    const makeBigRows = (prefix: string): UIMessage[] => Array.from({ length: 10 }, (_, idx) => ({
      id: `${prefix}-${idx}`,
      transcriptMessageId: `${prefix}-${idx}`,
      type: 'assistant_text' as const,
      content: bigText,
      timestamp: idx + 1,
    }))
    const rowsA = makeBigRows('a')
    const rowsB = makeBigRows('b')
    const rowsC = makeBigRows('c')
    const rowsD = makeBigRows('d')

    useTabStore.setState({
      tabs: [
        { sessionId: 's-a', title: 'A', type: 'session', status: 'idle' },
        { sessionId: 's-b', title: 'B', type: 'session', status: 'idle' },
        { sessionId: 's-c', title: 'C', type: 'session', status: 'idle' },
        { sessionId: 's-d', title: 'D', type: 'session', status: 'idle' },
      ],
      activeTabId: 's-a',
    })
    useChatStore.setState({
      sessions: {
        's-a': makeSession({ messages: rowsA }),
        's-b': makeSession({ messages: rowsB }),
        's-c': makeSession({ messages: rowsC }),
        's-d': makeSession({ messages: rowsD }),
      },
    })
    const store = useChatStore.getState()
    store.markHistoryRowsDurable('s-a', rowsA)
    store.markHistoryRowsDurable('s-b', rowsB)
    store.markHistoryRowsDurable('s-c', rowsC)
    store.markHistoryRowsDurable('s-d', rowsD)
    getHeightsForSession('s-b').set('h1', 88)

    // Switch active tab so the tab subscriber checks retained bytes and triggers eviction.
    useTabStore.setState({ activeTabId: 's-d' })
    expect(useChatStore.getState().sessions['s-d']?.messages.length).toBe(10)
    const evictedAny = ['s-a', 's-b', 's-c'].some(
      (id) => (useChatStore.getState().sessions[id]?.messages.length ?? 0) === 0,
    )
    expect(evictedAny).toBe(true)
    dropVirtualHeightSession('s-a')
    dropVirtualHeightSession('s-b')
    dropVirtualHeightSession('s-c')
    dropVirtualHeightSession('s-d')
  })

  it('publishes one chronological search batch, stopping at the exact hit and keeping the live tail', async () => {
    const page = {
      nextCursor: 'middle', hasMore: true, historyComplete: false,
      sourceVersion: 'v1', scannedBytes: 1024, omittedOversizedEntries: 0,
    }
    const live: UIMessage = { id: 'live', type: 'user_text', content: 'newest', timestamp: 1 }
    useChatStore.setState({ sessions: { jump: makeSession({
      historyPage: page, messages: [live], streamAttemptStartIndex: 1,
    }) } })
    const timestamp = '2026-12-24T00:00:00Z'
    const getPage = vi.spyOn(sessionsApi, 'getHistoryPage')
      .mockResolvedValueOnce({
        messages: [{ id: 'dup', type: 'user', content: 'updated', timestamp }],
        page: { ...page, nextCursor: 'hit', omittedOversizedEntries: 1 },
      })
      .mockResolvedValueOnce({
        messages: [
          { id: 'a-1', type: 'assistant', content: [
            { type: 'text', text: 'target' },
            { type: 'thinking', thinking: 'between' },
            { type: 'text', text: 'target' },
          ], timestamp },
          { id: 'dup', type: 'user', content: 'stale', timestamp },
        ],
        page: { ...page, nextCursor: 'before' },
      })
    const store = useChatStore.getState()
    store.requestMessageJump('jump', { messageId: 'a-1-block-0' })
    const published: UIMessage[][] = []
    const unsubscribe = useChatStore.subscribe((state, previous) => {
      if (state.sessions.jump?.messages !== previous.sessions.jump?.messages) published.push(state.sessions.jump!.messages)
    })
    try {
      await store.loadOlderHistory('jump')
    } finally {
      unsubscribe()
    }
    expect(getPage.mock.calls.map(call => call[1]?.cursor)).toEqual(['middle', 'hit'])
    expect(published).toHaveLength(1)
    const current = useChatStore.getState().sessions.jump!
    expect(current.messages).toMatchObject([
      { id: 'a-1-block-0' }, { id: 'a-1-block-1' }, { id: 'a-1-block-2' },
      { id: 'dup', content: 'updated' }, live,
    ])
    expect(current.messages.at(-1)).toBe(live)
    expect(current.streamAttemptStartIndex).toBe(5)
    expect(current.historyPage).toMatchObject({ nextCursor: 'before', omittedOversizedEntries: 1 })
  })

  it('bounds a long jump and stops a stalled cursor without discarding published pages', async () => {
    const page = {
      nextCursor: '0', hasMore: true, historyComplete: false,
      sourceVersion: 'v1', scannedBytes: 2 * 1024 * 1024, omittedOversizedEntries: 0,
    }
    useChatStore.setState({ sessions: { jump: makeSession({ historyPage: page }) } })
    const store = useChatStore.getState()
    const getPage = vi.spyOn(sessionsApi, 'getHistoryPage').mockImplementation(async (_, params) => ({
      messages: [], page: { ...page, nextCursor: String(Number(params?.cursor) + 1) },
    }))
    store.requestMessageJump('jump', { messageId: 'missing' })
    await store.loadOlderHistory('jump')
    expect(getPage).toHaveBeenCalledTimes(6)
    expect(getPage.mock.calls[0]?.[1]).toEqual({ cursor: '0', batch: 'large' })
    expect(useChatStore.getState().pendingMessageJumps.jump).toBeDefined()
    getPage.mockResolvedValueOnce({ messages: [], page: { ...page, nextCursor: '6' } })
    await store.loadOlderHistory('jump')
    expect(useChatStore.getState().sessions.jump?.historyPage?.nextCursor).toBe('6')
    expect(useChatStore.getState().sessions.jump?.historyError).toBeTruthy()
    expect(useChatStore.getState().pendingMessageJumps.jump).toBeUndefined()
  })

  it('drops a superseded jump batch without advancing the older cursor', async () => {
    const page = {
      nextCursor: 'start', hasMore: true, historyComplete: false,
      sourceVersion: 'v1', scannedBytes: 1024, omittedOversizedEntries: 0,
    }
    useChatStore.setState({ sessions: { jump: makeSession({ historyPage: page }) } })
    const store = useChatStore.getState()
    const getPage = vi.spyOn(sessionsApi, 'getHistoryPage').mockResolvedValue({
      messages: [], page: { ...page, nextCursor: 'stale' },
    })
    store.requestMessageJump('jump', { messageId: 'missing' })
    const loading = store.loadOlderHistory('jump')
    store.requestMessageJump('jump', { messageId: 'new' })
    await loading
    expect(getPage).toHaveBeenCalledTimes(1)
    expect(useChatStore.getState().sessions.jump).toMatchObject({ historyPage: page, historyPageLoading: false })
  })

  it('does not leave a highlight timer when a jump is unmounted before alignment', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    try {
      useTabStore.setState({
        tabs: [{ sessionId: 'jump-close', title: 'Jump', type: 'session', status: 'idle' }],
        activeTabId: 'jump-close',
      })
      useChatStore.setState({
        sessions: { 'jump-close': makeSession({
          messages: [{ id: 'hit', transcriptMessageId: 'hit', type: 'user_text', content: 'jump', timestamp: 1 }],
        }) },
      })
      const view = render(<MessageList sessionId="jump-close" />)
      act(() => useChatStore.getState().requestMessageJump('jump-close', { messageId: 'hit' }))
      expect(useChatStore.getState().pendingMessageJumps['jump-close']).toBeUndefined()
      act(() => { vi.advanceTimersByTime(17) })
      view.unmount()
      const timeout = vi.spyOn(window, 'setTimeout')
      act(() => { vi.advanceTimersByTime(80) })
      expect(timeout.mock.calls.some(([, delay]) => delay === 1400)).toBe(false)
      timeout.mockRestore()
    } finally {
      vi.useRealTimers()
    }
  })

  it('handles pendingMessageJump by messageId, query, and auto-paging older history in MessageList', async () => {
    const loadOlderMock = vi.spyOn(sessionsApi, 'getHistoryPage').mockResolvedValue({
      messages: [
        { id: 'older-hit', type: 'user', timestamp: '2026-12-24T00:00:00Z', content: 'ancient target phrase' },
      ],
      page: {
        nextCursor: null,
        hasMore: false,
        historyComplete: true,
        sourceVersion: 'v1',
        scannedBytes: 64,
        omittedOversizedEntries: 0,
      },
    })

    const messages: UIMessage[] = [
      { id: 'u-1', transcriptMessageId: 'tr-1', type: 'user_text', content: 'first prompt', timestamp: 1 },
      { id: 'a-1', transcriptMessageId: 'tr-2', type: 'assistant_text', content: 'visible target text', timestamp: 2 },
    ]
    useTabStore.setState({
      tabs: [{ sessionId: 's-ml', title: 'Jump', type: 'session', status: 'idle' }],
      activeTabId: 's-ml',
    })
    useChatStore.setState({
      sessions: {
        's-ml': makeSession({
          messages,
          historyPage: {
            nextCursor: 'cursor-older-1',
            hasMore: true,
            historyComplete: false,
            sourceVersion: 'v1',
            scannedBytes: 64,
            omittedOversizedEntries: 0,
          },
        }),
      },
    })

    const { rerender, unmount } = render(<MessageList sessionId="s-ml" />)

    // 1) Jump by transcriptMessageId present on current page.
    act(() => {
      useChatStore.getState().requestMessageJump('s-ml', { messageId: 'tr-2' })
    })
    await waitFor(() => {
      expect(useChatStore.getState().pendingMessageJumps['s-ml']).toBeUndefined()
    })

    // 2) Jump by query text present on current page.
    act(() => {
      useChatStore.getState().requestMessageJump('s-ml', { query: 'visible target text' })
    })
    await waitFor(() => {
      expect(useChatStore.getState().pendingMessageJumps['s-ml']).toBeUndefined()
    })

    // 3) Jump to an older message triggers loadOlderHistory automatically, then resolves.
    act(() => {
      useChatStore.getState().requestMessageJump('s-ml', { messageId: 'older-hit', query: 'ancient target phrase' })
    })
    await waitFor(() => {
      expect(loadOlderMock).toHaveBeenCalled()
      expect(useChatStore.getState().pendingMessageJumps['s-ml']).toBeUndefined()
    })

    // 4) Exercise VirtualSpacer 32-chunk cap and orphan measured height carry-over on large lists.
    const largeMessages: UIMessage[] = Array.from({ length: 260 }, (_, idx) => ({
      id: `orig-${idx}`,
      type: idx % 2 === 0 ? 'user_text' : 'assistant_text',
      content: `Large virtual item ${idx}`,
      timestamp: idx + 1,
    }))
    useChatStore.setState((s) => ({
      sessions: {
        ...s.sessions,
        's-ml': makeSession({ messages: largeMessages }),
      },
    }))
    rerender(<MessageList sessionId="s-ml" />)
    getHeightsForSession('s-ml').set('orig-0', 142)

    const renamedMessages: UIMessage[] = largeMessages.map((m, idx) => ({
      ...m,
      id: `renamed-${idx}`,
    }))
    useChatStore.setState((s) => ({
      sessions: {
        ...s.sessions,
        's-ml': makeSession({ messages: renamedMessages }),
      },
    }))
    rerender(<MessageList sessionId="s-ml" />)
    expect(getHeightsForSession('s-ml').get('renamed-0')).toBe(142)
    unmount()
  })

  it('lazy-loads KaTeX and re-renders MarkdownRenderer math blocks cleanly', async () => {
    const onLoaded = vi.fn()
    const unsubscribe = subscribeKatexLoaded(onLoaded)
    render(<MarkdownRenderer content={'Formula: $E = mc^2$'} />)
    const katexApi = await ensureKatexLoaded()
    expect(katexApi).toBeTruthy()
    expect(getLoadedKatex()).toBe(katexApi)
    unsubscribe()
    await waitFor(() => {
      expect(document.querySelector('.katex') || screen.getByText(/mc/)).toBeTruthy()
    })
  })

  it('mounts ThemeDiyStudioHost lazily only when studioOpen is true', async () => {
    const { container, rerender } = render(<ThemeDiyStudioHost />)
    expect(container.firstChild).toBeNull()

    act(() => {
      useCustomThemeStore.setState({ studioOpen: true })
    })
    rerender(<ThemeDiyStudioHost />)
    expect(screen.getByTestId('theme-diy-drawer')).toBeInTheDocument()
  })

  it('loads locale catalogs dynamically, notifies subscribers, and translates via catalog and hook', async () => {
    const listener = vi.fn()
    const unsubscribe = subscribeLocaleCatalog(listener)
    const revBefore = getLocaleCatalogRevision()
    await preloadAllLocales()
    await ensureLocaleLoaded('en')
    expect(isLocaleLoaded('zh')).toBe(true)
    expect(isLocaleLoaded('zh-TW')).toBe(true)
    expect(isLocaleLoaded('jp')).toBe(true)
    expect(isLocaleLoaded('kr')).toBe(true)
    expect(getLocaleCatalogRevision()).toBeGreaterThanOrEqual(revBefore)
    unsubscribe()

    useSettingsStore.setState({ locale: 'en' })
    expect(t('common.save')).toBe('Save')
    expect(translate('zh', 'session.timeMinutes', { n: 3 })).toContain('3')

    function HookProbe() {
      const translateHook = useTranslation()
      return <span>{translateHook('common.save')}</span>
    }
    render(<HookProbe />)
    expect(screen.getByText('Save')).toBeInTheDocument()
  })

  it('caps trajectory Section open-state cache at 256 entries via LRU eviction', () => {
    const section = (i: number) => (
      <Section key={i} scopeId="trace-evict" sectionKey={`sec-${i}`} title={`Section ${i}`}>
        <div>body {i}</div>
      </Section>
    )
    // Use one React root and one role query. Unmounting 260 individual roots
    // left empty containers for every subsequent document-wide query.
    const indices = Array.from({ length: 260 }, (_, i) => i)
    const view = render(<>{indices.map(section)}</>)
    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(indices.length)
    act(() => {
      buttons.forEach((button, i) => {
        expect(button).toHaveAccessibleName(`Section ${i}`)
        fireEvent.click(button)
      })
    })
    expect(screen.getAllByText(/^body \d+$/).map(el => el.textContent)).toEqual(indices.map(i => `body ${i}`))
    view.unmount()
    // Check both sides of the exact eviction boundary after remounting.
    render(<>{[0, 3, 4, 259].map(section)}</>)
    expect(screen.getAllByText(/^body \d+$/).map(el => el.textContent)).toEqual(['body 4', 'body 259'])
  })
})

describe('startup tab restoration & warm reconnect regressions', () => {
  it('hasPersistedTabsToRestore only blocks ready when open tabs exist and restoreOnLaunch is enabled', async () => {
    const { hasPersistedTabsToRestore } = await import('@/stores/tabStore')
    localStorage.removeItem('cloudspire-open-tabs')
    expect(hasPersistedTabsToRestore()).toBe(false)

    localStorage.setItem('cloudspire-open-tabs', JSON.stringify({
      openTabs: [{ sessionId: 's-restore', title: 'Restored', type: 'session' }],
      activeTabId: 's-restore',
    }))
    expect(hasPersistedTabsToRestore()).toBe(true)

    localStorage.removeItem('cloudspire-open-tabs')
  })

  it('connectToSession keeps hydrated transcript warm on return from idle disconnect and runs tail sync after paint', async () => {
    const { useChatStore } = await import('@/stores/chatStore')
    const { sessionsApi } = await import('@/api/sessions')
    const { wsManager } = await import('@/api/websocket')

    vi.spyOn(wsManager, 'clearHandlers').mockImplementation(() => {})
    vi.spyOn(wsManager, 'connect').mockImplementation(() => {})
    vi.spyOn(wsManager, 'disconnect').mockImplementation(() => {})
    vi.spyOn(wsManager, 'onConnectionState').mockImplementation(() => () => {})
    vi.spyOn(wsManager, 'onMessage').mockImplementation(() => () => {})
    const fullHistorySpy = vi.spyOn(sessionsApi, 'getFullHistory').mockResolvedValue({
      messages: [],
      page: {
        nextCursor: null,
        hasMore: false,
        historyComplete: true,
        sourceVersion: 'v1',
        scannedBytes: 100,
        omittedOversizedEntries: 0,
        tailCursor: 'tail-1',
        tailComplete: true,
      },
    })
    const tailPageSpy = vi.spyOn(sessionsApi, 'getHistoryPage').mockResolvedValue({
      messages: [],
      page: {
        nextCursor: null,
        hasMore: false,
        historyComplete: true,
        sourceVersion: 'v1',
        scannedBytes: 0,
        omittedOversizedEntries: 0,
        tailCursor: 'tail-1',
        tailComplete: true,
      },
    })
    vi.spyOn(sessionsApi, 'getSlashCommands').mockResolvedValue({ commands: [] })

    const sid = 'warm-reconnect-session'
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [sid]: {
          ...useChatStore.getState().getSession(sid),
          connectionState: 'connected',
          historyHydrated: true,
          historyStatus: 'ready',
          messages: [
            { id: 'm1', type: 'assistant_text', content: 'Echo: preserved', timestamp: 1 },
          ],
          historyPage: {
            nextCursor: null,
            hasMore: false,
            historyComplete: true,
            sourceVersion: 'v1',
            scannedBytes: 128,
            omittedOversizedEntries: 0,
            tailCursor: 'tail-1',
            tailComplete: true,
          },
        },
      },
    }))

    useChatStore.getState().disconnectSession(sid, { keepTranscript: true })
    expect(useChatStore.getState().sessions[sid]?.connectionState).toBe('disconnected')

    // Reconnecting must keep messages & ready status synchronously without full reload.
    useChatStore.getState().connectToSession(sid)
    const immediate = useChatStore.getState().sessions[sid]
    expect(immediate?.historyHydrated).toBe(true)
    expect(immediate?.historyStatus).toBe('ready')
    expect(immediate?.messages[0]).toMatchObject({ content: 'Echo: preserved' })
    expect(fullHistorySpy).not.toHaveBeenCalled()

    await waitFor(() => {
      expect(tailPageSpy).toHaveBeenCalledWith(
        sid,
        expect.objectContaining({ cursor: 'tail-1', media: 'ref' }),
        expect.anything(),
      )
    })
    expect(fullHistorySpy).not.toHaveBeenCalled()

    // Closing the tab (without keepTranscript) dispatches memory trim signal.
    const trimSpy = vi.fn()
    window.addEventListener('cloudspire:trim-memory-cache', trimSpy)
    useChatStore.getState().disconnectSession(sid)
    window.removeEventListener('cloudspire:trim-memory-cache', trimSpy)
    expect(trimSpy).toHaveBeenCalledTimes(1)
  })
})
