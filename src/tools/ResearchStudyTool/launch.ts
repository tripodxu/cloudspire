import type { Message } from '../../types/message.js'
import { maxRepairs, maxTrials } from './experiments.js'
import { invokedProgram } from './programPath.js'
import { verifiedStudyPlan } from './publications.js'
import { collectStudyReceipts, dependencyKey, type StudyReceipt } from './receipts.js'

// Count physical starts, not registrations or TaskOutput polls. Keep the
// final state of the *same* job. An unpaired poll cannot free a pending job.
function attempts(receipts: StudyReceipt[], after: number) {
  const jobs = new Map<symbol, StudyReceipt>()
  const runs: StudyReceipt[] = []
  for (const row of receipts) {
    if (!row.program || row.kind !== 'command' || row.started <= after) continue
    if (row.tool === 'TaskOutput') {
      const job = row.launchKey && jobs.get(row.launchKey)
      if (job && job.state === 'pending' && (row.state === 'failed' || (row.state === 'ok' && row.programOutput))) {
        job.state = row.state
      }
    } else {
      const attempt = { ...row }
      if (row.launchKey) jobs.set(row.launchKey, attempt)
      runs.push(attempt)
    }
  }
  return runs
}

// Scope to the current native study. This gate only *narrows* the normal
// tool permissions after hooks and permission edits. It cannot grant a run.
export function studyLaunchGate(rows: Message[], remaining: number) {
  const history = collectStudyReceipts(rows)
  const plan = history.checkpoints.find(verifiedStudyPlan)
  if (!plan || (plan.input as { purpose?: string }).purpose !== 'analysis') return
  const runs = attempts(history.receipts, plan.index)
  const limit = (plan.result as { objectives: string[] }).objectives.length * maxTrials
  const reserved = new Set<string>()
  const unmatched = 'Study execution paused. '
  return (tool: string, input: unknown) => {
    if (!input || typeof input !== 'object' || !('command' in input)) return
    const program = invokedProgram(tool, input.command)
    if (!program) return
    if (history.truncated || !history.available) return unmatched + 'Recover complete planning and execution records before running more programs.'
    if (remaining < 3) return unmatched + 'Use the remaining requests to review existing evidence and answer.'
    const key = dependencyKey(program.script)
    const files = program.files.map(dependencyKey).sort()
    const branch = JSON.stringify([key, files])
    const prior = runs.filter(run => run.programKey === key &&
      JSON.stringify([...(run.argumentFiles ?? [])].sort()) === JSON.stringify(files))
    if (reserved.has(branch) || prior.some(run => run.state === 'pending')) {
      return unmatched + 'The program and input are already in flight. Use TaskOutput for the existing job.'
    }
    if (prior.length > maxRepairs && prior.slice(-maxRepairs - 1).every(run => run.state === 'failed')) {
      return unmatched + 'Two repairs already failed on this input. Record the blocker or test a different case.'
    }
    if (runs.length + reserved.size >= limit) return unmatched + 'The study run limit has been reached. Review the existing tests.'
    const written = history.receipts.findLast(row => row.kind === 'write' && row.state !== 'failed' &&
      (row.fileKey === key || row.revisionKey === key))
    if (written) {
      const read = history.receipts.findLast(row => row.fileKey === key && row.kind === 'read')
      if (!read?.complete || read.state !== 'ok' || read.started <= written.index) {
        return unmatched + 'Read the entire revised program before executing it.'
      }
      const isolated = tool === 'Bash' && (require('../BashTool/shouldUseSandbox.js') as
        typeof import('../BashTool/shouldUseSandbox.js')).shouldUseSandbox(input as { command: string })
      if (!isolated) return unmatched + 'Generated programs need an isolated runner. Use built-in calculations or report the missing runner.'
    }
    // Reserve synchronously, so two tools from one response cannot race.
    reserved.add(branch)
  }
}
