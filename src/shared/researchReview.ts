// This projection is shared by the desktop timeline and the isolated study
// runner. Only bounded counts leave it. Review links describe the method of
// checking a value, never the number of independent data sets.
const receipt = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{24}$/.test(v)
const positive = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

// An independence objection can leave the measured fact intact. This
// only prepares a new review. The original is checked against current data.
export function retainableMeasurement(
  row: { id: string, verdict: string, papers?: unknown, basis?: {
    metric?: string, observation?: unknown, quote?: string, paper?: unknown,
  } },
  issues: readonly { objective?: string, code?: string, link?: string }[],
) {
  const { basis } = row
  if (!basis || row.papers || basis.paper || basis.quote !== undefined ||
      (row.verdict !== 'supported' && row.verdict !== 'refuted') ||
      Boolean(basis.metric) === Boolean(basis.observation)) return false
  const flagged = issues.filter(issue => issue.objective === row.id)
  return flagged.length > 0 && flagged.every(issue => issue.code === 'dependent' && issue.link === undefined)
}

type QuotedLink = {
  id: string, quote?: string, paper?: unknown, metric?: string, observation?: unknown, value?: number,
  definition?: unknown, scopeQuote?: string,
}

function plainExcerpt(link: QuotedLink) {
  return !!link.quote && receipt(link.id) && !link.paper && !link.observation && !link.definition &&
    link.scopeQuote === undefined && link.metric === undefined && link.value === undefined
}

// Only the shape of the original comparison is shared with the timeline.
// The native tool must also reopen the complete paper and verify its body.
export function retainableExcerpt(
  row: { id: string, verdict: string, papers?: unknown, basis?: QuotedLink, check?: QuotedLink },
  issues: readonly { objective?: string, code?: string, link?: string }[],
) {
  if (row.papers || !row.basis || !plainExcerpt(row.basis) ||
      (row.check && (row.check.id !== row.basis.id || !plainExcerpt(row.check))) ||
      (row.verdict !== 'supported' && row.verdict !== 'refuted')) return false
  const flagged = issues.filter(issue => issue.objective === row.id)
  return flagged.length === 2 && flagged.every(issue => issue.link === undefined) &&
    flagged.some(issue => issue.code === 'dependent') && flagged.some(issue => issue.code === 'identity')
}

export function qualifiedMeasurement(row: { verdict: string, check?: unknown, limitation?: string }) {
  return row.verdict === 'inconclusive' && !!row.limitation && !row.check
}

export function reviewMethodsFor(rows: { verdict?: unknown, links?: unknown }[]) {
  let scopes = 0
  const counts = { calculations: 0, programs: 0, observations: 0, excerpts: 0, papers: 0, sameInput: 0 }
  for (const row of rows) {
    if (!Array.isArray(row.links) || row.links.length > 8) return
    for (const link of row.links) {
      if (!receipt(link?.id) || (link.sameInputRun !== undefined && link.via !== 'calculation')) return
      if (link.scope === 'diagnostic') {
        // A point or incomplete grid can document a measurement without
        // demonstrating physical alignment or a decisive result.
        const point = link.via === 'observation' && link.metric === 'points.p0.value'
        const combined = link.via === 'calculation' && link.metric === 'combined.value'
        const coverage = link.via === 'calculation' && link.metric === 'byArea.coverage' &&
          typeof link.value === 'number' && link.value >= 0 && link.value <= 1
        if ((row.verdict !== 'inconclusive' && row.verdict !== 'blocked') || (!point && !combined && !coverage) ||
            link.sameInputRun !== undefined) return
      } else if (link.scope !== undefined) {
        const scope = link.scope
        if (link.via !== 'paper' || !scope ||
            !Number.isSafeInteger(scope.start) || scope.start < 0 || !positive(scope.end) || scope.end <= scope.start ||
            !Number.isSafeInteger(link.start) || link.start < 0 || !positive(link.end) || link.end <= link.start ||
            !positive(scope.line) || !positive(scope.endLine) || scope.endLine < scope.line ||
            !(scope.end <= link.start && scope.endLine <= link.line || link.end <= scope.start && link.endLine <= scope.line)) return
        scopes++
      }
      switch (link.via) {
        case 'observation':
          if (!positive(link.row) || !Number.isFinite(link.value) || typeof link.utc !== 'string' ||
              typeof link.metric !== 'string' || !/^points\.p\d+\.value$/.test(link.metric)) return
          counts.observations++
          break
        case 'calculation':
          if (!Number.isFinite(link.value) || typeof link.metric !== 'string' || link.metric.length > 96 ||
              !/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*){0,4}$/.test(link.metric) || link.metric.startsWith('points.')) return
          counts.calculations++
          if (link.sameInputRun !== undefined) {
            if (!receipt(link.sameInputRun) || link.sameInputRun === link.id) return
            counts.sameInput++
          }
          break
        case 'paper':
          if (link.paper !== 'located' || link.section !== 'body' ||
              !positive(link.line) || !positive(link.endLine) || link.line > link.endLine) return
          counts.papers++
          break
        case 'program':
          if (!receipt(link.programRead) || link.programRead === link.id || !positive(link.outputLine)) return
          counts.programs++
          break
        case 'excerpt':
          if (!Number.isSafeInteger(link.start) || link.start < 0 || !positive(link.end) || link.end <= link.start) return
          counts.excerpts++
          break
        default:
          return
      }
    }
  }
  if (Object.values(counts).some(Boolean)) return { ...counts, ...(scopes && { scopes }) }
}

// Only a complete native review returns one verdict per objective, including
// the retained rows of a repaired review. Never count the submitted patch.
export function reviewCounts(result: unknown) {
  if (!result || typeof result !== 'object' || !('status' in result) ||
      !('blocked' in result) || !('assessments' in result)) return
  const rows = result.assessments
  if ((result.status !== 'reviewed' && result.status !== 'partial') ||
      !Array.isArray(rows) || !rows.length || rows.length > 8) return
  const ids = new Set<string>()
  let blocked = 0, inconclusive = 0
  for (const row of rows) {
    if (typeof row?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,24}$/.test(row.id) || ids.has(row.id)) return
    ids.add(row.id)
    if (row.verdict === 'blocked') blocked++
    else if (row.verdict === 'inconclusive') inconclusive++
    else if (row.verdict !== 'supported' && row.verdict !== 'refuted') return
  }
  if (blocked !== result.blocked || (blocked + inconclusive > 0) !== (result.status === 'partial')) return
  const methods = reviewMethodsFor(rows)
  return { objectives: rows.length, blocked, inconclusive, ...(methods && { methods }) }
}
