import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { withResearchGuidance, withResearchIndex } from '../../../../../src/shared/researchRequest'
import { useSettingsStore } from '@/stores/settingsStore'
import { createDefaultSessionState, useChatStore } from '@/stores/chatStore'
import type { UIMessage } from '@/types/chat'
import { clearResearch, submittedStudy, useResearchChannel } from './channel'
import type { LocalDiscovery } from './localDiscovery'
import type { ResearchWorkspace } from './workspace'
import { ResearchPlan } from './ResearchPlan'

const question = '高温过程是否加剧干旱？'
const prompt: UIMessage = {
  type: 'user_text', id: 'first', timestamp: 1, content: question, modelContent: withResearchGuidance(question),
}
const local: LocalDiscovery = {
  papers: { items: [{ id: 'private', title: 'Local station notes' }], incomplete: false, status: 'ok' },
  repositories: { items: [{ id: 'followed', name: 'example/forecast' }], incomplete: false, status: 'ok' },
}
const accepted = withResearchIndex(prompt.modelContent!, {
  searches: [{ query: 'heatwave drought', status: 'ok' }],
  papers: [{ title: 'Test index title', source: 'crossref', doi: '10.5555/drought', matches: [0] }],
  github: { query: 'drought', status: 'ok' }, repositories: [{ name: 'example/drought' }],
})

function prepare() {
  useSettingsStore.setState({ locale: 'zh' })
  const pending = Promise.withResolvers<LocalDiscovery>()
  const discoverLocal = vi.fn(async () => pending.promise)
  const workspace = { discoverLocal, close: vi.fn(async () => {}) } as unknown as ResearchWorkspace
  useResearchChannel.setState({ active: { sessionId: 'chat', enabled: true, workspace } })
  useChatStore.setState({ sessions: { chat: { ...createDefaultSessionState(), messages: [prompt] } } })
  return { discoverLocal, finish: () => pending.resolve(local) }
}
afterEach(() => {
  cleanup()
  clearResearch('chat')
  useChatStore.setState({ sessions: {} })
})

it('runs local source screening once for a plain research question, shows the public receipt and can reuse a candidate', async () => {
  const { discoverLocal, finish } = prepare()
  submittedStudy('chat', prompt)
  submittedStudy('chat', prompt)
  const { rerender } = render(<ResearchPlan sessionId="chat" messages={[{ ...prompt, awaitingReplay: true }]} running />)
  await waitFor(() => expect(discoverLocal).toHaveBeenCalledExactlyOnceWith(question, expect.any(AbortSignal), 'heatwave drought'))
  await act(async () => finish())
  rerender(<ResearchPlan sessionId="chat" messages={[{ ...prompt, modelContent: accepted }]} running />)
  const sources = screen.getByTestId('research-sources')
  expect(sources).toHaveTextContent('本机文献 1')
  expect(sources).toHaveTextContent('关注仓库 1')
  expect(sources).toHaveTextContent('公开仓库 1')
  fireEvent.click(screen.getByRole('button', { name: /候选资料/ }))
  expect(screen.getByText('Local station notes')).toBeVisible()
  expect(screen.getByText('Test index title')).toBeVisible()
  expect(accepted).not.toContain('Local station notes')
  fireEvent.click(screen.getByRole('button', { name: '使用文献' }))
  expect(useChatStore.getState().sessions.chat?.composerPrefill).toMatchObject({ mode: 'append', text: expect.stringContaining('10.5555/drought') })
  fireEvent.click(screen.getByRole('button', { name: '使用仓库' }))
  expect(useChatStore.getState().sessions.chat?.composerPrefill).toMatchObject({ mode: 'append', text: expect.stringContaining('https://github.com/example/drought') })
  expect(useChatStore.getState().sessions.chat?.messages).toHaveLength(1)
  rerender(<ResearchPlan sessionId="chat" messages={[{ ...prompt, id: 'later' }]} running />)
  expect(screen.queryByText('Local station notes')).not.toBeInTheDocument()
})

it('does not publish late private results or screen ordinary chat after a workspace closes', async () => {
  const { discoverLocal, finish } = prepare()
  submittedStudy('chat', { ...prompt, modelContent: undefined })
  expect(discoverLocal).not.toHaveBeenCalled()
  submittedStudy('chat', prompt)
  await waitFor(() => expect(discoverLocal).toHaveBeenCalledOnce())
  clearResearch('chat')
  await act(async () => finish())
  render(<ResearchPlan sessionId="chat" messages={[prompt]} running={false} />)
  expect(screen.queryByTestId('research-sources')).not.toBeInTheDocument()
  expect(useResearchChannel.getState().active).toBeUndefined()
})
