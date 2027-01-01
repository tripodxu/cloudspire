import { getDesktopHost } from '@/lib/desktopHost'
import { researchTableBytes } from '@/lib/desktopHost/researchResources'
import { checkFolderCitations, type FolderCitation } from './folderCitations'
import { discoverFolder, type FolderDiscovery, type FolderResource } from './folderDiscovery'
import { compareForecastFiles, type ForecastComparison } from './forecastFiles'
import { checkForecastQuestion } from './forecastQuestion'
import { sameStations, stationSelection } from './forecastStations'
import type { ResearchRequest } from './intent'
import { AssistantSourceError } from './sources'

type Check = NonNullable<ResearchRequest['folderCheck']>
type Forecast = ForecastComparison | { status: 'blocked', reason: 'changed' | 'selection' }

export type FolderReview = {
  forecast?: Forecast
  citations?: FolderCitation[]
  citationsChanged?: boolean
  scoreReplaced?: boolean
  citationsReplaced?: boolean
  incomplete: boolean
}

const changed = { status: 'blocked', reason: 'changed' } as const
const isTable = (row: FolderResource) => row.kind === 'table'
const isNote = (row: FolderResource) => row.kind === 'note' || row.kind === 'analysis'

async function verifyTables(root: string, found: FolderDiscovery, question: string, signal: AbortSignal,
  stations: string[] | undefined, known: Set<string>): Promise<Forecast> {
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
  return checkForecastQuestion(compareForecastFiles(inputs, stations, known), question)
}

// Only the current local session owns this receipt. It contains no raw
// table or document text and cannot grant a future read.
export type FolderReviewMemory = {
  previous?: {
    root: string
    tables?: string
    stations?: Set<string>
    notes?: string
    answer: FolderReview
  }
}

function fingerprint(found: FolderDiscovery, kind: typeof isTable) {
  const group = found.resources.filter(kind)
  if (group.some(row => row.fallback || !found.versions.has(row.name))) return
  return JSON.stringify(group.map(row => [row.name, row.size, found.versions.get(row.name)]))
}

const isData = (row: FolderResource) => isTable(row) || row.kind === 'dataset'

export async function reviewFolder(
  root: string, check: Check, question: string, signal: AbortSignal, memory: FolderReviewMemory,
): Promise<FolderReview> {
  const prior = memory.previous?.root === root ? memory.previous : undefined
  memory.previous = undefined
  // These are whole-directory requests. Do not rank by words in the question
  // and silently compare only high scoring filenames.
  const list = () => discoverFolder(root, '', signal, check.citations ? 'citations' : 'data')
  const found = await list()
  if (!found) throw new AssistantSourceError('research.assistant.pathError')
  const tables = check.forecast && found.tablesOnly && !found.more ? fingerprint(found, isData) : undefined
  const notes = check.citations ? fingerprint(found, isNote) : undefined
  const files = getDesktopHost().files
  const reuse = !found.coverage.truncated ? prior : undefined
  const score = reuse && tables && tables === reuse.tables && files.readResearchTableResource
    ? reuse.answer.forecast : undefined
  const matched = reuse && notes && notes === reuse.notes && files.readResearchResource
    ? reuse.answer.citations : undefined
  const stations = check.forecast ? stationSelection(question)?.ids : undefined
  const cached = score?.status === 'scored' && (sameStations(score.selection?.stations, stations) ||
    // Named but absent stations need no extra file reads. Rechecking the
    // requested scope always rejects reuse of another subset's score.
    stations?.some(id => !reuse?.stations?.has(id)))
  const known = cached && reuse?.stations ? reuse.stations : new Set<string>()
  const [forecast, citations] = await Promise.all([
    cached ? checkForecastQuestion(score, question)
      : check.forecast ? verifyTables(root, found, question, signal, stations, known) : undefined,
    matched ?? (check.citations ? checkFolderCitations(root, found, signal) : undefined),
  ])
  signal.throwIfAborted()
  const current = await list().catch(() => null)
  signal.throwIfAborted()
  const incomplete = found.coverage.truncated || !current || current.coverage.truncated
  // Revalidate even reused results. A replacement is a new permission
  // decision, not an invitation to open the replacement automatically.
  const citationsChanged = !!citations && (!current || !notes || notes !== fingerprint(current, isNote))
  const stale = forecast?.status === 'scored' &&
    (!current || current.more || !current.tablesOnly || !tables || tables !== fingerprint(current, isData))
  const answer: FolderReview = {
    ...(forecast && { forecast: stale ? changed : forecast }),
    ...(citations && { citations: citationsChanged ? [] : citations, citationsChanged }),
    ...(check.forecast && prior?.tables && prior.tables !== tables && { scoreReplaced: true }),
    ...(check.citations && prior?.notes && prior.notes !== notes && { citationsReplaced: true }),
    incomplete,
  }
  if (!incomplete) {
    memory.previous = { root, answer,
      tables: answer.forecast?.status === 'scored' ? tables : undefined,
      stations: answer.forecast?.status === 'scored' ? known : undefined,
      notes: !citationsChanged && citations?.length && !citations.some(row => row.status === 'unavailable') ? notes : undefined,
    }
  }
  return answer
}
