import type { Citation } from './bibliography.js'

type Entry = {
  fields: Map<string, string>
  raw: string
  kind: string
  citeKey: string
}

// A small, non-executing BibTeX reader. Values remain grouped until after splitting
// names so {Science and Technology Council} always denotes a single creator.
export function* bibEntries(input: string): Generator<Entry> {
  let pos = 0
  let expanded = 0
  const macros = new Map<string, string>()

  function skip() {
    while (pos < input.length) {
      if (input[pos] === '%') {
        while (pos < input.length && input[pos] !== '\n' && input[pos] !== '\r') pos++
      } else if (/\s/u.test(input[pos]!)) pos++
      else break
    }
  }

  function expect(token: string) {
    skip()
    if (input[pos++] !== token) throw new SyntaxError()
  }

  function word() {
    skip()
    const start = pos
    while (pos < input.length && !/[\s#,={}()"%]/u.test(input[pos]!)) pos++
    if (pos === start) throw new SyntaxError()
    return input.slice(start, pos)
  }

  function group(close: string) {
    const start = ++pos
    let depth = 0
    while (pos < input.length) {
      const char = input[pos++]
      if (char === '\\') pos++
      else if (char === close && !depth) return input.slice(start, pos - 1)
      else if (char === '{' || (close === ')' && char === '(')) depth++
      else if (char === '}' || (close === ')' && char === ')')) {
        if (--depth < 0) throw new SyntaxError()
      }
      if (depth > 128) throw new RangeError()
    }
    throw new SyntaxError()
  }

  function value(): string {
    let result = ''
    do {
      skip()
      const char = input[pos]
      let part: string
      if (char === '{' || char === '"') part = group(char === '{' ? '}' : '"')
      else {
        const id = word()
        part = macros.get(id.toLowerCase()) ?? id
      }
      // Bound both individual fields and cumulative @string amplification.
      expanded += part.length
      if (expanded > 8_388_608 || result.length + part.length > 262_144) throw new RangeError()
      result += part
      skip()
      if (input[pos] !== '#') break
      pos++
    } while (true)
    return result
  }

  while (pos < input.length) {
    skip()
    if (pos === input.length) break
    const start = pos
    expect('@')
    const kind = word().toLowerCase()
    skip()
    if (input[pos] !== '{' && input[pos] !== '(') throw new SyntaxError()
    const close = input[pos] === '{' ? '}' : ')'
    if (kind === 'comment' || kind === 'preamble') {
      group(close)
      continue
    }

    pos++
    const citeKey = kind === 'string' ? '' : word()
    if (citeKey) expect(',')
    const fields = new Map<string, string>()
    skip()
    while (pos < input.length && input[pos] !== close) {
      const key = word().toLowerCase()
      expect('=')
      if (fields.has(key)) throw new SyntaxError()
      if (fields.size >= 512) throw new RangeError()
      fields.set(key, value())
      if (input[pos] !== ',') break
      pos++
      skip()
    }
    expect(close)
    if (kind === 'string') {
      if (fields.size !== 1) throw new SyntaxError()
      if (macros.size >= 4096) throw new RangeError()
      for (const [name, text] of fields) macros.set(name, text)
    } else {
      yield { kind, citeKey, fields, raw: input.slice(start, pos) }
    }
  }
}

export function bibText(value: string): string {
  return value.replace(/\\text(backslash|asciicircum|asciitilde)\{\}|\\([{}%&#_$])|[{}]/gu,
    (_, special, escaped) => {
      if (special === 'backslash') return '\\'
      if (special === 'asciicircum') return '^'
      if (special === 'asciitilde') return '~'
      return escaped ?? ''
    }).replace(/\s+/gu, ' ').trim()
}

export function bibList(value: string, separator: 'and' | 'punctuation'): string[] {
  let depth = 0
  let start = 0
  const parts = []
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!
    if (char === '\\') i++
    else if (char === '{') depth++
    else if (char === '}') depth--
    else if (!depth) {
      const split = separator === 'and'
        ? value.slice(i, i + 3).toLowerCase() === 'and' && /\s/u.test(value[i - 1] ?? '') && /\s/u.test(value[i + 3] ?? '')
        : /[,;，；]/u.test(char)
      if (!split) continue
      parts.push(bibText(value.slice(start, i)))
      if (separator === 'and') i += 2
      start = i + 1
    }
  }
  parts.push(bibText(value.slice(start)))
  return parts.filter(Boolean)
}

// Quote the user's data, never emit file links, arbitrary macros or imported TeX code.
function escapeText(value: string) {
  return value.replace(/[\\{}%&#_$^~]/gu, char => {
    if (char === '\\') return '\\textbackslash{}'
    if (char === '^') return '\\textasciicircum{}'
    if (char === '~') return '\\textasciitilde{}'
    return '\\' + char
  })
}

function list(values: string[] | undefined, separator: string, grouped: RegExp) {
  return values?.map(value => grouped.test(value) ? '{' + escapeText(value) + '}' : escapeText(value)).join(separator)
}

export function writeBibEntry(item: Citation, key: string, marker?: string) {
  const fallback = item.conference ? 'inproceedings' : item.journal ? 'article' : 'misc'
  const kind = item.kind === 'preprint' ? 'unpublished' : item.kind && /^[a-z][a-z0-9-]{0,39}$/u.test(item.kind) &&
    !['string', 'preamble', 'comment'].includes(item.kind) ? item.kind : fallback
  const fields = {
    type: item.kind === 'preprint' ? 'preprint' : undefined,
    title: item.title, year: item.year, journal: item.journal, booktitle: item.conference,
    doi: item.doi, url: item.url, eprint: item.arxiv, archivePrefix: item.arxiv ? 'arXiv' : undefined,
    abstract: item.abstract, volume: item.volume, number: item.issue, pages: item.pages,
    publisher: item.publisher, isbn: item.isbn, issn: item.issn, cloudspire: marker,
  }
  const lines = Object.entries(fields).filter(([, value]) => value !== undefined)
    .map(([field, value]) => '  ' + field + ' = {' + escapeText(String(value)) + '}')
  if (item.authors?.length) lines.push('  author = {' + list(item.authors, ' and ', /(?:^|\s)and(?:\s|$)/iu) + '}')
  if (item.keywords?.length) lines.push('  keywords = {' + list(item.keywords, ', ', /[,;，；]/u) + '}')
  return '@' + kind + '{' + key + ',\n' + lines.join(',\n') + '\n}'
}
