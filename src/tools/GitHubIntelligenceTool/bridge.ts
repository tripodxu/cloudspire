import { randomUUID } from 'node:crypto'
import { researchIdSchema } from '../../shared/research.js'
import { githubBridgeConfig } from './gate.js'
import type { GitHubToolInput } from './schema.js'

const MAX_BYTES = 128 * 1024

async function readReply(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel()
    throw new Error('Unavailable GitHub result')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_BYTES) {
        await reader.cancel()
        throw new Error('Oversized GitHub result')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid GitHub result')
  return data as Record<string, unknown>
}

export async function callGitHubBridge(
  input: GitHubToolInput, toolUseId: string | undefined, signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const config = githubBridgeConfig()
  if (!config || signal.aborted) throw new Error('GitHub session unavailable')
  const requestId = researchIdSchema.safeParse(toolUseId).data ?? randomUUID()
  let status: number | undefined
  try {
    const options = {
      method: 'POST', redirect: 'error' as const, proxy: false as const,
      headers: {
        Authorization: `Bearer ${config.token}`, 'X-Session-Id': config.sessionId, 'Content-Type': 'application/json',
      },
      body: JSON.stringify({ requestId, input }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    }
    const response = await fetch(`${config.endpoint}/api/research/github/tool`, options)
    status = response.status
    const result = await readReply(response)
    const current = githubBridgeConfig()
    if (signal.aborted || current?.token !== config.token || current.sessionId !== config.sessionId ||
      current.endpoint !== config.endpoint || JSON.stringify(result).includes(config.token)
    ) throw new Error('GitHub session changed')
    return result
  } catch {
    // Never forward URLs, server diagnostics or malformed payloads into a turn.
    const code = status && status >= 400 ? ` (${status})` : ''
    throw new Error(`GitHub request unavailable${code}`)
  }
}
