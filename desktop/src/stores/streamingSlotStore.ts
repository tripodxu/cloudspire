import { create } from 'zustand'

export type StreamingSlot = {
  streamingText: string
  streamingToolInput: string
  streamingResponseChars: number
}

export const EMPTY_STREAMING_SLOT: Readonly<StreamingSlot> = Object.freeze({
  streamingText: '',
  streamingToolInput: '',
  streamingResponseChars: 0,
})

type StreamingSlotStore = {
  bySession: Record<string, StreamingSlot | undefined>
  setStreamingSlot: (sessionId: string, slot: StreamingSlot) => void
  patchStreamingSlot: (sessionId: string, patch: Partial<StreamingSlot>) => void
  clearStreamingSlot: (sessionId: string) => void
  resetStreamingSlotStore: () => void
}

function isEmptyStreamingSlot(slot: StreamingSlot): boolean {
  return (
    slot.streamingText === '' &&
    slot.streamingToolInput === '' &&
    slot.streamingResponseChars === 0
  )
}

/**
 * Isolated 20 Hz streaming-text / tool-input / response-char store subscribed
 * directly by leaf renderers (`StreamingTextTail`) and non-rendering listeners
 * (auto-scroll, conversation find refresh). Keeping steady-state streaming
 * deltas out of `useChatStore` subscriber notifications avoids cloning the
 * `sessions` map and re-rendering `ActiveSession`, `MessageList`, `ChatInput`,
 * and `TabBar` at 20 Hz during long assistant turns.
 */
export const useStreamingSlotStore = create<StreamingSlotStore>((set) => ({
  bySession: {},

  setStreamingSlot: (sessionId, slot) => set((state) => {
    const existing = state.bySession[sessionId]
    if (isEmptyStreamingSlot(slot)) {
      if (!existing) return state
      const { [sessionId]: _removed, ...rest } = state.bySession
      return { bySession: rest }
    }
    if (
      existing &&
      existing.streamingText === slot.streamingText &&
      existing.streamingToolInput === slot.streamingToolInput &&
      existing.streamingResponseChars === slot.streamingResponseChars
    ) {
      return state
    }
    return {
      bySession: {
        ...state.bySession,
        [sessionId]: {
          streamingText: slot.streamingText,
          streamingToolInput: slot.streamingToolInput,
          streamingResponseChars: slot.streamingResponseChars,
        },
      },
    }
  }),

  patchStreamingSlot: (sessionId, patch) => set((state) => {
    const existing = state.bySession[sessionId]
    const next: StreamingSlot = {
      streamingText: patch.streamingText ?? existing?.streamingText ?? '',
      streamingToolInput: patch.streamingToolInput ?? existing?.streamingToolInput ?? '',
      streamingResponseChars: patch.streamingResponseChars ?? existing?.streamingResponseChars ?? 0,
    }
    if (isEmptyStreamingSlot(next)) {
      if (!existing) return state
      const { [sessionId]: _removed, ...rest } = state.bySession
      return { bySession: rest }
    }
    if (
      existing &&
      existing.streamingText === next.streamingText &&
      existing.streamingToolInput === next.streamingToolInput &&
      existing.streamingResponseChars === next.streamingResponseChars
    ) {
      return state
    }
    return {
      bySession: {
        ...state.bySession,
        [sessionId]: next,
      },
    }
  }),

  clearStreamingSlot: (sessionId) => set((state) => {
    if (!(sessionId in state.bySession)) return state
    const { [sessionId]: _removed, ...rest } = state.bySession
    return { bySession: rest }
  }),

  resetStreamingSlotStore: () => set((state) => (
    Object.keys(state.bySession).length === 0 ? state : { bySession: {} }
  )),
}))

export function setStreamingSlot(sessionId: string, slot: StreamingSlot): void {
  useStreamingSlotStore.getState().setStreamingSlot(sessionId, slot)
}

export function patchStreamingSlot(sessionId: string, patch: Partial<StreamingSlot>): void {
  useStreamingSlotStore.getState().patchStreamingSlot(sessionId, patch)
}

export function clearStreamingSlot(sessionId: string): void {
  useStreamingSlotStore.getState().clearStreamingSlot(sessionId)
}

export function resetStreamingSlotStore(): void {
  useStreamingSlotStore.getState().resetStreamingSlotStore()
}
