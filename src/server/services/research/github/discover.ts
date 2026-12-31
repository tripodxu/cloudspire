import { z } from 'zod/v4'
import { cleanInput, repoName, SyncFailure, unsafe } from './domain.js'
import { counters, GitHubConnection, hostRuntime, type GitHubRuntime } from './transport.js'

export type DiscoveredRepository = {
  name: string
  url: string
  description?: string
  language?: string
  stars?: number
  updated?: string
  license?: string
}
export type RepositoryDiscovery = {
  status: 'ok' | 'empty' | 'rate' | 'poll' | 'network' | 'unavailable' | 'invalid'
  items: DiscoveredRepository[]
  retryAt?: number
}

// The caller supplies one public topic, never a prompt or a path. Only this
// service may add search qualifiers. Numeric versions such as v2.0 are fine.
function publicTerm(query: string) {
  if (typeof query !== 'string' || query.length > 128 || /[\p{Cc}\p{Cf}]/u.test(query)) return
  const value = query.normalize('NFKC').trim().replace(/ +/g, ' ')
  if (value.length < 2 || value.length > 128 || !cleanInput.safeParse(value).success ||
    !/^[\p{L}\p{N}][\p{L}\p{N}\p{M} _+#.-]*$/u.test(value) ||
    /(?<!\d)\.|\.(?!\d)|\b\d+(?:\.\d+){3}\b| (?:-|[+#])|\b(?:AND|OR|NOT)\b/.test(value) ||
    /\b(?:sk[-_]|gh[opusr]_|github_pat_|[a-f\d]{32,}\b|(?:password|passwd|api[_ -]?key|access[_ -]?token)\s)/i.test(value)) return
  return value
}

const page = z.object({ total_count: z.int().nonnegative(), incomplete_results: z.boolean(), items: z.array(z.unknown()).max(100) })
const metadata = z.object({
  private: z.literal(false), visibility: z.literal('public').optional(),
  full_name: z.string().max(201).refine(repoName), html_url: z.string().max(230),
  name: z.string().optional(), owner: z.object({ login: z.string() }).optional(),
  description: z.unknown(), language: z.unknown(), stargazers_count: z.unknown(), updated_at: z.unknown(), license: z.unknown(),
})
const license = z.object({ spdx_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9+.-]{0,63}$/) })
const updated = z.iso.datetime({ offset: true })

function repository(input: unknown): DiscoveredRepository | undefined {
  const parsed = metadata.safeParse(input)
  if (!parsed.success) return
  const row = parsed.data
  const name = row.full_name
  const url = 'https://github.com/' + name
  if (row.html_url !== url || unsafe(name) || row.name !== undefined && row.name !== name.split('/')[1] ||
    row.owner && row.owner.login !== name.split('/')[0]) return
  const item: DiscoveredRepository = { name, url }
  const text = cleanInput.safeParse(row.description)
  if (text.success && !/[<>@]|\]\(|https?:\/\//i.test(text.data)) item.description = text.data
  if (typeof row.language === 'string' && /^[\p{L}\d][\p{L}\d +.#-]{0,47}$/u.test(row.language) && !unsafe(row.language)) item.language = row.language
  const stars = row.stargazers_count
  if (typeof stars === 'number' && Number.isSafeInteger(stars) && stars >= 0) item.stars = stars
  const date = updated.safeParse(row.updated_at)
  if (date.success) item.updated = date.data
  const id = license.safeParse(row.license)
  if (id.success && id.data.spdx_id !== 'NOASSERTION' && !unsafe(id.data.spdx_id)) item.license = id.data.spdx_id
  return item
}

// One anonymous request at a time, at most ten per minute. No query, result,
// account, watchlist or project identifier is retained across calls.
type Lane = { retry?: GitHubConnection; busy: boolean; until: number }
const lanes = new WeakMap<GitHubRuntime, Lane>()

export async function discoverRepositories(
  query: string, signal: AbortSignal, runtime: GitHubRuntime = hostRuntime,
): Promise<RepositoryDiscovery> {
  signal.throwIfAborted()
  const term = publicTerm(query)
  if (!term) return { status: 'invalid', items: [] }
  const lane: Lane = lanes.get(runtime) ?? { busy: false, until: 0 }
  lanes.set(runtime, lane)
  const now = runtime.now()
  const connection = lane.retry ?? new GitHubConnection('github.com', runtime)
  const retryAt = connection.retryAt
  if (retryAt > now) return { status: 'rate', items: [], retryAt }
  if (lane.busy || lane.until > now) return { status: 'poll', items: [], retryAt: Math.max(lane.until, now + 1000) }
  lane.busy = true
  lane.until = now + 6000
  try {
    const params = new URLSearchParams({ q: term + ' is:public', per_page: '5' })
    const reader = connection.reader(signal, counters(), 1)
    const result = await reader.get('/search/repositories?' + params)
    signal.throwIfAborted()
    lane.until = Math.max(lane.until, result.validator.notBefore ?? 0)
    const parsed = page.safeParse(result.data)
    if (!parsed.success || parsed.data.total_count < parsed.data.items.length) return { status: 'unavailable', items: [] }
    // A successful search ends consecutive secondary-limit failures. The
    // shared transport still preserves any advertised account reset time.
    delete lane.retry
    const items = new Map<string, DiscoveredRepository>()
    for (const candidate of parsed.data.items) {
      const item = repository(candidate)
      if (!item || items.has(item.name.toLowerCase())) continue
      items.set(item.name.toLowerCase(), item)
      if (items.size === 5) break
    }
    if (items.size) return { status: 'ok', items: [...items.values()] }
    const empty = !parsed.data.incomplete_results && !parsed.data.total_count && !parsed.data.items.length
    return { status: empty ? 'empty' : 'unavailable', items: [] }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof SyncFailure) {
      if (error.gap === 'rate') {
        lane.retry = connection
        return { status: 'rate', items: [], retryAt: error.retryAt }
      }
      if (error.gap !== 'network') return { status: 'unavailable', items: [] }
      lane.until = Math.max(lane.until, error.retryAt)
    }
    lane.until = Math.max(lane.until, runtime.now() + 6000)
    return { status: 'network', items: [], retryAt: lane.until }
  } finally {
    lane.busy = false
  }
}
