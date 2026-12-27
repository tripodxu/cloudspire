import { describe, expect, test } from 'bun:test'
import type { Tool, Tools } from '../Tool.js'
import {
  createAssistantMessage,
  createUserMessage,
  normalizeMessagesForAPI,
} from './messages.js'

function history(names: string[]) {
  return [
    createAssistantMessage({
      content: names.map((name, i) => ({
        type: 'tool_use' as const, id: 'q' + i, name, input: { i },
      })),
    }),
    createUserMessage({
      content: names.map((_, i) => ({
        type: 'tool_result' as const, tool_use_id: 'q' + i, content: 'ok',
      })),
    }),
  ]
}

function replay(names: string[], tools: Tools) {
  const [message] = normalizeMessagesForAPI(history(names), tools)
  if (message?.type !== 'assistant') throw Error('lost tool calls')
  return message.message.content.map(block => {
    if (block.type !== 'tool_use') throw Error('unexpected block')
    return block.name
  })
}

describe('history tool lookup', () => {
  test('first tool wins across canonical names and aliases with exact casing', () => {
    const first = { name: 'First', aliases: ['second', 'Shared', 'Legacy'] } as Tool
    const second = { name: 'second', aliases: ['First', 'Shared', 'legacy'] } as Tool
    const names = ['First', 'second', 'Shared', 'Legacy', 'legacy', 'LEGACY', '__proto__']
    expect(replay(names, [first, second])).toEqual([
      'First', 'First', 'First', 'First', 'second', 'LEGACY', '__proto__',
    ])
    expect(replay(names, [second, first])).toEqual([
      'second', 'second', 'second', 'First', 'second', 'LEGACY', '__proto__',
    ])
  })

  test('reads current availability and aliases on each replay', () => {
    const aliases = ['Old']
    const tools = [{ name: 'New', aliases } as Tool]
    const names = ['Old', 'Moved', 'Old']
    expect(replay(names, tools)).toEqual(['New', 'Moved', 'New'])
    aliases[0] = 'Moved'
    expect(replay(names, tools)).toEqual(['Old', 'New', 'Old'])
    tools.pop()
    expect(replay(names, tools)).toEqual(names)
  })

  test('aliases resolve calls without advertising extra available tool references', () => {
    const calls = history(['Legacy', 'Legacy'])[0]!
    const results = createUserMessage({
      content: ['q0', 'q1'].map(tool_use_id => ({
        type: 'tool_result' as const, tool_use_id,
        content: [{ type: 'tool_reference' as const, tool_name: 'Legacy' }],
      })),
    })
    const [message, response] = normalizeMessagesForAPI([calls, results], [
      { name: 'New', aliases: ['Legacy'] } as Tool,
    ])
    expect(message?.message.content).toMatchObject([{ name: 'New' }, { name: 'New' }])
    expect(response?.type).toBe('user')
    expect(JSON.stringify(response?.message.content)).not.toContain('Legacy')
  })

  test('long histories bound alias reads and ordinary text needs none', () => {
    let reads = 0
    const tools = Array.from({ length: 160 }, (_, i) => ({
      name: 'Tool' + i,
      get aliases() {
        reads++
        return ['OldName' + i]
      },
    } as Tool))
    normalizeMessagesForAPI([createUserMessage({ content: 'plain' })], tools)
    expect(reads).toBe(0)
    const ids = Array.from({ length: 128 }, (_, i) => 159 - i % 31)
    expect(replay(ids.map(i => 'OldName' + i), tools)).toEqual(ids.map(i => 'Tool' + i))
    expect(reads).toBeLessThanOrEqual(tools.length * 3)
  })
})
