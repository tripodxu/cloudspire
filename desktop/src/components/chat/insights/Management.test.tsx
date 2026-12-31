import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { api, ApiError } from '@/api/client'
import { insightsApi, type EvidenceRef, type ResearchContextEvent, type Selection } from '@/api/insights'
import { readContext } from '@/components/chat/insights/contextActions'
import { Management } from '@/components/chat/insights/Management'
import { useContextUsageStore } from '@/stores/contextUsageStore'
import { useSettingsStore } from '@/stores/settingsStore'

const owner: Selection = {
  moduleRevisions: { memory: 'mem', insights: 'selection', papers: 'off', github: 'off', brainstorm: 'off' },
  sessionId: 's1', version: 1, revision: 'global-1', available: ['insights', 'memory'],
  selection: { version: 1, insights: true, memory: 'billion-context', github: false, papers: false, brainstorm: false },
}
const revision = { runtimeSelectionKey: '', refreshNonce: 0, messageCount: 4, contentRevision: 1, chatState: 'idle' as const }
const ref: EvidenceRef = { kind: 'session', scopeId: 'scope', sourceId: 's1', unitId: 'unit', revision: 'unit-1',
  start: 0, end: 10, digest: 'a'.repeat(64), version: 1 }
const base = '/api/research/context/s1/'
const state = {
  version: 1, sessionId: 's1', revision: 'history', actions: ['pin', 'unpin', 'archive', 'restore', 'preview-compact', 'apply-compact'],
  gap: false, nextAfter: null, events: [], plan: [{ ref, kind: 'restored' }],
  recent: [{ ref, foldable: true, canPreview: true, excerpt: 'first exchange', tools: ['paired'] }],
  lastRequest: { requestId: 'req', model: 'example', window: 200, reservedOutput: 20, tools: 4,
    recall: 5, summary: 7, deltaTokens: -14, input: 100, output: 15, cacheRead: 60, cacheWrite: 20 },
}
const receipt = { status: 'preview', revision: 'history', previewId: 'preview-1', estimatedDeltaTokens: -12 }
const preview = {
  ...receipt, version: 1, sessionId: 's1', expiresAt: '2099-01-01T00:00:00Z', incomplete: false,
  groups: [{ effect: 'summarize', refs: [ref, { ...ref, unitId: 'also-protected-tool-result' }], proposedText: 'approved summary' }],
}
function event(sequence: number): ResearchContextEvent {
  return { action: 'recall', sequence, revision: 'history', sessionId: 's1', requestId: 'req',
    refs: [ref], measurement: 'estimated', deltaTokens: -14 }
}

function setup(options: { detail?: unknown; snapshot?: unknown; control?: unknown } = {}) {
  const get = vi.spyOn(api, 'get').mockImplementation(async url => {
    if (url === '/api/research/selection/s1') return (options.control ?? owner) as never
    if (url.startsWith(base + 'state?')) return (options.snapshot ?? state) as never
    if (url === base + 'previews/preview-1') return (options.detail ?? preview) as never
    if (url.includes('/inspection?')) return { active: false } as never
    throw new Error('Unexpected route')
  })
  const post = vi.spyOn(api, 'post').mockResolvedValueOnce(receipt).mockResolvedValue({ status: 'applied', revision: 'new' })
  const revoke = vi.fn()
  const view = render(<Management owner={owner} revision={revision} revoke={revoke} refresh={vi.fn()} />)
  return { ...view, get, post, revoke }
}

async function select() {
  const checkbox = await screen.findByRole('checkbox')
  fireEvent.click(checkbox)
}
async function previewSelection() {
  await select()
  fireEvent.click(screen.getByRole('button', { name: 'Preview compaction' }))
  return screen.findByRole('button', { name: 'Apply this preview' })
}

beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
  useContextUsageStore.setState({ bySession: {} })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('compares references using the exact request id and keeps the reported input inclusive of cache', async () => {
  setup({ snapshot: { ...state, events: [event(1)] } })
  expect(await screen.findByText('Referenced last time')).toBeVisible()
  expect(screen.getByText(/Input 100 \(read 60, write 20 included\)/)).toBeVisible()
  expect(screen.getByRole('img', { name: 'Context window · 100 / 200 tokens' })).toHaveTextContent('50%')
  expect(screen.queryByText(/Input 180/)).toBeNull()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'paired' } })
  expect(screen.getByRole('checkbox')).toBeVisible()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing' } })
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('submits only the complete viewed preview and refetches after a successful command', async () => {
  const { get, post } = setup()
  const apply = await previewSelection()
  expect(screen.getByText('approved summary')).toBeVisible()
  expect(screen.getByText(/also-protected-tool-result/)).toBeVisible()
  const panel = screen.getByText('approved summary').closest('li')
  expect(panel).toHaveTextContent('first exchange')
  expect(get.mock.calls.some(([url]) => url === base + 'previews/preview-1')).toBe(true)
  fireEvent.click(apply)
  expect(await screen.findByText(/Change applied/)).toBeVisible()
  expect(post.mock.calls.map(call => call.slice(0, 2))).toEqual([
    [base + 'commands', { action: 'preview-compact', sessionId: 's1', expectedRevision: 'history', refs: [ref], requestId: expect.any(String) }],
    [base + 'commands', { action: 'apply-compact', sessionId: 's1', expectedRevision: 'history', previewId: 'preview-1', requestId: expect.any(String) }],
  ])
  expect(screen.queryByText('approved summary')).toBeNull()
  expect(get.mock.calls.some(([url]) => url.endsWith('summaryOnly=1'))).toBe(true)
})

it.each(['expired', 'partial', 'wrongGroup'])('prevents applying an %s preview', async mode => {
  const detail = { ...preview }
  if (mode === 'expired') detail.expiresAt = '2000-01-01T00:00:00Z'
  if (mode === 'partial') detail.incomplete = true
  if (mode === 'wrongGroup') detail.groups = [{ ...preview.groups[0]!, refs: [{ ...ref, start: 1 }] }]
  const { post } = setup({ detail })
  const button = await previewSelection()
  expect(button).toBeDisabled()
  fireEvent.click(button)
  expect(post).toHaveBeenCalledTimes(1)
})

it('drops a viewed preview when the selected exchange changes and blocks stale apply on a revision change', async () => {
  const options = { snapshot: { ...state } }
  const { post } = setup(options)
  await previewSelection()
  fireEvent.click(screen.getByRole('checkbox'))
  expect(screen.queryByText('approved summary')).toBeNull()
  post.mockResolvedValueOnce(receipt)
  const apply = await previewSelection()
  options.snapshot.revision = 'changed'
  fireEvent.click(apply)
  expect(await screen.findByText(/session changed/)).toBeVisible()
  expect(post).toHaveBeenCalledTimes(2)
})

it.each([['Pin', 'pin'], ['Unpin', 'unpin'], ['Archive', 'archive'], ['Restore', 'restore']])(
  'uses engine references and preserves the request id across a lost %s receipt', async (label, action) => {
    const kind = action === 'unpin' ? 'pinned' : action === 'restore' ? 'archived' : undefined
    const { post } = setup({ snapshot: { ...state, recent: [{ ...state.recent[0], kind }] } })
    post.mockReset().mockRejectedValueOnce(new TypeError('connection lost')).mockResolvedValueOnce({ status: 'applied', revision: 'next' })
    await select()
    fireEvent.click(screen.getByRole('button', { name: label }))
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await screen.findByText(/Change applied/)
    const first = post.mock.calls[0]?.[1]
    expect(first).toEqual({ sessionId: 's1', expectedRevision: 'history', action, requestId: expect.any(String), refs: [ref] })
    expect(post.mock.calls[1]?.[1]).toEqual(first)
  })

it('keeps every off combination local and never enters the context engine on standard memory', async () => {
  const signal = new AbortController().signal
  const get = vi.spyOn(api, 'get').mockResolvedValue(state)
  const post = vi.spyOn(api, 'post')
  for (let mask = 0; mask < 32; mask++) {
    const selection: Selection['selection'] = {
      version: 1, memory: mask & 1 ? 'billion-context' : 'standard', insights: Boolean(mask & 2),
      papers: Boolean(mask & 4), github: Boolean(mask & 8), brainstorm: Boolean(mask & 16),
    }
    get.mockResolvedValueOnce({ ...owner, selection })
    const chosen = await insightsApi.selection(owner.sessionId, signal)
    get.mockClear()
    if (!selection.insights) {
      await expect(insightsApi.events(chosen, signal, 'timeline')).rejects.toThrow()
      await expect(insightsApi.events(chosen, signal, 'trace')).rejects.toThrow()
      await expect(insightsApi.agents(chosen, signal)).rejects.toThrow()
      await expect(insightsApi.snapshot(chosen, signal)).rejects.toThrow()
      await expect(insightsApi.stats(chosen, signal)).rejects.toThrow()
      expect(get).not.toHaveBeenCalled()
    }
    if (!selection.insights || selection.memory === 'standard') {
      await expect(insightsApi.state(chosen, 0, signal)).rejects.toThrow()
      await expect(insightsApi.preview(chosen, 'id', 'history', signal)).rejects.toThrow()
      await expect(insightsApi.command(chosen, {
        sessionId: chosen.sessionId, action: 'pin', expectedRevision: 'history', requestId: 'test', refs: [ref],
      }, signal)).rejects.toThrow()
      expect(get).not.toHaveBeenCalled()
    } else {
      await expect(insightsApi.state(chosen, 0, signal)).resolves.toMatchObject({ revision: 'history' })
      expect(get).toHaveBeenCalledTimes(1)
    }
    expect(post).not.toHaveBeenCalled()
    get.mockClear()
  }
})

it.each(['memory', 'insights'])('discards an obsolete %s grant even if the module was enabled again', async module => {
  const control = { ...owner, revision: 'new', moduleRevisions: { ...owner.moduleRevisions, [module]: 'replacement' } }
  const { post, revoke } = setup({ control })
  await select()
  fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
  await waitFor(() => expect(revoke).toHaveBeenCalledOnce())
  expect(post).not.toHaveBeenCalled()
})

it('retains a valid preview across an unrelated module change', async () => {
  const control = {
    ...owner, revision: 'new', selection: { ...owner.selection, papers: true },
    moduleRevisions: { ...owner.moduleRevisions, papers: 'enabled' },
  }
  const { post, revoke } = setup({ control })
  await previewSelection()
  expect(post).toHaveBeenCalledOnce()
  expect(revoke).not.toHaveBeenCalled()
})

it('never sends a mutation after loss of memory authorization', async () => {
  const { post, revoke } = setup({ control: { ...owner, available: ['insights'] } })
  await select()
  fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
  await waitFor(() => expect(revoke).toHaveBeenCalledOnce())
  expect(post).not.toHaveBeenCalled()
  const signal = new AbortController().signal
  await expect(insightsApi.state({ ...owner, pending: true }, 0, signal)).rejects.toThrow()
})

it('invalidates a 409 and aborts outstanding work on unmount', async () => {
  const { post, unmount } = setup()
  post.mockReset().mockRejectedValueOnce(new ApiError(409, null)).mockReturnValue(new Promise(() => {}))
  await select()
  fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
  await screen.findByText(/session changed/)
  await select()
  fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  act(() => unmount())
  expect(post.mock.calls[1]?.[2]?.signal?.aborted).toBe(true)
})

const newest = { ...state, groupOffset: 0, nextGroupOffset: 32 }
const oldRef = { ...ref, unitId: 'earlier-unit' }
const earlier = {
  ...state, groupOffset: 32, nextGroupOffset: null, plan: [{ kind: 'archived', ref: oldRef }],
  recent: [{ ...state.recent[0], kind: 'archived', ref: oldRef, excerpt: 'earlier exchange' }],
}

it('pages exchanges independently of ledger sequence, preserving search but never a pending preview', async () => {
  const { get, post } = setup({ snapshot: newest })
  await previewSelection()
  const older = () => screen.getByRole('button', { name: 'Earlier exchanges' })
  expect(older()).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
  expect(screen.queryByText('approved summary')).toBeNull()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'earlier' } })
  expect(screen.queryByRole('checkbox')).toBeNull()
  get.mockResolvedValueOnce({ ...earlier, nextAfter: 1, events: [event(1)] })
    .mockResolvedValueOnce({ ...earlier, events: [event(2)] })
  fireEvent.click(older())
  expect(await screen.findByRole('checkbox')).not.toBeChecked()
  expect(screen.getByRole('searchbox')).toHaveValue('earlier')
  expect(screen.getByText(/Page 2/)).toBeVisible()
  expect(older()).toBeDisabled()
  expect(get.mock.calls.slice(-2).map(([url]) => url)).toEqual([0, 1].map(after =>
    base + 'state?limit=100&after=' + after + '&groupOffset=32'))
  fireEvent.click(screen.getByRole('button', { name: 'Newer exchanges' }))
  expect(await screen.findByText(/Page 1/)).toBeVisible()
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(post).toHaveBeenCalledTimes(1)
})

it('restores a specific group from an earlier page using its reference and rechecks that page', async () => {
  const { get, post } = setup({ snapshot: newest })
  post.mockReset().mockResolvedValueOnce({ status: 'applied', revision: 'changed' })
  get.mockResolvedValueOnce(earlier).mockResolvedValueOnce(owner).mockResolvedValueOnce(earlier)
  fireEvent.click(await screen.findByRole('button', { name: 'Earlier exchanges' }))
  await select()
  fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
  expect(await screen.findByText(/Change applied/)).toBeVisible()
  expect(post.mock.calls[0]?.[1]).toEqual({
    sessionId: 's1', expectedRevision: 'history', requestId: expect.any(String), action: 'restore', refs: [oldRef],
  })
  expect(get.mock.calls.filter(([url]) => url.endsWith('groupOffset=32'))).toHaveLength(2)
  expect(await screen.findByText(/Page 1/)).toBeVisible()
})

it('drops the entire exchange view if the revision moved while paging', async () => {
  const { get, post } = setup({ snapshot: newest })
  get.mockResolvedValueOnce({ ...earlier, revision: 'other' })
  fireEvent.click(await screen.findByRole('button', { name: 'Earlier exchanges' }))
  expect(await screen.findByText(/session changed/)).toBeVisible()
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(post).not.toHaveBeenCalled()
})

it('cancels outstanding earlier-page reads on close', async () => {
  const { get, unmount } = setup({ snapshot: newest })
  get.mockReturnValueOnce(new Promise(() => {}))
  fireEvent.click(await screen.findByRole('button', { name: 'Earlier exchanges' }))
  const signal = get.mock.calls.at(-1)?.[1]?.signal
  expect(signal?.aborted).toBe(false)
  unmount()
  expect(signal?.aborted).toBe(true)
})

it('accepts legacy first pages but rejects ignored offsets, skipped groups and malformed continuations', async () => {
  const signal = new AbortController().signal
  const get = vi.spyOn(api, 'get').mockResolvedValue(state)
  await expect(insightsApi.state(owner, 0, signal)).resolves.toMatchObject({ revision: state.revision })
  await expect(insightsApi.state(owner, 0, signal, 32)).rejects.toThrow()
  for (const nextGroupOffset of [0, 31, 32, 96, 250_016]) {
    get.mockResolvedValueOnce({ ...earlier, nextGroupOffset })
    await expect(insightsApi.state(owner, 0, signal, 32)).rejects.toThrow()
  }
  get.mockClear()
  await expect(insightsApi.state(owner, 0, signal, 1)).rejects.toThrow()
  expect(get).not.toHaveBeenCalled()
})

it('drops gaps before rereading inspection, sorts and de-duplicates paged events, tolerates ledger rotation', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ ...state, events: [event(1), event(3)] })
    .mockResolvedValueOnce({ active: false })
    .mockResolvedValueOnce({ ...state, events: [event(4), event(3)], gap: true, nextAfter: 4 })
    .mockResolvedValueOnce({ ...state, events: [event(4), event(5)] })
  const data = await readContext(owner, revision, new AbortController().signal)
  expect(data.events.map(row => row.sequence)).toEqual([3, 4, 5])
  expect(data.gap).toBe(true)
  expect(get.mock.calls[1]?.[0]).toContain('summaryOnly=1')
  expect(get.mock.calls[3]?.[0]).toBe(base + 'state?limit=100&after=4')
})

const tool = { ...ref, kind: 'tool-result', revision: 'file-version', sourceId: 'call', unitId: 'part', digest: 'b'.repeat(64) }
it('uses one exchange for several anchors and retains the original tool reference for delivery', async () => {
  const snapshot = {
    ...state, recent: [{ ...state.recent[0], kind: 'pinned', anchorCount: 2 }],
    plan: [{ ref: tool, groupRef: ref, kind: 'decision', anchorCount: 2 }, { ref, kind: 'pinned' }],
    events: [{ ...event(1), refs: [tool] }],
  }
  const { post } = setup({ snapshot })
  post.mockReset().mockResolvedValue({ status: 'applied', revision: 'updated' })
  expect(await screen.findAllByRole('checkbox')).toHaveLength(1)
  expect(screen.getAllByText('Referenced last time')).toHaveLength(1)
  const plan = screen.getByText('Referenced last time').closest('li')
  expect(plan).toHaveTextContent('first exchange')
  expect(plan).toHaveTextContent('part')
  await select()
  expect(screen.getByRole('button', { name: 'Pin' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Unpin' }))
  expect(post).not.toHaveBeenCalled()
  expect(await screen.findByRole('dialog')).toHaveTextContent('2 pinned references')
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
  expect(post).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Unpin' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Unpin entire selection' }))
  expect(await screen.findByText(/Change applied/)).toBeVisible()
  expect(post.mock.calls[0]?.[1]).toMatchObject({ action: 'unpin', refs: [ref] })
})

it.each(['saved', 'count', 'legacy'])('confirms group-wide removal for %s evidence on a split page', async mode => {
  const kind = mode === 'saved' ? 'fact' : 'pinned'
  const anchorCount = mode === 'count' ? 2 : undefined
  const second = { ...ref, digest: 'c'.repeat(64), unitId: 'unit-2' }
  const plan = [{ ref: tool, groupRef: ref, kind, anchorCount },
    ...(mode === 'legacy' ? [{ ref: second, kind }] : [])]
  const { post } = setup({ snapshot: { ...state, recent: [], plan } })
  post.mockReset().mockResolvedValue({ status: 'applied', revision: 'updated' })
  await select()
  expect(screen.getByRole('button', { name: 'Pin' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Unpin' }))
  const confirm = await screen.findByRole('button', { name: 'Unpin entire selection' })
  expect(post).not.toHaveBeenCalled()
  fireEvent.click(confirm)
  await screen.findByText(/Change applied/)
  expect(post.mock.calls[0]?.[1]).toMatchObject({ action: 'unpin', refs: [ref] })
})

it('rejects cross-session and cross-scope state, previews and outgoing commands', async () => {
  const signal = new AbortController().signal
  const get = vi.spyOn(api, 'get')
  const post = vi.spyOn(api, 'post')
  const other = { ...ref, sourceId: 'other' }
  const foreign = { ...ref, scopeId: 'foreign' }
  for (const invalid of [
    { recent: [{ ...state.recent[0], ref: other }] }, { recent: [{ ...state.recent[0], anchorCount: 33 }] },
    { plan: [{ ref: foreign, kind: 'decision' }] }, { plan: [{ ref: tool, groupRef: other, kind: 'pinned' }] },
    { plan: [{ ref, groupRef: ref, kind: 'pinned' }] },
    { plan: [{ ref, memory: { ...foreign, kind: 'memory' }, kind: 'pinned' }] },
    { events: [{ ...event(1), refs: [foreign] }] }, { events: [{ ...event(1), refs: [other] }] },
  ]) {
    get.mockResolvedValueOnce({ ...state, ...invalid })
    await expect(insightsApi.state(owner, 0, signal)).rejects.toThrow()
  }
  for (const target of [other, foreign]) {
    get.mockResolvedValueOnce({ ...preview, groups: [{ effect: 'archive', refs: [ref, target] }] })
    await expect(insightsApi.preview(owner, 'preview-1', state.revision, signal)).rejects.toThrow()
    await expect(insightsApi.command(owner, { sessionId: 's1', action: 'archive', requestId: 'id',
      expectedRevision: state.revision, refs: [ref, target] }, signal)).rejects.toThrow()
  }
  expect(post).not.toHaveBeenCalled()
})

it.each(['missing', 'protected', 'changed target', 'new anchors'])('revalidates %s before sending even under the same revision', async mode => {
  const pin = mode === 'new anchors'
  const recent = { ...state.recent[0], kind: pin ? 'pinned' : undefined, anchorCount: pin ? 1 : undefined }
  const options: { snapshot: unknown } = { snapshot: { ...state, plan: [], recent: [recent] } }
  const { post } = setup(options)
  await select()
  options.snapshot = { ...state, plan: [], recent: mode === 'missing' ? [] : [{ ...recent, anchorCount: pin ? 2 : undefined,
    foldable: mode !== 'protected', ref: mode === 'changed target' ? { ...ref, digest: 'e'.repeat(64) } : ref }] }
  fireEvent.click(screen.getByRole('button', { name: pin ? 'Unpin' : 'Archive' }))
  await screen.findByText(/session changed/)
  expect(post).not.toHaveBeenCalled()
})

it('does not report success with an unchanged revision', async () => {
  const { post } = setup()
  post.mockReset().mockResolvedValue({ status: 'applied', revision: state.revision })
  await select()
  fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
  await screen.findByText(/session changed/)
  expect(screen.queryByText(/Change applied/)).toBeNull()
})

it('does not allow unrelated exchanges to ride on a selected preview', async () => {
  const { post } = setup({ detail: { ...preview, groups: [...preview.groups, {
    effect: 'archive', refs: [{ ...ref, revision: 'other-group' }],
  }] } })
  expect(await previewSelection()).toBeDisabled()
  expect(post).toHaveBeenCalledTimes(1)
})

it('retains a fallback event without asserting that the planned references were delivered', async () => {
  setup({ snapshot: { ...state, events: [{ ...event(1), action: 'fallback' }] } })
  expect(await screen.findByText(/example · req · Fallback/)).toBeVisible()
  expect(screen.queryByText('Referenced last time')).toBeNull()
})

it('cancels a pending write without refetching private state or accepting a delayed receipt', async () => {
  let finish!: (value: unknown) => void
  const late = new Promise(resolve => { finish = resolve })
  const { get, post } = setup()
  post.mockReset().mockImplementation(() => late as never)
  await select()
  fireEvent.click(screen.getByRole('button', { name: 'Preview compaction' }))
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  const reads = get.mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(await screen.findByText(/Stopped waiting/)).toBeVisible()
  await act(async () => { finish(receipt) })
  expect(get).toHaveBeenCalledTimes(reads)
  expect(post).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Apply this preview' })).toBeNull()
})

it('keeps contradictory group counts out of the editor', async () => {
  const { post } = setup({ snapshot: {
    ...state, recent: [{ ...state.recent[0], kind: 'pinned', anchorCount: 1 }],
    plan: [{ ref: tool, kind: 'fact', groupRef: ref, anchorCount: 2 }],
  } })
  expect(await screen.findByRole('alert')).toHaveTextContent('The session changed')
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(post).not.toHaveBeenCalled()
})
