import type { MockReply, MockRequest } from '../mock-llm/scriptedModel'
import type { CliProbe } from './cliProbe'
import { compareHot, distribution } from './meter'

export const modes = ['ordinary', 'temporary', 'bare', 'tool', 'retry'] as const
export type Mode = typeof modes[number] | 'fallback'
export type Phase = 'main' | 'retry' | 'tool' | 'title' | 'compact' | 'auxiliary'
export type Wire = MockRequest & { stream?: boolean; metadata?: { user_id?: string } }
export type Sample = {
  n: number
  phase: 'cold' | 'warmup' | 'measured'
  firstRequestMs: number
  firstTextMs: number
  firstTextFrame: 'delta' | 'assistant'
  elapsedMs: number
  firstEnvelopeMs: number
  launchToSendMs: number
  probe: CliProbe
  configCalls: number
  configSyncMs: number
  requests: ReturnType<typeof capture>[]
}

export function hash(value: string) {
  return new Bun.CryptoHasher('sha256').update(value).digest('hex')
}

function markers(value: unknown, path = '$', out: unknown[] = []) {
  if (!value || typeof value !== 'object') return out
  for (const [key, child] of Object.entries(value)) {
    if (key === 'cache_control') out.push({ path: path + '.' + key, value: child })
    else if (child && typeof child === 'object') markers(child, path + '.' + key, out)
  }
  return out
}

// Preserve order, all tool schemas, message IDs and user text. The two homes
// have exactly the same length. Only replace their distinct final character,
// the mock device id and the five-hex billing checksum in its own header.
function canonical(body: Wire, home: string) {
  const fields = { ...body }
  const user = body.metadata?.user_id
  if (user) {
    const identity = JSON.parse(user)
    if (typeof identity.device_id === 'string') {
      identity.device_id = '0'.repeat(identity.device_id.length)
      fields.metadata = { ...body.metadata, user_id: JSON.stringify(identity) }
    }
  }
  if (Array.isArray(body.system)) {
    fields.system = body.system.map(block => block.text?.startsWith('x-anthropic-billing-header:')
      ? { ...block, text: block.text.replace(/\bcch=[0-9a-f]{5}(?=;)/, 'cch=00000') } : block)
  }
  let json = JSON.stringify(fields)
  for (const dir of new Set([home, home.replaceAll('\\', '/')])) {
    const encoded = JSON.stringify(dir).slice(1, -1)
    json = json.replaceAll(encoded, (value, index) => {
      // Do not collapse unrelated paths sharing the same final prefix.
      const next = json[index + value.length]
      return next && /[\\/\s"')\]}>,;]/.test(next) ? value.slice(0, -1) + 'X' : value
    })
  }
  return JSON.parse(json) as Wire
}

export function capture(
  body: Wire, home: string, phase: Phase, status: number, atMs: number, prefixBytes: number, reply?: MockReply,
) {
  const normalized = canonical(body, home)
  const inspect = (raw: unknown, value: unknown = raw) => {
    const json = JSON.stringify(raw ?? null)
    const comparable = JSON.stringify(value ?? null)
    return { bytes: Buffer.byteLength(json), raw: hash(json), normalized: hash(comparable) }
  }
  const fields = {
    body: inspect(body, normalized), system: inspect(body.system, normalized.system),
    messages: inspect(body.messages, normalized.messages), tools: inspect(body.tools, normalized.tools),
    cache: inspect(markers(body)), metadata: inspect(body.metadata, normalized.metadata),
  }
  return {
    phase, status, stream: !!body.stream, atMs, fields, prefixBytes, cache: markers(body),
    tools: body.tools?.map(tool => tool.name) ?? [],
    // Count the bytes actually serialized, including quoted strings and
    // escaping. Keep order and duplicates. Do not keep the schema or prose.
    toolBytes: body.tools?.map(tool => ({
      name: tool.name, bytes: Buffer.byteLength(JSON.stringify(tool)),
      schemaBytes: tool.input_schema ? Buffer.byteLength(JSON.stringify(tool.input_schema)) : 0,
      descriptionBytes: 'description' in tool && typeof tool.description === 'string'
        ? Buffer.byteLength(JSON.stringify(tool.description)) : 0,
    })) ?? [],
    estimatedInput: Math.ceil(JSON.stringify(body).length / 4),
    estimatedOutput: reply?.kind === 'message' ? Math.ceil(JSON.stringify(reply.content).length / 4) : null,
    mockUsage: status === 200 ? { input: 12, output: 8, cacheRead: 0, cacheWrite: 0 } : null,
  }
}

export function differences(a: Sample['requests'], b: Sample['requests']) {
  const result: string[] = []
  if (a.length !== b.length) result.push('request count ' + a.length + ' vs ' + b.length)
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const first = a[i]!
    const second = b[i]!
    for (const key of ['stream', 'phase', 'status', 'estimatedInput', 'estimatedOutput'] as const) {
      if (first[key] !== second[key]) result.push(i + '.' + key)
    }
    for (const key of Object.keys(first.fields) as (keyof typeof first.fields)[]) {
      const x = first.fields[key]
      const y = second.fields[key]
      if (x.normalized !== y.normalized || x.bytes !== y.bytes) result.push(i + '.' + key)
    }
  }
  return result
}

const stats = (values: number[]) => values.length ? distribution(values) : null

export function summarize(samples: Sample[], late: Sample['requests'] = []) {
  const hot = samples.filter(sample => sample.phase === 'measured')
  const requests = [...samples.flatMap(sample => sample.requests), ...late]
  const totals = (field: keyof Sample['requests'][number]['fields']) =>
    requests.reduce((total, request) => total + request.fields[field].bytes, 0)
  const categories = ['main', 'retry', 'tool', 'compact', 'title', 'auxiliary'] as const
  const measured = requests.filter(request => !!request.mockUsage)
  return {
    requests: requests.length,
    phases: Object.fromEntries(categories.map(phase => [phase, requests.filter(request => request.phase === phase).length])),
    cacheMarkers: requests.reduce((total, request) => total + request.cache.length, 0),
    bodyBytes: totals('body'), systemBytes: totals('system'), toolsBytes: totals('tools'), messagesBytes: totals('messages'),
    prefixBytes: requests.reduce((total, request) => total + request.prefixBytes, 0),
    estimatedInput: requests.reduce((total, request) => total + request.estimatedInput, 0),
    estimatedOutput: requests.reduce((total, request) => total + (request.estimatedOutput ?? 0), 0),
    mockUsage: { input: measured.length * 12, output: measured.length * 8, cacheRead: 0, cacheWrite: 0,
      missing: requests.length - measured.length },
    warmups: samples.filter(sample => sample.phase === 'warmup').length,
    hot: {
      firstRequestMs: stats(hot.map(row => row.firstRequestMs)),
      firstTextMs: stats(hot.map(row => row.firstTextMs)),
      elapsedMs: stats(hot.map(row => row.elapsedMs)),
      configCalls: stats(hot.map(row => row.configCalls)),
      configSyncMs: stats(hot.map(row => row.configSyncMs)),
      turnsPerActiveSecond: hot.length ? hot.length * 1000 / hot.reduce((sum, row) => sum + row.elapsedMs, 0) : null,
    },
  }
}

export function turnDifferences(baseline: Sample[], candidate: Sample[]) {
  const failures: string[] = []
  if (baseline.length !== candidate.length) failures.push('turn count')
  for (const [i, a] of baseline.entries()) {
    const b = candidate[i]
    if (!b) break
    if (a.n !== b.n || a.phase !== b.phase || a.firstTextFrame !== b.firstTextFrame) {
      failures.push('turn ' + i + ' mode or text frame')
    }
    // A background request can finish during the next turn. Compare all
    // traffic globally as well, but bind foreground requests to their turn.
    const active = (sample: Sample) => sample.requests.filter(row => row.phase !== 'title' && row.phase !== 'auxiliary')
    for (const difference of differences(active(a), active(b))) failures.push('turn ' + i + '.' + difference)
  }
  return failures
}

export function unexpectedImports(probe?: CliProbe | null) {
  return probe?.loaded?.filter(file =>
    /^src\/tools\/(GitHubIntelligenceTool|Research(?:Context|Library|Brainstorm)Tool)\/(?!gate\.)/.test(file) ||
    /\/research\/context\/(?:control|engine)\./.test(file)) ?? []
}

export function gate(baseline: Sample[], candidate: Sample[]) {
  const fields = ['firstRequestMs', 'firstTextMs', 'elapsedMs'] as const
  const compare = (field: typeof fields[number]) => compareHot(
    baseline.slice(11).map(row => row[field]), candidate.slice(11).map(row => row[field]),
  )
  const enough = (list: Sample[]) => list.length === 61 && list.every((row, n) =>
    row.n === n && row.phase === (n === 0 ? 'cold' : n <= 10 ? 'warmup' : 'measured') &&
    fields.every(field => Number.isFinite(row[field]) && row[field] > 0))
  if (!enough(baseline) || !enough(candidate)) return null
  const firstRequestMs = compare('firstRequestMs')
  const firstTextMs = compare('firstTextMs')
  const elapsedMs = compare('elapsedMs')
  return { firstRequestMs, firstTextMs, elapsedMs, passed: firstRequestMs.passed && firstTextMs.passed && elapsedMs.passed }
}
