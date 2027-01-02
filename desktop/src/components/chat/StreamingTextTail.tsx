import { memo } from 'react'
import { useStreamingSlotStore } from '@/stores/streamingSlotStore'
import { AssistantMessage } from './AssistantMessage'

export type StreamingTextTailProps = {
  sessionId: string
  isStreaming: boolean
  railPosition: string
  railClassName: string
  navigationKey: string
}

/**
 * Isolated leaf subscriber for live assistant streaming text.
 * Subscribing to `useStreamingSlotStore` here keeps 20 Hz token deltas from
 * re-rendering `MessageList` and its transcript items.
 */
export const StreamingTextTail = memo(function StreamingTextTail({
  sessionId,
  isStreaming,
  railPosition,
  railClassName,
  navigationKey,
}: StreamingTextTailProps) {
  const streamingText = useStreamingSlotStore(
    (state) => state.bySession[sessionId]?.streamingText ?? '',
  )
  if (!/\S/.test(streamingText)) return null
  return (
    <div
      data-chat-render-item-key={navigationKey}
      data-turn-rail={railPosition}
      className={railClassName}
    >
      <AssistantMessage content={streamingText} isStreaming={isStreaming} />
    </div>
  )
})
