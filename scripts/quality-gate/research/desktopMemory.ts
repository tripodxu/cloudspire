import assert from 'node:assert/strict'

export type MemoryMode = 'standard' | 'billion-context'
type OtherModule = 'insights' | 'papers' | 'github' | 'brainstorm'

export type MemorySelection = {
  sessionId: string
  revision: string
  selection: Record<OtherModule, boolean> & { memory: MemoryMode }
  moduleRevisions: Record<OtherModule | 'memory', string>
  available: string[]
  pending: boolean
  authorized: boolean
  authorizedUntil: number | null
}

// The radio represents the saved choice. The context header also distinguishes
// a cold CLI awaiting its first turn. Neither grants access to prior messages.
export function memoryLabel(expected: MemoryMode, current: MemorySelection, prior?: MemorySelection) {
  assert.ok(current.available.includes('memory'), 'A degraded read cannot confirm the selected memory mode')
  assert.equal(current.selection.memory, expected)
  assert.equal(current.authorized, false)
  assert.equal(current.authorizedUntil, null)
  assert.equal(typeof current.pending, 'boolean')
  if (expected === 'standard') assert.equal(current.pending, false)
  for (const name of ['insights', 'papers', 'github', 'brainstorm'] as const) {
    assert.equal(current.selection[name], false, 'Unexpected activation of ' + name)
    if (prior) assert.equal(current.moduleRevisions[name], prior.moduleRevisions[name], 'Changed ' + name)
  }
  if (prior) {
    assert.equal(current.sessionId, prior.sessionId)
    if (expected !== prior.selection.memory) {
      assert.notEqual(current.revision, prior.revision, 'Missing selection change')
      assert.notEqual(current.moduleRevisions.memory, prior.moduleRevisions.memory, 'Missing memory change')
    } else if (expected === 'billion-context') {
      assert.equal(current.moduleRevisions.memory, prior.moduleRevisions.memory, 'Navigation replaced the memory selection')
    }
  }
  return expected === 'standard' ? 'research.context.standard' :
    current.pending ? 'research.context.awaiting' : 'research.context.enhanced'
}
