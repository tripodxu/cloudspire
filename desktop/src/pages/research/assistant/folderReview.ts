import { getDesktopHost } from '@/lib/desktopHost'
import { researchTableBytes } from '@/lib/desktopHost/researchResources'
import { checkFolderCitations, type FolderCitation } from './folderCitations'
import { discoverFolder, type FolderDiscovery, type FolderResource } from './folderDiscovery'
import { compareForecastFiles, type ForecastComparison } from './forecastFiles'
import { checkForecastQuestion } from './forecastQuestion'
import type { ResearchRequest } from './intent'
import { AssistantSourceError } from './sources'

type Check = NonNullable<ResearchRequest['folderCheck']>
type Forecast = ForecastComparison | { status: 'blocked', reason: 'changed' | 'selection' }

export type FolderReview = {
  forecast?: Forecast
  citations?: FolderCitation[]
  citationsChanged?: boolean
  incomplete: boolean
}

const changed = { status: 'blocked', reason: 'changed' } as const
const isTable = (row: FolderResource) => row.kind === 'table'
const isNote = (row: FolderResource) => row.kind === 'note' || row.kind === 'analysis'

async function verifyTables(root: string, found: FolderDiscovery, question: string, signal: AbortSignal): Promise<Forecast> {
  const files = getDesktopHost().files
  const selected = found.resources.filter(isTable)
  if (!files.readResearchTableResource || found.more || !found.tablesOnly ||
      selected.length < 3 || selected.length > 4 || selected.length !== found.paths.length) {
    return { status: 'blocked', reason: 'selection' }
  }
  const inputs = []
  for (const { name, fallback } of selected) {
    signal.throwIfAborted()
    const version = found.versions.get(name)
    if (!version || fallback) return changed
    const item = await files.readResearchTableResource(root, name, version).catch(() => null)
    signal.throwIfAborted()
    if (!item || item.version !== version || item.truncated !== false || typeof item.text !== 'string' ||
        !item.text || item.text.length > researchTableBytes || item.text.includes('\0')) return changed
    inputs.push({ name, text: item.text.replace(/^\uFEFF/u, ''), digest: version })
  }
  return checkForecastQuestion(compareForecastFiles(inputs), question)
}

// Revalidate the exact group before delivery. A replacement is a new
// permission decision. Never open it through a path-only fallback.
function stable(before: FolderDiscovery, after: FolderDiscovery | null, kind: typeof isTable) {
  if (!after) return false
  const group = before.resources.filter(kind)
  const current = after.resources.filter(kind)
  return group.length === current.length && group.every(({ name }, index) =>
    current[index]?.name === name && before.versions.has(name) && before.versions.get(name) === after.versions.get(name))
}

export async function reviewFolder(root: string, check: Check, question: string, signal: AbortSignal): Promise<FolderReview> {
  // These are whole-directory requests. Do not rank by words in the question
  // and silently compare only high scoring filenames.
  const list = () => discoverFolder(root, '', signal, check.citations ? 'citations' : 'data')
  const found = await list()
  if (!found) throw new AssistantSourceError('research.assistant.pathError')
  const [forecast, citations] = await Promise.all([
    check.forecast ? verifyTables(root, found, question, signal) : undefined,
    check.citations ? checkFolderCitations(root, found, signal) : undefined,
  ])
  signal.throwIfAborted()
  const current = await list().catch(() => null)
  signal.throwIfAborted()
  const incomplete = found.coverage.truncated || !current || current.coverage.truncated
  const citationsChanged = !!citations && !stable(found, current, isNote)
  const stale = forecast?.status === 'scored' && (current?.more || !stable(found, current, isTable))
  return {
    ...(forecast && { forecast: stale ? changed : forecast }),
    ...(citations && { citations: citationsChanged ? [] : citations, citationsChanged }),
    incomplete,
  }
}
