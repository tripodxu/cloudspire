import { describe, expect, test } from 'bun:test'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { createPaperSource } from '../library/source.js'
import { packet } from './inference.js'
import {
  resolveResearchSelection,
  type ResearchPage, type ResearchSource, type ResearchUnit,
} from '../../../../shared/research.js'
import {
  materialFingerprint, sourceFingerprint, withSources,
  type SourceContext, type SourceGrant, type SourcePorts, type SourceReaders,
} from './sources.js'

const selected = (papers = true, github = true, brainstorm = true) =>
  resolveResearchSelection({ version: 1, papers, github, brainstorm })

function fixture(ids = ['same'], privateIds: string[] = []) {
  const cancel = new AbortController()
  const paperControl = new AbortController()
  const githubControl = new AbortController()
  const lifetime = new AbortController()
  const identity = { sessionId: 'parent', projectKey: 'project-A', principal: 'local-profile' }
  const attachment = { id: 'edition', revision: 'book1', sourceId: 'same', sourceRevision: 'parser1' }
  const paper: SourceGrant & { kind: 'paper' } = {
    ...identity, kind: 'paper', scopeId: 'library', revision: 'P', signal: paperControl.signal,
    expectedPicks: [attachment],
  }
  const github: SourceGrant & { kind: 'github' } = {
    ...identity, kind: 'github', scopeId: 'repository', revision: 'G', epoch: 'epoch', account: 'userA',
    signal: githubControl.signal, subscriptions: ids.map(sourceId => ({
      sourceId, generation: 7, visibility: privateIds.includes(sourceId) ? 'private' : 'public',
    })),
  }
  const calls = { borrow: [] as string[][], picks: 0, searches: 0, reads: 0, attempts: 0, requests: 0 }
  const context: SourceContext = {
    ...identity, selection: selected(), signal: cancel.signal, current: () => true,
    chosen: {
      papers: { revision: 'P', expectedPicks: [{ ...attachment }] },
      github: { revision: 'G', epoch: 'epoch', sourceIds: [...ids] }, online: false,
    },
    onRevalidation: () => { calls.attempts++ },
  }
  const unit = (kind: 'paper' | 'github', unitId = 'unit-1', sourceId = 'same'): ResearchUnit => ({
    scopeId: kind === 'paper' ? 'library' : 'repository', kind, sourceId, unitId,
    revision: kind === 'paper' ? 'parser1' : 'sha-1',
    text: (kind === 'paper' ? '论文' : '代码') + '🧪 ABI fixture ' + unitId,
  })
  const ref = (...args: Parameters<typeof unit>) => createEvidenceRef(unit(...args), 2, 8)
  const state = {
    failOnRequest: 0, paperScope: 'library', githubScope: 'repository',
    overrideIds: undefined as string[] | undefined,
    authorize: () => true,
    delay: undefined as Promise<void> | undefined,
    search: undefined as ResearchSource['search'],
    overview: undefined as (() => Promise<ResearchPage>) | undefined,
  }
  function view() {
    if (++calls.requests === state.failOnRequest) throw new Error('Private owner request failed')
  }
  const ports: SourcePorts = {
    grant: kind => state.authorize() ? kind === 'paper' ? paper : github : undefined,
    paperHost: {
      async withSource(input, use) {
        calls.picks++
        expect(input).toMatchObject({ sessionId: identity.sessionId, revision: paper.revision, expectedPicks: paper.expectedPicks })
        const sourceIds = input.expectedPicks.filter(pick => pick.sourceRevision).map(pick => pick.sourceId)
        return use({
          scopeId: state.paperScope, sourceIds, source: {
            kind: 'paper',
            async search(input, signal) {
              calls.searches++
              if (state.search) return state.search(input, signal)
              return { refs: [ref('paper')], incomplete: false }
            },
            async readUnit(key) {
              calls.reads++
              if (state.delay) await state.delay
              return unit('paper', key.unitId, key.sourceId)
            },
          },
        })
      },
    },
    githubHost: {
      async withSource(input, sourceIds, signal, use) {
        expect(input).toEqual({ sessionId: identity.sessionId, revision: github.revision, epoch: github.epoch })
        expect(signal.aborted).toBeFalse()
        calls.borrow.push([...sourceIds])
        const verify = () => { if (sourceIds.some(id => privateIds.includes(id))) view() }
        verify()
        try {
          return await use({
            scopeId: state.githubScope, sourceIds: state.overrideIds ?? sourceIds, overview: state.overview, source: {
              kind: 'github',
              async search(input, signal) {
                calls.searches++
                verify()
                if (state.search) return state.search(input, signal)
                return { refs: [ref('github', 'unit-1', input.sourceIds[0])], incomplete: false }
              },
              async readUnit(key) {
                calls.reads++
                verify()
                if (state.delay) await state.delay
                return unit('github', key.unitId, key.sourceId)
              },
            },
          }, lifetime.signal)
        } finally {
          lifetime.abort()
        }
      },
    },
  }
  const use = <T>(fn: (readers: SourceReaders) => Promise<T>) => withSources(ports, context, fn)
  return { ports, context, use, paper, github, githubControl, paperControl, cancel, lifetime, state, calls, unit, ref }
}

describe('borrow only the explicitly selected, currently owned sources', () => {
  test('paper overview receives only verified literal anchors and adds checked background within one page', async () => {
    const f = fixture()
    const hit = f.ref('paper')
    const lead = f.ref('paper', 'second')
    const owner = f.ports.paperHost!
    let calls = 0
    f.ports.paperHost = { withSource: (input, use) => owner.withSource(input, access => use({
      ...access,
      async overview(signal, hits) {
        calls++
        expect(signal.aborted).toBeFalse()
        expect(hits).toEqual([hit])
        return { refs: [hit, lead], incomplete: false }
      },
    })) }
    await f.use(async readers => {
      expect((await readers.search('paper', ['ABI'])).hits).toHaveLength(1)
      expect(calls).toBe(0)
      const result = await readers.search('paper', ['ABI', 'fixture'], true)
      expect(result.coverage).toEqual({ kind: 'paper', pages: 3, verified: 2, gaps: [] })
      expect(result.hits.map(row => [row.ref, row.overview])).toEqual([[hit, undefined], [lead, true]])
      expect(readers.networkRequests()).toBe(0)
      expect(calls).toBe(1)
    })
  })

  test('only model excerpts hide suspect notation, even for a cropped anchor or duplicate source', async () => {
    const f = fixture()
    const text = '🧪 4ab yields 6xy.'
    const unit = { ...f.unit('paper'), text }
    const boxes = ['4', '6'].flatMap((digit, i) => {
      const start = text.indexOf(digit)
      return [
        { start, end: start + 1, x: i * 80, y: 10, width: 7, height: 10 },
        { start: start + 1, end: start + 3, x: i * 80 + 7, y: 13, width: 8, height: 7.5 },
      ]
    })
    const source = createPaperSource({
      scopeId: unit.scopeId, grantId: 'grant', selected: [unit], canRead: () => true,
      reader: {
        generation: () => 'one', inspect: () => ({ revision: unit.revision, count: 1, incomplete: false }),
        read: (_, unitId) => ({ ...unit, unitId, boxes }), scan: () => ({ rows: [], scanned: 1 }),
      },
    })
    const whole = createEvidenceRef(unit, 0, text.length)
    const cropped = createEvidenceRef({ ...unit, unitId: 'overview' }, text.indexOf('a'), text.indexOf('x'))
    f.ports.paperHost = { withSource: (_, use) => use({
      scopeId: unit.scopeId, sourceIds: [unit.sourceId],
      source: { ...source, search: async () => ({ refs: [whole], incomplete: false }) },
      overview: async () => ({ refs: [cropped], incomplete: false }),
    }) }
    await f.use(async readers => {
      const { hits } = await readers.search('paper', ['yields'], true)
      expect(hits.map(h => h.quote)).toEqual([text, 'ab yields 6'])
      const rows = hits.map(h => ({ ...h, ...readers.describe(h.ref) }))
      const duplicate = { ...rows[0]!, ref: createEvidenceRef({ ...unit, unitId: 'duplicate' }, 0, text.length) }
      const input = {
        requestId: 'test', question: 'Compare', chosen: { online: false }, materials: [],
        strategy: 'dispute' as const, language: 'en' as const,
        budget: { calls: 3, tokens: 24_000, seconds: 30, concurrency: 1 },
      }
      for (const stage of ['propose', 'challenge', 'dispute'] as const) {
        const data = packet(stage, input, [duplicate, ...rows], [], [], undefined, readers.uncertainNotation)
        expect(JSON.parse(data.request.content).evidence.map((row: { text: string }) => row.text))
          .toEqual(['🧪 □ yields □.', '□ yields □'])
        expect(data.request.system).toContain('original PDF page')
        expect(data.lookup.get('E1')?.map(q => q.quote)).toEqual([text, text])
      }
      expect(await readers.resolve(whole)).toEqual({ status: 'verified', ref: whole, quote: text })
      expect(await readers.original(cropped)).toBe(text)
      expect(packet('propose', input, [duplicate], [], [], undefined, readers.uncertainNotation).request.system)
        .not.toContain('original PDF page')
    })
  })

  test('activity sampling rejects unselected anchors and is never attempted for a private grant', async () => {
    const privateOwner = fixture(['public', 'secret'], ['secret'])
    privateOwner.context.chosen.online = true
    privateOwner.state.search = async () => ({ refs: [], incomplete: false })
    privateOwner.state.overview = async () => { throw Error('Private grants cannot be sampled') }
    const noMatch = await privateOwner.use(readers => readers.search('github', ['未匹配'], true))
    expect(noMatch.hits).toEqual([])
    expect(noMatch.coverage.gaps).toContain('no-match')

    const offline = fixture(['public', 'secret'], ['secret'])
    offline.state.search = async () => ({ refs: [], incomplete: false })
    offline.state.overview = async () => ({ refs: [offline.ref('github', 'event', 'public')], incomplete: false })
    const sampled = await offline.use(readers => readers.search('github', ['未匹配'], true))
    expect(offline.calls.borrow).toEqual([['public']])
    expect(offline.calls.requests).toBe(0)
    expect(sampled.hits.map(hit => hit.ref.sourceId)).toEqual(['public'])
    expect(sampled.coverage.gaps).toContain('offline')

    for (const kind of ['github', 'paper'] as const) {
      const owner = fixture()
      owner.state.search = async () => ({ refs: [], incomplete: false })
      const ref = kind === 'github' ? owner.ref('github', 'event', 'outside') : owner.ref('paper')
      owner.state.overview = async () => ({ refs: [ref], incomplete: false })
      await expect(owner.use(readers => readers.search('github', ['未匹配'], true))).rejects.toThrow()
      expect(owner.calls.reads).toBe(0)
    }
  })

  test('a bounded activity sample retains incomplete coverage and respects verification limits', async () => {
    const owner = fixture()
    owner.state.search = async () => ({ refs: [], incomplete: false })
    owner.state.overview = async () => ({
      refs: Array.from({ length: 20 }, (_, index) => owner.ref('github', 'event-' + index)), incomplete: true,
    })
    const result = await owner.use(readers => readers.search('github', ['新变化'], true))
    expect(result.hits).toHaveLength(10)
    expect(result.hits.every(hit => hit.overview)).toBeTrue()
    expect(result.coverage).toMatchObject({ pages: 2, verified: 10, gaps: ['incomplete', 'limit'] })
    expect(owner.calls.reads).toBe(10)
  })
  test('optional owners are not touched when absent or not selected, and cannot turn themselves on', async () => {
    const f = fixture([])
    f.context.chosen.papers = undefined
    f.context.selection = selected(false, false)
    f.ports.grant = () => { throw Error('unexpected grant lookup') }
    await f.use(async readers => {
      for (const kind of ['paper', 'github'] as const) {
        expect((await readers.search(kind, ['topic'])).coverage.gaps).toEqual(['unavailable'])
      }
    })
    expect(f.calls.picks + f.calls.borrow.length).toBe(0)

    f.context.chosen.github!.sourceIds = ['same']
    await expect(f.use(async () => 'never')).rejects.toThrow('authorization')
    delete f.ports.githubHost
    await f.use(async readers => expect((await readers.search('github', ['query'])).coverage.gaps).toEqual(['unavailable']))
    f.context.selection = selected(true, true, false)
    await expect(f.use(async () => 'never')).rejects.toThrow('authorization')
  })

  test.each([0, 1, 64, 65])('GitHub with %i selected subscriptions', async count => {
    const ids = Array.from({ length: count }, (_, i) => 'project.' + i)
    const f = fixture(ids)
    f.context.chosen.papers = undefined
    f.context.selection = selected(false, true)
    const result = f.use(readers => readers.search('github', ['topic']))
    if (count > 64) await expect(result).rejects.toThrow('64')
    else expect((await result).coverage.verified).toBe(count ? 1 : 0)
    expect(f.calls.borrow).toEqual(count === 0 || count > 64 ? [] : [ids])
    expect(f.calls.picks).toBe(0)
  })

  test('each pick and the order bind the edition, attachment, parser and metadata-only material', async () => {
    const f = fixture([])
    f.context.selection = selected(true, false)
    const metadata = { id: 'citation', revision: 'v1', sourceId: 'citation' }
    const paper = f.paper.expectedPicks[0]!
    f.paper.expectedPicks = [paper, metadata]
    for (const picks of [
      [metadata, paper], [paper], [{ ...paper, revision: 'stale' }, metadata],
      [{ ...paper, sourceRevision: 'parser2' }, metadata], [{ ...paper, sourceId: 'other' }, metadata],
    ]) {
      f.context.chosen.papers!.expectedPicks = picks
      await expect(f.use(async () => 'never')).rejects.toThrow('authorization')
    }
    expect(f.calls.picks).toBe(0)
    f.context.chosen.papers!.expectedPicks = [paper, metadata]
    await f.use(async readers => {
      expect((await readers.search('paper', ['topic'])).coverage).toMatchObject({ verified: 1, gaps: ['metadata'] })
      expect(await readers.original(f.ref('paper', 'para', 'citation'))).toBeNull()
    })
    f.paper.expectedPicks = f.context.chosen.papers!.expectedPicks = [metadata]
    await f.use(async readers => {
      expect((await readers.search('paper', ['topic'])).coverage).toEqual({ kind: 'paper', pages: 0, verified: 0, gaps: ['metadata'] })
    })
    expect(f.calls.reads).toBe(1)
    expect(f.calls.searches).toBe(1)
  })

  test('identity and module revisions are required before *either* borrow, even for a shared scope', async () => {
    for (const patch of [
      { projectKey: 'project-B' }, { principal: 'other' }, { sessionId: 'other' }, { revision: 'P' },
      { epoch: 'old' }, { account: '' }, { subscriptions: [] },
    ]) {
      const f = fixture(['same'], ['same'])
      f.context.chosen.online = true
      Object.assign(f.github, patch, { scopeId: f.paper.scopeId })
      await expect(f.use(async () => 'never')).rejects.toThrow('authorization')
      expect(f.calls.picks + f.calls.requests).toBe(0)
    }
    const f = fixture()
    f.state.authorize = () => false
    await expect(f.use(async () => 'never')).rejects.toThrow('authorization')
    expect(f.calls.picks).toBe(0)
  })

  test('a host cannot return a foreign namespace, a broader set, or the same IDs reordered', async () => {
    for (const patch of [
      { paperScope: 'foreign' }, { githubScope: 'foreign' }, { overrideIds: ['same', 'other', 'extra'] },
      { overrideIds: ['other', 'same'] },
    ]) {
      const f = fixture(['same', 'other'])
      Object.assign(f.state, patch)
      await expect(f.use(async () => 'never')).rejects.toThrow('authorization')
      expect(f.calls.reads + f.calls.searches).toBe(0)
    }
  })

  test('a mutable array returned by the owner cannot broaden the already checked selection', async () => {
    const f = fixture()
    const ids = f.state.overrideIds = ['same']
    await f.use(async readers => {
      ids[0] = 'unselected'
      expect(await readers.original(f.ref('github', 'unit-1', 'unselected'))).toBeNull()
      const { hits } = await readers.search('github', ['topic'])
      expect(hits.map(hit => hit.ref.sourceId)).toEqual(['same'])
    })
  })

  test('owner errors at the grant, opening or closing boundary never disclose private details', async () => {
    const fail = () => { throw new Error('private repository name and path') }
    for (const stage of ['grant', 'open', 'close']) {
      const f = fixture()
      const host = f.ports.githubHost!
      const borrow = host.withSource
      if (stage === 'grant') f.ports.grant = fail
      else host.withSource = async (...args) => {
        if (stage === 'close') await borrow(...args)
        return fail()
      }
      await expect(f.use(async () => 'discarded')).rejects.toThrow('Source authorization changed')
    }
    await expect(fixture().use(async () => { throw Error('workflow interrupted') })).rejects.toThrow('workflow interrupted')
  })

  test('two scopes, one opaque ID and distinct upstream revisions retain their exact UTF-16 coordinates', async () => {
    const f = fixture()
    const saved = await f.use(async readers => {
      for (const kind of ['github', 'paper'] as const) {
        for (let n = 0; n < 100; n++) {
          const ref = f.ref(kind, 'unit-' + n)
          const expected = f.unit(kind, ref.unitId).text
          expect(await readers.resolve(ref)).toEqual({ status: 'verified', ref, quote: expected.slice(ref.start, ref.end) })
          expect(await readers.original(ref)).toBe(expected)
        }
        const ref = f.ref(kind)
        for (const forged of [
          { ...ref, scopeId: 'foreign' }, { ...ref, sourceId: 'foreign' }, { ...ref, digest: '0'.repeat(64) },
          { ...ref, revision: 'older' }, { ...ref, start: 3 }, { ...ref, kind: 'artifact' as const },
        ]) expect(await readers.original(forged)).toBeNull()
      }
      return readers
    })
    const reads = f.calls.reads
    expect(saved.signal.aborted).toBeTrue()
    expect(await saved.resolve(f.ref('paper'))).toEqual({ status: 'cancelled' })
    expect(await saved.original(f.ref('github'))).toBeNull()
    await expect(saved.search('paper', ['topic'])).rejects.toThrow()
    expect(f.calls.reads).toBe(reads)
  })

  test('re-borrow fingerprints include grant, generation, epoch, visibility and account, not presentation labels', () => {
    const f = fixture()
    const digest = () => sourceFingerprint(f.ports, f.context)
    const initial = digest()
    f.github.subscriptions[0]!.label = 'presentation only'
    expect(digest()).toBe(initial)
    const snapshots = [initial]
    f.github.subscriptions[0]!.generation++
    snapshots.push(digest())
    f.github.subscriptions[0]!.visibility = 'private'
    snapshots.push(digest())
    f.github.epoch = f.context.chosen.github!.epoch = 'next-epoch'
    snapshots.push(digest())
    f.github.account = 'userB'
    snapshots.push(digest())
    f.paper.grantId = 'rotated'
    snapshots.push(digest())
    expect(new Set(snapshots).size).toBe(snapshots.length)
    expect(f.calls.picks + f.calls.borrow.length + f.calls.requests).toBe(0)
  })

  test('restart compares the same material under a fresh grant without treating old permissions as valid', () => {
    const f = fixture()
    const stable = () => materialFingerprint(f.ports, f.context)
    const original = stable()
    const active = sourceFingerprint(f.ports, f.context)
    f.github.epoch = f.context.chosen.github!.epoch = 'new-epoch'
    f.github.revision = f.context.chosen.github!.revision = 'new-github'
    f.paper.revision = f.context.chosen.papers!.revision = 'new-papers'
    f.paper.grantId = 'rotated'
    expect(stable()).toBe(original)
    expect(sourceFingerprint(f.ports, f.context)).not.toBe(active)
    const next = [original]
    f.github.subscriptions[0]!.generation++
    next.push(stable())
    f.github.account = 'new-account'
    next.push(stable())
    f.github.subscriptions[0]!.visibility = 'private'
    next.push(stable())
    f.paper.scopeId = 'new-library'
    next.push(stable())
    f.paper.expectedPicks[0]!.revision = f.context.chosen.papers!.expectedPicks[0]!.revision = 'new-edition'
    next.push(stable())
    f.paper.expectedPicks[0]!.sourceRevision = f.context.chosen.papers!.expectedPicks[0]!.sourceRevision = 'new-parser'
    next.push(stable())
    expect(new Set(next).size).toBe(next.length)
  })
})

describe('private access and lifetime', () => {
  test('the reader closes at callback completion, even while an owner finishes checking its lease', async () => {
    const f = fixture([])
    const released = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const borrow = f.ports.paperHost!.withSource
    f.ports.paperHost!.withSource = async (input, use) => {
      const result = await borrow(input, use)
      released.resolve()
      await finish.promise
      return result
    }
    let held!: SourceReaders
    const job = f.use(async readers => { held = readers })
    await released.promise
    try {
      expect(held.signal.aborted).toBeTrue()
      expect(await held.original(f.ref('paper'))).toBeNull()
      expect(f.calls.reads).toBe(0)
    } finally {
      finish.resolve()
      await job
    }
  })

  test('local-only means zero private views, including the first borrow; public and paper still work', async () => {
    for (const ids of [['same'], ['same', 'public']]) {
      const f = fixture(ids, ['same'])
      await f.use(async readers => {
        const { coverage } = await readers.search('github', ['topic'])
        expect(coverage.gaps).toEqual(['offline'])
        expect(coverage.verified).toBe(ids.length - 1)
        expect(readers.privateIds).toEqual(['same'])
        expect(await readers.resolve(f.ref('github'))).toEqual({ status: 'unavailable' })
        expect(await readers.original(f.ref('github'))).toBeNull()
        expect((await readers.search('paper', ['topic'])).coverage.verified).toBe(1)
        expect(readers.networkRequests()).toBe(0)
      })
      expect(f.calls.borrow).toEqual(ids.length === 1 ? [] : [['public']])
      expect(f.calls.requests + f.calls.attempts).toBe(0)
    }
  })

  test('online read permission marks private inputs and counts each real host operation separately', async () => {
    const f = fixture(['same'], ['same'])
    f.context.chosen.online = true
    await f.use(async readers => {
      expect(readers.privateIds).toEqual(['same'])
      const { hits } = await readers.search('github', ['topic'])
      expect(hits).toHaveLength(1)
      expect(readers.networkRequests()).toBe(3)
      expect(await readers.original(hits[0]!.ref)).toBe(f.unit('github').text)
      expect((await readers.resolve(hits[0]!.ref)).status).toBe('verified')
      expect(readers.networkRequests()).toBe(5)
    })
    expect(f.calls.attempts).toBe(5)
    expect(f.calls.requests).toBe(5)
  })

  test.each([1, 2, 3, 4])('a private verification failure at operation %i cannot release cached content', async attempt => {
    const f = fixture(['same'], ['same'])
    f.context.chosen.online = true
    f.state.failOnRequest = attempt
    let sent = false
    const action = f.use(async readers => {
      const { hits } = await readers.search('github', ['topic'])
      if (hits[0] && (await readers.resolve(hits[0].ref)).status === 'verified') sent = true
      return hits
    })
    await expect(action).rejects.toThrow()
    expect(sent).toBeFalse()
    expect(f.calls.attempts).toBe(attempt)
    expect(f.calls.requests).toBe(attempt)
  })

  test('a change after search but before sending invalidates the whole selection', async () => {
    for (const invalidate of [
      (f: ReturnType<typeof fixture>) => { f.github.account = 'changed' },
      (f: ReturnType<typeof fixture>) => { f.github.subscriptions[0]!.generation++ },
      (f: ReturnType<typeof fixture>) => { f.state.authorize = () => false },
      (f: ReturnType<typeof fixture>) => { f.context.current = () => false },
      (f: ReturnType<typeof fixture>) => { f.paperControl.abort() },
      (f: ReturnType<typeof fixture>) => { f.githubControl.abort() },
      (f: ReturnType<typeof fixture>) => { f.lifetime.abort() },
    ]) {
      const f = fixture(['same'], ['same'])
      f.context.chosen.online = true
      let sent = false
      await expect(f.use(async readers => {
        const { hits } = await readers.search('github', ['topic'])
        invalidate(f)
        if ((await readers.resolve(hits[0]!.ref)).status === 'verified') sent = true
      })).rejects.toThrow()
      expect(sent).toBeFalse()
      expect(f.calls.requests).toBe(3)
    }
  })

  test('a late read cannot outlive the GitHub borrow, external cancellation or the paper grant', async () => {
    for (const signal of ['cancel', 'lifetime', 'paperControl'] as const) {
      const f = fixture()
      const delayed = Promise.withResolvers<void>()
      f.state.delay = delayed.promise
      let escaped = false
      await expect(f.use(async readers => {
        const pending = readers.original(f.ref('paper'))
        expect(f.calls.reads).toBe(1)
        f[signal].abort()
        delayed.resolve()
        escaped = !!(await pending)
      })).rejects.toThrow()
      expect(escaped).toBeFalse()
    }
  })
})

test.each(['paper', 'github'] as const)('a crowded first %s cannot hide a later selected counterexample', async kind => {
  const ids = ['same', 'later']
  const f = fixture(kind === 'github' ? ids : [])
  const picks = ids.map(id => ({ ...f.paper.expectedPicks[0]!, id, sourceId: id }))
  f.context.chosen.papers!.expectedPicks = picks
  f.paper.expectedPicks = picks
  const queries = ['FSS', 'CSI', 'POD', 'ETS', 'MAE', 'RMSE', 'bias', 'tail']
  const searched: string[] = []
  f.state.search = async ({ sourceIds, query, limit, cursor }) => {
    searched.push(query)
    // Both owners page in selection order and bind cursors to the requested IDs.
    const key = query + '.' + sourceIds.join('.') + ':'
    if (cursor && !cursor.startsWith(key)) throw Error('Rebound cursor')
    const start = cursor ? Number(cursor.slice(key.length)) : 0
    const refs = sourceIds.flatMap(id => {
      if (query === 'tail' && id === 'same') return [f.ref(kind, 'tail', id)]
      if (query !== 'FSS') return []
      if (id === 'same') return Array.from({ length: 24 }, (_, i) => f.ref(kind, 'header.' + i, id))
      const text = 'FSS-decreased'
      const unit = f.unit(kind, text, id)
      return [createEvidenceRef(unit, unit.text.length - text.length, unit.text.length)]
    })
    return {
      refs: refs.slice(start, start + limit), incomplete: false,
      nextCursor: refs.length > start + limit ? key + (start + limit) : undefined,
    }
  }
  const { hits, coverage } = await f.use(readers => readers.search(kind, queries))
  expect(searched.slice(0, 8)).toEqual(queries)
  expect(hits.some(row => row.ref.unitId === 'tail')).toBeTrue()
  expect(hits.filter(row => row.quote === 'FSS-decreased').map(row => row.ref.sourceId)).toEqual(['later'])
  expect(coverage.gaps).toEqual(['limit'])
  expect(coverage.verified).toBe(24)
  expect(coverage.pages).toBeLessThanOrEqual(12)
  expect(f.calls.reads).toBe(24)
  expect(f.calls.picks).toBe(1)
  expect(f.calls.borrow).toEqual(kind === 'github' ? [ids] : [])
  expect(f.calls.requests).toBe(0)
})

test('supplementary source searches do not take the last pages from queries with an empty first page', async () => {
  const f = fixture([])
  const picks = ['same', 'later'].map(id => ({ ...f.paper.expectedPicks[0]!, id, sourceId: id }))
  f.context.chosen.papers!.expectedPicks = picks
  f.paper.expectedPicks = picks
  f.state.search = async ({ sourceIds, query, cursor, limit }) => {
    if (sourceIds.length === 1) return { refs: [], incomplete: false }
    if (query <= 'd') return {
      refs: Array.from({ length: limit }, (_, i) => f.ref('paper', query + i)), incomplete: false, nextCursor: 'full',
    }
    if (!cursor) return { refs: [], incomplete: true, nextCursor: 'continue' }
    return { refs: query === 'h' ? [f.ref('paper', 'late', 'later')] : [], incomplete: false }
  }
  const result = await f.use(readers => readers.search('paper', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']))
  expect(result.hits.some(row => row.ref.unitId === 'late')).toBeTrue()
  expect(result.coverage).toMatchObject({ pages: 12, verified: 24, gaps: ['incomplete', 'limit'] })
  expect(f.calls.searches).toBe(12)
})

test('interleaves a mixed GitHub page without adding private revalidations or replacing the owner cursor', async () => {
  const ids = ['same', 'private']
  const f = fixture(ids, ['private'])
  f.context.chosen.online = true
  const queries = Array.from({ length: 8 }, (_, index) => 'term-' + index)
  const observed: string[][] = []
  f.state.search = async ({ sourceIds, query }) => {
    observed.push(sourceIds)
    return {
      refs: Array.from({ length: 8 }, (_, i) => f.ref('github', query + '-' + i, i === 7 ? 'private' : 'same')),
      incomplete: false, nextCursor: 'more',
    }
  }
  const { hits, coverage } = await f.use(readers => readers.search('github', queries))
  expect(hits.filter(row => row.ref.sourceId === 'private')).toHaveLength(8)
  expect(coverage).toEqual({ kind: 'github', pages: 8, verified: 24, gaps: ['limit'] })
  expect(observed).toEqual(queries.map(() => ids))
  expect(f.calls.borrow).toEqual([ids])
  expect(f.calls.requests).toBe(1 + 8 + 24)
  expect(f.calls.attempts).toBe(f.calls.requests)
})

test.each([4, 5, 6, 7, 8])('the only counterexample in term %i gets a turn before earlier full pages spend the budget', async count => {
  const f = fixture([])
  const queries = Array.from({ length: count }, (_, i) => 'term-' + i)
  const searched: string[] = []
  f.state.search = async ({ query, sourceIds, limit }) => {
    expect(sourceIds).toEqual(['same'])
    searched.push(query)
    const last = query === queries.at(-1)
    const result = last ? 'FSS-decreased' : 'FSS-increased'
    const refs = Array.from({ length: last ? 1 : limit }, (_, i) => {
      const unit = f.unit('paper', [query, i, result].join('.'))
      return createEvidenceRef(unit, unit.text.length - result.length, unit.text.length)
    })
    return { refs, incomplete: false }
  }
  const { hits, coverage } = await f.use(readers => readers.search('paper', [' term-0 ', ...queries]))
  expect(hits.filter(row => row.quote === 'FSS-decreased')).toHaveLength(1)
  expect(searched).toEqual(queries)
  expect(hits.slice(0, count).map(row => row.ref.unitId.split('.')[0])).toEqual(queries)
  expect(coverage).toEqual({ kind: 'paper', pages: count, verified: 24, gaps: ['limit'] })
  expect(f.calls.reads).toBe(24)
})

test('the last allowed page still yields all verified anchors when other terms need more pages', async () => {
  const f = fixture([])
  const queries = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  f.state.search = async ({ query, cursor }) => {
    if (!cursor) return { refs: [], incomplete: false, nextCursor: 'next-' + query }
    expect(cursor).toBe('next-' + query)
    const refs = query === 'd' ? [f.ref('paper', 'first'), f.ref('paper', 'second')] : []
    return { refs, incomplete: false }
  }
  const result = await f.use(readers => readers.search('paper', queries))
  expect(result.hits.map(hit => hit.ref.unitId)).toEqual(['first', 'second'])
  expect(result.coverage).toEqual({ kind: 'paper', pages: 12, verified: 2, gaps: ['limit'] })
  expect(f.calls.searches).toBe(12)
})

test('search can read the same owner page twice without consuming its cached refs', async () => {
  const f = fixture([])
  const refs = [f.ref('paper', 'first'), f.ref('paper', 'second')]
  f.state.search = async () => ({ refs, incomplete: false })
  await f.use(async readers => {
    for (const query of ['one', 'two']) {
      const { hits } = await readers.search('paper', [query])
      expect(hits.map(hit => hit.ref.unitId)).toEqual(['first', 'second'])
      expect(refs).toHaveLength(2)
    }
  })
})

test('a stale anchor spends one read and duplicate tails alone are not a coverage limit', async () => {
  const f = fixture([])
  f.state.search = async ({ query }) => {
    const refs = Array.from({ length: 6 }, (_, i) => f.ref('paper', query + i))
    if (query === 'd') refs[1] = { ...refs[1]!, digest: '0'.repeat(64) }
    return { refs: [...refs, refs[0]!, refs[1]!], incomplete: false }
  }
  const result = await f.use(readers => readers.search('paper', ['a', 'b', 'c', 'd']))
  expect(result.coverage).toEqual({ kind: 'paper', pages: 4, verified: 23, gaps: ['stale'] })
  expect(result.hits.some(hit => hit.ref.unitId === 'd1')).toBeFalse()
  expect(f.calls.reads).toBe(24)
})

test('revocation during another query discards pending and already checked anchors', async () => {
  const f = fixture([])
  f.state.search = async ({ query }) => {
    if (query === 'second') f.paperControl.abort()
    return { refs: [f.ref('paper', 'first'), f.ref('paper', 'pending')], incomplete: false }
  }
  let returned = false
  await expect(f.use(async readers => {
    await readers.search('paper', ['first', 'second'])
    returned = true
  })).rejects.toThrow('authorization')
  expect(returned).toBeFalse()
  expect(f.calls.reads).toBe(1)
})

test('pagination follows empty pages and bounds repeated cursors, scans and exact duplicates', async () => {
  const f = fixture([])
  await f.use(async readers => {
    const ref = f.ref('paper')
    f.state.search = async ({ cursor }) => cursor
      ? { refs: [ref, ref], incomplete: false }
      : { refs: [], incomplete: true, nextCursor: 'more' }
    const result = await readers.search('paper', ['a', ' a ', 'b'])
    expect(result.coverage).toEqual({ kind: 'paper', pages: 4, verified: 1, gaps: ['incomplete'] })
    expect(f.calls.reads).toBe(1)
    f.state.search = async () => ({ refs: [], incomplete: false })
    expect((await readers.search('paper', ['none'])).coverage.gaps).toEqual(['no-match'])
    f.state.search = async () => ({ refs: [{ ...ref, digest: '0'.repeat(64) }], incomplete: false })
    expect((await readers.search('paper', ['corrupt'])).coverage.gaps).toEqual(['stale'])
    f.state.search = async () => ({ refs: [], incomplete: false, nextCursor: 'repeat' })
    expect((await readers.search('paper', ['loop'])).coverage).toMatchObject({ gaps: ['incomplete'], pages: 2 })
    let index = 0
    f.state.search = async () => ({ refs: [], incomplete: false, nextCursor: String(++index) })
    expect((await readers.search('paper', ['empty'])).coverage).toMatchObject({ gaps: ['limit'], pages: 12 })
    f.state.search = async ({ limit }) => ({
      refs: Array.from({ length: limit }, () => f.ref('paper', 'part-' + (++index))),
      incomplete: false, nextCursor: String(index),
    })
    const first = index + 1
    const many = await readers.search('paper', ['many'])
    expect(many.coverage).toMatchObject({ gaps: ['limit'], pages: 3, verified: 24 })
    expect(many.hits.map(hit => hit.ref.unitId)).toEqual(Array.from({ length: 24 }, (_, i) => 'part-' + (first + i)))
  })
})
