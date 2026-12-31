import { getDesktopHost } from '@/lib/desktopHost'
import {
  isResearchResourceDirectory, resourceHint, resourceKind, resourceLimits, resourcePath,
  type LocalResearchResource, type ResourceCoverage, type ResourceKind,
} from '@/lib/desktopHost/researchResources'
import { hasResearchLiteral, researchConcepts, withoutResearchSourceScope } from '../../../../../src/shared/researchTopics'
import { localTerms } from './localDiscovery'
import { folderSubjects } from './intent'
import { AssistantSourceError } from './sources'

export type FolderResource = Pick<LocalResearchResource, 'kind' | 'size' | 'name' | 'title'> & { matched: string[] }
export type FolderDiscovery = {
  paths: string[]
  papers: { path: string }[]
  /** Session only. Never expose file identities to a chat, model or renderer view. */
  versions: Map<string, string>
  directed: boolean
  queries: string[]
  tablesOnly: boolean
  more: boolean
  resources: FolderResource[]
  coverage: ResourceCoverage
}

function invalid(): never { throw new AssistantSourceError('research.assistant.pathError') }
const fold = (text: string) => text.normalize('NFKC').toLowerCase()
const generic = new Set('folder directory files file existing relevant related resources 目录 文件 文件夹 已有 现有 资源 相关'.split(' '))

function termsOf(question: string, root: string) {
  const text = question.slice(0, 1024).replace(/\\/g, '/').replaceAll(root.replace(/\\/g, '/'), ' ')
  // Preserve literal years/file identifiers as well as the same multilingual
  // topic terms used to find original passages in local papers.
  const { words, concepts } = localTerms(withoutResearchSourceScope(text))
  const terms = words.filter(term => !generic.has(term))
  const ids = text.match(/\b\d{3,8}\b/g) ?? []
  return { literal: [...new Set([...terms, ...ids])].slice(0, 12 - concepts.length), concepts }
}

// Use the original on-disk labels for display, never generated paper titles.
// Titles, keywords and filenames aid selection only. They are not evidence.
function rank(row: LocalResearchResource, { literal, concepts }: ReturnType<typeof termsOf>) {
  const { name, size, kind } = row
  const title = resourceHint(row.title)
  const keywords = Array.isArray(row.keywords) ? row.keywords.slice(0, 8).map(word => resourceHint(word, 40)) : []
  const metadata = fold([title, ...keywords].filter(Boolean).join(' '))
  const split = name.lastIndexOf('/') + 1
  const folder = fold(name.slice(0, split))
  const basename = fold(name.slice(split).replace(/\.[^.]+$/, ''))
  let score = 0
  const matched: string[] = []
  if (concepts.length) {
    const topics = (text: string) => text ? researchConcepts(text.replaceAll('_', ' ')) : []
    const labels = topics(metadata)
    const file = topics(basename)
    const parent = topics(folder)
    for (const { key, aliases } of concepts) {
      const weight = (labels.includes(key) ? 5 : 0) + (file.includes(key) ? 4 : 0) + (parent.includes(key) ? 1 : 0)
      if (!weight) continue
      score += weight
      const text = labels.includes(key) ? metadata : file.includes(key) ? basename : folder
      matched.push(aliases.find(alias => text.includes(alias)) ?? key)
    }
  }
  for (const term of literal) {
    const weight = (metadata.includes(term) ? 5 : 0) + (basename.includes(term) ? 4 : 0) + (folder.includes(term) ? 1 : 0)
    if (!weight) continue
    score += weight
    if (matched.length < 8 && !matched.some(s => s.includes(term))) matched.push(term)
  }
  return { score, item: { kind, name, size, ...(title && { title }), matched } }
}

function validCoverage(c: ResourceCoverage, length: number) {
  return c && typeof c.truncated === 'boolean' && Number.isInteger(c.directories) &&
    c.directories >= 1 && c.directories <= resourceLimits.directories &&
    Number.isInteger(c.scanned) && c.scanned >= length && c.scanned <= resourceLimits.scanned &&
    Number.isInteger(c.skipped) && c.skipped >= 0 && c.skipped <= c.scanned &&
    c.candidates === length && length <= resourceLimits.candidates
}

/** Only the explicitly selected directory crosses IPC. Ranking and the
 * question stay in the renderer. A denied scan never falls back to a read. */
export async function discoverFolder(
  folder: string, question: string, signal: AbortSignal, scope: 'auto' | 'data' = 'auto',
): Promise<FolderDiscovery | null> {
  signal.throwIfAborted()
  const files = getDesktopHost().files
  if (!files.listResearchResources) return null
  if (!isResearchResourceDirectory(folder)) invalid()
  const listing = await (scope === 'data' ? files.listResearchResources(folder, 'data') : files.listResearchResources(folder)).catch(() => null)
  signal.throwIfAborted()
  if (!listing || !Array.isArray(listing.resources) || !validCoverage(listing.coverage, listing.resources.length)) invalid()
  const seen = new Set<string>()
  const terms = termsOf(question, folder)
  const ranked = listing.resources.map(row => {
    const path = row && resourcePath(folder, row.name)
    if (!path || !row.kind || resourceKind(row.name) !== row.kind || !Number.isSafeInteger(row.size) || row.size <= 0) invalid()
    if (scope === 'data' && row.kind !== 'table' && row.kind !== 'dataset') invalid()
    const key = /^[a-z]:/i.test(path) ? path.toLowerCase() : path
    if (seen.has(key)) invalid()
    seen.add(key)
    return { path, ...rank(row, terms) }
  }).sort((a, b) => b.score - a.score || (a.item.name < b.item.name ? -1 : 1))
  const select = (limit: number, ...kinds: ResourceKind[]) => {
    const group = ranked.filter(row => kinds.includes(row.item.kind))
    const hits = group.filter(row => row.score > 0)
    return (hits.length ? hits : group).slice(0, limit)
  }
  const kinds = folderSubjects(question)
  const specific = scope === 'auto' && (kinds.papers || kinds.code || kinds.notes)
  const papers = !specific || kinds.papers ? select(8, 'paper') : []
  const data = !specific || kinds.data ? select(4, 'table', 'dataset') : []
  const selected = new Set([...papers, ...data,
    ...(!specific || kinds.code ? select(4, 'code') : []),
    ...(!specific || kinds.notes ? [...select(4, 'analysis'), ...select(4, 'note')] : []),
  ])
  const allData = ranked.filter(row => row.item.kind === 'table' || row.item.kind === 'dataset')
  const versions = new Map(listing.resources.flatMap(row =>
    typeof row.version === 'string' && /^[a-f0-9]{64}$/.test(row.version) ? [[row.name, row.version] as const] : []))
  const directed = !!terms.concepts.length || hasResearchLiteral(question) || ranked.some(row => row.score > 0)
  const queries = terms.concepts.length
    ? [...terms.concepts.map(row => row.aliases[0]!), ...terms.concepts.flatMap(row => row.aliases.slice(1, 3))]
    : terms.literal.filter(word => hasResearchLiteral(question) || ranked.some(row => row.item.matched.includes(word)))
  return {
    versions, directed, queries: [...new Set(queries)].slice(0, 8),
    paths: data.map(row => row.path),
    papers: papers.map(({ path }) => ({ path })),
    tablesOnly: data.length > 0 && data.every(row => row.item.kind === 'table'),
    more: listing.coverage.truncated || (!specific || kinds.data) && allData.length > data.length,
    resources: ranked.filter(row => selected.has(row)).map(row => row.item),
    coverage: { ...listing.coverage, truncated: listing.coverage.truncated || selected.size < ranked.length },
  }
}
