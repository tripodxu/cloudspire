import { afterEach, expect, it, vi } from 'vitest'
import { withResearchGuidance } from '@/lib/researchRequest'
import { createDefaultSessionState, useChatStore } from '@/stores/chatStore'
import type { UIMessage } from '@/types/chat'
import { observeStudySubmissions } from './studySubmission'

const prompt = (id: string): Extract<UIMessage, { type: 'user_text' }> => ({
  id, timestamp: 1, type: 'user_text', content: id, modelContent: withResearchGuidance(id),
})
function chat(messages: UIMessage[]) {
  useChatStore.setState({ sessions: { chat: { ...createDefaultSessionState(), messages } } })
}
afterEach(() => useChatStore.setState({ sessions: {} }))

it('observes each new sent message and confirmed guide once, skipping queued drafts and received history', () => {
  const lifetime = new AbortController()
  const submit = vi.fn()
  chat([prompt('history')])
  observeStudySubmissions('chat', lifetime.signal, submit)
  const first = { ...prompt('question'), awaitingReplay: true }
  chat([prompt('history'), first])
  useChatStore.getState().queueUserMessage('chat', {
    content: withResearchGuidance('queued'), displayContent: 'queued', attachments: [],
  })
  expect(submit).toHaveBeenCalledExactlyOnceWith(first)
  const guide = { ...prompt('guide'), optimisticQueued: true }
  const rejected = { ...prompt('rejected'), optimisticQueued: true }
  chat([first, guide])
  chat([first, guide, rejected])
  chat([first, guide])
  expect(submit).toHaveBeenCalledOnce()
  chat([prompt('question'), prompt('guide')])
  chat([prompt('question'), prompt('guide'), prompt('old')])
  chat([prompt('guide'), { ...prompt('queued'), awaitingReplay: true }])
  expect(submit.mock.calls.map(([row]) => row.id)).toEqual(['question', 'guide', 'queued'])
  lifetime.abort()
  chat([{ ...prompt('other'), awaitingReplay: true }])
  expect(submit).toHaveBeenCalledTimes(3)
})

it('does not bind ordinary, delegated or scheduled messages', () => {
  const lifetime = new AbortController()
  const submit = vi.fn()
  observeStudySubmissions('chat', lifetime.signal, submit)
  chat([{ ...prompt('ordinary'), modelContent: undefined, awaitingReplay: true }])
  chat([{ ...prompt('teammate'), teammateFrom: 'worker', awaitingReplay: true }])
  chat([{ ...prompt('cross-session'), collaboration: { sourceSessionId: 'foreign' }, awaitingReplay: true }])
  chat([{ ...prompt('unsent'), pending: true, awaitingReplay: true }])
  expect(submit).not.toHaveBeenCalled()
  lifetime.abort()
})
