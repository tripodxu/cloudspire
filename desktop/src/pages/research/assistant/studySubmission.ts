import { registerResearchInput } from '@/lib/researchRequest'
import { useChatStore } from '@/stores/chatStore'
import type { UIMessage } from '@/types/chat'
import { currentResearchRequest } from '../../../../../src/shared/researchRequest'

type Human = Extract<UIMessage, { type: 'user_text' }>

// Observe locally submitted turns, never an initial/reloaded transcript.
// Queue editing can replace the text. A guided turn can be rejected or
// requeued, so it is eligible only once its exact optimistic row is confirmed.
export function observeStudySubmissions(sessionId: string, signal: AbortSignal, submit: (human: Human) => void) {
  if (signal.aborted) return
  registerResearchInput(sessionId, signal)
  const queued = new Set<string>()
  const stop = useChatStore.subscribe((state, previous) => {
    const before = previous.sessions[sessionId]?.messages
    const rows = state.sessions[sessionId]?.messages
    if (before === rows || !rows) return
    const last = rows.at(-1)
    if (last?.type === 'user_text' && last.id !== before?.at(-1)?.id && !last.pending &&
        !last.teammateFrom && !last.scheduledTask && !last.collaboration && currentResearchRequest(last.modelContent ?? '')) {
      if (last.optimisticQueued) queued.add(last.id)
      else if (last.awaitingReplay) submit(last)
    }
    for (const id of queued) {
      const row = rows.findLast(message => message.id === id)
      if (row?.type === 'user_text' && row.optimisticQueued) continue
      queued.delete(id)
      if (row?.type === 'user_text' && !row.pending && currentResearchRequest(row.modelContent ?? '')) submit(row)
    }
  })
  signal.addEventListener('abort', stop, { once: true })
}
