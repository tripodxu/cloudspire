import { webcrypto } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEvidenceRef } from '../../../../../src/services/research/evidence'
import type { UIMessage } from '@/types/chat'
import { studyPages } from './studyPages'

beforeAll(() => vi.stubGlobal('crypto', webcrypto))
afterAll(() => vi.unstubAllGlobals())

const user: UIMessage = { type: 'user_text', id: 'turn', content: '核对图表', timestamp: 0 }
const sourceId = 'paper-a'
const revision = 'pdf-v2'
const title = 'Rainfall forecast comparison'

function pair(id: string, input: object, data: object, image = false): UIMessage[] {
  const text = JSON.stringify({ untrustedPaperData: data })
  return [
    { id, type: 'tool_use', toolName: 'ResearchLibrary', toolUseId: id, input, timestamp: 1 },
    { id: id + '-result', type: 'tool_result', toolUseId: id, isError: false, timestamp: 2,
      content: image ? [{ type: 'text', text }, { type: 'image', source: { get data() { throw Error('Read image bytes') } } }] : text },
  ]
}
const entry = { sourceId, sourceRevision: revision, citation: { title }, workId: 'work-a', revision: 'catalog-v1' }
const catalog = pair('catalog', { action: 'catalog' }, { records: [entry] })
function excerpt(quote: string, section: string, page: number, change = {}) {
  const unit = { kind: 'paper' as const, sourceId, revision, scopeId: 'project', text: quote,
    unitId: 'page.' + page + '.part.2', ...change }
  const ref = createEvidenceRef(unit, 0, quote.length)
  return { ref, quote, section, page, paragraph: 2, method: 'text', truncated: false }
}
const chart = excerpt('图 1a 降雨量 🌧', 'figure', 4)
const table = excerpt('Table 2. Mean errors', 'table', 5)
const pages = (...rows: UIMessage[]) => studyPages([user, ...catalog, ...rows], user.id)
const read = (data: object = chart, options = {}, id = 'read') =>
  pair(id, { action: 'read', sourceId, ...options }, { records: [data] })
const resolve = pair('resolve', { action: 'resolve', ref: table.ref }, { status: 'verified', ...table })
const expected = { title, page: 4, section: 'figure', quote: chart.quote, revision }

it('opens only current, directly read or resolved chart text and de-duplicates the same quote', async () => {
  const mixed = pair('read', { action: 'read', sourceId }, { records: [chart, excerpt('Other text', 'body', 3), table] })
  expect(await pages(...mixed, ...resolve)).toEqual([expected,
    { title, page: 5, section: 'table', quote: table.quote, revision }])
  expect(await pages(...resolve)).toEqual([{ title, page: 5, section: 'table', quote: table.quote, revision }])
  expect(await pages(...pair('search', { action: 'figures', sourceIds: [sourceId] }, { records: [chart] }))).toEqual([])
})

it('requires a visible main-turn catalog and a paired successful library reply', async () => {
  const records = read()
  for (const messages of [
    [user, ...records], [user, ...records, ...catalog], [user, ...catalog, ...records, { ...user, id: 'other' }],
    [user, ...catalog, ...records, ...records], [user, ...catalog, records[1]!],
    [{ ...user, teammateFrom: 'other' }, ...catalog, ...records],
    [user, ...catalog, ...records.map(row => ({ ...row, parentToolUseId: 'child' }))],
    [user, ...catalog, ...records.map(row => ({ ...row, isError: true }))],
    [user, ...catalog, ...records.map(row => ({ ...row, toolName: 'OtherLibrary' }))],
    [user, ...catalog, ...records.map(row => ({ ...row, originalToolUseId: row.id }))],
    [user, ...catalog, ...records.map(row => ({ ...row, content: JSON.stringify({ records: [chart] }) }))],
  ]) expect(await studyPages(messages, user.id)).toEqual([])
})

it('checks the digest, page and requested range of each version before displaying any quote', async () => {
  for (const record of [
    { ...chart, quote: chart.quote.replace('1a', '1b') }, { ...chart, method: 'ocr' }, { ...chart, truncated: true },
    { ...chart, section: 'body' }, { ...chart, paragraph: 1 }, { ...chart, page: 0 }, { ...chart, page: 7 },
    { ...chart, page: undefined }, { ...chart, ref: { ...chart.ref, unitId: 'page.4.part.3' } },
    excerpt('Chart', 'figure', 4, { kind: 'github' }), excerpt('Chart', 'figure', 4, { sourceId: 'other' }),
  ]) expect(await pages(...read(record))).toEqual([])
  for (const query of [{ page: 5 }, { section: 'table' }, { charOffset: 1, limit: 1 }]) {
    expect(await pages(...read(chart, query))).toEqual([])
  }
  expect(await pages(...pair('r', { action: 'resolve', ref: chart.ref }, { status: 'verified', ...table }))).toEqual([])
})

it('withdraws conflicting editions, cross-scope reads and subsequently stale references', async () => {
  const first = read()
  for (const record of [{ ...entry, sourceRevision: 'v3' }, { ...entry, citation: { title: 'Other' } },
    { ...entry, sourceRevision: undefined }, { ...entry, citation: undefined }]) {
    expect(await pages(...first, ...pair('other', { action: 'catalog' }, { records: [record] }))).toEqual([])
  }
  for (const change of [{ scopeId: 'other' }, { revision: 'v1' }]) {
    expect(await pages(...first, ...read(excerpt('Old', 'table', 2, change), {}, 'changed'))).toEqual([])
  }
  expect(await pages(...first, ...pair('stale', { action: 'resolve', ref: chart.ref }, { status: 'stale' }))).toEqual([])
})

it('keeps another catalogued edition when one source is no longer available', async () => {
  const sourceId = 'second'
  const second = excerpt('Table 8. Wind', 'table', 8, { sourceId })
  const more = pair('more', { action: 'catalog', offset: 1 }, { records: [
    { ...entry, sourceId, workId: 'work-b', citation: { title: 'Wind' } },
  ] })
  const gone = pair('gone', { action: 'resolve', ref: chart.ref }, { status: 'unavailable' })
  expect(await pages(...read(), ...more, ...read(second, { sourceId }, 'second'), ...gone)).toEqual([
    { title: 'Wind', page: 8, section: 'table', quote: second.quote, revision },
  ])
})

it('retains a verified figure label from the actual image reply without accessing any pixels', async () => {
  const figure = excerpt('Figure 1a', 'figure', 3)
  const request = { action: 'inspectFigure', ref: figure.ref }
  const reply = { status: 'region-prepared', label: figure.quote, ref: figure.ref, page: 3, digest: 'a'.repeat(64) }
  expect(await pages(...pair('figure', request, reply, true))).toEqual([
    { title, page: 3, section: 'figure', quote: figure.quote, revision },
  ])
  expect(await pages(...pair('figure', request, reply))).toEqual([])
  for (const invalid of [{ status: 'local-only' }, { label: 'Figure 2a' }, { page: 4 }, { ref: chart.ref }, { digest: undefined }]) {
    expect(await pages(...pair('figure', request, { ...reply, ...invalid }, true))).toEqual([])
  }
})
