import { getDesktopHost } from '@/lib/desktopHost'
import {
  isResearchResourceDirectory, resourceHint, resourceKind, resourceLimits, resourcePath,
  type LocalResearchResource, type ResourceCoverage, type ResourceKind,
} from '@/lib/desktopHost/researchResources'
import { hasResearchLiteral, researchConcepts, withoutResearchSourceScope } from '../../../../../src/shared/researchTopics'
import { localTerms } from './localDiscovery'
import { passageMatcher } from './passageMatch'
import { folderListingScope, folderResourceScope, folderSubjects } from './intent'
import { AssistantSourceError } from './sources'

export type FolderResource = Pick<LocalResearchResource, 'kind' | 'size' | 'name' | 'title'> & {
  matched: string[]
  /** Listed for orientation only. Filename and metadata did not match the topic. */
  fallback?: true
}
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
const generic = new Set((
  'folder directory files file existing relevant related resources materials inventory only list earlier previous ' +
  'just found listed located scripts script code reports report notes note readme documentation inspect first again ' +
  '哪些 上面 下面 上次 上回 刚刚 剛剛 前面 查出 刚查 以前 那批 当前 快速 包括 之前 列举 列舉 罗列 名称 名稱 名字 下列 还有 ' +
  '它们 它們 以上 它俩 它倆 这批 這批 那些 這些 这些 刚才 剛才 ' +
  '指定 自行 自动 自動 寻找 尋找 帮我 幫我 目录下 目錄下 里面 裡面 中的 其中 直接 分别 分別 归纳 歸納 局限 结论 結論 ' +
  'automatically matching search full open identified content contents conclusions limitations available ' +
  'propose test testable formulate compare integrate resource ' +
  '提出 检验 檢驗 整合 汇总 彙總 一个 一個 一下 这个 這個 可用 齐全 该目录 现成 全文 对照 對照 ' +
  'summarize summarise analyze analyse extract verify reading headings names titles compute calculate used ' +
  '目录 目錄 文件 文件夹 資料夾 已有 现有 現有 资源 資源 相关 相關 有关 有關 材料 报告 報告 笔记 筆記 代码 代碼 ' +
  '脚本 腳本 分析报告 全部 所有 最新 具体 内容 内容摘要 这些 那些 列表 标题 清单 清單 列出 只看 原始 查到 找到 找出 ' +
  '查看 核对 核對 核查 复核 復核 读取 讀取 阅读 閱讀 再读 再讀 提取 总结 總結 计算 計算 再次 继续 繼續'
).split(' '))

function termsOf(question: string, root: string) {
  const clean = question.slice(0, 1024).replace(/\\/g, '/')
  const text = root ? clean.replaceAll(root.replace(/\\/g, '/'), ' ') : clean
  // Preserve literal years/file identifiers as well as the same multilingual
  // topic terms used to find original passages in local papers.
  const { words, concepts } = localTerms(withoutResearchSourceScope(text))
  const exact = hasResearchLiteral(text)
  const terms = words.filter(term => exact || !generic.has(term))
  const ids = exact ? [] : text.match(/\b\d{3,8}\b/g) ?? []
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
    const matches = passageMatcher(undefined, [term])!
    const hit = (text: string) => matches(text) || (text.includes('_') && matches(text.replaceAll('_', ' ')))
    const weight = (hit(metadata) ? 5 : 0) + (hit(basename) ? 4 : 0) + (hit(folder) ? 1 : 0)
    if (!weight) continue
    score += weight
    if (matched.length < 8 && !matched.some(s => s.includes(term))) matched.push(term)
  }
  return { score, item: { kind, name, size, ...(title && { title }), matched } }
}

function searchTerms({ concepts, literal }: ReturnType<typeof termsOf>) {
  const queries = concepts.length
    ? [...concepts.map(row => row.aliases[0]!), ...concepts.flatMap(row => row.aliases.slice(1, 3))]
    : literal
  return [...new Set(queries)].slice(0, 8)
}

// Focus only within the displayed selection. A new topic cannot authorize a
// new scan or turn an unranked fallback from the original search into a hit.
type FolderFocus = Pick<FolderDiscovery, 'resources' | 'queries' | 'directed'>

export function focusFolder<T extends FolderFocus>(found: T, question: string): T {
  const scope = folderResourceScope(question)
  if (!scope) return { ...found, resources: [], queries: [], directed: true }
  const terms = termsOf(scope.text, '')
  if (!terms.concepts.length && !terms.literal.length) return found
  const resources = found.resources.flatMap(row => {
    if (found.directed && !row.matched.length) return []
    const hit = rank({ ...row, keywords: row.matched }, terms)
    return hit.score ? [hit.item] : []
  })
  return { ...found, resources, queries: searchTerms(terms), directed: true }
}

// Use the same filter for the metadata view and a later request to read
// those results. An empty view must remain empty on the next turn.
export function listedResources<T extends FolderFocus>(found: T, question: string): T | undefined {
  const kinds = folderListingScope(question)
  if (!kinds) return
  const { papers, code, notes, data } = kinds
  const resources = found.resources.filter(item => {
    if (!papers && !code && !notes && !data) return true
    if (item.kind === 'paper') return papers
    if (item.kind === 'code') return code
    if (item.kind === 'note' || item.kind === 'analysis') return notes
    return data
  })
  return focusFolder({ ...found, resources }, question)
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
  folder: string, question: string, signal: AbortSignal, scope: 'auto' | 'data' | 'citations' = 'auto',
): Promise<FolderDiscovery | null> {
  signal.throwIfAborted()
  const files = getDesktopHost().files
  const selection = scope === 'auto' ? folderResourceScope(question) : { text: question, kinds: folderSubjects(question) }
  if (!selection) invalid()
  if (!files.listResearchResources) return null
  if (!isResearchResourceDirectory(folder)) invalid()
  const listing = await (scope === 'auto' ? files.listResearchResources(folder) : files.listResearchResources(folder, scope)).catch(() => null)
  signal.throwIfAborted()
  if (!listing || !Array.isArray(listing.resources) || !validCoverage(listing.coverage, listing.resources.length)) invalid()
  const seen = new Set<string>()
  const terms = termsOf(selection.text, folder)
  const ranked = listing.resources.map(row => {
    const path = row && resourcePath(folder, row.name)
    if (!path || !row.kind || resourceKind(row.name) !== row.kind || !Number.isSafeInteger(row.size) || row.size <= 0) invalid()
    if (scope === 'data' && row.kind !== 'table' && row.kind !== 'dataset') invalid()
    if (scope === 'citations' && !['note', 'analysis', 'table', 'dataset'].includes(row.kind)) invalid()
    const key = /^[a-z]:/i.test(path) ? path.toLowerCase() : path
    if (seen.has(key)) invalid()
    seen.add(key)
    return { path, ...rank(row, terms) }
  }).sort((a, b) => b.score - a.score || (a.item.name < b.item.name ? -1 : 1))
  let truncated = listing.coverage.truncated
  const select = (limit: number, ...kinds: ResourceKind[]) => {
    const group = ranked.filter(row => kinds.includes(row.item.kind))
    const hits = group.filter(row => row.score > 0)
    const candidates = hits.length ? hits : group
    truncated ||= candidates.length > limit
    return candidates.slice(0, limit)
  }
  const { kinds } = selection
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
  const directed = !!(terms.concepts.length || terms.literal.length || hasResearchLiteral(question))
  // A listing may contain fallback filenames, but a topical lookup must not
  // inspect their headers or offer their originals to a mixed study.
  const eligible = (row: typeof ranked[number]) => scope === 'data' || !directed || row.score > 0
  const headers = data.filter(eligible)
  return {
    versions, directed, queries: searchTerms(terms),
    paths: headers.map(row => row.path),
    papers: papers.filter(eligible).map(({ path }) => ({ path })),
    tablesOnly: headers.length > 0 && headers.every(row => row.item.kind === 'table'),
    more: listing.coverage.truncated || (!specific || kinds.data) && allData.length > headers.length,
    resources: ranked.filter(row => selected.has(row)).map(row =>
      !eligible(row) ? { ...row.item, fallback: true } : row.item),
    coverage: { ...listing.coverage, truncated },
  }
}
