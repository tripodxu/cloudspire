import { expect, test } from 'bun:test'
import { APIUserAbortError } from '@anthropic-ai/sdk'
import { isAbortError } from './errors.js'

test('recognizes SDK cancellations by class identity even with a mangled name', () => {
  const error = new APIUserAbortError()
  error.name = 'minified'
  expect(isAbortError(error)).toBe(true)
  expect(isAbortError(new Error('minified'))).toBe(false)
})
