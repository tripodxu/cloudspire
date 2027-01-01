import { fingerprint, isRecallPrompt, parts } from '../../services/research/context/history.js'
import type { ReviewedAssessment } from './study.js'
import type { Message } from '../../types/message.js'
import { collectStudyReceipts } from './receipts.js'
import { currentStudyReview, verifiedStudyPlan } from './publications.js'
import { paperFacts } from './paperScope.js'
import { partialReportTitles } from './reportNotes.js'
import { measurementDimension } from './measurements.js'
import { passageLines, studySources, type StudySources, usable } from './sources.js'

type History = ReturnType<typeof collectStudyReceipts>

// Only on a terminal response, never in the request loop. Recompute from the
// original prefix. This is a pure review, with no provider, tool or file I/O.
export function replayLatestReview(rows: readonly Message[], history: History, start: number) {
  if (!history.available || history.truncated || history.reviewPending !== undefined ||
      history.checkpoints.length > 32) return
  const check = history.checkpoints.findLast(row => row.index > start &&
    !['inspect', 'stage'].includes(String((row.input as { action?: string }).action)))
  if (!check || check.started <= start || history.receipts.some(r => r.index > check.started) ||
      history.checkpoints.some(r => r !== check && r.started === check.started)) return
  // Loading the action schema earlier would run it during query initialization.
  const { studyInvocation, runStudyAction } = require('./study.js') as typeof import('./study.js')
  const input = studyInvocation.safeParse(check.input)
  if (!input.success || input.data.action !== 'review') return
  const replay = runStudyAction(input.data, rows.slice(0, check.started))
  if (fingerprint(replay) === fingerprint(check.result)) return replay
}

export function reviewLabels(text: string) {
  if (/[ぁ-ヿ]/u.test(text)) return {
    lang: 'ja', title: partialReportTitles['ja'], lead: '要旨のみ、本文未確認',
    filePending: '依頼されたファイルの納品は未確認です。',
    limits: '最終報告は未完了です。目標は計画順、資料は全文の読込順です。L は原文の行です。判定は今回の確認範囲に限ります。',
    revise: '確認の修正が必要です', sourceFix: '原資料と引用箇所を再確認してください。',
    testFix: '指標、範囲と検証条件を再確認してください。', next: '次の確認', blockedNext: '不足する原資料や検証結果を補ってください。',
    uncertainNext: '条件を揃え、独立した資料で再検証してください。', counterNext: '反証を残し、対象と期間を揃えて再検証してください。',
    repeatNext: '別の標本で同じ判定が再現するか確かめてください。',
    contradicts: '反対資料候補', supports: '支持資料候補', background: '背景', incomparable: '比較不可',
    calculation: '計算', row: '行', files: '再読確認済みのファイル', program: '実行出力', excerpt: '引用箇所',
    diagnostic: '探索的',
    note: '最終報告は未提出です。以下は確認時の判定と本文の位置です。目標は計画順、資料は全文を読み終えた順（再読を含む）、L は 1 から始まる原文の行番号です。',
    objective: '目標', source: '資料', scope: '範囲', supported: '支持', refuted: '反証', inconclusive: '未確定', blocked: '確認不能',
  }
  if (/[가-힣]/u.test(text)) return {
    lang: 'ko', title: partialReportTitles['ko'], lead: '초록만 확인, 본문 미확인',
    filePending: '요청한 파일의 전달은 확인되지 않았습니다.',
    limits: '최종 보고서가 완성되지 않았습니다. 목표는 계획 순서, 자료는 전체를 읽은 순서입니다. L은 원문 줄입니다. 판정은 이번 검토 범위에 한정됩니다.',
    revise: '검토 수정 필요', sourceFix: '원자료와 인용 위치를 다시 확인하세요.',
    testFix: '지표, 범위 및 검증 조건을 다시 확인하세요.', next: '다음 단계',
    blockedNext: '누락된 원자료 또는 검사 결과를 보충하세요.', uncertainNext: '조건을 맞추고 독립 자료로 재검증하세요.',
    counterNext: '반례를 남기고 대상과 기간을 맞춰 재검증하세요.', repeatNext: '다른 표본에서 같은 결론이 재현되는지 검증하세요.',
    contradicts: '반대 근거 후보', supports: '지지 근거 후보', background: '배경', incomparable: '비교 불가',
    calculation: '계산', row: '행', files: '다시 읽어 확인한 파일 수', program: '실행 출력', excerpt: '발췌',
    diagnostic: '탐색적',
    note: '최종 보고서는 전달되지 않았습니다. 검토 당시의 판정과 본문 위치입니다. 목표는 계획 순서, 자료는 다시 읽기를 포함한 전체 읽기 완료 순서입니다. L은 1부터 시작하는 원문 행 번호입니다.',
    objective: '목표', source: '자료', scope: '범위', supported: '지지', refuted: '반박', inconclusive: '근거 부족', blocked: '검토 불가',
  }
  if (/[論驗證據]/u.test(text)) return {
    lang: 'zh-TW', title: partialReportTitles['zh-TW'], lead: '僅有摘要，正文未核',
    filePending: '未確認所要求的檔案已交付。',
    limits: '最終報告未完成。判定僅限本輪複核。目標按計畫順序，來源按完整讀入順序，L 為原文行號。',
    revise: '複核待更正', sourceFix: '重新核對原件、引文和定位。',
    testFix: '重新核對指標、適用範圍和檢驗條件。', next: '下一步', blockedNext: '補足缺失的原始證據或檢驗記錄。',
    uncertainNext: '在相同條件下增加獨立檢驗。', counterNext: '保留反例，對齊研究對象、時段和方法後再檢驗。',
    repeatNext: '用另一組樣本檢驗判斷能否重現。',
    contradicts: '候選反證', supports: '候選支持證據', background: '背景', incomparable: '不可比',
    calculation: '計算', row: '資料行', files: '已回讀核對的檔案數', program: '執行輸出', excerpt: '摘錄',
    diagnostic: '探索性',
    note: '最終報告未交付。以下僅列複核時的判定與正文位置。目標按計畫順序，來源按本輪完整讀入原件的順序編號（含重讀）。L 為原文行號，從 1 起。',
    objective: '目標', source: '來源', scope: '範圍', supported: '支持', refuted: '反駁', inconclusive: '證據不足', blocked: '受阻',
  }
  if (/\p{Script=Han}/u.test(text)) return {
    lang: 'zh-CN', title: partialReportTitles['zh-CN'], lead: '仅有摘要，正文未核',
    filePending: '未确认所请求的文件已交付。',
    limits: '最终报告未完成。判定仅限本轮复核。目标按计划顺序，来源按完整读入顺序，L 为原文行号。',
    revise: '复核待更正', sourceFix: '重新核对原件、引文和定位。',
    testFix: '重新核对指标、适用范围和检验条件。', next: '下一步', blockedNext: '补足缺失的原始证据或检验记录。',
    uncertainNext: '在相同条件下增加独立检验。', counterNext: '保留反例，对齐研究对象、时段和方法后再检验。',
    repeatNext: '用另一组样本检验判断能否重现。',
    contradicts: '候选反证', supports: '候选支持证据', background: '背景', incomparable: '不可比',
    calculation: '计算', row: '数据行', files: '已回读核对的文件数', program: '运行输出', excerpt: '摘录',
    diagnostic: '探索性',
    note: '最终报告未交付。以下仅列复核时的判定与正文位置。目标按计划顺序，来源按本轮完整读入原件的顺序编号（含重读）。L 为原文行号，从 1 起。',
    objective: '目标', source: '来源', scope: '范围', supported: '支持', refuted: '反驳', inconclusive: '证据不足', blocked: '受阻',
  }
  return {
    lang: 'en', title: partialReportTitles['en'], lead: 'Abstract only, body unverified',
    filePending: 'Delivery of the requested file has not been confirmed.',
    limits: 'The final report is incomplete. Decisions apply only to this review. Objectives follow plan order, sources follow full reads and L marks original text lines.',
    revise: 'Review corrections needed',
    sourceFix: 'Check the originals, quotations and source locations.',
    testFix: 'Recheck the metric, scope and test conditions.', next: 'Next check',
    blockedNext: 'Obtain the missing original evidence or test record.',
    uncertainNext: 'Run an independent check under the same conditions.',
    counterNext: 'Keep the counterexample and match populations, periods and methods before retesting.',
    repeatNext: 'Test reproducibility on a different sample.',
    contradicts: 'proposed counterevidence', supports: 'proposed support',
    background: 'background', incomparable: 'incomparable', calculation: 'Calculation',
    row: 'row', files: 'Files verified by read-back', program: 'Run output', excerpt: 'Excerpt',
    diagnostic: 'exploratory',
    note: 'Final report not delivered. These are the review decisions and body locations. Objectives follow plan order. Sources follow full reads completed this turn, including rereads. L counts original text lines from 1.',
    objective: 'Objective', source: 'Source', scope: 'scope', supported: 'supported', refuted: 'refuted', inconclusive: 'inconclusive', blocked: 'blocked',
  }
}

export function lineRange({ line, endLine }: { line?: unknown, endLine?: unknown }) {
  if (typeof line !== 'number' || typeof endLine !== 'number' || !Number.isSafeInteger(line) ||
      !Number.isSafeInteger(endLine) || line < 1 || endLine < line) return
  return line === endLine ? 'L' + line : 'L' + line + '–' + endLine
}

type Labels = ReturnType<typeof reviewLabels>
type CheckedLink = ReviewedAssessment['links'][number]

// Display only dimensions classified by paperFacts. Never interpolate the model's
// claim, source path, quoted prose, bibliography or requested tool input.
const names: Record<string, readonly string[]> = {
  event: ['单场', '單場', '単一事例の', '단일 사례', 'per-event'],
  daily: ['日', '日', '日', '일', 'daily'],
  rolling: ['滚动', '滾動', '移動', '이동', 'rolling'],
  hourly: ['小时', '小時', '時間', '시간', 'hourly'],
  forecast: ['预报', '預報', '予報', '예보'],
  reanalysis: ['再分析', '再分析', '再解析', '재분석'],
  issue: ['起报', '起報', '初期時刻', '발표 시각', 'issue time'],
  valid: ['有效时间', '有效時間', '対象時刻', '유효 시각', 'valid time'],
  rainfall: ['降水量', '降水量', '降水量', '강수량'],
  evaporation: ['蒸发或蒸散', '蒸發或蒸散', '蒸発・蒸発散', '증발·증발산'],
  runoff: ['径流', '徑流', '流出', '유출'],
  air: ['气温', '氣溫', '気温', '기온', 'air temperature'],
  soil: ['土温', '土溫', '地温', '지온', 'soil temperature'],
  sea: ['海表温度', '海表溫度', '海面水温', '해수면 온도', 'sea surface temperature'],
  gust: ['阵风', '陣風', '突風', '돌풍'],
  wind: ['风速', '風速', '風速', '풍속', 'wind speed'],
  humidity: ['相对湿度', '相對濕度', '相対湿度', '상대 습도', 'relative humidity'],
  pressure: ['气压', '氣壓', '気圧', '기압'],
  mean: ['均值', '均值', '平均', '평균'],
  median: ['中位数', '中位數', '中央値', '중앙값'],
  max: ['最大', '最大', '最大', '최대'],
  min: ['最小', '最小', '最小', '최소'],
  sum: ['累计', '累計', '積算', '누적', 'accumulation'],
  observation: ['观测', '觀測', '観測', '관측'],
  derived: ['推算或模拟', '推算或模擬', '推定・計算', '추정·계산', 'derived'],
  point: ['站点', '測站', '観測点', '지점', 'station'],
  grid: ['格点', '格點', '格子点', '격자'],
  area: ['区域', '區域', '領域', '영역', 'area'],
  instantaneous: ['瞬时', '瞬時', '瞬時', '순간'],
  accumulation: ['累计', '累計', '積算', '누적'],
  baseline: ['基线', '基線', '基準', '기준'],
  candidate: ['候选', '候選', '候補', '후보'],
  sampling: ['采样间隔', '採樣間隔', '標本間隔', '표본 간격', 'sampling interval'],
  gap: ['事件间隔', '事件間隔', '事例間隔', '사례 간격', 'event gap'],
  duration: ['历时', '歷時', '継続時間', '지속 시간'],
  window: ['时间窗', '時間窗', '時間窓', '시간 창', 'time window'],
}

const units: Record<string, string> = { minutes: 'min', '°c': '°C', pa: 'Pa', hpa: 'hPa', k: 'K', 'mm/d': 'mm/day' }
const quantities: Record<string, string[]> = {
  temperature: ['air', 'sea', 'soil'], speed: ['wind', 'gust'], pressure: ['pressure'],
  length: ['rainfall', 'evaporation', 'runoff'], 'depth-rate': ['rainfall', 'evaporation', 'runoff'],
  fraction: ['humidity'],
}

// The coordinate is stored in Pa or mm by numericLevel. Its physical
// dimension is independent of the quantity observed at that level.
function layer(level?: string) {
  if (!level) return
  const [kind, coordinate] = level.split(':')
  if (kind === 'pressure') return Number(coordinate) / 100 + ' hPa'
  if (kind === 'height') return Number(coordinate) / 1000 + ' m'
}

function readings(link: CheckedLink, sources: StudySources, label: Labels) {
  const language = ['zh-CN', 'zh-TW', 'ja', 'ko', 'en'].indexOf(label.lang)
  const values = new Set<string>()
  for (const fact of paperFacts(link, sources)) {
    const { unit, role, variable, origin, model, population, statistic, support, period } = fact
    const { low, high } = fact.time ?? fact
    const symbol = fact.time?.unit ?? units[unit] ?? unit
    const duration = unit === 'minutes'
    if (duration ? !role : !variable || !quantities[measurementDimension(symbol) ?? '']?.includes(variable)) continue
    const name = (key?: string) => key && (names[key]?.[language] ?? key)
    const qualifiers: (string | undefined)[] = []
    if (!duration) {
      if (period) {
        const date = (instant: number) => new Date(instant).toISOString().slice(0, period.dateOnly ? 10 : 19) +
          (period.dateOnly ? '' : 'Z')
        qualifiers.push(name(period.role), date(period.start) + (period.start === period.end ? '' : '–' + date(period.end)))
      }
      if (fact.interval) qualifiers.push(fact.interval.low + ' ' + fact.interval.unit)
      qualifiers.push(layer(fact.level))
    }
    const keys = duration ? [role, statistic] : [fact.product ?? origin, model, population,
      support, statistic, fact.aggregation, variable]
    const terms = new Set(keys.map(name).filter(Boolean))
    const noun = [...terms].join(label.lang === 'en' || label.lang === 'ko' ? ' ' : '')
    const value = String(low) + (high !== undefined ? '–' + high : '')
    values.add([...qualifiers, noun, value, symbol].filter(Boolean).join(' '))
  }
  return [...values].slice(0, 3).join(' · ') + (values.size > 3 ? ' …' : '')
}

function corrections(label: Labels, ids: string[], issues: { objective?: string, code: string }[]) {
  const lines = new Set<string>()
  for (const issue of issues) {
    const index = issue.objective ? ids.indexOf(issue.objective) : -1
    const action = ['source', 'quote', 'identity', 'citation'].includes(issue.code) ? label.sourceFix : label.testFix
    lines.add('- ' + (index < 0 ? '' : label.objective + ' ' + (index + 1) + ' · ') + action)
  }
  if (lines.size) return ['**' + label.revise + '**', ...lines].join('\n\n')
}

function checkedReport(rows: readonly Message[]) {
  const history = collectStudyReceipts(rows)
  const plan = history.available && history.checkpoints.find(verifiedStudyPlan)
  if (!plan || (plan.input as { purpose: string }).purpose === 'design') return
  const replay = replayLatestReview(rows, history, plan.index)
  if (!replay) return
  const user = rows.findLast(isRecallPrompt)
  const text = user ? parts(user).find(part => part.type === 'text')?.text ?? '' : ''
  const label = reviewLabels(text)
  const ids = (plan.result as { objectives: string[] }).objectives
  if (replay.status === 'revise' && Array.isArray(replay.issues)) return corrections(label, ids, replay.issues)
  const review = currentStudyReview(history, plan.index)
  if (!review || review.status !== replay.status || !Array.isArray(replay.assessments)) return
  const readBack = typeof replay.readBack === 'number' ? replay.readBack : 0
  const fileRequested = !!(plan.input as { deliverable?: string }).deliverable

  const sources = studySources(history.receipts)
  const documents = new Map<string, number>()
  for (const item of sources.values()) {
    if (item.kind === 'read' && item.complete && item.sourceHash) documents.set(item.id, documents.size + 1)
  }
  const calculations = new Map<string, number>()
  for (const entry of history.checkpoints) {
    const result = entry.result as { status?: string, id?: string }
    if (result.status === 'computed' && result.id) calculations.set(result.id, calculations.size + 1)
  }
  function evidence(link: CheckedLink) {
    if (link.via === 'paper') {
      const source = documents.get(link.id)
      const body = lineRange(link)
      if (!source || !body || link.section !== 'body') return
      const scope = typeof link.scope === 'object' && lineRange(link.scope)
      const context = scope ? (label.lang === 'en' ? ' (scope ' + scope + ')' : '（' + label.scope + ' ' + scope + '）') : ''
      return [label.source + ' ' + source + ' ' + body + context,
        link.relation && label[link.relation], readings(link, sources, label)].filter(Boolean).join(' · ')
    }
    if (link.via === 'calculation' || link.via === 'observation') {
      const index = calculations.get(link.id)
      if (!index || !link.metric || !Number.isFinite(link.value)) return
      return [label.calculation + ' ' + index, link.scope === 'diagnostic' && label.diagnostic,
        link.row !== undefined && label.row + ' ' + link.row, link.utc,
        link.metric + ' = ' + link.value].filter(Boolean).join(' · ')
    }
    if (link.via === 'excerpt' && link.paper === 'located' && link.section === 'abstract') return label.lead
    if (link.via === 'program' && link.outputLine) return label.program + ' L' + link.outputLine
    const source = documents.get(link.id)
    if (link.via === 'excerpt' && !link.paper && source) {
      // Raw excerpts store offsets, not bibliographic proof. Only the replay
      // above may supply them. Never reopen a path or quote the rejected text.
      const original = sources.get(link.id)
      const { start, end } = link
      if (!original?.complete || !usable(original) || start === undefined || end === undefined ||
          start < 0 || end <= start || end > original.text.length) return
      const location = lineRange(passageLines(original.text, start, end))
      if (!location) return
      return label.excerpt + ' · ' + label.source + ' ' + source + ' ' + location
    }
  }

  const report = ['**' + label.title + '**', label.limits]
  // These are the results of runStudyAction above, not parsed transcript fields.
  const assessments = replay.assessments as ReviewedAssessment[]
  for (const [i, id] of ids.entries()) {
    const row = assessments.find(item => item.id === id)
    if (!row) return
    const facts = row.links.map(evidence)
    if (facts.some(item => !item)) return
    const counter = row.verdict === 'refuted' || row.links.some(link => link.relation === 'contradicts')
    const next = row.verdict === 'blocked' ? label.blockedNext : counter ? label.counterNext
      : row.verdict === 'inconclusive' ? label.uncertainNext : label.repeatNext
    const heading = '**' + label.objective + ' ' + (i + 1) + ' · ' + label[row.verdict] + '**'
    report.push([heading, ...facts.map(line => '- ' + line), '- ' + label.next + ' · ' + next].join('\n'))
  }
  if (readBack) report.push(label.files + ' · ' + readBack)
  if (fileRequested && !readBack) report.push(label.filePending)
  return report.join('\n\n')
}

export function interruptedStudyReport(rows: readonly Message[]): string | undefined {
  try { return checkedReport(rows) } catch {
    // A malformed or unavailable receipt must never mask the terminal error.
    return undefined
  }
}
