import { normalizeArxiv } from '../../../../shared/researchIdentifiers.js'

type Candidate = { title: string; doi?: string; arxiv?: string }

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
    const titles = new Set(rows.map(row => row.title.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')))
    // Two different journal DOIs for a single preprint (or vice versa)
    // are ambiguous even when the titles match.
    const kinds = new Set([...keys].map(key => key.split(':', 1)[0]))
    return titles.size === 1 && kinds.size === keys.size
  })
  return { groups: compatible.map(group => group.rows), conflict: compatible.length < groups.length }
}
