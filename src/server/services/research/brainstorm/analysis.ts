import type { EvidenceLink } from '../../../../shared/research.js'
import { researchDirections, researchLanguage } from '../../../../shared/researchLanguage.js'
import { normalized, sampleGroups, terms } from './artifacts.js'
import { comparable, observation } from './explorationObservations.js'
import type { Candidate, Quote, Report, RunInput, Work } from './contracts.js'
import type { Coverage } from './sources.js'

type Language = RunInput['language']

// Only analytical labels are translated. Extracted claims, metrics and quotes remain verbatim.
const copy = {
  zh: [...researchDirections.zh,
    '没有匹配的可回读原文', '来源覆盖不完整', '未给出对照条件或数据集', '缺少可比较的测量指标',
    '待对照', '个支持来源组', '存在反证', '尚无独立评审', '未找到反例不能排除反例', '未识别到成对的量化阈值'],
  'zh-TW': [...researchDirections['zh-TW'],
    '沒有符合的可讀原文', '來源涵蓋不完整', '未提供對照條件或資料集', '缺少可比較的測量指標',
    '待對照', '個支持來源群組', '存在反證', '尚無獨立評審', '未找到反例不能排除反例', '未識別出成對的量化閾值'],
  en: [...researchDirections.en,
    'No matching recoverable text', 'Incomplete coverage', 'No control conditions or dataset specified', 'No comparable metric identified',
    'Compare', 'supporting source groups', 'Counterevidence present', 'No independent critique yet', 'Counterexamples may exist outside this selection', 'No paired quantitative thresholds identified'],
  jp: [...researchDirections.jp,
    '参照可能な該当原文なし', '資料の網羅性が不十分', '対照条件またはデータセットが不明', '比較指標が不明',
    '比較候補', '件の支持情報源グループ', '反証あり', '独立評価なし', '選択範囲外に反例がある可能性', '定量的なしきい値の対を特定できません'],
  kr: [...researchDirections.kr,
    '읽을 수 있는 일치 원문 없음', '일부 자료 누락', '대조 조건이나 데이터 세트가 없음', '비교 지표가 없음',
    '비교 후보', '개 지지 출처 그룹', '반증 있음', '독립 평가 없음', '선택 범위 밖에 반례가 있을 수 있음', '정량적 임계값 쌍을 찾지 못함'],
} as const

const incomparable: Record<Language, string> = {
  zh: '有些结果的测量口径不同。先对齐变量、版本、时间窗、空间尺度和阈值，再比较方向。',
  'zh-TW': '部分結果的測量口徑不同。請先對齊變數、版本、時窗、空間尺度和閾值，再比較方向。',
  en: 'Some measurement definitions differ. Match variables, releases, time windows, spatial scales and thresholds before comparing directions.',
  jp: '測定条件が異なる結果があります。変数、版、時間帯、空間スケール、しきい値をそろえてから傾向を比較してください。',
  kr: '일부 결과의 측정 조건이 다릅니다. 변수, 버전, 시간 구간, 공간 규모, 임계값을 맞춘 뒤 방향을 비교하세요.',
}

const qualifiedFinding: Record<Language, string> = {
  zh: '部分结果带有限定，未自动判定变化方向。请核对原文中的证据和适用条件。',
  'zh-TW': '部分結果帶有限定，未自動判定變化方向。請核對原文中的證據和適用條件。',
  en: 'Some findings are qualified. Check the evidence and conditions in the original text before assigning a direction.',
  jp: '一部の結果には留保があり、変化の方向を判定していません。原文の根拠と適用条件を確認してください。',
  kr: '일부 결과는 조건이 있어 변화 방향을 판단하지 않았습니다. 원문의 근거와 적용 조건을 확인하세요.',
}

type Field = 'methods' | 'conditions' | 'metrics' | 'datasets' | 'versions' | 'limits'
const product = /\b(?:ERA5(?:[-‑ ]Land|T)?|(?:GPM\s+)?IMERG|IBTrACS|MERRA-2|CHIRPS|CMIP[56])\b/giu
const observable = /\b(?:temperature|rainfall|precipitation|wind\s+speed|humidity)\b|气温|氣溫|温度|风速|風速|降水|降雨|湿度|濕度/giu
const duration = /(?<!\w)\d+(?:\.\d+)?\s*(?:-?(?:hours?|hrs?|h|days?|minutes?|min)\b|小时|小時|時間|시간|分钟|分鐘|天)/u
const pressure = /\d+(?:\.\d+)?\s*-?hPa\b/u
const quantity = /[+\-−]?\d+(?:[.,]\d+)?/u
const rainfallUnit = /(?:mm(?:\s*(?:\/\s*h(?:rs?)?|h[−-]1))?\b|毫米(?:\/小时)?)/u
const otherUnit = /m\s*(?:\/\s*s|s[−-]1)\b|°\s*C\b|℃|米\/秒/u
const unit = new RegExp('(?:' + rainfallUnit.source + '|' + otherUnit.source + ')', 'u')
const eventLevel = /(?:threshold|cutoff|阈值|閾值|しきい値|임계값)\s*(?:of|at|为|為|[=:：])?\s*(?:[<>]=?|[≤≥])?|[<>]=?|[≤≥]/u
const threshold = new RegExp('(?:' + eventLevel.source + ')\\s*' + quantity.source + '(?:\\s*' + unit.source + ')?' +
  '|' + quantity.source + '\\s*' + unit.source + '\\s*(?:threshold|cutoff|阈值|閾值|しきい値|임계값)', 'iu')
const spatial = /\d+(?:\.\d+)?\s*(?:-?km\b|千米|公里|キロ|킬로미터)|\d+\s*[×x]\s*\d+(?=\s*(?:grid|pixels?|cells?|邻域|鄰域|格点|格點|近傍|격자))/iu
const clock = /(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:UTC|GMT)(?:[+−-]\d{1,2}(?::?\d{2})?)?/iu
const rainBounds = [
  ['>=', /不少[于於]|不低[于於]|至少|\b(?:at least|no less than)\b/iu],
  ['<=', /不超[过過]|不高[于於]|至多|\b(?:at most|no more than)\b/iu],
  ['>', /超[过過]|[高大多][于於]|\b(?:exceed(?:s|ed|ing)?|above|greater than|more than)\b/iu],
  ['<', /[低小少][于於]|\b(?:below|less than|lower than)\b/iu],
] as const
const rainBound = new RegExp('(?<words>' + rainBounds.map(([, pattern]) => pattern.source).join('|') + ')\\s*(' +
  quantity.source + '\\s*' + rainfallUnit.source + ')', 'giu')
const measurementCondition = new RegExp([rainBound, threshold, clock, spatial, duration, pressure].map(r => r.source).join('|'), 'giu')
const rainSubject = /(?:降[雨水]量?|雨量|\b(?:rainfall|precipitation)(?:\s+(?:is|was))?)\s*/u
const beforeRainBound = new RegExp(rainSubject.source + '$', 'iu')
const whenRain = new RegExp('\\bwhen\\s+(?=' + rainSubject.source + '(?:' + rainBound.source + '|' + threshold.source + '))', 'giu')

function isCondition(text: string, match: RegExpExecArray) {
  const words = match.groups?.words
  if (!words && !/^[<>≤≥]/u.test(match[0])) return true
  const before = text.slice(0, match.index)
  const rain = beforeRainBound.exec(before)
  const after = text.slice(match.index + match[0].length)
  if (rain && /^\s*的?\s*FSS\b/iu.test(after)) return true
  const reported = /(?:实测|观测|预报|预测|實測|觀測|預報|預測|observed|measured|forecast|predicted)\s*$/iu
  if (rain && reported.test(before.slice(0, rain.index))) return false
  if (!words || /(?:threshold|cutoff|阈值|閾值)\s*(?:of|at|为|為|[=:：])?\s*$/iu.test(before)) return true
  if (!rain) return false
  return /\bFSS\b[^.;。；，,]{0,60}$/iu.test(before) ||
    /^\s*(?:时|時)?\s*(?:[,，][^.;。；]{0,40})?FSS\b/iu.test(after)
}

function conditions(text: string) {
  // "When rainfall exceeds X, FSS increased" contains one condition, not the effect as well.
  const result = new Set(extract('conditions', /\bFSS\b/iu.test(text) ? text.replace(whenRain, '') : text))
  for (const phrase of calendarLabels(text).keys()) {
    if (result.size >= 8) break
    result.add(phrase)
  }
  for (const match of text.matchAll(measurementCondition)) {
    if (result.size >= 8) break
    if (isCondition(text, match)) result.add(match[0])
  }
  return [...result]
}

function symbolicRainBounds(text: string) {
  return text.replace(rainBound, (_, words: string, value: string) =>
    rainBounds.find(([, pattern]) => pattern.test(words))![0] + value)
}

const metric = /\b(?:RMSE|MAE|MSE|FSS|CRPS|Brier(?:\s+score)?|Rx1day|bias)\b|(?:气温|氣溫|温度|風速|风速|降水|降雨)?(?:偏差|均方根误差|均方根誤差|平均绝对误差)/giu
const reading = new RegExp(
  '(?:' + metric.source + ')(?:\\s*(?:is|was|of|为|為|是|[=:：])?\\s*' + quantity.source + '(?:\\s*' + unit.source + ')?)?' +
  '|' + quantity.source + '\\s*' + unit.source, 'giu',
)

const fields: Record<Field, RegExp> = {
  methods: /(?:method|approach|algorithm|intervention|technique|model|方法|手法|模型|算法|방식|방법)\s*[:：=]\s*([^;；。\n]{1,100})/giu,
  conditions: /(?:condition|control|baseline|setting|条件|條件|对照|基线|基準|조건|대조)\s*[:：=]\s*([^;；。\n]{1,100})|\b(?:under|when|compared (?:to|with))\s+([^.;\n]{2,100})/giu,
  metrics: /(?:metric|measure|指标|指標|지표)\s*[:：=]\s*([^;；。\n]{1,80})|(?:[-+]?\d+(?:[.,]\d+)?\s*(?:%|ms|s\b|MB\b|GB\b|fps|倍|秒)|\b(?:F1|AUC|accuracy|latency|throughput|recall|precision|BLEU|perplexity)\b|准确率|延迟|时延|召回率|精度|正確率|정확도)/giu,
  datasets: /(?:data\s*set|data|corpus|benchmark|数据集|資料集|语料|データ|데이터)\s*[:：=]\s*([^;；。\n]{1,100})/giu,
  versions: /\b(?:[0-9a-f]{40}|v?\d+\.\d+\.\d+(?:-[\w.-]+)?|v\d+\.\d+|v\d{1,3}(?:[a-z]|r\d+)?|(?:commit|sha)\s*[:=]?\s*[\da-f]{7,40})\b/giu,
  limits: /(?:limit(?:ation)?s?|boundary|局限|限制|边界|適用範囲|한계)\s*[:：=]\s*([^;；。\n]{1,100})|\b(?:only|except|fails? on)\s+([^.;\n]{2,100})/giu,
}

function extract(field: Field, text: string, inline?: RegExp) {
  const values = new Set(Array.from(text.matchAll(fields[field]), m => (m[1] ?? m[2] ?? m[0]).trim()))
  if (inline) for (const match of text.matchAll(inline)) values.add(match[0])
  return [...values].slice(0, 8)
}

export function uniqueLinks(links: EvidenceLink[]) {
  return [...new Map(links.map(l => [[l.claimId, l.relation, l.ref.digest].join('/'), l])).values()]
}

// Only a denial attached to the change itself ("did not decrease") negates
// it. A qualification elsewhere can concern significance, evidence or scope.
const denialWord = /\b(?:not|never|no|failed to|fails to|cannot)\b|n['’]t\b|[没沒]有|未能|不[会會能]/iu
const directDenial = new RegExp('(?:' + denialWord.source + '|未|不)\\s*$', 'iu')
const sentenceEnd = /[。！？；;]|[.!?](?=\s)/u
const condition = /\b(?:without|if|unless)\b|如果|若(?!干)|[无無]缺[测測]|未[见見观觀]/iu
// An explicit caveat may follow in its own sentence. Unrelated negatives
// ("No restart needed.") only matter in the sentence containing the change.
const uncertainEnglish = /\b(?:(?:no|not)(?: statistically)? |non[- ]?|in)significan\w*|\b(?:insufficient|no|lack(?:s|ed)? (?:of )?)\s*evidence\b/iu
const uncertainChinese = /(?:未|不)(?:[达達]到?|具有?)?(?:[统統][计計](?:学|學|上)?)?[显顯]著|[证證][据據]不足|(?:[无無]|缺乏)(?:充分|足[够夠])?[证證][据據]/u

function direction(text: string) {
  // In "no less than" and "lower than", the comparator describes the event, not the effect.
  if (/\b(?:FSS|threshold|cutoff)\b|阈值|閾值/iu.test(text)) text = symbolicRainBounds(text)
  const lowerIsBetter = /\b(?:RMSE|MAE|MSE|CRPS|Brier(?:\s+score)?)\b|均方根误差|均方根誤差|平均绝对误差/iu.test(text)
  const better = /\b(?:improv\w*|boost\w*|faster|enhanc\w*|outperform\w*|gain\w*)\b|改善|向上|향상/iu.exec(text)
  const worse = /\b(?:slower|wors\w*)\b|恶化|惡化/iu.exec(text)
  const down = (lowerIsBetter ? better : worse) ??
    /\b(?:reduc\w*|decreas\w*|lower\w*|drop\w*|cuts?)\b|降低|下降|减少|減少|低下|감소/iu.exec(text)
  const up = (lowerIsBetter ? worse : better) ?? /\b(?:increas\w*|rais\w*)\b|提升|提高|增加|上升|증가/iu.exec(text)
  const flat = /\b(?:unchanged|no change|no effect)\b|没有变化|沒有變化|保持不变|保持不變/iu.exec(text)
  // One excerpt may describe opposing changes in two different metrics.
  const change = down ?? up ?? flat
  if (!change || (down && up) || (flat && (down || up))) return 'unknown'
  const denial = directDenial.exec(text.slice(0, change.index))
  const before = text.slice(0, denial?.index ?? change.index).split(sentenceEnd).at(-1)!
  const after = text.slice(change.index + change[0].length).split(sentenceEnd, 1)[0]!
  const context = before + ' ' + after
  if (denialWord.test(context) || condition.test(context) ||
      uncertainEnglish.test(text) || uncertainChinese.test(text)) return 'qualified'
  if (flat) return denial ? 'qualified' : 'flat'
  const negated = denial || /ない|않|없/u.test(after)
  if (down) return negated ? 'not-down' : 'down'
  return negated ? 'not-up' : 'up'
}

type Direction = ReturnType<typeof direction>

function opposes(a: Direction, b: Direction) {
  if (a === 'up' || b === 'up') return ['down', 'not-up', 'flat'].includes(a === 'up' ? b : a)
  if (a === 'down' || b === 'down') return ['not-down', 'flat'].includes(a === 'down' ? b : a)
  return false
}

function compatible(a: Set<string>, b: Set<string>) {
  let common = 0
  for (const key of a) if (b.has(key)) common++
  return common >= 1 && common >= Math.min(a.size, b.size) * 0.4
}

// Compare like measurements only. Keep releases in scope for scientific results,
// while still flagging software regressions across different repository versions.
const measuredUnit = new RegExp(quantity.source + '\\s*(' + unit.source + ')', 'giu')
function labeledTime(label: RegExp, period = duration) {
  const role = '(?:' + label.source + ')'
  const value = '(' + period.source + ')'
  return new RegExp(role + '\\s*(?:of|over|is|for|from|为|為|[=:：])?\\s*' + value +
    '|' + value + '\\s*(?:为|為|的|as (?:the )?)?' + role, 'giu')
}
const timeRoles = {
  lead: labeledTime(/(?:预报|預報)?(?:时效|時效)|提前期|\b(?:forecast )?lead(?:[ -]?time)?\b/u),
  accumulation: labeledTime(/累[计計积積](?:时窗|時窗|时长|時長)?|\b(?:accumulated|accumulation(?: window)?)\b/u),
}
const years = /(?:[(（]\s*)?(?<![\w.])[12]\d{3}\s*(?:年\s*)?(?:[-‐‑‒–—−~～至到]|to)\s*[12]\d{3}(?!\w|\.\d)(?:\s*年)?(?:\s*[)）])?/u
const aggregation = new RegExp('聚合期|\\baggregation period\\b|(?:(?:' + observable.source + ')\\s*)?(?:' + metric.source + ')')
const calendarRoles = {
  reference: labeledTime(/参考期|參考期|基[准準]期?|[气氣]候(?:[态態]|平均值|常年值)|\b(?:(?:reference|baseline) period|climate normals?|climatology)\b/u, years),
  verification: labeledTime(/验证期|驗證期|检验期|檢驗期|评估期|評估期|\b(?:validation|verification|evaluation) period\b/u, years),
  aggregation: labeledTime(aggregation,
    /(?:[年月](?:尺度|度)|按[年月](?:聚合|统计|統計)?|\b(?:annual|yearly|monthly)\b)(?!\s*(?:reports?\b|[报報]告))/u),
}

// Keep the displayed condition verbatim. Only labeled ranges and metric-adjacent
// aggregation periods qualify, never an isolated publication year or release.
function calendarLabels(text: string) {
  const labels = new Map<string, string>()
  for (const [role, pattern] of Object.entries(calendarRoles)) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1] ?? match[2]!
      const period = role === 'aggregation'
        ? (/月|monthly/iu.test(value) ? 'month' : 'year')
        : value.match(/\d{4}/gu)!.join('-')
      labels.set(match[0], role + ':' + period)
    }
  }
  return labels
}
function scopeLabel(value: string) {
  return normalized(symbolicRainBounds(value)).replace(/\s+/gu, '')
    .replaceAll('≥', '>=').replaceAll('≤', '<=').replaceAll('×', 'x')
    .replace(/^(?:threshold|cutoff|阈值|閾值)(?:of|at|为|為|[=:])?(?=[<>])/u, '')
    .replace(/^(\d+(?:\.\d+)?)-?(?:hours?|hrs?|h|小时|小時|時間|시간)$/u, '$1h')
    .replace(/mm(?:h[−-]1|\/hrs?)$/u, 'mm/h')
}
function measurementScope(work: Work) {
  const metrics = work.text.match(metric) ?? []
  const variables = work.text.match(observable) ?? []
  const units = Array.from(work.text.matchAll(measuredUnit), m => m[1]!)
  if (!metrics.length && !variables.length && !units.length && !work.text.match(product)) return ''
  const calendar = calendarLabels(work.text)
  const keys = [...metrics, ...variables, ...units, ...work.datasets, ...work.conditions.filter(key => !calendar.has(key))]
  // Display limits must not hide a changed reference period from the comparison.
  const labels = [...keys.map(scopeLabel), ...calendar.values()]
  // Keep explicit roles before sorting. The same durations can belong to opposite windows.
  for (const [role, pattern] of Object.entries(timeRoles)) {
    for (const match of work.text.matchAll(pattern)) labels.push(role + ':' + scopeLabel(match[1] ?? match[2]!))
  }
  return JSON.stringify([...new Set([...labels, ...extract('versions', work.text)])].sort())
}

function linksFor(id: string, rows: EvidenceLink[], relation: EvidenceLink['relation']) {
  return rows.map(({ ref }) => ({ claimId: id, ref, relation }))
}

export function evidenceGroup({ ref, quote }: Pick<Quote, 'ref' | 'quote'>) {
  // Search normalization would conflate distinct evidence such as 1 mW and 1 MW.
  return JSON.stringify([ref.kind, ref.kind === 'github' ? ref.revision : undefined, quote])
}

export function compareWork(input: RunInput, queries: string[], evidence: Quote[], coverage: Coverage[]): Report {
  const language = researchLanguage(input.question, input.language)
  const lang = copy[language]
  const grouped = new Map<string, Work>()
  for (const { ref, quote } of evidence) {
    const key = evidenceGroup({ ref, quote })
    let row = grouped.get(key)
    if (!row) {
      row = {
        id: 'work.' + (grouped.size + 1), text: quote, links: [],
        methods: extract('methods', quote), conditions: conditions(quote),
        metrics: extract('metrics', quote, reading), datasets: extract('datasets', quote, product),
        versions: extract('versions', quote), limits: extract('limits', quote),
      }
      grouped.set(key, row)
    }
    if (ref.kind === 'github' && !row.versions.includes(ref.revision)) row.versions.push(ref.revision)
    row.links.push({ claimId: row.id, relation: 'background', ref })
  }
  const works = [...grouped.values()]
  const conflicts: Report['conflicts'] = []
  // Opposition is a lead for review. Similar topics across conditions are not proof of equivalence.
  const questionDirection = direction(input.question)
  let qualified = false
  const polar = works.flatMap(work => {
    const measured = input.exploration ? observation(work.text) : undefined
    const effect = measured?.direction ?? direction(work.text)
    if (effect === 'qualified') qualified = true
    if (effect === 'qualified' || effect === 'unknown') return []
    return [{ work, words: new Set(terms(work.text)), scope: measurementScope(work), measured, effect } as const]
  })
  // Each group's rebuttals must apply to every supporting passage in that group.
  const disputes = new Map<string, { supporting: Work[]; opposing: Work[] }>()
  let mismatch = false
  for (const item of polar) {
    const related = polar.filter(other => {
      if (!compatible(item.words, other.words)) return false
      if (other.scope === item.scope && comparable(other.measured, item.measured)) return true
      if (opposes(other.effect, item.effect)) mismatch = true
      return false
    })
    const reference = related.some(row => row.effect === questionDirection)
      ? questionDirection : related.find(row => row.effect === 'up' || row.effect === 'down')?.effect
    if (item.effect !== reference) continue
    const opposing = related.filter(row => opposes(row.effect, item.effect)).map(row => row.work)
    if (!opposing.length) continue
    const key = opposing.map(work => work.id).join('/')
    const dispute = disputes.get(key)
    if (dispute) dispute.supporting.push(item.work)
    else disputes.set(key, { supporting: [item.work], opposing })
  }
  for (const { supporting, opposing } of disputes.values()) {
    const id = 'conflict.' + (conflicts.length + 1)
    conflicts.push({
      claim: supporting[0]!.text,
      links: uniqueLinks([
        ...linksFor(id, supporting.flatMap(work => work.links), 'supports'),
        ...linksFor(id, opposing.flatMap(work => work.links), 'contradicts'),
      ]),
    })
  }
  const gaps: string[] = []
  if (!works.length) gaps.push(lang[3])
  if (coverage.some(s => s.gaps.some(g => g !== 'no-match'))) gaps.push(lang[4])
  if (works.length && !works.some(w => w.datasets.length && w.conditions.length)) gaps.push(lang[5])
  if (works.length && !works.some(w => w.metrics.length)) gaps.push(lang[6])
  if (mismatch) gaps.push(incomparable[language])
  if (qualified) gaps.push(qualifiedFinding[language])
  if (works.length && !conflicts.length) gaps.push(lang[11])
  const methods = [...new Set(works.flatMap(w => w.methods))]
  const combinations = methods.slice(1, 5).map(m => lang[7] + ' · ' + methods[0] + ' + ' + m)
  return {
    question: input.question, queries, evidence, works, conflicts, gaps, combinations, candidates: [],
    subquestions: [input.question, ...lang.slice(0, 3)],
  }
}

// Ranking hints only. Product names, release numbers and hardware models contain
// digits but do not specify an effect size, rejection threshold or resource cost.
const bound = /(?:[<>≤≥=]|at least|at most|above|below|exceeds?|less than|greater than|至少|至多|超过|超過|低于|低於|高于|高於|不超过|不超過)\s*[+\-−]?(?:\d+(?:[.,]\d+)?|\.\d+)/iu
const amount = new RegExp('(?<![a-z0-9_.])' + quantity.source + '\\s*(?:%|％|倍|百分点|百分點|K\\b|Pa\\b|hPa\\b|ms\\b|s\\b|' + unit.source + ')', 'iu')
const effort = /(?<![a-z0-9_.])\d+(?:\.\d+)?\s*(?:CPUs?|GPUs?|cores?|nodes?|hours?|hrs?|h|minutes?|min|seconds?|s|[kmgt]i?B|runs?|samples?)\b|(?<![a-z0-9_.])\d+(?:\.\d+)?\s*(?:小时|小時|時間|시간|分(?:钟|鐘)?|秒|核|节点|節點|次|样本|樣本)/iu
const quantified = (value: string) => bound.test(value) || amount.test(value)

// A review can dispute the same anchor as the proposal. Retain both roles, but
// use neither as positive evidence for ranking or inferring further opposition.
export function supportRoles(links: EvidenceLink[]) {
  const opposed = new Set(links.filter(link => link.relation === 'contradicts').map(link => link.ref.digest))
  const supporting = new Set(links.filter(link => link.relation === 'supports' && !opposed.has(link.ref.digest))
    .map(link => link.ref.digest))
  return { supporting, counter: opposed.size > 0 }
}

function supportCredit(links: EvidenceLink[], evidence: Map<string, Quote>) {
  const { supporting, counter } = supportRoles(links)
  const originOf = sampleGroups([...supporting].flatMap(digest => evidence.get(digest) ?? []))
  const byOrigin = new Map<string, Set<string>>()
  for (const digest of supporting) {
    const row = evidence.get(digest)
    if (!row) continue
    const origin = originOf(row)
    const texts = byOrigin.get(origin) ?? new Set<string>()
    texts.add(row.quote)
    byOrigin.set(origin, texts)
  }

  // Maximum matching: each upstream and each verbatim text can earn credit once.
  // Reassign a flexible origin so a mirror with only one text isn't blocked by input order.
  const matched = new Map<string, string>()
  function assign(origin: string, visited: Set<string>): boolean {
    for (const text of byOrigin.get(origin)!) {
      if (visited.has(text)) continue
      visited.add(text)
      const owner = matched.get(text)
      if (owner !== undefined && !assign(owner, visited)) continue
      matched.set(text, origin)
      return true
    }
    return false
  }
  for (const origin of byOrigin.keys()) assign(origin, new Set())
  return { count: matched.size, counter }
}

// Time is a proposal's own estimate. Only a standalone, unambiguous
// elapsed duration is comparable. Never convert machine counts into time.
function durationEstimate(resources: string) {
  const times: number[] = []
  for (const part of resources.split(/[,，;；]/u)) {
    const duration = /^(\d+(?:\.\d+)?)\s*(hours?|h|小时|小時|時間|시간|minutes?|min|分钟|分鐘|分|분|seconds?|s|秒|초)$/iu.exec(part.trim())
    if (!duration) {
      if (/^\d+(?:\.\d+)?\s*(?:CPUs?|GPUs?|cores?|nodes?|[kmgt]i?B|核|节点|節點)$/iu.test(part.trim())) continue
      return Infinity
    }
    const unit = duration[2]!
    const scale = /^(?:h|小时|小時|時間|시간)/iu.test(unit) ? 3600 : /^(?:min|分|분)/iu.test(unit) ? 60 : 1
    times.push(Number(duration[1]) * scale)
  }
  return times.length === 1 && times[0]! > 0 ? times[0]! : Infinity
}

// Which test would be most useful to challenge with scarce review capacity?
// A candidate's display rank rewards support. This ordering deliberately
// protects counterevidence and looks only at permitted disagreements.
export function reviewOrder(candidates: Candidate[], conflicts: EvidenceLink[]) {
  const contested = new Set(conflicts.map(link => link.ref.digest))
  return candidates.map(item => ({
    id: item.id,
    counter: item.disputed || item.links.some(link => link.relation === 'contradicts' || contested.has(link.ref.digest)),
    measured: [item.plan.success, item.plan.falsification].every(quantified),
    time: durationEstimate(item.plan.resources),
  })).sort((a, b) => Number(b.counter) - Number(a.counter) || Number(b.measured) - Number(a.measured) ||
    (a.time === b.time ? 0 : a.time - b.time)).map(row => row.id)
}

export function rank(report: Report, language: Language) {
  const labels = copy[language]
  const evidence = new Map(report.evidence.map(q => [q.ref.digest, q]))
  const scores = new Map<Candidate, number>()
  for (const item of report.candidates) {
    const { count, counter } = supportCredit(item.links, evidence)
    const measurable = [item.plan.success, item.plan.falsification].every(quantified)
    const expectedBenefit = quantified(item.prediction) && quantified(item.difference)
    const costed = effort.test(item.plan.resources)
    const risk = [item.uncertainty, counter && labels[9], !item.critiques.length && labels[10]]
    item.reasons = {
      quality: count + ' ' + labels[8],
      testability: [item.plan.measurement, item.plan.success, item.plan.falsification, !measurable && labels[12]]
        .filter(Boolean).join(' · '),
      value: item.difference + ' · ' + item.prediction, cost: item.plan.resources,
      risk: risk.filter(Boolean).join(' · '),
    }
    // Prefer diverse, measurable, bounded proposals. A review never promotes a hypothesis to fact.
    const hours = item.plan.resources.match(/(\d+(?:\.\d+)?)\s*(?:hours?|h\b|小时|小時|時間|시간)/iu)
    scores.set(item, Math.min(3, count) * 2 + Number(measurable) * 2 + Number(costed)
      + Number(expectedBenefit) - Number(counter || item.disputed) - Number(hours && Number(hours[1]) > 24))
  }
  report.candidates.sort((a, b) => scores.get(b)! - scores.get(a)!)
}
