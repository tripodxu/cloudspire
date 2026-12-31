import { expect, test } from 'bun:test'
import { assistantMode } from './assistantLive'
import { folderApi } from './assistantFolder'

test('the fixed local folder cannot be combined with provider switches, paths, or a replacement prompt', () => {
  expect(assistantMode([])).toBe('help')
  expect(assistantMode(['--local-folder'])).toBe('folder')
  expect(assistantMode(['--local'])).toBe('local')
  expect(assistantMode(['--allow-live'])).toBe('live')
  for (const extra of ['--allow-live', '--local', '--model', '--provider', '/tmp/other', 'another question']) {
    expect(assistantMode(['--local-folder', extra])).toBe('invalid')
    expect(assistantMode([extra, '--local-folder'])).toBe('invalid')
  }
  expect(assistantMode(['--local-folder=/tmp/other'])).toBe('invalid')
})

test('the isolated renderer can only dispatch local paper and offline study routes for this session', () => {
  const base = 'http://127.0.0.1:1/api/research/'
  const suffix = '?sessionId=here&revision=temporary'
  const allowed = (path: string, method = 'POST') => folderApi(new URL(base + path), method, 'here')
  expect(allowed('selection/here/watch?module=papers', 'GET')).toBeTrue()
  expect(allowed('selection/here', 'PATCH')).toBeTrue()
  expect(allowed('papers/jobs/one' + suffix, 'GET')).toBeTrue()
  for (const path of ['papers/import', 'papers/choose', 'papers/review', 'papers/search', 'papers/locate',
    'brainstorm/runs', 'brainstorm/runs/one/verify', 'brainstorm/trees/one']) expect(allowed(path + suffix)).toBeTrue()
  for (const path of ['papers/chat', 'github/sync', 'brainstorm/runs/one/resume', 'brainstorm/runs/one/review',
    'brainstorm/trees/one/translate', 'provider', 'papers/resolve']) expect(allowed(path + suffix)).toBeFalse()
  expect(allowed('selection/here/watch?module=github', 'GET')).toBeFalse()
  expect(allowed('selection/other', 'PATCH')).toBeFalse()
  expect(allowed('papers/import?sessionId=other')).toBeFalse()
  expect(allowed('papers/import' + suffix + '&sessionId=other')).toBeFalse()
  expect(folderApi(new URL('https://example.invalid/api/research/papers/import' + suffix), 'POST', 'here')).toBeFalse()
})
