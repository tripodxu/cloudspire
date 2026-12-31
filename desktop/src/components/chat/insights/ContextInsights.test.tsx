import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { api, ApiError, getBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import { ContextUsageIndicator, type ContextUsageIndicatorHandle } from '@/components/chat/ContextUsageIndicator'
import { useSessionMemoryDialog } from '@/components/research/context/SessionMemoryDialog'
import { Button } from '@/components/ui/Button'
import { useChatStore } from '@/stores/chatStore'
import { useContextUsageStore } from '@/stores/contextUsageStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useSettingsStore } from '@/stores/settingsStore'

vi.mock('@/lib/desktopRuntime', async original => ({
  ...await original<typeof import('@/lib/desktopRuntime')>(), isDesktopRuntime: () => true,
}))

const base = getBaseUrl()
const summary = '/api/sessions/s1/inspection?includeContext=1&contextOnly=1&summaryOnly=1'
const selectionPath = '/api/research/selection/s1'
const inspection = {
  active: true, context: { categories: [{ name: 'Messages', tokens: 23 }], rawMaxTokens: 100, totalTokens: 23,
    maxTokens: 100, percentage: 23, model: 'sample', memoryFiles: [], mcpTools: [] },
}
const indicator = (sessionId = 's1') =>
  <ContextUsageIndicator sessionId={sessionId} messageCount={2} chatState="idle" />
function owner(value: boolean, revision = 'start') {
  return { sessionId: 's1', revision, version: 1, available: ['insights'],
    moduleRevisions: { memory: 'mem', insights: revision, papers: 'off', github: 'off', brainstorm: 'off' },
    selection: { version: 1, memory: 'standard', insights: value, papers: false, github: false, brainstorm: false } }
}

beforeEach(() => {
  useContextUsageStore.setState({ bySession: {} })
  useSettingsStore.setState({ locale: 'en' })
})
afterEach(() => {
  cleanup()
  useChatStore.getState().consumeMessageJump('s1')
  setAuthToken(null)
  setBaseUrl(base)
  vi.restoreAllMocks()
})

async function open() {
  await screen.findByText('23%')
  fireEvent.click(screen.getByTestId('context-usage-indicator'))
  fireEvent.click(await screen.findByRole('button', { name: 'Context insights' }))
  // Loading the lazy entry can take longer than a DOM interaction on a
  // cold worker. Wait for the real modal before testing its transitions.
  await screen.findByRole('dialog', {}, { timeout: 5000 })
}

it.each([
  { tokens: 27000, percentage: 13, used: '13%', free: '87%' },
  { tokens: 1500, percentage: 0.75, used: '0.8%', free: '99.2%' },
])('uses the same CLI percentage on the ring and details at $percentage%', async ({ tokens, percentage, used, free }) => {
  const context = { ...inspection.context, totalTokens: tokens, maxTokens: 200000, rawMaxTokens: 200000, percentage }
  vi.spyOn(api, 'get').mockImplementation(async url =>
    (url === selectionPath ? owner(true) : { ...inspection, context }) as never)
  render(<ContextUsageIndicator onClosePanel={vi.fn()} sessionId="s1" messageCount={2} chatState="idle" />)
  const ring = await screen.findByRole('img', { name: /Context window/ }, { timeout: 5000 })
  expect(ring).toHaveTextContent(used)
  expect(screen.getByTestId('context-usage-summary')).toHaveTextContent('(' + used + ')')
  expect(screen.getByTestId('context-remaining')).toHaveTextContent(free)
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Window', 'Requests', 'Agents', 'Dashboard', 'Manage'])
})

it('shows the parked memory choice alongside chat and re-checks it only after a turn finishes', async () => {
  const previous = useSessionStore.getState()
  setBaseUrl('http://127.0.0.1:45678')
  setAuthToken('fixture-only')
  useSessionStore.setState({ activeSessionId: 's1', sessions: [{
    id: 's1', title: 'Session', messageCount: 2, createdAt: '', modifiedAt: '', projectPath: '/test', workDir: '/test', workDirExists: true,
  }] })
  let pending = true
  const read = vi.spyOn(api, 'get').mockImplementation(async url => (url === selectionPath ? {
    ...owner(false), available: ['insights', 'memory'], pending, authorized: false, authorizedUntil: null,
    selection: { ...owner(false).selection, memory: 'billion-context' },
  } : inspection) as never)
  const grant = vi.spyOn(api, 'post')
  const close = vi.fn()
  const panel = (chatState: 'idle' | 'streaming') =>
    <ContextUsageIndicator onClosePanel={close} sessionId="s1" messageCount={2} chatState={chatState} />
  try {
    const view = render(panel('idle'))
    const awaiting = await screen.findByRole('button', { name: /Billion Context.*Awaiting CLI/ }, { timeout: 5000 })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('context-usage-indicator')).toBeNull()
    expect(screen.getByRole('switch')).not.toBeChecked()
    const reads = () => read.mock.calls.filter(([url]) => url === selectionPath).length
    expect(reads()).toBe(1)
    view.rerender(panel('streaming'))
    expect(reads()).toBe(1)
    pending = false
    view.rerender(panel('idle'))
    const button = await screen.findByRole('button', { name: 'Billion Context' })
    expect(awaiting).not.toBeInTheDocument()
    expect(reads()).toBe(2)
    fireEvent.click(button)
    expect(await screen.findByRole('radio', { name: 'Billion Context', checked: true })).toBeVisible()
    expect(grant).not.toHaveBeenCalled()
    act(() => setAuthToken('new-fixture-only'))
    await waitFor(() => expect(close).toHaveBeenCalled())
    expect(screen.queryByRole('dialog')).toBeNull()
  } finally {
    cleanup()
    useSessionStore.setState(previous)
  }
})

describe('sidebar memory changes alongside an open insights panel', () => {
  function Sidebar({ id }: { id: string }) {
    const memory = useSessionMemoryDialog()
    return <><Button onClick={() => memory.open(id)}>Sidebar memory</Button>{memory.dialog}</>
  }

  function receipt(memory: string, id = 's1', pending = false, insights = true) {
    const base = owner(insights, memory)
    return { ...base, sessionId: id, available: ['insights', 'memory'], pending, authorized: false, authorizedUntil: null,
      moduleRevisions: { ...base.moduleRevisions, memory }, selection: { ...base.selection, memory } }
  }

  beforeEach(() => {
    const previous = useSessionStore.getState()
    setBaseUrl('http://127.0.0.1:45678')
    setAuthToken('fixture-only')
    useSessionStore.setState({ activeSessionId: 's1', sessions: ['s1', 's2'].map(id => ({
      id, title: id, messageCount: 2, createdAt: '', modifiedAt: '', projectPath: '/test', workDir: '/test', workDirExists: true,
    })) })
    return () => {
      cleanup()
      useSessionStore.setState(previous)
    }
  })

  it.each(['confirmed', 'delayed', 'standard'])('rechecks %s memory on return to idle after cancellation', async mode => {
    let finish!: (value: unknown) => void
    const first = receipt(mode === 'standard' ? 'standard' : 'billion-context', 's1', false, false)
    let reads = 0
    vi.spyOn(api, 'get').mockImplementation(async path => {
      if (path !== selectionPath) return inspection as never
      if (++reads > 1) return receipt('standard', 's1', false, false) as never
      if (mode === 'delayed') return new Promise(resolve => { finish = resolve }) as never
      return first as never
    })
    const panel = (chatState: 'idle' | 'streaming') =>
      <ContextUsageIndicator onClosePanel={vi.fn()} sessionId="s1" messageCount={2} chatState={chatState} />
    const view = render(panel('idle'))
    await waitFor(() => expect(reads).toBe(1))
    if (mode === 'confirmed') await screen.findByRole('button', { name: 'Billion Context' })
    view.rerender(panel('streaming'))
    view.rerender(panel('idle'))
    if (mode === 'delayed') await act(async () => finish(first))
    await screen.findByRole('button', { name: 'Standard' })
    expect(reads).toBe(mode === 'standard' ? 1 : 2)
  })

  async function setup(initial: string, id = 's1', insights = true) {
    let current = receipt(initial, 's1', false, insights)
    const get = vi.spyOn(api, 'get').mockImplementation(async path => {
      if (path === selectionPath) return current as never
      if (path === '/api/research/selection/s2') return receipt('standard', 's2') as never
      if (path.startsWith('/api/research/context/s1/state?')) return {
        version: 1, sessionId: 's1', revision: 'history', gap: false, nextAfter: null, events: [], plan: [],
        actions: ['pin'], recent: [{ foldable: true, canPreview: true, excerpt: 'Prior evidence', tools: [],
          ref: { kind: 'session', scopeId: 'scope', sourceId: 's1', unitId: 'unit', revision: 'unit-1',
            start: 0, end: 10, digest: 'a'.repeat(64), version: 1 } }],
      } as never
      return inspection as never
    })
    const post = vi.spyOn(api, 'post').mockImplementation(async () => {
      const authorizedUntil = Date.now() + 300_000
      Object.assign(current, { authorized: true, authorizedUntil, revision: 'after-grant',
        moduleRevisions: { ...current.moduleRevisions, memory: 'grant' } })
      return { version: 1, sessionId: 's1', authorized: true, authorizedUntil, revision: 'grant' } as never
    })
    let finish!: (reply: unknown) => void
    const patch = vi.spyOn(api, 'patch').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    render(<><Sidebar id={id} /><ContextUsageIndicator onClosePanel={vi.fn()} sessionId="s1" messageCount={2} chatState="idle" /></>)
    const badge = await screen.findByRole('button', { name: initial === 'standard' ? 'Standard' : 'Billion Context' }, { timeout: 5000 })
    return {
      badge, post, patch, reads: () => get.mock.calls.filter(([path]) => path === selectionPath).length,
      replace(next: typeof current) { current = next },
      async choose(name: string) {
        fireEvent.click(screen.getByRole('button', { name: 'Sidebar memory' }))
        fireEvent.click(await screen.findByRole('radio', { name }))
        await waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
      },
      async resolve(next: typeof current) {
        if (next.sessionId === 's1') current = next
        await act(async () => finish(next))
      },
    }
  }

  it('shows the confirmed pending choice after an immediate close without issuing a grant', async () => {
    const view = await setup('standard')
    await view.choose('Billion Context')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: /Billion Context/ })).toBeNull()
    await view.resolve(receipt('billion-context', 's1', true))
    expect(await screen.findByRole('button', { name: /Billion Context.*Awaiting CLI/ })).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(view.post).not.toHaveBeenCalled()
  })

  it('waits for the original page to save before showing the memory badge on a new page', async () => {
    const view = await setup('standard')
    await view.choose('Billion Context')
    cleanup()
    const before = view.reads()
    render(<ContextUsageIndicator onClosePanel={vi.fn()} sessionId="s1" messageCount={2} chatState="idle" />)
    await act(() => vi.dynamicImportSettled())
    expect(view.reads()).toBe(before)
    expect(screen.queryByRole('button', { name: 'Standard' })).toBeNull()
    await view.resolve(receipt('billion-context', 's1', true))
    await screen.findByRole('button', { name: /Billion Context.*Awaiting CLI/ })
    expect(view.reads()).toBe(before + 1)
    expect(view.post).not.toHaveBeenCalled()
  })

  it('returns to Standard without turning on insights or waiting for the next user message', async () => {
    const view = await setup('billion-context', 's1', false)
    await view.choose('Standard')
    await view.resolve(receipt('standard', 's1', false, false))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(await screen.findByRole('button', { name: 'Standard' })).toBeVisible()
    expect(screen.getByRole('switch')).not.toBeChecked()
    expect(view.post).not.toHaveBeenCalled()
  })

  it('accepts a fresh dialog read after CLI changes without replaying a write', async () => {
    const view = await setup('billion-context')
    view.replace(receipt('standard'))
    fireEvent.click(view.badge)
    expect(await screen.findByRole('radio', { name: 'Standard', checked: true })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(await screen.findByRole('button', { name: 'Standard' })).toBeVisible()
    expect(view.patch).not.toHaveBeenCalled()
    expect(view.post).not.toHaveBeenCalled()
  })

  it('uses the new revision after a grant without requesting the grant twice', async () => {
    const view = await setup('billion-context')
    fireEvent.click(screen.getByRole('button', { name: 'Sidebar memory' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Allow for next message' }))
    expect(await screen.findByText(/authorized for your next message only/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(await screen.findByRole('switch'))
    expect(view.patch.mock.calls[0]?.[1]).toMatchObject({ module: 'insights', value: false, expectedRevision: 'after-grant' })
    await view.resolve(receipt('billion-context', 's1', false, false))
    expect(view.post).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('hides management while revoking and requires a valid receipt (confirmed %s)', async confirmed => {
    const view = await setup('billion-context')
    fireEvent.click(screen.getByRole('tab', { name: 'Manage' }))
    const evidence = await screen.findByText('Prior evidence')
    await view.choose('Standard')
    expect(evidence).not.toBeInTheDocument()
    await view.resolve(receipt('standard', confirmed ? 's1' : 's2'))
    if (!confirmed) expect(await screen.findByRole('dialog')).toHaveTextContent('Could not confirm')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    if (confirmed) {
      expect(await screen.findByRole('button', { name: 'Standard' })).toBeVisible()
      expect(screen.getByRole('tabpanel')).toHaveTextContent('Management is read-only')
    } else {
      expect(screen.queryByRole('tabpanel')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Standard' })).toBeNull()
    }
    expect(view.post).not.toHaveBeenCalled()
  })

  it('ignores a different session even on the same connection', async () => {
    const view = await setup('standard', 's2')
    await view.choose('Billion Context')
    await view.resolve(receipt('billion-context', 's2'))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(view.badge).toBeVisible()
    expect(view.reads()).toBe(1)
  })

  it('ignores a late receipt after a connection replacement', async () => {
    const view = await setup('standard')
    await view.choose('Billion Context')
    act(() => setAuthToken('replacement-fixture'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const before = view.reads()
    await view.resolve(receipt('billion-context'))
    expect(view.reads()).toBe(before)
    expect(screen.queryByRole('button', { name: /Billion Context/ })).toBeNull()
  })
})

it('uses ordinary inspection first and fetches no research data or changes until the user chooses the control', async () => {
  const get = vi.spyOn(api, 'get').mockImplementation(async url =>
    (url === selectionPath ? owner(false) : inspection) as never)
  const patch = vi.spyOn(api, 'patch').mockResolvedValueOnce(owner(true, 'r2')).mockResolvedValueOnce(owner(false, 'r3'))
  const post = vi.spyOn(api, 'post')
  render(indicator())
  await screen.findByText('23%')
  expect(get.mock.calls.map(call => call[0])).toEqual([summary])
  fireEvent.click(screen.getByTestId('context-usage-indicator'))
  expect(await screen.findByText('Context insights')).toBeVisible()
  expect(get.mock.calls.every(([path]) => path.startsWith('/api/sessions/s1/inspection'))).toBe(true)
  fireEvent.click(screen.getByText('Context insights'))
  const toggle = await screen.findByRole('switch', {}, { timeout: 5000 })
  const research = () => get.mock.calls.map(([url]) => url).filter(url => url.startsWith('/api/research'))
  expect(research()).toEqual([selectionPath])
  expect(toggle).not.toBeChecked()
  expect(toggle).toHaveAccessibleDescription(/Reads local records on demand/)
  expect(screen.queryByRole('tablist')).toBeNull()
  expect(patch).not.toHaveBeenCalled()
  fireEvent.click(toggle)
  expect(await screen.findByText('Window composition')).toBeVisible()
  expect(patch.mock.calls[0]?.slice(0, 2)).toEqual([selectionPath, {
    expectedRevision: 'start', module: 'insights', value: true, requestId: expect.any(String),
  }])
  expect(screen.getByText('77 tokens remaining')).toBeVisible()
  await waitFor(() => expect(screen.getByText('23 Tokens')).toBeVisible())
  expect(screen.queryByTestId('context-breakdown-toggle')).toBeNull()
  const windowTab = screen.getByRole('tab', { name: 'Window', selected: true })
  windowTab.focus()
  fireEvent.keyDown(windowTab, { key: 'ArrowLeft' })
  expect(screen.getByRole('tab', { name: 'Manage', selected: true })).toHaveFocus()
  expect(screen.getByRole('tabpanel', { name: 'Manage' })).toHaveTextContent('Management is read-only')
  expect(screen.queryByRole('button', { name: 'Pin' })).toBeNull()
  expect(research()).toEqual([selectionPath])
  expect(post).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('switch'))
  expect(await screen.findByRole('switch')).not.toBeChecked()
  expect(patch.mock.calls[1]?.[1]).toMatchObject({ expectedRevision: 'r2', value: false, module: 'insights' })
  expect(screen.queryByRole('tablist')).toBeNull()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByTestId('context-usage-indicator')).toHaveFocus()
})

it('uses existing history paging with the exact UUID and leaves no open panel after a jump', async () => {
  const event = {
    key: 'key', offset: 100, kind: 'user', rowId: 'prompt', loc: [[100, 150]], timestamp: null,
    label: null, preview: 'repeated', model: null, requestId: null, attempt: null, usage: null, tools: [],
    before: null, after: null, error: false, truncated: false, trace: null,
  }
  vi.spyOn(api, 'get').mockImplementation(async url => {
    if (url === selectionPath) return owner(true) as never
    if (url.includes('/events?')) return {
      ...owner(true), sourceRevision: 'a'.repeat(64), priceSource: 'local', events: [event], cursor: null, incomplete: false,
    } as never
    if (url.includes('/trajectory/')) return {
      rowId: 'prompt', truncated: false, entries: [{ type: 'user', uuid: 'original', message: { content: 'repeated' } }],
    } as never
    return inspection as never
  })
  render(indicator())
  await open()
  fireEvent.click(await screen.findByRole('tab', { name: 'Requests' }))
  fireEvent.click(await screen.findByText('View original'))
  fireEvent.click(await screen.findByText('Locate in chat'))
  expect(useChatStore.getState().pendingMessageJumps.s1).toMatchObject({ messageId: 'original', snippet: undefined })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('shares fresh session totals with the existing popover and refreshes once on explicit request', async () => {
  let haveUsage = true
  const get = vi.spyOn(api, 'get').mockImplementation(async url =>
    (url === selectionPath ? owner(true) : haveUsage && url.includes('usageOnly') ? { usage: {
      totalInputTokens: 121, totalOutputTokens: 72, totalCacheReadInputTokens: 18, totalCacheCreationInputTokens: 14,
      totalCostUSD: 0.05, models: [], source: 'transcript', hasUnknownModelCost: false,
    } } : inspection) as never)
  const polls = () => get.mock.calls.filter(([path]) => path.includes('usageOnly'))
  render(indicator())
  await screen.findByText('23%')
  await act(async () => { fireEvent.click(screen.getByTestId('context-usage-indicator')) })
  expect(polls()).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Context insights' }))
  expect(await screen.findByText('121', {}, { timeout: 5000 })).toBeVisible()
  const cost = (0.05).toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })
  expect(screen.getByText(cost)).toBeVisible()
  expect(polls()).toHaveLength(1)
  haveUsage = false
  fireEvent.click(screen.getByRole('button', { name: 'Refresh usage' }))
  await waitFor(() => expect(polls()).toHaveLength(2))
  await waitFor(() => expect(screen.queryByText(cost)).toBeNull())
  expect(screen.queryByText('121')).toBeNull()
})

it.each(['summary', 'breakdown', 'usage'])('drops private data if the existing %s inspection rejects access', async part => {
  let denied = false
  const get = vi.spyOn(api, 'get').mockImplementation(async url => {
    if (url === selectionPath) return owner(true) as never
    const endpoint = url.includes('usageOnly') ? 'usage' : url.includes('summaryOnly') ? 'summary' : 'breakdown'
    if (denied && endpoint === part) throw new ApiError(part === 'summary' ? 401 : 403, {})
    return inspection as never
  })
  render(indicator())
  await open()
  await screen.findByText('23 Tokens', {}, { timeout: 5000 })
  const start = get.mock.calls.length
  denied = true
  fireEvent.click(screen.getByRole('button', { name: 'Refresh usage' }))
  await waitFor(() => expect(screen.queryByRole('switch')).toBeNull())
  expect(await screen.findByRole('alert')).toHaveTextContent('Insights are unavailable')
  expect(screen.queryByText('77 tokens remaining')).toBeNull()
  expect(useContextUsageStore.getState().bySession.s1?.context).toBeFalsy()
  if (part === 'summary') {
    expect(get.mock.calls.slice(start).some(([url]) => url === summary.replace('&summaryOnly=1', ''))).toBe(false)
  }
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByTestId('context-usage-indicator')).toBeVisible()
})

it('rechecks authorization on refresh and rereads the meter and composition even without a new message', async () => {
  let used = 23
  const get = vi.spyOn(api, 'get').mockImplementation(async url =>
    (url === selectionPath ? owner(true) : { active: true, context: { ...inspection.context, totalTokens: used } }) as never)
  render(indicator())
  await open()
  expect(await screen.findByText('77 tokens remaining')).toBeVisible()
  used = 41
  const start = get.mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Refresh usage' }))
  expect(await screen.findByText('59 tokens remaining')).toBeVisible()
  const reads = get.mock.calls.slice(start).map(([url]) => url).filter(path => !path.includes('usageOnly'))
  expect(reads).toEqual([selectionPath, summary, summary.replace('&summaryOnly=1', '')])
})

it('clears the open view offline and rechecks the user selection on reconnect without reopening a revoked tab', async () => {
  let enabled = true
  const get = vi.spyOn(api, 'get').mockImplementation(async url =>
    (url === selectionPath ? owner(enabled) : inspection) as never)
  render(indicator())
  await open()
  await screen.findByText('Window composition')
  act(() => { window.dispatchEvent(new Event('offline')) })
  expect(screen.queryByRole('tablist')).toBeNull()
  enabled = false
  const start = get.mock.calls.length
  act(() => { window.dispatchEvent(new Event('online')) })
  expect(await screen.findByRole('switch')).not.toBeChecked()
  expect(get.mock.calls.slice(start).map(([url]) => url)).toEqual([selectionPath])
})

it.each(['old', 'malformed', 'malformed-off', 'newer'])('preserves the standard popover on %s selection service', async mode => {
  const get = vi.spyOn(api, 'get').mockImplementation(async url => {
    if (url !== selectionPath) return inspection as never
    if (mode === 'old') throw new ApiError(404, {})
    return (mode === 'newer' ? { ...owner(true), version: 2 } :
      { ...owner(true), selection: { version: 1, insights: mode !== 'malformed-off', memory: 'broken' } }) as never
  })
  render(indicator())
  await open()
  expect(await screen.findByRole('alert')).toHaveTextContent('Insights are unavailable')
  expect(screen.queryByRole('switch')).toBeNull()
  fireEvent.keyDown(document, { key: 'Escape' })
  await act(async () => { fireEvent.click(screen.getByTestId('context-usage-indicator')) })
  expect(screen.getByTestId('context-usage-popover')).toBeVisible()
  expect(get.mock.calls.filter(([url]) => url.includes('/research/'))).toHaveLength(1)
})

it.each(['session', 'server', 'credential', 'switch'])('cancels private reads and ignores late replies on %s change', async mode => {
  setAuthToken('synthetic-auth')
  let finish!: (data: unknown) => void
  const pending = new Promise(resolve => { finish = resolve })
  const get = vi.spyOn(api, 'get').mockImplementation(async url => {
    if (url.includes('/events?')) return pending as never
    return (url === selectionPath ? owner(true) : inspection) as never
  })
  vi.spyOn(api, 'patch').mockResolvedValue(owner(false, 'next'))
  const view = render(indicator())
  await open()
  fireEvent.click(await screen.findByRole('tab', { name: 'Requests' }))
  await waitFor(() => expect(get.mock.calls.some(([url]) => url.includes('/events?'))).toBe(true))
  const signal = get.mock.calls.find(([url]) => url.includes('/events?'))?.[1]?.signal
  expect(signal?.aborted).toBe(false)
  const before = get.mock.calls.length
  act(() => {
    if (mode === 'server') setBaseUrl('http://127.0.0.1:17658')
    if (mode === 'credential') setAuthToken(null)
    if (mode === 'session') view.rerender(indicator('s2'))
    if (mode === 'switch') fireEvent.click(screen.getByRole('switch'))
  })
  expect(signal?.aborted).toBe(true)
  await act(async () => finish({ ...owner(true), priceSource: 'late private record', events: [], cursor: null, incomplete: false }))
  expect(screen.queryByRole('tablist')).toBeNull()
  if (mode !== 'switch') expect(screen.queryByRole('dialog')).toBeNull()
  if (mode === 'server' || mode === 'credential') {
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(get.mock.calls.slice(before)).toEqual([])
    view.rerender(indicator('s2'))
    await waitFor(() => expect(get.mock.calls[get.mock.calls.length - 1]?.[0]).toBe(summary.replace('s1', 's2')))
  }
})

it.each(['click', 'ref'])('blocks manual %s on a retained usage control after switching servers', async trigger => {
  const get = vi.spyOn(api, 'get').mockResolvedValue(inspection)
  const handle = createRef<ContextUsageIndicatorHandle>()
  const view = render(<ContextUsageIndicator ref={handle} sessionId="s1" messageCount={2} chatState="idle" />)
  await screen.findByText('23%')
  const ring = screen.getByTestId('context-usage-indicator')
  act(() => setBaseUrl('http://127.0.0.1:17658'))
  get.mockClear()
  await act(async () => {
    if (trigger === 'ref') handle.current!.open()
    else fireEvent.click(ring)
  })
  expect(get).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(ring).not.toBeVisible()
  view.unmount()
  render(indicator())
  await screen.findByText('23%')
  expect(get).toHaveBeenCalledTimes(1)
})

it.each(['empty', 'busy', 'forbidden', 'context denied'])('handles an %s ordinary inspection without stale totals or denied polling', async mode => {
  let next = false
  const get = vi.spyOn(api, 'get').mockImplementation(async url => {
    if (url.includes('usageOnly')) {
      if (next && mode === 'empty') return { active: false } as never
      if (next && mode === 'busy') throw new ApiError(503, {})
      if (next && mode === 'forbidden') throw new ApiError(403, {})
      return { usage: { totalInputTokens: 10, totalOutputTokens: 20, totalCacheReadInputTokens: 10,
        totalCacheCreationInputTokens: 0, totalCostUSD: 1, models: [], costDisplay: '$1.00' } } as never
    }
    if (next && mode === 'context denied') throw new ApiError(401, {})
    return inspection as never
  })
  const polls = () => get.mock.calls.filter(([path]) => path.includes('usageOnly')).length
  render(indicator())
  await screen.findByText('23%')
  vi.useFakeTimers()
  try {
    await act(async () => { fireEvent.click(screen.getByTestId('context-usage-indicator')) })
    expect(screen.getByTestId('session-cache-hit')).toBeVisible()
    next = true
    if (mode === 'context denied') {
      await act(async () => { await useContextUsageStore.getState().refresh('s1', {
        messageCount: 2, contentRevision: 0, chatState: 'idle', refreshNonce: 0, runtimeSelectionKey: '',
      }, 'manual', true, false) })
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    if (mode === 'busy') expect(screen.getByTestId('session-cache-hit')).toBeVisible()
    else expect(screen.queryByTestId('session-cache-hit')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
    expect(polls()).toBe(mode === 'context denied' ? 1 : mode === 'forbidden' ? 2 : 5)
    if (mode === 'context denied' || mode === 'forbidden') {
      const ring = screen.getByTestId('context-usage-indicator')
      expect(ring).toHaveAccessibleName('Context usage unavailable')
      next = false
      await act(async () => { fireEvent.click(ring) })
      expect(screen.getByTestId('session-cache-hit')).toBeVisible()
    }
    expect(get.mock.calls.some(([path]) => path.includes('/research/'))).toBe(false)
  } finally { vi.useRealTimers() }
})

it.each(['open', 'manual', 'enable', 'disable'])('drops a late %s selection after disconnect and never replays the user intent', async action => {
  let finish!: (data: unknown) => void
  const late = new Promise(resolve => { finish = resolve })
  let defer = action === 'open'
  let revoked = false
  const get = vi.spyOn(api, 'get').mockImplementation(async url =>
    (url !== selectionPath ? inspection : defer ? late : owner(!revoked && action !== 'enable')) as never)
  const patch = vi.spyOn(api, 'patch').mockImplementation(async () => late as never)
  render(indicator())
  await open()
  if (action !== 'open') {
    const toggle = await screen.findByRole('switch', {}, { timeout: 5000 })
    defer = true
    fireEvent.click(action === 'manual' ? screen.getByRole('button', { name: 'Refresh usage' }) : toggle)
  }
  await waitFor(() => expect(get.mock.calls.some(([path]) => path === selectionPath)).toBe(true))
  await waitFor(() => expect(screen.queryByRole('switch')).toBeNull())
  const count = get.mock.calls.length
  act(() => { window.dispatchEvent(new Event('offline')) })
  await act(async () => { finish(owner(action !== 'disable', 'next')) })
  expect(screen.queryByRole('tablist')).toBeNull()
  expect(screen.getByRole('alert')).toHaveTextContent('Insights are unavailable')
  expect(get.mock.calls).toHaveLength(count)
  defer = false
  revoked = true
  act(() => { window.dispatchEvent(new Event('online')) })
  if (action === 'disable') {
    expect(get.mock.calls).toHaveLength(count)
    expect(screen.queryByRole('tablist')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /retry/i }))
  }
  expect(await screen.findByRole('switch')).not.toBeChecked()
  expect(get.mock.calls.slice(count).map(([url]) => url)).toEqual([selectionPath])
  expect(patch).toHaveBeenCalledTimes(action === 'enable' || action === 'disable' ? 1 : 0)
})

it('retains the model label when the compact composer opens insights outside its sheet', async () => {
  vi.spyOn(api, 'get').mockImplementation(async url => (url === selectionPath ? owner(true) : inspection) as never)
  render(<ContextUsageIndicator sessionId="s1" chatState="idle" messageCount={2} compact />)
  await open()
  await screen.findByText('77 tokens remaining')
  expect(screen.getByRole('dialog')).toHaveTextContent('sample')
})
