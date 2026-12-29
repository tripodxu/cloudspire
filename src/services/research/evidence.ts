import { createHash } from 'node:crypto'
import {
  evidenceRefSchema,
  MAX_EVIDENCE_CHARS,
  researchUnitSchema,
  type EvidenceRef,
  type EvidenceResolution,
  type ReadResearchUnit,
  type ResearchUnit,
  type ResearchUnitKey,
} from '../../shared/research.js'

function fragment(text: string, start: number, end: number): string | null {
  if (
    !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
    start < 0 || end > text.length || start >= end || end - start > MAX_EVIDENCE_CHARS
  ) return null
  const quote = text.slice(start, end)
  return quote.isWellFormed() && quote.trim() ? quote : null
}

function digest(key: ResearchUnitKey, start: number, end: number, text: string): string {
  // Fixed field order, independent of object insertion order and display metadata.
  return createHash('sha256').update(JSON.stringify([
    1, key.scopeId, key.kind, key.sourceId, key.revision, key.unitId, start, end, text,
  ])).digest('hex')
}

export function createEvidenceRef(unit: ResearchUnit, start: number, end: number): EvidenceRef {
  const { text, ...key } = researchUnitSchema.parse(unit)
  const quote = fragment(text, start, end)
  if (quote === null) throw new RangeError('Invalid research evidence range')
  return { version: 1, ...key, start, end, digest: digest(key, start, end, quote) }
}

/** Check a returned excerpt without re-reading any source. Its receipt must
 * still come from an authorized reader for the selected edition. */
export function matchesEvidenceQuote(ref: EvidenceRef, quote: string): boolean {
  return quote.length === ref.end - ref.start && quote.isWellFormed() && !!quote.trim() &&
    digest(ref, ref.start, ref.end, quote) === ref.digest
}

export async function resolveEvidence(
  scopeId: string,
  input: unknown,
  readUnit: ReadResearchUnit,
  signal: AbortSignal,
): Promise<EvidenceResolution> {
  if (signal.aborted) return { status: 'cancelled' }
  const parsed = evidenceRefSchema.safeParse(input)
  if (!parsed.success || parsed.data.scopeId !== scopeId) return { status: 'unavailable' }

  const ref = parsed.data
  const { scopeId: scope, kind, sourceId, revision, unitId } = ref
  const key = { scopeId: scope, kind, sourceId, revision, unitId }
  try {
    const result = await readUnit(key, signal)
    if (signal.aborted) return { status: 'cancelled' }
    const unit = researchUnitSchema.safeParse(result)
    if (!unit.success) return { status: 'unavailable' }
    const current = unit.data
    if (
      current.scopeId !== scope || current.kind !== kind ||
      current.sourceId !== sourceId || current.unitId !== unitId
    ) return { status: 'unavailable' }
    if (current.revision !== revision) return { status: 'stale' }
    const quote = fragment(current.text, ref.start, ref.end)
    if (quote === null || !matchesEvidenceQuote(ref, quote)) {
      return { status: 'stale' }
    }
    return { status: 'verified', ref, quote }
  } catch {
    // A reader failure must not disclose a local path or an inaccessible excerpt.
    return { status: signal.aborted ? 'cancelled' : 'unavailable' }
  }
}
