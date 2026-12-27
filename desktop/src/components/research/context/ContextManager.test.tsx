import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, getDefaultBaseUrl, setBaseUrl } from '@/api/client'
import type { ContextSnapshot } from '@/api/researchContextManagement'
import { useSettingsStore } from '@/stores/settingsStore'
import { ContextManager } from './ContextManager'

const server = 'http://127.0.0.1:3456'
const sessionId = 'session-a'
const ref = {
  version: 1, scopeId: 'scope', kind: 'session', sourceId: sessionId,
  revision: 'group-a', unitId: 'uuid.0.0', start: 0, end: 5, digest: 'a'.repeat(64),
} as const
const toolRef = {
  ...ref, kind: 'tool-result', sourceId: 'tool-call', revision: 'utf8.log.version', unitId: 'byte.0', digest: 'b'.repeat(64),
} as const
const exchange = { ref, foldable: true, canPreview: true, tools: ['tool-call'], excerpt: 'hello' }
const state: ContextSnapshot = {
  version: 1, sessionId, revision: 'context-1', incomplete: false,
  actions: ['pin', 'unpin', 'archive', 'restore', 'preview-compact', 'apply-compact'],
  recent: [exchange], plan: [], lastRequest: null,
}
const latest = { ...state, groupOffset: 0, nextGroupOffset: 32, recent: Array.from({ length: 32 }, (_, index) => (
  index === 0 ? exchange : { ...exchange, ref: { ...ref, digest: index.toString(16).padStart(64, '0'), revision: 'row-' + index } }
)) }
const previousRef = { ...ref, digest: 'f'.repeat(64), revision: 'earlier-exchange' }
const older = {
  ...state, groupOffset: 32, nextGroupOffset: null, recent: [], plan: [{ ref: previousRef, kind: 'archived' }],
}
const latestUrl = '/api/research/context/session-a/state?after=0&limit=1'
const olderUrl = latestUrl + '&groupOffset=32'
const receipt = { status: 'preview', revision: state.revision, previewId: 'draft', estimatedDeltaTokens: -164 }
function preview() {
  return {
    ...receipt, sessionId, version: 1, expiresAt: new Date(Date.now() + 60_000).toISOString(),
    groups: [{ effect: 'summarize', refs: [ref], proposedText: '<img src="private"> summary' }],
    incomplete: false,
  }
}

async function select() {
  render(<ContextManager sessionId={sessionId} server={server} />)
  const menu = await screen.findByRole('combobox', { name: 'Recent exchanges and saved items' })
  fireEvent.change(menu, { target: { value: ref.digest } })
  return menu
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
  setBaseUrl(server)
  vi.spyOn(api, 'get').mockResolvedValue(state)
  vi.spyOn(api, 'post').mockResolvedValue({ status: 'applied', revision: 'context-2' })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  setBaseUrl(getDefaultBaseUrl())
})

describe('local context management', () => {
  it('keeps the single-page controls and URL for old and complete snapshots', async () => {
    vi.mocked(api.get).mockResolvedValueOnce(state).mockResolvedValueOnce({ ...state, groupOffset: 0, nextGroupOffset: null })
    await select()
    expect(screen.queryByRole('button', { name: 'Older' })).not.toBeInTheDocument()
    click('Refresh')
    await waitFor(() => expect(screen.getByRole('combobox')).toBeEnabled())
    expect(screen.queryByRole('button', { name: 'Newer' })).not.toBeInTheDocument()
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.get).toHaveBeenLastCalledWith(latestUrl, expect.any(Object))
  })

  it('pages only on demand and restores an earlier plan item, keeping the current page on success and refresh', async () => {
    const restored = { ...older, revision: 'context-2', plan: [{ ref: previousRef, kind: 'restored' }] }
    vi.mocked(api.get).mockResolvedValueOnce(latest).mockResolvedValueOnce(older)
      .mockResolvedValueOnce(restored).mockResolvedValueOnce(restored).mockResolvedValueOnce(latest)
    await select()
    expect(screen.getByText(/Exchanges 1–32/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Newer' })).toBeDisabled()
    expect(api.get).toHaveBeenCalledTimes(1)
    click('Older')
    expect(await screen.findByText(/Exchanges — · Plan items 33/)).toBeInTheDocument()
    expect(api.get).toHaveBeenLastCalledWith(olderUrl, expect.any(Object))
    expect(screen.getByRole('button', { name: 'Older' })).toBeDisabled()
    expect(screen.getByRole('combobox')).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'Pin' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: previousRef.digest } })
    click('Restore')
    await screen.findByText('Plan updated.')
    expect(api.post).toHaveBeenCalledWith('/api/research/context/session-a/commands',
      expect.objectContaining({ action: 'restore', refs: [previousRef] }), expect.any(Object))
    expect(api.get).toHaveBeenLastCalledWith(olderUrl, expect.any(Object))
    expect(screen.getByRole('combobox')).toHaveValue('')
    click('Refresh')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Newer' })).toBeEnabled())
    expect(api.get).toHaveBeenLastCalledWith(olderUrl, expect.any(Object))
    click('Newer')
    await screen.findByText(/Exchanges 1–32/)
    expect(api.get).toHaveBeenLastCalledWith(latestUrl, expect.any(Object))
    expect(api.get).toHaveBeenCalledTimes(5)
  })

  it.each(['read', 'command'])('returns to the newest page on a stale %s without replay', async conflict => {
    vi.mocked(api.get).mockResolvedValueOnce(latest)
    if (conflict === 'read') vi.mocked(api.get).mockRejectedValueOnce(new ApiError(409, null))
    else {
      vi.mocked(api.get).mockResolvedValueOnce(older)
      vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, null))
    }
    await select()
    click('Older')
    if (conflict === 'command') {
      await screen.findByText(/Plan items 33/)
      fireEvent.change(screen.getByRole('combobox'), { target: { value: previousRef.digest } })
      click('Restore')
    }
    expect(await screen.findByRole('alert')).toHaveTextContent('History changed')
    expect(screen.getByRole('combobox')).toHaveValue('')
    expect(api.get).toHaveBeenLastCalledWith(latestUrl, expect.any(Object))
    expect(api.get).toHaveBeenCalledTimes(3)
    expect(api.post).toHaveBeenCalledTimes(conflict === 'command' ? 1 : 0)
  })

  it('drops the preview immediately on page change and ignores an old response after reopening', async () => {
    let release!: (data: unknown) => void
    vi.mocked(api.get).mockResolvedValueOnce(latest).mockResolvedValueOnce(preview())
      .mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    vi.mocked(api.post).mockResolvedValueOnce(receipt)
    await select()
    click('Preview compaction')
    await screen.findByRole('button', { name: 'Apply this preview' })
    click('Older')
    expect(screen.queryByRole('button', { name: 'Apply this preview' })).not.toBeInTheDocument()
    expect(screen.queryByText(/private/)).not.toBeInTheDocument()
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(3))
    const signal = vi.mocked(api.get).mock.calls[2]?.[1]?.signal
    cleanup()
    expect(signal?.aborted).toBe(true)
    await select()
    await act(async () => release(older))
    expect(screen.queryByText(/Plan items 33/)).not.toBeInTheDocument()
    expect(screen.getByRole('combobox')).toHaveValue(ref.digest)
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('fails closed when a page repeats the prior offset', async () => {
    vi.mocked(api.get).mockResolvedValueOnce(latest).mockResolvedValueOnce(latest)
    await select()
    click('Older')
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm')
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.post).not.toHaveBeenCalled()
  })

  it('keeps pending changes separate from the last reported usage, including zero and unknown', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({
      ...state,
      plan: [{ ref: { ...ref, unitId: 'uuid.1.0', digest: 'b'.repeat(64) }, kind: 'goal' }],
      recent: [{ ...exchange, kind: 'goal' }],
      lastRequest: {
        requestId: 'request-id', model: 'test-model', window: 8192, reservedOutput: 2048,
        tools: 165, recall: 15, summary: 0, deltaTokens: -3,
        input: 1000, output: 10, cacheRead: 0, cacheWrite: null,
      },
    })
    await select()
    expect(screen.getAllByRole('option')).toHaveLength(2)
    expect(screen.getByText('Goal 1')).toBeInTheDocument()
    expect(screen.getByText(/test-model · 8192 token window/)).toBeInTheDocument()
    expect(screen.getByText(/Estimated tokens/)).toHaveTextContent('Tools 165 · Recall 15 · Summary 0 · Net change -3')
    expect(screen.getByText(/Reported tokens/)).toHaveTextContent('Total input (incl. cache) 1000 · Output 10 · Cache read 0 · Cache write —')
    expect(api.post).not.toHaveBeenCalled()
  })

  it.each([
    ['Pin', 'pin', undefined],
    ['Unpin', 'unpin', 'pinned'],
    ['Archive', 'archive', 'restored'],
    ['Restore', 'restore', 'summary'],
    ['Restore', 'restore', 'archived'],
  ])('sends %s for one verified exchange without including its text, then refreshes', async (label, action, kind) => {
    vi.mocked(api.get).mockResolvedValueOnce({ ...state, recent: [{ ...exchange, kind }] })
      .mockResolvedValueOnce({ ...state, revision: 'context-2' })
    const menu = await select()
    expect(screen.getByText(/Tool calls and results/)).toBeInTheDocument()
    click(label!)
    expect(await screen.findByText('Plan updated.')).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledWith('/api/research/context/session-a/commands', {
      expectedRevision: state.revision, requestId: expect.any(String), sessionId, action, refs: [ref],
    }, expect.any(Object))
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(menu).toHaveValue('')
  })

  it.each([
    { recent: [{ ...exchange, kind: 'fact' }] },
    { recent: [{ ...exchange, kind: 'decision', anchorCount: 1 }] },
    { recent: [{ ...exchange, kind: 'pinned', anchorCount: 2 }], nextGroupOffset: 32 },
    { recent: [], plan: [{ kind: 'pinned', ref, anchorCount: 3 }] },
    { recent: [{ ...exchange, kind: 'pinned' }], plan: [
      { kind: 'pinned', ref }, { kind: 'pinned', ref: { ...ref, unitId: 'other', digest: 'd'.repeat(64) } },
    ] },
  ])('explains grouped removal and allows canceling before any write %#', async page => {
    vi.mocked(api.get).mockResolvedValueOnce({ ...state, ...page })
    await select()
    click('Unpin')
    const warning = screen.getByRole('dialog', { name: 'Unpin this exchange?' })
    expect(warning).toHaveTextContent(/saved facts, decisions and task notes/)
    expect(warning).toHaveTextContent('The original messages will remain in your transcript.')
    click('Cancel')
    expect(warning).not.toBeInTheDocument()
    click('Unpin')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('combobox')).toHaveValue(ref.digest)
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(api.post).not.toHaveBeenCalled()
  })

  it('groups multiple saved tool results with their exchange without losing the removal warning', async () => {
    const second = { ...toolRef, sourceId: 'tool-two', revision: 'utf8.log.other', digest: 'e'.repeat(64) }
    vi.mocked(api.get).mockResolvedValueOnce({
      ...state, recent: [{ ...exchange, kind: 'pinned', tools: ['tool-call', 'tool-two'] }],
      plan: [{ ref: toolRef, kind: 'fact', groupRef: ref }, { ref: second, kind: 'pinned', groupRef: ref }],
    })
    await select()
    expect(screen.getAllByRole('option')).toHaveLength(2)
    click('Unpin')
    expect(api.post).not.toHaveBeenCalled()
    click('Unpin entire exchange')
    await screen.findByText('Plan updated.')
    expect(api.post).toHaveBeenCalledWith('/api/research/context/session-a/commands',
      expect.objectContaining({ action: 'unpin', refs: [ref] }), expect.any(Object))
  })

  it.each([true, false])('restores an earlier tool plan using its supplied exchange reference when available (%s)', async linked => {
    vi.mocked(api.get).mockResolvedValueOnce({
      ...state, recent: [], plan: [{ ref: toolRef, kind: 'archived', ...(linked && { groupRef: ref }) }],
    })
    render(<ContextManager sessionId={sessionId} server={server} />)
    const menu = await screen.findByRole('combobox')
    const target = linked ? ref : toolRef
    fireEvent.change(menu, { target: { value: target.digest } })
    expect(menu).toHaveValue(target.digest)
    click('Restore')
    await screen.findByText('Plan updated.')
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith('/api/research/context/session-a/commands',
      expect.objectContaining({ action: 'restore', refs: [target] }), expect.any(Object))
  })

  it('does not count a single manual pin twice when shown in both lists', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({
      ...state, recent: [{ ...exchange, kind: 'pinned', anchorCount: 1 }],
      plan: [{ kind: 'pinned', ref, anchorCount: 1, memory: {
        ...ref, kind: 'memory', sourceId: ref.revision, revision: ref.digest, digest: 'c'.repeat(64),
      } }],
    })
    await select()
    click('Unpin')
    await screen.findByText('Plan updated.')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('confirms only the original reference and never replays an expired revision', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ ...state, recent: [{ ...exchange, kind: 'goal' }] })
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, null))
    await select()
    click('Unpin')
    expect(api.post).not.toHaveBeenCalled()
    click('Unpin entire exchange')
    expect(await screen.findByRole('alert')).toHaveTextContent('History changed')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith('/api/research/context/session-a/commands', expect.objectContaining({
      action: 'unpin', refs: [ref], sessionId, expectedRevision: state.revision,
    }), expect.any(Object))
    expect(screen.getByRole('combobox')).toHaveValue('')
  })

  it.each(['session', 'page', 'refresh', 'selection'])('drops the unpin confirmation when the %s changes', async change => {
    vi.mocked(api.get).mockResolvedValueOnce({ ...latest, recent: [{ ...exchange, kind: 'constraint' }] })
    const view = render(<ContextManager sessionId={sessionId} server={server} />)
    const menu = await screen.findByRole('combobox')
    fireEvent.change(menu, { target: { value: ref.digest } })
    click('Unpin')
    const confirm = screen.getByRole('button', { name: 'Unpin entire exchange' })
    if (change === 'session') {
      vi.mocked(api.get).mockResolvedValueOnce({ ...state, sessionId: 'session-b', recent: [] })
      view.rerender(<ContextManager sessionId="session-b" server={server} />)
    } else if (change === 'page') {
      vi.mocked(api.get).mockResolvedValueOnce(older)
      click('Older')
    } else if (change === 'refresh') click('Refresh')
    else fireEvent.change(menu, { target: { value: '' } })
    expect(confirm).not.toBeInTheDocument()
    fireEvent.click(confirm)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled())
    expect(api.post).not.toHaveBeenCalled()
  })

  it('keeps protected exchanges intact and hides unadvertised actions', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({
      ...state, actions: ['archive', 'preview-compact'], incomplete: true,
      recent: [{ ...exchange, foldable: false, canPreview: false }],
    })
    await select()
    expect(screen.getByText(/Only part of the history/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Archive' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Preview compaction' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Pin' })).not.toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('reveals a new preview above the modal footer without applying it', async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
    const scroll = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
    try {
      vi.mocked(api.get).mockResolvedValueOnce(state).mockResolvedValueOnce(preview())
      vi.mocked(api.post).mockResolvedValueOnce(receipt)
      await select()
      click('Preview compaction')
      const apply = await screen.findByRole('button', { name: 'Apply this preview' })
      // Finding the button can precede React's passive effect on a busy renderer.
      await waitFor(() => {
        expect(scroll.mock.contexts.some(panel => panel instanceof HTMLElement && panel.contains(apply))).toBe(true)
      })
      expect(api.post).toHaveBeenCalledTimes(1)
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original)
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
  })

  it('reads the exact preview as text and requires a second user action before applying only its ID', async () => {
    vi.mocked(api.get).mockResolvedValueOnce(state).mockResolvedValueOnce(preview())
      .mockResolvedValueOnce({ ...state, revision: 'context-2', plan: [{ kind: 'summary', ref }] })
    vi.mocked(api.post).mockResolvedValueOnce(receipt)
    const menu = await select()
    click('Preview compaction')
    expect(menu).toBeDisabled()
    expect(await screen.findByText('<img src="private"> summary')).toBeInTheDocument()
    expect(document.querySelector('img')).toBeNull()
    expect(screen.getByText('Estimated change of -164 tokens')).toBeInTheDocument()
    expect(api.get).toHaveBeenLastCalledWith('/api/research/context/session-a/previews/draft', expect.any(Object))
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith('/api/research/context/session-a/commands', {
      expectedRevision: state.revision, requestId: expect.any(String), sessionId,
      action: 'preview-compact', refs: [ref],
    }, expect.any(Object))
    click('Apply this preview')
    expect(await screen.findByText('Summarized 1')).toBeInTheDocument()
    expect(api.post).toHaveBeenLastCalledWith('/api/research/context/session-a/commands', {
      expectedRevision: state.revision, requestId: expect.any(String), sessionId,
      action: 'apply-compact', previewId: 'draft',
    }, expect.any(Object))
    expect(screen.queryByText(/private/)).not.toBeInTheDocument()
  })

  it('does not apply incomplete previews or reuse them after changing the selection', async () => {
    vi.mocked(api.get).mockResolvedValueOnce(state).mockResolvedValueOnce({ ...preview(), incomplete: true })
    vi.mocked(api.post).mockResolvedValueOnce(receipt)
    const menu = await select()
    click('Preview compaction')
    expect(await screen.findByRole('alert')).toHaveTextContent('Preview incomplete')
    expect(screen.getByRole('button', { name: 'Apply this preview' })).toBeDisabled()
    fireEvent.change(menu, { target: { value: '' } })
    expect(screen.queryByText(/private/)).not.toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it.each(['conflict', 'expired', 'revision', 'wrongExchange'])('refreshes once for %s without replaying the command', async failure => {
    if (failure === 'conflict') {
      vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, { message: 'private' }))
    } else {
      const draft = preview()
      if (failure === 'expired') draft.expiresAt = '2020-01-01T00:00:00Z'
      if (failure === 'revision') draft.revision = 'different'
      if (failure === 'wrongExchange') draft.groups = []
      vi.mocked(api.get).mockResolvedValueOnce(state).mockResolvedValueOnce(failure === 'wrongExchange'
        ? { ...draft, groups: [{ effect: 'archive', refs: [{ ...ref, digest: 'b'.repeat(64) }] }] }
        : draft)
      vi.mocked(api.post).mockResolvedValueOnce(receipt)
    }
    const menu = await select()
    click('Preview compaction')
    expect(await screen.findByRole('alert')).toHaveTextContent('History changed')
    expect(api.get).toHaveBeenCalledTimes(failure === 'conflict' ? 2 : 3)
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/private/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Apply this preview' })).not.toBeInTheDocument()
    expect(menu).toHaveValue('')
  })

  it('rechecks expiry on confirmation even if the window was suspended', async () => {
    vi.mocked(api.get).mockResolvedValueOnce(state).mockResolvedValueOnce(preview())
    vi.mocked(api.post).mockResolvedValueOnce(receipt)
    await select()
    click('Preview compaction')
    await screen.findByRole('button', { name: 'Apply this preview' })
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000)
    click('Apply this preview')
    expect(await screen.findByRole('alert')).toHaveTextContent('History changed')
    now.mockRestore()
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('distinguishes empty state from invalid responses and handles retry without showing stale details', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ ...state, version: 2 }).mockResolvedValueOnce({ ...state, recent: [] })
    render(<ContextManager sessionId={sessionId} server={server} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm')
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    click('Refresh')
    expect(await screen.findByText('No exchanges available yet.')).toBeInTheDocument()
    expect(screen.getByText('No request recorded yet.')).toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('signals a lost session during a command, but keeps local size errors recoverable', async () => {
    const onRequestChange = vi.fn()
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(413, null))
      .mockRejectedValueOnce(new ApiError(503, null))
    render(<ContextManager sessionId={sessionId} server={server} onRequestChange={onRequestChange} />)
    const choose = async () => {
      const menu = await screen.findByRole('combobox')
      fireEvent.change(menu, { target: { value: ref.digest } })
      click('Pin')
      expect(onRequestChange).toHaveBeenLastCalledWith('loading')
      await screen.findByRole('alert')
    }
    await choose()
    expect(onRequestChange).toHaveBeenLastCalledWith('ready')
    click('Refresh')
    await choose()
    expect(onRequestChange).toHaveBeenLastCalledWith('unavailable')
    expect(api.post).toHaveBeenCalledTimes(2)
  })

  it('aborts on exit and does not fetch a preview after a late acknowledgement', async () => {
    let release!: (data: unknown) => void
    vi.mocked(api.post).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await select()
    click('Preview compaction')
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    const signal = vi.mocked(api.post).mock.calls[0]?.[2]?.signal
    cleanup()
    expect(signal?.aborted).toBe(true)
    await act(async () => release(receipt))
    expect(api.get).toHaveBeenCalledTimes(1)
  })
})
