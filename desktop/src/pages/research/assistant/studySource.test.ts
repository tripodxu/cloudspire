import { createHash, webcrypto } from 'node:crypto'
import { beforeAll, afterAll, expect, it, vi } from 'vitest'
import type { UIMessage } from '@/types/chat'
import { reopenStudySource } from './studySource'

beforeAll(() => vi.stubGlobal('crypto', webcrypto))
afterAll(() => vi.unstubAllGlobals())
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const key = (id: string, text: string, tool = 'Read') =>
  hash([hash(['research-anchor-v1', tool, id]), hash(text)]).slice(0, 24)
const user: UIMessage = { type: 'user_text', id: 'turn', content: 'Check the selected station', timestamp: 0 }
function pair(id: string, text: string, toolName = 'Read'): UIMessage[] {
  return [{ type: 'tool_use', toolName, toolUseId: id, id, timestamp: 1,
    input: { file_path: '/private/weather.csv', command: 'private command' } },
  { type: 'tool_result', toolUseId: id, id: id + '-result', timestamp: 2, isError: false, content: text }]
}
const table = 'station,mm\na,123\nb,41'
const read = pair('r', '1→station,mm\n2→a,123\n3→b,41\n<system-reminder>Private</system-reminder>')
const loc = { anchor: key('r', table), role: 'read' as const, row: 2 }
it('matches the original numbered read, never a path, instruction or similarly named message', async () => {
  const source = await reopenStudySource([user, ...read], 'turn', loc)
  expect(source?.text).toBe(table)
  expect(source?.version).toBe(createHash('sha256').update(table).digest('hex'))
  expect(JSON.stringify(source)).not.toMatch(/private|reminder/i)
  for (const rows of [
    [...read, user], [user, ...read, { ...user, id: 'next' }], [user, ...read, ...read],
    [user, ...pair('different', table)], [user, ...pair('r', table.replace('41', '42'))],
    [user, ...pair('r', '1→station,mm\n3→a,123\n4→b,41')],
    [user, ...pair('r', table).map(r => ({ ...r, parentToolUseId: 'other' }))],
    [user, ...pair('r', table).map(r => ({ ...r, isError: true }))],
    [user, ...pair('r', table), ...pair('r2', 'unrelated bytes', 'Write')],
  ]) expect(await reopenStudySource(rows, 'turn', loc)).toBeUndefined()
})
it('binds the selected data row numbers to this version of the original table', async () => {
  const rows = [1, 2]
  const anchor = (ids: number[]) => hash([hash(['research-anchor-v1', 'Read', 'r']), hash(table), ids]).slice(0, 24)
  const location = { role: 'read' as const, rows, anchor: anchor(rows) }
  const source = (value: typeof location) => reopenStudySource([user, ...read], 'turn', value)
  expect((await source(location))?.text).toBe(table)
  expect(await source({ ...location, rows: [1] })).toBeUndefined()
  expect(await source({ ...location, rows: [3], anchor: anchor([3]) })).toBeUndefined()
  expect(await reopenStudySource([user, ...read, ...pair('next', table.replace('41', '4'))], 'turn', location)).toBeUndefined()
})

it('validates the visible output or code for the requested role and rejects hidden failures', async () => {
  const text = 'case=2\nscore=8'
  const output = { role: 'output' as const, anchor: key('o', text, 'TaskOutput') }
  const messages = [user, ...pair('o', '<tag>only visible output</tag>\n<output>\n' + text + '\n</output>', 'TaskOutput')]
  expect((await reopenStudySource(messages, 'turn', output))?.text).toBe(text)
  expect(await reopenStudySource(messages, 'turn', { ...output, role: 'program' })).toBeUndefined()
  expect(await reopenStudySource([user, ...read], 'turn', { ...loc, role: 'output' })).toBeUndefined()
})
it('reassembles a single unambiguous connector revision only within the turn', async () => {
  const name = 'mcp__project__read'
  const sha256 = createHash('sha256').update(table).digest('hex')
  const page = (offset: number, text: string, next: number | null) =>
    JSON.stringify({ name: 'station', sha256, offset, text, next })
  const a = pair('a', page(0, table.slice(0, 8), 8), name)
  const b = pair('b', page(8, table.slice(8), null), name)
  const link = { ...loc, anchor: key('b', table, name) }
  expect((await reopenStudySource([user, ...a, ...b], 'turn', link))?.text).toBe(table)
  expect(await reopenStudySource([user, ...b], 'turn', link)).toBeUndefined()
  expect(await reopenStudySource([user, ...b, ...a], 'turn', link)).toBeUndefined()
  expect(await reopenStudySource([user, ...a, ...pair('b', page(8, 'changed', null), name)], 'turn', link)).toBeUndefined()
})
