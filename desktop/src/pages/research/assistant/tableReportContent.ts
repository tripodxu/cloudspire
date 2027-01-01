import type { useTranslation } from '@/i18n'
import type { LocalTable } from './trials'

type Translate = ReturnType<typeof useTranslation>
type Pair = NonNullable<LocalTable['pair']>
type Triple = NonNullable<LocalTable['triple']>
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

function metricFinding(triple: Triple, metric: Triple['metrics'][number], t: Translate) {
  const { review, statistics } = triple
  if (metric === 'bias') return {
    metric, question: t('research.assistant.reportBiasQuestion'),
    direction: t('research.assistant.tripleBias', {
      baseline: numberLabel(statistics.baseline?.biasCompareMinusColumn),
      candidate: numberLabel(statistics.paired?.biasCompareMinusColumn),
    }),
  }
  // RMSE is monotone in MSE. MAE has its own exact direction and deletions,
  // including when the baseline has zero error. Never rank rounded values.
  const absolute = metric === 'MAE'
  const sign = absolute ? review.absolute!.direction : review.skillSign
  const removed = absolute ? review.absolute!.leaveOneOut : review.leaveOneOut
  const prefix = triple.metrics.length > 1 ? metric + ' · ' : ''
  const question = metric === 'MSE' ? t('research.assistant.reportTripleQuestion')
    : t('research.assistant.reportMetricQuestion', { metric })
  const claim = metric === 'MSE' ? t('research.assistant.reportTripleClaim')
    : t('research.assistant.reportMetricClaim', { metric })
  // With a perfect baseline the skill ratio is undefined. The raw error
  // still ties at zero or favors the baseline if any candidate row missed.
  const rank = sign === 'undefined' ? (review.worsened ? 'negative' : 'zero') : sign
  const direction = metric === 'MSE' ? t(rank === 'positive' ? 'research.assistant.triplePositive'
      : rank === 'negative' ? 'research.assistant.tripleNegative' : 'research.assistant.tripleEqual')
    : t(rank === 'positive' ? 'research.assistant.tripleMetricPositive' : rank === 'negative'
      ? 'research.assistant.tripleMetricNegative' : 'research.assistant.tripleMetricEqual', { metric })
  const score = absolute ? '' : statistics.mseSkill == null ? ' ' + t('research.assistant.triplePerfect')
    : ' · ' + t('research.assistant.tripleSkill') + ' ' + numberLabel(statistics.mseSkill, 12)
  const finding = !removed ? t('research.assistant.tripleSingle')
    : sign !== 'positive' ? t('research.assistant.reportRejected')
    : t(removed.firstChangedRow ? 'research.assistant.reportTripleUnstable' : 'research.assistant.reportTripleStable')
  const change = removed?.firstChangedRow && prefix + t(absolute
    ? 'research.assistant.tripleMaeChanged' : 'research.assistant.tripleChanged', { row: removed.firstChangedRow })
  const deletion = !removed ? t('research.assistant.tripleSingle')
    : absolute ? t('research.assistant.tripleMaeDeletion', {
      positive: removed.positive, negative: removed.negative, zero: removed.zero,
    }) : t('research.assistant.tripleDeletion', {
      positive: removed.positive, negative: removed.negative, zero: removed.zero, unavailable: review.leaveOneOut!.undefinedCount,
    })
  return { metric, question, claim, direction: direction + score, finding: prefix + finding, change, deletion: prefix + deletion }
}

function groupFindings(triple: Triple, t: Translate) {
  const review = triple.groups
  if (!review) return
  if (review.status === 'blocked') return {
    status: 'blocked' as const,
    note: t(review.reason === 'labels' ? 'research.review.groupLabels'
      : review.reason === 'budget' ? 'research.review.groupBudget' : 'research.review.groupRange'),
  }
  const { interval, valid, listed } = review
  const kind = t(review.kind === 'station' ? 'research.review.groupStation'
    : review.kind === 'region' ? 'research.review.groupRegion'
    : review.kind === 'event' ? 'research.review.groupEvent' : 'research.review.groupBlock')
  const title = t('research.review.groupHeader', { kind, valid, listed })
  const basis = t('research.review.groupBasis')
  const note = interval.status === 'paired' ? t('research.review.groupBoot', { draws: interval.draws })
    : t(interval.status === 'spatial' ? 'research.review.groupSpatial'
      : interval.status === 'few' ? 'research.review.groupFew' : 'research.review.groupTiming')
  const keys: ('mae' | 'mse')[] = []
  if (triple.metrics.includes('MAE')) keys.push('mae')
  if (triple.metrics.some(item => item === 'MSE' || item === 'RMSE')) keys.push('mse')
  const columns = [t('research.review.groupRow'), t('research.review.groupCount'),
    t('research.assistant.tripleBaseline'), t('research.assistant.tripleCandidate'), t('research.review.groupRest')]
  const tables = keys.map(key => {
    const metric = key.toUpperCase()
    const { change, delta } = review[key]
    const summary = valid > 1 ? t('research.review.groupSummary', {
      metric, delta: numberLabel(delta), changed: change, checks: valid,
    }) : metric
    const range = interval.status === 'paired' ? ' [' + interval[key].map(value => numberLabel(value)).join(', ') + ']' : ''
    const rows = review.groups.map(group => {
      const result = group[key]
      return [String(group.row), group.usable + '/' + group.total, numberLabel(result?.baseline),
        numberLabel(result?.estimate), numberLabel(result?.without)]
    })
    return { metric, summary: summary + range, rows }
  })
  const scale = keys.includes('mse') ? t('research.review.groupMse') : undefined
  return { status: 'reviewed' as const, title, basis, scale, note, columns, tables }
}

function groupReport(grouped: ReturnType<typeof groupFindings>) {
  if (!grouped || grouped.status === 'blocked') return grouped?.note
  const lines = [grouped.title, grouped.basis, grouped.scale, grouped.note]
  for (const { summary, rows } of grouped.tables) {
    lines.push(summary, [grouped.columns, ...rows].map(row => '    ' + row.join(' · ')).join('\n'))
  }
  return lines.filter(Boolean).join('\n\n')
}

export function tripleFindings(triple: Triple, t: Translate) {
  const { review, statistics, metrics } = triple
  const scope = t('research.assistant.tripleSample', {
    valid: review.pairedRows, rows: statistics.rows, excluded: review.excludedRows,
    missing: statistics.missing, rejected: statistics.qualityRejected ?? 0,
  })
  const results = metrics.map(metric => metricFinding(triple, metric, t))
  const wins = metrics.some(metric => metric !== 'bias') && t('research.assistant.tripleWins', {
    improved: review.improved, tied: review.tied, worsened: review.worsened,
  })
  const limits = t(!wins ? 'research.assistant.tableCaution' : metrics.some(metric => metric === 'MSE' || metric === 'RMSE')
    ? 'research.assistant.tripleLimit' : 'research.assistant.tripleMaeLimit')
  return { scope, results, wins, limits, grouped: groupFindings(triple, t) }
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
    const { scope, results, wins, limits, grouped } = tripleFindings(triple, t)
    const question = results.map(row => row.question).join(' ')
    const claim = results.map(row => row.claim).filter(Boolean).join(' ')
    const groupCheck = grouped?.status === 'reviewed'
      ? grouped.tables.map(entry => entry.summary).join(' ') : grouped?.note
    const finding = [...results.map(row => row.finding), groupCheck].filter(Boolean).join(' ')
    const inputs = inputBlock(table, version, t,
      t('research.assistant.tripleBaseline') + ' · ' + metricLine(table, triple.reference, baseline, t),
      t('research.assistant.tripleCandidate') + ' · ' + metricLine(table, triple.reference, paired, t))
    const markdown = [
      '# ' + title, question, claim, scope, inputs,
      ...results.flatMap(row => [row.direction, row.finding, row.change, triple.review.pairedRows > 1 && row.deletion]),
      wins, limits, groupReport(grouped),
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
