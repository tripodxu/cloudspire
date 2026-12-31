import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { api } from '@/api/client'
import type { InsightEvent, Selection } from '@/api/insights'
import { Timeline } from '@/components/chat/insights/Timeline'
import { mergeEvents } from '@/components/chat/insights/viewModel'
import { createDefaultSessionState, useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'

const owner: Selection = {
  moduleRevisions: { memory: 'mem', insights: 'selection', papers: 'off', github: 'off', brainstorm: 'off' },
  version: 1, sessionId: 's1', revision: 'global-1', available: ['insights'],
  selection: { version: 1, memory: 'standard', insights: true, papers: false, github: false, brainstorm: false },
}
function item(i: number, override: Partial<InsightEvent> = {}): InsightEvent {
  return {
    key: 'k' + i, offset: i * 100, kind: 'request', rowId: 'a-' + i, loc: [[i * 100, i * 100 + 99]],
    timestamp: null, preview: 'answer-' + i, error: false, model: 'model', label: null,
    before: null, after: null, tools: [], requestId: 'request-' + i, attempt: null, trace: null,
    usage: { input: i, output: 5, read: 20, write: 10, cost: 0.001 }, truncated: false, ...override,
  }
}
function page(first: number, count = 100) {
  return { version: 1, sessionId: 's1', revision: 'selection', sourceRevision: 'a'.repeat(64), priceSource: 'USD-r1', incomplete: false,
    cursor: first ? 'before-' + first : null, events: Array.from({ length: count }, (_, i) => item(first + i)) }
}
beforeEach(() => useSettingsStore.setState({ locale: 'en' }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('navigates requests from the chart and keeps missing usage out of the delta baseline', async () => {
  const data = page(0, 5)
  data.events[2]!.usage = null
  const get = vi.spyOn(api, 'get').mockResolvedValue(data)
  render(<Timeline owner={owner} revoke={vi.fn()} refresh={vi.fn()} />)
  const chart = within(await screen.findByRole('group', { name: 'Input by request' }))
  const points = chart.getAllByRole('button')
  expect(points).toHaveLength(5)
  expect(points[4]).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(points[1]!)
  expect(screen.getByRole('option', { selected: true })).toHaveTextContent('answer-1')
  fireEvent.click(screen.getByRole('radio', { name: 'Change' }))
  expect(points[1]).toHaveAccessibleName(/request-1.*Input 31.*change \+1/)
  expect(points[3]).toHaveAccessibleName(/request-3.*Input 33.*change Not recorded/)
  fireEvent.keyDown(points[1]!, { key: 'End' })
  expect(points[4]).toHaveFocus()
  expect(screen.getByRole('option', { selected: true })).toHaveTextContent('answer-4')
  expect(get).toHaveBeenCalledTimes(1)
})

it('orders by record position and merges replays, late tool results and partial buckets without charging twice', () => {
  const use = { id: 'pair', name: 'Read', durationMs: null, inputBytes: 12, resultBytes: null, error: false }
  const result = { ...use, name: null, inputBytes: null, resultBytes: 27, durationMs: 14 }
  const late = item(3, { usage: { input: null, output: 7, read: null, write: null, cost: null } })
  const rows = mergeEvents([
    item(4, { kind: 'result', usage: null, tools: [result] }), late,
    item(3, { tools: [use] }), item(1, { kind: 'user', usage: null, preview: 'the question' }), item(2), item(2),
  ])
  expect(rows).toHaveLength(4)
  expect(rows[1]).toMatchObject({ prompt: 'the question', usage: { input: 3, output: 7, cost: null }, cacheDelta: 0, promptDelta: 1,
    tools: [{ ...use, resultBytes: 27, durationMs: 14 }] })
  expect(mergeEvents([item(1), item(2, { usage: null }), item(3)])[0]?.promptDelta).toBeNull()
})

it('keeps the complete trace across page replay in either arrival order', () => {
  const trace = { id: 'call', source: 'proxy', status: 'ok' as const, agentId: null, bytes: 25, durationMs: 8 }
  const done = item(2, { kind: 'trace', trace })
  const partial = { ...done, truncated: true, offset: 300, usage: null }
  const pending = { ...done, trace: { ...trace, status: 'pending' as const }, usage: null }
  for (const rows of [[done, pending, partial], [partial, pending, done]]) {
    expect(mergeEvents(rows)).toMatchObject([done])
  }
})

it('counts measured requests per user turn, retains missing totals and compares only complete loaded turns', () => {
  const ask = (n: number) => item(n, { kind: 'user', usage: null })
  const rows = mergeEvents([item(9, { usage: null }), ask(8), item(7, { usage: null }), item(6), ask(5),
    item(4), ask(3), item(2), item(2), item(1), ask(0)])
  expect(rows[0]?.turn).toEqual({ count: 1, measured: 0, tokens: null, change: null })
  expect(rows[2]?.turn).toEqual({ count: 2, measured: 1, tokens: 41, change: null })
  expect(rows[5]?.turn).toEqual({ count: 1, measured: 1, tokens: 39, change: -34 })
  expect(rows[rows.length - 1]?.turn).toEqual({ count: 2, measured: 2, tokens: 73, change: null })
  expect(mergeEvents([item(1)])[0]?.turn).toBeNull()
})

it('uses exact tool pairs in both directions and refuses ambiguous results', () => {
  const call = { id: 'tool-1', name: 'Read', durationMs: null, inputBytes: 12, resultBytes: null, error: false }
  const result = { ...call, name: null, inputBytes: null, resultBytes: 300, durationMs: 52, error: true }
  const request = item(1, { tools: [call] })
  const reply = item(2, { kind: 'result', tools: [result], usage: null })
  const merged = mergeEvents([reply, request])
  expect(merged[0]?.tools[0]).toEqual({ ...result, name: 'Read', inputBytes: 12 })
  expect(merged[1]?.tools[0]).toMatchObject({ resultBytes: 300, error: true })
  const ambiguous = mergeEvents([reply, request, item(5, { kind: 'result', tools: [{ ...result, resultBytes: 50 }] })])
  expect(ambiguous[ambiguous.length - 1]?.tools[0]).toEqual(call)
})

it('shows an interruption on both sides of a unique pair without hiding independent failures', async () => {
  const call = { id: 'shell', name: 'Bash', durationMs: null, inputBytes: 10, resultBytes: null, error: false }
  const result = { ...call, name: null, inputBytes: null, resultBytes: 80, durationMs: 35, error: true }
  const request = item(1, { tools: [call] })
  const stopped = item(2, { kind: 'result', rowId: 't:shell', label: 'tool_interrupted',
    error: true, model: null, preview: '', usage: null, tools: [result] })
  const failed = item(0, { ...stopped, key: 'other', offset: 0, rowId: 't:other', label: null,
    tools: [{ ...result, id: 'other' }] })
  vi.spyOn(api, 'get').mockResolvedValue({ ...page(0, 0), events: [stopped, request, failed] })
  render(<Timeline owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
  expect(await screen.findByRole('option', { name: /Tool result.*Interrupted/ })).toBeVisible()
  expect(screen.getByRole('option', { name: /Tool result.*Failed/ })).toBeVisible()
  expect(screen.queryByText('tool_interrupted')).toBeNull()
  const details = within(screen.getByRole('region'))
  expect(details.queryByText('Failed')).toBeNull()
  expect(details.getAllByText('Interrupted')).toHaveLength(2)
  fireEvent.click(screen.getByRole('option', { name: /Interrupted.*answer-1/ }))
  expect(details.queryByText('Failed')).toBeNull()
  expect(details.getAllByText('Interrupted')).toHaveLength(2)
  expect(mergeEvents([request, stopped])).toMatchObject([{ error: true }, { error: true }])
})

it('does not spread an interruption to ambiguous IDs, an API failure or other failed tools', () => {
  const call = { id: 'run', name: 'Bash', durationMs: null, inputBytes: 10, resultBytes: null, error: false }
  const result = { ...call, name: null, error: true }
  const request = item(1, { tools: [call] })
  const stopped = item(2, { kind: 'result', label: 'tool_interrupted', error: true, tools: [result] })
  const second = { ...result, id: 'other' }
  const failed = item(3, { kind: 'result', error: true, tools: [second] })
  for (const events of [
    [request, stopped, { ...failed, tools: [result] }],
    [{ ...request, error: true }, stopped],
    [request, { ...stopped, tools: [result, second] }],
    [request, { ...stopped, kind: 'trace' as const }],
  ]) expect(mergeEvents(events).pop()?.interrupted).toBe(false)
  const mixed = mergeEvents([{ ...request, tools: [call, { ...call, id: 'other' }] }, stopped, failed]).pop()!
  expect(mixed).toMatchObject({ error: true, interrupted: false })
  expect(mixed.tools.map(tool => !!tool.interrupted)).toEqual([true, false])
})

it.each(['user', 'context'] as const)('pairs results in a mixed %s record without inventing a turn or a second locator', async kind => {
  const call = { id: 'read', name: 'Read', inputBytes: 12, resultBytes: null, durationMs: null, error: false }
  const result = { ...call, name: null, inputBytes: null, resultBytes: 3, durationMs: 8 }
  const rowId = kind === 'user' ? 'u:mix' : 'c:mix'
  const mixed = item(2, { rowId, kind, usage: null, preview: 'follow up', tools: [result] })
  const request = item(1, { tools: [call] })
  const events = [mixed, request, item(0, { kind: 'user', preview: 'first', usage: null })]
  const rows = mergeEvents([item(3), ...events, mixed])
  const paired = { ...call, resultBytes: 3, durationMs: 8 }
  expect(rows).toHaveLength(4)
  expect(rows[0]?.prompt).toBe(kind === 'user' ? 'follow up' : 'first')
  expect(rows[0]?.turn?.count).toBe(kind === 'user' ? 1 : 2)
  expect(rows[1]).toMatchObject({ tools: [paired], toolTargets: ['read'] })
  expect(rows[2]).toMatchObject({ tools: [paired], toolTargets: ['read'] })
  const ambiguous = mergeEvents([mixed, request, item(4, { kind: 'result', usage: null, tools: [result] })])
  expect(ambiguous[ambiguous.length - 1]).toMatchObject({ tools: [call], toolTargets: [] })
  const get = vi.spyOn(api, 'get').mockImplementation(async url => {
    if (url.includes('/trajectory/')) return { rowId, truncated: false, entries: [
      { uuid: 'mix', type: 'user', message: { content: [
        { type: 'tool_result', tool_use_id: 'read', content: '查' },
        { type: 'text', text: 'follow up' },
      ] } },
    ] } as never
    return { ...page(0, 0), events } as never
  })
  render(<Timeline owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
  fireEvent.click(await screen.findByText('View original'))
  expect(await screen.findByText(/查/)).toHaveTextContent('follow up')
  expect(get.mock.calls.filter(([url]) => url.includes('/trajectory/')).map(([url]) => url)).toEqual([
    '/api/sessions/s1/trajectory/rows/' + encodeURIComponent(rowId) + '?loc=200-299',
  ])
})

it('distinguishes retry notices from terminal errors and keeps provider errors out of original reads', async () => {
  const failed = { kind: 'error' as const, error: true, requestId: null, usage: null, preview: '', model: null }
  const events = [
    item(1, { ...failed, label: 'api_retry', attempt: 2 }),
    item(2, { ...failed, label: 'api_error', attempt: 3 }),
  ]
  const get = vi.spyOn(api, 'get').mockResolvedValue({ ...page(0, 0), events })
  render(<Timeline owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
  expect(await screen.findByRole('heading', { name: 'API error' })).toBeVisible()
  expect(within(screen.getByRole('region')).getByText('Attempt 3')).toBeVisible()
  fireEvent.click(screen.getByRole('option', { name: /API retry/ }))
  expect(screen.getByRole('heading', { name: 'API retry' })).toBeVisible()
  expect(within(screen.getByRole('region')).getByText('Attempt 2')).toBeVisible()
  expect(screen.queryByText('View original')).toBeNull()
  expect(get).toHaveBeenCalledTimes(1)
})

it('shows each batched result original and only exposes an unambiguous loaded chat target', async () => {
  const locate = vi.fn()
  const call = { id: 'readA', name: 'Read', inputBytes: 12, resultBytes: null, durationMs: null, error: false }
  const second = { ...call, id: 'readB' }
  const content = [call, second].map(tool => ({ type: 'tool_result', tool_use_id: tool.id, content: tool.id + ' response' }))
  const result = item(2, { rowId: 't:readA', kind: 'result', preview: '', usage: null, tools: [call, second].map(tool =>
    ({ ...tool, name: null, inputBytes: null, resultBytes: 14 })) })
  const data = { ...page(0, 0), events: [result, item(1, { tools: [call, second] }), item(0, { tools: [second] })] }
  vi.spyOn(api, 'get').mockImplementation(async url => {
    if (url.includes('/trajectory/')) return { rowId: result.rowId, truncated: false,
      entries: [{ uuid: 'r', type: 'user', message: { content } }] } as never
    return data as never
  })
  const loaded = (id: string, originalToolUseId: string) => ({
    id, originalToolUseId, toolUseId: 'render-' + id, type: 'tool_use' as const, input: {}, timestamp: 1, toolName: 'Read',
  })
  const messages = [loaded('one', 'readA'), loaded('two', 'readB')]
  const sessions = useChatStore.getState().sessions
  const show = (list: typeof messages) => useChatStore.setState({
    sessions: { ...sessions, s1: { ...createDefaultSessionState(), messages: list } },
  })
  try {
    show(messages)
    render(<Timeline owner={owner} refresh={vi.fn()} revoke={vi.fn()} onLocate={locate} />)
    fireEvent.click(await screen.findByText('View original'))
    expect(await screen.findByText(/readA response/)).toHaveTextContent('readB response')
    fireEvent.click(screen.getByText('Locate in chat'))
    expect(locate).toHaveBeenCalledWith({ toolUseId: 'readA' })
    act(() => show([...messages, loaded('three', 'readA')]))
    expect(screen.queryByText('Locate in chat')).toBeNull()
  } finally {
    act(() => useChatStore.setState({ sessions }))
  }
})

it('bounds DOM and retained pages, supports keyboard and local search, reads originals only on explicit action', async () => {
  let first = 1000
  const get = vi.spyOn(api, 'get').mockImplementation(async url => {
    if (url.includes('/selection/')) return owner as never
    if (url.includes('/trajectory/')) return { rowId: 'a-908', truncated: false,
      entries: [{ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: 'source answer' }] } }] } as never
    if (url.includes('view=snapshot')) return page(0, 0) as never
    const result = page(first)
    first -= 100
    return result as never
  })
  render(<Timeline owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
  const list = await screen.findByRole('listbox')
  expect(screen.getAllByRole('option').length).toBeLessThan(30)
  expect(screen.getByText(/change \+1/)).toBeVisible()
  fireEvent.keyDown(list, { key: 'End' })
  expect(screen.getByText(/Request · request-1000/)).toBeVisible()
  fireEvent.click(screen.getByText('Load earlier records'))
  await screen.findByText(/200 of 200/)
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: 'MODEL answer-908' } })
  expect(screen.getAllByRole('option')).toHaveLength(1)
  expect(get).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: 'View original' }))
  expect(await screen.findByText('source answer')).toBeVisible()
  expect(screen.queryByText('private')).toBeNull()
  expect(get.mock.calls[3]?.[0]).toBe('/api/sessions/s1/trajectory/rows/a-908?loc=90800-90899')
  fireEvent.change(search, { target: { value: '' } })
  for (let i = 3; i <= 10; i++) {
    fireEvent.click(await screen.findByText('Load earlier records'))
    await screen.findByText(i * 100 + ' of ' + i * 100 + ' loaded')
  }
  fireEvent.click(screen.getByText('Replace with earlier records'))
  expect(await screen.findByText('100 of 100 loaded')).toBeVisible()
  expect(screen.queryByText('answer-1099')).toBeNull()
  expect(get.mock.calls.every(([url]) => !url.includes('answer-908'))).toBe(true)
})

it.each(['before', 'during'])('discards a same-id original rewritten %s the detail request', async when => {
  let reads = 0
  const locate = vi.fn()
  vi.spyOn(api, 'get').mockImplementation(async url => {
    if (url.includes('/selection/')) return owner as never
    if (url.includes('view=snapshot') && (when === 'before' || reads > 0)) {
      return { ...page(0, 0), sourceRevision: 'b'.repeat(64) } as never
    }
    if (url.includes('/trajectory/')) {
      reads++
      return { rowId: 'a-0', truncated: false, entries: [
        { uuid: 'same', type: 'assistant', message: { content: 'new private text' } },
      ] } as never
    }
    return page(0, 1) as never
  })
  render(<Timeline owner={owner} refresh={vi.fn()} revoke={vi.fn()} onLocate={locate} />)
  fireEvent.click(await screen.findByText('View original'))
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(reads).toBe(when === 'before' ? 0 : 1)
  expect(screen.queryByText('new private text')).toBeNull()
  expect(screen.queryByText('Locate in chat')).toBeNull()
})

it('locates the exact transcript UUID only for a main-session original, never a preview or a child', async () => {
  const locate = vi.fn()
  vi.spyOn(api, 'get').mockImplementation(async url => {
    if (url.includes('/selection/')) return owner as never
    if (url.includes('/trajectory/')) return { rowId: 'a-0', truncated: false, entries: [
      { uuid: 'verified-id', type: 'assistant', message: { content: 'repeated text' } },
    ] } as never
    return page(0, 1) as never
  })
  const props = { owner, refresh: vi.fn(), revoke: vi.fn(), onLocate: locate }
  const view = render(<Timeline {...props} />)
  fireEvent.click(await screen.findByText('View original'))
  fireEvent.click(await screen.findByText('Locate in chat'))
  expect(locate).toHaveBeenCalledWith({ uuids: ['verified-id'] })
  view.rerender(<Timeline {...props} agentId="reader" />)
  fireEvent.click(await screen.findByText('View original'))
  await screen.findByText('repeated text')
  expect(screen.queryByText('Locate in chat')).toBeNull()
})

it.each(['exact', 'unknown', 'second attempt', 'other agent', 'missing service'])(
  'only attributes recall to a unique main request and keeps other engine events separate (%s)', async mode => {
    const active: Selection = { ...owner, selection: { ...owner.selection, memory: 'billion-context' }, available: ['memory', 'insights'] }
    const revision = { runtimeSelectionKey: '', refreshNonce: 0, messageCount: 4, contentRevision: 1, chatState: 'idle' as const }
    const ref = { kind: 'session', scopeId: 'scope', sourceId: 's1', unitId: 'unit', revision: 'v2',
      start: 0, end: 14, digest: 'a'.repeat(64), version: 1 }
    const change = { sequence: 1, action: 'recall', sessionId: 's1', requestId: mode === 'unknown' ? 'other' : 'request-2',
      agentId: mode === 'other agent' ? 'child' : undefined, measurement: 'estimated', deltaTokens: 400, revision: 'v2', refs: [ref] }
    const get = vi.spyOn(api, 'get').mockImplementation(async url => {
      if (url.includes('/state?')) {
        if (mode === 'missing service') throw new Error('no runtime')
        return { version: 1, sessionId: 's1', revision: 'v2', actions: [], gap: false, nextAfter: null, events: [change] } as never
      }
      const data = page(0, 3)
      if (mode === 'second attempt') data.events[0] = item(0, { requestId: 'request-2', attempt: 1 })
      return data as never
    })
    render(<Timeline owner={active} revision={revision} refresh={vi.fn()} revoke={vi.fn()} />)
    expect(await screen.findByRole('listbox')).toBeVisible()
    if (mode === 'missing service') {
      expect(await screen.findByText(/The context service is unavailable/)).toBeVisible()
    } else {
      const summary = await screen.findByText('Context events · 1')
      const source = 'session · s1 · unit · v2'
      expect(screen.queryAllByText(source)).toHaveLength(mode === 'exact' ? 1 : 0)
      fireEvent.click(summary)
      await waitFor(() => expect(screen.queryAllByText(source)).toHaveLength(mode === 'exact' ? 2 : 1))
    }
    expect(get).toHaveBeenCalledTimes(2)
  })

it('shows a missing trace without starting capture, discards the outstanding timeline on source change', async () => {
  let finish!: (page: unknown) => void
  const pending = new Promise(resolve => { finish = resolve })
  const get = vi.spyOn(api, 'get').mockReturnValueOnce(pending).mockResolvedValue({ ...page(0, 0), trace: 'missing' })
  const post = vi.spyOn(api, 'post')
  render(<Timeline owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
  fireEvent.click(screen.getByRole('radio', { name: 'Trace' }))
  await waitFor(() => expect(get.mock.calls[0]?.[1]?.signal?.aborted).toBe(true))
  await act(async () => finish(page(100)))
  expect(await screen.findByText(/No trace is available/)).toBeVisible()
  expect(screen.queryByRole('option')).toBeNull()
  expect(post).not.toHaveBeenCalled()
})

it.each(['upstream', 'normalized'] as const)('distinguishes %s counters from converted records and snapshot bytes', async measurement => {
  const trace = { id: 'call', source: 'proxy', status: 'ok' as const, agentId: null, bytes: 25, durationMs: 8, measurement }
  vi.spyOn(api, 'get').mockResolvedValueOnce(page(0, 1))
    .mockResolvedValueOnce({ ...page(0, 1), events: [item(1, { kind: 'trace', trace })], trace: 'available' })
  render(<Timeline owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
  expect(await screen.findByText(/Recorded usage/)).toBeVisible()
  expect(screen.queryByText('Provider report')).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'Trace' }))
  expect(await screen.findByText(/Request snapshot 25 B/)).toBeVisible()
  expect(Boolean(screen.queryByText('Provider report'))).toBe(measurement === 'upstream')
})

it('counts each advisor once inside a turn, showing its cost separately from the window and its parent', async () => {
  const advisor = { model: 'specialist', usage: { input: 21, output: 4, read: 7, write: 3, cost: 0.2 } }
  const final = item(2, { advisors: [advisor] })
  const partial = item(2, { advisors: [{ ...advisor, usage: { ...advisor.usage, output: null, cost: null } }] })
  const events = [item(0, { kind: 'user', usage: null }), item(1), final, partial, final]
  for (const batch of [events, [...events].reverse()]) {
    const [last] = mergeEvents(batch)
    expect(last?.turn).toMatchObject({ count: 3, measured: 3, tokens: 108 })
    expect(last?.promptDelta).toBe(1)
    expect(last?.advisors).toEqual([advisor])
  }
  vi.spyOn(api, 'get').mockResolvedValue({ ...page(0, 0), events })
  render(<Timeline owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
  fireEvent.click(await screen.findByText('Advisor calls included · 1'))
  expect(screen.getByText('specialist')).toBeVisible()
  expect(screen.getByText(/7 ÷ prompt tokens 31/)).toBeVisible()
})

it('discards conflicting model charges on overlapping pages, even after a later replay', () => {
  const advisor = { model: 'one', usage: item(1).usage! }
  const a = item(2, { advisors: [advisor] })
  const b = item(2, { advisors: [{ ...advisor, model: 'two' }] })
  for (const entries of [[a, b, a], [b, a, b]]) {
    const [row] = mergeEvents([item(0, { kind: 'user', usage: null }), ...entries])
    expect(row).toMatchObject({ truncated: true, turn: { count: 2, measured: 1, tokens: 37 },
      advisors: [{ model: null, usage: { input: null, cost: null } }] })
  }
  const [row] = mergeEvents([a, item(2, { model: 'other' }), a])
  expect(row).toMatchObject({ truncated: true, model: null, usage: { input: null, cost: null } })
})
