import { expect, test } from 'bun:test'
import { advanceDraft, reviseDraft, type Draft } from './drafts.js'

const start = (text = 'First section.\r\n') => {
  const value = advanceDraft('turn A', '/notes.md', text, undefined)
  if (!value) throw Error('Missing draft')
  return value
}
const next = (draft: Draft, text: string) => advanceDraft('turn A', '/notes.md', text, draft.id, draft)

test('only a complete acknowledged chain can extend a single destination in the same turn', () => {
  const one = start()
  const two = next(one, '  中 🌤 \n')!
  expect(two.id).toMatch(/^[a-f0-9]{24}$/)
  expect(two.id).not.toBe(one.id)
  expect(two.content).toBe('First section.\r\n  中 🌤 \n')
  expect(two.bytes).toBe(Buffer.byteLength(two.content))
  expect(two.parts).toBe(2)
  expect(one).toEqual(start())
  expect(advanceDraft('turn A', '/notes.md', 'extra', one.id)).toBeUndefined()
  expect(advanceDraft('turn A', '/notes.md', 'extra', undefined, one)).toBeUndefined()
  expect(advanceDraft('turn A', '/notes.md', 'extra', one.id, two)).toBeUndefined()
  expect(advanceDraft('turn B', '/notes.md', 'extra', one.id, one)).toBeUndefined()
  expect(advanceDraft('turn A', '/other.md', 'extra', one.id, one)).toBeUndefined()
  expect(next({ ...one, content: 'different text' }, 'extra')).toBeUndefined()
  expect(next({ ...one, bytes: 1 }, 'extra')).toBeUndefined()
  expect(next({ ...one, parts: 2 }, 'extra')).toBeUndefined()
})

test('reject partial Unicode, oversize text, invalid scopes, and excess parts without changing earlier content', () => {
  for (const text of ['', '   \n', '\0abc', '\uD83D', '\uDC00', '中'.repeat(2731)]) {
    expect(advanceDraft('turn A', '/notes.md', text, undefined)).toBeUndefined()
  }
  expect(advanceDraft('', '/notes.md', 'text', undefined)).toBeUndefined()
  expect(advanceDraft('turn A', '', 'text', undefined)).toBeUndefined()
  expect(advanceDraft('turn A', 'bad\0name', 'text', undefined)).toBeUndefined()
  const part = '🌎'.repeat(2048)
  let full = start(part)
  for (let i = 1; i < 16; i++) full = next(full, part)!
  expect(full.bytes).toBe(131072)
  expect(next(full, '.')).toBeUndefined()
  let many = start('a')
  for (let i = 1; i < 32; i++) many = next(many, String(i))!
  expect(many.parts).toBe(32)
  expect(next(many, '.')).toBeUndefined()
})

const edit = (from: string, to: string) => ({ old_string: from, new_string: to })
const revise = (source: string, ...edits: ReturnType<typeof edit>[]) =>
  reviseDraft('turn A', '/notes.md', source, edits)

test('exact edits create a first draft with ordinary identity and append semantics, without rewriting inserted text', () => {
  const source = 'one\r\ntwo🌎\r\nthree'
  const changes = [edit('two🌎', '$&$1'), edit('one', 'two🌎'), edit('three', '')]
  const expected = start('two🌎\r\n$&$1\r\n')
  expect(revise(source, ...changes)).toEqual(expected)
  expect(revise(source, ...changes.reverse())).toEqual(expected)
  const large = 'λ'.repeat(6000) + source
  const draft = revise(large, ...changes)!
  expect(draft.parts).toBe(1)
  expect(draft.content).toBe('λ'.repeat(6000) + expected.content)
  expect(draft.bytes).toBe(Buffer.byteLength(draft.content))
  expect(next(draft, 'done')?.content).toBe(draft.content + 'done')
  expect(advanceDraft('other', '/notes.md', 'append', draft.id, draft)).toBeUndefined()
  expect(advanceDraft('turn A', '/other.md', 'append', draft.id, draft)).toBeUndefined()
})

test('ambiguous, overlapping, cascading and ineffective edits fail as one unit', () => {
  for (const changes of [
    [], [edit('aa', 'x')], [edit('aab', 'x'), edit('bc', 'y')], [edit('bc', 'y'), edit('aab', 'x')],
    [edit('bc', 'x'), edit('bc', 'y')], [edit('bc', 'new'), edit('new', 'x')],
    [edit('bc', 'bc'), edit('aaa', 'x')], [edit('aaa', 'aaab'), edit('bc', 'c')],
    [edit('aaa', ''), edit('bc', '   ')], [edit('', 'x')], [edit('BC', 'x')],
  ]) expect(revise('aaabc', ...changes)).toBeUndefined()
  expect(revise('aaabc', edit('aaa', 'bc'), edit('bc', 'aaa'))?.content).toBe('bcaaa')
  expect(revise(' a ', edit(' ', 'X'))).toBeUndefined()
  expect(revise('x\r\ny', edit('x\ny', 'z'))).toBeUndefined()
  expect(revise('é', edit('e\u0301', 'z'))).toBeUndefined()
})

test('revision rejects invalid targets, broken source text and ill-formed edit strings', () => {
  for (const name of ['', ' ', 'a\0b', 'a\rb', 'a\nb', 'x'.repeat(4097), '\uD800']) {
    expect(reviseDraft('turn A', name, 'x', [edit('x', 'y')])).toBeUndefined()
  }
  expect(reviseDraft('', '/notes.md', 'x', [edit('x', 'y')])).toBeUndefined()
  for (const bad of ['\0', '\uD83C', '\uDF0E']) {
    expect(revise('x' + bad, edit('x' + bad, 'safe'))).toBeUndefined()
    expect(revise('x', edit('x', bad))).toBeUndefined()
    expect(revise('🌎', edit(bad, 'y'))).toBeUndefined()
  }
  expect(revise(' x', edit(' ', 'word'))).toBeUndefined()
  expect(revise('\t', edit('\t', 'word'))).toBeUndefined()
})

test('revision limits apply to original and final bytes, total edit bytes and edit count', () => {
  const source = '🌎'.repeat(32767) + 'mark'
  const full = revise(source, edit('mark', '🌎'))!
  expect(full.bytes).toBe(131072)
  expect(next(full, '.')).toBeUndefined()
  expect(revise(source, edit('mark', '🌎x'))).toBeUndefined()
  expect(revise(source + 'x', edit('markx', 'x'))).toBeUndefined()
  const text = '🌎'.repeat(2047)
  expect(revise('ab', edit('a', text), edit('b', 'yz'))?.content).toBe(text + 'yz')
  expect(revise('ab', edit('a', text), edit('b', 'xyz'))).toBeUndefined()
  const changes = Array.from('abcdefghijklm', letter => edit(letter, '.'))
  expect(revise('abcdefghijklm', ...changes.slice(0, 12))?.content).toBe('.'.repeat(12) + 'm')
  expect(revise('abcdefghijklm', ...changes)).toBeUndefined()
})
