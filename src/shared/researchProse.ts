// The host supplies locators and ordinals. A valid E alias does not authorize
// model-written links, identifiers or a second, invented bibliography.
const locator = /(?:https?|ftp)\s*:\s*\/\/|\bwww\.|\b(?:[\w-]+\.)+[a-z]{2,}\/\S|\[[^\]]+\]\(\S+\)/iu
const identifier = /\b10\s*\.\s*\d{4,9}(?:\.\d+)*\s*(?:\/|%2f)|\b(?:arxiv|pmc?id)\s*(?::|\d)|\[\s*E?\d+\s*\]/iu
// Require a citation structure. A bare (year) can label a method or observation.
const parenthetical = /\(\p{L}[\p{L}\p{M} .&'’\-]{0,80},\s*\d{4}[a-z]?\)/gu
// An ISO instant can end in "00Z. At 2026-…". That Z is not an author initial.
const narrative = /(?:[\p{L}\p{M}'’\-]{1,60}\s+(?:et al\.?|&\s*[\p{L}\p{M}'’\-]+)|(?<!\d)\p{Lu}\.\s*\p{Lu}[\p{L}\p{M}'’\-]+|\p{Lu}[\p{Script=Latin}\p{M}'’\-]{1,60}\s*等人?|\p{Script=Han}{1,4}等人?)\s*,?\s*(?:\(\d{4}[a-z]?\)|\d{4}[a-z]?)/gu
// Ordinary station labels can have the same shape as a single surname
// and year. For that ambiguous form require a reporting construction.
const reporting = /(?<![\p{L}\p{M}])(?:\p{Lu}[\p{Ll}\p{M}'’\-]{1,48}\s+)?\p{Lu}[\p{Ll}\p{M}'’\-]{1,48}\s*\(\d{4}[a-z]?\)(?=\s*(?:reports?|reported|shows?|showed|finds?|found|suggests?|suggested|demonstrates?|demonstrated|argues?|argued|concludes?|concluded|estimates?|estimated|proposes?|proposed|contradicts?|contradicted|observes?|observed)\b|\s*(?:发现|發現|表明|指出|提出|研究|认为|認為|报道|報導))/gu
const quoted = /《([^《》]+)》|『([^『』]+)』|[“"«]([^”"»]+)[”"»]/gu

export { parenthetical as authorYearCitation, narrative as narrativeCitation, reporting as reportingCitation }

function citationText(value: string) {
  return value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim()
}

function* referenceFragments(text: string) {
  for (const pattern of [parenthetical, narrative, reporting]) {
    for (const [fragment] of text.matchAll(pattern)) yield { fragment, kind: 'AuthorYear' as const }
  }
  for (const [, title, book, phrase] of text.matchAll(quoted)) {
    // Quoted variable names and short labels need not be literal citations.
    if (phrase && !/\S+\s+\S+\s+\S+|\p{Ideographic}{6}/u.test(phrase)) continue
    yield { fragment: (title ?? book ?? phrase)!.trim(), kind: phrase ? 'Quotation' as const : 'Title' as const }
  }
}

const remedies = {
  Locator: 'remove the inline link. Cite the original through an evidence link.',
  Identifier: 'move verified publication identifiers to the matching paper link.',
  Bracket: 'check the bracketed number. Label data rows or stations explicitly. Use evidence links for citations.',
  AuthorYear: 'check the author-year pattern. Label sites and dates separately. Cite publications through verified paper links.',
  Quotation: 'check the quotation. Paraphrase a hypothesis without quotes. Put verbatim evidence on its link.',
  Title: 'check the title. Use the exact title from the matching paper link.',
}

// Keep the boolean check and the first actionable diagnostic on the same
// path. No excerpts, identifiers or model-supplied wording leave the check.
function firstIssue(values: string[], excerpts: () => readonly string[]): { index: number, kind: keyof typeof remedies } | undefined {
  let anchors: Set<string> | undefined
  for (const [index, value] of values.entries()) {
    const normalized = citationText(value)
    if (locator.test(normalized)) return { index, kind: 'Locator' }
    const id = identifier.exec(normalized)
    if (id) return { index, kind: id[0].startsWith('[') ? 'Bracket' : 'Identifier' }
    for (const { fragment, kind } of referenceFragments(normalized)) {
      // Only check passages explicitly included in this claim. A
      // substring of a surname, title or year disambiguator is insufficient.
      anchors ??= new Set(excerpts().flatMap(excerpt => {
        const text = citationText(excerpt)
        return [text, ...Array.from(referenceFragments(text), item => item.fragment)]
      }))
      if (!anchors.has(fragment)) return { index, kind }
    }
  }
}

export function groundedResearchText(values: string[], excerpts: () => readonly string[]) {
  return !firstIssue(values, excerpts)
}

const fields = ['claim', 'change', 'limitation'] as const
type Field = typeof fields[number]
const suggestion = (field: Field, remedy: string) => 'In ' + field + ', ' + remedy

export function reviewCitationAdvice(row: Partial<Record<Field, string>>, titles: () => readonly string[]) {
  const issue = firstIssue(fields.map(field => row[field] ?? ''), titles)
  return issue && suggestion(fields[issue.index]!, remedies[issue.kind])
}

// Diagnostics accept only the complete fixed sentences emitted above.
const labels = new Map(fields.flatMap(field => Object.entries(remedies).map(([kind, remedy]) =>
  [suggestion(field, remedy), field + kind] as const)))

export function reviewCitationLabel(advice: string) {
  return labels.get(advice)
}
