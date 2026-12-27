import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { appendFile, link, mkdtemp, open, readFile, realpath, rm, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCompactBoundaryMessage } from '../../../utils/messages.js'
import { buildLargeToolResultMessage } from '../../../utils/toolResultStorage.js'
import { cleanMessagesForLogging } from '../../../utils/sessionStorage.js'
import * as historyReader from '../../../server/services/boundedSessionHistory.js'
import { VisibleTranscript } from './transcript.js'
import type { HistoryRow } from './history.js'

let root: string
let file: string
let transcript: VisibleTranscript
const signal = new AbortController().signal
const sessionId = 'our-session'
function row(uuid: string, parentUuid: string | null, content: unknown, type = 'user') {
  return {
    uuid, parentUuid, type, message: { content, id: 'provider.' + uuid }, gitBranch: 'main',
    sessionId, isSidechain: false, timestamp: '2020-01-01T00:00:00Z',
  }
}
const lines = (rows: object[]) => rows.map(item => JSON.stringify(item)).join('\r\n') + '\r\n'
const search = (query: string) => transcript.history.search({ sourceIds: [sessionId], limit: 5, query }).refs
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'context-history-')))
  file = join(root, 'session.jsonl')
  transcript = new VisibleTranscript(file, 'scope', sessionId, 'main')
})
afterEach(() => rm(root, { recursive: true, force: true }))

test('only the selected visible leaf, branch, session and main thread are accessible across a fork and restart', async () => {
  const start = row('a', null, 'visible_head')
  const old = row('b', 'a', 'old_only', 'assistant')
  const fork = row('c', 'a', 'fork_only', 'assistant')
  const extra = [
    { ...row('d', 'a', 'other_branch'), gitBranch: 'branch' },
    { ...row('e', 'a', 'other_session'), sessionId: 'not-us' },
    { ...row('f', 'a', 'other_agent'), agentId: 'child' },
    { ...row('g', 'a', 'other_side'), isSidechain: true },
  ]
  const original = lines([start, old, fork, ...extra])
  await writeFile(file, original)
  await transcript.refresh([start, old], signal)
  const group = transcript.history.groups[0]!
  expect(await transcript.verify(group, signal)).toBe(true)
  expect(search('old_only')).toHaveLength(1)
  expect(search('fork_only')).toBeEmpty()
  for (const entry of extra) {
    await transcript.refresh([entry], signal)
    expect(transcript.history.groups).toBeEmpty()
  }
  await transcript.refresh([start, fork], signal)
  expect(await transcript.verify(group, signal)).toBe(false)
  expect(search('old_only')).toBeEmpty()
  expect(search('fork_only')).toHaveLength(1)
  expect(search('visible_head')).toHaveLength(1)
  const revision = transcript.history.revision
  transcript = new VisibleTranscript(file, 'scope', sessionId, 'main')
  await transcript.refresh([start, fork], signal)
  expect(transcript.history.revision).toBe(revision)
  expect(await readFile(file, 'utf8')).toBe(original)
})

function notice(preview: string) {
  return buildLargeToolResultMessage({
    filepath: 'ignored/path', originalSize: preview.length, preview, hasMore: false, isJson: false,
  })
}

function externalRows(call: string, result: string, preview: string) {
  return [
    row(call, 'start', [{ type: 'tool_use', name: 'Read', id: 'shared' }], 'assistant'),
    { ...row(result, call, [{
      type: 'tool_result', tool_use_id: 'shared', content: notice(preview),
    }]), sourceToolAssistantUUID: call },
  ]
}

test('a tool file ID reused on a rewound fork cannot identify either result, including on restart', async () => {
  const start = row('start', null, 'inspect')
  const old = externalRows('oldCall', 'oldResult', 'old_only')
  const next = externalRows('newCall', 'newResult', 'new_only')
  await writeFile(file, lines([start, ...old]))
  const first = await transcript.refresh([start, ...old], signal)
  expect(first.tool('shared')?.notice).toBe(notice('old_only'))
  const prior = first.revision
  await appendFile(file, lines(next))
  // Even when the SDK leaf stays put, the filename is no longer unique.
  const oldView = await transcript.refresh([start, ...old], signal)
  expect(oldView.tool('shared')).toBeUndefined()
  expect(oldView.revision).not.toBe(prior)
  for (let i = 0; i < 2; i++) {
    if (i) transcript = new VisibleTranscript(file, 'scope', sessionId, 'main')
    const view = await transcript.refresh([start, ...next], signal)
    expect(view.tool('shared')).toBeUndefined()
    expect(search('old_only')).toBeEmpty()
    expect(search('new_only')).toHaveLength(1)
  }
})

test.each([
  { isSidechain: true, agentId: 'worker' },
  { cwd: 'outside' },
])('a hidden owner can disqualify the same file ID, but cannot supply text (%j)', async other => {
  const start = { ...row('start', null, 'inspect'), cwd: root }
  const pair = externalRows('current', 'result', 'shown_only').map(r => ({ ...r, cwd: root }))
  const hidden = externalRows('elsewhere', 'hidden', 'never_expose').map(r => ({ ...r, cwd: root, ...other }))
  await writeFile(file, lines([start, ...hidden, ...pair]))
  transcript = new VisibleTranscript(file, 'scope', sessionId, 'main', undefined, { cwd: root, detached: false })
  const view = await transcript.refresh([start, ...pair], signal)
  expect(search('never_expose')).toBeEmpty()
  expect(search('shown_only')).toHaveLength(1)
  expect(view.tool('shared')).toBeUndefined()
})

test('a repeated line and normal completion preserve a file binding, but a second result invalidates it', async () => {
  const start = row('start', null, 'inspect')
  const pair = externalRows('call', 'result', 'original')
  const rows = [start, ...pair]
  await writeFile(file, lines([...rows, ...pair]))
  const history = await transcript.refresh(rows, signal)
  const binding = history.tool('shared')?.binding
  expect(binding).toBeDefined()
  const end = row('answer', 'result', 'finished', 'assistant')
  await appendFile(file, lines([end]))
  expect(await transcript.refresh([...rows, end], signal)).toBe(history)
  expect(history.tool('shared')?.binding).toBe(binding)
  const alternate = externalRows('call', 'secondResult', 'original')[1]!
  await appendFile(file, lines([alternate]))
  const alternateView = await transcript.refresh([start, pair[0]!, alternate], signal)
  expect(alternateView.tool('shared')).toBeUndefined()
  expect(search('original')).toHaveLength(1)
})

test('a different physical call under the same UUID blocks only its own external output', async () => {
  const start = row('start', null, 'inspect')
  const pair = externalRows('call', 'result', 'visible')
  const changed = row('call', 'start', [{ type: 'tool_use', name: 'Other', id: 'shared' }], 'assistant')
  const rows = [
    start, ...pair,
    row('other', 'result', [{ type: 'tool_use', name: 'Read', id: 'otherId' }], 'assistant'),
    { ...row('otherResult', 'other', [{
      type: 'tool_result', tool_use_id: 'otherId', content: notice('other'),
    }]), sourceToolAssistantUUID: 'other' },
  ]
  await writeFile(file, lines([changed, ...rows]))
  const view = await transcript.refresh(rows, signal)
  expect(view.tool('shared')).toBeUndefined()
  expect(view.tool('otherId')?.notice).toBe(notice('other'))
  expect(view.incomplete).toBe(true)
  expect(search('visible')).toHaveLength(1)
})

test('oversized owner metadata disables external reads without discarding visible text', async () => {
  const start = row('start', null, 'inspect')
  const rows = [start, ...externalRows('call', 'result', 'visible')]
  const oversized = row('hidden', 'start', Array.from({ length: 257 }, (_, n) =>
    ({ type: 'tool_use', name: 'Read', id: 'other' + n })), 'assistant')
  await writeFile(file, lines([start, oversized, ...rows.slice(1)]))
  const view = await transcript.refresh(rows, signal)
  expect(view.incomplete).toBe(true)
  expect(view.tool('shared')).toBeUndefined()
  expect(search('visible')).toHaveLength(1)
})

test('uses complete lines and incremental suffixes only, never promotes a partial or dropped tail', async () => {
  expect((await transcript.refresh([], signal)).groups).toBeEmpty()
  const rows = [row('a', null, 'head'), row('b', 'a', 'reply', 'assistant')]
  await writeFile(file, lines(rows))
  const history = await transcript.refresh(rows, signal)
  const first = history.groups[0]!
  expect(await transcript.refresh(rows, signal)).toBe(history)
  await appendFile(file, lines([row('c', 'b', 'append')]))
  rows.push(row('c', 'b', 'append'))
  expect(await transcript.refresh(rows, signal)).toBe(history)
  expect(history.groups[0]).toBe(first)
  expect(await transcript.verify(first, signal)).toBe(true)
  const tail = row('d', 'c', 'not_yet', 'assistant')
  await appendFile(file, JSON.stringify(tail))
  await transcript.refresh([...rows, tail], signal)
  expect(search('not_yet')).toBeEmpty()
  await appendFile(file, '\n')
  await transcript.refresh([...rows, tail], signal)
  expect(search('not_yet')).toHaveLength(1)
  expect(await transcript.verify(transcript.history.groups.at(-1)!, signal)).toBe(true)
  await truncate(file, 0)
  expect(await transcript.current()).toBe(false)
  await transcript.refresh([...rows, tail], signal)
  expect(transcript.history.incomplete).toBe(true)
  expect(search('not_yet')).toBeEmpty()
})

test('logical compact history remains readable without treating the summary as a new user instruction', async () => {
  const start = row('a', null, 'exact_original')
  const boundary = { ...row('b', null, 'internal', 'system'), subtype: 'compact_boundary', logicalParentUuid: 'a' }
  const summary = { ...row('c', 'b', 'invented_summary'), isCompactSummary: true }
  const leaf = row('d', 'c', 'continue')
  await writeFile(file, lines([start, boundary, summary, leaf]))
  await transcript.refresh([boundary, summary, leaf], signal)
  expect(search('exact_original')).toHaveLength(1)
  expect(search('invented_summary')).toBeEmpty()
  expect(search('continue')).toHaveLength(1)
  await transcript.refresh([start], signal)
  expect(search('continue')).toBeEmpty()
})

test('native compact separates searchable ancestors from complete preserved SDK exchanges across restart and rewind', async () => {
  const initial = row('first', null, 'start')
  const old = [row('old', 'first', 'review'), row('oldA', 'old', 'OLD_071 ' + 'line '.repeat(250), 'assistant')]
  const keep = [row('keep', 'oldA', 'inspect'), row('keepA', 'keep', 'KEPT_072 ' + 'line '.repeat(250), 'assistant')]
  const before = [...old, ...keep, row('beforeEnd', 'keepA', 'more'), row('pre', 'beforeEnd', 'last')]
  const boundary = { ...row('cut', null, '', 'system'), subtype: 'compact_boundary', logicalParentUuid: 'pre' }
  const summary = { ...row('summary', 'cut', 'internal'), isCompactSummary: true }
  const after = [row('new', 'summary', 'today'), row('newA', 'new', 'data '.repeat(200), 'assistant'),
    row('recent', 'newA', 'more'), row('current', 'recent', 'last')]
  const pre = [initial, ...before]
  const sdk = [boundary, summary, ...keep, ...after]
  const canFold = (index: number) => transcript.history.canFold(transcript.history.groups[index]!)
  await writeFile(file, lines(pre))
  await transcript.refresh(pre, signal)
  expect(canFold(1)).toBe(true)
  await appendFile(file, lines([boundary, summary, ...after]))
  for (let i = 0; i < 2; i++) {
    if (i) transcript = new VisibleTranscript(file, 'scope', sessionId, 'main')
    const history = await transcript.refresh(sdk, signal)
    expect(canFold(1)).toBe(false)
    expect(canFold(2)).toBe(true)
    expect(history.canFold(history.groups.at(-3)!)).toBe(true)
    expect(search('OLD_071')).toHaveLength(1)
    expect(await transcript.verify(history.groups[1]!, signal)).toBe(true)
  }
  const revision = transcript.history.revision
  const edited = { ...keep[1]!, message: { content: 'different contents under the same ID' } }
  await transcript.refresh([boundary, summary, keep[0]!, edited, ...after], signal)
  expect(canFold(2)).toBe(false)
  await transcript.refresh(sdk, signal)
  expect(canFold(2)).toBe(true)
  await transcript.refresh([boundary, summary, keep[0]!, old[1]!, ...after], signal)
  expect(canFold(2)).toBe(false)
  expect(transcript.history.revision).not.toBe(revision)
  await transcript.refresh(sdk, signal)
  expect(canFold(2)).toBe(true)
  const extra = row('extra', 'current', 'one more')
  await appendFile(file, lines([extra]))
  await transcript.refresh([...sdk, extra], signal)
  expect(canFold(1)).toBe(false)
  expect(canFold(2)).toBe(true)
  await transcript.refresh(pre, signal)
  expect(canFold(1)).toBe(true)

  // A preserved suffix is not logged twice. A following message may still
  // point to its original tail rather than the new boundary or summary.
  const following = [{ ...after[0]!, parentUuid: 'keepA' }, ...after.slice(1)]
  await writeFile(file, lines([...pre, boundary, summary]))
  const preserved = [boundary, summary, ...keep]
  const short = await transcript.refresh(preserved, signal)
  expect(canFold(1)).toBe(false)
  expect(canFold(2)).toBe(false)
  await appendFile(file, lines(following))
  expect(await transcript.refresh([...preserved, ...following], signal)).toBe(short)
  expect(canFold(1)).toBe(false)
  expect(canFold(2)).toBe(true)
  transcript = new VisibleTranscript(file, 'scope', sessionId, 'main')
  await transcript.refresh([...preserved, ...following], signal)
  expect(canFold(1)).toBe(false)
  expect(canFold(2)).toBe(true)
})

test('parallel tool siblings rejoin through the existing conversation-chain repair', async () => {
  const user = row('p', null, 'pair')
  const call = (id: string, parent: string) => ({
    ...row(id, parent, null, 'assistant'), message: { id: 'msg', content: [{ type: 'tool_use', name: 'Read', id }] },
  })
  const result = (id: string) => ({
    ...row('r' + id, id, [{ type: 'tool_result', tool_use_id: id, content: 'exact_' + id }]),
    sourceToolAssistantUUID: id,
  })
  const leaf = row('end', 'ra', 'both results', 'assistant')
  const rows = [user, call('a', 'p'), call('b', 'a'), result('a'), result('b'), leaf]
  const alternative = [user, rows[1]!, call('c', 'a'), rows[3]!, result('c'), leaf]
  await writeFile(file, lines([...rows, alternative[2]!, alternative[4]!]))
  await transcript.refresh(rows, signal)
  expect(search('exact_b')).toHaveLength(1)
  expect(transcript.history.tool('a')?.name).toBe('Read')
  expect(transcript.history.tool('b')?.name).toBe('Read')
  expect(await transcript.verify(transcript.history.groups[0]!, signal)).toBe(true)
  await transcript.refresh(rows.slice(0, 2), signal)
  expect(search('exact_a')).toBeEmpty()
  expect(search('exact_b')).toBeEmpty()
  expect(transcript.history.tool('b')).toBeUndefined()
  // Re-selecting the same leaf without its optional siblings must not reuse
  // recovered results from another SDK view just because the file is unchanged.
  await transcript.refresh(rows, signal)
  await transcript.refresh([user, rows[1]!, rows[3]!, leaf], signal)
  expect(search('exact_a')).toHaveLength(1)
  expect(search('exact_b')).toBeEmpty()

  // Equal length, same parent walk, different parallel members. Neither an
  // unchanged file nor a normal append proves the old SDK sibling is visible.
  await transcript.refresh(rows, signal)
  const previous = transcript.history.groups[0]!
  await transcript.refresh(alternative, signal)
  expect(search('exact_c')).toHaveLength(1)
  expect(search('exact_b')).toBeEmpty()
  expect(transcript.history.tool('b')).toBeUndefined()
  expect(await transcript.verify(previous, signal)).toBe(false)
  const appended = row('again', 'end', 'continue')
  await appendFile(file, lines([appended]))
  await transcript.refresh([...rows, appended], signal)
  expect(search('exact_b')).toHaveLength(1)
  expect(search('exact_c')).toBeEmpty()
})

test('rejects an edited middle record on exact read even if the file also grew', async () => {
  const input = [row('a', null, 'x'.repeat(7000)), row('b', 'a', 'private_111'), row('c', 'b', 'y'.repeat(7000))]
  const original = lines(input)
  await writeFile(file, original)
  await transcript.refresh(input, signal)
  const group = transcript.history.groups[1]!
  const fd = await open(file, 'r+')
  try { await fd.write(Buffer.from('private_222'), 0, 11, original.indexOf('private_111')) }
  finally { await fd.close() }
  await appendFile(file, lines([row('d', 'c', 'appended')]))
  expect(await transcript.verify(group, signal)).toBe(false)
  await unlink(file)
  await expect(transcript.current()).rejects.toThrow()
})

test('an appended tail cannot conceal a reparented successor in the middle', async () => {
  const a = row('a', null, 'x'.repeat(7000))
  const b = row('b', 'a', 'private_original')
  const c = row('c', 'b', 'link')
  const d = row('d', 'c', 'y'.repeat(7000))
  const e = row('e', 'd', 'new')
  const original = lines([a, b, c, d])
  await writeFile(file, original)
  await transcript.refresh([a, b, c, d], signal)
  const old = transcript.history.groups[1]!
  const changed = { ...c, parentUuid: 'a' }
  const fd = await open(file, 'r+')
  try { await fd.write(Buffer.from(JSON.stringify(changed)), 0, JSON.stringify(changed).length, original.indexOf(JSON.stringify(c))) }
  finally { await fd.close() }
  await appendFile(file, lines([e]))
  expect(await transcript.verify(old, signal)).toBe(false)
  await transcript.refresh([a, changed, d, e], signal)
  expect(search('private_original')).toBeEmpty()
  expect(await transcript.verify(old, signal)).toBe(false)
})

test('a session that aged out cannot expose an old reference before the cleanup sweep', async () => {
  const head = row('u', null, 'expired')
  await writeFile(file, lines([head]))
  let retained = true
  const history = new VisibleTranscript(file, 'scope', sessionId, 'main', () => retained)
  const view = await history.refresh([head], signal)
  const group = view.groups[0]!
  expect(await history.verify(group, signal)).toBe(true)
  retained = false
  expect(await history.current()).toBe(false)
  await expect(history.refresh([head], signal)).rejects.toThrow()
})

test('fails closed for non-regular targets, broken records, cancellation and missing parents', async () => {
  const a = row('u', 'missing', 'user')
  await writeFile(file, 'bad\n' + lines([a]))
  await transcript.refresh([a], signal)
  expect(transcript.history.incomplete).toBe(true)
  const invalid = { ...row('v', 'u', null), message: null }
  await appendFile(file, lines([invalid]))
  await expect(transcript.refresh([invalid as unknown as HistoryRow], signal)).rejects.toThrow()
  await expect(transcript.refresh([], AbortSignal.abort())).rejects.toThrow()
  await link(file, join(root, 'duplicate'))
  await expect(transcript.refresh([a], signal)).rejects.toThrow()
})

test('a normal metadata append between the bounded read and validation does not revoke a live session', async () => {
  const start = row('a', null, 'first')
  const answer = row('b', 'a', 'original', 'assistant')
  await writeFile(file, lines([start, answer]))
  const initial = await transcript.refresh([start, answer], signal)
  const first = initial.groups[0]
  const next = row('c', 'b', 'later')
  await appendFile(file, lines([next]))
  const original = historyReader.streamBoundedHistory
  const read = spyOn(historyReader, 'streamBoundedHistory').mockImplementationOnce(async (...args) => {
    const result = await original(...args)
    await appendFile(file, lines([{ type: 'last-prompt', sessionId, lastPrompt: 'metadata only' }]))
    return result
  })
  try {
    const refreshed = await transcript.refresh([start, answer, next], signal)
    expect(read).toHaveBeenCalledTimes(2)
    expect(refreshed.groups[0]).toBe(first)
    expect(search('later')).toHaveLength(1)
    expect(search('metadata')).toBeEmpty()
  } finally {
    read.mockRestore()
  }
})

test('a large inline image does not sever the history chain or become searchable text', async () => {
  const first = row('head', null, 'before_media_fact')
  const big = row('picture', 'head', [
    { type: 'text', text: 'my caption' },
    { type: 'image', source: { type: 'base64', data: 'opaque_media_data_' + 'A'.repeat(historyReader.HISTORY_RECORD_BYTES) } },
  ])
  const reply = row('after', 'picture', 'after_media_fact', 'assistant')
  await writeFile(file, lines([first, big, reply]))
  await transcript.refresh([first, big, reply], signal)
  expect(search('before_media_fact')).toHaveLength(1)
  expect(search('after_media_fact')).toHaveLength(1)
  expect(search('opaque_media_data_')).toBeEmpty()
  expect(search('caption')).toHaveLength(1)
  expect(transcript.history.groups).toHaveLength(2)
  for (const group of transcript.history.groups) expect(await transcript.verify(group, signal)).toBe(true)
  const next = row('new', 'after', 'still incremental')
  await appendFile(file, lines([next]))
  const original = transcript.history.groups[0]
  await transcript.refresh([first, big, reply, next], signal)
  expect(transcript.history.groups[0]).toBe(original)
  expect(search('before_media_fact')).toHaveLength(1)
})

test('the semantic record ceiling stops at an unknown ancestor instead of crossing a hidden branch', async () => {
  const first = row('head', null, 'unreachable_before_oversize')
  const opaque = row('large', 'head', 'x'.repeat(historyReader.HISTORY_SEMANTIC_RECORD_BYTES))
  const leaf = row('leaf', 'large', 'visible_after_oversize')
  await writeFile(file, lines([first, opaque, leaf]))
  await transcript.refresh([leaf], signal)
  expect(search('unreachable_before_oversize')).toBeEmpty()
  expect(search('visible_after_oversize')).toHaveLength(1)
  expect(transcript.history.incomplete).toBe(true)
})

const boundary = (uuid: string, logicalParentUuid: string) => ({
  ...row(uuid, null, 'Conversation compacted', 'system'),
  subtype: 'compact_boundary', logicalParentUuid, compactMetadata: { trigger: 'auto', preTokens: 65000 },
})

function parallelRows(extra = 1) {
  const call = (id: string, parent: string) => ({
    ...row(id, parent, null, 'assistant'), message: { id: 'provider', content: [{ type: 'tool_use', name: 'Read', id }] },
  })
  const result = (id: string) => ({
    ...row('r' + id, id, [{ type: 'tool_result', tool_use_id: id, content: 'only_' + id }]),
    sourceToolAssistantUUID: id,
  })
  const base = [row('p', null, 'start'), call('a', 'p'), result('a'), row('end', 'ra', 'done', 'assistant')]
  const calls = Array.from({ length: extra }, (_, i) => 'b' + i)
  const rows = [base[0]!, base[1]!, ...calls.map(id => call(id, 'a')), base[2]!, ...calls.map(result), base[3]!]
  return { rows, base, hidden: [call('other', 'a'), result('other')] }
}

test('a new boundary carries only the selected parallel members across another compact and a restart', async () => {
  const { rows, base, hidden } = parallelRows()
  const initial = lines([...rows, ...hidden])
  await writeFile(file, initial)
  const original = (await transcript.refresh(rows, signal)).groups[0]!
  const first = boundary('first', 'end')
  const emitted = transcript.boundary(Object.freeze(first), rows)
  expect(emitted).not.toBe(first)
  expect(emitted).toMatchObject({ ...first, contextParallel: { version: 1, members: ['b0', 'rb0'] } })
  expect(JSON.stringify(emitted)).not.toContain('only_')
  const post = [emitted, { ...row('summary', 'first', 'not_original'), isCompactSummary: true }, row('q', 'summary', 'next')]
  await appendFile(file, lines(post))
  const check = async (messages: HistoryRow[]) => {
    const history = await transcript.refresh(messages, signal)
    expect(search('only_b0')).toHaveLength(1)
    expect(search('only_other')).toBeEmpty()
    expect(history.tool('b0')?.key).toBe(original.key)
    expect(await transcript.verify(history.group(original.key)!, signal)).toBe(true)
  }
  await check(post)
  const second = boundary('second', 'q')
  expect(transcript.boundary(second, post)).toBe(second)
  const latest = [second, row('follow', 'second', 'followup')]
  await appendFile(file, lines(latest))
  transcript = new VisibleTranscript(file, 'scope', sessionId, 'main')
  await check(latest)
  await transcript.refresh(base, signal)
  expect(search('only_b0')).toBeEmpty()
  expect(search('only_other')).toBeEmpty()
  expect(search('followup')).toBeEmpty()
  expect(await readFile(file, 'utf8')).toBe(initial + lines(post) + lines(latest))
})

test('old or damaged boundary metadata never expands a parent walk into a hidden fork', async () => {
  const { rows, base, hidden } = parallelRows()
  const initial = lines([...rows, ...hidden])
  await writeFile(file, initial)
  await transcript.refresh(rows, signal)
  const first = boundary('first', 'end')
  expect(transcript.boundary(first, base)).toBe(first)
  const emitted = transcript.boundary(first, rows)
  const proof = (emitted as HistoryRow & { contextParallel: object }).contextParallel
  for (const candidate of [
    first,
    { ...first, contextParallel: null },
    { ...first, contextParallel: { ...proof, version: 2 } },
    { ...first, contextParallel: { ...proof, members: ['other', 'rother'] } },
    { ...emitted, uuid: 'different' },
    { ...emitted, logicalParentUuid: 'ra' },
  ]) {
    await writeFile(file, initial + lines([candidate]))
    transcript = new VisibleTranscript(file, 'scope', sessionId, 'main')
    await transcript.refresh([candidate], signal)
    expect(search('only_a')).toHaveLength(1)
    expect(search('only_b0')).toBeEmpty()
    expect(search('only_other')).toBeEmpty()
  }
  for (const [source, scope] of [[initial.replace('only_b0', 'rewritten'), 'scope'], [initial, 'other']] as const) {
    await writeFile(file, source + lines([emitted]))
    transcript = new VisibleTranscript(file, scope, sessionId, 'main')
    const history = await transcript.refresh([emitted], signal)
    expect(history.incomplete).toBe(true)
    expect(history.tool('b0')).toBeUndefined()
    expect(search('rewritten')).toBeEmpty()
    expect(search('only_b0')).toBeEmpty()
  }
})

test('an unlogged compact tail uses the last persisted system edge and leaves explicit pivots alone', async () => {
  const start = row('u', null, 'original_fact')
  const answer = row('a', 'u', 'answer', 'assistant')
  const system = { ...row('s', 'a', 'event', 'system'), subtype: 'local_command' }
  const ephemeral: HistoryRow = { uuid: 'temp', type: 'attachment', attachment: { type: 'date_change', newDate: '2025-06-30' } }
  const progress = { uuid: 'progress', type: 'progress' }
  const view = [start, answer, system, ephemeral, progress]
  await writeFile(file, lines(view.slice(0, 3)))
  await transcript.refresh(view, signal)
  for (const parent of ['temp', 'a', 'missing']) {
    const pivot = boundary('manual', parent)
    expect(transcript.boundary(pivot, view)).toBe(pivot)
  }
  const fresh = Object.freeze(boundary('trimmed', 'progress'))
  const corrected = transcript.boundary(fresh, view)
  expect(corrected).toMatchObject({ ...fresh, logicalParentUuid: 's' })
  expect(transcript.boundary(fresh, [])).toBe(fresh)
  expect(transcript.boundary(fresh, [...view.slice(0, 2), { ...system, uuid: 'missing' }, progress])).toBe(fresh)
  const post = [corrected, row('next', 'trimmed', 'new_prompt')]
  await appendFile(file, lines(post))
  transcript = new VisibleTranscript(file, 'scope', sessionId, 'main')
  await transcript.refresh(post, signal)
  expect(search('original_fact')).toHaveLength(1)
  expect(transcript.history.groups[0]!.rows.at(-1)!.uuid).toBe('s')
})

test('oversized member sets do not persist a partial proof', async () => {
  const { rows } = parallelRows(129)
  await writeFile(file, lines(rows))
  await transcript.refresh(rows, signal)
  const first = boundary('large', 'end')
  expect(transcript.boundary(first, rows)).toBe(first)
})

test('the SDK boundary factory and actual logging filter agree on a transient attachment after a parallel result', async () => {
  const { rows, hidden } = parallelRows()
  const temp = { type: 'attachment', uuid: crypto.randomUUID(), attachment: { type: 'date_change', newDate: '2025-06-30' } } as const
  const view = [...rows, temp]
  const logged = cleanMessagesForLogging(view)
  expect(logged.at(-1)?.uuid).toBe('end')
  await writeFile(file, lines([...logged, ...hidden]))
  await transcript.refresh(view, signal)
  const original = createCompactBoundaryMessage('auto', 70000, temp.uuid)
  const result = transcript.boundary(original, view)
  expect(original.logicalParentUuid).toBe(temp.uuid)
  expect(result).toMatchObject({ logicalParentUuid: 'end', contextParallel: { members: ['b0', 'rb0'] } })
  const stored = { ...result, parentUuid: null, sessionId, gitBranch: 'main', isSidechain: false }
  const post = [stored, { ...row('summary', stored.uuid, 'summary'), isCompactSummary: true }]
  await appendFile(file, lines(post))
  transcript = new VisibleTranscript(file, 'scope', sessionId, 'main')
  await transcript.refresh(post, signal)
  expect(search('only_a')).toHaveLength(1)
  expect(search('only_b0')).toHaveLength(1)
  expect(search('only_other')).toBeEmpty()
})

test('a return to the same branch can follow opaque parent links without reusing their text or tool pairs', async () => {
  const scoped = 'v1.' + 'a'.repeat(64)
  const hidden = 'v1.' + 'b'.repeat(64)
  const project = { cwd: root, detached: true }
  const open = () => new VisibleTranscript(file, scoped.slice(3), sessionId, 'HEAD', undefined, project)
  const from = (uuid: string, parent: string | null, label: string, contextScope?: string, type = 'user') => ({
    ...row(uuid, parent, label, type), cwd: root, gitBranch: 'HEAD', contextScope,
  })
  const start = from('start', null, 'keepFirstPrompt', scoped)
  const answer = from('answer', 'start', 'keepFirstValue', scoped, 'assistant')
  const older = from('sibling', 'answer', 'notInChain', scoped)
  const plain = from('plain', 'answer', 'legacyNoRevision')
  const foreign = from('other', 'plain', 'otherSecret', hidden)
  const bound = from('back', 'other', 'nowVerified', scoped)
  const tail = from('last', 'back', 'lastAnswer', scoped, 'assistant')
  const head = [start, answer, older, plain]
  await writeFile(file, lines(head))
  transcript = open()
  await transcript.refresh([plain], signal)
  const first = search('keepFirstValue')
  expect(first).toHaveLength(1)
  expect(search('legacyNoRevision')).toBeEmpty()
  expect(transcript.history.incomplete).toBe(true)
  await appendFile(file, lines([foreign, bound, tail]))
  await transcript.refresh([plain, foreign, bound, tail], signal)
  expect(search('keepFirstValue')).toEqual(first)
  expect(search('lastAnswer')).toHaveLength(1)
  expect(search('notInChain')).toBeEmpty()
  expect(search('otherSecret')).toBeEmpty()
  expect(JSON.stringify(transcript.history.groups)).not.toContain('otherSecret')
  expect(await transcript.verify(transcript.history.owner(first[0]!)!, signal)).toBe(true)
  transcript = open()
  await transcript.refresh([tail], signal)
  expect(search('keepFirstValue')).toEqual(first)
  // A new physical record cannot bridge a different project or session.
  for (const invalid of [{ cwd: join(root, 'foreign') }, { sessionId: 'other' }, { isSidechain: true },
    { agentId: 'another' }, { contextScope: 'v2.unsupported' }, { parentUuid: 'gone' }]) {
    await writeFile(file, lines([...head, { ...foreign, ...invalid }, bound, tail]))
    transcript = open()
    await transcript.refresh([tail], signal)
    expect(search('keepFirstValue')).toBeEmpty()
    expect(search('otherSecret')).toBeEmpty()
    expect(search('lastAnswer')).toHaveLength(1)
  }
})
