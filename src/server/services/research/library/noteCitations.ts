import { normalizeArxiv, normalizeDoi, paperUrl } from '../../../../shared/researchIdentifiers.js'
import { authorYearCitation, groundedResearchText, narrativeCitation, reportingCitation } from '../../../../shared/researchProse.js'
import type { Citation } from './bibliography.js'

type Evidence = { citation: Citation, excerpts: string[] }

const markdown = /\[([^\]\n]+)\]\(\s*<?([^\s<>]+?)>?\s*\)/gu
const locator = /(?:https?:\/\/|(?:dx\.)?doi\.org\/|(?:www\.)?arxiv\.org\/|(?<![\d.])10\.\d{4,9}(?:\.\d+)*\/|\barxiv\s*:\s*)[^\s<>"'，。；、【】《》“”]+/giu

function matchesLocator(raw: string, citation: Citation) {
  const value = /^(?:(?:dx\.)?doi|(?:www\.)?arxiv)\.org\//iu.test(raw) ? 'https://' + raw : raw
  const url = paperUrl(value)
  if (url) {
    if (citation.url && url.href === paperUrl(citation.url)?.href) return true
    // A matching DOI in another site's path or query does not verify its URL.
    if (url.search || url.hash || url.port || !/^(?:(?:dx\.|www\.)?doi|(?:www\.)?arxiv)\.org$/iu.test(url.hostname)) return false
  }
  return Boolean((citation.doi && normalizeDoi(value) === citation.doi) ||
    (citation.arxiv && normalizeArxiv(value) === citation.arxiv))
}

function compact(value: string) {
  return value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim()
}

function matchesByline(raw: string, citation: Citation) {
  const names = citation.authors?.slice(0, 2).map(compact)
  if (!names?.[0] || !citation.year) return false
  const text = raw.replace(/[()]/gu, '')
  if (!text.endsWith(String(citation.year))) return false
  const authors = text.replace(/,?\s*\d{4}$/u, '')
  const first = names[1] ? authors.replace(/(?:\s+et al\.?|\s*等人?)$/iu, '') : authors
  const surname = (name: string) => name.includes(',') ? name.split(',')[0]!.trim() : name.split(' ').at(-1)!
  if (first === names[0] || first === surname(names[0])) return true
  return !!names[1] && authors.replace(/\s+(?:and|&)\s+/iu, ' & ') === names.map(surname).join(' & ')
}

function matchesSource(text: string, { citation, excerpts }: Evidence) {
  const title = compact(citation.title ?? '')
  for (const [, book] of text.matchAll(/[《『]([^《》『』]+)[》』]/gu)) {
    if (compact(book!) !== title) return false
  }
  for (const [, label, target] of text.matchAll(markdown)) {
    if (!matchesLocator(target!, citation) || !(compact(label!) === title ||
        /^(?:doi|arxiv)$/iu.test(label!) || matchesLocator(label!, citation))) return false
  }
  const plain = text.replace(markdown, ' ')
  if (/\[[^\]\n]+\]\s*\(/u.test(plain)) return false
  const prose = plain.replace(locator, raw =>
    matchesLocator(raw, citation) || matchesLocator(raw.replace(/[.,;:!?)]+$/u, ''), citation) ? ' ' : raw)
  const anchors = [title]
  for (const pattern of [authorYearCitation, narrativeCitation, reportingCitation]) {
    for (const [byline] of prose.matchAll(pattern)) {
      if (!matchesByline(byline, citation)) return false
      anchors.push(byline)
    }
  }
  // A passage mentioning a different publication does not certify that title.
  for (const [, quote] of prose.matchAll(/[“"«]([^”"»]+)[”"»]/gu)) {
    const fragment = compact(quote!)
    if (excerpts.some(excerpt => compact(excerpt).includes(fragment))) anchors.push(fragment)
  }
  return groundedResearchText([prose], () => anchors)
}

// Each attribution must resolve within one edition. Do not pool metadata
// from every selected paper, or even from unrelated links in the same note.
export function groundedNote(text: string, evidence: Evidence[]) {
  const matches = (clause: string) => {
    const prose = compact(clause.replace(/，/gu, ', '))
    return !prose || evidence.some(source => matchesSource(prose, source))
  }
  // A sentence boundary inside a title, link label or quote must not split
  // the very citation we are trying to check.
  const boundaries = /《[^《》]+》|『[^『』]+』|[“"«][^”"»]+[”"»]|\[[^\]]+\]\([^)]*\)|[\r\n。；]|;(?=\s)|(?<=[\p{Ll}\p{N}])\.(?=\s+[《『“\p{Lu}])/gu
  let start = 0
  for (const match of text.matchAll(boundaries)) {
    if (match[0].length !== 1) continue
    if (!matches(text.slice(start, match.index))) return false
    start = match.index! + 1
  }
  return matches(text.slice(start))
}
