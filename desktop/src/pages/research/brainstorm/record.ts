import type { useTranslation } from '@/i18n'
import type { Candidate, Kind, Report, RunView } from '@/pages/research/brainstorm/client'
import { localTrialResultSchema } from '../../../../../src/shared/researchLocalTrial'

export const fields = ['assumption', 'difference', 'prediction', 'counterexample', 'uncertainty'] as const
export const facts = ['methods', 'conditions', 'metrics', 'datasets', 'versions', 'limits'] as const
export const rankings = ['quality', 'testability', 'value', 'cost', 'risk'] as const
export const steps = ['baseline', 'variable', 'data', 'measurement', 'success', 'falsification', 'resources', 'stop'] as const
export const decisions = ['open', 'keep', 'reject'] as const
export type Quote = Report['evidence'][number]
export type Links = Report['works'][number]['links']
type Translate = ReturnType<typeof useTranslation>

export function sourceKind(quote: Quote): Kind {
  const kind = quote.ref.kind
  if (kind === 'paper' || kind === 'github' || kind === 'artifact') return kind
  throw new Error('Unknown source kind')
}

export function locator({ ref }: Pick<Quote, 'ref'>) {
  return [ref.scopeId, ref.sourceId, ref.revision, ref.unitId, `[${ref.start}, ${ref.end})`].join(' · ')
}

// An inconclusive review also sets disputed. Only describe a contrary citation
// if it can be traced to this report's evidence.
export function disputeLabel(item: Candidate, sources: ReadonlyMap<string, unknown>) {
  return item.links.some(link => link.relation === 'contradicts' && sources.has(link.ref.digest))
    ? 'research.brainstorm.counterCited' : 'research.brainstorm.disputed'
}

// Both display and export must stay on the numerical schema even when a
// malformed local result arrives alongside otherwise valid report text.
export function readTrial(report: Report) {
  if (report.evidence?.length !== 1 || report.evidence[0]?.ref?.kind !== 'artifact') return undefined
  const parsed = localTrialResultSchema.safeParse(report.localTrial)
  return parsed.success ? parsed.data : undefined
}

function formatTrial(report: Report, t: Translate) {
  const trial = readTrial(report)
  if (!trial) throw new Error('Invalid local trial')
  const { spec, sourceDigest, status, validRows, expectedRows, outsideRows, issues, rain, paired } = trial
  // spec is a strict discriminated union. Keep the other fields explicitly
  // allowlisted so new server metadata cannot silently change this download.
  const record: NonNullable<Report['localTrial']> = {
    spec, sourceDigest, status, validRows, expectedRows, outsideRows,
    issues: issues.map(({ code, line, count }) => ({ code, line, count })),
    rain: rain && { totalMm: rain.totalMm },
    paired: paired && {
      baselineMae: paired.baselineMae, candidateMae: paired.candidateMae, reduction: paired.reduction,
      leadHours: paired.leadHours, baselineRmse: paired.baselineRmse, candidateRmse: paired.candidateRmse,
    },
  }
  return [
    '# ' + t(`research.brainstorm.trialResult.method.${spec.method}`), '',
    t(`research.brainstorm.trialResult.status.${status}`), '',
    t(`research.brainstorm.trialResult.rule.${spec.method}`), '',
    '```json', JSON.stringify(record, null, 2), '```', '',
  ].join('\n')
}

// Content stays verbatim inside indented code blocks. Embedded Markdown links, HTML and images
// in primary sources or model suggestions must remain plain text in the downloaded record too.
export function formatRecord(view: RunView, t: Translate) {
  const report = view.report
  if (!report || view.status !== 'completed') throw new Error('Report unavailable')
  if (report.localTrial !== undefined) return formatTrial(report, t)
  const lines = ['# ' + t('research.brainstorm.title'), '', t('research.brainstorm.caution'), '']
  const sources = new Map(report.evidence.map(({ ref }, i) => [ref.digest, i + 1]))
  function block(value: string) {
    lines.push('', ...value.split(/\r\n?|\n/).map(line => '    ' + line), '')
  }
  function section(label: string, texts: string[]) {
    if (!texts.length) return
    lines.push('## ' + label)
    for (const text of texts) block(text)
  }
  function cite(links: Links) {
    for (const { ref, claimId, relation } of links) {
      const index = sources.get(ref.digest)
      if (!index) throw new Error('Missing reference')
      block(`[${index}] ${t(`research.brainstorm.relation.${relation}`)} · ${claimId}`)
    }
  }
  section(t('research.brainstorm.question'), [report.question])
  section(t('research.brainstorm.subquestions'), report.subquestions)
  section(t('research.brainstorm.queries'), report.queries)
  section(t('research.brainstorm.coverage'), [
    JSON.stringify({
      runId: view.runId, workflowRunId: view.workflowRunId, revision: view.revision,
      budget: view.budget, usage: view.usage, coverage: view.coverage, reasons: view.reasons,
    }, null, 2),
  ])
  lines.push('## ' + t('research.brainstorm.works'))
  for (const work of report.works) {
    block(work.text)
    for (const field of facts) {
      if (work[field].length) block(t(`research.brainstorm.facts.${field}`) + '\n' + work[field].join('\n'))
    }
    cite(work.links)
  }
  lines.push('## ' + t('research.brainstorm.conflicts'))
  if (report.conflicts.length) lines.push(t('research.brainstorm.conflictHint'))
  for (const conflict of report.conflicts) {
    block(conflict.claim)
    cite(conflict.links)
  }
  section(t('research.brainstorm.gaps'), report.gaps)
  section(t('research.brainstorm.combinations'), report.combinations)
  for (const [index, item] of report.candidates.entries()) {
    lines.push(`## ${t('research.brainstorm.candidates')} ${index + 1} · ${t(`research.brainstorm.decision.${item.decision}`)}`)
    if (item.edited) {
      block(t('research.brainstorm.edited') + '\n' + item.statement)
      lines.push(t('research.brainstorm.originalOnly'))
    }
    block(t('research.brainstorm.inference') + '\n' + item.original)
    if (item.disputed) lines.push(t(disputeLabel(item, sources)))
    cite(item.links)
    for (const field of fields) block(t(`research.brainstorm.candidate.${field}`) + '\n' + item[field])
    for (const field of rankings) block(t(`research.brainstorm.rank.${field}`) + '\n' + item.reasons[field])
    for (const field of steps) block(t(`research.brainstorm.plan.${field}`) + '\n' + item.plan[field])
    section(t('research.brainstorm.critiques'), item.critiques)
  }
  lines.push('## ' + t('research.brainstorm.evidence'))
  for (const [i, item] of report.evidence.entries()) {
    block(`[${i + 1}] ${t(`research.brainstorm.origin.${sourceKind(item)}`)} · ${item.title}\n${item.upstream}\n${JSON.stringify(item.ref)}\n${item.quote}`)
  }
  return lines.join('\n')
}
