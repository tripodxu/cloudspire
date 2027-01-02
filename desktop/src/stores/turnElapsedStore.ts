import { create } from 'zustand'

type TurnElapsedStore = {
  elapsedBySession: Record<string, number | undefined>
  setElapsed: (sessionId: string, seconds: number) => void
  clearElapsed: (sessionId: string) => void
}

/**
 * Isolated 1 Hz turn-elapsed clock subscribed only by `StreamingIndicator`.
 * Keeping per-second ticks out of `useChatStore.sessions[id]` avoids cloning
 * the session object and re-rendering `ActiveSession`, `MessageList`,
 * `ChatInput`, and `TabBar` every second during long turns.
 */
export const useTurnElapsedStore = create<TurnElapsedStore>((set) => ({
  elapsedBySession: {},
  setElapsed: (sessionId, seconds) => set((state) => (
    state.elapsedBySession[sessionId] === seconds
      ? state
      : { elapsedBySession: { ...state.elapsedBySession, [sessionId]: seconds } }
  )),
  clearElapsed: (sessionId) => set((state) => {
    if (!(sessionId in state.elapsedBySession)) return state
    const { [sessionId]: _removed, ...rest } = state.elapsedBySession
    return { elapsedBySession: rest }
  }),
}))
