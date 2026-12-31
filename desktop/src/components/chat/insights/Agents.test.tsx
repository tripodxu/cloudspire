import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { api, ApiError } from '@/api/client'
import type { AgentNode, AgentPage, Selection } from '@/api/insights'
import { Agents } from '@/components/chat/insights/Agents'
import { translate } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'

const owner: Selection = {
  moduleRevisions: { memory: 'mem', insights: 'rev-1', papers: 'off', github: 'off', brainstorm: 'off' },
  version: 1, sessionId: 'local-session', revision: 'global-1', available: ['insights'],
  selection: { version: 1, insights: true, memory: 'standard', papers: false, github: false, brainstorm: false },
}
function node(id: string, props: Partial<AgentNode> = {}): AgentNode {
  return {
    id, name: null, owner: null, toolId: null, state: 'unknown', tools: 0,
    inputBytes: null, resultBytes: null, durationMs: null, toolBytes: null,
    totals: {
      requests: 1, measured: 0, priced: 0, tokens: null, cacheRead: null, prompt: null, saved: null, cost: null,
    },
    ...props,
  }
}
const tree: AgentPage = {
  version: 1, sessionId: owner.sessionId, revision: owner.moduleRevisions.insights, priceSource: 'USD-r1', incomplete: true,
  agents: [
    node('main', { tools: 1, toolBytes: 29 }),
    node('leaf', { owner: 'reader', toolId: 'call-2', state: 'pending' }),
    node('reader', {
      owner: 'main', toolId: 'call-1', inputBytes: 13, resultBytes: 16, durationMs: 157, state: 'failed',
      totals: { requests: 1, measured: 1, priced: 1, tokens: 45, cacheRead: 25, prompt: 40, cost: 0.02, saved: 13 },
    }),
    node('orphan', { owner: 'main' }),
    node('cycle-1', { owner: 'cycle-2', toolId: 'x' }),
    node('cycle-2', { owner: 'cycle-1', toolId: 'y' }),
  ],
}

describe('Agents', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('keeps explicit links and measured handoff sizes while separating missing and cyclic parents', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(tree)
    render(<Agents owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
    const root = await screen.findByRole('list', { name: 'main' })
    expect(screen.getByText('1/6 requests measured')).toBeVisible()
    expect(screen.getByText('USD-r1')).not.toBeVisible()
    fireEvent.click(screen.getByText('Pricing source'))
    expect(screen.getByText('USD-r1')).toBeVisible()
    const usage = screen.getByRole('img', { name: 'Measured token distribution · 45 tokens' })
    expect(usage.children).toHaveLength(1)
    expect(usage.firstElementChild).toHaveAttribute('title', 'reader · 45 Tokens')
    expect(within(root).getByText('reader')).toBeInTheDocument()
    expect(within(root).getByText('Failed')).toBeInTheDocument()
    expect(within(root).getByText(/13 B.*16 B.*157ms/)).toBeInTheDocument()
    expect(within(root).getByText('45 Tokens')).toBeInTheDocument()
    const reader = within(root).getByRole('list', { name: 'reader' })
    expect(within(reader).getByText('leaf')).toBeInTheDocument()
    expect(within(reader).getByText('Pending')).toBeInTheDocument()
    expect(within(reader).getByText(/0 tool calls · Not applicable/)).toBeInTheDocument()
    expect(within(root).queryByText('orphan')).not.toBeInTheDocument()
    expect(screen.getAllByText(translate('en', 'research.insights.agentDetached'))).toHaveLength(3)
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('drills into just the chosen transcript, cancels it on back and returns focus to the trigger', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce(tree).mockReturnValue(new Promise<never>(() => {}))
    render(<Agents owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
    const name = translate('en', 'research.insights.agentRequests', { name: 'leaf' })
    const trigger = await screen.findByRole('button', { name })
    fireEvent.click(trigger)
    const back = screen.getByRole('button', { name: translate('en', 'research.insights.agentTree') })
    expect(back).toHaveFocus()
    expect(get).toHaveBeenCalledTimes(2)
    const [path, options] = get.mock.calls[1]!
    const url = new URL(path, 'http://localhost')
    expect(url.pathname).toBe('/api/research/insights/local-session/events')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      agentId: 'leaf', revision: owner.moduleRevisions.insights, view: 'timeline',
    })
    fireEvent.click(back)
    expect(options?.signal?.aborted).toBe(true)
    expect(trigger).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: /Main session/ }))
    expect(get.mock.calls[2]![0]).not.toContain('agentId=')
  })

  it('uses actual dated messages for activity and opens only the selected agent on demand', async () => {
    const counts = Array<number>(48).fill(0)
    counts[15] = 2
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce({
      ...tree, activityRange: { start: 1000, end: 49000 },
      agents: [node('reader', { activity: { counts, undated: 3 } })],
    }).mockReturnValue(new Promise<never>(() => {}))
    render(<Agents owner={owner} refresh={vi.fn()} revoke={vi.fn()} />)
    const row = await screen.findByRole('button', { name: 'reader · 2 timed messages · View requests' })
    expect(screen.getByText(/3 messages have no timestamp/)).toBeVisible()
    expect(get).toHaveBeenCalledTimes(1)
    fireEvent.click(row)
    expect(get.mock.calls[1]?.[0]).toContain('agentId=reader')
  })

  it('revokes on authorization loss without a follow-up transcript query', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValue(new ApiError(403, null))
    const revoke = vi.fn()
    render(<Agents owner={owner} refresh={vi.fn()} revoke={revoke} />)
    await waitFor(() => expect(revoke).toHaveBeenCalledTimes(1))
    expect(get).toHaveBeenCalledTimes(1)
  })
})
