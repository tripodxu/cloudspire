import { describe, expect, test } from 'bun:test'
import {
  isResearchEnabled,
  researchContextCommandSchema,
  resolveResearchSelection,
  type EvidenceRef,
  type ResearchContextCommand,
  type ResearchModule,
} from './research.js'

const modules: ResearchModule[] = ['memory', 'insights', 'papers', 'github', 'brainstorm']

function enabled(input: unknown) {
  const selection = resolveResearchSelection(input)
  return modules.filter(module => isResearchEnabled(selection, module))
}

describe('host research choices', () => {
  test('ordinary memory stays the default on missing, malformed or future choices', () => {
    for (const input of [
      undefined, null, false, 'billion-context', {}, { version: 1 },
      { memory: 'billion-context' }, { version: 1, memory: true },
      { version: 1, github: 'false' }, { version: 1, papers: 1 },
      { version: 2, memory: 'billion-context', brainstorm: true },
      Object.create({ version: 1, memory: 'billion-context' }),
    ]) {
      expect(enabled(input)).toEqual([])
      expect(resolveResearchSelection(input).memory).toBe('standard')
    }
  })

  test('no capability implicitly enables another, including all 32 combinations', () => {
    for (let mask = 0; mask < 32; mask++) {
      const chosen = modules.filter((_, index) => mask & (1 << index))
      expect(enabled({
        version: 1,
        memory: chosen.includes('memory') ? 'billion-context' : 'standard',
        insights: chosen.includes('insights'),
        papers: chosen.includes('papers'),
        github: chosen.includes('github'),
        brainstorm: chosen.includes('brainstorm'),
      })).toEqual(chosen)
    }
  })

  test('a running selection does not follow a mutable control object', () => {
    const draft = { version: 1, papers: true }
    const snapshot = resolveResearchSelection(draft)
    draft.papers = false
    expect(isResearchEnabled(snapshot, 'papers')).toBe(true)
    expect(enabled(draft)).toEqual([])
  })
})

test('context apply is bound to a preview, while selection commands require context references', () => {
  const request = { sessionId: 's1', expectedRevision: 'r3', requestId: 'op1' }
  const apply: ResearchContextCommand = { ...request, action: 'apply-compact', previewId: 'p1' }
  const ref: EvidenceRef = {
    version: 1, scopeId: 'project-a', sourceId: 's1', revision: 'r3',
    kind: 'session', unitId: 'msg-1', start: 0, end: 1, digest: 'a'.repeat(64),
  }
  const preview: ResearchContextCommand = { ...request, action: 'preview-compact', refs: [ref] }
  expect(researchContextCommandSchema.parse(apply)).toEqual(apply)
  expect(researchContextCommandSchema.parse(preview)).toEqual(preview)
  for (const invalid of [
    { ...apply, previewId: undefined }, { ...apply, expectedRevision: '' },
    { ...apply, refs: [ref] }, { ...preview, refs: [] },
    { ...preview, refs: [{ ...ref, kind: 'paper' }] },
    { ...preview, action: 'pin', refs: Array(33).fill(ref) },
  ]) {
    expect(researchContextCommandSchema.safeParse(invalid).success).toBe(false)
  }
})
