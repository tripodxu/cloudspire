import { createHash } from 'node:crypto'
import type { Tool, Tools } from '../../Tool.js'
import { fingerprint } from '../../services/research/context/history.js'
import { type collectStudyReceipts, scriptName, type StudyReceipt, verifiedReadBack } from './receipts.js'
import type { StudySources } from './sources.js'

type History = ReturnType<typeof collectStudyReceipts>
type FileStep = { message: string, blocked?: boolean }
type Page = {
  name?: string, kind?: string, sha256?: string, readAs?: string, saved?: boolean,
  offset?: number, next?: number | null, outputText?: string, executed?: boolean, parts?: number,
  canRevise?: boolean,
}
type Pending = {
  writer: string, readAs: string, hash: string, index: number,
  offset: number, digest: ReturnType<typeof createHash>,
}

// A connector can acknowledge output in multiple pages. Use that only to
// schedule another read, never as scientific evidence or proof of execution.
function page(row: StudyReceipt): Page | undefined {
  if (row.state !== 'ok' || row.kind !== 'other' || !row.tool.startsWith('mcp__')) return
  try {
    const value = JSON.parse(row.text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* unrelated connector result */ }
}

function readBack(pending: Pending, row: StudyReceipt, data: Page) {
  if (row.tool !== pending.writer.slice(0, -5) + 'read' || row.started <= pending.index ||
      data.kind !== 'output' || data.name !== pending.readAs || data.sha256 !== pending.hash ||
      data.executed !== false || typeof data.outputText !== 'string' || !data.outputText) return false
  if (data.offset === 0) {
    pending.offset = 0
    pending.digest = createHash('sha256')
  }
  if (data.offset !== pending.offset) return false
  const end = data.offset + data.outputText.length
  if (data.next !== null && data.next !== end) return false
  pending.digest.update(data.outputText)
  pending.index = row.index
  pending.offset = end
  return data.next === null && pending.digest.copy().digest('hex') === pending.hash
}

// Failed reads have no output page. Match the requested name and cursor
// against the receipt digest without retaining or echoing the arguments.
function failedRead(row: StudyReceipt, pending: Pending) {
  if (row.tool !== pending.writer.slice(0, -5) + 'read' || row.started <= pending.index) return false
  const { readAs: name, offset } = pending
  const matches = (input: object) => row.requestDigest === fingerprint([row.tool, input])
  return matches({ name }) || matches({ name, offset }) || matches({ offset, name }) ||
    (offset !== 0 && (matches({ name, offset: 0 }) || matches({ offset: 0, name })))
}

function artifactStatus(history: History, plan: number, writers: Set<string>) {
  const native = new Map<string, { write: StudyReceipt, checkedAt?: number, state: 'read' | 'checked' | 'mismatch' }>()
  const pending = new Map<string, Pending>()
  const drafts = new Map<string, number>()
  // Count distinct completed targets only to pace suggestions. A file
  // count cannot establish objective coverage, execution or quality.
  const targets = new Set<string>()
  for (const row of history.receipts) {
    if (row.started <= plan) continue
    if (row.kind === 'write' && row.artifact) {
      if (row.state !== 'ok') return 'failed'
      native.set(row.artifact, { write: row, state: 'read' })
      targets.add(row.artifact)
    } else if (row.kind === 'read' && row.artifact) {
      const entry = native.get(row.artifact)
      if (!entry || row.started <= entry.write.index) continue
      if (row.state === 'failed') return 'failed'
      if (row.versionChanged) {
        entry.state = 'mismatch'
        entry.checkedAt = undefined
      }
      if (row.complete && row.state === 'ok') {
        entry.state = verifiedReadBack(entry.write, row) ? 'checked' : 'mismatch'
        if (entry.state === 'checked') entry.checkedAt ??= row.index
        else entry.checkedAt = undefined
      }
    } else if (writers.has(row.tool)) {
      if (row.state !== 'ok') return 'failed'
      const output = page(row)
      // Draft acknowledgments omit the target. Each new first part adds a
      // possible file. A save can account for at most one on this connector.
      const count = drafts.get(row.tool) ?? 0
      if (output?.kind === 'draft' && output.saved === false) {
        const continuation = typeof output.parts === 'number' && output.parts > 1
        drafts.set(row.tool, continuation ? Math.max(1, count) : count + 1)
        continue
      }
      if (output?.kind !== 'output' || output.executed !== false || typeof output.readAs !== 'string' ||
          !output.readAs || typeof output.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(output.sha256)) continue
      pending.set(JSON.stringify([row.tool, output.readAs]), {
        writer: row.tool, readAs: output.readAs, hash: output.sha256, index: row.index,
        offset: 0, digest: createHash('sha256'),
      })
      if (count > 1) drafts.set(row.tool, count - 1)
      else drafts.delete(row.tool)
      targets.add(JSON.stringify([row.tool, output.readAs]))
    } else if (pending.size && row.tool.endsWith('__read')) {
      if (row.state === 'failed' && [...pending.values()].some(output => failedRead(row, output))) return 'failed'
      const data = page(row)
      if (!data) continue
      const key = JSON.stringify([row.tool.slice(0, -4) + 'write', data.name])
      const output = pending.get(key)
      if (output && readBack(output, row, data)) pending.delete(key)
    }
  }
  const files = [...native.values()]
  if (files.some(file => file.state === 'mismatch')) return 'mismatch'
  if (pending.size || files.some(file => file.state === 'read')) return 'read'
  const { currentDrafts } = require('./sections.js') as typeof import('./sections.js')
  if (drafts.size || currentDrafts(history, plan).size) return 'draft'
  return { checked: targets.size, last: files.sort((a, b) => b.write.index - a.write.index)[0] }
}

const programCheck = 'Trace the first and last valid records through shapes, masks, time bounds and units to each output. ' +
  'Check neighbor indices, empty or constant subsets, and missing values before averaging. ' +
  'Hand-check a small case with known sign and scale. Compare saved outputs if available.'

// Suggest only the next step. An inspection has no execution authority.
// Keep a pending launch distinct from its completion and from polling
// an earlier launch. An early review cannot settle a pending or failed run.
function runStep(
  history: History, file: { write: StudyReceipt, checkedAt?: number }, names: Set<string>, remaining?: number,
): FileStep | undefined {
  if (!file.checkedAt) return
  let latest: StudyReceipt | undefined
  for (const row of history.receipts) {
    if (row.kind === 'command' && row.program === file.write.artifact && row.started > file.checkedAt &&
        (!latest || row.started >= latest.started)) latest = row
  }
  if (remaining === 1) {
    if (latest?.state === 'pending') return { message: 'Report the analysis as pending. Do not claim a result.' }
    if (latest && !latest.programOutput) return { message: 'Report that no verified execution result is available.' }
    return
  }
  if (!latest && ((remaining !== undefined && remaining < 3) || history.checkpoints.some(row =>
    row.started > file.write.index && (row.input as { action?: string }).action === 'review'))) return
  if (!latest) return {
    message: programCheck + ' ' +
      'Only if execution was requested and permitted, invoke the checked script directly with its absolute path and literal arguments. Never start a duplicate. For a code-only request or unavailable execution, review now and state what remains untested.',
  }
  if (latest.state === 'pending') return names.has('TaskOutput') ? {
    message: 'An analysis is still pending. Use TaskOutput for that launch if permitted. Do not start another run. Report unfinished work at the limit.',
  } : { blocked: true, message: 'The analysis is still pending. Do not start another run or claim a result.' }
  if (latest.state === 'failed') return {
    blocked: true,
    message: 'The command failed or was refused. Never repeat a denied command. For a fixable error, correct the cause, check the revised code and rerun only if permitted. Otherwise report the gap.',
  }
  if (!latest.programOutput) return {
    blocked: true,
    message: 'The reported output could not be linked to the checked program. Inspect the receipts and qualify the result. Do not assume the run succeeded.',
  }
}

const metricScope = 'source, variable, operation, unit, sample extent, time window, exclusions and valid count or denominator'
const metricLabels = 'Give each metric a unique label with its ' + metricScope + '.'
export const resultCheck = 'Trace each output label to its calculation. Check the ' + metricScope +
  '. Leave missing details unknown. A threshold pass alone gives no exact count. Do not infer a bound when bias direction is unknown. ' +
  'Report effect magnitude or attribution only when measured. Label competing explanations as hypotheses.'

export const programStep = 'Choose just one objective with known inputs. Make the smallest runnable program for one quantitative test and a check. ' +
  programCheck + ' ' + metricLabels + ' Aim for about 35 lines. Leave other tests for later turns.'

const shrinkProgram = 'Reduce scope again after the cutoff. Drop the broad design. Use one complete, runnable calculation on a single input, about 15 lines. Never continue a partial tool call. ' + metricLabels

type StudyTool = Pick<Tool, 'name' | 'inputJSONSchema'>

// A hint may mention draft parts only for the actual built-in writer pair
// or an unambiguous connector whose own schema offers a draft protocol.
// Neither case configures a writer or bypasses its regular permission checks.
function draftRoute(tools: readonly StudyTool[], writers: Set<string>) {
  if (tools.some(t => t.name === 'Write')) {
    if (!tools.some(t => t.name === 'Read')) return
    const { nativeWriter, nativeStudyTool } = require('../../query/studyWriter.js') as typeof import('../../query/studyWriter.js')
    if (nativeWriter(tools as Tools) && nativeStudyTool(tools as Tools)) return { stage: 'ResearchStudy stage', edits: true, reader: 'Read' }
    return
  }
  if (writers.size !== 1) return
  const pair = tools.filter(t => writers.has(t.name))
  if (pair.length !== 1) return
  const rows = tools.filter(t => t.name === pair[0]!.name.slice(0, -5) + 'read')
  const fields = pair[0]!.inputJSONSchema?.properties
  if (rows.length === 1 && fields && ['name', 'text', 'stage', 'after', 'commit'].every(field =>
    Object.hasOwn(fields, field))) return {
      stage: 'the selected writer’s own stage option',
      reader: rows[0]!.name,
      edits: Object.hasOwn(fields, 'source') && Object.hasOwn(fields, 'edits'),
    }
}

function revisionInput(reader: string, history: History, sources?: StudySources) {
  if (reader === 'Read') {
    if (sources && [...sources.values()].some(row => row.tool === reader && row.scriptFile && row.fileKey &&
        row.complete && row.state === 'ok' && !row.generated && !row.superseded)) {
      return 'ResearchStudy action:stage, a new absolute file_path, source set to the complete Read id and edits'
    }
    return
  }
  for (const row of history.receipts) {
    if (row.tool !== reader) continue
    const data = page(row)
    if (data?.kind === 'context' && data.next === null && data.canRevise === true &&
        typeof data.name === 'string' && scriptName(data.name)) {
      return 'the same connector with a new name, stage:true, source set to the exact original name and edits'
    }
  }
}

// The model marks a file goal when planning a user-requested deliverable.
// This only affects reminders. It cannot select a path or authorize any I/O.
export function fileStep(
  history: History, tools: readonly StudyTool[],
  { remaining, recovering, discardedWrite, sources }: {
    remaining?: number, recovering: boolean, discardedWrite: boolean, sources?: StudySources
  },
): FileStep | undefined {
  if (history.truncated || !history.available) return
  const plan = history.checkpoints.find(item => (item.result as { status?: string }).status === 'planned')
  const goal = (plan?.input as { deliverable?: unknown } | undefined)?.deliverable
  if (!plan) return
  const declared = goal === 'program' || goal === 'document' || goal === 'data' || goal === 'figure'
  const { verifiedStudyPlan } = require('./publications.js') as typeof import('./publications.js')
  if (!verifiedStudyPlan(plan)) return
  const names = new Set(tools.map(tool => tool.name))
  const writers = new Set([...names].filter(name => name.startsWith('mcp__') && name.endsWith('__write') &&
    names.has(name.slice(0, -5) + 'read')))
  if (!writers.size && !(names.has('Write') && names.has('Read'))) return
  const status = artifactStatus(history, plan.index, writers)
  if (!discardedWrite && goal === 'program' && typeof status === 'object' && status.last &&
      (plan.input as { purpose?: unknown }).purpose === 'analysis' &&
      (names.has('Bash') || names.has('PowerShell'))) {
    const next = runStep(history, status.last, names, remaining)
    if (next) return next
  }
  if (remaining === 1) {
    // An interrupted write has no receipt. Only an earlier complete pair
    // can justify this statement. Never echo a filename or tool output.
    if (!discardedWrite && (status === 'read' || status === 'mismatch' || status === 'draft' || status === 'failed')) {
      return { message: 'Report the unverified file status explicitly. Separate saving, complete readback and execution.' }
    }
    if (discardedWrite && typeof status === 'object' && status.checked) return {
      message: 'An earlier file was saved and read back in full. Report that separately. Only the later write was discarded. Readback does not prove execution.',
    }
    return
  }
  // A plan may omit a requested file. Only an actual save can prompt
  // a read in that case. Never infer permission to initiate a new write.
  if (!declared && status !== 'read' && status !== 'mismatch') return
  if (status === 'mismatch') return {
    blocked: true,
    message: 'The saved contents could not be verified. Disclose the discrepancy. Do not assume a matching path proves delivery.',
  }
  if (typeof status === 'object' && status.checked) {
    if (goal !== 'program' || (remaining !== undefined && remaining < 4)) return
    const count = (plan.result as { objectives: unknown[] }).objectives.length
    if (status.checked >= count || history.checkpoints.some(row =>
      row.index > plan.index && (row.input as { action?: string }).action === 'review')) return
    return { message: 'Readback checks file contents only. If another test is still required and the user permits separate files, ' +
      'save one short standalone program for the next uncovered objective, then read it back. Otherwise review all objectives now. Do not infer coverage from the file count.' +
      ' ' + (recovering ? shrinkProgram : metricLabels) }
  }
  if (status === 'failed') return {
    blocked: true,
    message: 'A file operation did not succeed. Do not repeat a denied operation. Disclose missing or unverified files.',
  }
  if (status === 'read') return {
    message: 'Read back the saved artifact through the last page now. A saved program is unexecuted until run. Never count your output as independent evidence.' +
      (goal === 'program' ? ' ' + programCheck : ''),
  }
  if (remaining === 2) return {
    message: 'Only one tool turn remains before delivery. Save a requested file or commit an unsaved draft only if ready and permitted. Disclose any missing or unverified files and any incomplete review.',
  }
  if (status === 'draft') return {
    message: 'Check for unsaved drafts. Complete or commit only a pending draft with the same writer if permitted. ' +
      (remaining !== undefined && remaining >= 5 ? 'Add just one short final section if needed, then commit in a separate turn. ' : '') +
      (goal === 'program' ? programCheck + ' Finish one test before optional extensions. ' : '') +
      'Reserve a read, review and answer. Report any missing parts.',
  }
  // Two parts, save, read, review, answer. Do not start a new draft
  // after a prior file attempt, during a restricted retry or at the limit.
  // An output cutoff during planning can leave the entire file unwritten.
  // Preserve staging if there is still room. Never resume an interrupted write.
  if (goal === 'program' && !discardedWrite && remaining !== undefined && remaining >= 5 &&
      !history.receipts.some(row => row.kind === 'write' || writers.has(row.tool))) {
    const route = draftRoute(tools, writers)
    const revision = route?.edits && revisionInput(route.reader, history, sources)
    if (revision) return {
      message: 'Check the existing program against a small independent example. ' +
        'Revise only if a correction is justified, requested and permitted. Otherwise review the evidence now. ' +
        'For a small correction send just ' + revision + ' (unique literal old_string/new_string pairs). ' +
        'Omit text. Wait for the unsaved draft receipt. Commit separately, read back, review and report. ' +
        'Preserve the original. A changed result is unknown until rerun. ' + programCheck,
    }
    if (route && remaining >= 6) return {
      message: (recovering ? 'Reduce scope again. Do not resume a partial call. ' : '') +
        'Only if requested and permitted, focus on one objective. ' +
        (route.edits ? 'For a small fix to a fully read program, stage source and edits for a new file instead of rewriting it. Use unique literal old_string and new_string pairs. ' : '') +
        'For a new nontrivial script, use ' + route.stage + ' for one short first part now and stop. ' +
        'Start with loading and an input check. Use a second part for the test and control. ' +
        programCheck + ' ' +
        metricLabels + ' Keep each part small. Save, read back, review and report in separate turns. A draft is unsaved. No code dump in chat.',
    }
  }
  if (goal === 'program') return {
    message: 'Only if requested and permitted. ' + (recovering ? shrinkProgram : programStep) +
      ' When ready, make one short write now. Wait for its result, then read back. Respect single-file constraints. No code dump in chat.',
  }
  return { message: (remaining && remaining <= 5 ? 'Stop expanding the analysis. ' : '') +
    'If the user requested a file and writing is permitted, save the smallest useful file' +
    ' as soon as its inputs are clear. Prefer one short write, then a separate readback. Reserve time for review and the final answer.' +
    (goal === 'document' ? ' ' + resultCheck : '') }
}
