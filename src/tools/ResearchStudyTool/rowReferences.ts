import type { TimelineInput } from './seriesEvidence.js'
import type { StudySources } from './sources.js'
import { knownInstant } from './timeAxis.js'

// row counts data records from one, including missing/quality-rejected rows.
// line counts physical file lines from one. Never infer it from a row alone.
export type RowAnchor = { utc: string, row: number, line?: number, table: string }
export type SeriesSamples = ReadonlyMap<string, { text: string, series?: TimelineInput['series'], expired?: boolean }>

type Selection = { id: string, metric?: string, utc?: string, row?: number }

// Only call with replayed samples: restore has already checked the original,
// the time evidence, settings and every computed statistic against the receipt.
export function sampleRows(samples: SeriesSamples, sources: StudySources, links?: readonly Selection[]): RowAnchor[] {
  const rows: RowAnchor[] = []
  for (const [id, sample] of samples) {
    if (sample.expired || sample.series?.stamp !== 'instant' || !sample.series.at?.length) continue
    const selection = links?.filter(link => link.id === id)
    if (selection && !selection.length) continue
    const source = sources.get(id)
    if (source?.kind !== 'calculation' || !source.parentDigest || source.state !== 'ok' || source.superseded || source.generated) continue
    const { points } = JSON.parse(source.text) as { points?: Record<string, { status: string, utc: string, row: number }> }
    // The series reader requires a single unique header and unquoted, fixed
    // width rows. Decline line arithmetic if the representation is ambiguous.
    const simple = !/["\0\u0085\u2028\u2029]|\r(?!\n)|(?:^|\n)[ \t]*\r?\n/u.test(sample.text)
    for (const { status, utc, row } of Object.values(points ?? {})) {
      if (status !== 'ok' || (selection && !selection.some(link =>
        (link.row === row && link.utc === utc) || (link.metric === 'combined.value' && sample.series?.combine)))) continue
      rows.push({ table: source.parentDigest, utc, row, ...(simple && { line: row + 1 }) })
    }
  }
  return rows
}

function instant(label: string) {
  return knownInstant(label.toUpperCase().replace(/ ?UTC$/u, 'Z').replace(' ', 'T').replace('.000', ''))
}

const timestamp = /(?<!\d)\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.000)?)?(?:Z|[+-]\d\d:\d\d| ?UTC)?)?(?!\d)/giu
const base = /(?:(?:[从自按以]\s*)?[01零〇一]\s*(?:起算|开始(?:计数|编号)?|起|为起点|基)的?|\b(?:zero|one|0|1)[ -]based\b)/iu.source
const field = /(?:不?(?:含|包括)表头|文件行号?|数据行(?:号|索引)?|(?:数据)?索引|(?:文件|数据)(?=(?:\s*第)?\s*\d+\s*行)|\b(?:file\s+(?:line|row)|(?:data\s+)?(?:row(?:\s+index)?|index))\b)/iu.source
const parenthetical = '[(（]\\s*(' + base + ')\\s*[)）]'
const reference = new RegExp(
  '(?:(' + base + ')\\s*)?(' + field + ')(?:\\s*' + parenthetical + ')?' +
  /(?:\s*(?:是|为|位于|在|[:：=#]|\bis\b))?(?:\s*第)?\s*(\d{1,7})(?!\w|[.]\d|(?:\s*行)?\s*[-~–—至到]\s*第?\d)(?:\s*行)?/.source +
  '(?:\\s*' + parenthetical + ')?',
  'giu',
)
const qualified = /\b(?:no|not|if|maybe|might|possibly|whether|unknown|example)\b|并非|不是|假如|如果|是否|可能|示例|未确认|不确定/iu

function mismatched(row: RowAnchor, hit: RegExpMatchArray) {
  const [, before, kind, middle, position, after] = hit
  const bases = [before, middle, after].filter(Boolean)
  if (bases.length > 1) return
  const physical = /^(?:含表头|包括表头|文件|file\s)/iu.test(kind!)
  // A bare "index" has no agreed origin or meaning. A bare "row" may
  // include the header. Only compare positions with explicit semantics.
  if (!physical && !bases.length && (!/^(?:不|数据|data\s)/iu.test(kind!) || /索引|index/iu.test(kind!))) return
  const value = physical ? row.line : row.row
  const zeroBased = bases[0] && /[0零〇]|zero/iu.test(bases[0])
  return value !== undefined && Number(position) !== value - (zeroBased ? 1 : 0)
}

export function rowReferenceIssues(text: string, anchors: readonly RowAnchor[]) {
  const issues: { start: number, end: number }[] = []
  if (!anchors.length) return issues
  const rows = new Map<number, RowAnchor | null>()
  for (const item of anchors) {
    const time = instant(item.utc)
    if (time === null) continue
    const previous = rows.get(time)
    if (previous === undefined) rows.set(time, item)
    else if (previous && (previous.table !== item.table || previous.row !== item.row)) rows.set(time, null)
  }
  // Keep inline timestamp labels and semicolons with their sentence. A
  // second date, another station at this time or an unknown zone is ambiguous.
  const prose = text.replace(/[０-９]/gu, digit => digit.normalize('NFKC'))
    .replace(/[“"«「『‘][^“”"«»「」『』‘’\n]+[”"»」』’]/gu, quote => ' '.repeat(quote.length))
  let offset = 0
  for (const boundary of prose.matchAll(/[。！？!?\r\n]|\.(?=\s|$)|$/gu)) {
    const start = offset
    const sentence = prose.slice(start, boundary.index)
    offset = boundary.index + boundary[0].length
    if (/[?？]/u.test(boundary[0]) || qualified.test(sentence)) continue
    const labels = sentence.match(timestamp)
    if (labels?.length !== 1) continue
    const time = instant(labels[0]!)
    const row = time === null ? null : rows.get(time)
    if (!row) continue
    for (const hit of sentence.matchAll(reference)) {
      if (!mismatched(row, hit)) continue
      issues.push({ start: start + hit.index, end: start + hit.index + hit[0].length })
    }
  }
  return issues
}
