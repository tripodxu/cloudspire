// Private replay measurements. The SDK emits execution time (excluding queue
// and model streaming) and a creation timestamp on a single tool_result.
// stdout is buffered until exit, so the time we parse the line is irrelevant.
type Call = {
  tool: string
  action?: string
  failed?: boolean
  status?: string
  scope?: string
  sourceHash?: string
  statistics?: Record<string, unknown>
}
type Result = {
  parent_tool_use_id?: unknown
  isReplay?: unknown
  isSynthetic?: unknown
  timestamp?: unknown
  durationMs?: unknown
  message: { content: unknown[] }
}
type Measurement = { call: number; finishedMs?: number; durationMs?: number }
type Timing = { calculations: Measurement[]; computeMs?: number }
type Receipt = {
  calls: Call[]
  elapsedMs: number
  status: string
  timing?: Timing
}

function milliseconds(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= limit
}

export function isStudyCalculation(call: Call) {
  return call.tool === 'mcp__study__summarize' ||
    (call.tool === 'ResearchStudy' && (call.action === 'analyze' || call.action === 'series'))
}

export function createStudyTiming(started: number) {
  const results = new WeakMap<Call, { finishedMs: number; durationMs: unknown }>()
  function finish(call: Call, frame: Result) {
    if (!isStudyCalculation(call) || frame.parent_tool_use_id !== null || frame.isReplay || frame.isSynthetic ||
        frame.message.content.length !== 1) return
    const { timestamp, durationMs } = frame
    const at = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN
    const finishedMs = Number.isFinite(at) && new Date(at).toISOString() === timestamp ? at - started : NaN
    results.set(call, { finishedMs, durationMs })
  }

  function report(calls: Call[], elapsedMs: number, completed: boolean): Timing {
    const calculations: Measurement[] = []
    let measured = completed
    let total = 0
    for (const [index, call] of calls.entries()) {
      if (!isStudyCalculation(call)) continue
      const item: Measurement = { call: index + 1 }
      calculations.push(item)
      const result = results.get(call)
      if (!result || call.failed === undefined) {
        measured = false
        continue
      }
      const { finishedMs, durationMs } = result
      if (milliseconds(finishedMs, elapsedMs)) item.finishedMs = finishedMs
      // Count failed and revised attempts too. Parallel durations can overlap.
      if (milliseconds(durationMs, item.finishedMs ?? elapsedMs)) {
        item.durationMs = durationMs
        total += durationMs
      } else {
        measured = false
        // A missing legacy duration is independent. Two clocks that
        // contradict one another cannot establish either time.
        if (durationMs !== undefined) delete item.finishedMs
      }
    }
    return { calculations, ...(measured && { computeMs: total }) }
  }
  return { finish, report }
}

function reviewable(call: Call) {
  if (!isStudyCalculation(call) || call.failed !== false) return false
  // The isolated summarize tool rejects an empty common sample.
  if (call.tool === 'mcp__study__summarize') return true
  const { rows, valid } = call.statistics ?? {}
  return call.status === 'computed' && !call.scope && !!call.sourceHash &&
    typeof rows === 'number' && typeof valid === 'number' && Number.isSafeInteger(rows) &&
    Number.isSafeInteger(valid) && rows >= valid && valid > 0
}

// Supply one-based summary.calls ordinals only after checking each result
// against the frozen task and its source. A computed status alone is never
// a verdict. Omit unknown times, including pre-instrumentation records.
export function reviewedStudyTiming(summary: Receipt, verified: readonly number[] = []): {
  firstValidMs?: number
  computeMs?: number
} {
  const { status, calls, elapsedMs, timing } = summary
  if (!timing || status !== 'completed') return {}
  const { calculations, computeMs } = timing
  const cost = computeMs === undefined ? {} : { computeMs }
  if (!verified.length) return cost
  let firstValidMs = Infinity
  for (const index of verified) {
    const call = calls[index - 1]
    const row = calculations.find(item => item.call === index)
    if (!Number.isSafeInteger(index) || !call || !reviewable(call) || !row) {
      throw Error('Expected a reviewed calculation receipt')
    }
    firstValidMs = milliseconds(row.finishedMs, elapsedMs) ? Math.min(firstValidMs, row.finishedMs) : NaN
  }
  return Number.isFinite(firstValidMs) ? { ...cost, firstValidMs } : cost
}
