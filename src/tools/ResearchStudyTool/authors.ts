import { reportingCitation } from '../../shared/researchProse.js'

// A citation can invert each name or abbreviate each given name. Parse the
// entire list first so that a valid suffix cannot hide an extra initial.
const word = String.raw`\p{Lu}[\p{Ll}\p{M}'’\-][\p{Script=Latin}\p{M}'’\-]{0,47}`
const initial = String.raw`\p{Lu}\.`
const given = String.raw`${initial}(?:[ \t]*${initial}){0,4}`
const inverted = String.raw`${word}[,，][ \t]*${given}`
const han = String.raw`\p{Script=Han}{2,4}`
const person = String.raw`(?:${inverted}|(?:${initial}[ \t]*|${word}[ \t]+){0,4}${word}|${han})`
const separator = /[ \t]*(?:[,，、;；](?:[ \t]*(?:and\b|&))?|\band\b|&|[和与與])[ \t]*/u
const list = String.raw`${person}(?:${separator.source}${person}){0,11}`
const year = String.raw`\d{4}[a-z]?`
const expanded = new RegExp(String.raw`(?<![\d\p{Script=Latin}\p{M}])(?:\((${list})[,，][ \t]*${year}\)|` +
  String.raw`(\*{1,3}|_{1,3})?(${list})(?:[ \t]+et al\.?|[ \t]*等人?)?\2[,，]?[ \t]*(?:\(${year}\)|${year}))`, 'gu')
const surnameFirst = new RegExp(String.raw`(${word})[,，][ \t]*(${given})(?=$|${separator.source})`, 'gu')
const wholeName = new RegExp('^' + person + '$', 'u')
const chinese = new RegExp('^' + han + '$', 'u')

export function* authorLists(text: string) {
  for (const match of text.matchAll(expanded)) {
    const names = match[1] ?? match[3]!
    // A place, period or method can also precede a year. Reuse the shared
    // reporting cue for ambiguous names such as “North and South (2020)”.
    if (!match[1] && !/\p{Lu}\.|&/u.test(names)) {
      const end = match.index + match[0].length
      const after = text.slice(end, end + 48)
      const label = match[2] ? match[0].replaceAll(match[2], '') : match[0]
      if (!/^\s*(?:发现|發現|指出|报告|報告|表明|提出|认为|認為|报道|報導|写道|寫道)/u.test(after) &&
          !Array.from((label + after).matchAll(reportingCitation)).some(m => m.index + m[0].length === label.length)) continue
    }
    yield match
  }
}

function people(byline: string) {
  const ordered = byline.replace(surnameFirst, (_, family: string, first: string) => first.trim() + ' ' + family)
  const names = ordered.split(separator)
  if (names.some(name => !wholeName.test(name))) return
  return names.map(name => {
    const tokens = name.replace(/\.(?=\p{Lu})/gu, '. ').split(/\s+/u)
    return { family: tokens.pop()!, given: tokens }
  })
}

// In an exported bibliographic header, the author list is separately
// corroborated by the rights notice. Do not infer a byline from an
// institution, a surname alone, or an inverted name split at its comma.
function bylinePeople(byline: string) {
  if (byline.length > 256 || /\b(?:university|institute|college|department|laboratory|cent(?:er|re)|press|journal)\b|大[学學]|[学學]院|研究院|中心/iu.test(byline)) return
  const names = people(byline)
  if (names?.every(name => name.given.length || chinese.test(name.family))) return names
}

export function fullAuthorNames(byline: string) {
  const parsed = bylinePeople(byline)
  if (!parsed) return
  const exact = byline.split(separator)
  if (parsed.length === exact.length) return exact
}

// A reviewed author can be just one name from the byline. Only recover a
// whole printed list when every member parses and it cannot be an affiliation.
export function printedAuthors(byline: string, reviewed?: string) {
  const names = bylinePeople(byline)
  if (!names) return reviewed
  if (!reviewed && (names.length < 2 || !/\s(?:and|&)\s|\p{Lu}\.|、/u.test(byline))) return
  return byline
}

type Person = NonNullable<ReturnType<typeof people>>[number]
function matches(name: Person, original: Person) {
  return name.family === original.family && (!name.given.length ||
    (name.given.length === original.given.length && name.given.every((part, i) =>
      part === original.given[i] || part === original.given[i]![0] + '.')))
}

// A family-only match is insufficient for attribution. It only lets the
// caller discard mistaken initials when an independent title or quote matches.
export function bylineMatch(paper: { author?: string, year?: number }, fragment: string) {
  if (!paper.author || !paper.year) return
  const text = fragment.replace(/[()]/gu, '')
  if (!text.endsWith(String(paper.year))) return
  const names = text.slice(0, -4).replace(/[,，]?\s*$/u, '').replace(/^(\*{1,3}|_{1,3})(.+)\1$/u, '$2')
    .replace(/(?:\s+et al\.?|\s*等人?)$/iu, '')
  if (names === paper.author) return 'exact'
  const printed = people(paper.author), displayed = people(names)
  if (!printed || !displayed || (displayed.length !== 1 && printed.length !== displayed.length) ||
      displayed.some((name, i) => name.family !== printed[i]?.family)) return
  if (displayed.length === 1 && printed.slice(1).some(other => matches(displayed[0]!, other))) return
  return displayed.every((name, i) => matches(name, printed[i]!)) ? 'exact' : 'family'
}
