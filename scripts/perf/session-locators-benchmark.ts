// bun --no-env-file scripts/perf/session-locators-benchmark.ts [entries-per-transcript]
// Measures the local SQLite locator lookup, excluding JSONL reads and rendering.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, statfs, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { LocalIndexDatabase } from '../../src/server/services/localIndex/database.js'
import type { SessionIndex } from '../../src/server/services/localIndex/sessionIndex.js'

const baseline = 'a3aab719378bc2d1366104a89216b6a46a77c408'
const sourcePath = 'src/server/services/localIndex/sessionIndex.ts'

// Resolve the pinned module's unchanged imports against the same installation.
async function loadBaseline(root: string): Promise<typeof import('../../src/server/services/localIndex/sessionIndex.js')> {
  const source = execFileSync('git', ['--no-replace-objects', 'show', baseline + ':' + sourcePath], { encoding: 'utf8' })
  const local = dirname(resolve(sourcePath))
  const legacy = join(root, 'legacy.ts')
  const rewritten = source.replace(/(\bfrom\s+['"])(\.\/[^'"]+|zod\/v4)(?=['"])/g,
    (_match, prefix: string, specifier: string) => {
      const target = specifier.startsWith('.') ? resolve(local, specifier) : Bun.resolveSync(specifier, local)
      return prefix + pathToFileURL(target).href
    })
  await writeFile(legacy, rewritten)
  return import(pathToFileURL(legacy).href)
}

const count = Number(process.argv[2] ?? 10_000)
assert.ok(Number.isSafeInteger(count) && count >= 500 && count <= 500_000)
const gap = (i: number) => Math.floor(i / 11)
const physical = (ordinal: number, gapped: boolean) => ordinal + 1 + (gapped ? gap(ordinal) : 0)

function populate(db: LocalIndexDatabase, path: string, gapped: boolean) {
  const size = physical(count - 1, gapped) * 256
  db.transaction(writer => {
    writer.run(`
      INSERT INTO source_files
        (path, kind, size_bytes, mtime_ms, prefix_hash, indexed_bytes, parser_version, state, updated_at_ms)
      VALUES (?, 'transcript', ?, 1, 'benchmark', ?, 1, 'ready', 1)
    `, path, size, size)
    writer.run(`
      WITH RECURSIVE lines(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM lines WHERE n + 1 < ?)
      INSERT INTO session_entries
        (transcript_path, ordinal, jsonl_line, byte_start, byte_length, entry_type, message_id)
      SELECT ?, n, n + 1 + (? * (n / 11)), 256 * (n + ? * (n / 11)), 256,
        CASE WHEN n % 3 = 0 THEN 'user' ELSE 'assistant' END, 'msg-' || n FROM lines
    `, count, path, Number(gapped), Number(gapped))
  })
}

function median(values: number[]) {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!
}

function compare(indexes: [SessionIndex, SessionIndex], path: string, gapped: boolean, selected: number) {
  const lines = new Set(Array.from({ length: selected }, (_, i) =>
    physical(count - 1 - Math.floor(i * count / selected), gapped),
  ))
  const read = (index: SessionIndex) => index.getSessionEntryLocators(path, undefined, lines)
  const reference = read(indexes[0])
  assert.equal(reference?.entries.length, selected)
  assert.deepStrictEqual(read(indexes[1]), reference)
  const samples: [number[], number[]] = [[], []]
  for (let round = 0; round < 9; round++) {
    for (const side of (round % 2 ? [1, 0] : [0, 1])) {
      const start = performance.now()
      const result = read(indexes[side]!)
      samples[side]!.push(performance.now() - start)
      assert.deepStrictEqual(result, reference)
    }
  }
  const beforeMs = median(samples[0])
  const afterMs = median(samples[1])
  return {
    gapped, selected, beforeMs, afterMs, ratio: beforeMs / afterMs, rawMs: samples,
    resultSHA256: createHash('sha256').update(JSON.stringify(reference)).digest('hex'),
  }
}

async function run(root: string) {
  const available = await statfs(root)
  assert.ok(available.bavail * available.bsize >= count * 1600 + 32 * 1024 ** 2, 'insufficient temporary space')
  const { openLocalIndexDatabase } = await import('../../src/server/services/localIndex/database.js')
  const { createSessionIndex } = await import('../../src/server/services/localIndex/sessionIndex.js')
  const legacy = await loadBaseline(root)
  const db = openLocalIndexDatabase({ path: join(root, 'index-v1.sqlite') })
  try {
    const indexes: [SessionIndex, SessionIndex] = [legacy.createSessionIndex(db), createSessionIndex(db)]
    const paths = ['fixture/projects/meteorology/aligned.jsonl', 'fixture/projects/meteorology/gapped.jsonl']
    const start = performance.now()
    paths.forEach((path, i) => populate(db, path, i === 1))
    db.checkpointPassive?.()
    const fixtureMs = performance.now() - start
    const result = paths.flatMap((path, i) => [1, 8, 500].map(n => compare(indexes, path, i === 1, n)))
    return {
      baseline, revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      bun: Bun.version, entriesPerTranscript: count, fixtureMs, storage: db.getStorageStats?.(),
      measurement: 'SQLite locators only, same connection, one warmup, nine interleaved pairs, no result cache',
      result,
    }
  } finally {
    db.close()
  }
}

if (import.meta.main) {
  const root = await mkdtemp(join(tmpdir(), 'cloudspire-locator-benchmark-'))
  try {
    process.env.CLAUDE_CONFIG_DIR = root
    process.env.HOME = root
    process.env.USERPROFILE = root
    console.log(JSON.stringify(await run(root), null, 2))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
