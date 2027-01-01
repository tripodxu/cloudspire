import { getPaperBridge } from './gate.js'
import { PAPER_TOOL_RESULT_BYTES, type PaperToolInput, type PaperToolRequest } from './input.js'

/** Bound the actual bytes even when there is no Content-Length header. */
async function readPayload(response: Response, action: PaperToolRequest['action']): Promise<Record<string, unknown>> {
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {})
    const hint = action === 'note' && response.status === 400
      ? '. Check citation details and quoted text against each linked edition, or omit unverified citations.'
      : ''
    throw new Error('ResearchLibrary failed (' + response.status + ')' + hint)
  }
  const chunks = []
  let total = 0
  for await (const chunk of response.body) {
    total += chunk.byteLength
    if (total > PAPER_TOOL_RESULT_BYTES) throw new Error('Narrow the paper selection or request fewer results')
    chunks.push(chunk)
  }
  let value: unknown
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('Invalid ResearchLibrary response')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid ResearchLibrary response')
  }
  return value as Record<string, unknown>
}

/** Hold one grant for the whole operation, including multi-reference audits. */
export function createPaperClient(signal: AbortSignal, action: PaperToolInput['action']) {
  const bridge = getPaperBridge()
  if (!bridge) throw new Error('ResearchLibrary is unavailable')
  const networkBudget = () => AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  // Keep one budget across a whole audit. A crop has two distinct transfers
  // separated by human review, which can outlast the completed lookup.
  const deadline = action === 'inspectFigure' ? signal : networkBudget()
  const check = () => {
    deadline.throwIfAborted()
    const current = getPaperBridge()
    if (!current || current.grant !== bridge.grant || current.token !== bridge.token ||
      current.endpoint !== bridge.endpoint || current.sessionId !== bridge.sessionId) {
      throw new Error('ResearchLibrary selection changed')
    }
  }
  const request = async (input: PaperToolRequest) => {
    check()
    const options = {
      method: 'POST',
      redirect: 'error' as const,
      proxy: false as const,
      headers: {
        Authorization: 'Bearer ' + bridge.token,
        'X-Session-Id': bridge.sessionId,
        'X-Paper-Grant': bridge.grant,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
      signal: action === 'inspectFigure' ? networkBudget() : deadline,
    }
    const response = await fetch(bridge.endpoint + '/api/research/papers/tool', options)
    const data = await readPayload(response, input.action)
    options.signal.throwIfAborted()
    check()
    return data
  }
  return { check, request }
}
