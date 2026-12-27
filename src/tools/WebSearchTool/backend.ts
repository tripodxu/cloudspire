import { getSettings_DEPRECATED } from '../../utils/settings/settings.js'
import type { SettingsJson } from '../../utils/settings/types.js'
import type { Input, Output, SearchResult } from './WebSearchTool.js'

export type WebSearchMode =
  | 'auto'
  | 'anthropic'
  | 'tavily'
  | 'brave'
  | 'deepseek'
  | 'disabled'

export type WebSearchProvider = 'anthropic' | 'tavily' | 'brave' | 'deepseek' | 'disabled'

export type WebSearchSettings = {
  mode?: WebSearchMode
  tavilyApiKey?: string
  braveApiKey?: string
  deepseekApiKey?: string
}

export type ResolvedWebSearch = {
  provider: WebSearchProvider
  settings: WebSearchSettings
}

type ExternalSearchHit = {
  title: string
  url: string
  summary?: string
}
type ExternalPage = { hits: ExternalSearchHit[]; partial: boolean }

const WEB_SEARCH_MODES = new Set<WebSearchMode>([
  'auto',
  'anthropic',
  'tavily',
  'brave',
  'deepseek',
  'disabled',
])

const unsupportedNativeModels = new Set<string>()

export function isLikelyClaudeModel(model: string | undefined): boolean {
  if (!model) {
    return false
  }

  return /(^|[/:._-])claude([/:._-]|$)/.test(model.toLowerCase())
}

export function getConfiguredWebSearchSettings(
  settings: Pick<SettingsJson, 'webSearch'> = getSettings_DEPRECATED(),
): WebSearchSettings {
  const raw = settings.webSearch
  if (!raw || typeof raw !== 'object') {
    return {}
  }

  const modeCandidate = raw.mode ?? 'auto'

  return {
    mode: WEB_SEARCH_MODES.has(modeCandidate) ? modeCandidate : 'auto',
    tavilyApiKey: normalizeApiKey(raw.tavilyApiKey),
    braveApiKey: normalizeApiKey(raw.braveApiKey),
    deepseekApiKey: normalizeApiKey(raw.deepseekApiKey),
  }
}

export function resolveWebSearchProvider(
  model: string | undefined,
  settings: WebSearchSettings = getConfiguredWebSearchSettings(),
): ResolvedWebSearch {
  const mode = settings.mode ?? 'auto'

  if (mode === 'disabled') {
    return { provider: 'disabled', settings }
  }

  if (mode === 'tavily') {
    return { provider: settings.tavilyApiKey ? 'tavily' : 'disabled', settings }
  }

  if (mode === 'brave') {
    return { provider: settings.braveApiKey ? 'brave' : 'disabled', settings }
  }

  if (mode === 'deepseek') {
    return { provider: settings.deepseekApiKey ? 'deepseek' : 'disabled', settings }
  }

  if (mode === 'anthropic') {
    return {
      provider: canUseAnthropicNativeWebSearch(model) ? 'anthropic' : 'disabled',
      settings,
    }
  }

  if (canUseAnthropicNativeWebSearch(model)) {
    return { provider: 'anthropic', settings }
  }

  if (settings.tavilyApiKey) {
    return { provider: 'tavily', settings }
  }

  if (settings.braveApiKey) {
    return { provider: 'brave', settings }
  }

  if (settings.deepseekApiKey) {
    return { provider: 'deepseek', settings }
  }

  return { provider: 'disabled', settings }
}

export function isWebSearchEnabledForModel(
  model: string | undefined,
  settings: WebSearchSettings = getConfiguredWebSearchSettings(),
): boolean {
  return resolveWebSearchProvider(model, settings).provider !== 'disabled'
}

export function shouldFallbackFromNativeError(error: unknown): boolean {
  const message = String(error instanceof Error ? error.message : error)
  return (
    /\b(400|422)\b/.test(message) ||
    /web_search|server tool|tool schema|input_schema|extra input|unsupported/i.test(
      message,
    )
  )
}

export function markAnthropicNativeUnsupported(model: string | undefined): void {
  const key = normalizeModelKey(model)
  if (key) {
    unsupportedNativeModels.add(key)
  }
}

export async function searchWithExternalProvider(
  provider: Exclude<WebSearchProvider, 'anthropic' | 'disabled'>,
  input: Input,
  apiKey: string,
  signal: AbortSignal,
): Promise<Output> {
  const startTime = performance.now()
  const page =
    provider === 'deepseek'
      ? await searchWithDeepSeek(input, apiKey, signal)
      : provider === 'tavily'
      ? await searchWithTavily(input, apiKey, signal)
      : await searchWithBrave(input, apiKey, signal)
  const durationSeconds = (performance.now() - startTime) / 1000

  return makeExternalSearchOutput(provider, input.query, page, durationSeconds)
}

export function getFallbackProvider(
  settings: WebSearchSettings,
): Exclude<WebSearchProvider, 'anthropic' | 'disabled'> | null {
  if (settings.tavilyApiKey) {
    return 'tavily'
  }
  if (settings.braveApiKey) {
    return 'brave'
  }
  if (settings.deepseekApiKey) {
    return 'deepseek'
  }
  return null
}

export function getApiKeyForProvider(
  provider: Exclude<WebSearchProvider, 'anthropic' | 'disabled'>,
  settings: WebSearchSettings,
): string | null {
  if (provider === 'deepseek') return settings.deepseekApiKey ?? null
  return provider === 'tavily'
    ? settings.tavilyApiKey ?? null
    : settings.braveApiKey ?? null
}

export function makeWebSearchUnavailableOutput(
  query: string,
  durationSeconds: number,
  reason: string,
): Output {
  return {
    query,
    results: [reason],
    durationSeconds,
  }
}

function canUseAnthropicNativeWebSearch(model: string | undefined): boolean {
  const key = normalizeModelKey(model)
  // DeepSeek's Anthropic endpoint supports the same server-side search tool.
  const supportsNativeSearch = isLikelyClaudeModel(model) || (
    !!key?.startsWith('deepseek-') && isDeepSeekNativeSearchEndpoint()
  )
  return supportsNativeSearch && (!key || !unsupportedNativeModels.has(key))
}

function isDeepSeekNativeSearchEndpoint(): boolean {
  try {
    const endpoint = new URL(process.env.ANTHROPIC_BASE_URL ?? '')
    return endpoint.hostname === 'api.deepseek.com' && /^\/anthropic(?:\/v1)?\/?$/.test(endpoint.pathname)
  } catch {
    return false
  }
}

function normalizeModelKey(model: string | undefined): string | null {
  const trimmed = model?.trim().toLowerCase()
  return trimmed || null
}

function normalizeApiKey(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length ? trimmed : undefined
}

async function searchWithTavily(
  input: Input,
  apiKey: string,
  signal: AbortSignal,
): Promise<ExternalPage> {
  return fetchSearchHits('Tavily', 'https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: input.query,
      max_results: 8,
      search_depth: 'basic',
      include_answer: false,
      include_domains: input.allowed_domains,
      exclude_domains: input.blocked_domains,
    }),
    signal,
  })
}

async function searchWithBrave(
  input: Input,
  apiKey: string,
  signal: AbortSignal,
): Promise<ExternalPage> {
  const url = new URL('https://api.search.brave.com/res/v1/web/search')
  url.searchParams.set('q', applyDomainFiltersToQuery(input))
  url.searchParams.set('count', '8')

  return fetchSearchHits('Brave', url, {
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': apiKey,
    },
    signal,
  })
}

function applyDomainFiltersToQuery(input: Input): string {
  const allowed = input.allowed_domains?.filter(Boolean) ?? []
  const blocked = input.blocked_domains?.filter(Boolean) ?? []
  const allowedClause = allowed.length
    ? `(${allowed.map(domain => `site:${domain}`).join(' OR ')}) `
    : ''
  const blockedClause = blocked.length
    ? `${blocked.map(domain => `-site:${domain}`).join(' ')} `
    : ''

  return `${allowedClause}${blockedClause}${input.query}`.trim()
}

export function isWebSearchUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
  } catch { return false }
}

function makeExternalSearchOutput(
  provider: Exclude<WebSearchProvider, 'anthropic' | 'disabled'>,
  query: string,
  { hits, partial }: ExternalPage,
  durationSeconds: number,
): Output {
  const result: SearchResult = {
    tool_use_id: `${provider}-web-search`,
    content: hits,
  }

  return {
    query,
    results: [`Search provider: ${provider}`, result, ...(partial ? ['Partial search. Unusable links omitted.'] : [])],
    durationSeconds,
  }
}

async function searchWithDeepSeek(
  input: Input,
  apiKey: string,
  signal: AbortSignal,
): Promise<ExternalPage> {
  const query = applyDomainFiltersToQuery(input)
  // Include filters in the limit; never silently truncate the user's query.
  if (!query.trim() || Array.from(query).length > 128) {
    throw new Error('DeepSeek search query (including domain filters) must contain 1–128 Unicode characters.')
  }
  return fetchSearchHits('DeepSeek', 'https://api.deepseek.com/v1/tools/search', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, count: 8, need_content: false }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  })
}

async function fetchSearchHits(
  provider: 'Tavily' | 'Brave' | 'DeepSeek',
  url: string | URL,
  init: RequestInit,
): Promise<ExternalPage> {
  // Never echo upstream diagnostics into the tool result, transcript or next model turn.
  const response = await fetch(url, init).catch(() => {
    init.signal?.throwIfAborted()
    throw new Error(provider + ' search request failed.')
  })
  if (!response.ok) {
    const reason = response.status === 401 ? 'invalid API key'
      : response.status === 402 ? 'insufficient balance'
      : response.status === 429 ? 'rate limit exceeded; retry later'
      : 'request failed'
    throw new Error(`${provider} search failed: ${response.status} (${reason})`)
  }
  const body = await response.json().catch(() => null) as { results?: unknown; web?: { results?: unknown } } | null
  init.signal?.throwIfAborted()
  const rows = provider === 'Brave' ? body?.web?.results : body?.results
  if (!Array.isArray(rows)) {
    throw new Error(provider + ' search returned an invalid results payload')
  }
  const hits = rows.flatMap((hit: unknown) => {
    if (!hit || typeof hit !== 'object') return []
    const { title, url, summary, snippet } = hit as Record<string, unknown>
    if (typeof title !== 'string' || !isWebSearchUrl(url)) return []
    if (provider !== 'DeepSeek') return [{ title, url }]
    const text = typeof summary === 'string' && summary.trim() ? summary : typeof snippet === 'string' ? snippet : ''
    return [{ title, url, summary: text.slice(0, 4000) }]
  })
  if (rows.length && !hits.length) throw new Error(provider + ' search returned an invalid results payload')
  return { hits: provider === 'DeepSeek' ? hits.slice(0, 8) : hits, partial: rows.length !== hits.length }
}
