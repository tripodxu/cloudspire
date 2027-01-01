import { z } from 'zod/v4'
import { groundedResearchText } from '../../../../shared/researchProse.js'
import { normalized, sampleGroups } from './artifacts.js'
import type { ExplorationStep, Quote, Report, RunInput } from './contracts.js'
import { corroborates, refutes } from './explorationObservations.js'
import { researchText } from './inference.js'
import { researchCheckLabels } from '../../../../shared/researchLanguage.js'

const text = researchText.refine(value => value.isWellFormed())
const maxCitations = 32
// A review includes the finding inside a second JSON envelope. A control
// character takes at most seven bytes after both encodings. Include aliases,
// field names and the target ID even before a researcher returns a finding.
export const reviewAttachmentLimit = 4 * 640 * 7 + maxCitations * 64 + 256
const citations = z.array(z.strictObject({
  id: z.string().regex(/^E[1-9]\d?$/),
  relation: z.enum(['supports', 'contradicts', 'background']),
})).max(maxCitations).refine(list => new Set(list.map(c => c.id)).size === list.length)
const finding = z.strictObject({
  hypothesis: text, reasoning: text, plan: text, counterexample: text, citations,
})
const check = z.enum(['pass', 'fail', 'missing'])
const review = z.strictObject({
  target: z.string().max(48),
  verdict: z.enum(['supported', 'refuted', 'disputed', 'unverified']),
  checks: z.strictObject({ citation: check, derivation: check, calculation: check.or(z.literal('na')) }),
  reason: text, correction: text.optional(), citations,
})
type Finding = z.infer<typeof finding>
type Review = z.infer<typeof review>
type Lookup = ReadonlyMap<string, { text: string; rows: Quote[]; uncertainNotation?: boolean }>
type Status = ExplorationStep['status']

export const directions = z.strictObject({
  directions: z.array(text.max(280)).min(1).max(4)
    .refine(values => groundedResearchText(values, () => []))
    .transform(values => {
      // Validate all generated text first. Keep the first wording and order,
      // since case, units and signs can distinguish a counter-test.
      const keys = values.map(value => value.normalize('NFC').replace(/\s+/gu, ' '))
      return values.filter((_, index) => keys.indexOf(keys[index]!) === index)
    }),
})

// A reference to an omitted or foreign passage invalidates that role's entire
// response. The verifier can disagree with a researcher about the same passage.
function bind(refs: Finding['citations'], lookup: Lookup, prose: string[]) {
  if (refs.some(c => !lookup.has(c.id))) return
  if (!groundedResearchText(prose, () => refs.map(c => lookup.get(c.id)!.text))) return
  // A masked excerpt is still navigable, but its unreadable symbols cannot
  // establish the exact value of an observation or counterexample.
  const rows = (role: 'supports' | 'contradicts') =>
    refs.filter(c => c.relation === role).flatMap(c => {
      const item = lookup.get(c.id)!
      return item.uncertainNotation ? [] : item.rows
    })
  return {
    positive: rows('supports'), negative: rows('contradicts'),
    evidence: refs.flatMap(c => lookup.get(c.id)!.rows.map(q => q.ref.digest)),
  }
}

type Bound = NonNullable<ReturnType<typeof bind>>
type Work = { id: string; value: Finding; sources: Bound; agentId: string }
type Language = RunInput['language']

function auditText(audit: Review, language: Language) {
  const [citation, derivation, calculation, pass, fail, missing, na] = researchCheckLabels[language]
  const label = { pass, fail, missing, na }
  const checks = audit.checks
  return audit.reason + '\n' + [citation + ' ' + label[checks.citation], derivation + ' ' + label[checks.derivation],
    calculation + ' ' + label[checks.calculation]].join(' · ')
}

// Multiple URLs, duplicated passages and reviewer agreement do not suffice.
// A positive result requires a literal observation and corroboration from a
// separate upstream and text. Never promote a computed prediction, rounded
// paraphrase or model-supplied "success" to a recovered observation.
function judge(work: Work, audit: Review, checked: Bound, conflicts: Report['conflicts']): Status {
  const { positive, negative } = work.sources
  const { verdict, checks } = audit
  const opposed = [...negative, ...checked.negative]
  const cited = new Set([...positive, ...checked.positive, ...opposed].map(q => q.ref.digest))
  if (!cited.size) return 'unverified'
  if (verdict === 'disputed' || (opposed.length && (positive.length || checked.positive.length)) ||
      conflicts.some(group => group.links.some(link => cited.has(link.ref.digest)))) return 'disputed'
  if (checks.citation !== 'pass' || checks.derivation !== 'pass' ||
      checks.calculation === 'fail' || checks.calculation === 'missing') return 'unverified'
  const originOf = sampleGroups([...positive, ...checked.positive, ...opposed])
  const literal = (row: Quote, statement: string) => !row.overview && row.quote.trim() === statement
  if (verdict === 'supported' && !opposed.length &&
      positive.some(a => literal(a, work.value.hypothesis) && checked.positive.some(b => corroborates(a, b, originOf)))) {
    return 'supported'
  }
  if (verdict === 'refuted' && refutes(work.value.hypothesis, work.value.counterexample) && negative.some(a =>
    literal(a, work.value.counterexample) && checked.negative.some(b => corroborates(a, b, originOf)))) return 'refuted'
  return 'unverified'
}

/** A branch keeps the original attempt and at most one explicitly revised attempt. */
export class Branch {
  readonly nodes: ExplorationStep[] = []
  private readonly root: ExplorationStep
  work?: Work
  correction?: ExplorationStep
  // Scheduling metadata only. It must depend exclusively on the passages
  // that both model roles were allowed to see, never on local-only conflicts.
  repair?: { identity: string; counter: boolean }

  constructor(readonly id: string, readonly direction: string, private readonly language: Language, agentId?: string) {
    this.root = { id, kind: 'direction', text: direction, status: 'pending', evidence: [], agentId }
    this.nodes.push(this.root)
  }

  get progress(): ExplorationStep {
    const { id, kind, status } = this.root
    return { id, kind, status, text: '', evidence: [] }
  }

  mark(status: Status) {
    this.root.status = status
  }

  investigate(raw: unknown, lookup: Lookup, agentId: string) {
    const result = finding.safeParse(raw)
    if (!result.success) return false
    const value = result.data
    const sources = bind(value.citations, lookup, [value.hypothesis, value.reasoning, value.plan, value.counterexample])
    if (!sources) return false
    const previous = this.work?.value
    if (previous && (['hypothesis', 'reasoning', 'plan'] as const)
      .every(key => normalized(previous[key]) === normalized(value[key]))) return false
    const id = this.id + (this.correction ? '.h2' : '.h1')
    this.work = { id, value, sources, agentId }
    const details = { status: 'unverified', agentId, evidence: sources.evidence } as const
    this.nodes.push(
      { ...details, id, parentId: this.correction?.id ?? this.id, kind: 'hypothesis', text: value.hypothesis + '\n' + value.reasoning },
      { ...details, id: id + '.plan', parentId: id, kind: 'plan', text: value.plan, evidence: [] },
      { ...details, id: id + '.counter', parentId: id, kind: 'counterexample', text: value.counterexample,
        evidence: sources.negative.map(q => q.ref.digest) },
    )
    return true
  }

  verify(raw: unknown, lookup: Lookup, agentId: string, visible: Report['conflicts'], all: Report['conflicts']) {
    const result = review.safeParse(raw)
    const work = this.work
    if (!result.success || !work || work.id !== result.data.target || agentId === work.agentId) return false
    const audit = result.data
    const checked = bind(audit.citations, lookup, [audit.reason, audit.correction ?? ''])
    if (!checked) return false
    const proposed = judge(work, audit, checked, visible)
    const evidence = new Set([...work.sources.evidence, ...checked.evidence])
    // A local-only conflict may downgrade a conclusion. Never let it trigger
    // an extra provider call or influence the correction handed to a model.
    const linked = all.filter(group => group.links.some(link => evidence.has(link.ref.digest)))
    const status = linked.length && proposed !== 'unverified' ? 'disputed' : proposed
    for (const group of linked) for (const link of group.links) evidence.add(link.ref.digest)
    const id = work.id + '.review'
    this.nodes.push(
      { id, parentId: work.id, kind: 'review', text: auditText(audit, this.language), evidence: checked.evidence, status, agentId },
      { id: id + '.result', parentId: id, kind: 'conclusion', text: work.value.hypothesis, evidence: [...evidence], status, agentId },
    )
    this.mark(status)
    if (!this.correction && audit.correction && (proposed === 'disputed' || proposed === 'refuted' ||
        Object.values(audit.checks).includes('fail'))) {
      this.correction = {
        id: id + '.fix', parentId: id + '.result', kind: 'correction', text: audit.correction,
        status: 'unverified', agentId, evidence: checked.evidence,
      }
      this.nodes.push(this.correction)
      const cited = new Set([...work.sources.evidence, ...checked.evidence])
      // Same opaque aliases apply across this run. Preserve opposing readings,
      // different checks and reasons even if the proposed edit is identical.
      const roles = (refs: Finding['citations']) => refs.map(c => c.id + ':' + c.relation).sort()
      this.repair = {
        identity: JSON.stringify([
          { ...work.value, citations: roles(work.value.citations) },
          { ...audit, target: undefined, citations: roles(audit.citations) },
        ]),
        counter: !!(work.sources.negative.length || checked.negative.length ||
          visible.some(group => group.links.some(link => cited.has(link.ref.digest)))),
      }
    }
    return true
  }
}
