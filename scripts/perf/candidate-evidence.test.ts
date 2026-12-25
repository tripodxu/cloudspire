import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendProcessMetrics, assertCandidateIdentity, assertQuickIdentity, gateStatusRows } from './build-handoff-artifacts'
import { sha256, snapshotOverlay } from './candidate-source'
import { verifyOversizedReadback } from './d5-hotspot-benchmark'
import type { BuildManifest, GateMetricRow } from './deep-quick'

test('derived process rows retain actual run timestamps and distinguish missing samples from zero', () => {
  const metrics: GateMetricRow[] = [{
    gate: 'Q2', version: 'B', pair: 1, timestamp: '2026-01-01T00:00:00.000Z', scenario: 'startup',
    metric: 'readyMs', value: 100, unit: 'ms',
  }]
  const run = { version: 'B' as const, pair: 1, result: { ok: true, windowVisibleMs: 50, idleSummary: null } }
  appendProcessMetrics(metrics, [run])
  expect(metrics.find(m => m.metric === 'mainPrivatePeakBytes')).toMatchObject({
    value: null, assertionOk: false, missingReason: 'process-class-not-sampled', timestamp: metrics[0]!.timestamp,
  })
  run.result.windowVisibleMs = 51
  expect(() => appendProcessMetrics(metrics, [run])).toThrow('Inconsistent Q2')
})

test('source identity binds untracked files, tracked deletions and the base revision', () => {
  const root = mkdtempSync(join(tmpdir(), 'source-test-'))
  try {
    const file = join(root, '增量.ts')
    writeFileSync(file, 'A')
    const snapshot = () => snapshotOverlay(root, 'head', ['.github/FUNDING.yml'], ['增量.ts'])
    const a = snapshot()
    expect(a.files[0]).toMatchObject({ state: 'deleted', existingUserChange: true })
    expect(a.files[1]).toMatchObject({ state: 'untracked', sha256: sha256('A') })
    const manifest = { commit: 'head', uncommittedTreeDigest: a.uncommittedTreeDigest }
    assertCandidateIdentity(a, manifest)
    expect(() => assertCandidateIdentity(a, { ...manifest, commit: 'wrong' })).toThrow('identity mismatch')
    writeFileSync(file, 'B')
    expect(() => assertCandidateIdentity(snapshot(), manifest)).toThrow('identity mismatch')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('quick run must match both binaries and the candidate source, missing gates remain not_run', () => {
  const base: BuildManifest = {
    schemaVersion: 1, label: 'B', commit: 'base', installer: 'setup', installDir: 'app', appExe: 'app/exe',
    packageSha256: 'pkg', runtimeSha256: 'rt', signed: false, hostKind: 'electron', platform: 'win32', arch: 'x64',
  }
  const candidate = { ...base, label: 'C', packageSha256: 'new', runtimeSha256: 'new-rt', uncommittedTreeDigest: 'tree' }
  const run = { baseline: base, candidate, outcomes: [], totalElapsedMs: 10, exitCode: 0, userStateMutations: [], seed: 96 }
  assertQuickIdentity(run, base, candidate)
  expect(() => assertQuickIdentity(run, base, { ...candidate, runtimeSha256: 'stale' })).toThrow('stale')
  expect(() => assertQuickIdentity(run, base, { ...candidate, uncommittedTreeDigest: 'other' })).toThrow('stale')
  expect(() => assertQuickIdentity({ ...run, baseline: undefined }, base, candidate)).toThrow('Unbound')
  expect(gateStatusRows([]).filter(g => g.status === 'not_run')).toHaveLength(8)
})

test('oversized JSONL must be decoded to the end and rejected for same-length payload corruption', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oversized-test-'))
  try {
    const file = join(root, 'history.jsonl')
    const payload = 'a'.repeat(10 * 1024 * 1024 - 8) + '末尾\n"'
    const block = { type: 'tool_result', tool_use_id: 'tu-1', content: payload }
    const record = { type: 'user', uuid: 'u1', message: { role: 'user', content: [block] } }
    writeFileSync(file, JSON.stringify(record) + '\n')
    const result = await verifyOversizedReadback(file, payload)
    expect(result.oversizedRecordsDetected).toBe(1)
    expect(result.readback.chunks).toBeGreaterThan(1)
    expect(result.readback.sha256).toBe(sha256(payload))
    const altered = payload.slice(0, 50000) + 'x' + payload.slice(50001)
    await expect(verifyOversizedReadback(file, altered)).rejects.toThrow('digest mismatch')
    writeFileSync(file, '{}\n')
    await expect(verifyOversizedReadback(file, '')).rejects.toThrow('one oversized')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
