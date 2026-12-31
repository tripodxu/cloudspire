import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withResearchGuidance } from '@/lib/researchRequest'
import { view } from '@/pages/research/brainstorm/report.fixture'
import { createDefaultSessionState, useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { UIMessage } from '@/types/chat'
import { clearResearch, submittedStudy, useResearchChannel } from './channel'
import ResearchOverview from './ResearchOverview'
import { studyPath } from './studyPath'
import type { ResearchWorkspace } from './workspace'

const question = 'How stable is the trend?'
const user: UIMessage = {
  id: 'human', timestamp: 1, type: 'user_text', content: question,
  modelContent: withResearchGuidance(question),
}
const item = { id: 'h', question: 'Does the trend survive resampling?', alternative: 'Station moves', test: 'Block bootstrap' }
const call: UIMessage = {
  id: 'plan', type: 'tool_use', toolName: 'ResearchStudy', toolUseId: 't1', timestamp: 2,
  input: { action: 'plan', purpose: 'analysis', objectives: [item] },
}
const result: UIMessage = {
  id: 'receipt', type: 'tool_result', toolUseId: 't1', timestamp: 3, isError: false,
  content: JSON.stringify({ action: 'plan', status: 'planned', objectives: ['h'], private: 'unrelated raw result' }),
}

function messages(rows: UIMessage[]) {
  useChatStore.setState({ sessions: { chat: { ...createDefaultSessionState(), messages: rows } } })
}

const slot = { sessionId: 'chat', enabled: true }
beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
  useResearchChannel.setState({ active: slot })
})
afterEach(() => {
  cleanup()
  clearResearch('chat')
  useChatStore.setState({ sessions: {} })
})

it('presents only a matched research receipt, with competing explanations and a route back to chat', () => {
  const back = vi.fn()
  messages([user, call])
  render(<ResearchOverview sessionId="chat" onBack={back} />)
  expect(screen.queryByText(item.question)).not.toBeInTheDocument()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  act(() => messages([user, call, result]))
  expect(screen.getByText(item.question)).toBeInTheDocument()
  expect(screen.getByText('Unverified')).toBeInTheDocument()
  expect(screen.getByText(item.alternative)).toBeInTheDocument()
  expect(screen.getByText(item.test)).toBeInTheDocument()
  expect(screen.queryByText(/unrelated raw result/)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /back to.*chat|return to.*chat/i }))
  expect(back).toHaveBeenCalledOnce()
})

it('displays only actual material runs and keeps a failed tree save separate from a completed report', () => {
  useResearchChannel.setState({ active: { ...slot, progress: { stage: 'ready', recordError: 'research.brainstorm.changed',
    loaded: { titles: ['Local original'], readable: 1, repositories: ['org/repo'], incomplete: false },
    runs: [{ view }] } } })
  render(<ResearchOverview sessionId="chat" onBack={vi.fn()} />)
  expect(screen.getByText('Local original')).toBeInTheDocument()
  expect(screen.getByText('org/repo')).toBeInTheDocument()
  expect(screen.getByText(view.report!.candidates[0]!.statement)).toBeInTheDocument()
  expect(screen.getByText(view.report!.candidates[0]!.counterexample)).toBeInTheDocument()
  expect(screen.getByText(/could not be confirmed/)).toBeInTheDocument()
})

it('does not accept prose, errors, duplicate IDs, child tools, mismatched objectives, or an earlier user turn', () => {
  expect(studyPath([{ ...user, modelContent: undefined }, call, result])).toBeUndefined()
  expect(studyPath([user, call, result, { ...user, id: 'other', modelContent: undefined }])).toBeUndefined()
  for (const rows of [
    [user, call, { ...result, isError: true }],
    [user, call, { ...result, toolUseId: 'another' }],
    [user, call, { ...result, content: { action: 'plan', status: 'planned', objectives: ['different'] } }],
    [user, { ...call, parentToolUseId: 'delegate' }, result],
    [user, call, { ...result, parentToolUseId: 'delegate' }],
    [user, call, { ...result, content: 'Plan recorded: h' }],
    [user, call, call, result], [user, call, result, result],
  ]) expect(studyPath(rows)?.objectives.length ?? 0).toBe(0)
  expect(studyPath([user, call, { ...result, content: [{ type: 'text', text: result.content }] }])?.objectives).toEqual([item])
})

function activate() {
  const root = { id: 'root', kind: 'question', text: item.question }
  const tree = { id: 'project', revision: 1, nodes: [root], question: item.question }
  const client = {
    createTree: vi.fn(async () => tree),
    tree: vi.fn(async (id: string, input: { text: string }) => ({
      ...tree, id, revision: 2,
      nodes: [root, { id: 'note', parentId: 'root', kind: 'plan', status: 'unverified', text: input.text }],
    })),
  }
  const workspace = {
    ready: Promise.resolve(),
    // The CLI can change provider on the first user message. Its prewarm
    // selection is stale and cannot own the plan for the configured model.
    study: { client: { createTree: vi.fn(async () => { throw Error('expired prewarm selection') }) } },
    connect: vi.fn(async (refresh: boolean) => {
      if (!refresh) throw Error('prewarm selection was reused')
      return { client, selection: { treeVersion: 1 } }
    }),
    close: vi.fn(async () => {}),
  } as unknown as ResearchWorkspace
  useResearchChannel.setState({ active: { ...slot, workspace } })
  return client
}

it('records a plan only for a newly submitted turn, once, as unverified notes without tool payloads', async () => {
  const client = activate()
  messages([user])
  submittedStudy('chat', user, user.id)
  expect(useResearchChannel.getState().active?.agent).toBeUndefined()
  submittedStudy('chat', user)
  messages([user, call, result])
  await waitFor(() => expect(useResearchChannel.getState().active?.index).toEqual({ id: 'project', nodeIds: ['root', 'note'] }))
  messages([user, call, result, { id: 'out', type: 'assistant_text', content: 'Review', timestamp: 4 }])
  expect(client.createTree).toHaveBeenCalledExactlyOnceWith({ requestId: expect.any(String), question: item.question })
  expect(client.tree).toHaveBeenCalledExactlyOnceWith('project', expect.objectContaining({
    action: 'add', expectedRevision: 1, nodeId: 'root', kind: 'plan', text: expect.stringContaining(item.alternative),
  }))
  expect(JSON.stringify(client.tree.mock.calls)).not.toContain('unrelated raw result')
})

it('does not write an old study after switching off while results are in flight', async () => {
  const client = activate()
  messages([user, call])
  submittedStudy('chat', user)
  clearResearch('chat')
  messages([user, call, result])
  await import('./watchStudy')
  expect(client.createTree).not.toHaveBeenCalled()
})
