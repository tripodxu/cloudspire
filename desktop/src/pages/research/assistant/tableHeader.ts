// The host returns at most one bounded physical line. Never seek another
// line to finish a quote or apply this grammar to data cells.
export function tableHeaderFields(header: string, delimiter: ',' | '\t'): string[] | null {
  const line = header.replace(/^\uFEFF/, '') + delimiter
  if (/[\r\n\0\u2028\u2029\uFEFF]/.test(line) || (delimiter === ',' && line.includes('\t'))) return null

  const fields = new Set<string>()
  let value = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!
    if (quoted) {
      if (char !== '"') value += char
      else if (line[i + 1] === '"') {
        value += '"'
        i++
      } else if (line[i + 1] === delimiter) quoted = false
      else return null
    } else if (char === delimiter) {
      const name = value.trim()
      if (!name || fields.has(name)) return null
      fields.add(name)
      value = ''
    } else if (char === '"') {
      if (value) return null
      quoted = true
    } else if (char === ',' || char === '\t') return null
    else value += char
  }
  return quoted || fields.size < 2 ? null : [...fields]
}
