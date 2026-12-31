import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { WindowBreakdown } from '@/components/chat/insights/WindowBreakdown'
import { useSettingsStore } from '@/stores/settingsStore'

afterEach(cleanup)

it('displays measured window capacity and derives speed and mean first-token latency from timed requests', () => {
  useSettingsStore.setState({ locale: 'en' })
  const context = {
    categories: [], totalTokens: 85, rawMaxTokens: 200, maxTokens: 150, percentage: 43, model: 'm',
    memoryFiles: [], mcpTools: [], agents: [], gridRows: [],
  }
  const usage = {
    totalCostUSD: 0, costDisplay: '', hasUnknownModelCost: true, totalAPIDuration: 2000, totalDuration: 5000,
    totalTtftDuration: 1200, totalTtftCount: 3, totalLinesAdded: 0, totalLinesRemoved: 0,
    totalInputTokens: 10, totalOutputTokens: 60, totalCacheReadInputTokens: 20,
    totalCacheCreationInputTokens: 5, totalWebSearchRequests: 0, models: [],
  }
  const view = render(<WindowBreakdown context={context} usage={usage}>meter</WindowBreakdown>)
  expect(screen.getByRole('img', { name: 'Context window · 85 / 200 tokens' })).toBeVisible()
  expect(screen.getByRole('img', { name: 'Token composition · 95 tokens' })).toBeVisible()
  expect(screen.getByText('400ms')).toBeVisible()
  expect(screen.getByText('30 tok/s')).toBeVisible()
  view.rerender(<WindowBreakdown context={context}>meter</WindowBreakdown>)
  expect(screen.queryByText('TTFT')).toBeNull()
})

it('never labels a restored compaction checkpoint as a reported request or a zero-cost completion', () => {
  useSettingsStore.setState({ locale: 'en' })
  const context = {
    categories: [], totalTokens: 190, maxTokens: 200, rawMaxTokens: 200, percentage: 95, model: 'external',
    apiUsage: { input_tokens: 190, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    gridRows: [], memoryFiles: [], agents: [], mcpTools: [],
  }
  const view = render(<WindowBreakdown context={context}>meter</WindowBreakdown>)
  expect(screen.queryByText('Provider report')).toBeNull()
  expect(screen.queryByText('0')).toBeNull()
  const open = vi.fn()
  view.rerender(<WindowBreakdown live context={context} openRecorded={open}>meter</WindowBreakdown>)
  expect(screen.getByText(/Recorded usage/)).toBeVisible()
  expect(screen.queryByText('Provider report')).toBeNull()
  expect(screen.getByText('0')).toBeVisible()
  expect(screen.getByText('Current process totals')).toBeVisible()
  fireEvent.click(screen.getByText(/main and child agent usage/))
  expect(open).toHaveBeenCalledOnce()
})

it('keeps the full total for paged tool lists and exposes the separate message and agent estimates', () => {
  useSettingsStore.setState({ locale: 'en' })
  const context = {
    categories: [], totalTokens: 300, maxTokens: 500, rawMaxTokens: 500, percentage: 60, model: 'm',
    gridRows: [], memoryFiles: [], mcpTools: [],
    agents: [{ agentType: 'Reviewer', source: 'project', tokens: 11 }],
    systemTools: Array.from({ length: 51 }, (_, i) => ({ name: 'Builtin ' + i, tokens: 2 })),
    messageBreakdown: {
      toolCallTokens: 6, toolResultTokens: 8, attachmentTokens: 9, assistantMessageTokens: 2, userMessageTokens: 1,
      toolCallsByType: [{ name: 'Read result', callTokens: 6, resultTokens: 8 }],
      attachmentsByType: [{ name: 'Reference image', tokens: 9 }],
    },
  }
  render(<WindowBreakdown context={context} detail={context}>meter</WindowBreakdown>)
  expect(screen.getByText('Reviewer · project')).toBeInTheDocument()
  expect(screen.getAllByText('Read result')).toHaveLength(2)
  expect(screen.getByText('Reference image')).toBeInTheDocument()
  expect(screen.getByText('26 Tokens')).toBeInTheDocument()
  expect(screen.queryByText('Builtin 50')).toBeNull()
  fireEvent.click(screen.getByText('102 Tokens').closest('summary')!)
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  expect(screen.getByText('Page 2 of 2')).toBeVisible()
  expect(screen.getByText('Builtin 50')).toBeVisible()
  expect(screen.queryByText('Builtin 0')).toBeNull()
  expect(screen.getByText('102 Tokens')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Previous page' }))
  expect(screen.getByText('Builtin 0')).toBeVisible()
})

it('uses actual window space and public category aggregates, not padded cache zeros or deferred MCP', () => {
  useSettingsStore.setState({ locale: 'en' })
  const context = {
    categories: [{ name: 'System prompt', tokens: 19, color: 'red' }, { name: 'System tools', tokens: 16, color: 'blue' },
      { name: 'Messages', tokens: 3, color: 'green' }, { name: 'Memory files', tokens: 1, color: 'gray' }],
    isAutoCompactEnabled: false, systemPromptSections: [], systemTools: [],
    totalTokens: 40, maxTokens: 80, rawMaxTokens: 100, percentage: 40, model: 'model',
    apiUsage: { input_tokens: 200, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    gridRows: [], memoryFiles: [{ path: 'project notes', type: 'project', tokens: 5 }], agents: [],
    mcpTools: [{ name: 'hidden', serverName: 'remote', tokens: 21, isLoaded: false }],
    skills: { totalSkills: 1, includedSkills: 1, tokens: 2, skillFrontmatter: [{ name: 'notes', source: 'local', tokens: 2 }] },
  }
  render(<WindowBreakdown context={context} detail={context}>meter</WindowBreakdown>)
  expect(screen.getByText('60 tokens remaining')).toBeVisible()
  expect(screen.getByText('19 Tokens')).toBeVisible()
  expect(screen.getByText('System prompt').parentElement?.nextElementSibling?.firstElementChild).toHaveStyle({ width: '19%' })
  expect(screen.getByText('Item estimates total 5 tokens')).toBeInTheDocument()
  expect(screen.getByText('16 Tokens')).toBeVisible()
  expect(screen.getByText('3 Tokens')).toBeVisible()
  expect(screen.getByText('1 Tokens')).toBeInTheDocument()
  expect(screen.getByText('5')).toBeInTheDocument()
  expect(screen.getByText(/Auto-compaction threshold · Not applicable/)).toBeVisible()
  expect(screen.getByText('project notes')).toBeInTheDocument()
  expect(screen.getByText('notes · local')).toBeInTheDocument()
  expect(screen.queryByText(/hidden/)).toBeNull()
  expect(screen.queryByText('0%')).toBeNull()
  expect(screen.queryByText('0')).toBeNull()
})

it('reconciles late detail with the current reading and excludes manual compaction reserves', () => {
  useSettingsStore.setState({ locale: 'en' })
  const context = {
    totalTokens: 5, rawMaxTokens: 50, maxTokens: 50, model: 'm', percentage: 10,
    categories: [{ name: 'Messages', tokens: 5, color: 'gray' }], gridRows: [], agents: [], mcpTools: [], memoryFiles: [],
  }
  const detail = {
    ...context, totalTokens: 42,
    categories: [{ name: 'System prompt', tokens: 10, color: 'gray' },
      { name: 'Messages', tokens: 32, color: 'red' }, { name: 'Compact buffer', tokens: 3, color: 'gray' }],
    messageBreakdown: { userMessageTokens: 15, assistantMessageTokens: 17, toolCallTokens: 0, toolResultTokens: 0,
      attachmentTokens: 0, toolCallsByType: [], attachmentsByType: [] },
  }
  const view = render(<WindowBreakdown context={context} detail={detail}>meter</WindowBreakdown>)
  expect(screen.getByText('5 Tokens')).toBeVisible()
  expect(screen.getByText('System prompt').parentElement?.nextElementSibling?.firstElementChild).toHaveStyle({ width: '10%' })
  expect(screen.queryByText('32 Tokens')).toBeNull()
  expect(screen.getByText('Item estimates total 32 tokens')).toBeInTheDocument()
  expect(detail.categories[1]!.tokens).toBe(32)
  view.rerender(<WindowBreakdown context={{ ...context, totalTokens: 21 }} detail={detail}>meter</WindowBreakdown>)
  expect(screen.getByText('10 Tokens')).toBeVisible()
  expect(screen.getByText('11 Tokens')).toBeVisible()
})
