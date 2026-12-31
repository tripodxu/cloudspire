import type { reviewCounts } from '../../shared/researchReview.js'

// Fixed CLI wire text shared with the isolated study gateway. Keep this
// module free of runtime imports, user input, tool data and configuration.
export const studyRestart = 'Restart from confirmed receipts. The last response reached its limit without a visible answer or action. ' +
  'Do one small verifiable step immediately. Keep the existing objective. Never resume hidden reasoning or repeat an unconfirmed action.'
export const studyHandoff = 'Give a short progress report in the user’s language. Include a checked observation and its source, or the specific evidence gap. ' +
  'Separate what was read, saved, run and reviewed. Name one next check. Skip the interrupted reasoning and any unverified claim.'
export const missingReviewNote = 'The latest review failed or is missing. Do not rely on earlier verdicts or repair tickets.'
export const partialReviewNote = 'Review is partial. Say which findings are unresolved and why.'
export const reportRecovery = 'Output limit reached before the report. Start with the shortest complete answer in the user’s language. ' +
  'Use the latest review. Give the main finding or evidence gap first, then a brief supporting observation and its source. ' +
  'Preserve requested units and source locations. Mark unresolved points. Omit process narration and do not resume interrupted reasoning.'

export const lastReviewNote = 'This is the last opportunity to review. Stop expanding the analysis. Review all objectives now, using inconclusive or blocked with limitations when independent evidence is missing.'
export const pointRowsNote = 'Cite points by UTC and column. A point’s row is a one-based data row including missing records, excluding the header. Omit indices if unsure.'

export function empiricalNote(counts: NonNullable<ReturnType<typeof reviewCounts>>) {
  const { blocked, inconclusive, methods } = counts
  const scope = 'Evidence check. ' + blocked + ' blocked, ' + inconclusive + ' inconclusive. '
  if (!methods) return scope + 'The review has no linked evidence. Lead with that gap. ' +
    'Separate inaccessible, absent and unsuitable inputs. Identify what was actually inspected, the minimum input and the first discriminating check. ' +
    'Resolve feasible definition and unit checks within scope. Do not claim a verified result or treat missing evidence as a refutation.'
  return scope + 'Linked checks: ' + methods.calculations + ' calculation(s), ' + methods.programs +
    ' program output(s), ' + methods.observations + ' point(s), ' + (methods.papers + methods.excerpts) +
    ' passage(s). Counts are links, not independent samples. Separate prior results, this run and tests on the same input. ' +
    'Respect the actual units, response scale, masks and holdout scheme. ' +
    (blocked + inconclusive ? 'State unresolved conclusions up front. A null or uncertain result alone cannot exclude a mechanism.' :
      'Distinguish measured associations from causal interpretations.')
}

export function feasibilityNote(sources: readonly string[]) {
  return 'Research feasibility check. The user requested analysis but no test has been attempted. ' +
    'Already read numeric table receipt IDs: ' + sources.join(', ') + '. ' +
    'Check the objective, units, windows, missingness and coverage. If appropriate, make one small ResearchStudy analyze or series call on a listed source now. ' +
    'Otherwise answer with the specific mismatch, what remains untested and the smallest missing input. ' +
    'Do not force a comparison, invent data, access other sources or repeat the plan.'
}

export const partialReportTitles = {
  'ja': '研究の部分報告',
  'ko': '부분 연구 보고서',
  'zh-TW': '科研部分報告',
  'zh-CN': '科研部分报告',
  'en': 'Partial research report',
} as const
