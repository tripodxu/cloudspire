import type { BibliographyInput, Citation } from './bibliography.js'

const risTypes = new Map([
  ['JOUR', 'article'], ['EJOUR', 'article'], ['CPAPER', 'inproceedings'], ['CONF', 'inproceedings'],
  ['BOOK', 'book'], ['CHAP', 'incollection'], ['RPRT', 'techreport'], ['THES', 'phdthesis'],
])

export function materialKind(kind?: string) {
  if (kind === 'journal-article') return 'article'
  if (kind === 'proceedings-article') return 'inproceedings'
  if (kind === 'collection') return 'book'
  if (kind === 'inbook') return 'incollection'
  return kind
}

// A draft flag can describe an article (including a conference paper).
// A book, chapter or report must retain its own material type.
export function asPreprint(kind: string) {
  return ['article', 'inproceedings', 'unpublished', 'misc'].includes(materialKind(kind) ?? '') ? 'preprint' : kind
}

function yearOf(value: string | undefined) {
  if (value && /^[1-9]\d{0,3}$/u.test(value)) return Number(value)
  const year = value?.match(/(?:^|\D)(\d{4})(?!\d)/u)?.[1]
  return year ? Number(year) : undefined
}

export function* readRis(text: string): Generator<BibliographyInput> {
  const values = new Map<string, string[]>()
  const first = (tag: string) => values.get(tag)?.[0]
  let active: string[] | undefined
  let start = 0
  let lineCount = 0
  for (const match of text.matchAll(/[^\r\n]+/gu)) {
    const line = match[0]
    if (!line.trim()) continue
    if (!lineCount) start = match.index!
    if (++lineCount > 8192 || match.index! - start + line.length > 262_144) throw new RangeError()
    const tag = /^([A-Z0-9]{2})[ \t]+-[ \t]?(.*)$/iu.exec(line)
    if (!tag) {
      if (!active?.length) throw new SyntaxError()
      active[active.length - 1] += ' ' + line.trim()
      continue
    }
    const name = tag[1]!.toUpperCase()
    if (name === 'TY' ? values.size > 0 : !values.has('TY')) throw new SyntaxError()
    if (name !== 'ER') {
      const field = name === 'A1' ? 'AU' : name
      active = values.get(field) ?? []
      const value = tag[2]!.trim()
      if (value) active.push(value)
      values.set(field, active)
      continue
    }
    // M3 can override the edition without changing which venue TY assigns
    // to T2. Our UNPB preprint exports use JF for journals and T2 for events.
    const type = first('TY')?.toUpperCase() ?? ''
    const publication = risTypes.get(type) ?? (type === 'GEN' || type === 'UNPB' ? 'misc' : 'other')
    const kind = first('M3')?.toLowerCase() === 'preprint' ? asPreprint(publication) : publication
    // Zotero uses JO as an event alias on conference papers and C3 for the
    // proceedings title. Prefer the event, retaining the source in raw.
    const meeting = publication === 'inproceedings'
    const conference = meeting ? first('T2') ?? first('JO') ?? first('BT') ?? first('C3')
      : type === 'UNPB' && kind === 'preprint' ? first('T2') : undefined
    const journal = first('JF') ?? (meeting ? undefined : first('JO')) ?? first('JA') ?? first('J2')
    const pages = [first('SP'), first('EP')].filter(Boolean).join('-')
    const serials = values.get('SN') ?? []
    const isIssn = (v: string) => /^\d{4}-?\d{3}[0-9X]$/iu.test(v)
    yield {
      // C1 carries the event location in Zotero. Only C8 is our custom tag.
      cloudspire: values.get('C8')?.length === 1 ? first('C8') : undefined,
      kind, raw: text.slice(start, match.index! + line.length), citeKey: first('ID') ?? first('LB'),
      title: first('TI') ?? first('T1') ?? first('CT'), authors: values.get('AU'),
      year: yearOf(first('PY') ?? first('Y1') ?? first('DA')), keywords: values.get('KW'),
      doi: first('DO'), arxiv: first('AN'), url: first('UR'), abstract: first('AB') ?? first('N2'),
      journal: journal ?? (publication === 'article' ? first('T2') : undefined), conference,
      volume: first('VL'), issue: first('IS'), pages, publisher: first('PB'),
      issn: serials.find(isIssn), isbn: serials.find(v => !isIssn(v)),
    }
    values.clear()
    active = undefined
    lineCount = 0
  }
  if (values.size) throw new SyntaxError()
}

export function writeRis(item: Citation, key: string, marker?: string) {
  const kind = materialKind(item.kind)
  const type = kind === 'preprint' ? 'UNPB'
    : item.conference && (!kind || kind === 'misc') ? 'CPAPER'
    : [...risTypes].find(([, value]) => value === kind)?.[0] ?? (!kind && item.journal ? 'JOUR' : 'GEN')
  const pageRange = /^([^-]+)-([^-]+)$/u.exec(item.pages ?? '')
  const fields = {
    TY: type, M3: item.kind === 'preprint' ? 'Preprint' : undefined, ID: key, TI: item.title,
    AU: item.authors, PY: item.year, JF: item.journal,
    T2: item.conference, DO: item.doi, UR: item.url, KW: item.keywords, AB: item.abstract,
    AN: item.arxiv ? 'arXiv:' + item.arxiv : undefined, VL: item.volume, IS: item.issue,
    SP: pageRange?.[1] ?? item.pages, EP: pageRange?.[2], PB: item.publisher, SN: [item.isbn, item.issn], C8: marker,
  }
  const lines = []
  for (const [tag, field] of Object.entries(fields)) {
    for (const value of Array.isArray(field) ? field : [field]) {
      // A newline in an abstract must not turn into a new RIS record or tag.
      if (value) lines.push(tag + '  - ' + String(value).replace(/[\r\n\u2028\u2029]+/gu, ' '))
    }
  }
  return lines.join('\n') + '\nER  -'
}

type Fields = Record<string, unknown>
function fields(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyntaxError()
  return value as Fields
}

function string(value: unknown) {
  return typeof value === 'string' ? value.trim() || undefined
    : typeof value === 'number' && Number.isFinite(value) ? String(value) : undefined
}

function creators(value: unknown) {
  if (!Array.isArray(value)) return
  const names = []
  for (const entry of value) {
    const c: Fields = typeof entry === 'string' ? { literal: entry } : fields(entry)
    if (c.creatorType && c.creatorType !== 'author') continue
    const literal = string(c.literal ?? c.name)
    const family = string(c.family ?? c.lastName)
    const particle = string(c['non-dropping-particle'])
    const given = string(c.given ?? c.firstName)
    const suffix = string(c.suffix)
    const surname = [particle, family].filter(Boolean).join(' ')
    const name = literal ?? [surname, given, suffix].filter(Boolean).join(', ')
    const csl = literal ? { literal } : { family, given, 'non-dropping-particle': particle, suffix }
    if (name) names.push({ name, csl })
    if (names.length > 2000) throw new RangeError()
  }
  return names
}

// Restore just the parsed name parts when they still match the user's visible
// author list. Never copy arbitrary Zotero entry fields or undo manual edits.
function cslAuthors(item: Citation) {
  if (item.source === 'zotero' && item.raw && item.authors) {
    try {
      const envelope = fields(JSON.parse(item.raw))
      const data = fields(envelope.data ?? envelope)
      const parts = creators(data.author ?? data.creators)
      if (parts && parts.length === item.authors.length && parts.every((part, i) => part.name === item.authors?.[i])) {
        return parts.map(part => part.csl)
      }
    } catch {
      // An older or unavailable raw record does not prevent a bibliographic export.
    }
  }
  return item.authors?.map(literal => ({ literal }))
}

function issuedYear(issued: unknown) {
  if (issued && typeof issued === 'object') {
    const value = fields(issued)
    const date = value['date-parts']
    if (Array.isArray(date) && Array.isArray(date[0])) return yearOf(string(date[0][0]))
    return yearOf(string(value.raw ?? value.literal))
  }
  return yearOf(string(issued))
}

const zoteroTypes = new Map([
  ['journalArticle', 'article'], ['article-journal', 'article'], ['article', 'misc'], ['preprint', 'preprint'],
  ['paper-conference', 'inproceedings'], ['conferencePaper', 'inproceedings'], ['book', 'book'],
  ['bookSection', 'incollection'], ['chapter', 'incollection'], ['report', 'techreport'], ['thesis', 'phdthesis'],
])

// Accept Zotero's CSL JSON export as well as API v3 envelopes and local JSON exports.
// Notes and attachments never become papers or implicit filesystem reads.
export function* readZotero(text: string): Generator<BibliographyInput> {
  const input: unknown = JSON.parse(text)
  const list = Array.isArray(input) ? input : fields(input).items ?? [input]
  if (!Array.isArray(list)) throw new SyntaxError()
  for (const entry of list) {
    const envelope = fields(entry)
    const data = fields(envelope.data ?? envelope)
    const native = string(data.itemType), csl = string(data.type)
    if ([native, csl].some(type => type && ['attachment', 'note', 'annotation'].includes(type))) continue
    const kindName = native ?? csl
    // Preserve a conflict for review. An unknown explicit type is not a
    // generic article just because its metadata mentions an arXiv ID.
    const conflict = native && csl && zoteroTypes.get(native) !== zoteroTypes.get(csl)
    const publication = conflict ? 'other' : kindName ? zoteroTypes.get(kindName) ?? 'other' : 'misc'
    const kind = string(data.genre)?.toLowerCase() === 'preprint' ? asPreprint(publication) : publication
    const extra = string(data.extra)
    const custom = data.custom && typeof data.custom === 'object' && !Array.isArray(data.custom)
      ? fields(data.custom) : undefined
    const saved = custom?.['cloudspire-keywords']
    const keywords = Array.isArray(saved) && saved.every(v => typeof v === 'string') &&
      saved.join('; ') === data.keyword ? saved : data.tags ?? data.keyword ?? data.keywords
    if (Array.isArray(keywords) && keywords.length > 512) throw new RangeError()
    const tags = Array.isArray(keywords)
      ? keywords.map(v => string(v) ?? string(fields(v).tag))
      : string(keywords)?.split(/[;,，；]/u, 513).map(v => v.trim())
    if (tags && tags.length > 512) throw new RangeError()
    const container = string(data['container-title'])
    yield {
      cloudspire: custom?.cloudspire,
      kind, raw: JSON.stringify(entry), title: string(data.title), authors: creators(data.author ?? data.creators)?.map(v => v.name),
      year: issuedYear(data.issued ?? data.date ?? data.year),
      keywords: tags?.filter((v): v is string => !!v),
      citeKey: string(data['citation-key'] ?? data.citationKey ?? data.id ?? data.key ?? envelope.key),
      doi: string(data.DOI ?? data.doi) ?? extra?.match(/^DOI:[ \t]*(\S+)/imu)?.[1],
      arxiv: string(data.arxiv ?? data.arXiv ?? data.archiveID ?? data.archive_location)
        ?? extra?.match(/^arXiv:[ \t]*(\S+)/imu)?.[1],
      url: string(data.URL ?? data.url), abstract: string(data.abstract ?? data.abstractNote),
      journal: string(data.publicationTitle) ?? (kind !== 'inproceedings' ? container : undefined),
      conference: string(data.conferenceName ?? data['event-title'] ?? data.event ?? data.proceedingsTitle)
        ?? (kind === 'inproceedings' ? container : undefined),
      volume: string(data.volume), issue: string(data.issue), pages: string(data.page ?? data.pages),
      publisher: string(data.publisher), isbn: string(data.ISBN), issn: string(data.ISSN),
    }
  }
}

const cslTypes = new Map([
  ['article', 'article-journal'], ['book', 'book'], ['incollection', 'chapter'], ['inproceedings', 'paper-conference'],
  ['phdthesis', 'thesis'], ['techreport', 'report'],
])

export function writeZotero(item: Citation, key: string, marker?: string) {
  const saved = item.keywords?.some(v => /[,;，；]/u.test(v)) ? item.keywords : undefined
  const kind = materialKind(item.kind)
  const preprint = kind === 'preprint'
  // A chapter's container title can occupy the same field as a journal.
  // Preserve an explicit material type through export and subsequent sync.
  const type = preprint ? 'article' : kind ? cslTypes.get(kind) ?? 'article'
    : item.journal ? 'article-journal' : item.conference ? 'paper-conference' : 'article'
  return {
    id: key, 'citation-key': key, type, title: item.title,
    genre: preprint ? 'preprint' : undefined,
    // Preserve creator order and collective names. Do not guess surname boundaries.
    author: cslAuthors(item),
    issued: item.year ? { 'date-parts': [[item.year]] } : undefined,
    'container-title': item.journal ?? (preprint ? undefined : item.conference), 'event-title': item.conference,
    DOI: item.doi, URL: item.url, keyword: item.keywords?.join('; '), abstract: item.abstract,
    // CSL keyword is a single string. Keep ambiguous list boundaries in its custom field.
    custom: saved || marker ? { 'cloudspire-keywords': saved, cloudspire: marker } : undefined,
    archive: item.arxiv ? 'arXiv' : undefined, archive_location: item.arxiv,
    volume: item.volume, issue: item.issue, page: item.pages, publisher: item.publisher,
    ISBN: item.isbn, ISSN: item.issn,
  }
}
