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

// A launch that cannot be matched to one absolute script cannot be checked
// against the last Read, charged, or reconciled with an existing job. Keep
// the existing shell inventory rules, without authorizing any new command.
async function inspection(tool: string, command: unknown) {
  if (typeof command !== 'string') return false
  if (tool === 'Bash') {
    const shell = require('../BashTool/readOnlyValidation.js') as typeof import('../BashTool/readOnlyValidation.js')
    return shell.recordedCommandIsReadOnly(command)
  }
  if (tool === 'PowerShell') {
    const shell = require('../PowerShellTool/readOnlyValidation.js') as typeof import('../PowerShellTool/readOnlyValidation.js')
    if (shell.hasSyncSecurityConcerns(command)) return false
    const { parsePowerShellCommand } = await import('../../utils/powershell/parser.js')
    // A property projection on one argument-free cmdlet only narrows its
    // output. No selectors, calls, interpolation or second statement.
    const property = /^\(\s*([a-z]+-[a-z][a-z0-9-]*)\s*\)(?:\.[a-z_]\w*){1,3}$/iu.exec(command.trim())
    const query = property?.[1] ?? command
    return shell.isReadOnlyCommand(query, await parsePowerShellCommand(query))
  }
  return false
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
  return async (tool: string, input: unknown) => {
    if (!input || typeof input !== 'object' || !('command' in input)) return
    const program = invokedProgram(tool, input.command)
    if (!program) {
      if (await inspection(tool, input.command)) return
      return unmatched + 'Use read-only inventory, built-in calculations, or one traceable command with an absolute script path. ' +
        'Generated code needs a complete Read and an isolated runner. Do not substitute inline code.'
    }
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
