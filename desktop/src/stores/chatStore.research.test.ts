import { afterEach, expect, it, vi } from 'vitest'
import { wsManager } from '@/api/websocket'
import { withResearchGuidance } from '@/lib/researchRequest'
import { observeStudySubmissions } from '@/pages/research/assistant/studySubmission'
import { studyPath } from '@/pages/research/assistant/studyPath'
import { readResearchIndex, withResearchIndex } from '../../../src/shared/researchRequest'
import { appendReplayedUserMessage, createDefaultSessionState, mapHistoryMessagesToUiMessages, useChatStore } from './chatStore'

const human = '霜冻的预报受什么影响？'
const content = withResearchGuidance(human)
const index = {
  searches: [{ query: 'frost', status: 'ok' as const }],
  papers: [{ source: 'crossref' as const, title: 'Offline test record', doi: '10.5555/frost', matches: [0] }],
  github: { query: 'frost', status: 'empty' as const }, repositories: [],
}
const complete = withResearchIndex(content, index)
const lifetime = new AbortController()
afterEach(() => {
  lifetime.abort()
  useChatStore.setState({ sessions: {} })
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('requests discovery only from the armed chat and acknowledges enriched SDK replay in the original optimistic row', () => {
  vi.useFakeTimers()
  const send = vi.spyOn(wsManager, 'send').mockImplementation(() => {})
  const submit = vi.fn()
  const session = () => ({ ...createDefaultSessionState(), connectionState: 'connected' as const, historyBootstrapDisabled: true })
  const reset = () => useChatStore.setState({ sessions: { active: session(), other: session() } })
  reset()
  observeStudySubmissions('active', lifetime.signal, submit)
  const run = (id: string, text: string) => useChatStore.getState().sendMessage(id, text, undefined, { displayContent: human })
  run('active', content)
  const outgoing = () => send.mock.calls.filter(([, row]) => row.type === 'user_message').at(-1)?.[1]
  expect(outgoing()).toMatchObject({ content, researchDiscovery: true, researchCitations: true })
  const before = useChatStore.getState().sessions.active!.messages
  const id = before.at(-1)?.id
  useChatStore.getState().handleServerMessage('active', { type: 'user_message_replay', content: complete })
  const after = useChatStore.getState().sessions.active!.messages
  expect(after).toHaveLength(1)
  expect(after[0]).toMatchObject({ type: 'user_text', content: human, modelContent: complete, id })
  expect(studyPath(after)).toMatchObject({ id, question: human })
  expect(readResearchIndex(complete)).toEqual(index)
  expect(submit).toHaveBeenCalledOnce()
  const literal = { type: 'user_text' as const, id: 'literal', awaitingReplay: true, content: human, timestamp: 1 }
  expect(appendReplayedUserMessage([literal], complete, 2)).toHaveLength(2)
  expect(appendReplayedUserMessage(after, complete, 3)).toBe(after)
  reset()
  run('other', content)
  expect(outgoing()).not.toHaveProperty('researchDiscovery')
  expect(outgoing()).not.toHaveProperty('researchCitations')
  run('active', 'regular chat')
  expect(outgoing()).not.toHaveProperty('researchDiscovery')
  expect(outgoing()).not.toHaveProperty('researchCitations')
  lifetime.abort()
  reset()
  run('active', content)
  expect(outgoing()).not.toHaveProperty('researchDiscovery')
  expect(outgoing()).not.toHaveProperty('researchCitations')
})

it('restores a previous index without initiating work or copying it to the next question', () => {
  const rows = mapHistoryMessagesToUiMessages([{ id: 'old', type: 'user', content: complete, timestamp: '2024-01-01T00:00:00Z' }])
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ type: 'user_text', content: human, modelContent: complete })
  const next = appendReplayedUserMessage(rows, withResearchGuidance('Does wind matter?'), 4)
  expect(next).toHaveLength(2)
  expect(studyPath(next)?.question).toBe('Does wind matter?')
  expect(next[1]).toMatchObject({ content: 'Does wind matter?', modelContent: withResearchGuidance('Does wind matter?') })
})
