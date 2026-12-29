import assert from 'node:assert/strict'
import { basename } from 'node:path'

export const assistantFileName = 'outside project study.pdf'
export const assistantQuestion = 'Can this rainfall event reach 35 mm in 24 hours?'
export const ordinaryPrompt = 'Reply to this ordinary message.'

export type AssistantFile = { path: string; data: string }

// No filesystem bridge: a single literal path returns a copy of the synthetic
// bytes already in the isolated page. Siblings and traversal never resolve.
export function assistantReader(file: AssistantFile) {
  assert.equal(basename(file.path), assistantFileName)
  const path = JSON.stringify(file.path).replaceAll('<', '\\u003c')
  const payload = JSON.stringify({ name: assistantFileName, data: file.data }).replaceAll('<', '\\u003c')
  return 'async path => path === ' + path + ' ? ' + payload + ' : null'
}

// Check the ordinary SDK's received prompts, independent of what the chat
// bubbles render. A leaked research turn, attachment or prompt prefix fails.
export function verifyAssistantHistory(raw: string) {
  const records = raw.split('\n').filter(Boolean).map(line => JSON.parse(line))
  assert.ok(!raw.includes(assistantFileName), 'Research path leaked to the ordinary transcript')
  assert.deepEqual(records.filter(row => row.type === 'user').map(row => row.message.content), [ordinaryPrompt])
  assert.ok(records.some(row => row.type === 'assistant' &&
    row.message.content?.some((block: { text?: string }) => block.text === 'Echo: ' + ordinaryPrompt)))
}
