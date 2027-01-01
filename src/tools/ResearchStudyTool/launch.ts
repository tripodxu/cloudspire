import { launchPauseMessage } from '../../shared/researchLaunch.js'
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

// A plan and shell call may arrive in one streaming response. ResearchStudy
// runs serially. Once its analysis plan is dispatched, wait for the actual
// receipt before starting programs. Other conversations stay unchanged.
export function openingLaunchGate() {
  let planning = false
  return async (tool: string, input: unknown) => {
    if (!input || typeof input !== 'object') return
    if (tool === 'ResearchStudy' && 'action' in input && input.action === 'plan' &&
        'purpose' in input && input.purpose === 'analysis') planning = true
    if (planning && (tool === 'Bash' || tool === 'PowerShell') && 'command' in input &&
        !(await inspection(tool, input.command))) return launchPauseMessage('history')
  }
}

// Scope to the current native study. This gate only *narrows* the normal
// tool permissions after hooks and permission edits. It cannot grant a run.
export function studyLaunchGate(rows: Parameters<typeof collectStudyReceipts>[0], remaining: number) {
  const history = collectStudyReceipts(rows)
  const plan = history.checkpoints.find(verifiedStudyPlan)
  if (!plan || (plan.input as { purpose?: string }).purpose !== 'analysis') return
  const runs = attempts(history.receipts, plan.index)
  const limit = (plan.result as { objectives: string[] }).objectives.length * maxTrials
  const reserved = new Set<string>()
  let mutated = false
  return async (tool: string, input: unknown) => {
    // This response's results are not in history yet. A permission edit
    // can even retarget a write. Rebuild from fresh receipts next turn.
    if (tool === 'Write' || tool === 'Edit' || tool === 'NotebookEdit') {
      mutated = true
      return
    }
    if (tool !== 'Bash' && tool !== 'PowerShell') return
    if (!input || typeof input !== 'object' || !('command' in input)) return
    const program = invokedProgram(tool, input.command)
    if (!program) {
      if (await inspection(tool, input.command)) return
      return launchPauseMessage('trace')
    }
    if (mutated) return launchPauseMessage('read')
    if (history.truncated || !history.available) return launchPauseMessage('history')
    if (remaining < 3) return launchPauseMessage('review')
    const key = dependencyKey(program.script)
    const files = program.files.map(dependencyKey).sort()
    const branch = JSON.stringify([key, files])
    const prior = runs.filter(run => run.programKey === key &&
      JSON.stringify([...(run.argumentFiles ?? [])].sort()) === JSON.stringify(files))
    if (reserved.has(branch) || prior.some(run => run.state === 'pending')) {
      return launchPauseMessage('pending')
    }
    if (prior.length > maxRepairs && prior.slice(-maxRepairs - 1).every(run => run.state === 'failed')) {
      return launchPauseMessage('repairs')
    }
    if (runs.length + reserved.size >= limit) return launchPauseMessage('limit')
    const written = history.receipts.findLast(row => row.kind === 'write' && row.state !== 'failed' &&
      (row.fileKey === key || row.revisionKey === key))
    if (written) {
      const read = history.receipts.findLast(row => row.fileKey === key && row.kind === 'read')
      if (!read?.complete || read.state !== 'ok' || read.started <= written.index) {
        return launchPauseMessage('read')
      }
      const isolated = tool === 'Bash' && (require('../BashTool/shouldUseSandbox.js') as
        typeof import('../BashTool/shouldUseSandbox.js')).shouldUseSandbox(input as { command: string })
      if (!isolated) return launchPauseMessage('isolation')
    }
    // Reserve synchronously, so two tools from one response cannot race.
    reserved.add(branch)
  }
}
