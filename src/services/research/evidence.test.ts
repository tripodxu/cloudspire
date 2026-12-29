import { describe, expect, test } from 'bun:test'
import {
  evidenceLinkSchema,
  MAX_EVIDENCE_CHARS,
  MAX_RESEARCH_UNIT_CHARS,
  type EvidenceLink,
  type ResearchUnit,
} from '../../shared/research.js'
import { createEvidenceRef, matchesEvidenceQuote, resolveEvidence } from './evidence.js'

const unit: ResearchUnit = {
  scopeId: 'project-a',
  kind: 'paper',
  sourceId: 'edition-7',
  revision: 'r2',
  unitId: 'page.3',
  text: '前文 🌍e\u0301\r\n后文',
}
const ref = createEvidenceRef(unit, 3, 7)
const signal = new AbortController().signal

describe('versioned evidence', () => {
  test('a returned excerpt cannot be substituted or rebound to another edition or offset', () => {
    const quote = unit.text.slice(ref.start, ref.end)
    expect(matchesEvidenceQuote(ref, quote)).toBe(true)
    expect(matchesEvidenceQuote(ref, quote.slice(1))).toBe(false)
    expect(matchesEvidenceQuote({ ...ref, revision: 'later' }, quote)).toBe(false)
    expect(matchesEvidenceQuote({ ...ref, start: ref.start + 1, end: ref.end + 1 }, quote)).toBe(false)
    expect(matchesEvidenceQuote(ref, quote.replace('e', 'a'))).toBe(false)
  })

  test('a wire round trip preserves an exact Unicode span without carrying the source text', async () => {
    const wire = JSON.stringify(ref)
    expect(wire).not.toContain('🌍')
    const result = await resolveEvidence(unit.scopeId, JSON.parse(wire), async () => unit, signal)
    expect(result).toEqual({ status: 'verified', ref, quote: '🌍e\u0301' })
    expect(createEvidenceRef({ ...unit, text: unit.text.replace('后文', '尾部') }, 3, 7)).toEqual(ref)
    expect(createEvidenceRef({ ...unit, revision: 'r3' }, 3, 7).digest).not.toBe(ref.digest)
    expect(createEvidenceRef({ ...unit, unitId: 'page.4' }, 3, 7).digest).not.toBe(ref.digest)
  })

  test('one claim retains independently addressable supporting and opposing evidence', () => {
    const both: EvidenceLink[] = [
      { claimId: 'hypothesis', relation: 'supports', ref },
      { claimId: 'hypothesis', relation: 'contradicts', ref: createEvidenceRef(unit, 9, 11) },
    ]
    expect(both.map(link => evidenceLinkSchema.parse(link))).toEqual(both)
    expect(evidenceLinkSchema.safeParse({ ...both[0], relation: 'proven' }).success).toBe(false)
  })

  test('rejects split surrogates, empty, excessive and out-of-bounds slices', () => {
    for (const [start, end] of [[-1, 2], [1, 1], [2, 3], [3, 4], [4, 5], [1.5, 4], [0, 99]]) {
      expect(() => createEvidenceRef(unit, start!, end!)).toThrow(RangeError)
    }
    const large = { ...unit, text: 'a'.repeat(MAX_RESEARCH_UNIT_CHARS) }
    expect(createEvidenceRef(large, 0, MAX_EVIDENCE_CHARS).end).toBe(MAX_EVIDENCE_CHARS)
    expect(() => createEvidenceRef(large, 0, MAX_EVIDENCE_CHARS + 1)).toThrow()
    expect(() => createEvidenceRef({ ...large, text: large.text + 'x' }, 0, 1)).toThrow()
  })

  test('foreign and malformed references never invoke a reader', async () => {
    let reads = 0
    for (const invalid of [
      null, { ...ref, scopeId: 'project-b' }, { ...ref, version: 2 },
      { ...ref, unitId: '../../secret' }, { ...ref, sourceId: 'file:///tmp/x' },
      { ...ref, text: 'untrusted' }, { ...ref, digest: 'untrusted' },
      { ...ref, start: -1 }, { ...ref, end: 1 }, { ...ref, end: MAX_RESEARCH_UNIT_CHARS + 1 },
    ]) {
      const result = await resolveEvidence(unit.scopeId, invalid, async () => {
        reads++
        return unit
      }, signal)
      expect(result).toEqual({ status: 'unavailable' })
    }
    expect(reads).toBe(0)
  })

  test('never returns a quote after a revision, range, bytes or digest change', async () => {
    for (const current of [
      { ...unit, revision: 'r3' }, { ...unit, text: '短' },
      { ...unit, text: unit.text.normalize('NFC') },
    ]) {
      expect(await resolveEvidence(unit.scopeId, ref, async () => current, signal))
        .toEqual({ status: 'stale' })
    }
    for (const altered of [{ ...ref, start: 1 }, { ...ref, digest: '0'.repeat(64) }]) {
      expect(await resolveEvidence(unit.scopeId, altered, async () => unit, signal))
        .toEqual({ status: 'stale' })
    }
  })

  test('mismatched, deleted and unreadable sources disclose no content or local paths', async () => {
    for (const current of [
      null, { ...unit, scopeId: 'project-b' }, { ...unit, kind: 'github' as const },
      { ...unit, sourceId: 'other' }, { ...unit, unitId: 'page.4' },
    ]) {
      expect(await resolveEvidence(unit.scopeId, ref, async () => current, signal))
        .toEqual({ status: 'unavailable' })
    }
    expect(await resolveEvidence(unit.scopeId, ref, async () => {
      throw new Error('unreadable: /sensitive/path')
    }, signal)).toEqual({ status: 'unavailable' })
  })
})
