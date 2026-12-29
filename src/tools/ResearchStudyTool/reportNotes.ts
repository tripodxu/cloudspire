// Fixed CLI wire text shared with the isolated study gateway. Keep this
// module free of runtime imports, user input, tool data and configuration.
export const missingReviewNote = 'The latest review failed or is missing. Do not rely on earlier verdicts or repair tickets.'
export const partialReviewNote = 'Review is partial. Say which findings are unresolved and why.'
export const reportRecovery = 'Output limit reached before the report. Start with the shortest complete answer in the user’s language. ' +
  'Use the latest review. Give the main finding or evidence gap first, then a brief supporting observation and its source. ' +
  'Preserve requested units and source locations. Mark unresolved points. Omit process narration and do not resume interrupted reasoning.'
