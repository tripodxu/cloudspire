import { fullTextProjection, originalRange } from '../../../../../src/server/services/research/library/textMatch'
import type { PaperReading } from './paperReading'

// Keep the question in the renderer. A directed search may pass literal
// terms to the local paper grant. Never derive terms from raw table cells.
const generic = new Set((
  'an and are as at be by can did do for how if in is it may of on or so the to was we who why you ' +
  'what when where which whether could would should that this with from into these those above about your ' +
  'have does show explain compare check review read based using according consistent support agree disagree ' +
  'differ difference differences change results result analysis methods method study studies research paper papers ' +
  'article articles literature observations observation measurements measurement data dataset table columns ' +
  'column field values value evidence hypothesis findings question please only them their assess ' +
  '结合 結合 论文 論文 文章 研究 文献 文獻 数据 數據 表格 观测 觀測 观察 结果 結果 方法 比较 比較 对比 分析 判断 ' +
  '请问 請問 这些 這些 那些 刚才 剛才 如何 为什么 為什麼 为何 為何 怎么 什么 什麼 是否 能否 可以 解释 解釋 说明 ' +
  '支持 证据 證據 假设 假設 一致 根据 根據 检查 檢查 字段 列名 异常 变化 差异 这批 這批 上述 ' +
  '観測 結論 なぜ どうして です ます する 論文 연구 논문 관측 데이터 결과 비교 분석'
).split(' '))

const words = new Intl.Segmenter('und', { granularity: 'word' })
const termLimit = 8

const quotedPhrase = /"[^"\n]{1,96}"|“[^”\n]{1,96}”|「[^」\n]{1,96}」|\x60[^\x60\n]{1,96}\x60|(?<!\w)'[^'\n]{1,96}'(?!\w)/gu

// These searches are independent literal matches. Treating a negated term
// as a positive alternative would silently reverse the requested scope.
export function hasBooleanLookup(question: string) {
  const outside = question.normalize('NFKC').replace(quotedPhrase, ' ')
  return /\b(?:AND|OR)\b|&&|\|\|/.test(outside) ||
    /\b(?:not|without|exclude|excluding)\b|排除|不包含/iu.test(outside)
}

function questionTerms(question: string, lookup = false) {
  const candidates = new Map<string, number>()
  function add(raw: string, priority: number) {
    const term = fullTextProjection(raw).trim()
    if (term.length < 2 || term.length > 96 || !/\p{L}/u.test(term)) return
    if (generic.has(term) && !(lookup && priority === 3)) return
    candidates.set(term, Math.max(candidates.get(term) ?? 0, priority))
  }
  const rest = question.slice(0, 1024).normalize('NFKC')
    .replace(quotedPhrase, raw => {
      add(raw.slice(1, -1), 3)
      return ' '
    })
  for (const match of rest.matchAll(/[\p{Script=Latin}\d]+(?:[._-][\p{Script=Latin}\d]+)*/gu)) {
    const word = match[0]
    const field = /(?:列名?|字段|欄位|\b(?:column|field))\s*:?\s*$/iu.test(rest.slice(0, match.index)) ||
      /^\s*(?:列|字段|欄位|\b(?:column|field)\b)/iu.test(rest.slice(match.index + word.length))
    if (field || /[\d_.-]|[a-zA-Z][A-Z]/u.test(word)) add(word, 2)
    else if (word.length >= 4) add(word, 1)
  }
  for (const { segment, isWordLike } of words.segment(rest)) {
    if (isWordLike && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(segment)) add(segment, 1)
  }
  return [...candidates].sort((a, b) => b[1] - a[1]).slice(0, termLimit)
}

const lookupWords = new Set((
  'search find local offline library selected authorized trace look query through sources within pdfs documents ' +
  '只用 只查 本地 本机 本機 离线 離線 查找 追溯 检索 檢索 搜索 搜尋 资料 資料 已选 已選 授权 授權 文献库 文獻庫'
).split(' '))

export function paperLookupTerms(question: string) {
  const terms = questionTerms(question, true)
  const explicit = terms.some(([, priority]) => priority === 3)
  return terms.filter(([term, priority]) => explicit ? priority === 3 : !lookupWords.has(term))
    .map(([term]) => term)
}

type Range = [number, number]
const token = /[\p{Script=Latin}\p{N}_]/u

// An abbreviation inside a longer identifier is not a match. Continue
// looking within the same paragraph if an earlier occurrence is a prefix.
function matchRange(text: string, term: string): Range | undefined {
  let offset = 0
  while (offset < text.length) {
    const found = originalRange(text.slice(offset), term)
    if (!found) return
    const start = offset + found[0]
    const end = offset + found[1]
    if (!(token.test(term[0]!) && token.test(text[start - 1] ?? '')) &&
        !(token.test(term[term.length - 1]!) && token.test(text[end] ?? '')) &&
        !(/\d$/u.test(term) && /^\.\d/u.test(text.slice(end)))) return [start, end]
    offset = end
  }
}

export function passageMatcher(question?: string, queries?: readonly string[]) {
  const terms = queries?.map(term => [term, 1] as const) ?? (question ? questionTerms(question) : [])
  if (!terms.length) return
  return (text: string) => {
    let range: Range | undefined
    let score = 0
    for (const [term, priority] of terms) {
      const found = matchRange(text, term)
      if (!found) continue
      // Rank by the strongest term, then by distinct matching terms.
      if (!range) {
        range = found
        score = priority * termLimit
      }
      score++
    }
    if (range) return { range, score }
  }
}

// A match provides context, not agreement. Both literal fields and the
// metric must occur together in the same verified, non-OCR passage.
export function comparisonPassages(
  reading: PaperReading, versions: (string | undefined)[], fields: { reference: string, estimate: string },
): PaperReading {
  const terms = [fields.reference, fields.estimate].map(name => fullTextProjection(name))
  const metric = /平均(?:[带帶]符[号號])?(?:偏差|差[值異异]?|[误誤]差)|\bmean (?:signed )?(?:bias|error|difference)\b/iu
  const papers = reading.papers.map(({ title, items }, index) => {
    const version = versions[index]
    return { title, version, items: items.filter(item => version && !item.ocr &&
      /^(?:abstract|experiments|results|discussion|conclusion|body)$/.test(item.section) &&
      metric.test(item.text) && terms.every(term => matchRange(item.text, term))) }
  })
  return { papers, incomplete: reading.incomplete }
}
