export type StreamWatchdogAbortReason =
  | 'idle'
  | 'max_duration'
  | 'tool_input_duration'
export type StreamWatchdogErrorCode =
  | 'STREAM_IDLE_TIMEOUT'
  | 'STREAM_MAX_DURATION'
  | 'STREAM_TOOL_INPUT_DURATION'
export type StreamWatchdogPhase =
  | 'before_first_event'
  | 'before_content'
  | 'mid_stream'

export type StreamWatchdogSnapshot = {
  phase: StreamWatchdogPhase
  eventCount: number
  contentDeltaCount: number
  textDeltaCount: number
  thinkingDeltaCount: number
  toolInputDeltaCount: number
  lastEventType?: string
  lastDeltaType?: string
  lastBlockType?: string
  messageStopReceived: boolean
  toolUseStarted: boolean
  localToolUseStarted: boolean
  localToolUseCompleted: boolean
  serverToolUseStarted: boolean
}

type StreamEventLike = {
  type?: unknown
  index?: unknown
  content_block?: unknown
  delta?: unknown
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object'
    ? value as Record<string, unknown>
    : null
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function readIndex(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined
}

function hasNonEmptyStringField(
  value: Record<string, unknown>,
  field: string,
): boolean {
  const text = value[field]
  return typeof text === 'string' && text.length > 0
}

function isContentDelta(delta: Record<string, unknown>): boolean {
  switch (delta.type) {
    case 'text_delta':
      return hasNonEmptyStringField(delta, 'text')
    case 'thinking_delta':
      return hasNonEmptyStringField(delta, 'thinking')
    case 'input_json_delta':
      return hasNonEmptyStringField(delta, 'partial_json')
    case 'connector_text_delta':
      return hasNonEmptyStringField(delta, 'connector_text')
    default:
      return false
  }
}

function countContentDeltaInPlace(
  snapshot: StreamWatchdogSnapshot,
  deltaType: string | undefined,
): void {
  switch (deltaType) {
    case 'text_delta':
    case 'connector_text_delta':
      snapshot.contentDeltaCount += 1
      snapshot.textDeltaCount += 1
      return
    case 'thinking_delta':
      snapshot.contentDeltaCount += 1
      snapshot.thinkingDeltaCount += 1
      return
    case 'input_json_delta':
      snapshot.contentDeltaCount += 1
      snapshot.toolInputDeltaCount += 1
      return
    default:
      return
  }
}

function formatSeconds(ms: number): string {
  return `${Math.round(ms / 1000)}s`
}

function formatDetails(snapshot: StreamWatchdogSnapshot): string {
  const lastEvent = snapshot.lastDeltaType ?? snapshot.lastEventType ?? 'none'
  const parts = [
    `last event: ${lastEvent}`,
    `events: ${snapshot.eventCount}`,
    `content deltas: ${snapshot.contentDeltaCount}`,
  ]
  if (snapshot.lastBlockType) {
    parts.push(`last block: ${snapshot.lastBlockType}`)
  }
  return parts.join(', ')
}

function buildMessage(
  reason: StreamWatchdogAbortReason,
  timeoutMs: number,
  snapshot: StreamWatchdogSnapshot,
): string {
  const seconds = formatSeconds(timeoutMs)
  if (reason === 'max_duration') {
    return `Stream max duration exceeded - no completion received after ${seconds} (${formatDetails(snapshot)})`
  }
  if (reason === 'tool_input_duration') {
    return `Tool input generation exceeded ${seconds} - aborting incomplete tool call (${formatDetails(snapshot)})`
  }

  switch (snapshot.phase) {
    case 'before_first_event':
      return `Stream idle timeout - no stream events received for ${seconds}`
    case 'before_content':
      return `Stream idle timeout - stream started but no content was received for ${seconds} (${formatDetails(snapshot)})`
    case 'mid_stream':
      return `Provider stream stalled after partial response - no new chunks for ${seconds} (${formatDetails(snapshot)})`
  }
}

export class StreamWatchdogTimeoutError extends Error {
  readonly code: StreamWatchdogErrorCode
  readonly phase: StreamWatchdogPhase

  constructor(
    readonly reason: StreamWatchdogAbortReason,
    readonly timeoutMs: number,
    readonly streamSnapshot: StreamWatchdogSnapshot,
    readonly stalledToolInputProgressed = false,
  ) {
    super(buildMessage(reason, timeoutMs, streamSnapshot))
    this.name = 'StreamWatchdogTimeoutError'
    this.code = reason === 'max_duration'
      ? 'STREAM_MAX_DURATION'
      : reason === 'tool_input_duration'
        ? 'STREAM_TOOL_INPUT_DURATION'
        : 'STREAM_IDLE_TIMEOUT'
    this.phase = streamSnapshot.phase
  }

  /**
   * Default watchdog recovery re-sends idle stalls. Provider-specific
   * policies may opt into tool-input recovery inside the commit boundary.
   * A completed local tool_use does not block it — the commit buffer holds
   * that block until the response completes, so the tool has not run.
   */
  safeToRetryStream(): boolean {
    return (
      this.reason === 'idle' &&
      !this.streamSnapshot.serverToolUseStarted
    )
  }

  toDiagnosticData(): Record<string, unknown> {
    return {
      reason: this.reason,
      code: this.code,
      phase: this.phase,
      timeoutMs: this.timeoutMs,
      safeToRetry: this.safeToRetryStream(),
      ...this.streamSnapshot,
    }
  }
}

class StreamWatchdogState {
  private snapshotValue: StreamWatchdogSnapshot = {
    phase: 'before_first_event',
    eventCount: 0,
    contentDeltaCount: 0,
    textDeltaCount: 0,
    thinkingDeltaCount: 0,
    toolInputDeltaCount: 0,
    messageStopReceived: false,
    toolUseStarted: false,
    localToolUseStarted: false,
    localToolUseCompleted: false,
    serverToolUseStarted: false,
  }

  private readonly blockTypesByIndex = new Map<number, string>()

  recordEvent(event: unknown): boolean {
    const snap = this.snapshotValue
    const beforeContentDeltaCount = snap.contentDeltaCount
    const rawEvent = asObject(event) as StreamEventLike | null
    const type = readString(rawEvent?.type)
    if (!type) {
      return false
    }

    snap.eventCount += 1
    snap.lastEventType = type

    if (type === 'message_stop') {
      snap.messageStopReceived = true
    }

    if (type === 'content_block_start') {
      const block = asObject(rawEvent?.content_block)
      const blockType = readString(block?.type)
      const index = readIndex(rawEvent?.index)
      if (blockType) {
        snap.lastBlockType = blockType
        if (blockType === 'tool_use') {
          snap.toolUseStarted = true
          snap.localToolUseStarted = true
        } else if (blockType === 'server_tool_use') {
          snap.toolUseStarted = true
          snap.serverToolUseStarted = true
        }
        if (index !== undefined) {
          this.blockTypesByIndex.set(index, blockType)
        }
      }
    }

    if (type === 'content_block_stop') {
      const index = readIndex(rawEvent?.index)
      const blockType = index === undefined
        ? undefined
        : this.blockTypesByIndex.get(index)
      if (blockType === 'tool_use') {
        snap.localToolUseCompleted = true
        snap.lastBlockType = blockType
      }
      if (index !== undefined) {
        this.blockTypesByIndex.delete(index)
      }
    }

    if (type === 'content_block_delta') {
      const delta = asObject(rawEvent?.delta)
      const deltaType = readString(delta?.type)
      const index = readIndex(rawEvent?.index)
      const blockType = index === undefined
        ? undefined
        : this.blockTypesByIndex.get(index)
      if (deltaType) {
        snap.lastDeltaType = deltaType
      }
      if (blockType) {
        snap.lastBlockType = blockType
      }
      if (delta && isContentDelta(delta)) {
        countContentDeltaInPlace(snap, deltaType)
      }
    }

    snap.phase = snap.contentDeltaCount > 0 ? 'mid_stream' : 'before_content'

    return beforeContentDeltaCount === 0 && snap.contentDeltaCount > 0
  }

  hasContentDelta(): boolean {
    return this.snapshotValue.contentDeltaCount > 0
  }

  snapshot(): StreamWatchdogSnapshot {
    return { ...this.snapshotValue }
  }

  createTimeoutError(
    reason: StreamWatchdogAbortReason,
    timeoutMs: number,
    stalledToolInputProgressed?: boolean,
  ): StreamWatchdogTimeoutError {
    return new StreamWatchdogTimeoutError(reason, timeoutMs, this.snapshot(), stalledToolInputProgressed)
  }
}

export function createStreamWatchdogState(): StreamWatchdogState {
  return new StreamWatchdogState()
}
