import { expect, test } from 'bun:test'
import { Children, isValidElement, type ReactNode } from 'react'

function renderedMessages(tree: ReactNode, component: unknown) {
  const messages: unknown[] = []
  function visit(node: ReactNode) {
    Children.forEach(node, child => {
      if (!isValidElement<{ children?: ReactNode; message?: unknown }>(child)) return
      if (child.type === component) messages.push(child.props.message)
      else visit(child.props.children)
    })
  }
  visit(tree)
  return messages
}

test('tool registration defers the message renderer but preserves skill progress and agent results', async () => {
  const path = require.resolve('../components/Message.tsx')
  await import('../tools.js')
  const skill = await import('./SkillTool/UI.js')
  const agent = await import('./AgentTool/UI.js')
  const { createAssistantMessage } = await import('../utils/messages.js')
  const options = { tools: [], verbose: false, theme: 'dark' as const }
  const initializing = skill.renderToolUseProgressMessage([], options)
  expect(initializing).toBeDefined()
  expect(Boolean(require.cache[path])).toBe(false)

  const rows = Array.from({ length: 4 }, (_, index) => {
    const message = createAssistantMessage({ content: 'progress ' + index })
    return {
      type: 'progress', uuid: message.uuid, timestamp: message.timestamp, toolUseID: 'skill',
      data: { type: 'skill_progress', agentId: 'worker', prompt: 'run', message },
    }
  }) as Parameters<typeof skill.renderToolUseProgressMessage>[0]
  const progress = skill.renderToolUseProgressMessage(rows, options)
  const { Message } = await import('../components/Message.js')
  expect(renderedMessages(progress, Message)).toEqual(rows.slice(1).map(row => row.data.message))
  const verbose = skill.renderToolUseProgressMessage(rows, { ...options, verbose: true })
  expect(renderedMessages(verbose, Message)).toEqual(rows.map(row => row.data.message))

  const agentRows = rows.map(row => ({
    ...row, data: { ...row.data, type: 'agent_progress' },
  })) as Parameters<typeof agent.renderToolUseProgressMessage>[0]
  const cards = agent.renderToolUseProgressMessage(agentRows, options)
  expect(renderedMessages(cards, Message)).toEqual(rows.slice(1).map(row => row.data.message))
  const transcript = agent.renderToolUseProgressMessage(agentRows, { ...options, isTranscriptMode: true })
  expect(renderedMessages(transcript, Message)).toEqual(rows.map(row => row.data.message))
  const compact = agent.renderToolUseProgressMessage(agentRows, { ...options, terminalSize: { rows: 1, columns: 40 } })
  expect(renderedMessages(compact, Message)).toHaveLength(0)

  const result = agent.renderToolResultMessage({
    status: 'completed', agentId: 'worker', content: [], prompt: 'task',
    totalToolUseCount: 2, totalDurationMs: 1200, totalTokens: 400,
    usage: {
      input_tokens: 300, output_tokens: 100, cache_creation_input_tokens: null,
      cache_read_input_tokens: null, server_tool_use: null, service_tier: null, cache_creation: null,
    },
  }, [], options)
  const messages = renderedMessages(result, Message)
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatchObject({
    type: 'assistant',
    message: { content: [{ type: 'text', text: expect.stringContaining('Done (2 tool uses') }] },
  })
})
