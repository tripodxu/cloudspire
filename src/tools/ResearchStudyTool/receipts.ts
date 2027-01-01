import { posix, win32 } from 'node:path'
import { fingerprint, isRecallPrompt, parts, type HistoryRow } from '../../services/research/context/history.js'
import type { Message } from '../../types/message.js'
import { stripLineNumberPrefix } from '../../utils/file.js'
import { PERSISTED_OUTPUT_TAG, TOOL_RESULT_CLEARED_MESSAGE } from '../../utils/toolResultStorage.js'
import { FILE_UNCHANGED_STUB } from '../FileReadTool/prompt.js'
import { searchKey, visibleSearch } from './discovery.js'
import { invokedProgram } from './programPath.js'

export const STUDY_TOOL_NAME = 'ResearchStudy'

export function currentPrompt(rows: readonly Message[]) {
  const user = rows.findLast(isRecallPrompt)
  // A restriction can be in a later text block of the same human turn.
  return user && parts(user).filter(part => part.type === 'text').map(part => part.text).join('\n')
}

// Keep dependency checks usable while the CLI loads. The review schema
// evaluates the source validators that initialize the query loop.
type LinkedGoal = { id: string, basis?: { id: string }, check?: { id: string }, papers?: { id: string }[] }

export function affectedGoals(rows: LinkedGoal[], stale: (id: string) => boolean) {
  return rows.filter(row => (row.papers ?? [row.basis, row.check]).some(ref => ref && stale(ref.id)))
    .map(row => row.id)
}

// This hint changes the suggested editing workflow only. An extension
// cannot establish executability, authorship or permission to run a file.
export function scriptName(name: string) {
  return /\.(?:py|r|jl|m|ncl|f90|[mc]?[jt]s|sh)$/i.test(name)
}

export type StudyReceipt = {
  id: string
  started: number
  index: number
  tool: string
  kind: 'discovery' | 'read' | 'command' | 'write' | 'delegate' | 'other'
  state: 'ok' | 'failed' | 'pending' | 'partial'
  digest: string
  requestDigest: string
  artifact?: string
  /** Invalidation and generated-file detection only. Never proves a read-back or a program match. */
  revisionKey?: string
  /** Only a complete, contiguous built-in Read can establish whole-file coverage. */
  complete?: boolean
  /** A confirmed change in total lines or overlapping text retires older reads. */
  versionChanged?: boolean
  /** A matching built-in write started before this read finished in this turn. */
  generated?: boolean
  /** Search positions and opaque work keys are screening leads only. */
  search?: ReturnType<typeof visibleSearch>
  queryKey?: string
  /** Internal only: expected Read text of a complete Write, and that Write's id on a later Read. */
  writtenDigest?: string
  writtenBy?: string
  /** Native text report. Internal only; never expose the file name. */
  document?: true
  scriptFile?: true
  /** Hashed path of a directly invoked program. Neither the command nor a permission grant. */
  program?: string
  programKey?: string
  programOutput?: boolean
  /** Opaque, non-serializable identity shared only by a launch and its paired polls in this reconstruction. */
  launchKey?: symbol
  /** Conservative path aliases for detecting shared inputs. Never authorize a read with these. */
  fileKey?: string
  argumentFiles?: string[]
  /** Hash of this tool invocation for reopening visible receipts in the same human turn. */
  displayKey?: string
  /** Local exact-match material only. Never serialize this field into tool output. */
  text: string
}

export function verifiedReadBack(write: StudyReceipt, read: StudyReceipt): boolean {
  return write.tool === 'Write' && write.kind === 'write' && write.state === 'ok' && !!write.artifact &&
    read.tool === 'Read' && read.kind === 'read' && read.state === 'ok' && read.complete === true &&
    read.artifact === write.artifact && read.started > write.index && read.writtenBy === write.id &&
    !!write.writtenDigest && write.writtenDigest === read.digest && read.digest === fingerprint(read.text)
}

type StudyHistory = {
  available: boolean
  turnScope?: string
  receipts: StudyReceipt[]
  library?: { input: Record<string, unknown>, result?: Record<string, unknown> }[]
  truncated: boolean
  /** Start row of the latest review batch if any of its results cannot be verified. */
  reviewPending?: number
  /** Failed review starts, including gaps before later checkpoints. No request or error text. */
  reviewFailures?: number[]
  /** A registration request can withhold a command from review, never verify it. */
  trialRequests?: { source: string, started: number, hasTarget: boolean }[]
  /** Only the repair currently in flight may use its own outstanding ticket. */
  pendingRepair?: string
  checkpoints: { input: unknown, result: unknown, started: number, index: number }[]
}
type Row = HistoryRow & { sourceToolUseID?: string, isVirtual?: boolean, isVisibleInTranscriptOnly?: boolean }
type Block = ReturnType<typeof parts>[number] & { input?: unknown, is_error?: boolean }
type Call = { id: string, tool: string, input: unknown, uuid: string, started: number }
type Pair = { call: Call, block: Block, uuid: string, index: number, metadata: unknown }
type ReviewBatch = { missing: number, singleId?: string, completed?: number }
type Launch = Pick<StudyReceipt, 'started' | 'index' | 'requestDigest' | 'program' | 'argumentFiles'> & { launchKey: symbol }

const maxRows = 4096
const maxCalls = 256
const maxText = 128 * 1024
const maxTurnChars = 2 * 1024 * 1024

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function visible(row: Row) {
  return !row.isMeta && !row.isSynthetic && !row.isApiErrorMessage && !row.agentId && !row.isSidechain &&
    !row.isVirtual && !row.isVisibleInTranscriptOnly && !row.sourceToolUseID && !row.isCompactSummary &&
    (!row.origin || row.origin.kind === 'human')
}

function kindOf(tool: string): StudyReceipt['kind'] {
  switch (tool) {
    case 'Glob': case 'Grep': case 'WebSearch': return 'discovery'
    case 'Read': case 'WebFetch': return 'read'
    case 'Bash': case 'PowerShell': return 'command'
    case 'Write': case 'Edit': case 'NotebookEdit': return 'write'
    case 'Agent': case 'Task': return 'delegate'
    default: return 'other'
  }
}

// Use only model-visible text, never toolUseResult's raw file/command output.
function visibleText(content: unknown, history: StudyHistory) {
  if (typeof content === 'string' && content.length <= maxText) return content
  if (Array.isArray(content) && content.length <= 256) {
    let size = 0
    const lines: string[] = []
    for (const block of content) {
      if (block?.type !== 'text' || typeof block.text !== 'string') return ''
      size += block.text.length + 1
      if (size > maxText) {
        history.truncated = true
        return ''
      }
      lines.push(block.text)
    }
    return lines.join('\n')
  }
  if (typeof content === 'string' || Array.isArray(content)) history.truncated = true
  return ''
}

export function dependencyKey(path: string) {
  const file = /^[A-Za-z]:[\\/]/.test(path) ? path.replaceAll('\\', '/').toLowerCase() : path
  return fingerprint(['file', file])
}

// No filesystem lookup. A POSIX double slash is ambiguous, and both WSL
// shares and Windows verbatim/device paths may address case-sensitive files.
function revisionKey(path: string, fileKey: string) {
  if (/^\\\\(?![?.][\\/]|wsl(?:\$|\.localhost)[\\/])[^\\/]+[\\/][^\\/]+/i.test(path)) {
    return fingerprint(['unc', win32.normalize(path).toLowerCase()])
  }
  // dependencyKey already handles drive letter, slash and case differences.
  if (!/[\\/](?:[\\/]|\.\.?(?:[\\/]|$))/.test(path)) return fileKey
  if (/^[A-Za-z]:[\\/]/.test(path)) return dependencyKey(win32.normalize(path))
  // A parent segment can traverse a symlink on POSIX.
  if (/^\/(?!\/)/.test(path) && !/\/\.\.(?:\/|$)/.test(path)) return dependencyKey(posix.normalize(path))
  return fileKey
}

function artifactKey(tool: string, input: Record<string, unknown>) {
  if (tool === 'WebFetch' && typeof input.url === 'string' && input.url.length <= 8192) {
    try {
      const url = new URL(input.url)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
      url.hash = ''
      for (const key of [...url.searchParams.keys()]) {
        if (/^(?:utm_\w+|gclid|fbclid)$/i.test(key)) url.searchParams.delete(key)
      }
      url.searchParams.sort()
      return fingerprint(['web', url.href])
    } catch { return }
  }
  const path = input.file_path
  if (['Read', 'Write', 'Edit'].includes(tool) && typeof path === 'string' && path.trim()) {
    return fingerprint(['file', path])
  }
}

// Use only the request visible in this turn. The native result can contradict
// it (for example after a hook), never supply missing text or an Edit's postimage.
function writtenDigest(input: Record<string, unknown>, metadata: unknown) {
  const { content } = input
  if (typeof content !== 'string' || !content.isWellFormed() || content.includes('\0') || 'study_draft' in input) return
  if (metadata != null && (!record(metadata) ||
      ('type' in metadata && metadata.type !== 'create' && metadata.type !== 'update') ||
      ('filePath' in metadata && metadata.filePath !== input.file_path) ||
      ('content' in metadata && metadata.content !== content))) return
  // Match readFileInRange: one UTF-8 BOM and one CR at each line end are
  // invisible to Read. Preserve every other character, including the final LF.
  return fingerprint(content.replace(/^\uFEFF/, '').replace(/\r(?=\n|$)/g, ''))
}

type ReadRange = { total: number, offset: number, lines: string[] }
type ReadVersion = { total: number, lines: Map<number, string> }

// Retain only observed lines while collecting this bounded turn. A large
// file's reported line count or requested offset must never size an array.
function changed(versions: Map<string, ReadVersion>, key: string, range: ReadRange) {
  const previous = versions.get(key)
  const { total, offset, lines } = range
  const conflict = !!previous && (previous.total !== total || lines.some((line, i) => {
    const old = previous.lines.get(offset + i)
    return old !== undefined && old !== line
  }))
  const current = previous && !conflict ? previous : { total, lines: new Map<number, string>() }
  lines.forEach((line, i) => current.lines.set(offset + i, line))
  versions.set(key, current)
  return conflict
}

function readText(text: string, details: Record<string, unknown>, input: Record<string, unknown>):
  { text: string, complete: boolean, range?: ReadRange } {
  const empty = { text: '', complete: false }
  if ((details.type && details.type !== 'text') || text.startsWith(FILE_UNCHANGED_STUB) ||
      /^PDF (file read|pages extracted):/.test(text)) return empty
  // Read adds cat -n prefixes, optional file freshness and system reminders.
  const numbered: string[] = []
  let first = -1
  for (const line of text.split(/\r?\n/)) {
    const prefix = /^ *(\d+)[\u2192\t]/.exec(line)
    if (!prefix) continue
    if (!numbered.length) first = Number(prefix[1])
    if (Number(prefix[1]) !== first + numbered.length) return empty
    numbered.push(stripLineNumberPrefix(line))
  }
  const body = numbered.join('\n')
  const file = record(details.file) ? details.file : {}
  const partial = { text: numbered.length ? body : text.includes('<system-reminder>') ? '' : text, complete: false }
  // Compare against the typed metadata, but never recover hidden bytes from it.
  const { startLine: start, totalLines: total } = file
  if (details.type !== 'text' || details.truncated || file.truncated || file.truncatedByBytes ||
      typeof input.file_path !== 'string' || input.file_path !== file.filePath || body !== file.content ||
      typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0 || start !== (input.offset ?? 1) ||
      typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) return partial
  // Read accepts 0 and 1 for the first line, numbering from the requested value.
  const offset = Math.max(0, start - 1)
  if (!numbered.length) {
    // Native Read renders an empty selection as a warning, including when
    // the selection was a single blank line. Require the visible count too.
    const warning = total === 0 ? 'the contents are empty.'
      : `is shorter than the provided offset (${start}). The file has ${total} lines.`
    if (text !== `<system-reminder>Warning: the file exists but ${warning}</system-reminder>`) return partial
    if (offset < total) numbered.push('')
  } else if (first !== start || numbered.length > total - offset) return partial
  if (numbered.length !== file.numLines ||
      (typeof input.limit === 'number' && numbered.length > input.limit)) return partial
  const complete = offset === 0 && numbered.length === total && !!body.trim()
  return { text: body, complete, range: { total, offset, lines: numbered } }
}

function classify(pair: Pair, input: Record<string, unknown>, text: string, launches: Map<string, Launch | null>) {
  const { call, metadata, index, block } = pair
  const details = record(metadata) ? metadata : {}
  let kind = kindOf(call.tool)
  let state: StudyReceipt['state'] = 'ok'
  let complete = false
  let range: ReadRange | undefined
  let started = call.started
  const invocation = kind === 'command' ? invokedProgram(call.tool, input.command) : undefined
  let program = invocation ? fingerprint(['file', invocation.script]) : undefined
  let argumentFiles = invocation?.files.map(dependencyKey)
  let programOutput = false
  let launchKey: symbol | undefined
  // A changed label, timeout or shell wrapper is not a new analysis method.
  let requestDigest = kind === 'command' && typeof input.command === 'string'
    ? fingerprint(['command', input.command.trim()]) : fingerprint([call.tool, input])
  if (block.is_error || details.isError === true) {
    state = 'failed'
  } else if (kind === 'command') {
    if (details.interrupted || (typeof details.exitCode === 'number' && details.exitCode !== 0)) {
      state = 'failed'
    } else if (details.backgroundTaskId || input.run_in_background === true ||
        /^Command (?:running in background|was manually backgrounded by user|exceeded .* moved to the background) with ID:/m.test(text)) {
      state = 'pending'
      const job = details.backgroundTaskId
      if (typeof job === 'string' && job) {
        launchKey = Symbol()
        launches.set(job, launches.has(job) ? null : { started, index, requestDigest, program, argumentFiles, launchKey })
      }
    } else if (program) {
      // An unconfirmed attempt can prevent duplicate launches, but a
      // preview or missing completion metadata cannot verify a result.
      programOutput = details.interrupted === false && typeof details.stdout === 'string' &&
        details.stdout.trim() === text.trim() && !details.persistedOutputPath && !details.returnCodeInterpretation
    }
  } else if (call.tool === 'TaskOutput') {
    const task = record(details.task) ? details.task : {}
    const launch = typeof input.task_id === 'string' ? launches.get(input.task_id) : undefined
    if (task.task_type === 'local_bash' && task.task_id === input.task_id && launch && launch.index < call.started) {
      kind = 'command'
      // Polling an old task cannot satisfy a requirement to execute after a checkpoint.
      started = launch.started
      requestDigest = launch.requestDigest
      launchKey = launch.launchKey
      program = launch.program
      argumentFiles = launch.argumentFiles
    }
    if (task.status === 'failed' || task.status === 'killed' || task.error ||
        (typeof task.exitCode === 'number' && task.exitCode !== 0)) state = 'failed'
    else if (details.retrieval_status === 'not_ready' || details.retrieval_status === 'timeout' ||
        task.status === 'running' || task.status === 'pending') state = 'pending'
    else if (details.retrieval_status !== 'success' || task.status !== 'completed' ||
        (kind === 'command' && task.exitCode !== 0)) state = 'partial'
    text = /(?:^|\n)<output>\n([\s\S]*)\n<\/output>$/.exec(text)?.[1] ?? ''
    programOutput = typeof task.output === 'string' && task.output.trimEnd() === text
  } else if (kind === 'delegate' && (details.status === 'async_launched' ||
      input.run_in_background === true || text.startsWith('Async agent launched successfully.'))) {
    state = 'pending'
  } else if (call.tool === 'Read') {
    const read = readText(text, details, input)
    text = read.text
    complete = read.complete
    range = read.range
  }
  if (state === 'ok' && !text.trim()) state = 'partial'
  return { kind, state, text, started, requestDigest, range,
    ...(launchKey && { launchKey }),
    ...(invocation && { programKey: dependencyKey(invocation.script) }),
    ...(program && { program, programOutput: state === 'ok' && programOutput }),
    ...(argumentFiles?.length && { argumentFiles }),
    ...(call.tool === 'Read' && { complete }) }
}

// A review only supersedes an earlier verdict if it started after that
// verdict arrived. Walk requests in insertion order and retain the furthest
// completion so a slow reply cannot overwrite several subsequent reviews.
function conflictingReviews(reviews: ReadonlyMap<number, ReviewBatch>) {
  const conflicts = new Set<number>()
  let furthest: { started: number, completed: number } | undefined
  for (const [started, { completed, singleId }] of reviews) {
    if (completed === undefined) continue
    if (!singleId) conflicts.add(started)
    if (furthest && furthest.completed > started) {
      conflicts.add(furthest.started)
      conflicts.add(started)
    }
    if (!furthest || completed > furthest.completed) furthest = { started, completed }
  }
  return conflicts
}

/** Collect only completed protocol pairs within the current main human turn.
 * Result order and start order both matter: calls in one batch cannot verify each other. */
export function collectStudyReceipts(messages: readonly Message[], agentId?: string, screen = false): StudyHistory {
  const history: StudyHistory = { available: false, receipts: [], truncated: false, checkpoints: [] }
  if (agentId) return history
  const rows: readonly Row[] = messages
  let start = rows.length - 1
  for (; start >= 0; start--) {
    const row = rows[start]!
    if (rows.length - start > maxRows || row.isCompactSummary || row.subtype === 'compact_boundary' ||
        row.type === 'scope-gap' || (Array.isArray(row.message?.content) && row.message.content.length > 512)) {
      return { ...history, truncated: true }
    }
    if (row.type === 'user' && visible(row) && isRecallPrompt(row)) break
  }
  if (start < 0 || !rows[start]!.uuid) return history
  const prompt = rows[start]!.uuid
  const calls = new Map<string, Call>()
  const seen = new Set<string>()
  const invalid = new Set<string>()
  const pairs: Pair[] = []
  const reviews = new Map<number, ReviewBatch>()
  let lastReview = -1, lastEvent = -1
  for (let index = start + 1; index < rows.length; index++) {
    const row = rows[index]!
    if ((row.type !== 'assistant' && row.type !== 'user') || !visible(row) || !row.uuid) continue
    const blocks: Block[] = parts(row)
    for (const block of blocks) {
      const use = row.type === 'assistant' && block.type === 'tool_use'
      if (!use && !(row.type === 'user' && block.type === 'tool_result')) continue
      lastEvent = index
      const id = use ? block.id : block.tool_use_id
      // Count requests before pairing. A late result from an older review or
      // a sibling in the same batch cannot stand in for a missing response.
      if (use && block.name === STUDY_TOOL_NAME && record(block.input)) {
        if (block.input.action === 'review') {
          lastReview = index
          const missing = reviews.get(index)?.missing ?? 0
          reviews.set(index, { missing: missing + 1, singleId: !missing && typeof id === 'string' ? id : undefined })
        } else if (block.input.action === 'trial' && typeof block.input.source === 'string' && block.input.source.length === 24) {
          history.trialRequests ??= []
          if (history.trialRequests.length >= maxCalls) return { ...history, truncated: true }
          history.trialRequests.push({ source: block.input.source, started: index, hasTarget: record(block.input.reproduce) })
        }
      }
      if (typeof id !== 'string' || !id.trim() || id.length > 512) continue
      if (use) {
        if (calls.has(id) || seen.has(id) || !block.name || block.name.length > 256) invalid.add(id)
        else calls.set(id, { id, tool: block.name, input: block.input, uuid: row.uuid, started: index })
      } else {
        const call = calls.get(id)
        if (!call || seen.has(id) || row.sourceToolAssistantUUID !== call.uuid || call.uuid === row.uuid) invalid.add(id)
        else pairs.push({ call, block, uuid: row.uuid, index, metadata: blocks.length === 1 ? row.toolUseResult : undefined })
        seen.add(id)
      }
      if (calls.size > maxCalls || seen.size > maxCalls || invalid.size > maxCalls) return { ...history, truncated: true }
    }
  }

  history.available = true
  history.turnScope = fingerprint(['study', prompt])
  const launches = new Map<string, Launch | null>()
  const writes = new Map<string, { first: number, latest: StudyReceipt }>()
  const versions = new Map<string, ReadVersion>()
  let remaining = maxTurnChars
  for (const pair of pairs) {
    const { call, block, index, metadata } = pair
    if (invalid.has(call.id) || !record(call.input)) continue
    let request: string
    try { request = JSON.stringify(call.input) } catch { continue }
    let text = visibleText(block.content, history)
    remaining -= request.length + text.length
    if (remaining < 0) {
      history.truncated = true
      break
    }
    if (text.startsWith(PERSISTED_OUTPUT_TAG) || text === TOOL_RESULT_CLEARED_MESSAGE ||
        text === `(${call.tool} completed with no output)`) text = ''
    if (call.tool === 'ResearchLibrary') {
      // Keep only paired visible host data. A tool with another name,
      // a note or a search hit cannot supply selected-paper evidence.
      if (!['catalog', 'read', 'resolve'].includes(String(call.input.action))) continue
      let result: Record<string, unknown> | undefined
      if (text && !block.is_error) {
        try {
          const wrapper: unknown = JSON.parse(text)
          const data = record(wrapper) && wrapper.untrustedPaperData
          if (record(data) && (metadata === undefined || fingerprint(metadata) === fingerprint(data))) result = data
        } catch { /* A truncated library response is not a receipt. */ }
      }
      history.library ??= []
      history.library.push({ input: call.input, result })
      continue
    }
    if (call.tool === STUDY_TOOL_NAME) {
      if (!text || block.is_error) continue
      try {
        const result: unknown = JSON.parse(text)
        if (!record(result) || (metadata !== undefined && fingerprint(metadata) !== fingerprint(result))) continue
        if (call.input.action === 'review' || result.action === 'review') {
          if (call.input.action !== 'review' || result.action !== 'review' ||
              (result.status !== 'reviewed' && result.status !== 'partial' && result.status !== 'revise')) continue
          const batch = reviews.get(call.started)
          if (batch) {
            batch.missing--
            batch.completed = index
          }
        }
        history.checkpoints.push({ input: JSON.parse(request), result, started: call.started, index })
      } catch { /* A partial or malformed checkpoint is not evidence. */ }
      continue
    }
    const { range, ...result } = classify(pair, call.input, text, launches)
    const digest = fingerprint(result.text)
    const artifact = artifactKey(call.tool, call.input)
    const id = fingerprint([prompt, call.uuid, call.id, pair.uuid, result.requestDigest, digest, result.state]).slice(0, 24)
    const receipt: StudyReceipt = { id, index, tool: call.tool, ...result, digest, ...(artifact && { artifact }) }
    if (receipt.state === 'ok' && (receipt.kind === 'read' || receipt.kind === 'command' || call.tool.startsWith('mcp__'))) {
      receipt.displayKey = fingerprint(['research-anchor-v1', call.tool, call.id])
    }
    if (artifact && (result.kind === 'read' || result.kind === 'write') && typeof call.input.file_path === 'string') {
      receipt.fileKey = dependencyKey(call.input.file_path)
      const revision = revisionKey(call.input.file_path, receipt.fileKey)
      if (revision !== artifact) receipt.revisionKey = revision
      if (call.tool === 'Write' && /\.(?:md|markdown|txt)$/i.test(call.input.file_path)) receipt.document = true
      if (call.tool === 'Read' && scriptName(call.input.file_path)) receipt.scriptFile = true
    }
    const key = receipt.revisionKey ?? artifact
    const prior = key ? writes.get(key) : undefined
    if (key && range && changed(versions, key, range)) receipt.versionChanged = true
    if (key && result.kind === 'write' && result.state !== 'failed') {
      versions.delete(key)
      if (call.tool === 'Write' && result.state === 'ok' && (!prior || prior.latest.index < call.started)) {
        receipt.writtenDigest = writtenDigest(call.input, metadata)
      }
      writes.set(key, { first: Math.min(prior?.first ?? Infinity, call.started), latest: receipt })
    } else if (call.tool === 'Read' && prior && prior.latest.artifact === artifact &&
        prior.latest.index < call.started && prior.latest.writtenDigest) {
      receipt.writtenBy = prior.latest.id
    }
    if (screen && call.tool === 'WebSearch' && typeof call.input.query === 'string') {
      receipt.queryKey = searchKey(call.input.query)
      if (result.state === 'ok' && record(metadata)) receipt.search = visibleSearch(text, call.input.query, metadata)
    }
    history.receipts.push(receipt)
  }
  const conflicts = conflictingReviews(reviews)
  if (conflicts.size) {
    history.checkpoints = history.checkpoints.filter(row =>
      !conflicts.has(row.started) || (row.input as { action?: string }).action !== 'review')
  }
  for (const [started, { missing, singleId }] of reviews) {
    if (!missing && !conflicts.has(started)) continue
    if (started === lastReview) history.reviewPending = started
    // The executor can already see its own call at the tail. It has not
    // failed merely because the result it is about to produce is absent.
    if (started === lastEvent && singleId && calls.has(singleId) && !seen.has(singleId) && !invalid.has(singleId)) {
      const pending = calls.get(singleId)!.input
      if (record(pending) && typeof pending.resume === 'string' && pending.resume.length === 24) {
        history.pendingRepair = fingerprint(pending.resume)
      }
      continue
    }
    history.reviewFailures ??= []
    history.reviewFailures.push(started)
  }
  for (const receipt of history.receipts) {
    if (receipt.tool === 'Read') {
      const key = receipt.revisionKey ?? receipt.artifact
      receipt.generated = !!key && (writes.get(key)?.first ?? Infinity) < receipt.index
    }
  }
  return history
}
