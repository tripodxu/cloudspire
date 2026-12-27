import type { EvidenceLink } from '../../../../shared/research.js'
import { normalized, terms } from './artifacts.js'
import type { Candidate, Quote, Report, RunInput, Work } from './contracts.js'
import type { Coverage } from './sources.js'

type Language = RunInput['language']

// Only analytical labels are translated. Extracted claims, metrics and quotes remain verbatim.
const copy = {
  zh: ['采用了哪些方法、数据和基线？', '哪些条件会改变结论？', '什么观察能推翻预期？',
    '没有匹配的可回读原文', '来源覆盖不完整', '未给出对照条件或数据集', '缺少可比较的测量指标',
    '待对照', '上游组', '存在反证', '尚无独立评审', '未找到反例不能排除反例'],
  'zh-TW': ['採用了哪些方法、資料和基準？', '哪些條件會改變結論？', '什麼觀察能推翻預期？',
    '沒有符合的可讀原文', '來源涵蓋不完整', '未提供對照條件或資料集', '缺少可比較的測量指標',
    '待對照', '上游群組', '存在反證', '尚無獨立評審', '未找到反例不能排除反例'],
  en: ['Which methods, datasets and baselines were used?', 'Under what conditions do the results differ?', 'What observation would refute the prediction?',
    'No matching recoverable text', 'Incomplete coverage', 'No control conditions or dataset specified', 'No comparable metric identified',
    'Compare', 'upstream groups', 'Counterevidence present', 'No independent critique yet', 'Counterexamples may exist outside this selection'],
  jp: ['手法、データ、基準は何か？', 'どの条件で結果が異なるか？', '何が予測を覆すか？',
    '参照可能な該当原文なし', '資料の網羅性が不十分', '対照条件またはデータセットが不明', '比較指標が不明',
    '比較候補', '情報源グループ', '反証あり', '独立評価なし', '選択範囲外に反例がある可能性'],
  kr: ['방법, 데이터와 기준선은 무엇인가요?', '어떤 조건에서 결과가 다른가요?', '어떤 관찰로 예측을 반박할 수 있나요?',
    '읽을 수 있는 일치 원문 없음', '일부 자료 누락', '대조 조건이나 데이터 세트가 없음', '비교 지표가 없음',
    '비교 후보', '원출처 그룹', '반증 있음', '독립 평가 없음', '선택 범위 밖에 반례가 있을 수 있음'],
} as const

type Field = 'methods' | 'conditions' | 'metrics' | 'datasets' | 'versions' | 'limits'
const fields: Record<Field, RegExp> = {
  methods: /(?:method|approach|algorithm|intervention|technique|model|方法|手法|模型|算法|방식|방법)\s*[:：=]\s*([^;；。\n]{1,100})/giu,
  conditions: /(?:condition|control|baseline|setting|条件|條件|对照|基线|基準|조건|대조)\s*[:：=]\s*([^;；。\n]{1,100})|\b(?:under|when|compared (?:to|with))\s+([^.;\n]{2,100})/giu,
  metrics: /(?:metric|measure|指标|指標|지표)\s*[:：=]\s*([^;；。\n]{1,80})|(?:[-+]?\d+(?:[.,]\d+)?\s*(?:%|ms|s\b|MB\b|GB\b|fps|倍|秒)|\b(?:F1|AUC|accuracy|latency|throughput|recall|precision|BLEU|perplexity)\b|准确率|延迟|时延|召回率|精度|正確率|정확도)/giu,
  datasets: /(?:data\s*set|data|corpus|benchmark|数据集|資料集|语料|データ|데이터)\s*[:：=]\s*([^;；。\n]{1,100})/giu,
  versions: /\b(?:[0-9a-f]{40}|v?\d+\.\d+\.\d+(?:-[\w.-]+)?|v\d+\.\d+|(?:commit|sha)\s*[:=]?\s*[\da-f]{7,40})\b/giu,
  limits: /(?:limit(?:ation)?s?|boundary|局限|限制|边界|適用範囲|한계)\s*[:：=]\s*([^;；。\n]{1,100})|\b(?:only|except|fails? on)\s+([^.;\n]{2,100})/giu,
}

function extract(field: Field, text: string) {
  return [...new Set(Array.from(text.matchAll(fields[field]), m => (m[1] ?? m[2] ?? m[0]).trim()))].slice(0, 8)
}

export function uniqueLinks(links: EvidenceLink[]) {
  return [...new Map(links.map(l => [[l.claimId, l.relation, l.ref.digest].join('/'), l])).values()]
}

function direction(text: string) {
  if (/\b(?:not|never|no|failed to|fails to|cannot|ineffective|unchanged|without)\b|未能|无效|没有|沒有|未见|未观察|不(?:会|显著|能|改善|提高|降低|增加|减少)|無効|ない|않|없/iu.test(text)) return 'negated'
  if (/\b(?:reduc\w*|decreas\w*|lower\w*|slower|wors\w*|drop\w*|cut\w*)\b|降低|下降|减少|減少|低下|감소/iu.test(text)) return 'down'
  if (/\b(?:increas\w*|improv\w*|boost\w*|faster|enhanc\w*|rais\w*|outperform\w*|gain\w*)\b|提升|提高|增加|改善|向上|향상|증가/iu.test(text)) return 'up'
  return 'unknown'
}

function compatible(a: string[], b: string[]) {
  const keys = new Set(b)
  const common = a.filter(key => keys.has(key)).length
  return common >= 1 && common >= Math.min(a.length, b.length) * 0.4
}

function linksFor(id: string, rows: EvidenceLink[], relation: EvidenceLink['relation']) {
  return rows.map(({ ref }) => ({ claimId: id, ref, relation }))
}

export function evidenceGroup({ ref, quote }: Pick<Quote, 'ref' | 'quote'>) {
  // Shared wording can group anchors. Distinct code revisions must remain individually addressable.
  return JSON.stringify([ref.kind, ref.kind === 'github' ? ref.revision : undefined, normalized(quote)])
}

export function compareWork(input: RunInput, queries: string[], evidence: Quote[], coverage: Coverage[]): Report {
  const lang = copy[input.language]
  const grouped = new Map<string, Work>()
  for (const { ref, quote } of evidence) {
    const key = evidenceGroup({ ref, quote })
    let row = grouped.get(key)
    if (!row) {
      row = {
        id: 'work.' + (grouped.size + 1), text: quote, links: [],
        methods: extract('methods', quote), conditions: extract('conditions', quote),
        metrics: extract('metrics', quote), datasets: extract('datasets', quote),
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
  const facets = works.map(work => ({ work, words: terms(work.text), effect: direction(work.text) }))
  const polar = facets.filter(item => item.effect !== 'unknown')
  const reference = questionDirection === 'unknown'
    ? polar.find(item => item.effect !== 'negated')?.effect : questionDirection
  if (reference) {
    const pro = polar.filter(item => item.effect === reference)
    const con = polar.filter(item => item.effect !== reference)
    const relevant = (left: typeof pro, right: typeof con) =>
      left.filter(a => right.some(b => compatible(a.words, b.words))).flatMap(a => a.work.links)
    const supporting = relevant(pro, con)
    const opposing = relevant(con, pro)
    if (supporting.length && opposing.length) {
      conflicts.push({
        claim: input.question,
        links: uniqueLinks([
          ...linksFor('conflict.1', supporting, 'supports'),
          ...linksFor('conflict.1', opposing, 'contradicts'),
        ]),
      })
    }
  }
  const gaps: string[] = []
  if (!works.length) gaps.push(lang[3])
  if (coverage.some(s => s.gaps.some(g => g !== 'no-match'))) gaps.push(lang[4])
  if (works.length && !works.some(w => w.datasets.length && w.conditions.length)) gaps.push(lang[5])
  if (works.length && !works.some(w => w.metrics.length)) gaps.push(lang[6])
  if (works.length && !conflicts.length) gaps.push(lang[11])
  const methods = [...new Set(works.flatMap(w => w.methods))]
  const combinations = methods.slice(1, 5).map(m => lang[7] + ' · ' + methods[0] + ' + ' + m)
  return {
    question: input.question, queries, evidence, works, conflicts, gaps, combinations, candidates: [],
    subquestions: [input.question, ...lang.slice(0, 3)],
  }
}

export function rank(report: Report, language: Language) {
  const labels = copy[language]
  const origins = new Map(report.evidence.map(q => [q.ref.digest, q.upstream]))
  const scores = new Map<Candidate, number>()
  for (const item of report.candidates) {
    const upstreams = new Set(item.links.map(link => origins.get(link.ref.digest)))
    const counter = item.links.some(link => link.relation === 'contradicts')
    const measurable = [item.plan.success, item.plan.falsification].every(value => /\d/u.test(value))
    const expectedBenefit = /\d/u.test(item.prediction) && /\d/u.test(item.difference)
    const costed = /\d/u.test(item.plan.resources)
    const risk = counter ? labels[9] : item.uncertainty
    item.reasons = {
      quality: upstreams.size + ' ' + labels[8],
      testability: item.plan.measurement + ' · ' + item.plan.falsification,
      value: item.difference + ' · ' + item.prediction, cost: item.plan.resources,
      risk: risk + (item.critiques.length ? '' : ' · ' + labels[10]),
    }
    // Prefer diverse, measurable, bounded proposals. A review never promotes a hypothesis to fact.
    const hours = item.plan.resources.match(/(\d+(?:\.\d+)?)\s*(?:hours?|h\b|小时|小時|時間|시간)/iu)
    scores.set(item, Math.min(3, upstreams.size) * 2 + Number(measurable) * 2 + Number(costed)
      + Number(expectedBenefit) - Number(counter || item.disputed) - Number(hours && Number(hours[1]) > 24))
  }
  report.candidates.sort((a, b) => scores.get(b)! - scores.get(a)!)
}
