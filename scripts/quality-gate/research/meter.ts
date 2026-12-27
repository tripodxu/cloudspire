import { createHash } from 'node:crypto'
import type { MockRequest } from '../mock-llm/scriptedModel.js'

export function returnedRead(request: MockRequest | undefined, id: string, expected: string) {
  const message = request?.messages?.at(-1)
  return message?.role === 'user' && Array.isArray(message.content) && message.content.some(block =>
    block.type === 'tool_result' && !block.is_error && block.tool_use_id === id &&
    JSON.stringify(block.content ?? '').includes(expected))
}

export function distribution(samples: number[]) {
  if (!samples.length || !samples.every(n => Number.isFinite(n) && n >= 0)) throw new Error('Invalid sample set')
  const sorted = [...samples].sort((a, b) => a - b)
  return {
    n: sorted.length, p50: sorted[Math.ceil(sorted.length * 0.5) - 1]!,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1]!, max: sorted.at(-1)!,
  }
}

export function compareHot(before: number[], after: number[]) {
  if (before.length !== after.length || before.length < 50) throw new Error('Need 50 or more complete pairs')
  const baseline = distribution(before)
  const candidate = distribution(after)
  const deltaMs = candidate.p95 - baseline.p95
  const limitMs = Math.max(2, baseline.p95 * 0.03)
  return { baseline, candidate, deltaMs, limitMs, passed: deltaMs <= limitMs }
}

type Replacement = readonly [string, string]

function cachePoints(value: unknown, path: string, points: unknown[]) {
  if (typeof value !== 'object' || !value) return
  for (const [name, field] of Object.entries(value)) {
    if (name === 'cache_control') points.push([path, field])
    else cachePoints(field, path + '/' + name, points)
  }
}

/** Only replace fixture paths/identities supplied by this particular harness
 * and the per-request cch nonce. Preserve arrays, tool order and budget fields. */
export function wireSummary(request: object, replacements: Replacement[], capture?: (key: string, text: string) => void) {
  const data = request as Record<string, unknown>
  const points: unknown[] = []
  cachePoints(data, '', points)
  const fields = { ...data, cachePoints: points }
  const result: Record<string, { bytes: number; sha256: string }> = {}
  for (const field of ['model', 'system', 'messages', 'tools', 'tool_choice', 'max_tokens', 'thinking',
    'temperature', 'stream', 'cachePoints']) {
    if (!(field in fields)) continue
    const value = (fields as Record<string, unknown>)[field]
    const normalized = field === 'system' && Array.isArray(value) ? value.map(block =>
      typeof block?.text === 'string' && block.text.startsWith('x-anthropic-billing-header:')
        ? { ...block, text: block.text.replace(/\bcch=[0-9a-f]{5}(?=;)/i, 'cch=00000') } : block) : value
    let text = JSON.stringify(normalized)
    for (const [pattern, tag] of replacements) {
      if (!pattern) throw new Error('Empty fixture identity')
      const variants = new Set([pattern, pattern.replaceAll('\\', '/')])
      for (const entry of variants) {
        const encoded = JSON.stringify(entry).slice(1, -1)
        text = text.replaceAll(encoded, (match, offset) => {
          const next = text[offset + match.length]
          return !next || /[\\/\s"')\]}>,;:]/.test(next) ? tag : match
        })
      }
    }
    capture?.(field, text)
    result[field] = { bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') }
  }
  return result
}
