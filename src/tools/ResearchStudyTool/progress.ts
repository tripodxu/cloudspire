import type { BetaTextBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { fingerprint, isRecallPrompt, parts } from '../../services/research/context/history.js'
import { lineRange, replayLatestReview, reviewLabels } from './reviewBrief.js'
import { currentResearchRequest, readResearchIndex, stripResearchGuidance } from '../../shared/researchRequest.js'
import { researchLanguage, researchLanguageInstruction } from '../../shared/researchLanguage.js'
import { reviewCounts } from '../../shared/researchReview.js'
import { currentStudyReview, verifiedStudyPlan } from './publications.js'
import { createUserMessage } from '../../utils/messages.js'
import { affectedGoals, collectStudyReceipts, currentPrompt, STUDY_TOOL_NAME, type StudyRow } from './receipts.js'
import { calculationReads, studySources, usableForCheck, type StudySource } from './sources.js'
import { fileStep } from './fileStep.js'
import { inspectTable, table } from './columns.js'
import { seriesDimension } from './seriesDimension.js'
import { knownInstant } from './timeAxis.js'
import { empiricalNote, feasibilityNote, lastReviewNote, missingReviewNote, partialReviewNote,
  pointRowsNote, studyRestart } from './reportNotes.js'
import { sourceGuidance, sourceReport } from './sourceGuidance.js'
import { analysisGoal, requestsAnalysis } from '../../shared/analysisRequest.js'

// Reconstruct only the current review. A missing result, conflicting
// verdict or later failed review invalidates its counts.
function reviewProgress(rows: readonly StudyRow[], history = collectStudyReceipts(rows)) {
  const plan = history.available && history.checkpoints.find(verifiedStudyPlan)
  if (!plan) return
  const ids = (plan.result as { objectives: string[] }).objectives
  const review = currentStudyReview(history, plan.index)
  let unresolved: number | undefined
  if (review && review.started > plan.index && review.results.length === ids.length &&
      review.claims.length === ids.length && ids.every(id => review.claims.some(row =>
        row.id === id && review.results.some(check => check?.id === id && row.verdict === check.verdict)))) {
    const blocked = review.claims.filter(row => row.verdict === 'blocked').length
    const missing = blocked + review.claims.filter(row => row.verdict === 'inconclusive').length
    if (review.blocked === blocked && review.status === (missing ? 'partial' : 'reviewed')) unresolved = missing
  }
  return { ids, unresolved, review, plan, history }
}

// A reasoning-only length stop has no user-visible sentence to continue.
// Leave tool recovery, pending files and fresh evidence to the normal loop.
export function reviewedReportReady(rows: readonly StudyRow[]) {
  return reportReady(reviewProgress(rows))
}

function reportReady(result: ReturnType<typeof reviewProgress>) {
  if (!result?.review || result.unresolved === undefined) return false
  const { review, plan, history } = result
  return !(plan.input as { deliverable?: unknown }).deliverable &&
    !history.receipts.some(row => row.index > review.started)
}

// A rejected assessment may carry a long, incorrect quotation. In the
// tool-free final request only, leave out an isolated rejected pair when a
// complete later review has replaced it. The transcript, original sources,
// accepted results, mixed tool batches and repair ancestry stay intact.
function finalReportRows(rows: StudyRow[], history: ReturnType<typeof collectStudyReceipts>) {
  const result = reviewProgress(rows, history)
  if (!result?.review || !reportReady(result)) return rows
  const { plan, review } = result
  const current = history.checkpoints.filter(row => row.started === review.started)
  if (current.length !== 1 || (current[0]!.input as { resume?: string }).resume) return rows
  const omit = new Set<number>()
  for (const { started, index, result } of history.checkpoints) {
    if (started <= plan.index || index >= review.started || index !== started + 1) continue
    const check = result as { action?: string, status?: string }
    if (check.action !== 'review' || check.status !== 'revise') continue
    // collectStudyReceipts has already paired both ids and their UUIDs.
    // Never drop accompanying text or another action from either side.
    if (parts(rows[started]!).length !== 1 || parts(rows[index]!).length !== 1) continue
    omit.add(started)
    omit.add(index)
  }
  return omit.size ? rows.filter((_, index) => !omit.has(index)) : rows
}

function interruptedStudy(text: string, goals: number, history: ReturnType<typeof collectStudyReceipts>) {
  // The same bytes can be read through several paths or connectors. Count
  // only versions still usable this turn, never an output, command or draft.
  const originals = new Set<string>()
  for (const source of studySources(history.receipts).values()) {
    if (source.kind === 'read' && source.complete && source.sourceHash && usableForCheck(source)) {
      originals.add(source.sourceHash)
    }
  }
  const count = originals.size
  if (/[ぁ-ヿ]/u.test(text)) return `調査が中断されました。計画した目標は ${goals} 件です。今回、全文の読み込みを確認できた原資料は重複を除いて ${count} 件です。確認状況は不明です。`
  if (/[가-힣]/u.test(text)) return `연구가 중단되었습니다. 계획한 목표는 ${goals}개입니다. 이번 요청에서 전체를 읽은 것으로 확인된 원자료는 중복을 제외하고 ${count}건입니다. 검토 상태를 확인할 수 없습니다.`
  if (/[論驗證據]/u.test(text)) return `研究已中斷。計畫目標 ${goals} 項。本輪可確認已完整讀取的原始資料 ${count} 份（已去重）。複核狀態未確認。`
  if (/\p{Script=Han}/u.test(text)) return `研究已中断。计划目标 ${goals} 项。本轮可确认已完整读入的原始材料 ${count} 份（已去重）。复核状态未确认。`
  return `Study interrupted. The plan has ${goals} objective${goals === 1 ? '' : 's'}. ` +
    `Full reads confirmed for ${count} distinct original source${count === 1 ? '' : 's'} this turn. Review status could not be confirmed.`
}

// Only a terminal error can use this projection. Never run it while building
// a prompt or deciding whether to recover. The review can span a repair.
function literatureProgress(rows: readonly StudyRow[], result: NonNullable<ReturnType<typeof reviewProgress>>, text: string) {
  const { plan, history, review, ids } = result
  if (!review || !reportReady(result) || (plan.input as { purpose?: string }).purpose !== 'literature') return
  // Replay a single bounded literature review, never a numerical analysis,
  // experiment or delivery history. Keep the old counts on any discrepancy.
  if (history.checkpoints.length > 32 || history.receipts.some(row => row.kind === 'write') ||
      history.checkpoints.some(row => !['plan', 'inspect', 'review'].includes(String((row.input as { action?: string }).action)))) return
  if (!replayLatestReview(rows, history, plan.index)) return

  const documents = new Map<string, number>()
  for (const item of studySources(history.receipts).values()) {
    if (item.kind === 'read' && item.complete && item.sourceHash && item.index < review.started) {
      documents.set(item.id, documents.size + 1)
    }
  }
  const label = reviewLabels(text)
  const lines = [label.note]
  let located = false
  for (const [i, id] of ids.entries()) {
    const claim = review.claims.find(row => row.id === id)
    const links = review.results.find(row => row.id === id)?.links
    if (!claim || !Array.isArray(links)) return
    const positions = new Set<string>()
    for (const link of links) {
      const source = documents.get(link.id)
      const body = lineRange(link)
      if (!source || !body || link.via !== 'paper' || link.paper !== 'located' || link.section !== 'body') return
      const scope = link.scope && lineRange(link.scope)
      if (link.scope && !scope) return
      const context = scope ? (label.scope === 'scope' ? ' (scope ' + scope + ')' : '（' + label.scope + ' ' + scope + '）') : ''
      positions.add(label.source + ' ' + source + ' ' + body + context)
    }
    located ||= positions.size > 0
    lines.push([label.objective + ' ' + (i + 1), label[claim.verdict], ...[...positions].slice(0, 2)].join(' · ') +
      (positions.size > 2 ? ' …' : ''))
  }
  if (located) return lines.join('\n')
}

function errorText(value: unknown): value is Pick<BetaTextBlock, 'type' | 'text'> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    'type' in value && value.type === 'text' && 'text' in value && typeof value.text === 'string'
}

// Keep the upstream error and terminal state. Never replay prose from a
// truncated response or copy free text from plans, sources or assessments.
export function withStudyCutoff<T extends StudyRow & { apiError?: unknown }>(error: T, rows: readonly StudyRow[]) {
  if (error.type !== 'assistant' || error.isApiErrorMessage !== true || error.apiError !== 'max_output_tokens') return error
  const content = error.message?.content
  if (!Array.isArray(content) || content.length !== 1) return error
  const block: unknown = content[0]
  if (!errorText(block)) return error
  const result = reviewProgress(rows)
  if (!result) return error
  const { ids, unresolved } = result
  const user = rows.findLast(isRecallPrompt)
  const text = user ? parts(user).find(part => part.type === 'text')?.text ?? '' : ''
  const n = ids.length
  const notice = unresolved === undefined
    ? interruptedStudy(text, n, result.history)
    : /[ぁ-ヿ]/u.test(text)
    ? `最終報告は途中で切れました。${n} 項目のうち ${unresolved} 項目が未解決です。`
    : /[가-힣]/u.test(text)
    ? `최종 보고서가 중간에 잘렸습니다. ${n}개 항목 중 ${unresolved}개가 미해결 상태입니다.`
    : /[論驗證據]/u.test(text)
    ? `最終報告已截斷。最近一次複核的 ${n} 項中有 ${unresolved} 項仍待核實。`
    : /\p{Script=Han}/u.test(text)
    ? `最终报告已截断。最近一次复核的 ${n} 项中有 ${unresolved} 项仍待核实。`
    : `The final report was cut off. Unresolved objectives at the last review ${unresolved}/${n}.`
  let details: string | undefined
  try { details = literatureProgress(rows, result, text) } catch { /* The original failure must still reach the user. */ }
  return { ...error, message: { ...error.message, content: [{ ...block,
    text: block.text + '\n\n' + notice + (details ? '\n' + details : ''),
  }] } }
}

export function emptyStudyResponse(rows: readonly StudyRow[]) {
  const user = rows.findLast(isRecallPrompt)
  const text = user ? parts(user).find(block => block.type === 'text')?.text ?? '' : ''
  if (/[ぁ-ヿ]/u.test(text)) return 'モデルから調査報告の本文が返されませんでした。'
  if (/[가-힣]/u.test(text)) return '모델이 연구 보고서 본문을 반환하지 않았습니다.'
  if (/[論驗證據]/u.test(text)) return '模型未返回可讀的研究報告正文。'
  if (/\p{Script=Han}/u.test(text)) return '模型未返回可读的研究报告正文。'
  return 'The model returned no visible research report.'
}

export function studyDeliveryFailure(rows: readonly StudyRow[], discardedWrite = false) {
  const user = rows.findLast(isRecallPrompt)
  const text = user ? parts(user).find(block => block.type === 'text')?.text ?? '' : ''
  if (discardedWrite) {
    if (/[ぁ-ヿ]/u.test(text)) return 'ファイルの書き込み要求が途中で切れたため実行されませんでした。報告中の追加操作も実行されていません。'
    if (/[가-힣]/u.test(text)) return '파일 쓰기 요청이 잘려 실행되지 않았습니다. 보고 중 추가 요청도 실행되지 않았습니다.'
    if (/[論驗證據]/u.test(text)) return '這次檔案寫入請求遭截斷，未執行。報告中的額外操作也未執行。'
    if (/\p{Script=Han}/u.test(text)) return '本次文件写入请求被截断，未执行。报告时请求的额外操作也未执行。'
    return 'The interrupted file write was discarded. Additional actions requested during the report were not run.'
  }
  if (/[ぁ-ヿ]/u.test(text)) return '調査の上限に達しました。追加の操作は実行していません。既存の結果は未完了です。'
  if (/[가-힣]/u.test(text)) return '연구 호출 한도에 도달했습니다. 추가 작업을 실행하지 않았으며 기존 결과는 미완료 상태입니다.'
  if (/[論驗證據]/u.test(text)) return '本輪研究已到呼叫上限。模型又請求了工具，未執行這些操作。目前結果仍需複核。'
  if (/\p{Script=Han}/u.test(text)) return '本轮研究已到调用上限。模型又请求了工具，未执行这些操作。已有结果仍需复核。'
  return 'The study reached its turn limit. The model requested more tools during delivery. Those actions were not run. Treat existing results as incomplete.'
}

// Output recovery reuses a logical turn but spends another provider
// request. This budget affects only reminders for active main studies.
export function studyBudget(maxTurns: number | undefined) {
  let requests = 0
  return (turn: number) => {
    requests = Math.max(requests + 1, turn)
    return maxTurns ? Math.max(1, maxTurns - requests + 1) : undefined
  }
}

function hasStudyCall(rows: StudyRow[]) {
  for (let i = rows.length - 1; i >= 0 && rows.length - i <= 4096; i--) {
    const row = rows[i]!
    if (isRecallPrompt(row)) return false
    if (row.type === 'assistant' && parts(row).some(block => block.type === 'tool_use' && block.name === STUDY_TOOL_NAME)) return true
  }
  return false
}

// Only nudge at a transition. Provider-only reminders are never persisted,
// so infer progress from this turn's messages, including parallel results.
function latestStep(rows: StudyRow[], index: number) {
  const step = rows[index]
  if (!step || step.type !== 'user') return false
  for (let i = index + 1; i < rows.length; i++) {
    const row = rows[i]!
    if (row.type === 'assistant') return false
    if (row.type === 'user' && (!step.sourceToolAssistantUUID ||
        row.sourceToolAssistantUUID !== step.sourceToolAssistantUUID)) return false
  }
  return true
}

function hasMeasurements(text: string, expectedRows?: number) {
  const { columns, rows } = inspectTable(text)
  const counts = columns.filter(c => c.numeric && !seriesDimension(c.name)).map(c => c.valid).sort((a, b) => b - a)
  // A compatible comparison declares complete coverage for both fields.
  // A partial table or an impossible row count cannot satisfy that contract.
  if (expectedRows !== undefined) return rows >= 2 && expectedRows === rows && counts[1] === rows
  // At least two numeric pairs must overlap before any user-specified mask.
  if (counts.length > 1 && counts[0]! + counts[1]! >= rows + 2) return true
  if (!counts.length || counts[0]! < 2) return false
  // A single measured variable can be examined along a real time axis.
  // Names alone (including a column called "time") do not establish one.
  const { fields, records, cells } = table(text)
  const dimensions = fields.flatMap((name, index) => seriesDimension(name) ? [index] : [])
  const first = cells(records[0]!)
  return first.some((value, i) => {
    if (knownInstant(value) == null) return false
    const by = dimensions.filter(j => j !== i)
    const groups = new Map<string, number>()
    for (const row of records) {
      const values = cells(row)
      const instant = knownInstant(values[i])
      if (instant == null) return false
      const key = by.length ? JSON.stringify(by.map(j => values[j])) : ''
      if ((groups.get(key) ?? -Infinity) >= instant) return false
      groups.set(key, instant)
    }
    return groups.size < records.length
  })
}

function measuredTable(source: StudySource) {
  if (source.kind !== 'read' || !source.sourceHash || !source.complete || !usableForCheck(source)) return false
  try {
    return hasMeasurements(source.text)
  } catch {
    return false // Prose, partial tables and unsupported formats.
  }
}

function queuedPrompt(row: StudyRow) {
  return row.type === 'attachment' && row.attachment?.type === 'queued_command' &&
    row.attachment.commandMode === 'prompt' && !row.attachment.isMeta &&
    (!row.attachment.origin || row.attachment.origin.kind === 'human')
}

type StudyHistory = ReturnType<typeof collectStudyReceipts>

function pairedCalls(rows: StudyRow[], history: StudyHistory) {
  // A failed or unpaired call, even one omitted by the receipt collector,
  // could represent a denial. Never open another attempt in that case.
  let calls = 0
  for (let i = rows.findLastIndex(isRecallPrompt) + 1; i < rows.length; i++) {
    const row = rows[i]!
    if (queuedPrompt(row)) return false
    if (row.type === 'assistant') {
      if (row.isApiErrorMessage) return false
      calls += parts(row).filter(block => block.type === 'tool_use').length
    }
  }
  return calls === history.receipts.length + history.checkpoints.length
}

// A metadata comparison is not a trial. Only the immediate transition from
// a successful, source-bound comparison may suggest analyzing that table.
function checkedTable(rows: StudyRow[], history: StudyHistory, sources: ReadonlyMap<string, StudySource>) {
  const latest = history.checkpoints.at(-1)!
  if (!latestStep(rows, latest.index)) return
  const { studyInput, runStudyAction } = require('./study.js') as typeof import('./study.js')
  const parsed = studyInput.safeParse(latest.input)
  if (!parsed.success || parsed.data.action !== 'compare' || !parsed.data.source) return
  const table = sources.get(parsed.data.source)
  if (table?.kind !== 'read' || !table.complete || !table.sourceHash || !usableForCheck(table) || table.index >= latest.started) return
  const replay = runStudyAction(parsed.data, rows.slice(0, latest.started))
  const conversion = replay.conversion as { scale: number, offset: number } | undefined
  if (replay.status !== 'compatible' || conversion?.scale !== 1 || conversion.offset !== 0 ||
      fingerprint(replay) !== fingerprint(latest.result)) return
  try {
    const expected = parsed.data.comparison.left.coverage?.expected
    if (expected && hasMeasurements(table.text, expected)) return table.id
  } catch {
    return // Malformed or unsupported table.
  }
}

// A final answer can arrive before the first test. Allow one feasibility
// check only with already-read original numbers. No new source or executable
// is requested. Four slots cover this answer, a check, review and delivery.
export function studyExecutionCheck(rows: StudyRow[], remaining?: number, spare?: number) {
  if ((remaining !== undefined && remaining < 4) || (spare !== undefined && spare < 3) ||
      !requestsAnalysis(currentPrompt(rows))) return
  const history = collectStudyReceipts(rows)
  if (!history.available || history.truncated || history.reviewPending !== undefined ||
      history.reviewFailures?.length || history.receipts.some(row =>
        row.state !== 'ok' || row.kind === 'write' || row.kind === 'delegate')) return
  const progress = reviewProgress(rows, history)
  if (!progress) return
  const { plan, review, ids } = progress
  const latest = Math.max(history.receipts.at(-1)?.index ?? -1, history.checkpoints.at(-1)!.index)
  if (!latestStep(rows, latest)) return
  const input = plan.input as { purpose?: string, deliverable?: string }
  if (input.purpose !== 'analysis' || input.deliverable) return

  if (!pairedCalls(rows, history)) return
  let reviews = 0
  for (const entry of history.checkpoints) {
    if (entry === plan || entry.index < plan.index) continue
    const { action, status } = entry.result as { action?: string, status?: string }
    if (action === 'inspect' && status === 'working') continue
    reviews++
    if (action !== 'review' || reviews > 1 || !review || review.started !== entry.started ||
        review.blocked !== ids.length || progress.unresolved !== ids.length ||
        review.results.some(row => !Array.isArray(row.links) || row.links.length)) return
  }

  const tables: string[] = []
  for (const source of studySources(history.receipts).values()) {
    if (source.kind === 'command' && (source.programOutput || source.started > plan.index)) return
    if (measuredTable(source)) tables.push(source.id)
  }
  if (!tables.length) return
  const sources = tables.slice(-3)
  const turn = rows.findLast(isRecallPrompt)?.uuid
  return {
    message: feasibilityNote(sources),
    turnStatus(messages: readonly StudyRow[]) {
      // A summary can remove the original task or expose an older prompt.
      // Only a later human request can start a different task.
      const start = messages.findLastIndex(row => row.uuid === turn && isRecallPrompt(row))
      if (!turn || start < 0) return 'missing'
      for (let i = start + 1; i < messages.length; i++) {
        const row = messages[i]!
        if (row.type === 'attachment' && !row.attachment?.type) return 'missing'
        if ((isRecallPrompt(row) && row.uuid) || queuedPrompt(row)) return 'new'
      }
      return 'current'
    },
    allows(input: Record<string, unknown>) {
      // This recovery grants one listed table only. Separate forecast
      // inputs must be selected in normal execution, before this fallback.
      return input.forecastSources === undefined && (input.action === 'analyze' || input.action === 'series') &&
        typeof input.objective === 'string' && ids.includes(input.objective) &&
        typeof input.source === 'string' && sources.includes(input.source)
    },
  }
}

// Only a replayed review can describe what was linked. Never put retrieved
// language, proposed verdict prose or raw measurements into a system reminder.
function empiricalHandoff(rows: StudyRow[], history: ReturnType<typeof collectStudyReceipts>, prompt: string) {
  if (!requestsAnalysis(prompt)) return
  const plan = history.checkpoints.find(verifiedStudyPlan)
  if (!plan || (plan.input as { purpose?: string }).purpose !== 'analysis') return
  const replay = replayLatestReview(rows, history, plan.index)
  const counts = reviewCounts(replay)
  if (!counts) return
  if (!counts.methods && Array.isArray(replay?.assessments) && replay.assessments.some(row => row?.links?.length)) return
  return empiricalNote(counts)
}

// Advisory only. It is deliberately separate from withStudyReminder:
// starting an inventory cannot activate retries, delivery, or file tools.
export function withStudyPlanning(rows: StudyRow[], remaining?: number, recovering = false) {
  if (remaining !== undefined && remaining < 2) return rows
  const prompt = currentPrompt(rows)
  if (!prompt || !currentResearchRequest(prompt)) return rows
  const history = collectStudyReceipts(rows)
  if (!history.available || history.truncated) return rows
  if (history.checkpoints.some(row => (row.result as { status?: string }).status === 'planned')) {
    // Allow an answer before the last request. Keep the tools, full record
    // and original budget available if another check is needed.
    const latest = history.checkpoints.at(-1)!
    if (recovering || (latest.input as { action?: string }).action !== 'review' || !latestStep(rows, latest.index)) return rows
    const indexed = readResearchIndex(prompt)
    const evidence = empiricalHandoff(rows, history, prompt)
    if (!indexed && !evidence && (!remaining || remaining > 3)) return rows
    const result = reviewProgress(rows, history)
    if (!result || !reportReady(result)) return rows
    const note = 'Research report. The latest review has ' + result.unresolved + '/' + result.ids.length + ' unresolved. ' +
      'Lead with the best supported answer or the decisive gap. Give one short finding per objective before expanding. ' +
      'Use the latest checked links. Keep each value with its own sample, units and interval. Include exceptions and one next test. ' +
      'Avoid repeating the review history.' + (indexed ? ' ' + sourceReport : '') + (evidence ? ' ' + evidence : '')
    return [...rows, createUserMessage({ isMeta: true, content: '<system-reminder>\n' + note + '\n</system-reminder>' })]
  }
  const inventory = history.receipts.find(row => row.state === 'ok' &&
    (row.kind === 'discovery' || row.kind === 'read' || /^mcp__.+__(?:list|read)$/.test(row.tool)))
  const inspection = history.checkpoints.find(row => (row.result as { action?: string }).action === 'inspect')
  const empirical = requestsAnalysis(prompt)
  // Listing files and reading usable data can happen in separate requests.
  // Nudge once when the first complete table arrives. Do not add attempts,
  // infer permission from a filename, or replay content from a data cell.
  const measured = empirical && !recovering && (remaining === undefined || remaining >= 4) &&
    history.receipts.every(item => item.state === 'ok') &&
    [...studySources(history.receipts).values()].find(measuredTable)
  const first = measured ? measured.index : Math.min(inventory?.index ?? Infinity, inspection?.index ?? Infinity)
  if (!recovering && !latestStep(rows, Number.isFinite(first) ? first : rows.findLastIndex(isRecallPrompt))) return rows
  const question = stripResearchGuidance(prompt).content
  const text = [
    empirical ? 'Research planning. The user requested a computed result. Even for a brief answer, first plan the test, compute and review it.'
      : 'Research planning. Respect the requested scope. If only an inventory or short answer was requested, stop there.',
    measured && 'Complete table receipt ' + measured.id + '. After planning use this source for the requested calculation. For a time series separate objects with series.where and verify original rows. A read alone is not a computation.',
    recovering && 'Reduce scope after the cutoff. Do not reconstruct the interrupted reasoning or a partial tool call.',
    'For a study, use the supplied context as an initial inventory. Show the user one compact plan with ResearchStudy action=plan now, before further exploration. Give each objective a falsifiable question, a competing alternative and a feasible test.',
    empirical ? analysisGoal :
      'If checking methods or arithmetic from published text alone, choose purpose=literature. Distinguish reported values from a new test on data.',
    researchLanguageInstruction(researchLanguage(question, 'en')).trim(),
    'For a requested file set deliverable on the plan. Save a minimal working version early. Keep separate turns for readback, review and reporting. No new permissions.',
    remaining && String(remaining) + ' model turns remain including this one.',
  ].filter(Boolean).join(' ')
  return [...rows, createUserMessage({ isMeta: true, content: '<system-reminder>\n' + text + '\n</system-reminder>' })]
}

// Compare consecutive, completed reviews of the same evidence. A rebound
// after a worse attempt or dropping more objectives is not progress.
function fewerReviewIssues({ checkpoints, receipts, reviewFailures }: ReturnType<typeof collectStudyReceipts>) {
  const since = Math.max(receipts.at(-1)?.index ?? -1, reviewFailures?.at(-1) ?? -1)
  let latest: { count: number, blocked: number } | undefined
  let compared = false
  let before = Infinity
  for (let i = checkpoints.length - 1; i >= 0; i--) {
    const { started, index, result } = checkpoints[i]!
    const { action, status, issues, blocked, restart } = result as {
      action?: string, status?: string, issues?: unknown, blocked?: number, restart?: unknown
    }
    if (started <= since || action !== 'review' || status !== 'revise' || restart) break
    if (index >= before || !Array.isArray(issues) || !issues.length ||
        !issues.every(issue => typeof issue?.code === 'string' && issue.code && typeof issue.objective === 'string') ||
        blocked === undefined || !Number.isSafeInteger(blocked) || blocked < 0) return false
    before = started
    if (!latest) latest = { count: issues.length, blocked }
    else {
      if (latest.count >= issues.length || latest.blocked > blocked) return false
      compared = true
    }
  }
  return compared
}

// A new read can retire an accepted finding without a new ResearchStudy
// call. Follow only receipts already linked by this review. The model gets
// plan ordinals, never a filename, claim, objective name or tool payload.
function changedReviewPositions(
  rows: StudyRow[], history: ReturnType<typeof collectStudyReceipts>, sources: ReturnType<typeof studySources>,
) {
  const result = reviewProgress(rows, history)
  if (!result?.review || result.unresolved === undefined) return []
  const retired = new Set<string>()
  for (const source of sources.values()) {
    if (source.superseded || (source.kind === 'command' && !usableForCheck(source))) retired.add(source.id)
  }
  if (!retired.size) return []
  for (const entry of history.checkpoints) {
    if (entry.index >= result.review.started) continue
    const input = entry.input as { action?: string, source?: string }
    const output = entry.result as { action?: string, status?: string, id?: string }
    if ((input.action === 'analyze' || input.action === 'series') && input.action === output.action &&
        output.status === 'computed' && output.id && calculationReads(input).some(id => retired.has(id))) retired.add(output.id)
  }
  const changes = affectedGoals(result.review.claims, id => retired.has(id))
  return result.ids.flatMap((id, index) => changes.includes(id) ? [index + 1] : [])
}

// Per-request only. No additional model call, transcript entry, cost override
// or prompt content from tools. A projected/revoked context must be left alone.
export function withStudyReminder(
  rows: StudyRow[], tools: readonly { name: string }[], agentId?: string, remaining?: number,
  retryStudy = false, discardedWrite = false, recovering = false,
) {
  if (agentId || !tools.some(tool => tool.name === STUDY_TOOL_NAME) || !hasStudyCall(rows)) return rows
  const history = collectStudyReceipts(rows)
  const { available, checkpoints, receipts, truncated } = history
  if (!available || !checkpoints.some(({ result }) => (result as { status?: string }).status === 'planned')) return rows
  const latest = checkpoints.at(-1)!
  const { status, action, repair, restart, issues, readBack } = latest.result as {
    status?: string, action?: string, repair?: { id?: unknown, reuse?: unknown }, restart?: { reason?: unknown }, issues?: unknown, readBack?: number,
  }
  const pending = history.reviewPending !== undefined
  const canRepair = !pending && status === 'revise' && action === 'review' && typeof repair?.id === 'string' &&
    /^[a-f0-9]{24}$/.test(repair.id)
  // The query loop uses array identity to keep a study active. A restricted
  // retry must retain a pending file goal without offering file operations.
  const sources = studySources(receipts)
  const plan = checkpoints.find(verifiedStudyPlan)
  const planned = plan?.input as { purpose?: string, deliverable?: string } | undefined
  const originals = planned?.purpose === 'literature' && !truncated &&
    [...sources.values()].some(row => row.kind === 'read' && row.complete && row.sourceHash && usableForCheck(row))
  const document = originals && planned?.deliverable === 'document' && !retryStudy && !discardedWrite ? plan : undefined
  const write = document && receipts.findLast(row => row.started > document.index &&
    (row.kind === 'write' || /^mcp__.+__write$/.test(row.tool)))
  const nextFile = fileStep(history, tools, { remaining, recovering, discardedWrite, sources })
  const accepted = !pending && action === 'review' && (status === 'reviewed' || status === 'partial')
  const changed = accepted && receipts.some(row => row.index > latest.started)
    ? changedReviewPositions(rows, history, sources) : []
  const reviewed = accepted && !changed.length
  // A literature review can validate the sources before a long write. It
  // cannot validate a later report. Keep the normal save/readback machinery
  // authoritative for drafts, denied operations and incomplete files.
  const beforeWrite = document && nextFile && !nextFile.blocked && !write && !pending && !recovering &&
    !checkpoints.some(row => (row.input as { action?: string }).action === 'stage')
  const roomForBoth = remaining === undefined || remaining >= 5 // evidence, write, readback, report review, answer
  const evidenceFirst = beforeWrite && roomForBoth && !checkpoints.some(row => (row.input as { action?: string }).action === 'review')
  const repairFirst = beforeWrite && (changed.length > 0 || (action === 'review' && status === 'revise'))
  // Use the existing request, before the model substitutes an inventory
  // summary for a requested measurement. Leave room for an actual file if
  // one was requested. A failed operation, active correction or earlier test
  // always retains its own recovery path.
  const ready = planned?.purpose === 'analysis' && !truncated && !pending && !recovering &&
    !retryStudy && !discardedWrite && !nextFile?.blocked && !history.reviewFailures?.length &&
    (remaining === undefined || remaining >= (nextFile ? 5 : 3)) &&
    checkpoints.every(entry => entry === plan || (entry === latest && action === 'compare' && status === 'compatible') ||
      ((entry.input as { action?: string }).action === 'inspect' &&
        ['working', 'idle'].includes((entry.result as { status: string }).status))) &&
    receipts.every(r => r.state === 'ok' && r.kind !== 'write' && r.kind !== 'delegate' && r.kind !== 'command') &&
    requestsAnalysis(currentPrompt(rows)) && pairedCalls(rows, history)
  const bound = ready && action === 'compare' ? checkedTable(rows, history, sources) : undefined
  const tables = ready && action !== 'compare' ? [...sources.values()].reverse().filter(t => t.kind === 'read' && t.complete)
    .slice(0, 3).filter(measuredTable) : []
  const file = evidenceFirst || repairFirst || bound || tables.length ? undefined : nextFile
  const compactDocument = beforeWrite && !!file && (remaining === undefined || remaining >= 4)
  const laterWrite = reviewed && write?.state === 'ok' && write.index > latest.started
  if (remaining !== 1 && !file && reviewed && !laterWrite) return rows
  const review = remaining !== 1 && (!reviewed || laterWrite) && (!file || (file.blocked && !retryStudy))
  // A checked script may predate an inspection or review. Resolve the full
  // bounded history before selecting only new receipt metadata for display.
  const recent = [...sources.values()].filter(r => r.index > latest.index).slice(-8)
    .map(row => {
      const eligible = usableForCheck(row)
      return [row.id, row.kind, row.sourceHash, eligible ? 'usable' : row.state === 'ok' ? 'context only' : row.state]
        .filter(Boolean).join(' ')
    })
  const previous = checkpoints.at(-2)
  const restartReview = !pending && status === 'revise' && action === 'review' &&
    (restart?.reason === 'resume' || restart?.reason === 'objectives' || restart?.reason === 'references')
  const repeated = !restartReview && !pending && !recent.length && [previous, latest].every(entry => {
    const result = entry?.result as { action?: string, status?: string } | undefined
    return result?.action === 'review' && result.status === 'revise'
  })
  const improving = review && repeated && canRepair && !truncated && !file && !retryStudy && !recovering &&
    !discardedWrite && remaining !== undefined && remaining > 3 && fewerReviewIssues(history)
  // A reasoning-only cutoff after reading papers often leaves no assessment.
  // Narrow only the first restart. Never repeat an interrupted action, alter
  // the tool set or add source text to a reminder.
  const last = rows.at(-1)
  const checkingOriginals = originals && !retryStudy && !discardedWrite && !pending &&
    ((review && !file) || compactDocument)
  const compactReview = checkingOriginals && recovering && action !== 'review' &&
    last?.type === 'user' && last.isMeta && parts(last)[0]?.text === studyRestart
  const revising = review && !pending && !restartReview && !recovering && !retryStudy && !file &&
    !discardedWrite && !truncated && action === 'review' && status === 'revise' && Array.isArray(issues)
  const freshPlan = action === 'plan' && status === 'planned' && !pending && !file && !truncated &&
    !recovering && !retryStudy && !discardedWrite && (remaining === undefined || remaining > 3) &&
    latestStep(rows, latest.index) && plan === latest
  const deliveryStep = remaining === 1 && !file && !retryStudy && !discardedWrite &&
    !truncated && latestStep(rows, latest.index)
  const lastReview = deliveryStep && reviewed
  const unresolved = deliveryStep && !pending && !recovering && action === 'review' && status === 'revise'
  const prompt = (freshPlan || lastReview) && currentPrompt(rows)
  const indexed = !retryStudy && (remaining === 1 || action === 'series') && checkpoints.some(entry => {
    const result = entry.result as { action?: string, status?: string, statistics?: { points?: unknown } }
    return result.action === 'series' && result.status === 'computed' && !!result.statistics?.points
  })
  const text = [
    retryStudy
      ? 'Active ResearchStudy. The previous ResearchStudy call was truncated. Submit one short complete ResearchStudy call from scratch. Do not resume any partial input or repeat raw data.'
      : 'Active ResearchStudy. Keep each step short. Do not repeat raw data.',
    prompt && freshPlan && sourceGuidance(prompt),
    indexed && pointRowsNote,
    prompt && lastReview && readResearchIndex(prompt) && sourceReport,
    prompt && lastReview && empiricalHandoff(rows, history, prompt),
    discardedWrite && remaining === 1 && 'The last file call was truncated and discarded. State this first. Do not claim it was saved or run. Do not retry it.',
    remaining === 1 && file?.message,
    recent.length && 'New receipts in order: ' + recent.join(', ') + '.',
    truncated && 'Incomplete evidence window. Do not claim full coverage.',
    pending && missingReviewNote,
    changed.length && 'Reviewed evidence changed for plan positions ' + changed.join(', ') + '. ' +
      (remaining === 1 ? 'Disclose these unresolved findings and any affected reports. Do not use the previous verdicts.'
        : 'Use inspect to identify affected results. Recheck those and any dependent reports, keep independent results, then review again.'),
    reviewed && status === 'partial' && remaining === 1 && partialReviewNote,
    document && remaining === 1 && reviewed && !write &&
      'There is no document save receipt. Report the missing document separately from the evidence review.',
    remaining === 1 && reviewed && write?.state === 'ok' && !laterWrite && readBack === 0 &&
      'The evidence review included no file check. Report any separate readback and unresolved document checks.',
    laterWrite && 'The evidence review predates the file operation. Do not claim it checked the document.' +
      (remaining === 1 ? ' Disclose any unverified delivery.' : !file
        ? ' Review the findings against the saved text. Omit deliveries to include verified native Write/Read pairs. Disclose any missing file checks.' : ''),
    !retryStudy && remaining !== 1 && file && (compactDocument
      ? 'If requested and permitted, write one compact document. Give each essential finding or gap with its source, scope and limitation. ' +
        'Omit extended background and long quotations. Read back in full, review the saved version, then answer separately.'
      : beforeWrite
      ? 'There is too little time for separate write, readback, review and answer turns. Save only if ready and permitted. Disclose missing or unverified work.'
      : file.message),
    checkingOriginals && !recovering && action !== 'review' &&
      'Before synthesis, copy one short unique continuous body phrase exactly from each original, preserving signs and word breaks. Exclude page labels. For one paper per objective use verdict=inconclusive with a limitation and one basis. Omit check. If no evidence fits, use blocked without links.',
    revising && checkingOriginals && issues.some(issue => issue?.code === 'quote') &&
      'A suggested slice is only a locator. Check the original, then copy a shorter exact body phrase or drop the link and report the gap.',
    revising && issues.some(issue => issue?.code === 'dependent') &&
      (checkingOriginals
        ? canRepair && Array.isArray(repair?.reuse) && issues.some(issue => issue?.code === 'identity' && !issue.link)
          ? 'For each listed single-source excerpt, use only id, verdict=inconclusive, claim, limitation and reuse=basis. Do not supply basis or check. Preserve disagreements within the paper.'
          : 'Two passages from one paper are not independent. For a single original use only id, verdict=inconclusive, claim, limitation and one verified basis. Omit check.'
        : 'Distinguish arithmetic checks from independent replication. For one sample retain a verified basis, use inconclusive with the limitation and omit the dependent check.'),
    review && repeated && (improving
      ? 'Fewer issues remain. Check the flagged evidence against the original source or calculation. Reuse a paper link only if listed in repair.reuse. If still unverified, omit it and state the gap.'
      : 'Do not repeat the same review. Remove every invalid link even when lowering a verdict. Retain the other objectives. Use inconclusive with a verified basis and a limitation, or blocked with only a limitation when no evidence fits. Then deliver. If a check still fails, disclose the failure.'),
    review && !pending && !restartReview && !repeated && (status === 'revise' || status === 'incompatible' || status === 'incomplete' || status === 'conditional') &&
      (file?.blocked ? 'Qualify the result or mark blocked.' : 'Address the issues, repair and rerun if possible. Otherwise qualify or mark blocked.'),
    remaining && remaining > 1 && String(remaining) + ' model turns left including this one. Reserve one for delivery.',
    remaining && remaining > 1 && remaining <= 3 && 'Finish now with short, separate calls. Keep only essential findings, limitations and reproducible steps. Avoid long reasoning and code dumps.',
    unresolved && 'The review still needs corrections. Start with the shortest complete answer, one sentence per objective. ' +
      'Keep each finding or counterexample with its verified source or the specific gap. Omit process details and do not redo the review.',
    remaining === 1 ? 'Give a concise final answer now. Write without tools using only results already obtained. Lead with the findings and limitations. State the latest review status. Never imply a failed or missing review passed.'
      : !review ? undefined
      : bound ? 'Only metadata was compared. Use ResearchStudy action=analyze on its original table ' + bound +
        ' for the same objective. Keep the declared test and any contrary result. Report a mismatch if the columns cannot be aligned.'
      : tables.length ? 'Use ResearchStudy to compute before review. Original table source IDs: ' + tables.map(t => t.id).join(', ') +
        '. For a time series use action=series. Use series.where to select a single object or run in a mixed table, series.at for readings and series.change for a difference over time. For paired data use analyze. ' +
        'A file summary or excerpt cannot check a calculation. Cite the resulting metric, retain one-sample limits, or identify the exact mismatch if neither test applies. Only save a file if requested.'
      : evidenceFirst ? 'Review the evidence before drafting. Once the necessary originals are available, make one short ResearchStudy review now. ' +
        'Cover each plan ID once. Use deliveries: [] for this evidence check only. Match each phrase to its original receipt, title and identifier. ' +
        'Keep separate turns for writing, readback, reviewing the document and answering.'
      : pending ? 'Do not retry a refused operation. For a permitted correction submit one complete review. ' +
        'Review all objectives with one assessments entry per plan ID (id, verdict, claim). Each basis or check is one object ' +
        'with a 24-character receipt ID (id) and a verbatim quote, calculation metric or observation. ' +
        'If evidence is missing, use blocked with a specific limitation and omit unavailable links.'
      : restartReview ? 'Submit one complete review now without resume. Use every ID in restart.required exactly once. Keep valid evidence. For missing tests give a blocked assessment with a specific limitation.'
      : canRepair ? 'Use one short review with resume set to the latest repair.id. Send just the flagged replacement rows. Cover repair.replace exactly. Omit deliveries and kept rows. Set reuse only for a listed repair.reuse side and omit that side. All retained evidence will be checked again.'
      : compactReview ? 'Make one compact literature review now. Cover each plan ID once. Start with one short exact body phrase from an original and its matching title and identifier. Use inconclusive with a limitation for a single source. For untested objectives use blocked with the specific gap and no links. Save synthesis for the answer.'
      : remaining === 2 ? lastReviewNote
      : repeated ? 'Use a short correction or finish with the gaps. Omit unverified records.'
      : 'Use inspect if needed. Call review before delivery. Cite only located sources, never guessed bibliographic details.',
  ].filter(Boolean).join(' ')
  const context = remaining === 1 && reviewed && !retryStudy && !discardedWrite ? finalReportRows(rows, history) : rows
  return [...context, createUserMessage({ isMeta: true, content: '<system-reminder>\n' + text + '\n</system-reminder>' })]
}
