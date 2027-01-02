import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSearchContentDatabase, type SearchContentBinding } from './searchContentDatabase.js'
import {
  createSearchContentIndex,
  normalizeSearchContent,
  type SearchContentSourceWrite,
} from './searchContentIndex.js'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(path =>
    rm(path, { recursive: true, force: true }),
  ))
})

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'cloudspire-search-index-'))
  tempDirs.push(root)
  const database = openSearchContentDatabase({ path: join(root, 'search.sqlite') })
  const index = createSearchContentIndex(database, { scope: join(root, 'projects') })
  return { database, index }
}

function source(overrides: Partial<SearchContentSourceWrite> = {}): SearchContentSourceWrite {
  return {
    path: '/projects/-repo/session.jsonl',
    projectPath: '-repo',
    ownerSessionId: 'session',
    ownerTranscriptPath: '/projects/-repo/session.jsonl',
    modifiedAtMs: 200,
    sizeBytes: 300,
    mtimeMs: 200,
    fileIdentity: '1:2',
    fingerprint: 'fingerprint',
    indexedBytes: 300,
    indexedLines: 3,
    parserVersion: 1,
    state: 'ready',
    lastErrorCode: null,
    updatedAtMs: 200,
    ...overrides,
  }
}

describe('search content index', () => {
  it('preserves ownership, match counts and exact locator payloads when many hits are outside a page', async () => {
    const { database, index } = await setup()
    try {
      const owner = source()
      const child = source({
        path: '/projects/-repo/session/subagents/worker.jsonl',
        modifiedAtMs: 300, fingerprint: 'child-fingerprint', fileIdentity: '1:3',
      })
      const other = source({
        path: '/projects/-repo/other.jsonl',
        ownerTranscriptPath: '/projects/-repo/other.jsonl',
        ownerSessionId: 'other', modifiedAtMs: 100,
      })
      const body = 'Needle 搜索 ' + 'x'.repeat(4096)
      const docs = Array.from({ length: 8 }, (_, i) => ({
        jsonlLine: 1 + Math.floor(i / 2), segmentIndex: i % 2,
        byteStart: i * 100, byteLength: 100,
        role: 'user' as const, messageId: 'm' + i, timestamp: null,
        body: body + i, normalizedBody: normalizeSearchContent(body + i),
      }))
      for (const item of [owner, child, other]) index.replaceSource(item, docs)
      index.setReadiness({ state: 'ready', discovered: 3, indexed: 3 })
      expect(index.listDependentPaths(owner.path)).toEqual([child.path])
      expect(index.getSourceStatus()).toEqual({ count: 3, hasPending: false })
      for (const query of ['needle', '搜索']) {
        const result = index.query(query, { limit: 1, matchesPerSession: 2 })
        expect(result?.truncated).toBe(true)
        expect(result?.sessions).toHaveLength(1)
        expect(result?.sessions[0]).toMatchObject({
          ownerSessionId: 'session', matchCount: 16, modifiedAtMs: 300,
        })
        expect(result?.sessions[0]?.matches.map(hit => [
          hit.sourcePath, hit.sourceFingerprint, hit.sourceFileIdentity,
          hit.lineNumber, hit.segmentIndex, hit.messageId, hit.body,
        ])).toEqual([0, 1].map(i => [
          child.path, child.fingerprint, child.fileIdentity, 1, i, 'm' + i, body + i,
        ]))
      }
      index.replaceSource({ ...child, state: 'pending' }, [])
      expect(index.getSourceStatus()).toEqual({ count: 3, hasPending: true })
      expect(index.listSourcePaths()).toEqual(index.listSources().map(item => item.path))
      expect(index.listDegradedSources()).toEqual([])
      index.replaceSource({ ...owner, state: 'degraded', lastErrorCode: 'fixture-error' }, [])
      expect(index.listDegradedSources()).toEqual([{ path: owner.path, lastErrorCode: 'fixture-error' }])
    } finally {
      database.close()
    }
  })

  it('locates two-character hits from postings and tails without scanning unrelated bodies', async () => {
    const { database, index } = await setup()
    try {
      const items = (lines: string[], start = 1) => lines.map((body, i) => ({
        jsonlLine: start + i, byteStart: (start + i) * 100, byteLength: 100,
        segmentIndex: 0, role: 'user' as const, messageId: null, timestamp: null,
        body, normalizedBody: normalizeSearchContent(body),
      }))
      const docs = [
        '气象', '跨月气象🌱', '海洋气象', '气象气象学与气象', '气象\0学', '尾\0气象',
        '在A站', 'a站观测', 'カナ語', '한글', '中文 English', 'é文', 'αβ', '京・都', '𠀀雨', '未命中',
      ]
      const owner = source()
      index.replaceSource(owner, items(docs))
      index.setReadiness({ state: 'ready', discovered: 1, indexed: 1 })
      const plans: string[][] = []
      const inspected = createSearchContentIndex({ ...database,
        read: operation => database.read(reader => operation({ ...reader,
          get: (sql, ...bindings) => {
            if (sql.includes('FROM search_document_terms')) {
              plans.push(reader.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...bindings).map(row => row.detail))
            }
            return reader.get(sql, ...bindings)
          },
          all: (sql, ...bindings) => {
            plans.push(reader.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...bindings).map(row => row.detail))
            return reader.all(sql, ...bindings)
          },
        })),
      }, { scope: index.getReadiness()!.scope })
      expect(inspected.querySessionSuggestions('气象')?.sessions).toHaveLength(1)
      const hits = inspected.query('气象', { matchesPerSession: 20 })?.sessions[0]
      expect(hits?.matchCount).toBe(6)
      expect(hits?.matches.map(hit => hit.lineNumber)).toEqual([1, 2, 3, 4, 5, 6])
      expect(plans.filter(plan => plan.some(step => step.includes('search_document_terms')))).toHaveLength(2)
      expect(plans.filter(plan => plan.some(step => step.includes('search_documents_tail_idx')))).toHaveLength(2)
      expect(plans.flat().some(step => step.startsWith('SCAN document'))).toBe(false)
      for (const query of ['A站', 'カナ', '한글', 'é文', 'αβ', '京・', '𠀀雨', '雨', 'en', '无关']) {
        const expected = docs.filter(body => body.toLowerCase().includes(query.toLowerCase()))
        const result = index.query(query, { matchesPerSession: 20 })
        expect(result?.sessions.flatMap(group => group.matches.map(hit => hit.body))).toEqual(expected)
        expect(index.querySessionSuggestions(query)?.sessions.length).toBe(expected.length ? 1 : 0)
      }
      expect(index.query('A站', { caseSensitive: true })?.sessions[0]?.matchCount).toBe(1)
      expect(index.query('气象', { project: 'other' })?.sessions).toHaveLength(0)
      index.appendSource(owner, items(['气象站'], docs.length + 1))
      expect(index.query('气象')?.sessions[0]?.matchCount).toBe(7)
      index.replaceSource(owner, items(['替换通过']))
      plans.length = 0
      expect(inspected.query('缺失')?.sessions).toEqual([])
      expect(inspected.querySessionSuggestions('缺失')?.sessions).toEqual([])
      expect(plans).toHaveLength(2)
      expect(plans.flat().some(step => step.includes('GROUP BY'))).toBe(false)
      expect(index.querySessionSuggestions('气象')?.sessions).toHaveLength(0)
      expect(index.query('替换')?.sessions[0]?.matchCount).toBe(1)
      index.deleteSource(owner.path)
      expect(index.query('通过')?.sessions).toHaveLength(0)
      index.replaceSource(owner, items(['高温'.repeat(200)]))
      expect(index.querySessionSuggestions('高温')?.sessions).toHaveLength(1)
      index.replaceSource(owner, items(['降水']))
      expect(index.query('高温')?.sessions).toHaveLength(0)
      expect(index.querySessionSuggestions('降水')?.sessions).toHaveLength(1)
    } finally {
      database.close()
    }
  })

  it('reads candidates and payloads in one snapshot when a worker replaces a matching document', async () => {
    const { database, index } = await setup()
    const second = openSearchContentDatabase({ path: database.path! })
    const docs = (body: string) => [{
      jsonlLine: 1, byteStart: 0, byteLength: 100, segmentIndex: 0, role: 'user' as const,
      messageId: null, timestamp: null, body, normalizedBody: normalizeSearchContent(body),
    }]
    try {
      index.replaceSource(source(), docs('风云观测'))
      index.setReadiness({ state: 'ready', discovered: 1, indexed: 1 })
      const scope = index.getReadiness()!.scope
      const worker = createSearchContentIndex(second, { scope })
      let replaced = false
      const inspected = createSearchContentIndex({ ...database,
        read: operation => database.read(reader => operation({ ...reader,
          get<T>(sql: string, ...bindings: SearchContentBinding[]) {
            const value = reader.get<T>(sql, ...bindings)
            if (!replaced && sql.includes('FROM search_document_terms')) {
              worker.replaceSource(source(), docs('更正后的风云观测'))
              replaced = true
            }
            return value
          },
        })),
      }, { scope })
      expect(inspected.query('风云')?.sessions[0]?.matches[0]?.body).toBe('风云观测')
      expect(replaced).toBe(true)
      expect(inspected.query('风云')?.sessions[0]?.matches[0]?.body).toBe('更正后的风云观测')
    } finally {
      second.close()
      database.close()
    }
  })

  it('keeps exact two-character and trigram searches when the vocabulary extension is unavailable', async () => {
    const { database, index } = await setup()
    try {
      database.write(writer => writer.exec('DROP TABLE search_document_terms'))
      index.replaceSource(source(), ['台风路径', '沿海台风', '无匹配'].map((body, i) => ({
        jsonlLine: i + 1, byteStart: i * 100, byteLength: 100,
        segmentIndex: 0, role: 'user' as const, messageId: null, timestamp: null,
        body, normalizedBody: normalizeSearchContent(body),
      })))
      index.setReadiness({ state: 'ready', discovered: 1, indexed: 1 })
      expect(index.querySessionSuggestions('台风')?.sessions).toHaveLength(1)
      expect(index.query('台风')?.sessions[0]?.matches.map(match => match.lineNumber)).toEqual([1, 2])
      expect(index.query('台风路径')?.sessions[0]?.matchCount).toBe(1)
      expect(index.query('台风', { project: 'unrelated' })?.sessions).toEqual([])
    } finally {
      database.close()
    }
  })

  it('returns null until the global projection is completely ready', async () => {
    const { database, index } = await setup()
    try {
      index.replaceSource(source(), [{
        jsonlLine: 1,
        byteStart: 0,
        byteLength: 100,
        segmentIndex: 0,
        role: 'user',
        messageId: 'u1',
        timestamp: null,
        body: '全文搜索 ready needle',
        normalizedBody: normalizeSearchContent('全文搜索 ready needle'),
      }])
      expect(index.query('needle')).toBeNull()

      index.setReadiness({ state: 'ready', discovered: 1, indexed: 1 })
      expect(index.query('needle')?.sessions).toHaveLength(1)

      index.setReadiness({
        state: 'degraded',
        discovered: 1,
        indexed: 0,
        degraded: 1,
        lastErrorCode: 'WATCHER_UNHEALTHY',
      })
      expect(index.query('needle')).toBeNull()
    } finally {
      database.close()
    }
  })

  it('throws runtime database failures so the coordinator can degrade explicitly', async () => {
    const { database, index } = await setup()
    index.setReadiness({ state: 'ready', discovered: 0, indexed: 0 })
    database.close()

    expect(() => index.query('needle')).toThrow('closed')
  })

  it('uses trigram for long queries, instr for short Chinese queries, and preserves original body', async () => {
    const { database, index } = await setup()
    try {
      index.replaceSource(source(), [
        {
          jsonlLine: 1,
          byteStart: 0,
          byteLength: 100,
          segmentIndex: 0,
          role: 'user',
          messageId: 'u1',
          timestamp: '2026-01-01T00:00:00.000Z',
          body: '请检查 SQLite 全文搜索',
          normalizedBody: normalizeSearchContent('请检查 SQLite 全文搜索'),
        },
        {
          jsonlLine: 2,
          byteStart: 100,
          byteLength: 100,
          segmentIndex: 0,
          role: 'assistant',
          messageId: 'a1',
          timestamp: null,
          body: 'literal .* [needle] and A"B marker',
          normalizedBody: normalizeSearchContent('literal .* [needle] and A"B marker'),
        },
      ])
      index.setReadiness({ state: 'ready', discovered: 1, indexed: 1 })

      expect(index.query('SQLite')?.sessions[0]?.matches[0]).toMatchObject({
        sourcePath: source().path,
        ownerSessionId: 'session',
        ownerTranscriptPath: source().ownerTranscriptPath,
        projectPath: '-repo',
        lineNumber: 1,
        role: 'user',
        messageId: 'u1',
        body: '请检查 SQLite 全文搜索',
        byteStart: 0,
        byteLength: 100,
        sourceSizeBytes: 300,
        sourceMtimeMs: 200,
        sourceFileIdentity: '1:2',
        sourceFingerprint: 'fingerprint',
        sourceIndexedBytes: 300,
        sourceParserVersion: 1,
      })
      expect(index.query('搜索')?.sessions[0]?.matches[0]?.lineNumber).toBe(1)
      expect(index.query('sqlite')?.sessions).toHaveLength(1)
      expect(index.query('sqlite', { caseSensitive: true })?.sessions).toEqual([])
      expect(index.query('SQLite', { caseSensitive: true })?.sessions).toHaveLength(1)
      expect(index.query('.* [needle]')?.sessions[0]?.matches[0]?.lineNumber).toBe(2)
      expect(index.query('A"B')?.sessions[0]?.matches[0]?.lineNumber).toBe(2)
      expect(index.query('missing')?.sessions).toEqual([])
    } finally {
      database.close()
    }
  })

  it('throws an FTS runtime failure instead of disguising it as not ready', async () => {
    const { database, index } = await setup()
    try {
      index.setReadiness({ state: 'ready', discovered: 0, indexed: 0 })
      database.write(writer => writer.exec('DROP TABLE search_documents_fts'))

      expect(() => index.query('long needle')).toThrow()
    } finally {
      database.close()
    }
  })

  it('filters and limits owners in SQL while returning bounded matches and counts', async () => {
    const { database, index } = await setup()
    try {
      for (let owner = 0; owner < 3; owner += 1) {
        const path = `/projects/-repo/session-${owner}.jsonl`
        index.replaceSource(source({
          path,
          ownerSessionId: `session-${owner}`,
          ownerTranscriptPath: path,
          modifiedAtMs: 100 + owner,
          mtimeMs: 100 + owner,
        }), Array.from({ length: 4 }, (_, line) => ({
          jsonlLine: line + 1,
          byteStart: line * 100,
          byteLength: 100,
          segmentIndex: 0,
          role: 'user' as const,
          messageId: null,
          timestamp: null,
          body: `shared needle owner ${owner} line ${line}`,
          normalizedBody: `shared needle owner ${owner} line ${line}`,
        })))
      }
      index.setReadiness({ state: 'ready', discovered: 3, indexed: 3 })

      expect(index.countSources()).toBe(3)
      expect(index.listSources().map(source => source.ownerSessionId)).toEqual([
        'session-0',
        'session-1',
        'session-2',
      ])

      const result = index.query('needle', {
        project: '-repo',
        modifiedAfterMs: 100,
        modifiedBeforeMs: 102,
        limit: 2,
        matchesPerSession: 2,
      })
      expect(result).not.toBeNull()
      expect(result?.truncated).toBe(true)
      expect(result?.sessions.map(session => session.ownerSessionId)).toEqual([
        'session-2',
        'session-1',
      ])
      expect(result?.sessions[0]).toMatchObject({ matchCount: 4 })
      expect(result?.sessions[0]?.matches).toHaveLength(2)
    } finally {
      database.close()
    }
  })

  it('limits dense searches by eligible owners before ranking exact matches across their sources', async () => {
    const { database, index } = await setup()
    try {
      const docs = (term: string) => Array.from({ length: 12 }, (_, i) => ({
        jsonlLine: i + 1, byteStart: i * 20, byteLength: 20, segmentIndex: 0, role: 'user' as const,
        messageId: null, timestamp: null, body: term, normalizedBody: normalizeSearchContent(term),
      }))
      const add = (owner: string, path: string, time: number, term = '风A模式', project = '-repo') =>
        index.replaceSource(source({
          path, ownerSessionId: owner, ownerTranscriptPath: owner,
          modifiedAtMs: time, projectPath: project,
        }), docs(term))
      add('older', 'old', 10)
      add('b', 'main-b', 12)
      add('a', 'main-a', 11)
      add('a', 'sub-a', 12)
      add('a', 'ignored-a', 14, '风a模式')
      add('outside', 'project', 15, '风A模式', '-excluded')
      add('recent', 'recent', 16)
      add('empty', 'unmatched', 20, '晴天')
      index.setReadiness({ state: 'ready', discovered: 8, indexed: 8 })
      const locatorPlans: string[][] = []
      const ownerPlans: string[][] = []
      const inspected = createSearchContentIndex({ ...database,
        read: operation => database.read(reader => operation({ ...reader,
          all: (sql, ...bindings) => {
            if (sql.includes('FROM json_each(?) AS target')) {
              locatorPlans.push(reader.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...bindings).map(row => row.detail))
            } else if (sql.includes('ORDER BY source.modified_at_ms DESC, source.owner_transcript_path ASC, source.path ASC')) {
              ownerPlans.push(reader.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...bindings).map(row => row.detail))
            }
            return reader.all(sql, ...bindings)
          },
        })),
      }, { scope: index.getReadiness()!.scope })
      const filtered = inspected.query('风A', {
        limit: 2, matchesPerSession: 1, caseSensitive: true, project: '-repo',
        modifiedAfterMs: 10, modifiedBeforeMs: 15,
      })
      expect(filtered?.truncated).toBe(true)
      expect(filtered?.sessions.map(row => [row.ownerSessionId, row.modifiedAtMs, row.matchCount]))
        .toEqual([['a', 12, 24], ['b', 12, 12]])
      expect(filtered?.sessions[0]?.matches.map(match => match.sourcePath)).toEqual(['sub-a'])
      expect(inspected.query('风A', { limit: 2 })?.sessions.map(row => row.ownerSessionId))
        .toEqual(['recent', 'outside'])
      expect(inspected.query('风A', { modifiedAfterMs: 17, limit: 2 })?.sessions).toEqual([])
      expect(locatorPlans).toHaveLength(2)
      expect(locatorPlans[1]!.some(step => step.includes('search_sources_owner_idx'))).toBe(true)
      for (const plan of locatorPlans) {
        expect(plan.some(step => step.startsWith('SEARCH source USING INDEX search_sources_'))).toBe(true)
        expect(plan.some(step => step.includes('SEARCH document USING INDEX') && step.includes('source_path=?'))).toBe(true)
        expect(plan.some(step => step.startsWith('SCAN document'))).toBe(false)
      }
      expect(ownerPlans.length).toBeGreaterThanOrEqual(3)
      for (const plan of ownerPlans) {
        expect(plan.some(step => step.includes('search_sources_state_modified_idx') || step.includes('search_sources_project_modified_idx'))).toBe(true)
        expect(plan.some(step => step.includes('TEMP B-TREE FOR ORDER BY'))).toBe(false)
      }
    } finally {
      database.close()
    }
  })

  it('paginates keyset owner scans across timestamp ties, non-matching sources, and single-char queries', async () => {
    const { database, index } = await setup()
    try {
      const makeDoc = (body: string) => [{
        jsonlLine: 1, byteStart: 0, byteLength: Buffer.byteLength(body), segmentIndex: 0,
        role: 'user' as const, messageId: null, timestamp: null,
        body, normalizedBody: normalizeSearchContent(body),
      }]
      // 12 non-matching newer sources force multiple keyset batches when limit=2
      for (let i = 0; i < 12; i++) {
        index.replaceSource(source({
          path: `/p/miss-${i}.jsonl`,
          ownerSessionId: `miss-${i}`,
          ownerTranscriptPath: `/p/miss-${i}.jsonl`,
          modifiedAtMs: 500 + (i % 3),
        }), makeDoc('无命中文档'))
      }
      // 4 matching owners sharing identical timestamps (ties broken by owner_transcript_path ASC)
      // plus a newer non-matching subagent on owner-c so its matching max modifiedAtMs stays 100
      index.replaceSource(source({
        path: '/p/owner-c/sub-miss.jsonl',
        ownerSessionId: 'owner-c',
        ownerTranscriptPath: '/p/owner-c.jsonl',
        modifiedAtMs: 999,
      }), makeDoc('无关子代理'))
      for (const id of ['owner-d', 'owner-b', 'owner-c', 'owner-a']) {
        index.replaceSource(source({
          path: `/p/${id}.jsonl`,
          ownerSessionId: id,
          ownerTranscriptPath: `/p/${id}.jsonl`,
          modifiedAtMs: 100,
        }), makeDoc(`站点实况 ${id}`))
      }
      index.setReadiness({ state: 'ready', discovered: 17, indexed: 17 })

      const sug = index.querySessionSuggestions('站', 2)
      expect(sug?.truncated).toBe(true)
      expect(sug?.sessions.map(s => [s.ownerSessionId, s.modifiedAtMs])).toEqual([
        ['owner-a', 100],
        ['owner-b', 100],
      ])
      const res = index.query('站', { limit: 3, matchesPerSession: 2 })
      expect(res?.truncated).toBe(true)
      expect(res?.sessions.map(s => [s.ownerSessionId, s.modifiedAtMs, s.matchCount])).toEqual([
        ['owner-a', 100, 1],
        ['owner-b', 100, 1],
        ['owner-c', 100, 1],
      ])
    } finally {
      database.close()
    }
  })

  it('rolls back source replacement if any document violates the schema', async () => {
    const { database, index } = await setup()
    try {
      index.replaceSource(source(), [{
        jsonlLine: 1,
        byteStart: 0,
        byteLength: 10,
        segmentIndex: 0,
        role: 'user',
        messageId: null,
        timestamp: null,
        body: 'old searchable body',
        normalizedBody: 'old searchable body',
      }])
      index.setReadiness({ state: 'ready', discovered: 1, indexed: 1 })

      expect(() => index.replaceSource(source(), [{
        jsonlLine: 2,
        byteStart: 10,
        byteLength: 10,
        segmentIndex: 0,
        role: 'invalid' as 'user',
        messageId: null,
        timestamp: null,
        body: 'new body',
        normalizedBody: 'new body',
      }])).toThrow()
      expect(index.query('old searchable')?.sessions).toHaveLength(1)
      expect(index.query('new body')?.sessions).toEqual([])
    } finally {
      database.close()
    }
  })
})

it('bounds Chinese broad-match suggestions to distinct owners without materializing transcript bodies', async () => {
  const { database, index } = await setup()
  try {
    const body = '修复中文协作问题 '.repeat(160)
    for (let owner = 0; owner < 120; owner++) {
      index.replaceSource(source({ path: `/fixture/${owner}.jsonl`, ownerSessionId: `owner-${owner}`,
        ownerTranscriptPath: `/fixture/${owner}.jsonl`, modifiedAtMs: owner }),
      Array.from({ length: 100 }, (_, line) => ({ jsonlLine: line + 1, byteStart: line * 100,
        byteLength: 100, segmentIndex: 0, role: 'user' as const, messageId: null,
        timestamp: null, body, normalizedBody: normalizeSearchContent(body) })))
    }
    index.replaceSource(source({ path: '/fixture/subagent.jsonl', ownerSessionId: 'owner-119',
      ownerTranscriptPath: '/fixture/119.jsonl', modifiedAtMs: 119 }), [{ jsonlLine: 1,
      byteStart: 0, byteLength: 100, segmentIndex: 0, role: 'assistant', messageId: null,
      timestamp: null, body, normalizedBody: normalizeSearchContent(body) }])
    expect(index.querySessionSuggestions('修复', 20)).toBeNull()
    index.setReadiness({ state: 'ready', discovered: 121, indexed: 121 })
    const start = performance.now()
    const result = index.querySessionSuggestions('修复', 20)!
    const elapsed = performance.now() - start
    console.log(`[suggestion benchmark] 12001 matching Chinese documents: ${elapsed.toFixed(1)}ms, ${JSON.stringify(result).length} response chars`)
    expect(result.sessions).toHaveLength(20)
    expect(result.truncated).toBe(true)
    expect(new Set(result.sessions.map(row => row.ownerSessionId)).size).toBe(20)
    expect(result.sessions[0]?.ownerSessionId).toBe('owner-119')
    expect(JSON.stringify(result)).not.toContain('修复')
    expect(elapsed).toBeLessThan(1000)
    expect(index.querySessionSuggestions('中文协作', 5)?.sessions).toHaveLength(5)
    expect(index.querySessionSuggestions('不存在', 5)?.sessions).toHaveLength(0)
  } finally { database.close() }
})

it('scans global FTS once for common and rare long queries across a thousand sources', async () => {
  const { database, index } = await setup()
  try {
    for (let owner = 0; owner < 1000; owner++) {
      const body = '修复一下这些中文协作问题 '.repeat(80) + (owner === 999 ? '稀有字符串专用' : '')
      index.replaceSource(source({ path: `/fixture/${owner}.jsonl`, ownerSessionId: `owner-${owner}`,
        ownerTranscriptPath: `/fixture/${owner}.jsonl`, modifiedAtMs: owner }),
      Array.from({ length: 10 }, (_, line) => ({ jsonlLine: line + 1, byteStart: line * 100,
        byteLength: 100, segmentIndex: 0, role: 'user' as const, messageId: null,
        timestamp: null, body, normalizedBody: normalizeSearchContent(body) })))
    }
    index.setReadiness({ state: 'ready', discovered: 1000, indexed: 1000 })
    const plans: string[][] = []
    const inspected = createSearchContentIndex({ ...database,
      read: operation => database.read(reader => operation({ ...reader,
        all: (sql, ...bindings) => {
          if (sql.includes('search_documents_fts MATCH')) {
            plans.push(reader.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...bindings).map(row => row.detail))
          }
          return reader.all(sql, ...bindings)
        },
      })),
    }, { scope: index.getReadiness()!.scope })
    for (const [query, count] of [['修复一下', 60], ['稀有字符串专用', 1]] as const) {
      const start = performance.now()
      const result = inspected.querySessionSuggestions(query, 60)!
      console.log(`[FTS suggestion benchmark] 1000 sources / 10000 documents, ${query}: ${(performance.now() - start).toFixed(1)}ms`)
      expect(result.sessions).toHaveLength(count)
      expect(result.sessions[0]?.ownerSessionId).toBe('owner-999')
      expect(result.truncated).toBe(count === 60)
      expect(new Set(result.sessions.map(item => item.ownerSessionId)).size).toBe(count)
    }
    expect(plans).toHaveLength(2)
    for (const plan of plans) {
      expect(plan.some(step => step.includes('CORRELATED'))).toBe(false)
      expect(plan.filter(step => step.includes('search_documents_fts'))).toHaveLength(1)
    }
  } finally { database.close() }
})
