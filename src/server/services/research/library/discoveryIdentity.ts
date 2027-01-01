import { normalizeArxiv } from '../../../../shared/researchIdentifiers.js'
import { projectionFor } from './textMatch.js'

type Candidate = { title: string; doi?: string; arxiv?: string }

// A journal DOI can refer to a publication of this draft. An arXiv resolver
// identifies the draft itself. If both specify a revision, it must match.
export function matchesArxivDoi(arxiv: string, doi?: string) {
  if (!doi?.startsWith('10.48550/arxiv.')) return true
  const alias = normalizeArxiv(doi)
  return !!alias && (alias === arxiv || alias.replace(/v\d+$/u, '') === arxiv || arxiv.replace(/v\d+$/u, '') === alias)
}

// Ignore layout gaps between ideographs, not word boundaries, numbers,
// operators or units. Keep the source's original title for display.
export function comparableTitle(title: string) {
  return projectionFor(title).trim().replace(/\s+/gu, ' ').replace(/(\p{Script=Han}) (?=\p{Script=Han})/gu, '$1')
}

function consistentTitles(rows: Candidate[]) {
  if (rows.length === 1) return true
  // Two numbered drafts may have different titles. A shared DOI, an
  // unversioned lookup or a conflict within one revision stays ambiguous.
  const drafts = rows.every(row => !row.doi && row.arxiv && /v\d+$/u.test(row.arxiv))
  const titles = new Map<string, string>()
  for (const row of rows) {
    const key = drafts ? row.arxiv! : ''
    const title = comparableTitle(row.title)
    if (titles.has(key) && titles.get(key) !== title) return false
    titles.set(key, title)
  }
  return true
}

// The providers have already validated and normalized each identifier.
// A resolver DOI represents its preprint, not an additional journal article.
function aliases(paper: Candidate) {
  const keys: string[] = []
  const preprint = (id: string) => 'arxiv:' + id.replace(/v\d+$/u, '')
  if (paper.arxiv) keys.push(preprint(paper.arxiv))
  if (paper.doi) {
    const arxiv = normalizeArxiv(paper.doi)
    keys.push(arxiv ? preprint(arxiv) : 'doi:' + paper.doi)
  }
  return keys
}

// Group the entire bounded response before cutting to five. A later
// preprint with a journal DOI may connect two earlier leads or invalidate
// both. Titles check consistency only; they cannot establish identity.
export function candidateGroups<T extends Candidate>(papers: readonly T[]) {
  const groups: { keys: Set<string>; rows: T[] }[] = []
  for (const paper of papers) {
    const keys = aliases(paper)
    if (!keys.length) continue
    const [group, ...others] = groups.filter(entry => keys.some(key => entry.keys.has(key)))
    if (!group) {
      groups.push({ keys: new Set(keys), rows: [paper] })
      continue
    }
    for (const other of others) {
      for (const key of other.keys) group.keys.add(key)
      group.rows.push(...other.rows)
      groups.splice(groups.indexOf(other), 1)
    }
    for (const key of keys) group.keys.add(key)
    group.rows.push(paper)
  }
  const compatible = groups.filter(({ keys, rows }) => {
    // Two different journal DOIs for a single preprint (or vice versa)
    // are ambiguous even when the titles match.
    const kinds = new Set([...keys].map(key => key.split(':', 1)[0]))
    return kinds.size === keys.size && consistentTitles(rows)
  })
  return { groups: compatible.map(group => group.rows), conflict: compatible.length < groups.length }
}
