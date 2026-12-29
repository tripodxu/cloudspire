import { expect, test } from 'bun:test'
import { advanceDraft, type Draft } from './drafts.js'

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
