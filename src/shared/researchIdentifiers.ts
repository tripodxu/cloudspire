export function paperUrl(value: string): URL | undefined {
  if (value.length > 4096 || !/^https?:\/\//iu.test(value) || /[\s\\\p{Cc}]/u.test(value)) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password && url.hostname) return url
  } catch {
    return
  }
}

function decodedPath(url: URL) {
  try {
    return decodeURIComponent(url.pathname)
  } catch {
    return ''
  }
}

// Only infer identifiers from a resolver or a recognized publisher URL shape.
// Never fetch the supplied URL or treat arbitrary query/fragment text as a DOI.
export function normalizeDoi(value: string): string | undefined {
  if (value.length > 4096) return
  let id = value.trim().replace(/^doi\s*:\s*/iu, '')
  const url = paperUrl(id)
  if (url) {
    const path = decodedPath(url)
    if (/^(?:dx\.|www\.)?doi\.org$/iu.test(url.hostname)) id = path.slice(1)
    else if (url.hostname === 'journals.plos.org') id = url.searchParams.get('id') ?? ''
    else {
      id = path.match(/^\/(?:doi\/(?:(?:abs|full|pdf|epdf)\/)?|article\/|chapter\/)(10\..+)$/iu)?.[1] ?? ''
    }
  }
  // DOI Handbook: non-ASCII case variants may be distinct identifiers.
  if (id.length <= 512 && /^10\.\d{4,9}(?:\.\d+)*\/[^\s\\\p{Cc}\p{Cf}\p{Cs}]+$/u.test(id)) {
    return id.replace(/[A-Z]/gu, char => char.toLowerCase())
  }
}

export function normalizeArxiv(value: string): string | undefined {
  if (value.length > 4096) return
  let id = value.trim().replace(/^arxiv\s*:\s*/iu, '')
  const url = paperUrl(id)
  if (url && /^(?:(?:www|export)\.)?arxiv\.org$/iu.test(url.hostname)) {
    id = decodedPath(url).match(/^\/(?:abs|pdf|html)\/(.+?)\/?$/iu)?.[1]?.replace(/\.pdf$/iu, '') ?? ''
  } else {
    id = normalizeDoi(id)?.match(/^10\.48550\/arxiv\.(.+)$/iu)?.[1] ?? id
  }
  id = id.replace(/\[[a-z.-]+\]$/iu, '').trimEnd().toLowerCase()
  const modern = /^(\d{2}(?:0[1-9]|1[0-2]))\.(\d{4,5})(?:v[1-9]\d{0,5})?$/u.exec(id)
  if (modern && Number(modern[1]) >= 704 && Number(modern[2]) &&
      modern[2]!.length === (Number(modern[1]) < 1501 ? 4 : 5)) return id
  const old = /^([a-z][a-z-]{0,31})(?:\.([a-z]{2}))?\/(\d{2}(?:0[1-9]|1[0-2]))(\d{3})(v[1-9]\d{0,5})?$/u.exec(id)
  if (old && (Number(old[3]) >= 9107 || Number(old[3]) <= 703) && Number(old[4])) {
    return old[1] + (old[2] ? '.' + old[2].toUpperCase() : '') + '/' + old[3] + old[4] + (old[5] ?? '')
  }
}
