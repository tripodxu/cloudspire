import type { useTranslation } from '@/i18n'
import type { LocalTable } from './trials'

type Translate = ReturnType<typeof useTranslation>
type Pair = NonNullable<LocalTable['pair']>
type Metrics = NonNullable<Pair['statistics']['paired']>

export function numberLabel(value?: number | null, digits = 6) {
  if (value == null) return '—'
  return String(Number.isSafeInteger(value) ? value : Number(value.toPrecision(digits)))
}

export const checks = {
  positive: 'research.assistant.pairPositive',
  negative: 'research.assistant.pairNegative',
  sensitive: 'research.assistant.pairSensitive',
  zero: 'research.assistant.pairZero',
} as const

// Neither the question nor an input row belongs in the export. A column
// containing a path or control characters can still be identified by position.
function label(table: LocalTable, name: string) {
  return /[\\\p{C}\p{Zl}\p{Zp}]|(?:^|[\s:(])\//u.test(name)
    ? '#' + (table.columns.findIndex(column => column.name === name) + 1) : name
}

export function tripleFindings(triple: NonNullable<LocalTable['triple']>, t: Translate) {
  const { review, statistics } = triple
  const { leaveOneOut, skillSign } = review
  const scope = t('research.assistant.tripleSample', {
    valid: review.pairedRows, rows: statistics.rows, excluded: review.excludedRows,
    missing: statistics.missing, rejected: statistics.qualityRejected ?? 0,
  })
  const direction = skillSign === 'positive' ? t('research.assistant.triplePositive')
    : skillSign === 'negative' ? t('research.assistant.tripleNegative')
    : skillSign === 'zero' ? t('research.assistant.tripleEqual') : t('research.assistant.triplePerfect')
  const score = statistics.mseSkill == null ? '' : ' · ' + t('research.assistant.tripleSkill') + ' ' + numberLabel(statistics.mseSkill, 12)
  const change = leaveOneOut?.firstChangedRow && t('research.assistant.tripleChanged', { row: leaveOneOut.firstChangedRow })
  const wins = t('research.assistant.tripleWins', { improved: review.improved, tied: review.tied, worsened: review.worsened })
  const deletion = leaveOneOut ? t('research.assistant.tripleDeletion', {
    positive: leaveOneOut.positive, negative: leaveOneOut.negative, zero: leaveOneOut.zero, unavailable: leaveOneOut.undefinedCount,
  }) : t('research.assistant.tripleSingle')
  const limits = t('research.assistant.tripleLimit')
  return { scope, direction: direction + score, change, wins, deletion, limits }
}

function metricLine(table: LocalTable, reference: string, values: Metrics, t: Translate) {
  return [
    label(table, values.compare) + ' − ' + label(table, reference),
    t('research.assistant.tableBias') + ' ' + numberLabel(values.biasCompareMinusColumn),
    'MAE ' + numberLabel(values.mae), 'RMSE ' + numberLabel(values.rmse),
  ].join(' · ')
}

// Keep all untrusted labels and user-selected codes inside a literal code
// block. No user prompt, full path or cell value belongs in this report.
function inputBlock(table: LocalTable, version: string, t: Translate, ...metrics: string[]) {
  const { quality, missingValues } = table
  return [
    table.name, t('research.assistant.reportVersion') + ' · SHA-256 ' + version,
    missingValues?.length && t('research.assistant.tableFill', { values: missingValues.join(', ') }),
    quality && [label(table, quality.column), t('research.assistant.tableQuality'), JSON.stringify(quality.allow)].join(' · '),
    ...metrics,
  ].filter(Boolean).join('\n').replace(/^/gm, '    ')
}

export function tableReportContent(table: LocalTable, version: string, t: Translate) {
  if (table.issue || table.calendar || table.change || table.point) return
  const { pair, triple } = table
  const title = t('research.assistant.reportTitle')
  if (triple) {
    const { paired, baseline } = triple.statistics
    if (!triple.review.verified || !paired || !baseline) return
    const question = t('research.assistant.reportTripleQuestion')
    const claim = t('research.assistant.reportTripleClaim')
    const { scope, direction, change, wins, deletion, limits } = tripleFindings(triple, t)
    const inputs = inputBlock(table, version, t,
      t('research.assistant.tripleBaseline') + ' · ' + metricLine(table, triple.reference, baseline, t),
      t('research.assistant.tripleCandidate') + ' · ' + metricLine(table, triple.reference, paired, t))
    const { leaveOneOut, skillSign } = triple.review
    const finding = !leaveOneOut ? t('research.assistant.tripleSingle')
      : skillSign !== 'positive' ? t('research.assistant.reportRejected')
      : t(leaveOneOut.firstChangedRow ? 'research.assistant.reportTripleUnstable' : 'research.assistant.reportTripleStable')
    const markdown = [
      '# ' + title, question, claim, scope, inputs, direction, finding, change, wins, leaveOneOut && deletion, limits,
    ].filter(Boolean).join('\n\n') + '\n'
    return { title, question, claim, finding, markdown }
  }
  const review = pair?.review
  const values = pair?.statistics.paired
  if (!pair || !review?.verified || !values) return
  const { valid, rows, missing, qualityRejected = 0 } = pair.statistics
  const { excludedRows, signRobustness, firstHalf, secondHalf } = review
  if (!valid || valid !== review.pairedRows || valid + excludedRows !== rows ||
      missing + qualityRejected !== excludedRows || (valid > 1 && !signRobustness)) return
  const question = t('research.assistant.reportQuestion')
  const claim = t('research.assistant.proposalTitle') + ' · ' + t('research.assistant.proposalClaim')
  const criterion = t('research.assistant.proposalCheck')
  const scope = [t('research.assistant.tablePairs', { valid, rows }),
    t('research.assistant.reportCounts', { excluded: excludedRows, missing, rejected: qualityRejected })].join(' · ')
  const metrics = metricLine(table, pair.reference, values, t)
  // If a deletion can reverse a nonzero mean, removing the largest error
  // in its direction must do so. Use the source ordinal, never the raw row.
  const bias = values.biasCompareMinusColumn
  const counterexample = signRobustness === 'sensitive' && bias !== 0
    ? t('research.assistant.reportCounterexample', { row: pair.statistics.differences[bias > 0 ? 'maximum' : 'minimum'].row })
    : undefined
  const finding = !signRobustness ? t('research.assistant.reportInconclusive')
    : [t(signRobustness === 'positive' || signRobustness === 'negative'
      ? 'research.assistant.reportSupported' : 'research.assistant.reportRejected'), t(checks[signRobustness]), counterexample].filter(Boolean).join(' ')
  const halves = firstHalf && secondHalf
    ? [firstHalf, secondHalf].map((half, i) => t(i ? 'research.assistant.pairLast' : 'research.assistant.pairFirst', {
      count: half.count, bias: numberLabel(half.bias), mae: numberLabel(half.mae),
    })) : []
  const limits = t(halves.length ? 'research.assistant.pairLimit' : 'research.assistant.reportLimit')
  const inputs = inputBlock(table, version, t, metrics)
  const check = t('research.assistant.pairCheck', { excluded: excludedRows })
  const markdown = [
    '# ' + title, question, claim, criterion, scope, inputs, finding, check, ...halves, limits, t('research.assistant.tableCaution'),
  ].join('\n\n') + '\n'
  return { title, question, claim, finding, markdown, pair: { criterion, scope, metrics, limits, check, halves } }
}
