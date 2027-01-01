// Shared by pre-launch reservations and post-run review. Keep this module
// independent of the evidence schemas, which themselves load the query loop.
export const maxTrials = 8
export const maxRepairs = 2

// The native launcher returns plain errors. Only a complete, known error
// from a failed shell call can be projected as a localized plan notice.
const reasons = {
  trace: 'Use read-only inventory, built-in calculations, or one traceable command with an absolute script path. ' +
    'Generated code needs a complete Read and an isolated runner. Do not substitute inline code.',
  history: 'Recover complete planning and execution records before running more programs.',
  review: 'Use the remaining requests to review existing evidence and answer.',
  pending: 'The program and input are already in flight. Use TaskOutput for the existing job.',
  repairs: 'Two repairs already failed on this input. Record the blocker or test a different case.',
  limit: 'The study run limit has been reached. Review the existing tests.',
  read: 'Read the entire revised program before executing it.',
  isolation: 'Generated programs need an isolated runner. Use built-in calculations or report the missing runner.',
} as const

export type LaunchPause = keyof typeof reasons

export function launchPauseMessage(reason: LaunchPause) {
  return 'Study execution paused. ' + reasons[reason]
}

const messages = new Map((Object.keys(reasons) as LaunchPause[]).map(reason => [launchPauseMessage(reason), reason]))

export function launchPauseReason(content: unknown) {
  return typeof content === 'string' ? messages.get(content) : undefined
}
