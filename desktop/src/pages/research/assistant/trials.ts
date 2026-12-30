import { ensureLocaleLoaded, translate, type TranslationKey } from '@/i18n/catalog'
import { getDesktopHost } from '@/lib/desktopHost'
import { inspectLocalTable, type LocalTableSummary } from './localTable'
import type { QualitySelection } from './tableConditions'
import { rainBoundary, tableReportRequest } from './intent'
import { requestsPoint } from './tableScope'
import { localTrialBudget } from '@/pages/research/brainstorm/localTrialBudget'
import type { LocalTrial, RunInput } from '@/pages/research/brainstorm/client'
import { MAX_EVIDENCE_CHARS } from '../../../../../src/shared/research'
import { localTrialSchema, trialInstant } from '../../../../../src/shared/researchLocalTrial'

export class AssistantTrialError extends Error {
  constructor(readonly key: TranslationKey) {
    super(key)
    this.name = 'AssistantTrialError'
  }
}

const needs = () => new AssistantTrialError('research.assistant.trialNeeds')
const failed = () => new AssistantTrialError('research.brainstorm.trialInput.fileFailed')
const limit = () => new AssistantTrialError('research.brainstorm.trialInput.fileLimit')
const rainHeader = 'end_time,amount_mm'
const pairedHeader = 'issue_time,valid_time,unit,obs,baseline,candidate'
const hour = 3_600_000

// Parameters come only from the user's question. In particular, an amount
// described in a paper or in an input row is not a proposed decision rule.
function rainThreshold(question: string) {
  const durations = question.matchAll(/(\d+)[-\s]*(?:小时|小時|時間|시간|h(?:ours?)?)\s*(?:累计|累積|積算|누적|降雨|降水|rainfall)/giu)
  if (Array.from(durations).some(match => Number(match[1]) !== 24)) throw needs()
  const amounts = Array.from(question.matchAll(/(?<![\w.+−-])(\d+(?:\.\d{1,3})?)\s*(?:mm|毫米|ミリメートル|밀리미터)(?![a-z\d/·⁻]|\s*\/)/giu))
  if (amounts.length !== 1) throw needs()
  const amount = amounts[0]!
  const before = question.slice(0, amount.index).trim()
  const after = question.slice(amount.index! + amount[0].length).trim()
  if (!rainBoundary(before, after)) throw needs()
  const threshold = Number(amount[1])
  if (threshold <= 0) throw needs()
  return threshold
}

// Only a complete, single paired declaration is unambiguous. In particular a
// proposed MAE improvement in mm is not a rainfall threshold.
function pairedParameters(question: string) {
  const line = question.trim().split(/\r?\n/).pop()!.trim()
  const parts = line.replace(/^(?:本机复算|本機重算|Local trial|ローカル再計算|로컬 재계산)\s*[:：]\s*/i, '').split(/\s*[;；]\s*/)
  if (parts.length !== 3 || question.match(/MAE/gi)?.length !== 1) throw needs()
  const gain = /^MAE(?:\s*(?:降低量|改善幅|감소량)| reduction)\s*(?:≥|>=)\s*(\d+(?:\.\d{1,3})?)\s+(\S+)$/i.exec(parts[0]!)
  const pairs = /^(\d+)\s*(?:[对對]\s*[，,]\s*每|pairs every|組[、,]|쌍,)\s*(\d+)\s*(?:小时|小時|h|時間間隔|시간 간격)$/i.exec(parts[1]!)
  const end = /^(?:截至\s*|(?:end|終了|종료)\s+)(\S+)$/i.exec(parts[2]!)
  if (!gain || !pairs || !end) throw needs()
  return {
    version: 1, method: 'paired-mae', threshold: Number(gain[1]), unit: gain[2],
    count: Number(pairs[1]), stepHours: Number(pairs[2]), endTime: end[1]!,
  } as const
}

function trialParameters(question: string) {
  // The trial protocol has no numeric exclusion field. Do not silently
  // score the original rows if the request changes their eligibility.
  const before = /(?:缺[测測失](?:值|[码碼])?|排除|剔除|去掉|忽略|跳[过過]|\b(?:missing(?: codes?| values?)?|exclude|omit|ignore|skip)\b)\s*(?:[改设設]?[为為]|[是:=：]|is|are)?\s*[+−-]?\.?\d/iu
  const after = /\d\s*(?:是|[为為]|表示|代表|当作|作[为為]|is|as)\s*(?:缺[测測失]|missing)/iu
  if (before.test(question) || after.test(question)) {
    throw new AssistantTrialError('research.assistant.tableUnsupported')
  }
  if (/MAE/i.test(question)) return pairedParameters(question)
  const times = Array.from(question.matchAll(/\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)(?![\w:+-])/g))
  const specified = /截至|截止|\bend(?:ing)?\b|終了|종료|\d{4}-\d\d-\d\dT/i.test(question)
  const time = times[0]
  if (times.length > 1 || (!time && specified)) throw needs()
  if (time && /(?:从|從|自|起始|开始|開始|from|start)\s*[:：]?\s*$/i.test(question.slice(0, time.index))) throw needs()
  return { version: 1, method: 'rain-24h', threshold: rainThreshold(question), endTime: time?.[0] } as const
}

// Only infer a window when there is exactly one consecutive set of 24
// hourly end stamps. Never coerce amounts, sort input rows or fill gaps.
function uniqueEndTime(text: string) {
  const times = new Map<number, string>()
  for (const row of text.split(/\r?\n/).slice(1)) {
    const stamp = row.split(/[,\t]/, 1)[0]!.trim()
    const time = trialInstant(stamp)
    if (time !== null && time % hour === 0) times.set(time, stamp)
  }
  const ends = [...times.keys()].filter(time => {
    for (let i = 1; i < 24; i++) if (!times.has(time - i * hour)) return false
    return true
  })
  if (ends.length !== 1) throw needs()
  return times.get(ends[0]!)!
}

// Keep only the active comparison and its rules inside this local session.
// Re-read the original rows and check their digest on every turn.
export type TableMemory = Map<string, {
  digest: string; missingValues?: number[]; quality?: QualitySelection; comparison?: string
}>

// Resolve a short recheck inside the same byte-verified session. An explicit
// change of fields, filter, direction or scale must be parsed from scratch.
const repeatComparison = /^(?:[请請]|[帮幫]我|再|please\s+)?(?:[复復]核(?:一下)?(?:上面|[刚剛]才|上次|之前|上述|[这這]次)?的?[结結]果|(?:recheck|review|verify)\s+(?:the\s+)?(?:(?:last|previous|these)\s+)?results?(?:\s+above)?)[。.!]?$/iu

async function readTable(path: string, signal: AbortSignal, memory?: TableMemory) {
  const file = await getDesktopHost().files.readResearchFile(path).catch(() => null)
  signal.throwIfAborted()
  if (!file?.data || !/\.[ct]sv$/i.test(file.name)) throw failed()
  if (file.data.length > MAX_EVIDENCE_CHARS * 4) throw limit()
  let text: string
  let digest = ''
  try {
    const bytes = Uint8Array.from(atob(file.data), ch => ch.charCodeAt(0))
    // The local digest covers the original BOM and CRLF bytes.
    if (memory) {
      const hash = await crypto.subtle.digest('SHA-256', bytes)
      digest = btoa(String.fromCharCode(...new Uint8Array(hash)))
    }
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch { throw failed() }
  signal.throwIfAborted()
  if (memory?.size && memory.get(path)?.digest !== digest) throw new AssistantTrialError('research.brainstorm.changed')
  if (!text.includes('\n') || /["\0]/.test(text)) throw failed()
  const header = text.split(/\r?\n/, 1)[0]!.replace(/^\uFEFF/, '')
  const matches = (expected: string) => header === expected || header === expected.replaceAll(',', '\t')
  const method = matches(rainHeader) ? 'rain-24h' : matches(pairedHeader) ? 'paired-mae' : undefined
  if (/[\\/\0]/.test(file.name)) throw failed()
  return { name: file.name, text, method, digest }
}

function validatePaths(paths: string[], signal: AbortSignal) {
  signal.throwIfAborted()
  if (!paths.length || paths.some(path => !/\.[ct]sv$/i.test(path))) throw new AssistantTrialError('research.assistant.pathError')
  if (paths.length > 4) throw new AssistantTrialError('research.assistant.limit')
}

export type TableReportSource = { version: string, verify: () => Promise<boolean> }
export type LocalTable = LocalTableSummary & { name: string, report?: TableReportSource }

export function tableVersion(digest: string) {
  return Array.from(atob(digest), c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')
}

// Retain an opaque local check, not input text, a path or a runnable request.
// Even a later analysis of the same bytes owns a different selection record.
export function tableReportSource(memory: TableMemory, path: string, table: LocalTable, signal: AbortSignal): TableReportSource | undefined {
  const record = memory.get(path)
  if (!record || table.issue || table.calendar || table.change || table.point) return
  const check = table.triple ?? table.pair
  if (!check?.review?.verified || !check.statistics.paired) return
  const version = tableVersion(record.digest)
  const current = () => !signal.aborted && memory.get(path) === record
  return {
    version,
    async verify() {
      if (!current()) return false
      try {
        const file = await readTable(path, signal, memory)
        return current() && file.name === table.name
      } catch { return false }
    },
  }
}

export async function summarizeTables(paths: string[], question: string, signal: AbortSignal, memory?: TableMemory) {
  validatePaths(paths, signal)
  const tables: LocalTable[] = []
  const next: TableMemory = new Map()
  const delivery = tableReportRequest(question)
  const analysis = delivery?.analysis ?? question
  const repeat = repeatComparison.test(analysis.trim()) || delivery?.follow
  for (const path of paths) {
    signal.throwIfAborted()
    const { name, text, digest } = await readTable(path, signal, memory)
    try {
      const stored = memory?.get(path)
      const goal = stored?.comparison && repeat ? stored.comparison : analysis
      const summary = inspectLocalTable(text, goal, stored?.missingValues, stored?.quality)
      tables.push({ name, ...summary })
      next.set(path, { digest, missingValues: summary.missingValues?.slice(),
        quality: summary.issue === 'quality' ? 'unresolved' : summary.quality && structuredClone(summary.quality),
        // A failed point recheck must not become an automatic table comparison.
        comparison: summary.pair || summary.triple || summary.calendar || summary.change || requestsPoint(goal) ? goal : undefined })
    } catch {
      throw new AssistantTrialError('research.assistant.tableFormat')
    }
  }
  // Publish only after every selected file passed identity and format checks.
  if (memory) for (const [path, rule] of next) memory.set(path, rule)
  return tables
}

function trialQuestion(spec: LocalTrial, language: RunInput['language']) {
  return spec.method === 'rain-24h'
    ? translate(language, 'research.brainstorm.trialInput.rainQuestion', { threshold: spec.threshold })
    : translate(language, 'research.brainstorm.trialInput.pairedQuestion', {
      threshold: spec.threshold, unit: spec.unit === '1' ? translate(language, 'research.brainstorm.trialResult.unitless') : spec.unit,
    })
}

export async function prepareAssistantTrials(
  paths: string[], question: string, language: RunInput['language'], signal: AbortSignal, memory?: TableMemory,
): Promise<RunInput[]> {
  validatePaths(paths, signal)
  const params = trialParameters(question)
  const runs: RunInput[] = []
  await ensureLocaleLoaded(language)
  for (const path of paths) {
    signal.throwIfAborted()
    const { name, text, method } = await readTable(path, signal, memory)
    // Only trial evidence crosses into the research service. A local
    // inventory stays inside the renderer under the host's 12 KiB limit.
    if (text.length > MAX_EVIDENCE_CHARS) throw limit()
    if (!method) throw failed()
    if (method !== params.method) throw needs()
    const endTime = params.endTime ?? uniqueEndTime(text)
    const spec = localTrialSchema.safeParse({ ...params, endTime })
    const prior = runs[0]?.materials[0]?.localTrial
    if (!spec.success || (prior && trialInstant(prior.endTime) !== trialInstant(endTime))) throw needs()
    const title = name.length <= 120 && !/[\\/]/.test(name) ? name : translate(language, method === 'rain-24h'
      ? 'research.brainstorm.trialInput.rain' : 'research.brainstorm.trialInput.paired')
    runs.push({
      requestId: crypto.randomUUID(), question: trialQuestion(spec.data, language), language, strategy: 'batch',
      chosen: { online: false }, budget: { ...localTrialBudget },
      materials: [{ title, text, localTrial: spec.data }],
    })
  }
  return runs
}
