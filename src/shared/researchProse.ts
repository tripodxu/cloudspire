// The host supplies locators and ordinals. A valid E alias does not authorize
// model-written links, identifiers or a second, invented bibliography.
const locator = /(?:https?|ftp)\s*:\s*\/\/|\bwww\.|\b(?:[\w-]+\.)+[a-z]{2,}\/\S|\[[^\]]+\]\(\S+\)/iu
const identifier = /\b10\s*\.\s*\d{4,9}(?:\.\d+)*\s*(?:\/|%2f)|\b(?:arxiv|pmc?id)\s*(?::|\d)|\[\s*E?\d+\s*\]/iu
// Require a citation structure. A bare (year) can label a method or observation.
const parenthetical = /\(\p{L}[\p{L}\p{M} .&'’\-]{0,80},\s*\d{4}[a-z]?\)/gu
const narrative = /(?:[\p{L}\p{M}'’\-]{1,60}\s+(?:et al\.?|&\s*[\p{L}\p{M}'’\-]+)|\p{Lu}\.\s*\p{Lu}[\p{L}\p{M}'’\-]+|\p{Script=Han}{1,4}等人?)\s*,?\s*(?:\(\d{4}[a-z]?\)|\d{4}[a-z]?)/gu
const quoted = /《([^《》]+)》|『([^『』]+)』|[“"«]([^”"»]+)[”"»]/gu

export { parenthetical as authorYearCitation, narrative as narrativeCitation }

function citationText(value: string) {
  return value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim()
}

function referenceFragments(text: string) {
  const fragments = [...text.matchAll(parenthetical), ...text.matchAll(narrative)].map(m => m[0])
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
