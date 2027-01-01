import { expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createResearchRun } from '../../../services/research/run.js'
import { LOCAL_ACCESS_TOKEN_ENV } from '../../localAccessAuth.js'
import type { ApiRequestContext } from '../../remoteBrowserPolicy.js'
import { migrationMaintenance } from '../../migrationMaintenance.js'
import { SettingsService } from '../../services/settingsService.js'
import { emitSessionTurnEvent } from '../../services/sessionTurnEvents.js'
import { parseBibliography } from '../../services/research/library/bibliography.js'
import { PaperHost, projectPdfPaths } from '../../services/research/library/host.js'
import { bindPaperLaunch, isPaperSession } from '../../services/research/library/sdk.js'
import { createSyntheticPdf } from '../../services/research/library/pdfFixture.js'
import { makePaper } from '../../services/research/library/model.js'
import { handlePaperToolApi, handlePapersApi } from './papers.js'

function harness() {
  const home = mkdtempSync(join(tmpdir(), 'paper-host-'))
  const original = process.env[LOCAL_ACCESS_TOKEN_ENV]
  const token = 'temporary-desktop-test-credential'
  process.env[LOCAL_ACCESS_TOKEN_ENV] = token
  const bytes = createSyntheticPdf([['Abstract', 'dataset'], ['Methods', '中文验证']])
  const state = { scopeId: 'local-project', failed: '', observed: '', calls: 0, stopped: [] as string[], reads: [] as string[] }
  let block: ((signal: AbortSignal) => Promise<void>) | undefined
  const host = new PaperHost({
    async workspace(sessionId) {
      state.calls++
      if (sessionId === state.failed) throw Error('Project unavailable')
      if (sessionId === 'missing') return null
      return {
        scopeId: sessionId === 'unrelated' ? 'other' : state.scopeId,
        home, cwd: home, projectKey: 'fixture-project', canStartChat: sessionId !== 'used',
        async external(path, signal) {
          state.reads.push(path)
          await block?.(signal)
          if (path !== 'local.pdf') throw Error('Private path must not escape')
          return bytes
        },
      }
    },
    observedRemotely: sessionId => state.observed === sessionId,
    stop(sessionId) { state.stopped.push(sessionId) },
  })
  const call = (action: string, body?: unknown, method = body ? 'POST' : 'GET',
    context: ApiRequestContext = { requestKind: 'local-trusted' }, auth = token, revision = host.state('owner').revision) => {
    const url = new URL('http://127.0.0.1/api/research/papers/' + action)
    url.searchParams.set('sessionId', 'owner')
    url.searchParams.set('revision', revision)
    const req = new Request(url, {
      method, headers: { Authorization: 'Bearer ' + auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return handlePapersApi(req, url, url.pathname.split('/').filter(Boolean), context, host)
  }
  const json = async (action: string, body?: unknown, method?: string, expected = 200) => {
    const response = await call(action, body, method)
    const result = await response.json() as Record<string, any>
    if (response.status !== expected) throw Error(action + ' status ' + response.status + ' ' + JSON.stringify(result))
    return result
  }
  const selectOnly = (value = true, requestId = 'session', expectedRevision = host.state('owner').revision) =>
    json('selection/owner', { module: 'papers', value, requestId, expectedRevision }, 'PATCH')
  const select = async (...args: Parameters<typeof selectOnly>) => {
    const before = host.state('owner').revision
    const result = await selectOnly(...args)
    if (result.selection.papers && before !== result.revision) {
      const stream = host.watch('owner', result.revision, new AbortController().signal)
      expect((await stream.getReader().read()).value).toEqual(new Uint8Array([1]))
    }
    return result
  }
  const tool = async (body: unknown, grant: string, caller = 'chat') => handlePaperToolApi(
    new Request('http://127.0.0.1/api/research/papers/tool', {
      method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'X-Paper-Grant': grant },
    }), caller, host,
  )
  return {
    home, state, call, json, host, select, selectOnly, tool, bytes,
    pause(external: NonNullable<typeof block>) { block = external },
    async [Symbol.asyncDispose]() {
      emitSessionTurnEvent({ type: 'deleted', sessionId: 'owner' })
      await migrationMaintenance.drain()
      if (original === undefined) delete process.env[LOCAL_ACCESS_TOKEN_ENV]
      else process.env[LOCAL_ACCESS_TOKEN_ENV] = original
      rmSync(home, { recursive: true, force: true })
    },
  }
}

test('disabled, malformed, remote and credential-less requests do not even resolve the workspace', async () => {
  await using h = harness()
  expect((await h.json('selection/owner')).selection).toEqual({
    version: 1, memory: 'standard', insights: false, papers: false, github: false, brainstorm: false,
  })
  const input = { module: 'papers', value: true, requestId: 'test', expectedRevision: 'off' }
  for (const context of [{}, { requestKind: 'local-trusted', remoteBrowser: true }, { requestKind: 'h5-browser' },
    { requestKind: 'internal-sdk' }, { requestKind: 'remote-desktop' }] as ApiRequestContext[]) {
    expect((await h.call('selection/owner', input, 'PATCH', context)).status).toBe(403)
  }
  expect((await h.call('selection/owner', input, 'PATCH', undefined, 'wrong')).status).toBe(403)
  for (const bad of [{ ...input, value: 'true' }, { ...input, github: true }, { ...input, module: 'memory' }, {}]) {
    expect((await h.call('selection/owner', bad, 'PATCH')).status).toBe(400)
  }
  expect((await h.call('import', { requestId: 'id', input: '10.1234/a' })).status).toBe(403)
  expect((await h.call('search', {})).status).toBe(403)
  expect(h.state.calls).toBe(0)
  expect(readdirSync(h.home)).toEqual([])
  expect((await h.call('selection/missing', input, 'PATCH')).status).toBe(404)
  const enabled = await h.select()
  expect(await h.select(true, 'session', 'off')).toEqual(enabled)
  expect((await h.call('selection/owner', input, 'PATCH')).status).toBe(409)
  expect((await h.json('catalog', {})).total).toBe(0)
  expect(readdirSync(h.home)).toEqual([])
  await h.select(false, 'off')
  const current = await h.select(true, 'again')
  expect(current.revision).not.toBe(enabled.revision)
  expect((await h.call('catalog', {}, 'POST', undefined, undefined, enabled.revision)).status).toBe(403)
  h.state.scopeId = 'changed'
  expect((await h.call('catalog', {})).status).toBe(403)
  expect(h.host.state('owner').selection.papers).toBe(false)
})

test('only the approved project and edition can lend a paper reader, and only for one run', async () => {
  await using h = harness()
  const sessionId = 'owner'
  const signal = new AbortController().signal
  const pick = { id: 'item', sourceId: 'source', revision: 'paper', sourceRevision: 'parsed' }
  let called = false
  const record = async () => { called = true }
  await expect(h.host.withSource({ sessionId, revision: 'off', signal, expectedPicks: [pick] }, record)).rejects.toThrow()
  expect(h.state.calls).toBe(0)
  const { revision } = await h.select()
  const batch = await h.json('import', { requestId: 'sample', pdf: {
    storage: 'managed', name: 'sample.pdf', data: Buffer.from(h.bytes).toString('base64'),
  } }, 'POST', 202)
  await migrationMaintenance.drain()
  const [{ id, sourceId }] = (await h.json('jobs/' + batch.id)).results[0].items
  const info = await h.json(id)
  const approved = { id, sourceId, revision: info.revision, sourceRevision: info.attachments[0].revision }
  const request = { sessionId, revision, signal, expectedPicks: [approved] }
  await h.json('choose', { requestId: 'choose', picks: [approved] })
  const overview = await h.json('overview', { expectedPicks: [approved] })
  expect(overview.refs).toMatchObject([{ sourceId, revision: approved.sourceRevision, kind: 'paper' }])
  expect(JSON.stringify(overview)).not.toContain('dataset')
  expect(await h.json('locate', { refs: overview.refs })).toMatchObject({
    status: 'verified', records: [{ quote: 'dataset', anchor: { page: 1 } }],
  })
  expect((await h.call('overview', { expectedPicks: [{ ...approved, sourceRevision: 'old' }] })).status).toBe(409)
  expect((await h.call('overview', { expectedPicks: [approved], sourceIds: ['another'] })).status).toBe(400)
  const changed = { ...request, expectedPicks: [{ ...approved, sourceRevision: 'old' }] }
  const stale = h.host.withSource(changed, record)
  changed.expectedPicks[0] = approved
  await expect(stale).rejects.toThrow()
  await expect(h.host.withSource({ ...request, expectedPicks: [] }, record)).rejects.toThrow()
  expect(called).toBe(false)

  const query = { query: '验证', sourceIds: [sourceId], limit: 1 }
  const borrowed = await h.host.withSource(request, async ({ scopeId, sourceIds, source }) => {
    expect(sourceIds).toEqual([sourceId])
    expect(Object.isFrozen(sourceIds)).toBe(true)
    const run = createResearchRun({
      scopeId, signal, selection: { version: 1, papers: true, github: true, brainstorm: true },
      sources: { paper: source },
    })
    expect(await run.search('github', 'paper', query)).toEqual({ status: 'unavailable' })
    expect(await run.search('brainstorm', 'paper', { ...query, sourceIds: [sourceId, 'not-shared'] }))
      .toEqual({ status: 'unavailable' })
    const result = await run.search('brainstorm', 'paper', query)
    if (result.status !== 'ok') throw Error('Expected paper hits')
    const ref = result.page.refs[0]!
    expect(await run.resolve('brainstorm', ref)).toEqual({ status: 'verified', quote: '中文验证', ref })
    return { run, ref }
  })
  expect(await borrowed.run.search('brainstorm', 'paper', query)).toEqual({ status: 'unavailable' })
  expect(await borrowed.run.resolve('brainstorm', borrowed.ref)).toEqual({ status: 'unavailable' })
  const cancel = new AbortController()
  await expect(h.host.withSource({ ...request, signal: cancel.signal }, async ({ source }) => {
    cancel.abort()
    await expect(source.search(query, signal)).rejects.toThrow()
    return 'late result'
  })).rejects.toThrow()
  await expect(h.host.withSource(request, async ({ source }) => {
    h.state.scopeId = 'changed'
    await expect(source.readUnit(borrowed.ref, signal)).rejects.toThrow()
    return 'late result'
  })).rejects.toThrow()
  expect(h.host.state(sessionId).selection.papers).toBe(false)
})

test('desktop figures return paginated captions and traceable table cells only for the reviewed editions', async () => {
  await using h = harness()
  await h.select()
  const bytes = createSyntheticPdf([
    ['Figure 1. Station locations'],
    ['Table 2. Daily anomalies', 'Station\tRain [mm/day]', 'North\t−2.3', 'South\t+4.5'],
  ])
  const batch = await h.json('import', { requestId: 'sample', pdf: {
    storage: 'managed', name: 'sample.pdf', data: Buffer.from(bytes).toString('base64'),
  } }, 'POST', 202)
  await migrationMaintenance.drain()
  const [{ id, sourceId }] = (await h.json('jobs/' + batch.id)).results[0].items
  const paper = await h.json(id)
  const pick = { id, sourceId, revision: paper.revision, sourceRevision: paper.attachments[0].revision }
  const [other] = (await h.json('import', { requestId: 'other', input: '10.6000/other' })).items
  const expectedPicks = [pick, { id: other.id, sourceId: other.id, revision: other.revision }]
  await h.json('choose', { requestId: 'select', picks: expectedPicks })
  const input = { expectedPicks, sourceIds: [sourceId] }
  const page = await h.json('figures', { ...input, queries: ['Table 2'], limit: 1 })
  expect(page).toMatchObject({
    imageRead: false, rawDataRead: false, incomplete: true,
    coverage: [{ sourceId, status: 'text', matched: 2 }],
    figures: [{ evidence: 'printed-row', columns: [
      { value: { quote: 'North' } }, { value: { quote: '−2.3' }, unit: { quote: 'mm/day' } },
    ] }],
  })
  expect(page.nextCursor).toBeTruthy()
  expect(await h.json('locate', { ref: page.figures[0].columns[1].value.ref })).toMatchObject({
    status: 'verified', quote: '−2.3', anchor: { page: 2 },
  })
  const next = await h.json('figures', { ...input, queries: ['Table 2'], cursor: page.nextCursor })
  expect(next).toMatchObject({ incomplete: false, figures: [{ columns: [
    { value: { quote: 'South' } }, { value: { quote: '+4.5' } },
  ] }] })
  expect(next.nextCursor).toBeUndefined()
  const caption = await h.json('figures', { ...input, queries: ['Figure 1'] })
  expect(caption).toMatchObject({ imageRead: false, rawDataRead: false, figures: [{
    kind: 'figure', caption: { page: 1, quote: 'Figure 1. Station locations', ref: { sourceId, revision: pick.sourceRevision } },
  }] })
  expect(await h.json('figures', input)).toMatchObject({ coverage: [{ sourceId, matched: 3 }] })
  for (const extra of [{ action: 'inspectFigure' }, { action: 'figures' }, { region: 'token' },
    { ref: caption.figures[0].label.ref }, { arbitrary: true }, { limit: 21 }, { queries: [] }]) {
    expect((await h.call('figures', { ...input, ...extra })).status).toBe(400)
  }
  expect((await h.call('figures', { sourceIds: [sourceId] })).status).toBe(400)
  expect((await h.call('figures', { ...input, sourceIds: ['unselected'] })).status).toBe(404)
  expect((await h.call('figures', { ...input, expectedPicks: [pick] })).status).toBe(409)
  expect((await h.call('figures', { ...input, expectedPicks: [{ ...pick, sourceRevision: 'old' }, expectedPicks[1]] })).status).toBe(409)
  expect((await h.call('figures', { ...input, cursor: page.nextCursor })).status).toBe(409)
  expect((await h.call('figures', input, 'POST', { requestKind: 'internal-sdk' })).status).toBe(403)
  expect((await h.call('figures', input, 'POST', undefined, 'bad')).status).toBe(403)
  expect((await h.tool({ action: 'figures', sourceIds: [sourceId] }, 'missing')).status).toBe(403)
})

test('desktop figures reject an expired selection before and during a linked original read', async () => {
  await using h = harness()
  await h.select()
  const batch = await h.json('import', { requestId: 'link', pdf: {
    storage: 'external', relative: 'local.pdf',
  } }, 'POST', 202)
  await migrationMaintenance.drain()
  const [{ id, sourceId }] = (await h.json('jobs/' + batch.id)).results[0].items
  const paper = await h.json(id)
  const pick = { id, sourceId, revision: paper.revision, sourceRevision: paper.attachments[0].revision }
  await h.json('choose', { requestId: 'pick', picks: [pick] })
  const reads = h.state.reads.length
  const input = { expectedPicks: [pick], sourceIds: [sourceId] }
  expect((await h.call('figures', { ...input, expectedPicks: [{ ...pick, revision: 'old' }] })).status).toBe(409)
  expect(h.state.reads.length).toBe(reads)
  h.pause(async () => {
    await h.json('choose', { requestId: 'clear', picks: [] })
  })
  const rejected = await h.call('figures', input)
  expect(h.state.reads.length).toBe(reads + 1)
  expect(rejected.status).toBe(409)
  expect(await rejected.text()).not.toContain(sourceId)
})

test('the owner can read long note and metadata histories in chronological slices and reject stale continuations', async () => {
  await using h = harness()
  await h.select()
  const op = await h.host.access('owner', h.host.state('owner').revision, new AbortController().signal, true)
  const paper = makePaper({ title: 'Study', doi: '10.1234/history' }, 'test')
  try {
    // The unpaged representation of each history alone exceeds 8 MiB.
    for (let i = 0; i < 48; i++) paper.alternatives.push({
      origin: 'bibtex', at: paper.createdAt,
      citation: { title: 'Draft ' + i, abstract: '样'.repeat(60_000), raw: 'original ' + i },
    })
    for (let i = 0; i < 360; i++) paper.notes.push({
      id: 'n-' + i, kind: 'note', text: '甲'.repeat(8000), author: 'user', createdAt: paper.createdAt, links: [],
    })
    op.store.atomic(() => op.store.save(paper))
  } finally {
    op.store.close()
  }
  const detail = await h.json(paper.id)
  expect(detail).toMatchObject({ noteCount: 360, alternativeCount: 48, revision: paper.revision })
  expect(detail.notes.map((n: { id: string }) => n.id)).toEqual(paper.notes.slice(-20).map(n => n.id))
  expect(detail.alternatives.length).toBeGreaterThan(0)
  expect(detail.alternatives.length).toBeLessThan(20)
  expect(detail.alternatives[0].citation.raw).toBeUndefined()
  const route = paper.id + '/history'
  const base = { expectedRevision: paper.revision, kind: 'alternatives' }
  const all = [...detail.alternatives]
  while (all.length < 48) {
    const batch = await h.json(route, { ...base, offset: all.length })
    expect(batch).toMatchObject({ id: paper.id, revision: paper.revision, total: 48, kind: base.kind, offset: all.length })
    expect(batch.items.length).toBeGreaterThan(0)
    expect(batch.items[0].citation.raw).toBeUndefined()
    all.unshift(...batch.items)
  }
  expect(all.map(row => row.citation.title)).toEqual(paper.alternatives.map(row => row.citation.title))
  const older = await h.json(route, { ...base, kind: 'notes', offset: 340 })
  expect(older.items).toEqual(paper.notes.slice(0, 20))
  for (const invalid of [{ offset: -1 }, { offset: 49 }, { kind: 'labels', offset: 1 }]) {
    expect((await h.call(route, { ...base, ...invalid })).status).toBe(400)
  }
  const saved = await h.json(paper.id, { expectedRevision: paper.revision, requestId: 'mark', labels: { favorite: true } }, 'PATCH')
  expect((await h.call(route, { ...base, offset: 10 })).status).toBe(409)
  expect((await h.json(paper.id)).noteCount).toBe(360)
  await h.json(paper.id, { expectedRevision: saved.revision, requestId: 'delete' }, 'DELETE')
  expect((await h.call(route, { ...base, offset: 10 })).status).toBe(404)
})

test('the navigation sidebar is limited to an active local desktop and includes no titles or notes', async () => {
  await using h = harness()
  expect((await h.call('navigation')).status).toBe(403)
  const enabled = await h.select()
  expect(await h.json('navigation')).toMatchObject({ total: 0, scanned: 0, incomplete: false })
  await h.json('import', {
    requestId: 'new-paper', input: '10.1234/private',
    labels: { status: 'reading', folder: 'work/clouds', topics: ['Rain'], tags: ['Climate'], review: 'private review' },
  })
  const navigation = await h.json('navigation')
  expect(navigation).toMatchObject({ total: 1, scanned: 1, incomplete: false, counts: { reading: 1, favorite: 0 } })
  expect(navigation.groups).toContainEqual({ field: 'topic', items: [{ name: 'Rain', count: 1 }] })
  expect(JSON.stringify(navigation)).not.toContain('private')
  expect((await h.call('navigation', undefined, 'GET', { requestKind: 'remote-desktop' })).status).toBe(403)
  expect((await h.call('navigation', undefined, 'GET', undefined, 'wrong')).status).toBe(403)
  await h.select(false, 'closed')
  expect((await h.call('navigation', undefined, 'GET', undefined, undefined, enabled.revision)).status).toBe(403)
})

test('catalog pages contain only display and selection data and never lose a record to the byte budget', async () => {
  await using h = harness()
  await h.select()
  const op = await h.host.access('owner', h.host.state('owner').revision, new AbortController().signal, true)
  const tags = Array.from({ length: 110 }, (_, i) => String(i) + '签'.repeat(505))
  const authors = Array.from({ length: 12 }, (_, i) => String(i) + '人'.repeat(3998))
  try {
    op.store.atomic(() => {
      for (let i = 0; i < 65; i++) {
        const paper = makePaper({ title: 'Study ' + i, authors }, 'test')
        paper.labels.tags = tags
        paper.labels.review = 'Private assessment'
        op.store.save(paper)
      }
    })
  } finally {
    op.store.close()
  }
  const query = { tag: tags[109], limit: 100 }
  const page = await h.json('catalog', query)
  expect(page.records.length).toBeGreaterThan(0)
  expect(page.next).toBe(page.records.length)
  expect(page.records[0].labels).toEqual({ tags: [tags[0]], status: 'unread', favorite: false })
  const last = await h.json('catalog', { ...query, offset: page.next })
  expect(last.next).toBeUndefined()
  expect(last.previous).toBe(0)
  const tail = await h.json('catalog', { ...query, offset: 60, limit: 20 })
  expect(tail.previous).toBe(40)
  expect(new Set([...page.records, ...last.records].map(row => row.id)).size).toBe(65)
  expect((await h.json(page.records[0].id)).labels.tags).toEqual(tags)
})

test('an uncatalogued PDF is reported separately from reusable citations in every format', async () => {
  await using h = harness()
  await h.select()
  const job = await h.json('import', { requestId: 'unknown', pdf: {
    storage: 'managed', name: 'unknown.pdf', data: Buffer.from(h.bytes).toString('base64'),
  } }, 'POST', 202)
  await migrationMaintenance.drain()
  const [{ id }] = (await h.json('jobs/' + job.id)).results[0].items
  const citation = (await h.json('import', { requestId: 'doi', input: '10.1234/example' })).items[0].id
  for (const format of ['bibtex', 'ris', 'zotero'] as const) {
    const output = await h.json('export', { ids: [id, citation], format })
    expect(output.omitted).toEqual([{ id, name: 'unknown.pdf' }])
    expect(output.count).toBe(1)
    expect(output.text).not.toContain('unknown.pdf')
    expect(parseBibliography(output.text, format)).toMatchObject([{ doi: '10.1234/example' }])
    expect((await h.json('export', { ids: [id], format })).text).toBe('')
  }
  expect((await h.json('backup', {})).archive.records).toHaveLength(2)
})

test('mixed import, retries, file page, pagination, exact annotations, export, managed revoke and delete through the API', async () => {
  await using h = harness()
  await h.select()
  expect((await h.json('capabilities')).ocr).toHaveProperty('available')
  const payload = { requestId: 'batch', items: [
    { requestId: 'managed', pdf: { storage: 'managed', name: 'study.pdf', data: Buffer.from(h.bytes).toString('base64') } },
    { requestId: 'error', pdf: { storage: 'external', relative: 'private/data.pdf' } },
    { requestId: 'citation', input: '10.1234/method' },
  ] }
  const batch = await h.json('import', payload, 'POST', 202)
  await migrationMaintenance.drain()
  const job = await h.json('jobs/' + batch.id)
  expect(job).toMatchObject({ status: 'completed', total: 3,
    results: [{ items: [{ quality: 'text' }] }, { error: 'UNAVAILABLE' }, { items: [{ outcome: 'created' }] }] })
  expect(JSON.stringify(job)).not.toContain('private')
  expect((await h.json('import', payload, 'POST', 202)).id).toBe(batch.id)
  expect((await h.call('import', { ...payload, items: payload.items.slice(1) })).status).toBe(409)
  expect((await h.json('catalog', { limit: 1 })).next).toBe(1)
  const { id, sourceId } = job.results[0].items[0]
  const info = await h.json(id)
  const file = info.attachments[0]
  const choose = { requestId: 'choose', picks: [{ id, sourceId, revision: info.revision, sourceRevision: file.revision }] }
  expect((await h.call('file/' + sourceId)).status).toBe(404)
  expect((await h.call('choose', { ...choose, picks: [...choose.picks, ...choose.picks] })).status).toBe(400)
  expect(await h.json('choose', choose)).toEqual(await h.json('choose', choose))
  expect((await h.call('choose', { ...choose, picks: [] })).status).toBe(409)
  const review = await h.json('review', { expectedPicks: choose.picks })
  expect(review).toMatchObject([{ sourceId, file: 'study.pdf' }])
  expect(review[0]).not.toHaveProperty('notes')
  expect((await h.call('review', { expectedPicks: [{ ...choose.picks[0], sourceRevision: 'stale' }] })).status).toBe(409)
  const pdf = await h.call('file/' + sourceId)
  expect(pdf.headers.get('cache-control')).toBe('no-store')
  expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(new Uint8Array(h.bytes))
  const query = { query: '验证', sourceIds: [sourceId], limit: 1 }
  const search = await h.json('search', query)
  const ref = search.page.refs[0]
  expect(await h.json('read', { sourceId, section: 'methods', offset: 1 })).toMatchObject({ records: [{ quote: '中文验证' }] })
  expect(await h.json('resolve', { ref })).toMatchObject({ status: 'verified', quote: '中文验证' })
  expect(await h.json('locate', { ref })).toMatchObject({ anchor: { page: 2, paragraph: 2 } })
  const mark = await h.json('annotate', { sourceId, unitId: ref.unitId, start: 2, end: 4 })
  expect(mark.quote).toBe('验证')
  const refs = [ref, mark.ref]
  const located = await h.json('locate', { refs })
  expect(located).toMatchObject({ status: 'verified', records: [
    { quote: '中文验证', ref, anchor: { page: 2, paragraph: 2 } },
    { quote: '验证', ref: mark.ref, anchor: { page: 2, paragraph: 2 } },
  ] })
  const altered = { ...mark.ref, digest: '0'.repeat(64) }
  const lost = await h.json('locate', { refs: [ref, altered] })
  expect(['stale', 'unavailable']).toContain(lost.status)
  expect(lost).not.toHaveProperty('records')
  expect(JSON.stringify(lost)).not.toContain('中文验证')
  for (const body of [{ refs: [] }, { refs: Array(7).fill(ref) }, { ref, refs }]) {
    expect((await h.call('locate', body)).status).toBe(400)
  }
  expect((await h.json('compare', { sourceIds: [sourceId] })).timeline[0].sourceId).toBe(sourceId)
  const edit = { requestId: 'note', expectedRevision: info.revision, kind: 'claim', text: 'Statement',
    links: [{ claimId: 'first', relation: 'supports', ref: mark.ref }] }
  const saved = await h.json(id + '/notes', edit)
  expect((await h.json(id)).notes[0].links[0].ref).toEqual(mark.ref)
  expect(await h.json('resolve', { ref })).toEqual({ status: 'unavailable' })
  expect(await h.json('locate', { refs })).toEqual({ status: 'unavailable' })
  // The original grant was retired when the note changed the paper revision.
  // A transport retry must still get the original receipt, never a second note.
  expect(await h.json(id + '/notes', edit)).toEqual(saved)
  expect((await h.json(id)).notes).toHaveLength(1)
  expect((await h.call(id + '/notes', { ...edit, text: 'Changed input' })).status).toBe(409)
  expect((await h.call(id + '/notes', { ...edit, requestId: 'lost' })).status).toBe(409)
  const removed = await h.json(id + '/notes/' + saved.noteId, { requestId: 'rm', expectedRevision: saved.revision })
  const updated = await h.json(id, { requestId: 'title', expectedRevision: removed.revision, citation: { title: 'Study' } }, 'PATCH')
  expect((await h.json('export', { ids: [id], format: 'bibtex' })).text).toContain('Study')
  expect((await h.json('backup', {})).digest).toHaveLength(64)
  const parsed = await h.json('reparse', { requestId: 'parse', sourceId, expectedRevision: updated.revision, options: { layout: true } })
  const revoked = await h.json(id + '/revoke/' + sourceId, { expectedRevision: parsed.revision, requestId: 'revoke' })
  expect((await h.json('rebuild', { requestId: 'rebuild' })).count).toBe(0)
  await h.json(id, { requestId: 'delete', expectedRevision: revoked.revision }, 'DELETE')
  expect((await h.call(id)).status).toBe(404)
  expect((await h.call('import', { requestId: 'enable', input: '10.1234/x', network: true })).status).toBe(400)
  expect((await h.json('catalog', {})).total).toBe(1)
})

test('organizing the reviewed selection is atomic, idempotent, and never changes an unselected edition', async () => {
  await using h = harness()
  await h.select()
  const importPick = async (key: string, tags: string[]) => {
    const { items: [paper] } = await h.json('import', {
      requestId: key, input: '10.1234/' + key, labels: { favorite: true, tags, review: 'Keep ' + key },
    })
    return { id: paper.id, revision: paper.revision, sourceId: paper.id }
  }
  const a = await importPick('alpha', ['keep', 'Remove'])
  const b = await importPick('beta', Array.from({ length: 128 }, (_, i) => 'item-' + i))
  const other = await importPick('other', [])
  const picks = [a, b]
  const body = {
    requestId: 'organize', expectedPicks: picks, mode: 'add',
    changes: { folder: ' Reader/Studies ', status: 'reading', collections: ['Team'], tags: ['keep', '标题'] },
  }
  expect((await h.call('organize', body)).status).toBe(409)
  await h.json('choose', { requestId: 'pick', picks })
  expect((await h.call('organize', { ...body, expectedPicks: [a, other] })).status).toBe(409)
  for (const changes of [{}, { review: 'erase' }, { folder: ' ' }, { topics: [] }, { tags: [''] }]) {
    expect((await h.call('organize', { ...body, changes })).status).toBe(400)
  }
  // The second item has no room for another tag. The first write and
  // the request receipt must roll back together.
  expect((await h.call('organize', body)).status).toBe(400)
  expect(await h.json(a.id)).toMatchObject({ revision: a.revision, labels: { folder: '', tags: ['keep', 'Remove'] } })
  expect(h.host.state('owner').picks).toEqual(picks)
  const first = { ...body, changes: { ...body.changes, tags: undefined, categories: ['Local'], topics: ['水文'] } }
  await h.json('chat', { requestId: 'chat', targetSessionId: 'chat', shareWithModel: true, expectedPicks: picks })
  const committed = await h.json('organize', first)
  expect(committed).toEqual({ total: 2, changedIds: [a.id, b.id] })
  expect(h.state.stopped).toEqual(['chat'])
  expect(h.host.state('owner').picks).toEqual([])
  expect((await h.call('organize', body)).status).toBe(409)
  const filtered = await h.json('catalog', { topic: '水文', collection: 'Team', folder: 'Reader', status: 'reading' })
  expect(filtered.records.map((p: { id: string }) => p.id).sort()).toEqual([a.id, b.id].sort())
  const latest = await h.json(a.id)
  expect(latest.labels).toMatchObject({ review: 'Keep alpha', favorite: true, categories: ['Local'], tags: ['keep', 'Remove'] })
  expect(await h.json(other.id)).toMatchObject({ revision: other.revision, labels: { topics: [], folder: '', status: 'unread' } })
  const next = [{ ...a, revision: latest.revision }, { ...b, revision: (await h.json(b.id)).revision }]
  await h.json('choose', { requestId: 'new', picks: next })
  expect(await h.json('organize', first)).toEqual(committed)
  expect(await h.json('organize', { ...first, requestId: 'same', expectedPicks: next })).toEqual({ total: 2, changedIds: [] })
  expect(h.host.state('owner').picks).toEqual(next)
  const remove = { requestId: 'remove', expectedPicks: next, mode: 'remove', changes: { tags: ['Remove'] } }
  expect(await h.json('organize', remove)).toEqual({ total: 2, changedIds: [a.id] })
  expect((await h.json(a.id)).labels.tags).toEqual(['keep'])
  expect(h.host.state('owner').picks).toEqual(next.slice(1))
})

test('selection organization validates every attachment but updates a shared edition just once', async () => {
  await using h = harness()
  await h.select()
  const job = await h.json('import', { requestId: 'scan', pdf: { storage: 'external', relative: 'local.pdf' } }, 'POST', 202)
  await migrationMaintenance.drain()
  const { id, sourceId } = (await h.json('jobs/' + job.id)).results[0].items[0]
  const edition = await h.json(id)
  const picks = [
    { id, sourceId: id, revision: edition.revision },
    { id, sourceId, revision: edition.revision, sourceRevision: edition.attachments[0].revision },
  ]
  h.state.reads.length = 0 // Organizing labels must not request PDF bytes.
  await h.json('choose', { requestId: 'both', picks })
  const input = {
    requestId: 'group', mode: 'add', expectedPicks: picks, changes: { tags: ['paper', ' paper '], collections: ['lab'] },
  }
  const stale = [picks[0], { ...picks[1], sourceRevision: 'old' }]
  expect((await h.call('organize', { ...input, expectedPicks: stale })).status).toBe(409)
  expect((await h.json(id)).revision).toBe(edition.revision)
  expect(await h.json('organize', input)).toEqual({ total: 1, changedIds: [id] })
  expect(await h.json(id)).toMatchObject({ labels: { tags: ['paper'], collections: ['lab'] }, attachments: edition.attachments })
  expect(h.state.reads).toEqual([])
  expect(h.host.state('owner').picks).toEqual([])
})

test('portable restore keeps user-confirmed work membership reversible without merging edition data', async () => {
  await using src = harness()
  await src.select()
  const { items: [preprint] } = await src.json('import', { requestId: 'preprint', input: '2201.01234v1' })
  const { items: [published] } = await src.json('import', { requestId: 'published', input: '10.1234/final' })
  const original = await src.json(preprint.id)
  const target = await src.json(published.id)
  const linkWorks = {
    requestId: 'merge', id: original.id, expectedRevision: original.revision,
    targetId: target.id, targetRevision: target.revision,
  }
  expect(original.workId).not.toBe(target.workId)
  expect((await src.call('merge', { ...linkWorks, targetRevision: 'stale' })).status).toBe(409)
  const merged = await src.json('merge', linkWorks)
  expect(await src.json('merge', linkWorks)).toEqual(merged)
  const group = await src.json(preprint.id)
  expect(group).toMatchObject({ workId: target.workId, citation: original.citation, merges: [{ id: merged.mergeId }] })
  expect(group.citation.doi).toBeUndefined()
  const archive = await src.json('backup', {})
  const restore = { ...archive, requestId: 'restore' }
  expect((await src.call('restore', restore)).status).toBe(409)
  await using dst = harness()
  await dst.select()
  expect((await dst.call('restore', { ...restore, digest: '0'.repeat(64) })).status).toBe(400)
  expect((await dst.json('catalog', {})).total).toBe(0)
  const result = await dst.json('restore', restore)
  expect(result).toEqual({ count: 2, rebind: [] })
  expect(await dst.json('restore', restore)).toEqual(result)
  const restored = await dst.json(preprint.id)
  const picks = [{ id: restored.id, sourceId: restored.id, revision: restored.revision }]
  await dst.json('choose', { requestId: 'selection', picks })
  const undo = { requestId: 'undo', mergeId: merged.mergeId }
  expect(await dst.json('undo', undo)).toEqual({ mergeId: merged.mergeId })
  expect(dst.host.state('owner').picks).toHaveLength(0)
  expect(await dst.json('undo', undo)).toEqual({ mergeId: merged.mergeId })
  expect((await dst.call('undo', { ...undo, requestId: 'duplicate' })).status).toBe(409)
  expect(await dst.json(preprint.id)).toMatchObject({ workId: original.workId, citation: original.citation })
  expect(await dst.json(published.id)).toMatchObject({ workId: target.workId, citation: target.citation })
})

test('enrichment requires a separate action, exposes only the DOI, preserves corrections and reports cooldown', async () => {
  await using h = harness()
  const doi = '10.1234/look-up'
  const requests: string[] = []
  const settings = spyOn(SettingsService.prototype, 'getUserSettings').mockResolvedValue({})
  const fetch = globalThis.fetch
  globalThis.fetch = new Proxy(fetch, {
    apply(_fn, _ctx, [url, init]) {
      requests.push(JSON.stringify({ url, init }))
      return Promise.resolve(Response.json({ message: { DOI: doi, title: ['Public record'], issued: { 'date-parts': [[2020]] } } },
        { headers: { 'x-rate-limit-limit': '1', 'x-rate-limit-interval': '120s' } }))
    },
  })
  try {
    await h.select()
    const { items: [p] } = await h.json('import', { requestId: 'doi', input: doi })
    const saved = await h.json(p.id, {
      expectedRevision: p.revision, requestId: 'user', citation: { title: 'Private correction' },
    }, 'PATCH')
    const path = p.id + '/enrich'
    const confirm = { requestId: 'lookup', expectedRevision: saved.revision, provider: 'crossref', network: true }
    expect((await h.call(path, { ...confirm, network: false })).status).toBe(400)
    expect((await h.call(path, { ...confirm, expectedRevision: p.revision })).status).toBe(409)
    expect(requests).toEqual([])
    expect(settings).not.toHaveBeenCalled()
    const receipt = await h.json(path, confirm)
    expect(receipt).toMatchObject({ status: 'ok', id: p.id, conflict: true })
    expect(await h.json(path, confirm)).toEqual(receipt)
    const detail = await h.json(p.id)
    expect(detail.citation).toMatchObject({ title: 'Private correction', year: 2020, doi })
    expect(detail.alternatives.at(-1).citation.title).toBe('Public record')
    const retry = await h.json(path, { ...confirm, requestId: 'again', expectedRevision: receipt.revision }, 'POST', 429)
    expect(retry.retryAfterMs).toBeGreaterThan(0)
    expect(requests).toHaveLength(1)
    expect(JSON.parse(requests[0]!)).toMatchObject({
      url: 'https://api.crossref.org/works/10.1234%2Flook-up', init: { method: 'GET', credentials: 'omit', redirect: 'error' },
    })
    expect(requests[0]).not.toContain('Private correction')
    expect(requests[0]).not.toContain(p.id)
  } finally {
    globalThis.fetch = fetch
    settings.mockRestore()
  }
})

test('only the user can edit text, with the original attribution and still verified evidence', async () => {
  await using h = harness()
  await h.select()
  const batch = await h.json('import', { requestId: 'pdf', pdf: {
    storage: 'managed', name: 'sample.pdf', data: Buffer.from(h.bytes).toString('base64'),
  } }, 'POST', 202)
  await migrationMaintenance.drain()
  const [{ id, sourceId }] = (await h.json('jobs/' + batch.id)).results[0].items
  const paper = await h.json(id)
  const pick = { id, sourceId, revision: paper.revision, sourceRevision: paper.attachments[0].revision }
  await h.json('choose', { requestId: 'choose', picks: [pick] })
  const ref = (await h.json('search', { query: '验证', sourceIds: [sourceId], limit: 1 })).page.refs[0]
  const links = [{ claimId: 'sample', relation: 'supports', ref }]
  await h.json('chat', { requestId: 'link', targetSessionId: 'chat', shareWithModel: true, expectedPicks: [pick] })
  const args = ['--sdk-url', 'ws://127.0.0.1:1234/sdk/chat?token=synthetic']
  bindPaperLaunch(args, 'chat', h.home)
  const grant = new URL(args[1]!).searchParams.get('paperGrant')!
  expect((await h.tool({ action: 'note', requestId: 'agent-note', id, kind: 'claim', text: 'Original',
    expectedRevision: paper.revision, links }, grant)).status).toBe(200)
  const noted = await h.json(id)
  const [original] = noted.notes
  expect(original).toMatchObject({ author: 'agent', kind: 'claim', links })
  const path = id + '/notes/' + original.id
  const update = { requestId: 'edit', expectedRevision: noted.revision, text: ' Corrected ' }
  expect((await h.tool({ ...update, id, noteId: original.id, action: 'editNote' }, grant)).status).toBe(400)
  expect((await h.call(path, { ...update, author: 'user', links: [] }, 'PATCH')).status).toBe(400)
  expect((await h.call(path, { ...update, text: ' ' }, 'PATCH')).status).toBe(400)
  expect((await h.call(path, update, 'POST')).status).toBe(400)
  expect((await h.call(id + '/notes', update, 'PATCH')).status).toBe(404)
  expect((await h.call(id + '/notes/missing', update, 'PATCH')).status).toBe(404)
  await h.json('choose', { requestId: 'metadata', picks: [{ id, sourceId: id, revision: noted.revision }] })
  expect((await h.call(path, update, 'PATCH')).status).toBe(409)
  expect((await h.json(id)).notes).toEqual([original])
  await h.json('choose', { requestId: 'again', picks: [{ ...pick, revision: noted.revision }] })
  const result = await h.json(path, update, 'PATCH')
  expect(result).toEqual({ noteId: original.id, id, revision: expect.any(String) })
  expect(result.revision).not.toBe(noted.revision)
  expect(h.host.state('owner').picks).toEqual([])
  expect(await h.json(path, update, 'PATCH')).toEqual(result)
  expect((await h.call(path, { ...update, text: 'Different' }, 'PATCH')).status).toBe(409)
  expect((await h.call(path, { ...update, requestId: 'stale' }, 'PATCH')).status).toBe(409)
  const edited = await h.json(id)
  expect(edited.notes).toEqual([{ ...original, text: 'Corrected', userEditedAt: expect.any(String) }])
  expect(Date.parse(edited.notes[0].userEditedAt)).toBeGreaterThanOrEqual(Date.parse(original.createdAt))
})

test('only an explicitly linked fresh chat gets the scoped SDK grant, and a switch or revision change invalidates it', async () => {
  await using h = harness()
  const state = await h.select()
  const { items: [p] } = await h.json('import', { requestId: 'id', input: '10.1234/a' })
  const args = ['--sdk-url', 'ws://127.0.0.1:1234/sdk/chat?token=synthetic']
  const picks = [{ id: p.id, sourceId: p.id, revision: p.revision }]
  const link = { requestId: 'link', targetSessionId: 'chat', shareWithModel: true, expectedPicks: picks }
  expect((await h.call('chat', link)).status).toBe(409)
  expect((await h.call('chat', { ...link, shareWithModel: false })).status).toBe(400)
  await h.json('choose', { requestId: 'picks', picks })
  expect(await h.json('review', { expectedPicks: picks })).toEqual([{ sourceId: p.id, title: '10.1234/a' }])
  expect((await h.call('chat', { ...link, expectedPicks: undefined })).status).toBe(400)
  expect((await h.call('chat', { ...link, expectedPicks: [{ ...picks[0], revision: 'older' }] })).status).toBe(409)
  h.state.observed = 'chat'
  expect((await h.call('chat', link)).status).toBe(409)
  h.state.observed = ''
  for (const targetSessionId of ['unrelated', 'used']) {
    expect((await h.call('chat', { ...link, targetSessionId })).status).toBe(409)
  }
  bindPaperLaunch(args, 'chat', h.home)
  expect(args).toHaveLength(2)
  expect((await h.json('chat', link)).chatId).toBe('chat')
  expect((await h.json('chat', link)).chatId).toBe('chat')
  const same = { requestId: 'same', expectedRevision: p.revision, labels: { favorite: false } }
  expect(await h.json(p.id, same, 'PATCH')).toEqual({ id: p.id, revision: p.revision })
  expect(await h.json(p.id, same, 'PATCH')).toEqual({ id: p.id, revision: p.revision })
  expect(h.host.state('owner')).toMatchObject({ picks, chatId: 'chat' })
  bindPaperLaunch(args, 'chat', 'unrelated')
  bindPaperLaunch(args, 'owner', h.home)
  expect(args).toHaveLength(2)
  bindPaperLaunch(args, 'chat', h.home)
  const grant = new URL(args[1]!).searchParams.get('paperGrant')!
  expect(grant).toBeTruthy()
  expect(args.slice(-3)).toEqual(['--strict-mcp-config', '--tools', 'ResearchLibrary,Workflow'])
  const catalog = { action: 'catalog' }
  expect((await h.tool(catalog, grant, 'unrelated')).status).toBe(403)
  expect((await h.tool(catalog, 'bad')).status).toBe(403)
  expect((await h.tool({ ...catalog, papers: true }, grant)).status).toBe(400)
  expect(await (await h.tool(catalog, grant)).json()).toMatchObject({ total: 1, records: [{ id: p.id }] })
  const note = { action: 'note', requestId: 'tool-note', id: p.id, kind: 'note', text: 'To read', expectedRevision: p.revision }
  expect((await h.tool(note, grant)).status).toBe(200)
  expect((await h.tool(note, grant)).status).toBe(200)
  expect(await (await h.tool({ action: 'notes', id: p.id }, grant)).json()).toMatchObject({ notes: [{ author: 'agent', text: 'To read' }] })
  const first = await h.json(p.id)
  expect(first.notes).toHaveLength(1)
  const second = await (await h.tool({ ...note, requestId: 'next', text: 'Another', expectedRevision: first.revision }, grant)).json() as { revision: string }
  expect((await h.tool(note, grant)).status).toBe(200)
  expect(h.host.state('owner').picks[0]?.revision).toBe(second.revision)
  await h.json('import', { requestId: 'id', input: '10.1234/a' })
  expect((await h.tool(catalog, grant)).status).toBe(200)
  expect((await h.json(p.id)).notes).toHaveLength(2)
  await h.json('import', { requestId: 'changed', input: '@article{x,title={New provenance},doi={10.1234/a}}' })
  expect(h.state.stopped).toEqual(['chat'])
  expect(isPaperSession('chat')).toBe(false)
  expect((await h.tool(catalog, grant)).status).toBe(403)
  const current = await h.json(p.id)
  await h.json('choose', { requestId: 'second', picks: [{ ...picks[0], revision: current.revision }] })
  await h.json('chat', { ...link, requestId: 'new', targetSessionId: 'new-chat', expectedPicks: h.host.state('owner').picks })
  const op = await h.host.access('owner', state.revision, new AbortController().signal)
  try {
    emitSessionTurnEvent({ type: 'stopped', sessionId: 'new-chat' })
    expect(isPaperSession('new-chat')).toBe(false)
    emitSessionTurnEvent({ type: 'deleted', sessionId: 'owner' })
    expect(() => op.check()).toThrow()
  } finally {
    op.store.close()
  }
})

test('job cancellation and in-flight disable both stop publication with no partial source or text leak', async () => {
  await using h = harness()
  await h.select()
  for (const key of ['cancel', 'disable']) {
    const started = Promise.withResolvers<void>()
    h.pause(async signal => {
      started.resolve()
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    })
    const { id } = await h.json('import', { requestId: key, pdf: { storage: 'external', relative: 'local.pdf' } }, 'POST', 202)
    await started.promise
    if (key === 'cancel') await h.json('jobs/' + id, undefined, 'DELETE')
    else await h.select(false, 'stop')
    await migrationMaintenance.drain()
    if (key === 'cancel') expect((await h.json('jobs/' + id)).status).toBe('cancelled')
    else {
      expect((await h.call('jobs/' + id)).status).toBe(403)
      await h.select(true, 'reopen')
      expect((await h.call('jobs/' + id)).status).toBe(404)
    }
    expect((await h.json('catalog', {})).total).toBe(0)
  }
})

test('links persist at the project root but a narrower workspace cannot open another folder', () => {
  const root = join(tmpdir(), 'closed-project')
  const folder = projectPdfPaths(root, join(root, '研究'))
  const whole = projectPdfPaths(root, root)
  const sibling = projectPdfPaths(root, join(root, 'sibling'))
  const path = folder.projectPath('drafts/论文.pdf')
  expect(path).toBe('研究/drafts/论文.pdf')
  expect(whole.workspacePath(path)).toBe(path)
  expect(folder.workspacePath(path)).toBe('drafts/论文.pdf')
  expect(() => sibling.workspacePath(path)).toThrow()
  for (const value of ['../private.pdf', 'https://example.invalid/test.pdf', 'C:\\private.pdf', 'p.txt']) {
    expect(() => folder.projectPath(value)).toThrow()
    expect(() => whole.workspacePath(value)).toThrow()
  }
})

test('only a live watch for the enabled revision admits reads, imports and restores', async () => {
  await using h = harness()
  const enabled = await h.selectOnly()
  const baseline = h.state.calls
  expect((await h.call('catalog', {})).status).toBe(403)
  expect((await h.call('import', { requestId: 'early', input: '10.1234/local' })).status).toBe(403)
  expect((await h.call('restore', {})).status).toBe(403)
  expect((await h.call('restore-part', {})).status).toBe(403)
  expect(h.state.calls).toBe(baseline)
  expect(readdirSync(h.home)).toEqual([])
  expect(h.host.state('owner').revision).toBe(enabled.revision)
  const watch = await h.call('selection/owner/watch')
  const owner = watch.body!.getReader()
  expect((await owner.read()).value).toEqual(new Uint8Array([1]))
  expect((await h.json('catalog', {})).total).toBe(0)
  await owner.cancel()
  expect((await h.call('catalog', {}, 'POST', undefined, undefined, enabled.revision)).status).toBe(403)
  const next = await h.selectOnly(true, 'next')
  expect(next.revision).not.toBe(enabled.revision)
  expect((await h.call('catalog', {})).status).toBe(403)
  await h.selectOnly(false, 'close-before-watch')
  expect(h.host.state('owner').selection.papers).toBe(false)
})

test('renderer disconnect closes only its own revision without opening a library or touching the workspace', async () => {
  await using h = harness()
  const first = await h.selectOnly()
  const ctl = new AbortController()
  const reader = h.host.watch('owner', first.revision, ctl.signal).getReader()
  expect((await reader.read()).value).toEqual(new Uint8Array([1]))
  const next = await h.selectOnly(true, 'replacement')
  expect((await reader.read()).done).toBe(true)
  ctl.abort()
  expect(h.host.state('owner').revision).toBe(next.revision)
  expect(h.host.state('owner').selection.papers).toBe(true)
  const watch = await h.call('selection/owner/watch')
  expect(watch.status).toBe(200)
  await watch.body!.cancel()
  expect(h.host.state('owner').selection.papers).toBe(false)
  expect((await h.call('selection/owner/watch')).status).toBe(403)
  expect(h.state.calls).toBe(2)
  expect(readdirSync(h.home)).toEqual([])
  const after = await h.selectOnly(true, 'after')
  const signal = new AbortController()
  const stream = h.host.watch('owner', after.revision, signal.signal)
  signal.abort()
  expect(h.host.state('owner').selection.papers).toBe(false)
  await stream.cancel()
})

test('a missing owner or paired workspace terminates the affected grant even if that folder returns', async () => {
  await using h = harness()
  await h.select()
  const { items: [paper] } = await h.json('import', { requestId: 'work', input: '10.1234/local' })
  const picks = [{ id: paper.id, sourceId: paper.id, revision: paper.revision }]
  await h.json('choose', { requestId: 'picks', picks })
  await h.json('chat', { requestId: 'link', expectedPicks: picks, targetSessionId: 'chat', shareWithModel: true })
  const args = ['--sdk-url', 'ws://127.0.0.1:1234/sdk/chat?token=temporary']
  bindPaperLaunch(args, 'chat', h.home)
  const grant = new URL(args[1]!).searchParams.get('paperGrant')!
  h.state.failed = 'chat'
  expect((await h.tool({ action: 'catalog' }, grant)).status).toBe(403)
  expect(h.state.stopped).toEqual(['chat'])
  expect(h.host.state('owner').chatId).toBeUndefined()
  h.state.failed = ''
  expect((await h.tool({ action: 'catalog' }, grant)).status).toBe(403)
  expect((await h.call('catalog', {})).status).toBe(200)
  h.state.failed = 'owner'
  expect((await h.call('catalog', {})).status).toBe(403)
  h.state.failed = ''
  expect((await h.call('catalog', {})).status).toBe(403)
})

test('replacing a library at the same location closes the old selection before opening its contents', async () => {
  await using h = harness()
  await h.select()
  const { items: [p] } = await h.json('import', { requestId: 'add', input: '10.1234/old' })
  await h.json('choose', { requestId: 'pick', picks: [{ id: p.id, sourceId: p.id, revision: p.revision }] })
  const db = join(h.home, 'cloudspire', 'research', 'v1', 'fixture-project', 'papers', 'library.sqlite')
  renameSync(db, db + '.fixture')
  expect((await h.call('catalog', {})).status).toBe(403)
  expect(h.host.state('owner').selection.papers).toBe(false)
  renameSync(db + '.fixture', db)
  expect((await h.call('catalog', {})).status).toBe(403)
  await h.select(true, 'reopened')
  expect((await h.json('catalog', {})).records[0].id).toBe(p.id)
})

test('large backup frames round-trip a shared managed original once and require a fresh grant for linked files', async () => {
  await using src = harness()
  await src.select()
  const pdf = { storage: 'managed', name: 'article.pdf', data: Buffer.from(src.bytes).toString('base64') }
  const batch = await src.json('import', { requestId: 'batch', items: [
    { requestId: 'a', pdf, input: '10.1234/a' },
    { requestId: 'b', pdf, input: '10.1234/b' },
    { requestId: 'c', pdf: { storage: 'external', relative: 'local.pdf' }, input: '10.1234/c' },
  ] }, 'POST', 202)
  await migrationMaintenance.drain()
  const { results } = await src.json('jobs/' + batch.id)
  const a = results[0].items[0]
  const file = (await src.json(a.id)).attachments[0]
  await src.json('choose', { requestId: 'choose', picks: [{
    id: a.id, revision: a.revision, sourceId: a.sourceId, sourceRevision: file.revision,
  }] })
  const ref = (await src.json('read', { sourceId: a.sourceId, page: 2, offset: 1 })).records[0].ref
  await src.json(a.id + '/notes', {
    requestId: 'claim', expectedRevision: a.revision, text: 'Test claim', kind: 'claim',
    links: [{ ref, claimId: 'test', relation: 'supports' }],
  })
  const frames: Record<string, any>[] = []
  let cursor
  do {
    const result = await src.json('backup-part', { cursor })
    frames.push(result.frame)
    cursor = result.cursor
  } while (cursor && frames.length < 12)
  expect(frames.map(f => f.kind)).toEqual(['start', 'records', 'file', 'parsed', 'parsed', 'finish'])
  expect(frames[2]!.data).toBe(pdf.data)
  expect(JSON.stringify(frames)).not.toContain('"relative"')

  await using dst = harness()
  await dst.select()
  const send = (index: number) => dst.json('restore-part', { requestId: 'restore', index, frame: frames[index], cancel: false })
  for (let i = 0; i < frames.length - 1; i++) {
    expect(await send(i)).toEqual({ next: i + 1 })
    expect((await dst.json('catalog', {})).total).toBe(0)
  }
  const result = await send(frames.length - 1)
  expect(result.count).toBe(3)
  expect(result.rebind).toEqual([results[2].items[0].sourceId])
  expect(dst.state.reads).toEqual([])
  const restored = await dst.json(a.id)
  const relink = restored.notes[0].links[0].ref
  expect(relink.scopeId).not.toBe(ref.scopeId)
  expect(relink.sourceId).toBe(a.sourceId)
  await dst.json('choose', { requestId: 'current', picks: [{
    id: a.id, revision: restored.revision, sourceId: a.sourceId, sourceRevision: file.revision,
  }] })
  expect(await dst.json('resolve', { ref: relink })).toMatchObject({ status: 'verified', quote: '中文验证' })
  expect(await dst.json('resolve', { ref })).toEqual({ status: 'unavailable' })
  // A lost final response can be retried without repeating restore or invalidating a later choice.
  expect(await send(frames.length - 1)).toEqual(result)
  expect(await dst.json('resolve', { ref: relink })).toMatchObject({ status: 'verified' })
  expect((await dst.call('restore-part', {
    requestId: 'restore', index: frames.length - 1, frame: { kind: 'finish', digest: '0'.repeat(64) }, cancel: false,
  })).status).toBe(409)
  expect((await dst.call('restore-part', { requestId: 'again', index: 0, frame: frames[0], cancel: false })).status).toBe(409)
})

test('multi-part backup cursors reject concurrent changes and interrupted, corrupt or reordered restores publish nothing', async () => {
  await using src = harness()
  await src.select()
  await src.json('import', { requestId: 'id', input: '10.1234/old' })
  const header = await src.json('backup-part', {})
  const data = await src.json('backup-part', { cursor: header.cursor })
  await src.json('import', { requestId: 'id2', input: '10.1234/changed' })
  expect((await src.call('backup-part', { cursor: data.cursor })).status).toBe(409)

  await using dst = harness()
  await dst.select()
  const frame = (index: number, part: unknown) => ({ index, frame: part, requestId: 'restore', cancel: false })
  for (const action of ['cancel', 'wrong-order', 'wrong-digest', 'close']) {
    await dst.json('restore-part', frame(0, header.frame))
    await dst.json('restore-part', frame(1, data.frame))
    if (action === 'cancel') {
      expect((await dst.call('restore-part', { requestId: 'other', cancel: true })).status).toBe(409)
      expect(await dst.json('restore-part', { requestId: 'restore', cancel: true })).toEqual({ cancelled: true })
    } else if (action === 'close') {
      await dst.select(false, 'end')
      await dst.select(true, 'resume')
    } else {
      const finish = { kind: 'finish', digest: '0'.repeat(64) }
      const request = action === 'wrong-order' ? frame(3, data.frame) : frame(2, finish)
      expect((await dst.call('restore-part', request)).status).toBe(409)
    }
    expect((await dst.json('catalog', {})).total).toBe(0)
  }
  await migrationMaintenance.drain()
})

test('reference pages preserve later methods, support partial and empty rows, and expire with the selected versions', async () => {
  await using h = harness()
  await h.select()
  const many = Array.from({ length: 140 }, (_, i) => '10.6000/' + i)
  const rows = Array.from({ length: 28 }, (_, i) => many.slice(i * 5, i * 5 + 5).join(' '))
  const documents = [
    ['Methods', 'First method.', 'References', ...rows, ...Array(136).fill('Unresolved title.'), '10.6000/end'],
    ['Methods', 'Later method.', 'References', '10.6000/later'],
  ]
  const batch = await h.json('import', {
    requestId: 'bulk',
    items: documents.map((lines, i) => ({
      requestId: 'paper-' + i,
      pdf: { storage: 'managed', name: i + '.pdf', data: Buffer.from(createSyntheticPdf([lines])).toString('base64') },
    })),
  }, 'POST', 202)
  await migrationMaintenance.drain()
  const items = (await h.json('jobs/' + batch.id)).results
  const picks = []
  for (const item of items) {
    const [{ id, sourceId }] = item.items
    const paper = await h.json(id)
    picks.push({ id, sourceId, revision: paper.revision, sourceRevision: paper.attachments[0].revision })
  }
  const [target] = (await h.json('import', { requestId: 'later', input: '10.6000/later' })).items
  picks.push({ id: target.id, sourceId: target.id, revision: target.revision })
  const sourceIds = picks.map(p => p.sourceId)
  await h.json('choose', { requestId: 'share', picks })
  await h.json('chat', { requestId: 'link', targetSessionId: 'chat', shareWithModel: true, expectedPicks: picks })
  const args = ['--sdk-url', 'ws://127.0.0.1:1234/sdk/chat?token=synthetic']
  bindPaperLaunch(args, 'chat', h.home)
  const grant = new URL(args[1]!).searchParams.get('paperGrant')!
  const compare = await h.json('compare', { sourceIds })
  expect(compare.timeline[1].extracts).toMatchObject([{ quote: 'Later method.' }])
  const start = await h.json('references', { sourceIds })
  expect(start.nextCursor).toBeTruthy()
  expect(start.nextCursor).toEqual(compare.nextCursor)
  expect(start.references[0].citations).toEqual(compare.timeline[0].citations)
  expect(start.references[0].citations).toHaveLength(32)
  const input = { sourceIds, cursor: start.nextCursor }
  const tool = await h.tool({ action: 'references', ...input }, grant)
  expect(tool.status).toBe(200)
  expect(await tool.json()).toEqual(await h.json('references', input))
  await h.json('references', { ...input, cursor: input.cursor + 'a' }, 'POST', 409)
  await h.json('references', { ...input, sourceIds: [...sourceIds].reverse() }, 'POST', 409)
  await h.json('references', { ...input, sourceIds: ['other'] }, 'POST', 404)

  const all = []
  let page = start
  let empty = 0
  for (let n = 0; n < 12; n++) {
    const before = all.length
    for (const source of page.references) all.push(...source.citations)
    if (all.length === before) empty++
    if (!page.nextCursor) break
    page = await h.json('references', { sourceIds, cursor: page.nextCursor })
  }
  expect(empty).toBeGreaterThan(0)
  expect(page.nextCursor).toBeUndefined()
  expect(all.map(c => c.identifier)).toEqual([...many, '10.6000/end', '10.6000/later'])
  expect(all.at(-1)).toMatchObject({ to: target.id })
  expect(await h.json('locate', { ref: all[32].ref })).toMatchObject({
    status: 'verified', anchor: { page: 1, paragraph: 10 }, quote: expect.stringContaining('10.6000/32'),
  })
  await h.json('choose', { requestId: 'renew', picks })
  await h.json('references', input, 'POST', 409)
  expect((await h.tool({ action: 'references', ...input }, grant)).status).toBe(403)
  await h.select(false, 'close')
  expect((await h.call('references', input)).status).toBe(403)
})
