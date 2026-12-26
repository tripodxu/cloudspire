import { expect, it, vi } from 'vitest'
import type { UIMessage } from '../types/chat'
import * as budget from './chatHistoryBudget'
import { historyCacheBytes } from './chatHistoryCache'

const row = (id: number, text = 'row'): UIMessage => ({ type: 'assistant_text', id: String(id), content: text, timestamp: id })
const total = (rows: UIMessage[]) => rows.reduce((sum, message) => sum + budget.retainedMessageBytes(message), 0)

it('counts a streamed edit between unchanged rows without reading the entire budget again', () => {
  const before = { messages: Array.from({ length: 4096 }, (_, i) => row(i)) }
  const originalSize = historyCacheBytes(before)
  const next = { messages: before.messages.slice() }
  next.messages[4080] = row(4080, '新增🙂')
  const read = vi.spyOn(budget, 'retainedMessageBytes')
  try {
    expect(historyCacheBytes(next, before)).toBe(originalSize + 2)
    expect(read).toHaveBeenCalledTimes(2)
    expect(historyCacheBytes(before, next)).toBe(originalSize)
    expect(read).toHaveBeenCalledTimes(2)
  } finally {
    read.mockRestore()
  }
})

it('counts inserted, removed, reordered and repeated rows exactly like a cold history load', () => {
  const rows = Array.from({ length: 50 }, (_, i) => row(i, 'x'.repeat(i)))
  const extra = row(14, 'changed')
  let previous = { messages: rows }
  for (const messages of [
    rows.slice(), [...rows, extra, extra], [extra, ...rows, extra, extra], rows, rows.slice(1),
    rows.slice(0, 24), rows.slice().reverse(), rows.map((_, i) => row(i, 'new')), [], rows, [],
  ]) {
    const next = { messages }
    expect(historyCacheBytes(next, previous)).toBe(total(messages))
    previous = next
  }
})
