import { expect, test } from 'bun:test'
import { compareHot, distribution, returnedRead, wireSummary } from './meter.js'

test('the nearest-rank p95 gate uses every pair and never relaxes the limit', () => {
  const before = Array.from({ length: 50 }, () => 10)
  const after = before.map((value, index) => index > 46 ? 12.01 : value)
  expect(compareHot(before, after).passed).toBeFalse()
  expect(compareHot(before, before.map(n => n + 2)).passed).toBeTrue()
  expect(compareHot(before.map(() => 100), before.map(() => 103)).limitMs).toBe(3)
  expect(distribution([5, 4, 3, 2, 1])).toEqual({ n: 5, p50: 3, p95: 5, max: 5 })
  expect(() => compareHot(before, after.slice(1))).toThrow()
  expect(() => compareHot(before.slice(1), after.slice(1))).toThrow()
  expect(() => distribution([NaN])).toThrow()
})

test('transport comparisons preserve cache breakpoints, order, and arbitrary user content', () => {
  const fixture = (dir: string, nonce: string) => ({
    system: [{ text: 'x-anthropic-billing-header: cch=' + nonce + ';' }, { text: dir }], messages: [{ content: 'cch=0aba3' }],
    tools: [{ name: 'A' }, { name: 'B', cache_control: { type: 'ephemeral' } }],
  })
  const input = fixture('C:\\test', 'abcd1')
  const sum = wireSummary(input, [['C:\\test', '<cwd>']])
  expect(wireSummary(fixture('/tmp/x', 'cd431'), [['/tmp/x', '<cwd>']])).toEqual(sum)
  expect(wireSummary({ ...input, tools: [...input.tools].reverse() }, []).cachePoints).not.toEqual(sum.cachePoints)
  expect(wireSummary({ ...input, messages: [{ content: 'cch=0aba4' }] }, []).messages).not.toEqual(sum.messages)
  const similar = wireSummary({ system: [{ text: 'C:\\test2 cch=0aba3;' }] }, [['C:\\test', '<cwd>']])
  expect(similar).toEqual(wireSummary({ system: [{ text: 'C:\\test2 cch=0aba3;' }] }, []))
  expect(similar).not.toEqual(wireSummary({ system: [{ text: 'C:\\test2 cch=0aba4;' }] }, []))
})

test('the tool sample must come from this turn and a successful matching tool result', () => {
  const result = { type: 'tool_result', tool_use_id: 'read-2', content: 'body' }
  const previous = { role: 'user', content: [result] }
  const check = (part: Partial<typeof result> & { is_error?: boolean }) => returnedRead({
    messages: [previous, { role: 'user', content: [{ ...result, ...part }] }],
  }, 'read-2', 'body')
  expect(check({})).toBeTrue()
  expect(check({ tool_use_id: 'other' })).toBeFalse()
  expect(check({ content: 'unchanged' })).toBeFalse()
  expect(check({ is_error: true })).toBeFalse()
  expect(check({ type: 'text' })).toBeFalse()
  expect(returnedRead({ messages: [previous, { role: 'assistant', content: [result] }] }, 'read-2', 'body')).toBeFalse()
})
