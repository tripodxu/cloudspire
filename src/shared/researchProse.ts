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

function referenceFragments(text: string) {
  const fragments = [...text.matchAll(parenthetical), ...text.matchAll(narrative), ...text.matchAll(reporting)].map(m => m[0])
  for (const [, title, book, phrase] of text.matchAll(quoted)) {
    // Quoted variable names and short labels need not be literal citations.
    if (phrase && !/\S+\s+\S+\s+\S+|\p{Ideographic}{6}/u.test(phrase)) continue
    fragments.push((title ?? book ?? phrase)!.trim())
  }
  return fragments
}

export function groundedResearchText(values: string[], excerpts: () => readonly string[]) {
  let anchors: Set<string> | undefined
  for (const value of values) {
    const normalized = citationText(value)
    if (locator.test(normalized) || identifier.test(normalized)) return false
    for (const fragment of referenceFragments(normalized)) {
      // Only check passages explicitly included in this claim. A
      // substring of a surname, title or year disambiguator is insufficient.
      anchors ??= new Set(excerpts().flatMap(excerpt => {
        const text = citationText(excerpt)
        return [text, ...referenceFragments(text)]
      }))
      if (!anchors.has(fragment)) return false
    }
  }
  return true
}
