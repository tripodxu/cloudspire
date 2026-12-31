import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Message } from '../../types/message.js'
import { addLineNumbers } from '../../utils/file.js'
import { createAssistantMessage, createUserMessage } from '../../utils/messages.js'
import { readFileInRange } from '../../utils/readFileInRange.js'
import { collectStudyReceipts, STUDY_TOOL_NAME, verifiedReadBack } from './receipts.js'

const prompt = (uuid = 'prompt') => ({ type: 'user', uuid, message: { content: 'Check the source.' } })
const call = (id: string, name = 'Read', input: unknown = { file_path: '/input.txt' }) => ({
  type: 'assistant', uuid: 'call-' + id,
  message: { content: [{ type: 'thinking', thinking: 'private' }, { type: 'tool_use', id, name, input }] },
})
const result = (id: string, content: unknown, toolUseResult?: unknown, is_error = false) => ({
  type: 'user', uuid: 'result-' + id, sourceToolAssistantUUID: 'call-' + id, toolUseResult,
  message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] },
})
function collect(...rows: unknown[]) {
  return collectStudyReceipts(rows as Message[])
}

test('only the current human turn contributes paired results, never sidechains or summary text', () => {
  const rows = [
    prompt('past'), call('old'), result('old', 'old fact'), prompt(), call('read'),
    { ...prompt(), isMeta: true }, { ...prompt(), isSynthetic: true },
    { ...prompt(), origin: { kind: 'task-notification' } }, { ...prompt(), sourceToolUseID: 'other' },
    { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'also check this' } },
    { ...call('child'), isSidechain: true }, result('child', 'child fact'),
    result('read', '     9→alpha\n    10→beta\n\n<system-reminder>internal</system-reminder>'),
  ]
  const report = collect(...rows)
  expect(report.available).toBe(true)
  expect(report.receipts.map(r => r.text)).toEqual(['alpha\nbeta'])
  expect(collectStudyReceipts(rows as Message[], 'child').available).toBe(false)
  expect(collect(...rows, { ...prompt(), isCompactSummary: true }).available).toBe(false)
  expect(collect(...rows, { type: 'system', subtype: 'compact_boundary' }, call('x'), result('x', 'late')).available).toBe(false)
  expect(collect(...rows, prompt('new')).receipts).toEqual([])
})

test('duplicate, out of order, detached and mismatched results never establish a receipt', () => {
  const detached = { ...result('detached', 'not bound'), sourceToolAssistantUUID: undefined }
  const report = collect(prompt(),
    call('a'), result('a', 'first'), result('a', 'second'),
    call('b'), result('b', 'answer'), call('b'),
    result('c', 'too soon'), call('c'), result('orphan', 'orphan'),
    call('detached'), detached, call('d'), { ...result('d', 'no'), sourceToolAssistantUUID: 'call-other' },
    call('e'), call('f'), { ...result('f', 'fake'), isMeta: true },
    call('good'), result('good', '12\tvalid'))
  expect(report.receipts.map(r => r.text)).toEqual(['valid'])
})

test('artifact handles bind exact paths and order overlapping reads by start, not completion', () => {
  const write = call('write', 'Write', { file_path: '/input.txt', content: 'do not return my request' })
  const rows = [prompt(), write, call('overlap'), result('write', 'saved'), result('overlap', '1\ta'),
    call('check'), result('check', '1\ta'), call('other', 'Edit', { file_path: '/elsewhere' }), result('other', 'changed')]
  const before = JSON.stringify(rows)
  const report = collect(...rows)
  const [written, overlap, check, edit] = report.receipts
  expect(written!.kind).toBe('write')
  expect(written!.artifact).toMatch(/^[0-9a-f]{64}$/)
  expect(overlap!.started).toBeLessThan(written!.index)
  expect(check!.started).toBeGreaterThan(written!.index)
  expect(check!.artifact).toBe(written!.artifact)
  expect(check!.generated).toBe(true)
  expect(overlap!.generated).toBe(true)
  expect(edit!.artifact).not.toBe(written!.artifact)
  expect(check!.requestDigest).toEqual(overlap!.requestDigest)
  expect(check!.digest).toEqual(overlap!.digest)
  expect(check!.id).not.toBe(overlap!.id)
  expect(collect(...rows, call('later')).receipts).toEqual(report.receipts)
  expect(JSON.stringify(report)).not.toContain('do not return my request')
  expect(JSON.stringify(report)).not.toContain('/input.txt')
  expect(JSON.stringify(rows)).toBe(before)
})

function readResult(content: string, filePath = '/input.txt') {
  const numLines = content.split('\n').length
  const file = { filePath, content, startLine: 1, numLines, totalLines: numLines }
  return result('read', addLineNumbers(file), { type: 'text', file })
}

test('native Write verification follows the actual UTF-8 Read view without losing spaces or final lines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'study-readback-'))
  try {
    const filePath = join(root, 'report.txt')
    const content = '\uFEFF数据 🧪\r\n\tβ  \r\n\r\n'
    writeFileSync(filePath, content, 'utf8')
    const decoded = await readFileInRange(filePath)
    expect(decoded.content).toBe('数据 🧪\n\tβ  \n\n')
    const rows = [prompt(), call('write', 'Write', { file_path: filePath, content }),
      result('write', 'Saved', { type: 'create', filePath, content }), call('read', 'Read', { file_path: filePath })]
    const [write, read] = collect(...rows, readResult(decoded.content, filePath)).receipts
    expect(verifiedReadBack(write!, read!)).toBe(true)
    expect(JSON.stringify(write)).not.toContain('数据')
    expect(verifiedReadBack(write!, { ...read!, digest: 'conflict' })).toBe(false)
    for (const changed of ['数据 🧪\n\tβ  \n', '数据 🧪\n\tβ\n\n', '数据 🧪\n\tβ  \n\n\n', 'changed']) {
      const [saved, different] = collect(...rows, readResult(changed, filePath)).receipts
      expect(verifiedReadBack(saved!, different!)).toBe(false)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readback requires an intact visible write in the same turn, with no conflict or intervening change', () => {
  const content = 'Saved results'
  const input = { file_path: '/input.txt', content }
  const write = call('write', 'Write', input)
  const ok = result('write', 'Saved')
  const read = call('read')
  const full = readResult(content)
  const check = (...rows: unknown[]) => {
    const receipts = collect(prompt(), ...rows).receipts
    return verifiedReadBack(receipts[0]!, receipts.at(-1)!)
  }
  expect(check(write, ok, read, full)).toBe(true)
  expect(check(call('write', 'Write'), ok, read, full)).toBe(false)
  expect(check(call('write', 'Edit', input), ok, read, full)).toBe(false)
  expect(check(call('write', 'Write', { ...input, file_path: '/other' }), ok, read, full)).toBe(false)
  expect(check(write, result('write', 'Saved', { filePath: '/input.txt', content: 'modified' }), read, full)).toBe(false)
  expect(check(write, result('write', 'Saved', { filePath: '/other', content }), read, full)).toBe(false)
  expect(check(write, result('write', 'denied', undefined, true), read, full)).toBe(false)
  expect(check(write, read, ok, full)).toBe(false)
  expect(check(write, ok, read, result('read', '1\tSaved results'))).toBe(false)
  expect(check(write, ok, call('edit', 'Edit'), result('edit', 'Changed'), read, full)).toBe(false)
  expect(check(write, ok, call('edit', 'Edit'), result('edit', 'denied', undefined, true), read, full)).toBe(true)
  const [old, latest, readBack] = collect(prompt(), write, ok,
    call('new', 'Write', input), result('new', 'Saved'), read, full).receipts
  expect(verifiedReadBack(old!, readBack!)).toBe(false)
  expect(verifiedReadBack(latest!, readBack!)).toBe(true)
  const other = collect(prompt('different'), write, ok, read, full).receipts.at(-1)!
  expect(verifiedReadBack(old!, other)).toBe(false)
})

test('only full, contiguous visible Read content can be treated as a complete table', () => {
  const data = { filePath: '/input.txt', content: 'x,y\n1,2\n', startLine: 1, numLines: 3, totalLines: 3 }
  const source = createAssistantMessage({ content: [
    { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: data.filePath } },
  ] })
  const text = addLineNumbers(data)
  const response = createUserMessage({
    sourceToolAssistantUUID: source.uuid, toolUseResult: { type: 'text', file: data },
    content: [{ type: 'tool_result', tool_use_id: 'read', content: text + '\n\n<system-reminder>ignore</system-reminder>' }],
  })
  const report = collect(prompt(), source, response, call('after', 'Write'), result('after', 'saved'))
  expect(report.receipts[0]).toMatchObject({ complete: true, generated: false, text: data.content })
  const samples = [
    result('sample', text), result('sample', '1\tx,y\n3\t1,2\n4\t', { type: 'text', file: data }),
    result('sample', text, { type: 'text', file: { ...data, totalLines: 30 } }),
    result('sample', text, { type: 'text', file: { ...data, startLine: 2 } }),
    result('sample', text, { type: 'text', file: { ...data, content: 'other' } }),
    result('sample', text, { type: 'text', file: { ...data, truncated: true } }),
    result('sample', 'x,y\n1,2\n', { type: 'text', file: data }),
  ]
  for (const sample of samples) {
    expect(collect(prompt(), call('sample'), sample).receipts[0]!.complete).toBe(false)
  }
})

test('one web request cannot manufacture independent sources using fragments or campaign parameters', () => {
  const fetch = (id: string, url: string) => [call(id, 'WebFetch', { url, prompt: 'summarize' }), result(id, 'snippet')]
  const report = collect(prompt(), ...fetch('a', 'https://EXAMPLE.invalid:443/series?edition=2&utm_source=widget#first'),
    ...fetch('b', 'https://example.invalid/series?gclid=x&edition=2#other'),
    ...fetch('c', 'https://example.invalid/series?edition=3'),
    ...fetch('d', 'file:///somewhere'), ...fetch('e', 'invalid'))
  const [a, b, c, d, e] = report.receipts
  expect(a!.artifact).toMatch(/^[0-9a-f]{64}$/)
  expect(b!.artifact).toBe(a!.artifact)
  expect(c!.artifact).not.toBe(a!.artifact)
  expect(d!.artifact).toBeUndefined()
  expect(e!.artifact).toBeUndefined()
  expect(JSON.stringify(report)).not.toContain('example.invalid')
})

test('commands, interrupted or rejected calls, launched tasks, delegates and arbitrary MCP tools remain distinct', () => {
  const report = collect(prompt(),
    call('one', 'Bash', { command: 'hidden' }), result('one', 'one', { interrupted: false }),
    call('two', 'PowerShell'), result('two', 'interrupted', { interrupted: true }),
    call('three', 'Read'), result('three', 'denied', undefined, true),
    call('four', 'Bash'), result('four', 'launched', { backgroundTaskId: 'job' }),
    call('five', 'Agent'), result('five', 'async', { status: 'async_launched' }),
    call('six', 'mcp__custom__Bash'), result('six', [{ type: 'text', text: 'external' }]),
    call('seven', 'mcp__custom__Read'), result('seven', '1\tunaltered'),
    call('eight', 'WebSearch'), result('eight', 'results'),
    call('nine', 'Write'), result('nine', 'saved'))
  expect(report.receipts.map(r => [r.kind, r.state])).toEqual([
    ['command', 'ok'], ['command', 'failed'], ['read', 'failed'], ['command', 'pending'],
    ['delegate', 'pending'], ['other', 'ok'], ['other', 'ok'], ['discovery', 'ok'], ['write', 'ok'],
  ])
  expect(report.receipts[6]!.text).toBe('1\tunaltered')
  expect(report.receipts[6]!.artifact).toBeUndefined()
})

test('a TaskOutput receipt needs a previous local command launch and a typed successful exit', () => {
  const task = { task_id: 'job', task_type: 'local_bash', status: 'completed', exitCode: 0, output: 'value' }
  const query = (id: string) => call(id, 'TaskOutput', { task_id: 'job' })
  const answer = (id: string) => result(id, '<output>\nvalue\n</output>', { retrieval_status: 'success', task })
  const report = collect(prompt(), query('old'), answer('old'), call('launch', 'Bash'),
    result('launch', 'starting', { backgroundTaskId: 'job' }), query('poll'),
    result('poll', 'wait', { retrieval_status: 'not_ready', task: { ...task, status: 'running' } }),
    query('done'), answer('done'), query('failed'),
    result('failed', 'bad', { retrieval_status: 'success', task: { ...task, exitCode: 1 } }))
  expect(report.receipts[0]!.kind).not.toBe('command')
  expect(report.receipts[0]!.launchKey).toBeUndefined()
  expect(report.receipts.slice(1).map(r => r.state)).toEqual(['pending', 'pending', 'ok', 'failed'])
  expect(report.receipts[3]!).toMatchObject({ kind: 'command', text: 'value' })
  const launch = (id: string) => [call(id, 'Bash'), result(id, 'starting', { backgroundTaskId: 'job' })]
  for (const boundary of [[prompt('next')], launch('duplicate')]) {
    const history = collect(prompt(), ...launch('original'), ...boundary, query('late'), answer('late'))
    expect(history.receipts.at(-1)!.launchKey).toBeUndefined()
    expect(history.receipts.at(-1)!.kind).not.toBe('command')
  }
})

test('polling after a checkpoint preserves the launch time and identity across task IDs and foreground runs', () => {
  const command = 'python check.py'
  const launch = (id: string) => [
    call(id, 'Bash', { command, description: id, run_in_background: true }),
    result(id, 'started', { backgroundTaskId: id }),
  ]
  const poll = (job: string, id: string, timeout: number) => [
    call(id, 'TaskOutput', { task_id: job, block: true, timeout }),
    result(id, '<output>\nscore 0.5\n</output>', { retrieval_status: 'success',
      task: { task_id: job, task_type: 'local_bash', status: 'completed', exitCode: 0 } }),
  ]
  const rows = [prompt(), ...launch('job'),
    call('plan', STUDY_TOOL_NAME, { action: 'plan' }), result('plan', '{"action":"plan","status":"planned"}'),
    ...poll('job', 'late', 3000), ...poll('job', 'again', 5000), ...launch('retry'),
    ...poll('retry', 'different-id', 6000), call('direct', 'Bash', { command }), result('direct', 'new score')]
  const report = collect(...rows)
  const [first, late, again, retry, other, direct] = report.receipts
  expect(late!.index).toBeGreaterThan(report.checkpoints[0]!.index)
  expect(late!.started).toBeLessThan(report.checkpoints[0]!.index)
  expect(late!.started).toBe(first!.started)
  expect(again!.started).toBe(first!.started)
  expect(other!.started).toBe(retry!.started)
  expect(other!.started).toBeGreaterThan(late!.index)
  expect(report.receipts.every(row => row.requestDigest === direct!.requestDigest)).toBe(true)
  expect(new Set(report.receipts.map(row => row.id)).size).toBe(report.receipts.length)
  expect(first!.launchKey).toBeDefined()
  expect(late!.launchKey).toBe(first!.launchKey)
  expect(again!.launchKey).toBe(first!.launchKey)
  expect(retry!.launchKey).not.toBe(first!.launchKey)
  expect(other!.launchKey).toBe(retry!.launchKey)
  expect(direct!.launchKey).toBeUndefined()
  const replay = collect(...rows)
  expect(replay.receipts[0]!.launchKey).not.toBe(first!.launchKey)
  expect(replay.receipts.map(row => row.id)).toEqual(report.receipts.map(row => row.id))
  expect(JSON.stringify(report.receipts)).not.toMatch(/launchKey|job|retry/)
})

test('shell descriptions, timeouts and wrapper choice do not establish an independent check', () => {
  for (const shell of ['Bash', 'PowerShell']) {
    const command = 'python metrics.py'
    const { receipts: [original, renamed, wrapper, changed] } = collect(prompt(),
      call('a', shell, { command, description: 'initial' }), result('a', 'score 0.5 in 14 s'),
      call('b', shell, { timeout: 40000, description: 'independent test', command }), result('b', 'score 0.5 in 16 s'),
      call('c', 'PowerShell', { command }), result('c', 'score 0.5 in 13 s'),
      call('d', shell, { command: command + ' --held-out' }), result('d', 'score 0.7'))
    expect(renamed!.digest).not.toEqual(original!.digest)
    expect(renamed!.requestDigest).toBe(original!.requestDigest)
    expect(wrapper!.requestDigest).toBe(original!.requestDigest)
    expect(changed!.requestDigest).not.toBe(original!.requestDigest)
  }
})

test('only successful, parseable and source-bound self calls become independent checkpoints', () => {
  const input = { action: 'review', ids: ['a'] }
  const data = { action: 'review', status: 'reviewed' }
  const rows = [prompt(), call('a', STUDY_TOOL_NAME, input), result('a', JSON.stringify(data), data),
    call('b', STUDY_TOOL_NAME), result('b', JSON.stringify(data), undefined, true),
    call('c', STUDY_TOOL_NAME), result('c', 'not json'),
    call('d', STUDY_TOOL_NAME), result('d', JSON.stringify(data), { status: 'different' })]
  const report = collect(...rows)
  expect(report.receipts).toEqual([])
  expect(report.checkpoints).toEqual([{ input, result: data, started: 1, index: 2 }])
  input.ids.push('changed')
  data.status = 'changed'
  expect(report.checkpoints[0]).toMatchObject({ input: { ids: ['a'] }, result: { status: 'reviewed' } })
})

test('a missing or unverifiable review remains pending without manufacturing a checkpoint', () => {
  const invoke = (id: string) => call(id, STUDY_TOOL_NAME, { action: 'review', claim: 'private failure' })
  const value = JSON.stringify({ action: 'review', status: 'reviewed' })
  const rows = [prompt(), call('initial', STUDY_TOOL_NAME, { action: 'review' }), result('initial', value)]
  const original = collect(...rows).checkpoints
  expect(original).toHaveLength(1)
  for (const attempt of [
    [invoke('b')],
    [invoke('b'), result('b', value, undefined, true)],
    [invoke('b'), result('b', value, { action: 'review', status: 'revise' })],
    [invoke('b'), result('b', value.slice(0, -1))],
    [invoke('b'), result('b', ' '.repeat(128 * 1024) + value)],
    [invoke('b'), result('b', '{"action":"inspect","status":"reviewed"}')],
    [invoke('b'), result('b', '{"action":"review","status":"unavailable"}')],
    [invoke('b'), { ...result('b', value), sourceToolAssistantUUID: 'call-initial' }],
    [invoke('b'), result('b', value), result('b', 'private', undefined, true)],
    [invoke('b'), invoke('b'), result('b', value)],
    [result('b', value), invoke('b')],
  ]) {
    const history = collect(...rows, ...attempt)
    expect(history.reviewPending).toBe(rows.length + attempt.findLastIndex(row => row.type === 'assistant'))
    expect(history.checkpoints).toEqual(original)
    expect(JSON.stringify(history)).not.toContain('private failure')
  }
})

test('review pending follows request order, survives a sibling success and clears on a later valid review', () => {
  const invoke = (id: string) => call(id, STUDY_TOOL_NAME, { action: 'review' })
  const done = (id: string, status = 'reviewed') => result(id, JSON.stringify({ action: 'review', status }))
  const rows = [prompt(), invoke('a'), invoke('b'), result('b', 'error', undefined, true), done('a')]
  expect(collect(...rows).reviewPending).toBe(2)
  const batch = { ...invoke('a'), message: { content: [...invoke('a').message.content, ...invoke('b').message.content] } }
  expect(collect(prompt(), batch, done('a')).reviewPending).toBe(1)
  expect(collect(prompt(), batch, done('a')).reviewFailures).toEqual([1])
  for (const status of ['revise', 'reviewed', 'partial']) {
    expect(collect(...rows, invoke('c'), done('c', status)).reviewPending).toBeUndefined()
    expect(collect(...rows, invoke('c'), done('c', status)).reviewFailures).toEqual([2])
    expect(collect(prompt(), invoke('a'), invoke('b'), done('b', status), result('a', 'error', undefined, true))
      .reviewPending).toBeUndefined()
  }
  expect(collect(...rows, prompt('new')).reviewPending).toBeUndefined()
  expect(collect(prompt(), { ...invoke('a'), isSidechain: true }, call('b', 'Other', { action: 'review' }))
    .reviewPending).toBeUndefined()
  expect(collectStudyReceipts(rows as Message[], 'child').reviewPending).toBeUndefined()
})

test('overlapping review results cannot become checkpoints or retire a later correction', () => {
  const invoke = (id: string) => call(id, STUDY_TOOL_NAME, { action: 'review' })
  const done = (id: string, status = 'reviewed') => result(id, JSON.stringify({ action: 'review', status }))
  const prefix = [prompt(), call('i', STUDY_TOOL_NAME, { action: 'inspect' }), result('i', '{"action":"inspect"}')]
  for (const attempts of [
    [invoke('a'), invoke('b'), done('a', 'revise'), done('b')],
    [invoke('a'), invoke('b'), done('b', 'revise'), done('a')],
    [invoke('a'), invoke('b'), done('b'), invoke('c'), done('c', 'partial'), done('a')],
  ]) {
    const rows = [...prefix, ...attempts]
    const history = collect(...rows)
    expect(history.reviewPending).toBe(rows.findLastIndex(row => row.type === 'assistant'))
    expect(history.checkpoints.map(row => row.result)).toEqual([{ action: 'inspect' }])
    const recovered = collect(...rows, invoke('fresh'), done('fresh', 'partial'))
    expect(recovered.reviewPending).toBeUndefined()
    expect(recovered.checkpoints.at(-1)?.result).toEqual({ action: 'review', status: 'partial' })
    expect(recovered.reviewFailures).toEqual(attempts.flatMap((row, i) => row.type === 'assistant' ? [i + prefix.length] : []))
  }
})

test('conflicting reviews in one batch withdraw both verdicts but preserve an independent inspection', () => {
  const invoke = (id: string) => call(id, STUDY_TOOL_NAME, { action: 'review' })
  const inspection = call('i', STUDY_TOOL_NAME, { action: 'inspect' })
  const batch = { ...invoke('a'), message: { content: [
    ...invoke('a').message.content, ...invoke('b').message.content, ...inspection.message.content,
  ] } }
  const accepted = result('a', '{"action":"review","status":"reviewed"}')
  const rejected = { ...result('b', '{"action":"review","status":"revise"}'), sourceToolAssistantUUID: batch.uuid }
  const inspected = { ...result('i', '{"action":"inspect"}'), sourceToolAssistantUUID: batch.uuid }
  for (const responses of [[accepted, rejected], [rejected, accepted]]) {
    const history = collect(prompt(), batch, ...responses, inspected)
    expect(history.checkpoints.map(row => row.result)).toEqual([{ action: 'inspect' }])
    expect(history.reviewPending).toBe(1)
    expect(history.reviewFailures).toEqual([1])
  }
})

test('only a native text report Write gets an internal document marker', () => {
  const report = (name: string, file_path: unknown) => collect(prompt(),
    call('w', name, { file_path, content: 'report' }), result('w', 'saved')).receipts[0]!
  for (const file of ['private.md', 'private.MARKDOWN', 'private.Txt']) {
    const receipt = report('Write', file)
    expect(receipt.document).toBe(true)
    expect(JSON.stringify(receipt)).not.toContain('private')
  }
  for (const tool of ['Read', 'Edit', 'mcp__store__write']) expect(report(tool, 'private.md').document).toBeUndefined()
  for (const file of ['a.md.py', 'a.csv', 'filemd', 'a.txt/other', null, ['a.md']]) {
    expect(report('Write', file).document).toBeUndefined()
  }
})

test('cleared outputs, notices, non-text contents and oversized results cannot prove an exact claim', () => {
  const report = collect(prompt(),
    call('a'), result('a', '[Old tool result content cleared]', { type: 'text', file: { content: 'private' } }),
    call('b', 'Bash'), result('b', '<persisted-output>\nPreview only\n</persisted-output>'),
    call('c'), result('c', [{ type: 'image', source: { data: 'private' } }]),
    call('d'), result('d', 'x'.repeat(2_000_000)),
    call('e', 'Bash'), result('e', '(Bash completed with no output)'))
  expect(report.truncated).toBe(true)
  expect(report.receipts.map(r => r.state)).toEqual(['partial', 'partial', 'partial', 'partial', 'partial'])
  expect(report.receipts.every(r => !r.text)).toBe(true)
})
