import type { Message } from '../../types/message.js'
import { isRecallPrompt, parts } from '../../services/research/context/history.js'
import { normalizeArxiv, normalizeDoi, paperUrl } from '../../shared/researchIdentifiers.js'
import { authorYearCitation, narrativeCitation, reportingCitation } from '../../shared/researchProse.js'
import { collectStudyReceipts, STUDY_TOOL_NAME } from './receipts.js'
import { libraryPapers } from './libraryPublications.js'
import { descriptiveLinks, unsupportedInferences } from './analysisScope.js'
import { authorLists, bylineMatch, printedAuthors } from './authors.js'
import { rowReferenceIssues, type RowAnchor } from './rowReferences.js'
import { mayIncludeQuantity, paperConflicts, paperFacts } from './paperScope.js'
import { auditLink, calculationReads, excerptIdentity, paperHeader, studySources, usable, type EvidenceLink } from './sources.js'
// Query also loads while the receipt machinery initializes. Only load the
// complete action schema once we have a research checkpoint to inspect.
const getStudy = () => require('./study.js') as typeof import('./study.js')
const getStudyInput = () => getStudy().studyInput

type Lines = { line: number; endLine: number }
type ReceiptLines = Lines & { id: string }
type Paper = NonNullable<EvidenceLink['paper']> & {
  facts?: ReturnType<typeof paperFacts>
  reviewed?: ReceiptLines & { scope?: Lines }
  locates: (quote: string) => boolean | ReceiptLines
}
type History = ReturnType<typeof collectStudyReceipts>
const compact = (value: string) => value.normalize('NFC').replace(/\s+/gu, ' ').trim()
const envelope = /^<research-brainstorm-request>\r?\nResearch Brainstorm mode\.[\s\S]{0,4096}?\r?\n<\/research-brainstorm-request>\r?\n\r?\n\s*\S/u

export function verifiedStudyPlan(entry: History['checkpoints'][number]) {
  const result = entry.result as { action?: string; status?: string; objectives?: unknown }
  if (result.action !== 'plan' || result.status !== 'planned' || !Array.isArray(result.objectives)) return false
  const parsed = getStudyInput().safeParse(entry.input)
  if (!parsed.success || parsed.data.action !== 'plan') return false
  const ids = parsed.data.objectives.map(row => row.id)
  const output = result.objectives
  return new Set(ids).size === ids.length && ids.length === output.length && ids.every((id, i) => id === output[i])
}

// A later rejected revision supersedes an earlier review. Resolve any
// retained assessments against the history visible when the review began.
export function currentStudyReview(history: History, start: number) {
  if (history.truncated || history.reviewPending !== undefined) return
  const entry = history.checkpoints.findLast(item => item.index > start &&
    !['inspect', 'stage'].includes(String((item.input as { action?: string }).action)))
  if (!entry || entry.started <= start) return
  const input = getStudyInput().safeParse(entry.input)
  const result = entry.result as { action?: string; status?: string; assessments?: unknown; blocked?: unknown }
  if (!input.success || input.data.action !== 'review' || result.action !== 'review' ||
      (result.status !== 'reviewed' && result.status !== 'partial') || !Array.isArray(result.assessments)) return
  const { fullReview } = require('./review.js') as typeof import('./review.js')
  const complete = fullReview(history, input.data, entry.started)
  if (!complete) return
  return { started: entry.started, claims: complete.assessments, results: result.assessments as AssessmentProof[],
    status: result.status, blocked: result.blocked }
}

type Assessment = { id: string, verdict: string, basis?: EvidenceLink, check?: EvidenceLink, papers?: EvidenceLink[] }
type AssessmentProof = { id: string, verdict: string, links?: unknown }

// Require a metric actually linked by this review to a completed calculation
// for the same objective. A plan, an unrelated run or pasted JSON cannot opt in.
function linkedDescriptions(claims: Assessment[], results: AssessmentProof[], computed: (id: string, objective: string) => boolean) {
  return claims.some(row => {
    const links = results.find(r => r?.id === row.id && r.verdict === row.verdict)?.links
    if (!Array.isArray(links) || !links.every(link => {
      if (link?.via === 'excerpt') return !link.metric
      if (!link || !Number.isFinite(link.value) || typeof link.metric !== 'string') return false
      return [row.basis, row.check].some(input => input && input.id === link.id && computed(input.id, row.id) &&
        (link.via === 'calculation' ? input.metric === link.metric :
          link.via === 'observation' && input.observation?.value === link.value))
    })) return false
    return descriptiveLinks(links)
  })
}

function linkedPapers(
  claims: Assessment[], results: AssessmentProof[], sources: ReturnType<typeof studySources>, before: number,
  literature: boolean,
): Paper[] {
  const papers: Paper[] = []
  for (const row of claims) {
    const item = results.find(r => r?.id === row.id && r.verdict === row.verdict)
    if (!Array.isArray(item?.links)) continue
    for (const link of row.papers ?? [row.basis, row.check]) {
      if (!link?.quote || (!link.paper && (!literature || row.verdict !== 'inconclusive'))) continue
      const source = sources.get(link.id)
      if (!source || source.index >= before || source.kind !== 'read' || !source.complete) continue
      // Only the accepted excerpt itself can reopen its source. Recheck its
      // receipt first; never promote a blocked objective, a read without a
      // review, or an explicit paper identity that failed verification.
      const seed = auditLink(link, sources)
      if ('code' in seed || seed.start === undefined || seed.end === undefined) continue
      const identity = link.paper ?? excerptIdentity(source.text, seed.start)
      if (!identity) continue
      const proof = link.paper ? seed : auditLink({ ...link, paper: identity }, sources)
      if ('code' in proof || proof.paper !== 'located' || proof.section !== 'body' ||
          proof.start !== seed.start || proof.end !== seed.end) continue
      const recorded = item.links.find((p: Record<string, unknown>) => {
        const scope = p?.scope as Record<string, unknown> | undefined
        return p?.id === link.id && (link.paper ? p.paper === 'located' && p.section === 'body'
          : p.via === 'excerpt' && !p.paper && !p.section) &&
          p.start === proof.start && p.end === proof.end &&
          (proof.scope ? scope?.start === proof.scope.start && scope?.end === proof.scope.end : scope === undefined)
      })
      if (recorded) {
        // A verified record may still be misquoted. Keep this local to the
        // request, without copying passages into tool output or messages.
        const checked = new Map<string, boolean | ReceiptLines>()
        const header = paperHeader(identity, source.text.slice(0, proof.end), proof.start)
        const author = header ? printedAuthors(header.byline, identity.author) : identity.author
        const year = identity.year ?? (header ? header.year : undefined)
        const doi = identity.doi ?? (header ? header.doi.printed : undefined)
        const { line, endLine, scope } = proof
        const reviewed = line && endLine && (!link.paper || (recorded.line === line && recorded.endLine === endLine)) &&
          (!scope || (recorded.scope.line === scope.line && recorded.scope.endLine === scope.endLine))
          ? { id: link.id, line, endLine, scope } : undefined
        papers.push({ ...identity, author, year, doi, reviewed, facts: paperFacts({ ...proof, identity }, sources), locates(quote) {
          if (quote.length < 6 || quote.length > 640) return false
          const known = checked.get(quote)
          if (known !== undefined) return known
          // The claim's paired passages were checked above. A displayed
          // quotation may be the definition itself, or part of either passage.
          const match = auditLink({ id: link.id, paper: identity, quote }, sources)
          const found = 'code' in match || match.section !== 'body' ? false
            : match.line && match.endLine ? { id: match.id, line: match.line, endLine: match.endLine } : true
          if (checked.size < 128) checked.set(quote, found)
          return found
        } })
      }
    }
  }
  return papers
}

function warning(text: string, omitted = false) {
  if (/[ぁ-ヿ]/u.test(text)) return omitted ? '〔未確認の引用を省略〕' : '〔出典未確認〕'
  if (/[가-힣]/u.test(text)) return omitted ? '〔확인되지 않은 인용 생략〕' : '〔미확인 문헌〕'
  if (/[獻論驗證據]/u.test(text)) return omitted ? '〔未核驗的引證已省略〕' : '〔文獻未核驗〕'
  if (/\p{Script=Han}/u.test(text)) return omitted ? '〔未核验的引证已省略〕' : '〔文献未核验〕'
  return omitted ? '〔unverified citations omitted〕' : '〔unverified citation〕'
}

const paperLabel = /(?:\b(?:paper|article|publication|study|title|doi|arxiv)\b|论文|論文|文献|文獻|논문)/iu
const introducesTitle = new RegExp(paperLabel.source + '\\s*[:：]?\\s*$', 'iu')
const referenceLabel = /^(?:paper|article|publication|doi|arxiv|论文|論文|文献|文獻|논문)$/iu
const bareDoi = /(?<![\d.])(?:\bdoi\s*:\s*)?10\s*\.\s*\d{4,9}(?:\.\d+)*\s*(?:\/|%2f)[^\s<>"'，。；、（）【】《》“”]+/giu
const identifiers = /\b(?:arxiv\s*:?\s*(?:\d{4}\.\d{4,5}|[\w.-]+\/\d{7})(?:v\d+)?|pmc?id\s*:?\s*(?:pmc)?\d+)\b/giu
const urls = /(?:https?:\/\/|(?:dx\.)?doi\.org\/|(?:www\.)?arxiv\.org\/|www\.)[^\s<>"'，。；、（）【】《》“”]+/giu
const markdown = /\[([^\]\n]{1,512})\]\(\s*<?([^\s<>]+?)>?(?:\s+"[^"]*")?\s*\)/gu
const titles = /《([^《》]+)》|『([^『』]+)』|[“"«「]([^”"»」]+)[”"»」]|(?<!\x60)(\x60+)([^\x60\n]+)\4(?!\x60)/gu
const attribution = /(?:\b(?:writes?|wrote|states?|stated|reported|reports|says?|said|reads?|quoted?|according to)|原[文句话話]|引[文句]|写道|寫道|报[告道]|報[告導]|(?<!名)[称稱]|原文中提到|원문|原文には)\s*(?:为|為|是|如[下]?|as)?\s*[:：,，]?\s*$/iu
// In a literature answer a short surname and year may introduce a quoted
// passage via a page label. A station name and year alone remain ordinary data.
const pageNumber = String.raw`\d+(?:[ \t]*[-–—][ \t]*\d+)?`
// Verify a receipt line only when directly attached to a quotation. Ordinary
// line numbers, statistical values and section references remain untouched.
const receiptLabel = String.raw`〔(?:unverified page|页码未核验|頁碼未核驗|ページ未確認|미확인 페이지) · L[1-9]\d{0,7}(?:–[1-9]\d{0,7})?〕`
const lineLabel = String.raw`(?:L\d+(?:[ \t]*[-–—][ \t]*L?\d+)?|[Ll]ines?[ \t]+${pageNumber}|第[ \t]*${pageNumber}[ \t]*行)`
const attachedLines = new RegExp('^' + lineLabel + '$', 'u')
const pageList = String.raw`[Pp]{2}\.[ \t]*${pageNumber}(?:[ \t]*[,，、][ \t]*${pageNumber})+`
const pageLabel = String.raw`(?:${receiptLabel}|${lineLabel}|${pageList}|[Pp]{1,2}\.[ \t]*${pageNumber}|第[ \t]*${pageNumber}[ \t]*[页頁])`
const quoteLocator = String.raw`[\s*,，_]*${pageLabel}[\s,，:>*_]*`
const pageAttribution = new RegExp('^' + quoteLocator + '$', 'u')
const notePage = new RegExp(String.raw`^([,，;；][ \t]*)(${pageLabel})[ \t]*$`, 'u')
const beforeQuote = new RegExp(String.raw`(?:^|[\s,，*_])(${pageLabel})[\s,，:>*_]*$`, 'u')
const pageEnd = String.raw`(?=[ \t*_]*(?:$|[)\r\n；;。!?！？|]|[,，、](?![ \t]*\d)|\.(?!\d)))`
const afterQuote = new RegExp(String.raw`^[ \t*_]*(?:[(,，][ \t*_]*)?(?:(?:同上|[Ii]bid\.?|상동)[,，][ \t]*)?(${pageLabel})${pageEnd}`, 'u')
// An explicit list of pages is one locator. Keep bibliography ranges,
// statistical p-values and numbers followed by units alone.
const prosePage = new RegExp(String.raw`(?<=^|[\s(,，;；:：、|*_\p{Script=Han}])(?:[Pp]\.[ \t]*\d+|${pageList})${pageEnd}|第[ \t]*\d+[ \t]*[页頁](?:${pageEnd}|(?=[ \t]*\p{Script=Han}))`, 'gu')
const shortPageCitation = new RegExp(
  String.raw`(?<![\p{L}\p{M}])\p{Lu}[\p{Ll}\p{M}'’\-]{1,48}\s+\d{4}[a-z]?` + '(?=' + quoteLocator + '(?:\\x60+[ \\t]*)?[“"«「])', 'gu',
)

function directQuotation(nearby: string, phrase: string) {
  if (attribution.test(nearby)) return true
  // In a literature review, a long literal in Latin script often follows
  // its own page reference. Keep short method names and variable labels.
  return phrase.length >= 12 && (phrase.match(/[\p{Script=Latin}\p{N}]+/gu)?.length ?? 0) >= 4
}

// Only unwrap a complete quotation, never strings embedded in an expression.
// Without a reporting verb, require prose words in addition to the usual
// length check so that abbreviations, formulas and file names stay literal.
function inlineQuotation(value: string, nearby: string) {
  const match = /^(\x60+)[ \t]*(?:"([^"\n]+)"|“([^“”\n]+)”|«([^«»\n]+)»|「([^「」\n]+)」)[ \t]*\1$/u.exec(value)
  const phrase = match?.slice(2).find(Boolean)
  if (!phrase || !directQuotation(nearby, phrase)) return
  if (attribution.test(nearby)) return phrase
  if (/\.\p{L}[\p{L}\p{N}]{0,11}$|^[\w.]+\s*=/u.test(phrase)) return
  const label = /^((?:\p{L}+[ \t]+){2,8})\((\p{Lu}{2,8})\)$/u.exec(phrase)
  if (label && label[1]!.trim().split(/\s+/u).map(word => word[0]).join('').toUpperCase() === label[2]) return
  const words = phrase.match(/(?:^|\s)\p{Script=Latin}\p{Ll}{2,}(?=$|[\s.,;:!?…])/gu)
  if (words && words.length >= 2) return phrase
}

function quoteWarning(notice: string) {
  return notice.replace('citation', 'quotation').replace('文献', '引文').replace('文獻', '引文')
    .replace('出典', '引用').replace('문헌', '인용문')
}

function pageWarning(notice: string) {
  return notice.replace('citation', 'page').replace('文献', '页码').replace('文獻', '頁碼')
    .replace('出典', 'ページ').replace('문헌', '페이지')
}

function citationUrl(raw: string) {
  if (raw.startsWith('//')) return paperUrl('https:' + raw)
  return paperUrl(/^https?:\/\//iu.test(raw) ? raw : 'https://' + raw)
}

function isArticle(url: URL) {
  return /(?:^|\.)(?:doi\.org|arxiv\.org)$/iu.test(url.hostname) ||
    /\/(?:doi|articles?|papers?|journals?|publications?|preprints?|abs|10\.\d{4,9})(?:[/.]|$)/iu.test(url.pathname)
}

// Only canonical resolvers may supply a clickable identifier. A different
// host containing an approved DOI in its path or query is not that paper.
function matchingIdentifier(raw: string, paper: Paper) {
  const url = /^(?:(?:https?:)?\/\/|(?:dx\.)?doi\.org\/|(?:www\.)?arxiv\.org\/)/iu.test(raw) ? citationUrl(raw) : undefined
  if (url ? /^(?:www\.)?arxiv\.org$/iu.test(url.hostname) : /^arxiv\b/iu.test(raw)) {
    if (!paper.arxiv || url?.port || url?.search) return false
    const id = normalizeArxiv(url?.href ?? raw.replace(/^arxiv\s*:?\s*/iu, ''))
    return !!id && id === normalizeArxiv(paper.arxiv)
  }
  if (!paper.doi) return false
  if (url && (!/^(?:dx\.|www\.)?doi\.org$/iu.test(url.hostname) || url.port || url.search)) return false
  const id = normalizeDoi(url?.href ?? raw.replace(/\s+/gu, '').replace(/%2f/iu, '/'))
  return !!id && id === normalizeDoi(paper.doi)
}

type Range = { start: number; end: number }
type Span = Range & {
  kind: string
  matches?: Paper[]
  related?: Paper[]
  replacement?: string
  quote?: { phrase: string; pages: Range[] }
}

// A location belongs to the actual words in the report. Distinct findings
// can cite the same read. Two different reads with the same words are
// ambiguous unless the accompanying citation has resolved the attribution.
function locatedLines(phrase: string, matches: Paper[] | undefined) {
  let location: ReceiptLines | undefined
  for (const paper of matches ?? []) {
    const found = paper.locates(phrase)
    if (typeof found === 'boolean' || (location && location.id !== found.id)) return
    location = found
  }
  return location
}

function lineRange({ line, endLine }: Lines) {
  return 'L' + line + (endLine === line ? '' : '–' + endLine)
}

function checkedLocator(label: string, notice: string, location?: ReceiptLines) {
  const lines = attachedLines.test(label)
  if (!location) return lines ? notice.replace('page', 'line').replace('页码', '行号').replace('頁碼', '行號')
    .replace('ページ', '行').replace('페이지', '행') : notice
  const { line, endLine } = location
  const canonical = lineRange(location)
  if (!lines) return notice.slice(0, -1) + ' · ' + canonical + '〕'
  const [from, through = from] = label.match(/\d+/gu)!.map(Number)
  return from === line && through === endLine ? label : canonical
}

function adjacentFields(gap: string) {
  if (gap.length > 96 || /\n\s*(?:[-*+]\s|\d+[.)]\s|#)/u.test(gap)) return false
  const label = gap.replace(/[\s,，:：.·—\-*_\u0060()[\]（）]/gu, '')
  return !label || /^(?:的|the)?(?:doi|数字对象标识符|文献标识符)(?:为|是|is)?$/iu.test(label)
}

type DisplayOptions = {
  literature?: boolean
  reference?: boolean
  showLines?: boolean
  analysis?: boolean
  descriptive?: boolean
  rows?: () => readonly RowAnchor[]
}

// A timestamp in inline code can identify a row in the following prose. Check
// the complete line before splitting its backticks. Never edit a code fence.
function checkRowPositions(line: string, rows: DisplayOptions['rows']) {
  if (!rows || !/行|索引|\b(?:index|line|row)\b/iu.test(line) || !/\d{4}-\d\d-\d\d/u.test(line)) return line
  const issues = rowReferenceIssues(line, rows())
  if (!issues.length) return line
  const notice = /[ぁ-ヿ]/u.test(line) ? '〔行番号未確認〕'
    : /[가-힣]/u.test(line) ? '〔행 번호 미확인〕'
    : /[號數據欄]/u.test(line) ? '〔行號未核驗〕'
    : /\p{Script=Han}/u.test(line) ? '〔行号未核验〕' : '〔unverified row〕'
  for (const { start, end } of issues.reverse()) line = line.slice(0, start) + notice + line.slice(end)
  return line
}

function filterProse(raw: string, papers: Paper[], notice: string, options: DisplayOptions = {}) {
  const { literature, showLines, descriptive } = options
  // Normalize for recognition only. Rebuild with original offsets so that
  // prose, paths, units, line endings and approved citations stay unchanged.
  const plain = raw.replace(/[０-９Ａ-Ｚａ-ｚ．／：＂]/gu, c => c.normalize('NFKC'))
  const positions: number[] = []
  const identifiersText = plain.replace(/\p{Cf}/gu, '')
  // Keep full-width parenthetical commentary out of bare DOI and URL suffixes.
  const text = identifiersText.replace(/[（）]/gu, c => c.normalize('NFKC'))
  if (text.length !== raw.length) {
    for (const m of plain.matchAll(/[^\p{Cf}]/gu)) {
      positions.push(m.index)
      if (m[0].length === 2) positions.push(m.index + 1)
    }
  }
  const spans: Span[] = []
  const pages = new Map<Span, Range & { matches: Paper[] }>()
  const changes: { start: number, end: number, replacement: string }[] = []
  if (options.analysis) {
    const replacement = notice === '〔文献未核验〕' ? '〔证据不足〕' : notice === '〔文獻未核驗〕' ? '〔證據不足〕'
      : notice === '〔出典未確認〕' ? '〔根拠不足〕' : notice === '〔미확인 문헌〕' ? '〔근거 부족〕' : '〔insufficient evidence〕'
    for (const span of unsupportedInferences(text, !!descriptive)) changes.push({ ...span, replacement })
  }
  const unverifiedPage = pageWarning(notice)
  function mark(start: number, value: string, kind: string, matches?: Paper[]) {
    const span: Span = { start, end: start + value.length, kind, matches }
    spans.push(span)
    return span
  }
  // A bibliography marker copied into prose cannot certify a claim.
  if (literature) {
    for (const m of text.matchAll(new RegExp(bodyMarker, 'gu'))) mark(m.index, m[0], 'locator', [])
  }
  function* bylines(value: string) {
    yield* authorLists(value)
    for (const pattern of [authorYearCitation, narrativeCitation, reportingCitation]) yield* value.matchAll(pattern)
    if (literature) yield* value.matchAll(shortPageCitation)
  }
  function markByline(start: number, value: string, fragment = value) {
    const names = compact(fragment)
    const matches: Paper[] = [], related: Paper[] = []
    for (const paper of papers) {
      const match = bylineMatch(paper, names)
      // Reference items are rebuilt from the exact title's record. The
      // supplied author text is never displayed in that path.
      if (match === 'exact' || (options.reference && match === 'family')) matches.push(paper)
      else if (match === 'family') related.push(paper)
    }
    const author = mark(start, value, 'author', matches)
    if (literature && showLines && !matches.length && related.length) author.related = related
    return author
  }
  for (const m of bylines(text)) markByline(m.index, m[0])
  // Recognize the very same citation grammar when the year is followed
  // by a page/section note. Do not license another identifier inside it.
  for (const note of text.matchAll(/(\d{4}[a-z]?)([,，;；][^()\r\n]*)\)/gu)) {
    const start = Math.max(0, note.index - 256)
    const end = note.index + note[0].length
    const prefix = text.slice(start, note.index) + note[1] + ')'
    const sample = prefix + text.slice(end, end + 40)
    for (const m of bylines(sample)) {
      if (m.index + m[0].length !== prefix.length) continue
      const from = start + m.index
      const safe = note[2]!.slice(1).trim() === unverifiedPage ||
        (/^[,，;；][\p{L}\p{M}\p{N}§. ,，:：–—\-]{1,96}$/u.test(note[2]!) &&
         !/\d{4}|(?:doi|arxiv|pmc?id)\b/iu.test(note[2]!))
      const byline = markByline(from, text.slice(from, end), m[0])
      // Resolve four-digit locators separately from a second year only
      // when the citation actually introduces or follows a quotation.
      const page = literature && note[2]!.length <= 96 && notePage.exec(note[2]!)
      if (page) {
        const start = note.index + note[1]!.length + page[1]!.length
        pages.set(byline, { start, end: start + page[2]!.length, matches: byline.matches! })
      }
      if (!safe) byline.matches = []
      if (!page) byline.related = undefined
    }
  }
  // Prefer the complete list over a shorter citation ending at the same year.
  const authors = spans.filter(s => s.kind === 'author').sort((a, b) => a.end - b.end || b.start - a.start)
  for (const m of text.matchAll(markdown)) {
    const label = compact(m[1]!)
    const url = m[2]!.startsWith('//') ? citationUrl(m[2]!) : paperUrl(m[2]!)
    if (!url) continue
    const byline = spans.filter(s => s.kind === 'author' && s.start > m.index && s.end <= m.index + 1 + m[1]!.length)
    const citation = referenceLabel.test(label) || /[《『]/u.test(label) || byline.length ||
      label.search(authorYearCitation) >= 0 || label.search(narrativeCitation) >= 0
    if (!isArticle(url) && !citation && !papers.some(p => compact(p.title) === label)) {
      mark(m.index, m[0], 'ordinary')
      continue
    }
    const matches = papers.filter(p => matchingIdentifier(m[2]!, p) &&
      (compact(p.title) === label || bylineMatch(p, label) === 'exact' || referenceLabel.test(label) || matchingIdentifier(label, p) ||
        byline.some(s => s.matches?.includes(p) && compact(text.slice(s.start, s.end)) === label)))
    mark(m.index, m[0], 'link', matches)
  }
  for (const pattern of [urls, bareDoi, identifiers]) {
    for (const m of identifiersText.matchAll(pattern)) {
      let value = m[0].replace(/[.,;:!?]+$/u, '')
      const wrap = text.slice(Math.max(0, m.index - 3), m.index).match(/(?:\u0060{1,3}|\*{1,3})$/u)?.[0]
      if (wrap && value.endsWith(wrap)) value = value.slice(0, -wrap.length)
      if (value.endsWith(')') && !value.includes('(')) value = value.slice(0, -1)
      if (pattern === urls) {
        const url = citationUrl(value)
        if (url && !isArticle(url)) {
          mark(m.index, value, 'ordinary')
          continue
        }
      } else if (pattern === bareDoi && /^10\.\d+\/\d+$/u.test(value) && /^\s*=/.test(text.slice(m.index + value.length))) {
        continue
      }
      mark(m.index, value, 'identifier', papers.filter(p => matchingIdentifier(value, p)))
    }
  }
  for (const m of text.matchAll(titles)) {
    // Quotation marks and paired Markdown delimiters are presentation.
    // Preserve interior punctuation, hyphens, numbers and mathematical signs.
    const nearby = text.slice(Math.max(0, m.index - 48), m.index)
    const inline = literature && m[5] ? inlineQuotation(m[0], nearby) : undefined
    const words = (inline ?? m[1] ?? m[2] ?? m[3] ?? m[5])!
    const phrase = /^(\x60+)([^\x60\n]+)\1$/u.exec(words)?.[2] ?? words
    const title = compact(phrase)
    // A parenthetical citation immediately after a quotation attributes
    // the words to that record. Do not infer this across sentences or lines.
    const end = m.index + m[0].length
    const trailing = literature && (m[3] || m[5]) ? spans.find(s => s.kind === 'author' &&
      s.start >= end && s.start - end <= 8 && text[s.start] === '(' && /^[ \t*_]*$/u.test(text.slice(end, s.start))) : undefined
    const markQuote = () => {
      const attached: Range[] = []
      if (literature) {
        const leading = authors.findLast(s => {
          if (s.end > m.index || m.index - s.end > 96) return false
          const gap = text.slice(s.end, m.index)
          return adjacentFields(gap) || pageAttribution.test(gap) || (gap.length < 48 && attribution.test(gap))
        })
        for (const author of [leading, trailing]) {
          if (!author) continue
          const page = pages.get(author)
          if (page) {
            author.matches = page.matches
            pages.delete(author)
            attached.push(page)
          }
          // Never assign a quote on the strength of initials alone. A
          // uniquely located passage can stand under its checked title
          // when only the initials in the adjacent attribution were wrong.
          if (!author.matches?.length && author.related) {
            const located = author.related.filter(p => p.locates(phrase))
            const title = located[0]?.title
            if (title && locatedLines(phrase, located) && !/[\r\n<>|\u0060《》]|\]\s*\(/u.test(title)) {
              author.matches = located
              author.replacement = '《' + title + '》'
            }
          }
        }
      }
      const matches = (trailing?.matches ?? papers).filter(p => p.locates(phrase))
      if (trailing) trailing.matches = matches
      mark(m.index, m[0], 'quote', matches).quote = { phrase, pages: attached }
    }
    if (m[5]) {
      if (inline || (literature && attribution.test(nearby))) markQuote()
      continue
    }
    const titleMatches = papers.filter(p => compact(p.title) === title)
    if (m[3] && !titleMatches.length) {
      const nearAuthor = trailing || spans.some(s => s.kind === 'author' && s.end <= m.index &&
        (m.index - s.end <= 4 || (m.index - s.end <= 96 && pageAttribution.test(text.slice(s.end, m.index)))))
      const literal = literature && directQuotation(nearby, phrase)
      if (!literal && !nearAuthor && !paperLabel.test(nearby.slice(-24))) continue
      // A short variable following an author or a mention of a paper need
      // not be a title. Explicit title and quotation cues still take priority.
      const label = /^(?:\p{L}[\p{M}\p{N}]*|[\p{Lu}\p{N}·⋅._−+-]{2,16}|\p{Script=Greek}\p{L})$/u.test(title)
      const named = introducesTitle.test(nearby)
      if (!literal && !named && label) continue
      if (!named && (literal || (literature && nearAuthor))) {
        markQuote()
        continue
      }
    }
    mark(m.index, m[0], 'title', titleMatches)
  }

  if (!literature && !spans.length && !changes.length) return raw
  let cursor = 0
  let previous: Span | undefined
  // Check paraphrases between citations, never the quoted words themselves.
  // A nearby explicit attribution narrows the set of possible originals.
  function checkMeasurements(end: number, next?: Span) {
    if (!literature || cursor >= end) return
    const gap = text.slice(cursor, end)
    if (!mayIncludeQuantity(gap)) return
    const parts = gap.split(/(?:[。;；\n]|\.(?!\d))/u)
    let start = cursor
    for (const [index, part] of parts.entries()) {
      if (mayIncludeQuantity(part)) {
        // A title, a resolver or a Markdown link can attribute a result
        // just as directly as an author-year label. Never pool measurements
        // from the next sentence or from a differently cited paper.
        const source = (span: Span | undefined) => span &&
          ['author', 'identifier', 'title', 'link'].includes(span.kind) && span.matches?.length ? span : undefined
        const leading = !index && source(previous)
        const trailing = index === parts.length - 1 && next &&
          (text[next.start] === '(' || /[(（]\s*$/u.test(part)) && source(next)
        const candidates = leading ? leading.matches : trailing ? trailing.matches : papers
        const readings = candidates?.map(paper => paper.facts ?? []) ?? []
        // An edition qualifier can precede the author, outside this gap.
        const lead = !index && previous?.kind === 'author' ? text.slice(Math.max(0, previous.start - 120), previous.start) : ''
        for (const conflict of paperConflicts(part, readings, lead, candidates !== papers)) {
          const replacement = notice.replace('citation', 'measurement scope').replace('文献', '量值口径')
            .replace('文獻', '量值定義').replace('出典', '測定範囲').replace('문헌', '측정 범위')
          changes.push({ start: start + conflict.start, end: start + conflict.end, replacement })
        }
      }
      start += part.length + 1
    }
  }
  const offset = (index: number) => index === 0 ? 0 : positions[index] ?? (index === text.length ? raw.length : index)
  for (const span of spans.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (span.start < cursor) continue
    checkMeasurements(span.start, span)
    // Adjacent fields of a single citation must refer to the same record.
    const gap = text.slice(cursor, span.start)
    const linkedQuote = span.kind === 'quote' && ((previous?.kind === 'author' && (gap.length <= 4 || (gap.length <= 96 && pageAttribution.test(gap)))) ||
      (gap.length < 48 && attribution.test(gap)))
    if (previous?.matches && span.matches && previous.kind !== span.kind && (adjacentFields(gap) || linkedQuote)) {
      // A rejected byline stays rejected. An independently matched title
      // or resolver can still identify that same original.
      const candidates = !previous.matches.length && previous.related && ['title', 'identifier', 'link'].includes(span.kind)
        ? previous.related : previous.matches
      span.matches = span.matches.filter(p => candidates.includes(p))
    }
    previous = span
    if (span.matches?.length === 0) {
      changes.push({ start: span.start, end: span.end, replacement: span.kind === 'quote' ? quoteWarning(notice) : notice })
    } else if (span.replacement) {
      changes.push({ start: span.start, end: span.end, replacement: span.replacement })
    }
    if (literature && span.quote) {
      // A rejected quotation must not leave its page claim behind. A
      // verified one has receipt coordinates, never an inferred print page.
      const { phrase, pages: attached } = span.quote
      const from = Math.max(0, span.start - 96)
      for (const [base, match] of [[from, beforeQuote.exec(text.slice(from, span.start))],
        [span.end, afterQuote.exec(text.slice(span.end, span.end + 96))]] as const) {
        if (!match) continue
        const start = base + match.index + match[0].indexOf(match[1]!)
        // A parenthesis containing only the rejected quote's own locator
        // needs no second warning. Keep bylines and any commentary intact.
        if (!span.matches?.length && base === span.end && /^[ \t]*\(/u.test(match[0])) {
          const end = start + match[1]!.length
          const close = /^[ \t]*\)/u.exec(text.slice(end, end + 96))
          if (close) {
            changes.push({ start: span.end, end: end + close[0].length, replacement: '' })
            continue
          }
        }
        attached.push({ start, end: start + match[1]!.length })
      }
      for (const { start, end } of attached) {
        // Saved reports are checked, not annotated. Revalidate an existing
        // line marker on every pass, including after a source was replaced.
        const label = text.slice(start, end)
        const replacement = showLines || label[0] === '〔' || attachedLines.test(label)
          ? checkedLocator(label, unverifiedPage, locatedLines(phrase, span.matches)) : unverifiedPage
        changes.push({ start, end, replacement })
      }
    }
    cursor = span.end
  }
  checkMeasurements(text.length)
  if (literature) {
    // Visit only gaps between the sorted spans. Links, titles and bylines
    // already have their own rules. A short quoted label can name a method.
    let i = 0
    for (const match of text.matchAll(prosePage)) {
      const start = match.index
      while (i < spans.length && spans[i]!.end <= start) i++
      if (i < spans.length && spans[i]!.start <= start) continue
      const before = text.slice(Math.max(spans[i - 1]?.end ?? 0, start - 48), start)
      if (/[”"»」][ \t*_]*\([ \t*_]*$/u.test(before)) continue
      // An exact quotation's line marker already queued above takes priority.
      changes.push({ start, end: start + match[0].length, replacement: unverifiedPage })
    }
  }
  // A rejected attribution takes precedence over a locator inside it.
  let result = ''
  cursor = 0
  for (const change of changes.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (change.start < cursor) continue
    result += raw.slice(offset(cursor), offset(change.start)) + change.replacement
    cursor = change.end
  }
  return result + raw.slice(offset(cursor))
}

const referencesHeading = /^(?:#{1,6}\s*)?(?:references|bibliography|literature cited|参考文献|參考文獻|引用文献|참고문헌)\s*[:：]?\s*$/iu
const listItem = /^([ \t]*(?:[-*+]|\[\d+\]|\d+[.)])\s+)/u
const sourceLabel = /^(?:(?:[论論]文|文[献獻])?[来來]源|出[处處]|文[献獻]|sources?|references?)\s*[:：]\s*/iu
const bylineEntry = /^[\p{L}\p{M}.,，、&'’ -]{2,200}[（(]\d{4}[）)][.,，。]\s*\S/u
const invertedByline = /^\p{Lu}[\p{L}\p{M}'’ -]{0,64}[,，]\s*\p{Lu}\./u
const referenceTable = /[|][^|\r\n]*[|]/u
const bodyLabels: Record<string, string> = {
  '〔文献未核验〕': '复核正文', '〔文獻未核驗〕': '經核驗的正文', '〔出典未確認〕': '照合済みの本文',
  '〔미확인 문헌〕': '확인된 본문', '〔unverified citation〕': 'reviewed body',
}
const bodyMarker = new RegExp('〔(?:' + Object.values(bodyLabels).join('|') + ') L[^〕\\r\\n]*〕', 'u')

// Index only the passages accepted in the review, at the bibliography
// entry for their own original. Never attach these lines to a failed quote
// or pool coordinates from different reads of the same publication.
function reviewedLocations(records: Paper[], notice: string) {
  const id = records[0]?.reviewed?.id
  const lines: Lines[] = []
  for (const { reviewed } of records) {
    if (!reviewed || reviewed.id !== id) return ''
    lines.push(reviewed)
    if (reviewed.scope) lines.push(reviewed.scope)
  }
  lines.sort((a, b) => a.line - b.line || a.endLine - b.endLine)
  return ' 〔' + bodyLabels[notice] + ' ' + [...new Set(lines.map(lineRange))].join(', ') + '〕'
}

// A citation list may contain fields (journal, pages, author initials) we
// have no evidence for. Render the located record from the receipt instead
// of approving the rest of a line because its DOI happened to be genuine.
function referenceItem(raw: string, papers: Paper[], notice: string, showLines: boolean) {
  const prefix = listItem.exec(raw)?.[0] ?? ''
  const suffix = raw.slice(raw.trimEnd().length)
  const text = compact(raw.slice(prefix.length).replace(/[\p{Cf}*\u0060]/gu, ''))
  const matches = new Set<string>()
  const records: Paper[] = []
  for (const paper of papers) {
    const title = compact(paper.title)
    const parts = text.split(title)
    if (parts.length !== 2 || !/(?:^|[\s\p{P}])$/u.test(parts[0]!) ||
        !/^(?:$|[\s\p{P}])/u.test(parts[1]!)) continue
    const outside = parts.join(' ')
    const doi = paper.doi && normalizeDoi(paper.doi)
    const arxiv = paper.arxiv && normalizeArxiv(paper.arxiv)
    const articleLinks = [...outside.matchAll(urls)].filter(m => {
      const url = citationUrl(m[0])
      return url && isArticle(url)
    })
    const ids = [...outside.matchAll(bareDoi), ...outside.matchAll(identifiers), ...articleLinks]
    if (ids.some(m => !matchingIdentifier(m[0].replace(/[.,;:|)\]]+$/u, ''), paper))) continue
    if (paper.year && [...outside.matchAll(/[（(](\d{4})[）)]/gu)].some(m => Number(m[1]) !== paper.year)) continue
    const author = paper.author && compact(paper.author)
    const fields = [author, paper.year && '(' + paper.year + ')', '《' + title + '》',
      doi && 'https://doi.org/' + doi, arxiv && 'https://arxiv.org/abs/' + arxiv]
    const entry = fields.filter(Boolean).join(' ')
    if (/[\r\n<>|\u0060]|\]\s*\(/u.test(entry)) continue
    matches.add(entry)
    records.push(paper)
  }
  const approved = matches.size === 1 && filterProse(text, records, notice, { reference: true }) === text
    ? matches.values().next().value : undefined
  const locations = approved && (showLines || bodyMarker.test(raw)) ? reviewedLocations(records, notice) : ''
  // Keep a separately delimited limitation after the citation. Check the
  // whole reference above first so a second identifier cannot be detached.
  const tail = /[;；][^;；\r\n]{1,512}[。.!?]$/u.exec(raw.trimEnd())
  const note = approved && tail && (sourceLabel.test(text) || bodyMarker.test(text)) &&
    /(?:\b(?:only|excerpt|limited to|unavailable)\b|[仅僅]|[节節][选選]|摘[录錄]|限[于於]|未[见見核读讀])/iu.test(tail[0]) &&
    compact(raw.slice(0, tail.index)).includes(compact(records[0]!.title))
    ? filterProse(tail[0], records, notice, { literature: true, showLines }) : ''
  return prefix + (approved ?? notice) + locations + note + suffix
}

function startsReference(line: string, inList: boolean) {
  const item = listItem.exec(line)?.[0]
  const clean = line.slice(item?.length ?? 0).replace(/[*_\u0060]/gu, '').trim()
  const plain = clean.replace(sourceLabel, '')
  if (inList && (item || /\d{4}|[《『]/u.test(plain))) return true
  if (item?.includes('[') && /\b\d{4}\b/u.test(plain)) return true
  if (plain.includes('《') && bodyMarker.test(plain)) return true
  if (plain !== clean && (invertedByline.test(plain) || (/^\p{Lu}\.\s*\p{Lu}/u.test(plain) &&
      (/[《『]/u.test(plain) || plain.search(bareDoi) >= 0 || plain.search(identifiers) >= 0)))) return true
  if (item && invertedByline.test(plain) && (plain.search(bareDoi) >= 0 || plain.search(identifiers) >= 0)) return true
  if (bylineEntry.test(plain) && (/[,，]\s*\p{Lu}\./u.test(plain) || (item && plain.search(bareDoi) >= 0) ||
      (plain !== clean && /\p{Lu}\.|[&、《『]|\band\b/u.test(plain)))) return true
  // Consecutive Markdown cells in the same bibliographic row are one
  // record even if an unverified journal name interrupts the fields.
  return referenceTable.test(plain) && (plain.search(bareDoi) >= 0 || plain.search(identifiers) >= 0) &&
    (/[《『]/u.test(plain) || plain.search(narrativeCitation) >= 0 || plain.search(authorYearCitation) >= 0)
}

// Keep only a single notice for adjacent list items whose entire evidence
// was removed. Literal markers, mixed findings and layout boundaries survive.
function compactOmissions(raw: string, safe: string, notice: string) {
  if (safe === raw) return safe
  const before = raw.split(/(?<=\n)/u)
  const lines = safe.split(/(?<=\n)/u)
  if (before.length !== lines.length) return safe
  const quote = quoteWarning(notice)
  const page = pageWarning(notice)
  const omission = warning(raw, true)
  const output: string[] = []
  let previous = ''
  for (const [i, line] of lines.entries()) {
    const source = before[i]!
    const prefix = listItem.exec(line)?.[0]
    if (prefix && source !== line && source.startsWith(prefix) && !source.includes('|') &&
        !source.includes(notice) && !source.includes(quote) && (line.includes(notice) || line.includes(quote))) {
      const rest = line.slice(prefix.length).replaceAll(notice, '').replaceAll(quote, '').replaceAll(page, '').trim()
        .replace(/^[（(]|[）)][。.]?$/gu, '').trim().replace(/^(?:同上|ibid\.?|상동)\s*[,，]?\s*/iu, '')
      if (!rest || /^(?:pp?\.\s*\d+(?:\s*[-–—,，、]\s*\d+)*|第\s*\d+\s*[页頁]|\d+\s*(?:쪽|ページ))$/iu.test(rest)) {
        const family = prefix.replace(/\d+/u, '#')
        const item = family === previous ? output.pop()!.trimEnd() : prefix + omission
        output.push(item + (line.match(/\r?\n$/u)?.[0] ?? ''))
        previous = family
        continue
      }
    }
    output.push(line)
    previous = ''
  }
  return output.join('')
}

function display(text: string, papers: Paper[], options: DisplayOptions) {
  const { literature = false, showLines = false } = options
  const notice = warning(text)
  let fence = '', references = false, paragraph = '', entry = ''
  const output: string[] = []
  function flush() {
    if (entry) output.push(referenceItem(entry, papers, notice, literature && showLines))
    if (paragraph) output.push(filterProse(paragraph, papers, notice, options))
    entry = paragraph = ''
  }
  function literal(value: string) {
    flush()
    output.push(value)
  }
  // Audit wrapped fields in the same paragraph. A blank line or a code
  // fence ends the citation context.
  for (const line of text.split(/(?<=\n)/u)) {
    const marker = /^ {0,3}(\u0060{3,}|~{3,})/u.exec(line)?.[1]
    if (fence) {
      if (marker?.startsWith(fence) && !line.trim().slice(marker.length)) fence = ''
      literal(line)
      continue
    }
    if (marker) { fence = marker; literal(line); continue }
    if (!line.trim()) { literal(line); continue }
    if (referencesHeading.test(line.replace(/[*_]/gu, '').trim())) {
      references = true
      literal(line)
      continue
    }
    if (/^ {0,3}#/u.test(line)) { references = false; flush() }
    if (entry && /^[ \t]+/u.test(line) && !listItem.test(line) && !referenceTable.test(line)) {
      entry += line
      continue
    }
    if (startsReference(line, references)) {
      flush()
      entry = line
      continue
    }
    if (entry && references && !listItem.test(line) && !referenceTable.test(line)) {
      entry += line
      continue
    }
    if (entry) flush()
    const parts = checkRowPositions(line, options.rows).split(/(\x60+[^\x60]*\x60+)/gu)
    for (const [i, part] of parts.entries()) {
      // Backticks around a bare DOI are common in Markdown bibliographies.
      const quoted = /[“"«「《『]\s*$/u.test(paragraph) && /^\s*[”"»」》』]/u.test(parts[i + 1] ?? '')
      const cited = i % 2 && literature && (attribution.test(paragraph) || inlineQuotation(part, paragraph))
      if (i % 2 && !quoted && !cited && !/^\u0060+\s*(?:(?:doi\s*:\s*)?10\s*\.|https?:\/\/|arxiv\s*:|pmc?id\s*:|[《『])/iu.test(part)) literal(part)
      else paragraph += part
    }
  }
  flush()
  return compactOmissions(text, output.join(''), notice)
}

// Apply the same citation checks to the exact read-back text before
// accepting a native report. Never rewrite the saved file or publish its text.
export function checkReportCitations(
  documents: Iterable<string>, claims: Assessment[], results: AssessmentProof[],
  sources: ReturnType<typeof studySources>, purpose: 'analysis' | 'literature' | 'design',
  rows?: DisplayOptions['rows'],
) {
  const papers = linkedPapers(claims, results, sources, Infinity, purpose === 'literature')
  const descriptive = purpose === 'analysis' && linkedDescriptions(claims, results, (id, objective) => {
    const source = sources.get(id)
    return source?.kind === 'calculation' && source.objective === objective && !source.superseded
  })
  const options = { literature: purpose === 'literature', analysis: purpose === 'analysis', descriptive,
    rows: purpose === 'analysis' ? rows : undefined }
  for (const text of documents) if (display(text, papers, options) !== text) return false
  return true
}

export function libraryPublicationFilter(rows: readonly Message[], agentId?: string) {
  if (agentId) return
  const papers = libraryPapers(collectStudyReceipts(rows))
  return (text: string) => display(text, papers, { literature: true })
}

/** Construct once per visible main-turn request. No reader, model or mutable session state. */
export function studyPublicationFilter(rows: readonly Message[], agentId?: string) {
  if (agentId) return
  const index = rows.findLastIndex(isRecallPrompt)
  if (index < 0 || rows.length - index > 4096) return
  const prompt = parts(rows[index]!).find(p => p.type === 'text')?.text ?? ''
  const explicit = envelope.test(prompt)
  if (!explicit && !rows.slice(index + 1).some(row => row.type === 'assistant' &&
      parts(row).some(block => block.type === 'tool_use' && block.name === STUDY_TOOL_NAME))) return
  const history = collectStudyReceipts(rows)
  if (!history.available) return
  const plan = history.checkpoints.find(verifiedStudyPlan)
  if (!plan && !explicit) return
  const purpose = (plan?.input as { purpose?: string } | undefined)?.purpose
  const review = plan && currentStudyReview(history, plan.index)
  const sources = review && studySources(history.receipts)
  const papers = review && sources ? linkedPapers(review.claims, review.results, sources, review.started, purpose === 'literature') : []
  const descriptive = !!(plan && review && sources && purpose === 'analysis' &&
    linkedDescriptions(review.claims, review.results, (id, objective) => history.checkpoints.some(entry => {
      if (entry.started <= plan.index || entry.index >= review.started) return false
      const input = entry.input as { action?: string; source?: string; objective?: string }
      const result = entry.result as { action?: string; status?: string; id?: string }
      if ((input.action !== 'analyze' && input.action !== 'series') || input.objective !== objective ||
          result.action !== input.action || result.status !== 'computed' || result.id !== id || !input.source) return false
      const reads = calculationReads(input)
      return reads.length > 0 && reads.every(read => {
        const source = sources.get(read)
        return source?.kind === 'read' && source.complete && source.index < entry.started && usable(source)
      })
    })))
  // A reviewed plan can outlive its reminder. Share this verified result with
  // tool advertisement without a second scan or any cross-turn state.
  const options: DisplayOptions = { literature: purpose === 'literature', analysis: purpose === 'analysis', showLines: true, descriptive }
  if (plan && purpose === 'analysis') {
    let anchors: RowAnchor[] | undefined
    options.rows = () => anchors ??= getStudy().studyRowAnchors(history, sources ?? studySources(history.receipts), plan.index)
  }
  return Object.assign((text: string) => display(text, papers, options), { hasPlan: !!plan })
}
