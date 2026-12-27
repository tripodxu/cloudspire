import { expect, test } from 'bun:test'
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TaskStatus } from '../../Task.js'
import type { ToolUseContext } from '../../Tool.js'
import {
  _setSymlinkCapableForTest, cleanupTaskOutput, getTaskOutput, initTaskOutputAsSymlink,
} from '../../utils/task/diskOutput.js'
import { TaskOutputTool } from './TaskOutputTool.js'

const privateText = 'synthetic-sidechain-measurement'
const progress = {
  toolUseCount: 3, tokenCount: 87, summary: privateText, lastActivity: { input: privateText },
}

// Exercise the Windows fallback for systems without symlinks. Deliberately
// use a real nonempty backing file so falling through to the reader is visible.
async function withTranscript(run: (id: string, path: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'task-result-'))
  const path = join(dir, 'child.jsonl')
  const id = 'a' + crypto.randomUUID()
  writeFileSync(path, JSON.stringify({ type: 'tool_result', content: privateText }) + '\n')
  _setSymlinkCapableForTest(false)
  try {
    await initTaskOutputAsSymlink(id, path)
    expect(await getTaskOutput(id)).toContain(privateText)
    await run(id, path)
  } finally {
    _setSymlinkCapableForTest(undefined)
    await cleanupTaskOutput(id)
    unlinkSync(path)
    rmdirSync(dir)
  }
}

async function retrieve(id: string, status: TaskStatus, fields: object = {}, block = false) {
  let state = { tasks: { [id]: {
    id, status, description: 'Compare forecasts', type: 'local_agent', notified: false,
    prompt: 'Report skill', progress, ...fields,
  } } }
  const context = {
    abortController: new AbortController(),
    getAppState: () => state,
    setAppState: (apply: (s: typeof state) => typeof state) => { state = apply(state) },
  } as unknown as ToolUseContext
  const { data } = await TaskOutputTool.call({ task_id: id, block, timeout: 0 }, context,
    async () => { throw Error('No other tools expected') }, {} as Parameters<typeof TaskOutputTool.call>[3])
  const xml = TaskOutputTool.mapToolResultToToolResultBlockParam(data, 'call').content
  return { data, xml, notified: state.tasks[id]!.notified }
}

test('a local agent status never becomes an excerpt of its working transcript', () => withTranscript(async id => {
  for (const status of ['pending', 'running', 'failed', 'killed', 'completed'] as const) {
    const final = status !== 'pending' && status !== 'running'
    const fields = status === 'failed' ? { error: 'Provider unavailable' } : {}
    const { data, xml, notified } = await retrieve(id, status, fields)
    expect(data.retrieval_status).toBe(final ? 'success' : 'not_ready')
    expect(data.task?.status).toBe(status)
    expect(notified).toBe(final)
    expect(JSON.stringify({ data, xml })).not.toContain(privateText)
    expect(data.task?.result).toBeUndefined()
    if (status === 'failed') expect(xml).toContain('<error>Provider unavailable</error>')
    if (status === 'running') {
      expect(xml).toContain('3 tool calls')
      expect(xml).toContain('87 tokens')
    }
  }
  const stalled = await retrieve(id, 'running', { progress: undefined }, true)
  expect(stalled.data.retrieval_status).toBe('timeout')
  expect(stalled.notified).toBeFalse()
  expect(stalled.xml).not.toContain('<output>')
  expect(stalled.data.task?.output).toBe('')
}))

test('only completed assistant text is delivered, including for tool-only or stale results', () => withTranscript(async id => {
  const hidden = { type: 'tool_use', input: { query: privateText } }
  const result = { content: [{ type: 'text', text: 'Checked.' }, hidden, { type: 'text', text: 'Below threshold.' }] }
  const completed = await retrieve(id, 'completed', { result }, true)
  expect(completed.data.task).toMatchObject({ result: 'Checked.\nBelow threshold.', output: 'Checked.\nBelow threshold.' })
  expect(completed.xml).toContain('Below threshold.')
  expect(completed.notified).toBeTrue()
  for (const unavailable of [await retrieve(id, 'killed', { result }),
    await retrieve(id, 'completed', { result: { content: [hidden] } })]) {
    expect(unavailable.data.task?.result).toBeUndefined()
    expect(unavailable.xml).not.toContain('<output>')
    expect(JSON.stringify(unavailable)).not.toContain(privateText)
  }
  expect(JSON.stringify(completed)).not.toContain(privateText)
}))

test('an oversized final reply never points at a child transcript as its full answer', () => withTranscript(async (id, path) => {
  const result = { content: [{ type: 'text', text: 'x'.repeat(170_000) + 'Final finding.' }] }
  const { xml } = await retrieve(id, 'completed', { result })
  expect(xml).toContain('Truncated')
  expect(xml).toContain('Final finding.')
  expect(xml).not.toContain(path)
  expect(xml).not.toContain('child.jsonl')
}))

test('shell logs and exit codes remain available on explicit request', async () => {
  const taskOutput = { getStdout: async () => 'one row', getStderr: () => 'bad unit' }
  const { data, xml } = await retrieve('b-shell', 'failed', {
    type: 'local_bash', result: { code: 2 }, shellCommand: { taskOutput },
  })
  expect(data.task).toMatchObject({ exitCode: 2, output: 'one row\nbad unit' })
  expect(xml).toContain('<exit_code>2</exit_code>')
  expect(xml).toContain('bad unit')
})
