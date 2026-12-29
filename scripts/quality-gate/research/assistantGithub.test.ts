import { expect, test } from 'bun:test'
import { publicRequest } from './assistantGithub'

test('manual GitHub check allows only anonymous, bounded reads of the one requested repository', () => {
  const root = 'https://api.github.com/repos/pydata/xarray'
  const request: RequestInit = { method: 'GET', credentials: 'omit', redirect: 'manual' }
  for (const path of ['', '/tags?page=1&per_page=100', '/releases?page=2', '/commits/' + 'a'.repeat(40),
    '/commits?sha=' + 'b'.repeat(40), '/issues?state=all&sort=updated&direction=desc&since=2025-03-01T00%3A00%3A00Z',
    '/issues?since=2025-03-01T00%3A00%3A00.123Z']) {
    expect(publicRequest(new URL(root + path), request)).toBeTrue()
  }
  for (const target of [root + '-other', root + '/contents', root + '?token=fixture', root + '?page=private',
    root + '/issues?since=2025-03-01T00%3A00%3A00.123Z%0Aprivate',
    'https://api.github.com/user', 'https://api.github.com/graphql', root.replace('https:', 'http:'),
    root.replace('api.github.com', 'api.github.com.example.org'), root.replace('api.', 'fixture@api.')]) {
    expect(publicRequest(new URL(target), request)).toBeFalse()
  }
  for (const change of [{ method: 'POST' }, { body: 'fixture' }, { redirect: 'follow' }, { credentials: 'include' },
    { headers: { Authorization: 'fixture' } }, { headers: { Cookie: 'fixture' } }]) {
    expect(publicRequest(new URL(root), { ...request, ...change } as RequestInit)).toBeFalse()
  }
})
