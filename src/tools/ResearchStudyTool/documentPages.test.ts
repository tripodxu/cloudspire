import { createHash } from 'node:crypto'
import { expect, test } from 'bun:test'
import type { Message } from '../../types/message.js'
import { collectStudyReceipts } from './receipts.js'
import { auditLink, studySources, usable } from './sources.js'
import { runStudyAction } from './study.js'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const name = 'private-table.tsv'
const tool = 'mcp__example__obtain'
const table = '位置🌐\tref\test\nA\t1\t2\nB\t2\t4'
function page(body: string, offset = 0, next: number | null = null, change = {}) {
  return { name, sha256: digest(body), offset, next, text: body.slice(offset, next ?? undefined), ...change }
}
const first = page(table, 0, 4)
const middle = page(table, 4, 15)
const last = page(table, 15)

function session() {
  const rows: unknown[] = [{ type: 'user', uuid: 'request', message: { content: 'Check the observations.' } }]
  const history = () => collectStudyReceipts(rows as Message[])
  function pair(toolName: string, input: object, value: unknown, error = false, started?: number) {
    const id = String(rows.length)
    const block = { type: 'tool_use', name: toolName, id, input }
    const uuid = 'a' + (started ?? id)
    if (started === undefined) rows.push({ type: 'assistant', uuid, message: { content: [block] } })
    else (rows[started] as { message: { content: object[] } }).message.content.push(block)
    rows.push({ type: 'user', uuid: 'r' + id, sourceToolAssistantUUID: uuid, message: { content: [
      { type: 'tool_result', tool_use_id: id, content: typeof value === 'string' ? value : JSON.stringify(value), is_error: error },
    ] } })
  }
  const run = (input: Parameters<typeof runStudyAction>[0]) => runStudyAction(input, rows as Message[])
  const plan = { action: 'plan' as const, purpose: 'analysis' as const, objectives: [
    { id: 'a', question: 'Do they agree?', test: 'Compare paired rows', alternative: 'Selection bias' },
  ] }
  pair('ResearchStudy', plan, run(plan))
  function add(value: unknown, options: { tool?: string, failed?: boolean, parallel?: boolean } = {}) {
    pair(options.tool ?? tool, {}, value, options.failed, options.parallel ? 3 : undefined)
    return history().receipts.at(-1)!.id
  }
  const sources = () => studySources(history().receipts)
  return { run, add, sources }
}

test('only the last ordered UTF-16 page supplies the full original, its quote and its paired calculation', () => {
  const s = session()
  const start = s.add(first)
  const other = s.add(page('An independent document.', 0, null, { name: 'second.md' }))
  const mid = s.add(middle)
  const end = s.add(last)
  const sources = s.sources()
  expect(usable(sources.get(other))).toBe(true)
  for (const id of [start, mid]) expect(usable(sources.get(id))).toBe(false)
  expect(sources.get(end)).toMatchObject({ kind: 'read', complete: true, text: table, sourceHash: digest(table).slice(0, 12) })
  expect(auditLink({ id: end, quote: '位置🌐\tref' }, sources)).toMatchObject({ id: end, start: 0 })
  const analysis = (source: string) => s.run({ action: 'analyze', objective: 'a', source, columns: { reference: 'ref', estimate: 'est' } })
  expect(analysis(start).status).toBe('revise')
  expect(analysis(end)).toMatchObject({ status: 'computed', statistics: { rows: 2, paired: { mae: 1.5 } } })
  const inspection = JSON.stringify(s.run({ action: 'inspect' }))
  expect(inspection).not.toContain(name)
  expect(inspection).not.toContain('位置')
  expect(inspection).not.toContain(digest(table))
})

test('two connectors can interleave pages of distinct same-named documents', () => {
  const s = session()
  const other = { tool: 'mcp__other__obtain' }
  const revised = table.replace('B\t2\t4', 'B\t2\t3')
  s.add(first)
  s.add(page(revised, 0, 4), other)
  const one = s.add(page(table, 4))
  const two = s.add(page(revised, 4), other)
  expect(s.sources().get(one)).toMatchObject({ kind: 'read', text: table })
  expect(s.sources().get(two)).toMatchObject({ kind: 'read', text: revised })
  expect(usable(s.sources().get(one))).toBe(true)
  expect(usable(s.sources().get(two))).toBe(true)
  const correction = s.add(page(revised, 0, 4))
  expect(usable(s.sources().get(one))).toBe(false)
  expect(s.sources().get(one)?.supersededAt).toBe(s.sources().get(correction)!.index)
  expect(usable(s.sources().get(two))).toBe(true)
})

test('a failed page on another connector cannot interrupt an open chain or fill its missing page', () => {
  const s = session()
  s.add(first)
  s.add(middle, { tool: 'mcp__other__obtain', failed: true })
  s.add(middle)
  const complete = s.add(last)
  expect(usable(s.sources().get(complete))).toBe(true)
  const mixed = session()
  mixed.add(first)
  mixed.add(middle, { tool: 'mcp__example__fetch' })
  mixed.add(last)
  expect([...mixed.sources().values()].some(usable)).toBe(false)
})

test('a discontinuity cannot be bridged by a valid tail or an overlapping call', () => {
  for (const interrupt of [
    [first], [middle, middle], [last], [page(table, 3, 4)], [page(table, 5, 8)],
    [{ ...middle, next: 14 }], [{ ...middle, next: 4, text: '' }], [{ ...middle, sha256: digest('other') }],
    [{ ...middle, kind: 'context' }], [{ ...middle, truncated: true }], ['{"name":'],
  ]) {
    const s = session()
    s.add(first)
    for (const value of interrupt) s.add(value)
    s.add(middle)
    s.add(last)
    expect([...s.sources().values()].some(usable)).toBe(false)
  }
  for (const options of [{ failed: true }, { parallel: true }, { tool: 'mcp__other__obtain' }]) {
    const s = session()
    s.add(first)
    s.add(middle, options)
    if (options.failed) s.add(middle)
    s.add(last)
    expect([...s.sources().values()].some(usable)).toBe(false)
  }
})

test('rejects missing pages, incorrect digest, split surrogate pairs and oversized UTF-8 assemblies', () => {
  const large = '测'.repeat(43_691)
  for (const events of [
    [first, middle], [middle, last], [first, middle, { ...last, text: last.text + '!' }],
    [first, middle, { ...last, name: name + ' ' }], [page(table, 0, 3), page(table, 3)],
    [page(large, 0, 24000), page(large, 24000)],
  ]) {
    const s = session()
    for (const event of events) s.add(event)
    expect([...s.sources().values()].some(usable)).toBe(false)
  }
})

test('a 128 KiB original can span multiple requests but its intermediate results stay ineligible', () => {
  const s = session()
  const body = '测'.repeat(43_690) + 'ab'
  expect(Buffer.byteLength(body)).toBe(128 * 1024)
  const part = (offset: number, next: number | null) => s.add(page(body, offset, next, { kind: 'input' }))
  const ids = [part(0, 12_000), part(12_000, 24_000), part(24_000, 36_000), part(36_000, null)]
  const sources = s.sources()
  expect(ids.map(id => usable(sources.get(id)))).toEqual([false, false, false, true])
  expect(sources.get(ids[3]!)?.sourceHash).toBe(digest(body).slice(0, 12))
})

test('a partial new version invalidates earlier reads and a fresh chain can recover only its own evidence', () => {
  const s = session()
  const old = s.add(page(table))
  const revised = table.replace('B\t2\t4', 'B\t2\t3')
  s.add(page(revised, 0, 4))
  expect(usable(s.sources().get(old))).toBe(false)
  const fresh = s.add(page(revised, 4))
  expect(usable(s.sources().get(fresh))).toBe(true)
  const restored = s.add(page(table))
  expect(usable(s.sources().get(old))).toBe(false)
  expect(usable(s.sources().get(fresh))).toBe(false)
  expect(usable(s.sources().get(restored))).toBe(true)
})

test('preserve legacy and typed single documents but exclude explicit contextual, derived and truncated content', () => {
  for (const kind of [undefined, 'input', 'article', 'document']) {
    const s = session()
    const id = s.add(page(table, 0, null, { kind }))
    expect(usable(s.sources().get(id))).toBe(true)
  }
  for (const flag of [
    ...['context', 'review', 'draft', 'generated', 'output'].map(kind => ({ kind })),
    { generated: true }, { context: true }, { review: true }, { draft: true }, { output: true },
    { isGenerated: true }, { truncated: true }, { truncatedByBytes: true },
    { outputText: table }, { contextText: table }, { sha256: digest('different') },
  ]) {
    const s = session()
    const id = s.add(page(table, 0, null, flag))
    expect(usable(s.sources().get(id))).toBe(false)
  }
})
