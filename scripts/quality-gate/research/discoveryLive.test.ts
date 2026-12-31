import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { createOfflineTestEnvironment } from '../../pr/test-environment'
import { parseDiscoveryMode, publicTarget, summarize } from './discoveryLive'

test('only the dedicated standalone switch can permit public indexes', () => {
  expect(parseDiscoveryMode([])).toBe('self-test')
  expect(parseDiscoveryMode(['--self-test'])).toBe('self-test')
  expect(parseDiscoveryMode(['--allow-public-index'])).toBe('public-index')
  for (const args of [['--allow-live'], ['--allow-public-index', 'different question'],
    ['--self-test', '--allow-public-index'], ['--allow-public-index', '--allow-public-index']]) {
    expect(() => parseDiscoveryMode(args)).toThrow()
  }
})

test('the fixed public question permits no private query, extra parameter, redirect or credential', () => {
  const github = 'https://api.github.com/search/repositories?q=nowcasting+radar+is%3Apublic&per_page=5'
  const init = { method: 'GET', credentials: 'omit', redirect: 'manual' } as const
  expect(publicTarget(github, init)).toMatchObject({ source: 'github' })
  for (const bad of [github + '&extra=local', github + '&q=other', github.replace('radar', 'private'),
    github.replace('api.', 'user@api.'), github.replace('https:', 'http:'), github.replace('.com/', '.com.invalid/')]) {
    expect(publicTarget(bad, init)).toBeUndefined()
  }
  for (const extra of [{ method: 'POST' }, { body: 'body' }, { redirect: 'follow' }, { credentials: 'include' },
    { headers: { Authorization: 'fake' } }, { headers: { Cookie: 'test' } }, { headers: { 'User-Agent': 'local text' } }]) {
    expect(publicTarget(github, { ...init, ...extra } as RequestInit)).toBeUndefined()
  }
})

test('denial and rate limiting are distinct from empty results, preserving only public candidate fields', () => {
  const row = { query: 'radar nowcasting', status: 'empty' } as const
  const rate = { ...row, status: 'rate', retryAt: 123456789 } as const
  expect(summarize({ github: row, searches: [row], papers: [], repositories: [] }).status).toBe('completed')
  expect(summarize({ github: rate, searches: [{ status: 'restricted' }], papers: [], repositories: [] }).status).toBe('failed')
  const partial = summarize({ github: rate, searches: [{ ...row, status: 'ok' }], repositories: [],
    papers: [{ source: 'crossref', doi: '10.1234/offline', title: 'Offline fixture', abstract: 'Omit body', matches: [0] }],
  })
  expect(partial).toMatchObject({ status: 'partial', github: rate })
  expect(partial.papers[0]).not.toHaveProperty('abstract')
})

test('successful fallback still discloses which index degraded', () => {
  const query = 'weather radar'
  const hit = { query, status: 'ok' } as const
  const summary = summarize({ searches: [hit], github: { query, status: 'empty' }, repositories: [],
    papers: [{ title: 'Offline lead', source: 'arxiv', arxiv: '2501.00001', matches: [0] }],
  }, [{ source: 'crossref', query, failure: 'timeout' }, { source: 'arxiv', query, http: 200 }])
  expect(summary.degradedIndexes).toEqual(['crossref'])
  expect(summary.papers).toHaveLength(1)
})

test('default run acquires real local grants, uses offline indexes and destroys the isolated session', async () => {
  const child = Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, 'discoveryLive.ts')], {
    stdout: 'pipe', stderr: 'pipe',
    env: createOfflineTestEnvironment({ GH_TOKEN: 'fake-ambient-token', ANTHROPIC_API_KEY: 'fake-model-key' }),
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  expect(code, stdout + stderr).toBe(0)
  const result = JSON.parse(stdout)
  expect(result).toMatchObject({
    mode: 'self-test', status: 'completed', modelCalls: 0, publicRequests: 0,
    classification: 'leads-only', released: true, cleaned: true,
    github: { status: 'ok' },
  })
  expect(result.searches.map((row: { status: string }) => row.status)).toEqual(['ok', 'ok'])
  expect(result.papers).toHaveLength(1)
  expect(result.repositories).toHaveLength(1)
  expect(stdout + stderr).not.toMatch(/fake-ambient|fake-model|cloudspire-study-|\.jsonl|abstract|authorization/i)
}, 25_000)
