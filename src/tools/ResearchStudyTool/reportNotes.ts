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

export const partialReportTitles = {
  'ja': '研究の部分報告',
  'ko': '부분 연구 보고서',
  'zh-TW': '科研部分報告',
  'zh-CN': '科研部分报告',
  'en': 'Partial research report',
} as const
