import { getDesktopHost } from '@/lib/desktopHost'
import { researchTableBytes } from '@/lib/desktopHost/researchResources'
import { researchConcepts } from '../../../../../src/shared/researchTopics'
import { numericLevel } from '../../../../../src/tools/ResearchStudyTool/measurements'
import { checkFolderCitations, type FolderCitation } from './folderCitations'
import { discoverFolder, type FolderDiscovery, type FolderResource } from './folderDiscovery'
import { compareForecastFiles, type ForecastComparison } from './forecastFiles'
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

const levelUnits: Record<string, string> = { '米': 'm', '千米': 'km', '百帕': 'hPa', '帕': 'Pa', hpa: 'hPa', pa: 'Pa' }
function coordinate(number: string, units: string) {
  const symbol = levelUnits[units.toLowerCase()] ?? units.toLowerCase()
  return numericLevel(symbol.endsWith('Pa') ? 'pressure' : 'height', Number(number), symbol)
}

const quantities = new Set([
  'temperature', 'wind speed', 'wind direction', 'precipitation', 'rainfall intensity', 'humidity', 'visibility',
  'air pressure', 'sea surface temperature', 'soil moisture', 'land surface temperature', 'solar radiation', 'runoff',
])

// Discovering compatible tables proves nothing about whether they answer
// the question. Match explicit physical quantities and levels as well.
function matchesQuestion(result: Extract<ForecastComparison, { status: 'scored' }>, question: string) {
  const requested = researchConcepts(question).filter(term => quantities.has(term))
  const variable = result.variable.toLowerCase().replaceAll('_', ' ')
  const field = /^(?:temp|t2m|t2)$/u.test(variable) ? 'temperature'
    : /^(?:speed|ws\d*)$/u.test(variable) ? 'wind speed'
      : /^(?:prcp|precip)$/u.test(variable) ? 'precipitation' : variable
  const described = researchConcepts(field)
  if (requested.some(term => !described.includes(term))) return false
  for (const match of question.normalize('NFKC').matchAll(/(\d+(?:\.\d+)?)\s*(千米|米|百帕|帕|km|m|hpa|pa)(?![a-z/])/giu)) {
    const level = result.level?.match(/^(\d+(?:\.\d+)?)\s*(m|hpa|pa)$/iu)
    if (!level) return false
    const expected = coordinate(match[1]!, match[2]!)
    if (!expected || expected !== coordinate(level[1]!, level[2]!)) return false
  }
  return true
}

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
  const result = compareForecastFiles(inputs)
  return result.status === 'scored' && !matchesQuestion(result, question)
    ? { status: 'blocked', reason: 'support' } : result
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
