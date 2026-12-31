import { expect, it, vi } from 'vitest'
import type { EvidenceRef } from '../../../../../src/shared/research'
import { readPaperEvidence } from './paperReading'

const selection = (sourceId: string) => ({ id: sourceId, revision: 'edition', sourceId, sourceRevision: 'pages' })
const paragraph = (sourceId: string, n: number): EvidenceRef => ({
  kind: 'paper', version: 1, sourceId, revision: 'pages', scopeId: 'current',
  unitId: 'p' + n, start: 0, end: 4, digest: 'a'.repeat(64),
})

function reader(repeat = false) {
  const controller = new AbortController()
  const queries: string[][] = []
  let located = 0
  const post = vi.fn(async (route: string, body: { refs: EvidenceRef[]; query: string; sourceIds: string[]; limit: number }) => {
    if (route === 'review') return []
    if (route === 'search') {
      queries.push(body.sourceIds)
      const id = repeat ? 'first' : body.sourceIds[0]!
      const rows = id === 'last' ? 1 : 20
      const refs = Array.from({ length: Math.min(rows, body.limit) }, (_, i) => paragraph(id, i + Number(body.query.slice(-1)) * 50))
      return { status: 'ok', page: { refs, incomplete: false, ...(rows > body.limit && { nextCursor: 'more' }) } }
    }
    if (route !== 'locate') throw new Error(route)
    located += body.refs.length
    return { status: 'verified', records: body.refs.map(ref => ({ status: 'verified', ref, quote: 'wind',
      anchor: { page: 7, paragraph: 1, section: 'results', method: 'text' } })) }
  })
  return { api: { signal: controller.signal, post: post as Parameters<typeof readPaperEvidence>[0]['post'] },
    queries, located: () => located, controller }
}

it('gives later originals a chance after a dense source fills the first page, within a fixed passage budget', async () => {
  const ids = ['first', 'second', 'last']
  const { api, queries, located } = reader()
  const result = await readPaperEvidence(api, ids.map(selection), ids, ['term1', 'term2', 'term3', 'term4'])
  expect(result.papers.map(row => row.items.length)).toEqual([8, 8, 4])
  expect(located()).toBe(20)
  expect(queries.slice(0, 3)).toEqual([ids, ['second', 'last'], ['last']])
  expect(queries.length).toBeLessThanOrEqual(32)
  expect(result.incomplete).toBe(true)
})

it('does not publish partial hits if a supplementary page returns a source outside its narrowed selection', async () => {
  const ids = ['first', 'last']
  const { api, located } = reader(true)
  await expect(readPaperEvidence(api, ids.map(selection), ids, ['term1'])).rejects.toThrow()
  expect(located()).toBe(0)
})

it('does not exhaust a large corpus and marks the unscreened remainder as incomplete', async () => {
  const ids = Array.from({ length: 64 }, (_, i) => 'doc' + i)
  const { api, queries, located } = reader()
  const result = await readPaperEvidence(api, ids.map(selection), ids, ['term1'])
  expect(queries).toHaveLength(8)
  expect(located()).toBeLessThanOrEqual(20)
  expect(result.papers.slice(0, 8).every(row => !!row.items.length)).toBe(true)
  expect(result.incomplete).toBe(true)
})
