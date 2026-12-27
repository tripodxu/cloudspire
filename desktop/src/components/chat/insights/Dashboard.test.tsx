import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { api, ApiError } from '@/api/client'
import type { InsightStats, Selection, Totals } from '@/api/insights'
import { Dashboard } from '@/components/chat/insights/Dashboard'
import { addDays, localDateKey } from '@/features/tokenUsage/heatmapModel'
import { translate } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'

const owner: Selection = {
  moduleRevisions: { memory: 'mem', insights: 'rev-1', papers: 'off', github: 'off', brainstorm: 'off' },
  version: 1, sessionId: 'local-session', revision: 'global-1', available: ['insights'],
  selection: { version: 1, insights: true, memory: 'standard', papers: false, github: false, brainstorm: false },
}
const totals: Totals = {
  requests: 1, measured: 1, priced: 1, tokens: 12, cacheRead: 8, prompt: 10, cost: 0.01, saved: null,
}

function sample(): InsightStats {
  const today = new Date()
  const all = { requests: 101, measured: 100, priced: 99, tokens: 1200, cacheRead: 800, prompt: 1000, cost: 0.99, saved: 34 }
  const day = { messageCount: 201, toolCallCount: 2, sessionCount: 100 }
  return {
    version: 1, sessionId: owner.sessionId, revision: owner.moduleRevisions.insights, priceSource: 'USD-r1', sampled: 100,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, incomplete: true, periods: [all, all, all],
    days: [
      { ...day, date: localDateKey(addDays(today, -50)), tokensByModel: { 'old-model': 1400 } },
      { ...day, date: localDateKey(addDays(today, -2)), tokensByModel: {} },
      { ...day, date: localDateKey(today), tokensByModel: { current: 1200 } },
    ],
    sessions: Array.from({ length: 100 }, (_, index) => ({
      ...totals, id: 'id-' + index, name: 'Test session ' + index,
      ...(index === 0 ? { requests: 2, saved: 34 } : {}),
      ...(index === 99 ? { cost: null, priced: 0 } : {}),
    })),
    projects: [{ id: 'project', name: 'Test project', ...all }],
    models: [{ id: 'current', name: 'current', ...all, saved: null }],
  }
}

describe('Dashboard', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('queries the local sample once and keeps the 90-day trend independent of 30-day rankings', async () => {
    const data = sample()
    const get = vi.spyOn(api, 'get').mockResolvedValue(data)
    render(<Dashboard owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
    expect(await screen.findByText('Old Model')).toBeInTheDocument()
    const url = new URL(get.mock.calls[0]![0], 'http://localhost')
    expect(url.pathname).toBe('/api/research/insights/stats')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      sessionId: owner.sessionId, revision: owner.moduleRevisions.insights, scope: 'recent', timeZone: data.timeZone,
    })
    expect(screen.getByText('USD-r1')).toBeInTheDocument()
    expect(screen.getAllByText(/80\.0%/).length).toBeGreaterThanOrEqual(3)
    expect(screen.getByText('Test session 9')).toBeInTheDocument()
    expect(screen.queryByText('Test session 10')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Load more/ }))
    expect(screen.getByText('Test session 10')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Projects' }))
    expect(screen.getByText('Test project')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Usage by model' }))
    expect(screen.getByText('100%')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Last 7 days' }))
    expect(screen.queryByText('Old Model')).not.toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Daily tokens by model.*Last 7 days/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Last 90 days' }))
    expect(screen.getByText('Old Model')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Token usage by day' }))
    const cells = screen.getAllByRole('gridcell')
    expect(cells.at(-3)).toHaveAccessibleName(/100 sessions/)
    fireEvent.focus(cells.at(-3)!)
    expect(screen.getByRole('tooltip')).toHaveTextContent(translate('en', 'research.insights.unknown'))
    expect(cells.at(-1)).toHaveAccessibleName(/100 sessions/)
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('fits the first trend to the available history, without extending the sampled range or querying again', async () => {
    const data = sample()
    const get = vi.spyOn(api, 'get').mockResolvedValue({ ...data, days: data.days.slice(1) })
    render(<Dashboard owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
    expect(await screen.findByRole('radio', { name: 'Last 7 days' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('radio', { name: 'Last 30 days' }))
    expect(screen.getByRole('img', { name: /Daily tokens by model.*Last 30 days/ })).toBeVisible()
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('does not claim zero use when every sampled transcript was unavailable', async () => {
    const empty = { requests: 0, measured: 0, priced: 0, tokens: null, prompt: null, cacheRead: null, cost: null, saved: null }
    vi.spyOn(api, 'get').mockResolvedValue({
      ...sample(), sampled: 0, periods: [empty, empty, empty], days: [], sessions: [], projects: [], models: [],
    })
    render(<Dashboard owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
    expect(await screen.findByText(translate('en', 'research.insights.unknown'))).toBeInTheDocument()
    expect(screen.queryByText('No local usage yet')).not.toBeInTheDocument()
  })

  it('surfaces an offline index without a full-history fallback and retries on demand', async () => {
    const refresh = vi.fn()
    const get = vi.spyOn(api, 'get').mockRejectedValue(new ApiError(503, { error: 'INDEX_NOT_READY' }))
    render(<Dashboard owner={owner} refresh={refresh} revoke={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(translate('en', 'research.insights.indexUnavailable'))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('does not render a sample from a different session and aborts a read on close', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ ...sample(), sessionId: 'other' })
      .mockReturnValue(new Promise<never>(() => {}))
    const first = render(<Dashboard owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
    await screen.findByRole('alert')
    expect(screen.queryByText('Test session 1')).not.toBeInTheDocument()
    first.unmount()
    const second = render(<Dashboard owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    const signal = get.mock.calls[1]![1]?.signal
    expect(signal?.aborted).toBe(false)
    second.unmount()
    expect(signal?.aborted).toBe(true)
  })
})
