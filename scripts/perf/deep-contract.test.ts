import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BASELINE_SOURCE_COMMIT,
  compareContracts,
  compareSemanticTranscripts,
  extractDesktopHostContract,
  extractIpcChannels,
  inspectLocaleParity,
  normalizeSemanticTranscript,
  readGitBlob,
  verifyWorkingTreeContracts,
  type SemanticEvent,
} from './deep-contract'

describe('D0 DesktopHost and IPC contract verification', () => {
  test('matches frozen H baseline Appendix A exact counts', () => {
    const result = verifyWorkingTreeContracts(BASELINE_SOURCE_COMMIT)
    expect(result.ok).toBe(true)
    expect(result.baselineHost.blobSha).toBe('5442589c590de93661d4f1d9b5990daf91d2569b')
    expect(result.baselineIpc.blobSha).toBe('05e791cadfc78a701ea0ba7d73c6599995c12fa7')
    expect(result.diff.summary.baselineGroups).toBe(27)
    expect(result.diff.summary.baselineMethods).toBe(151)
    expect(result.diff.summary.baselineLeafFields).toBe(4)
    expect(result.diff.summary.baselineCapabilities).toBe(11)
    expect(result.diff.summary.baselineInvokeChannels).toBe(133)
    expect(result.diff.summary.baselineEventChannels).toBe(22)
    expect(result.diff.summary.baselineInternalChannels).toBe(1)
    expect(result.diff.summary.leakedInternalChannels).toEqual([])
    expect(result.locales.ok).toBe(true)
  })

  test('counterexample: fails when a nested DesktopHost method is removed', () => {
    const baseHostBlob = readGitBlob(BASELINE_SOURCE_COMMIT, 'desktop/src/lib/desktopHost/types.ts')
    const baseIpcBlob = readGitBlob(BASELINE_SOURCE_COMMIT, 'desktop/electron/ipc/channels.ts')
    const mutatedHost = baseHostBlob.content.replace('cancel(id: string): Promise<void>', '')
    const diff = compareContracts(
      extractDesktopHostContract(baseHostBlob.content, BASELINE_SOURCE_COMMIT),
      extractDesktopHostContract(mutatedHost, 'mutated'),
      extractIpcChannels(baseIpcBlob.content, BASELINE_SOURCE_COMMIT),
      extractIpcChannels(baseIpcBlob.content, 'mutated'),
    )
    expect(diff.ok).toBe(false)
    expect(diff.summary.missingMethods).toContain('appMode.migration.cancel')
  })

  test('counterexample: fails when a required DesktopHost method becomes optional', () => {
    const baseHostBlob = readGitBlob(BASELINE_SOURCE_COMMIT, 'desktop/src/lib/desktopHost/types.ts')
    const baseIpcBlob = readGitBlob(BASELINE_SOURCE_COMMIT, 'desktop/electron/ipc/channels.ts')
    const mutatedHost = baseHostBlob.content.replace('readText(): Promise<string>', 'readText?(): Promise<string>')
    const diff = compareContracts(
      extractDesktopHostContract(baseHostBlob.content, BASELINE_SOURCE_COMMIT),
      extractDesktopHostContract(mutatedHost, 'mutated'),
      extractIpcChannels(baseIpcBlob.content, BASELINE_SOURCE_COMMIT),
      extractIpcChannels(baseIpcBlob.content, 'mutated'),
    )
    expect(diff.ok).toBe(false)
    expect(diff.errors.some(e => e.includes('clipboard.readText'))).toBe(true)
  })

  test('counterexample: fails when an internal IPC channel leaks to renderer-facing code', () => {
    const baseHostBlob = readGitBlob(BASELINE_SOURCE_COMMIT, 'desktop/src/lib/desktopHost/types.ts')
    const baseIpcBlob = readGitBlob(BASELINE_SOURCE_COMMIT, 'desktop/electron/ipc/channels.ts')
    const diff = compareContracts(
      extractDesktopHostContract(baseHostBlob.content, BASELINE_SOURCE_COMMIT),
      extractDesktopHostContract(baseHostBlob.content, 'mutated'),
      extractIpcChannels(baseIpcBlob.content, BASELINE_SOURCE_COMMIT),
      extractIpcChannels(baseIpcBlob.content, 'mutated'),
      {
        rendererFacingSources: [
          { path: 'fake-preload.ts', content: "ipcRenderer.send('desktop:preview:message-from-view', data)" },
        ],
      },
    )
    expect(diff.ok).toBe(false)
    expect(diff.summary.leakedInternalChannels.length).toBeGreaterThan(0)
  })

  test('counterexample: fails when a required locale resource or key is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cloudspire-locale-parity-'))
    try {
      writeFileSync(join(dir, 'en.ts'), "export default { a: '1', b: '2' } as const\n")
      writeFileSync(join(dir, 'zh.ts'), "export default { a: '1' } as const\n")
      const res = inspectLocaleParity(dir, ['en', 'zh', 'jp'])
      expect(res.ok).toBe(false)
      expect(res.errors.some(e => e.includes('jp.ts'))).toBe(true)
      expect(res.errors.some(e => e.includes('zh.ts') && e.includes('b'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('D0 semantic transcript normalizer and comparator', () => {
  const baselineEvents: SemanticEvent[] = [
    { type: 'user_message', role: 'user', id: '11111111-1111-1111-1111-111111111111', content: 'run test in C:\\tmp-a\\proj on http://127.0.0.1:45123 at 2026-12-25T01:02:03Z' },
    { type: 'tool_use', id: '22222222-2222-2222-2222-222222222222', toolUseId: 'toolu_abc', toolName: 'Bash', target: 'C:\\tmp-a\\proj' },
    { type: 'permission_request', toolUseId: 'toolu_abc', permissionDecision: 'allow' },
    { type: 'tool_result', toolUseId: 'toolu_abc', toolName: 'Bash', content: 'line-1\nline-2', sideEffectCount: 1 },
    { type: 'assistant_text', role: 'assistant', id: '33333333-3333-3333-3333-333333333333', content: 'All passed', usage: { inputTokens: 100, outputTokens: 25 } },
    { type: 'message_complete', id: '33333333-3333-3333-3333-333333333333' },
  ]

  test('normalizes ports, UUIDs, temp dirs, and timestamps while preserving identity correspondence', () => {
    const candidateEvents: SemanticEvent[] = [
      { type: 'user_message', role: 'user', id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', content: 'run test in C:\\tmp-b\\proj on http://127.0.0.1:59876 at 2026-12-25T09:10:11Z' },
      { type: 'tool_use', id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', toolUseId: 'toolu_xyz', toolName: 'Bash', target: 'C:\\tmp-b\\proj' },
      { type: 'permission_request', toolUseId: 'toolu_xyz', permissionDecision: 'allow' },
      { type: 'tool_result', toolUseId: 'toolu_xyz', toolName: 'Bash', content: 'line-1\nline-2', sideEffectCount: 1 },
      { type: 'assistant_text', role: 'assistant', id: 'cccccccc-cccc-cccc-cccc-cccccccccccc', content: 'All passed', usage: { inputTokens: 100, outputTokens: 25 } },
      { type: 'message_complete', id: 'cccccccc-cccc-cccc-cccc-cccccccccccc' },
    ]
    const normA = normalizeSemanticTranscript(baselineEvents, { tempDirs: ['C:\\tmp-a'] })
    const normB = normalizeSemanticTranscript(candidateEvents, { tempDirs: ['C:\\tmp-b'] })
    expect(compareSemanticTranscripts(normA, normB)).toEqual({ ok: true, diffs: [] })
  })

  test('counterexample: fails on missing terminal event', () => {
    const normA = normalizeSemanticTranscript(baselineEvents, { tempDirs: ['C:\\tmp-a'] })
    const normB = normalizeSemanticTranscript(baselineEvents.slice(0, -1), { tempDirs: ['C:\\tmp-a'] })
    const res = compareSemanticTranscripts(normA, normB)
    expect(res.ok).toBe(false)
    expect(res.diffs.some(d => d.includes('Terminal event'))).toBe(true)
  })

  test('counterexample: fails on reordered output events', () => {
    const reordered = [...baselineEvents]
    ;[reordered[2], reordered[3]] = [reordered[3]!, reordered[2]!]
    const normA = normalizeSemanticTranscript(baselineEvents, { tempDirs: ['C:\\tmp-a'] })
    const normB = normalizeSemanticTranscript(reordered, { tempDirs: ['C:\\tmp-a'] })
    expect(compareSemanticTranscripts(normA, normB).ok).toBe(false)
  })

  test('counterexample: fails on duplicate tool execution', () => {
    const duplicated: SemanticEvent[] = [
      ...baselineEvents.slice(0, 4),
      { type: 'tool_result', toolUseId: 'toolu_abc', toolName: 'Bash', content: 'line-1\nline-2', sideEffectCount: 1 },
      ...baselineEvents.slice(4),
    ]
    const normA = normalizeSemanticTranscript(baselineEvents, { tempDirs: ['C:\\tmp-a'] })
    const normB = normalizeSemanticTranscript(duplicated, { tempDirs: ['C:\\tmp-a'] })
    const res = compareSemanticTranscripts(normA, normB)
    expect(res.ok).toBe(false)
    expect(res.diffs.some(d => d.includes('Tool execution count mismatch'))).toBe(true)
  })
})
