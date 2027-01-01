import { createHash } from 'node:crypto'
import { Database } from 'bun:sqlite'
import { hash } from './domain.js'
import { migrateGitHubDatabase, type Identity } from './database.js'
import { GitHubStore } from './store.js'
import { GitHubConnection, type GitHubRuntime } from './transport.js'
import { syncSubscription } from './sync.js'
import type { Target } from './types.js'

export const now = Date.parse('2026-11-22T12:00:00.000Z')
export const when = new Date(now - 100_000).toISOString()
export const repo = {
  node_id: 'R_35', full_name: 'Lab/Example', private: false, description: 'Research agent toolkit',
  stargazers_count: 127, forks_count: 11, open_issues_count: 8, updated_at: when,
  archived: false, fork: false, language: 'TypeScript', pushed_at: when, topics: ['retrieval', 'research'],
}
export const example = { kind: 'release' as const, value: 'lab/example' }
export const identity: Identity = {
  host: 'github.com', scopeId: 'project-' + hash('fixture'), principal: 'anonymous', visibility: 'public',
}

export function release(i: number) {
  return {
    node_id: `RL_${i}`, tag_name: `v1.${i}.0`, name: `Edition ${i}`,
    body: `Alpha ${i} 📚 原文\nfix: implementation ${i}`,
    draft: false, prerelease: false, published_at: when, created_at: when,
  }
}

export const head = 'a'.repeat(40)
export const change = { filename: 'src/api.ts', patch: '@@ -1 +1 @@\n-old\n+new', additions: 1, deletions: 1, status: 'modified' }
export const commit = {
  sha: head, commit: { message: 'feat!: replace old API', committer: { date: when } },
  author: { node_id: 'user-7' }, files: [change],
}
export const issue = { number: 8, title: 'Fix merge', body: 'A conflict', state: 'closed', updated_at: when }

export function memoryStore(owner = identity) {
  const db = new Database(':memory:', { strict: true })
  db.exec('PRAGMA foreign_keys=ON')
  migrateGitHubDatabase(db, ':memory:')
  db.run("INSERT INTO partition(identity) VALUES('fixture')")
  return new GitHubStore(db, owner)
}

export function fixtureRuntime() {
  const state = {
    time: now, token: 'fake-auth-sequence', private: false, viewer: 'U1', credentials: 0,
    repository: { ...repo }, requests: [] as { path: string; auth: boolean; method: string; etag: string | null }[],
    releases: [release(1)], tags: [{ name: 'v1.0', commit: { sha: head } }], head,
    override: undefined as ((url: URL, headers: Headers, init: RequestInit) => Response | undefined | Promise<Response | undefined>) | undefined,
  }
  const runtime: GitHubRuntime = {
    now: () => state.time,
    async credential() {
      state.credentials++
      return state.token || null
    },
    async send(href, init) {
      const url = new URL(href)
      const headers = new Headers(init.headers)
      const auth = headers.get('authorization') === 'Bearer ' + state.token
      if (url.origin !== 'https://api.github.com' || init.redirect !== 'manual' || url.href.includes(state.token) ||
        (state.private ? !auth : headers.has('authorization')) || (url.pathname === '/graphql' ? init.method !== 'POST' : init.method !== 'GET')) {
        throw Error('Unexpected mock request')
      }
      state.requests.push({ path: url.pathname + url.search, auth, method: init.method!, etag: headers.get('if-none-match') })
      const response = await state.override?.(url, headers, init)
      if (response) return response
      const { pathname: path } = url
      const last = path.split('/').pop()!
      if (path === '/user') return Response.json({ login: 'fixture', node_id: state.viewer })
      if (path === '/graphql') return Response.json({ data: { viewer: { id: state.viewer }, repository: {
        id: repo.node_id, isPrivate: state.private, nameWithOwner: repo.full_name,
      } } })
      let data: unknown
      if (/^\/repos\/[^/]+\/[^/]+$/.test(path)) data = { ...state.repository, private: state.private }
      else if (path.startsWith('/search/')) data = { total_count: 1, items: [repo], incomplete_results: false }
      else if (last === 'repos') data = [repo]
      else if (last === 'releases') data = state.releases
      else if (last === 'tags') data = state.tags
      else if (last === 'issues') data = [issue, { ...issue, number: 9, pull_request: { merged_at: when } }]
      else if (path.endsWith('/issues/8')) data = issue
      else if (path.endsWith('/pulls/8')) data = { ...issue, head: { sha: head }, merged_at: when }
      else if (last === 'commits') data = [{ ...commit, sha: state.head }]
      else if (last === state.head) data = { ...commit, sha: state.head }
      else if (path.includes('/contents/') || last === 'readme') {
        const sample = 'file on ' + state.head + '\nDOI:10.00/demo'
        data = {
          type: 'file', path: last === 'readme' ? 'README.md' : 'src/api.ts',
          content: Buffer.from(sample).toString('base64'), encoding: 'base64', size: Buffer.byteLength(sample),
        }
      } else if (path.includes('/compare/')) {
        data = { status: 'ahead', total_commits: 1, commits: [{ ...commit, sha: state.head }], files: [change] }
      } else return new Response(null, { status: 404 })
      const etag = `"${hash(data)}"`
      if (headers.get('if-none-match') === etag) return new Response(null, { status: 304 })
      return Response.json(data, { headers: { etag } })
    },
  }
  return { state, runtime }
}

export function syncFixture(target: Target = example, store = memoryStore()) {
  const { runtime, state } = fixtureRuntime()
  const connection = new GitHubConnection(identity.host, runtime)
  const { id } = store.change('follow', { action: 'follow', target })
  const control = new AbortController()
  const sync = (limit = 24) => syncSubscription({
    connection, store, subscriptionId: id, limit, signal: control.signal, guard: () => control.signal.throwIfAborted(),
  })
  return { state, store, id, control, sync, connection, runtime }
}

export const traceTree = 'd'.repeat(40)
export function traceBlob(text: string) {
  const bytes = Buffer.from(text)
  const sha = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
  return { sha, size: bytes.length, encoding: 'base64', content: bytes.toString('base64') }
}

export function installTraceFixture(state: ReturnType<typeof fixtureRuntime>['state'], files: Map<string, string>) {
  const tree = traceTree
  const remote = (url: URL) => {
    if (url.pathname.endsWith('/commits')) return Response.json([{ ...commit, sha: state.head,
      commit: { ...commit.commit, tree: { sha: tree } } }])
    if (url.pathname.endsWith('/git/trees/' + tree)) return Response.json({ sha: tree, truncated: false,
      tree: [...files].map(([path, text]) => ({ mode: '100644', type: 'blob', path, sha: traceBlob(text).sha })),
    })
    if (url.pathname.includes('/git/blobs/')) {
      const data = [...files.values()].map(traceBlob).find(file => url.pathname.endsWith('/' + file.sha))
      return data ? Response.json(data) : new Response(null, { status: 404 })
    }
  }
  state.override = remote
  return remote
}

// Opt-in only. The desktop smoke can exercise a real fork, merge and shared
// ancestor through the HTTP adapter without contacting a GitHub account.
export function installCommitGraphFixture(state: ReturnType<typeof fixtureRuntime>['state']) {
  const entries = [
    ['a', 'bc', 'Merge metadata checks', 'lab-bot'],
    ['b', 'd', 'Handle accumulated rainfall units', 'observer'],
    ['c', 'e', 'Validate station coordinate bounds', 'reviewer'],
    ['d', 'f', 'Document daily reset times', 'observer'],
    ['e', 'f', 'Skip incomplete station headers', 'reviewer'],
    ['f', '12', 'Merge conversion tests', 'lab-bot'],
    ['1', '3', 'Read the source calendar', 'observer'],
    ['2', '3', 'Add a leap-day fixture', 'reviewer'],
    ['3', '', 'Initialize the station reader', 'observer'],
  ] as const
  const rows = entries.map(([id, parents, message, login], index) => ({
    sha: id.repeat(40), parents: [...parents].map(letter => ({ sha: letter.repeat(40) })),
    author: { node_id: 'fixture-' + login, login },
    commit: { message, committer: { date: new Date(state.time - (index + 1) * 3600_000).toISOString() } },
  }))
  const previous = state.override
  state.override = (url, headers, init) => {
    if (url.pathname === '/repos/lab/example/commits') {
      const limit = Number(url.searchParams.get('per_page') ?? 30)
      const start = (Number(url.searchParams.get('page') ?? 1) - 1) * limit
      return Response.json(rows.slice(start, start + limit))
    }
    if (url.pathname === '/repos/lab/example/commits/' + head) return Response.json({ ...rows[0], files: [change] })
    return previous?.(url, headers, init)
  }
}
