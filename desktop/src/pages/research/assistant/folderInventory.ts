import { getDesktopHost } from '@/lib/desktopHost'
import { hasDatasetName, type ResearchDatasetMetadata } from '@/lib/desktopHost/researchDataset'
import { resourceKind, resourcePath } from '@/lib/desktopHost/researchResources'
import type { FolderDiscovery } from './folderDiscovery'
import type { FolderReading } from './folderReading'
import { AssistantSourceError } from './sources'
import { tableHeaderFields } from './tableHeader'

type Table = { name: string; fields: string[]; quoted?: true }
type Dataset = { name: string; metadata: ResearchDatasetMetadata }
export type Inventory = { tableHeader: Table } | { dataset: Dataset }
export type FolderInventory = {
  entries: (({ kind: 'table' } & Table) | ({ kind: 'dataset' } & Dataset) | { kind: 'unavailable'; name: string })[]
  more: boolean
  paperNames?: string[]
  resources?: FolderDiscovery['resources']
  coverage?: FolderDiscovery['coverage']
  reading?: FolderReading
}

const tableFile = /\.[ct]sv$/i
const filename = (path: string) => path.split(/[\\/]/).at(-1) || ''

// Single files and directories share the same bounded host operations. A
// missing or invalid header never authorizes a fallback to a full file read.
export async function readInventory(path: string, table: boolean, signal: AbortSignal, folderEntry = false): Promise<Inventory> {
  signal.throwIfAborted()
  const name = filename(path)
  if (!name || (table ? !tableFile.test(name) : !hasDatasetName(name))) {
    throw new AssistantSourceError('research.assistant.datasetError')
  }
  const host = getDesktopHost().files
  if (table) {
    const header = await host.readResearchTableHeader(path).catch(() => null)
    signal.throwIfAborted()
    if (!header) throw new AssistantSourceError('research.assistant.datasetError')
    const fields = tableHeaderFields(header, /\.tsv$/i.test(name) ? '\t' : ',')
    if (!fields) throw new AssistantSourceError('research.assistant.tableHeaderFormat')
    // Quoted headers display correctly, but the row verifier accepts only
    // unquoted tables. Keep that distinction for a later folder proposal.
    return { tableHeader: { name, fields, ...(folderEntry && header.includes('"') && { quoted: true as const }) } }
  }
  const metadata = await host.inspectResearchDataset(path).catch(() => null)
  signal.throwIfAborted()
  if (!metadata) throw new AssistantSourceError('research.assistant.datasetError')
  return { dataset: { name, metadata } }
}

function key(path: string) {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-z]:/i.test(path) ? normalized.toLowerCase() : normalized
}

function relativeName(folder: string, path: string) {
  const root = folder.replace(/[\\/]$/, '')
  const name = path.slice(root.length + 1).replace(/\\/g, '/')
  const full = resourcePath(folder, name)
  if (!full || key(path) !== key(full) || (!/^[a-z]:/i.test(folder) && path.includes('\\'))) {
    throw new AssistantSourceError('research.assistant.pathError')
  }
  return name
}

export function folderPaperName(folder: string, path: string) {
  const name = relativeName(folder, path)
  if (resourceKind(name) !== 'paper') throw new AssistantSourceError('research.assistant.pathError')
  return name
}

// The proposal concerns the visible fields only. It cannot attest to the
// file bytes until the user explicitly requests a calculation.
export async function headerVersion(source: Table) {
  const fields = new TextEncoder().encode(JSON.stringify([source.name, ...source.fields]))
  const digest = await crypto.subtle.digest('SHA-256', fields)
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
}

export async function listFolderData(folder: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const paths = await getDesktopHost().files.listResearchData(folder).catch(() => null)
  signal.throwIfAborted()
  // Do not take a path returned by one selection into another directory.
  if (!paths || paths.length > 5 || new Set(paths.map(key)).size !== paths.length ||
      paths.some(path => {
        const name = filename(path)
        return key(path.slice(0, -name.length)) !== key(folder) || !(tableFile.test(name) || hasDatasetName(name))
      })) throw new AssistantSourceError('research.assistant.pathError')
  return { paths: paths.slice(0, 4), more: paths.length > 4, tablesOnly: paths.length > 0 && paths.every(p => tableFile.test(p)) }
}

export async function readFolder(paths: string[], more: boolean, signal: AbortSignal, root?: string): Promise<FolderInventory> {
  signal.throwIfAborted()
  if (paths.length > 4 || new Set(paths.map(key)).size !== paths.length) {
    throw new AssistantSourceError('research.assistant.pathError')
  }
  const names = paths.map(path => {
    const name = root === undefined ? filename(path) : relativeName(root, path)
    if (root !== undefined && !['table', 'dataset'].includes(resourceKind(name) ?? '')) {
      throw new AssistantSourceError('research.assistant.pathError')
    }
    return name
  })
  const entries: FolderInventory['entries'] = []
  for (const [index, path] of paths.entries()) {
    const base = filename(path)
    const name = paths.some(other => other !== path && filename(other).toLowerCase() === base.toLowerCase()) ? names[index]! : base
    try {
      const item = await readInventory(path, tableFile.test(path), signal, true)
      entries.push('tableHeader' in item ? { kind: 'table', ...item.tableHeader, name } : { kind: 'dataset', ...item.dataset, name })
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof AssistantSourceError)) throw error
      entries.push({ kind: 'unavailable', name })
    }
  }
  return { entries, more }
}
