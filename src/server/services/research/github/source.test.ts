import { expect, test } from 'bun:test'
import { createResearchRun } from '../../../../services/research/run.js'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { githubSourceFixture } from './githubSource.fixture.js'
import { identity, release, syncFixture } from './github.fixture.js'
import { createGitHubSource, summarize } from './source.js'

const { scopeId } = identity
const selection = { version: 1, github: true, papers: true, brainstorm: true }
test('100 exact spans retain identity, Unicode offsets and origin across all pages', async () => {
  const { id, store, state, sync, control } = syncFixture()
  state.releases = Array.from({ length: 100 }, (_, i) => ({ ...release(i), body: 'a📚'.repeat(100) + ' [原文].* ' + i }))
  expect((await sync()).complete).toBeTrue()
  const selected = [store.get(id)]
  const source = createGitHubSource({ scopeId, reader: store, selected, canRead: () => true, grantId: 'unit-test' })
  const run = createResearchRun({ scopeId, selection, signal: control.signal, sources: { github: source } })
  const query = { sourceIds: [id], query: '[原文].*', limit: 7 }
  let cursor: string | undefined
  const seen = new Set<string>()
  let pages = 0
  do {
    const result = await run.search('brainstorm', 'github', { ...query, cursor })
    if (result.status !== 'ok') throw Error('search failed')
    expect(result.page.incomplete).toBeFalse()
    for (const ref of result.page.refs) {
      const got = await run.resolve('github', ref)
      if (got.status !== 'verified') throw Error('resolve failed')
      const event = store.event(id, ref.unitId)!
      expect(got.quote).toBe(event.text.slice(ref.start, ref.end))
      expect(got.quote).toContain('[原文].*')
      expect(event.url).toStartWith('https://github.com/Lab/Example/releases/tag/v1.')
      expect((await run.resolve('github', { ...ref, revision: 'wrong' })).status).toBe('stale')
      seen.add(ref.unitId)
    }
    cursor = result.page.nextCursor
    if (cursor) expect((await run.search('github', 'github', { ...query, query: 'other', cursor })).status).toBe('unavailable')
    pages++
  } while (cursor && pages <= 16)
  expect([pages, seen.size]).toEqual([15, 100])
  expect((await run.search('github', 'github', { ...query, sourceIds: [id, 'other'] })).status).toBe('unavailable')
  const ref = summarize(scopeId, store.events(id, { limit: 1 })[0]!).ref
  await sync()
  expect((await run.resolve('github', ref)).status).toBe('unavailable')
  store.close()
})

test('file summaries let the desktop select snapshots separately from patches without exposing storage keys', async () => {
  const { id, store, sync } = syncFixture({ kind: 'file', value: 'lab/example', detail: 'src/api.ts' })
  await sync()
  const files = store.events(id, { kind: 'file', limit: 20 })
  expect(files.length).toBeGreaterThan(0)
  const sample = files[0]!
  for (const format of ['patch', 'file'] as const) {
    const row = summarize(scopeId, { ...sample, entity: format + ':pinned:src/api.ts' })
    expect(row.fileFormat).toBe(format)
    expect('entity' in row).toBeFalse()
  }
  store.close()
})

test('the 06 fixture supports contradictory links, missing events, replacement, revocation and cancellation', async () => {
  const fixture = githubSourceFixture(scopeId)
  const control = new AbortController()
  const signal = control.signal
  const paper = { kind: 'paper' as const, scopeId, sourceId: 'work', unitId: 'page.1', revision: 'r1', text: fixture.units[0]!.text }
  const run = () => createResearchRun({
    scopeId, signal, selection, sources: { github: fixture.source(), paper: { readUnit: async () => paper } },
  })
  const current = run()
  const first = await current.search('brainstorm', 'github', fixture.query)
  if (first.status !== 'ok') throw Error('expected fixture')
  expect(first.page.incomplete).toBeTrue()
  expect(first.page.refs[0]?.digest).toBe(fixture.refs[0]!.digest)
  const second = await current.search('brainstorm', 'github', { ...fixture.query, cursor: first.page.nextCursor })
  expect(second).toMatchObject({ status: 'ok', page: { refs: [fixture.refs[1]!] } })
  expect(fixture.refs[0]?.digest).not.toBe(fixture.refs[1]?.digest)
  const paperRef = createEvidenceRef(paper, 0, paper.text.length)
  expect(await current.resolve('github', paperRef)).toEqual({ status: 'unavailable' })
  expect((await current.resolve('brainstorm', paperRef)).status).toBe('verified')
  expect((await current.resolve('brainstorm', fixture.refs[0])).status).toBe('verified')
  expect((await current.resolve('brainstorm', fixture.refs[2])).status).toBe('unavailable')
  fixture.revise()
  expect((await current.resolve('brainstorm', fixture.refs[0])).status).toBe('unavailable')
  expect((await run().resolve('brainstorm', fixture.refs[0])).status).toBe('stale')
  expect((await run().search('brainstorm', 'github', { ...fixture.query, cursor: first.page.nextCursor })).status).toBe('unavailable')
  fixture.revoke()
  expect((await run().resolve('brainstorm', fixture.refs[0])).status).toBe('unavailable')
  expect((await run().resolve('brainstorm', paperRef)).status).toBe('verified')
  control.abort()
  expect((await current.resolve('brainstorm', fixture.refs[0])).status).toBe('cancelled')
})

test('all combinations skip disabled sources before any lookup and never open another module', async () => {
  const fixture = githubSourceFixture(scopeId)
  for (let mask = 0; mask < 32; mask++) {
    const enabled = Boolean(mask & 8)
    let reads = 0
    const github = fixture.source()
    const run = createResearchRun({
      scopeId,
      selection: {
        version: 1, memory: mask & 1 ? 'billion-context' : 'standard',
        insights: !!(mask & 2), papers: !!(mask & 4), github: enabled, brainstorm: !!(mask & 16),
      },
      signal: new AbortController().signal,
      sources: { github: {
        async readUnit(...args) { reads++; return github.readUnit(...args) },
        async search(...args) { reads++; return github.search(...args) },
      } },
    })
    await run.search('github', 'github', fixture.query)
    await run.resolve('github', fixture.refs[0])
    expect(reads).toBe(enabled ? 2 : 0)
    expect(run.enabled('memory')).toBe(!!(mask & 1))
    expect(run.usage()).toEqual({ modelCalls: 0, modelTokens: 0, contextTokens: 0, reservedTokens: 0 })
  }
})
