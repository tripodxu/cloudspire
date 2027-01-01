// bun --no-env-file scripts/perf/search-pair-benchmark.ts [number-of-sessions]
// Compares the actual v1.05 query implementation and this checkout over one
// synthetic SQLite database. No provider, user transcript or network access.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, statfs, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { SearchContentIndex } from '../../src/server/services/localIndex/searchContentIndex.js'

const baseline = 'a3aab719378bc2d1366104a89216b6a46a77c408'
const sourcePath = 'src/server/services/localIndex/searchContentIndex.ts'
const scope = 'offline-benchmark'
const sessionCount = Number(process.argv[2] ?? 400)
assert.ok(Number.isSafeInteger(sessionCount) && sessionCount >= 10 && sessionCount <= 10_000)
const perSession = 30

function populate(index: SearchContentIndex) {
  for (let owner = 0; owner < sessionCount; owner++) {
    const path = `fixture/${owner}.jsonl`
    const base = ('检验时次、站点覆盖和温度。Compare hourly observations. ' + owner + ' ').repeat(12)
    const docs = Array.from({ length: perSession }, (_, i) => {
      const body = base + i + (i === 0 && owner === sessionCount - 1 ? '回波演变 U风速 雾霾' : '')
      return {
        jsonlLine: i + 1, byteStart: i * 2_048, byteLength: Buffer.byteLength(body),
        segmentIndex: 0, role: 'user' as const, messageId: null, timestamp: null,
        body, normalizedBody: body.toLowerCase(),
      }
    })
    index.replaceSource({
      path, projectPath: 'fixture', ownerSessionId: String(owner), ownerTranscriptPath: path,
      modifiedAtMs: owner, sizeBytes: perSession * 2_048, mtimeMs: owner, fileIdentity: null,
      fingerprint: String(owner), indexedBytes: perSession * 2_048, indexedLines: perSession,
      parserVersion: 1, state: 'ready', lastErrorCode: null, updatedAtMs: owner,
    }, docs)
  }
  index.setReadiness({ state: 'ready', discovered: sessionCount, indexed: sessionCount })
}

function median(samples: number[]) {
  return [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]!
}

function compare(legacy: SearchContentIndex, current: SearchContentIndex) {
  const results = []
  for (const term of ['回波', '雾霾', 'U风', '积雪', '站点', '回波演变']) {
    for (const method of ['querySessionSuggestions', 'query'] as const) {
      const control = legacy[method](term)
      assert.deepStrictEqual(current[method](term), control)
      assert.ok(control, 'Baseline query is unavailable')
      assert.equal(control.sessions.length !== 0, term !== '积雪')
      const observations: number[][] = [[], []]
      const sources = [legacy, current] as const
      for (let round = 0; round < 9; round++) {
        for (const side of (round % 2 ? [1, 0] : [0, 1])) {
          const start = performance.now()
          const value = sources[side]![method](term)
          observations[side]!.push(performance.now() - start)
          assert.deepStrictEqual(value, control)
        }
      }
      const beforeMs = median(observations[0]!)
      const afterMs = median(observations[1]!)
      results.push({
        term, method, beforeMs, afterMs, ratio: beforeMs / afterMs,
        resultSHA256: createHash('sha256').update(JSON.stringify(control)).digest('hex'),
        rawMs: observations,
      })
    }
  }
  return results
}

async function run(root: string) {
  const { openSearchContentDatabase } = await import('../../src/server/services/localIndex/searchContentDatabase.js')
  const { createSearchContentIndex } = await import('../../src/server/services/localIndex/searchContentIndex.js')
  // This exact revision has a standalone index with type-only imports.
  const oldFile = join(root, 'legacy.ts')
  await writeFile(oldFile, execFileSync('git', ['--no-replace-objects', 'show', baseline + ':' + sourcePath]))
  const legacy: { createSearchContentIndex: typeof createSearchContentIndex } = await import(pathToFileURL(oldFile).href)
  const space = await statfs(root)
  // Leave room for the corresponding WAL and the rest of the test environment.
  assert.ok(space.bavail * space.bsize >= sessionCount * 256 * 1024, 'Not enough temporary space for this fixture')
  const path = join(root, 'fixture.sqlite')
  const fixture = openSearchContentDatabase({ path })
  const start = performance.now()
  let initialBytes
  try {
    fixture.write(writer => writer.exec(`
      DROP INDEX search_documents_tail_idx;
      DROP TABLE search_document_terms;
      PRAGMA user_version = 1;
    `))
    populate(legacy.createSearchContentIndex(fixture, { scope }))
    fixture.checkpointPassive()
    initialBytes = fixture.getStorageStats().databaseBytes
  } finally {
    fixture.close()
  }
  const loaded = performance.now()
  const db = openSearchContentDatabase({ path })
  try {
    const upgraded = performance.now()
    db.checkpointPassive()
    const finalBytes = db.getStorageStats().databaseBytes
    const result = compare(legacy.createSearchContentIndex(db, { scope }), createSearchContentIndex(db, { scope }))
    return {
      baseline, revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      platform: process.platform, arch: process.arch, bun: Bun.version,
      sessions: sessionCount, documents: sessionCount * perSession,
      fixtureMs: loaded - start, openAndUpgradeMs: upgraded - loaded, initialBytes, finalBytes,
      measurement: 'same connection, one warmup, nine interleaved pairs, no result cache', result,
    }
  } finally {
    db.close()
  }
}

if (import.meta.main) {
  const root = await mkdtemp(join(tmpdir(), 'cloudspire-search-benchmark-'))
  try {
    process.env.CLAUDE_CONFIG_DIR = root
    process.env.HOME = root
    process.env.USERPROFILE = root
    console.log(JSON.stringify(await run(root), null, 2))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
