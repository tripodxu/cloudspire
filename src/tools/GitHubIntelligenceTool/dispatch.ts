import type { ClientOptions } from '@anthropic-ai/sdk'
import { OUTPUT_BUDGET_SOURCE_HEADER } from '../../services/api/outputBudget.js'
import { githubBridgeConfig } from './gate.js'

type Transport = NonNullable<ClientOptions['fetch']>

function unbounded(): never {
  throw new Error('Missing or invalid model output limit')
}

// Account for the wire request after conversion. A local default, an opaque
// encoding, or an endpoint which omits its output cap cannot prove a bound.
export function modelEstimate(body: unknown): { inputBytes: number; maxOutput: number } {
  let text: string
  let inputBytes: number
  try {
    if (typeof body === 'string') {
      text = body
      inputBytes = Buffer.byteLength(text)
    } else if (body instanceof Uint8Array) {
      text = new TextDecoder('utf-8', { fatal: true }).decode(body)
      inputBytes = body.byteLength
    } else return unbounded()
    const data = JSON.parse(text)
    const caps = [
      data.max_tokens, data.max_completion_tokens, data.max_output_tokens,
      data.generationConfig?.maxOutputTokens, data.inferenceConfig?.maxTokens,
    ].filter(cap => cap !== undefined)
    if (caps.length !== 1 || !Number.isSafeInteger(caps[0]) || caps[0] <= 0 ||
      (data.n !== undefined && data.n !== 1) || (data.best_of !== undefined && data.best_of !== 1) ||
      (data.generationConfig?.candidateCount !== undefined && data.generationConfig.candidateCount !== 1)
    ) return unbounded()
    return { inputBytes, maxOutput: caps[0] }
  } catch {
    // Parser messages can quote private excerpts.
    return unbounded()
  }
}

function denied() {
  return Response.json(
    { type: 'error', error: { type: 'permission_error', message: 'GitHub review unavailable' } },
    { status: 403, headers: { 'x-should-retry': 'false' } },
  )
}

// Keep private upstream error echoes out of SDK errors and diagnostic logs.
async function sanitized(response: Response): Promise<Response> {
  if (response.ok) return response
  await response.body?.cancel().catch(() => {})
  if (response.status === 403) return denied()
  const headers = new Headers()
  const delay = response.headers.get('retry-after')
  if (delay && /^\d+$/.test(delay)) headers.set('retry-after', delay)
  if (response.headers.get('x-should-retry') === 'false') headers.set('x-should-retry', 'false')
  return Response.json(
    { type: 'error', error: { type: 'api_error', message: 'Review provider request failed' } },
    { status: response.status, headers },
  )
}

export function buildGitHubDispatch(inner: Transport): Transport {
  return async (input, init) => {
    const config = githubBridgeConfig()
    const request = input instanceof Request ? input : undefined
    const signal = init?.signal ?? request?.signal
    signal?.throwIfAborted()
    if (!config || (init?.method ?? request?.method) !== 'POST') return denied()
    const url = new URL(request?.url ?? String(input))
    const headers = new Headers(init?.headers ?? request?.headers)
    headers.delete('x-session-id')
    for (const key of [...headers.keys()]) if (key.startsWith('x-cloudspire-trace-')) headers.delete(key)
    const credentials = {
      Authorization: `Bearer ${config.token}`, 'X-Session-Id': config.sessionId, 'Content-Type': 'application/json',
    }
    try {
      if (process.env.ANTHROPIC_API_KEY === 'proxy-managed') {
        // The proxy admits each transformed send, including its own retries.
        // Never send the SDK credential to a provider or a configured proxy.
        if (process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST !== '1' || url.origin !== config.endpoint ||
          url.username || url.password || !/^\/proxy\/providers\/[^/]+\/v1\/messages$/.test(url.pathname) ||
          url.origin + url.pathname !== process.env.ANTHROPIC_BASE_URL + '/v1/messages'
        ) return denied()
        headers.delete('x-api-key')
        headers.delete('x-claude-code-session-id')
        headers.delete(OUTPUT_BUDGET_SOURCE_HEADER)
        for (const [key, value] of Object.entries(credentials)) headers.set(key, value)
        const options = { ...init, headers, proxy: false as const, redirect: 'error' as const, signal }
        return await sanitized(await fetch(input, options))
      }
      if (url.origin === config.endpoint) return denied()
      const timeout = AbortSignal.timeout(60_000)
      const options = {
        method: 'POST', headers: credentials, proxy: false as const, redirect: 'error' as const,
        body: JSON.stringify(modelEstimate(init?.body)), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }
      const admission = await fetch(config.endpoint + '/api/research/github/admit', options)
      if (admission.status !== 204) {
        await admission.body?.cancel()
        return denied()
      }
      const current = githubBridgeConfig()
      if (current?.token !== config.token || current.sessionId !== config.sessionId || current.endpoint !== config.endpoint ||
        options.signal.aborted
      ) return denied()
    } catch {
      signal?.throwIfAborted()
      return denied()
    }
    try {
      return await sanitized(await inner(input, { ...init, headers, redirect: 'error', signal }))
    } catch {
      signal?.throwIfAborted()
      throw new Error('Review provider request failed')
    }
  }
}
