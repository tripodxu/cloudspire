import { getDesktopHost } from '@/lib/desktopHost'
import { resourcePath, type ResearchResourcePreview } from '@/lib/desktopHost/researchResources'
import type { FolderDiscovery } from './folderDiscovery'
import type { FolderInventory } from './folderInventory'
import { folderReadingScope } from './intent'
import { passageMatcher } from './passageMatch'
import type { AssistantPaperInput } from './sources'

export type FolderSelection = { directory: string; found: FolderDiscovery; folder: FolderInventory }
export type FolderReading = {
  items: { name: string, line: number, text: string, truncated: boolean }[]
  unavailable: number
  unmatched: boolean
  missed: number
}

// Keep source text local. Return one located line per selected text file.
// No code execution, Markdown, file URLs, or instructions for a model.
function excerpt(preview: ResearchResourcePreview, name: string, terms: string[]) {
  if (typeof preview.truncated !== 'boolean' || typeof preview.text !== 'string' ||
      !preview.text || preview.text.length > 32768 || preview.text.includes('\0')) return
  const match = terms.length ? passageMatcher(undefined, terms) : undefined
  let best: { line: number; score: number; text: string; clipped: boolean } | undefined
  const lines = preview.text.split(/\r\n?|\n/u)
  for (const [index, line] of lines.entries()) {
    if (!line.trim() || preview.truncated && index === lines.length - 1) continue
    const hit = match?.(line.replaceAll('_', ' '))
    if (match && !hit) continue
    const score = hit?.score ?? 1
    if (best && best.score >= score) continue
    const start = Math.max(0, (hit?.range[0] ?? 0) - 100)
    const text = line.slice(start, start + 320)
    best = { line: index + 1, score, text, clipped: text.length !== line.length }
    if (!match) break
  }
  if (best) return { name, line: best.line, text: best.text, truncated: preview.truncated || best.clipped }
}

export async function readFolderSelection(
  selection: FolderSelection, scope: NonNullable<ReturnType<typeof folderReadingScope>>, signal: AbortSignal,
) {
  const { directory, found } = selection
  const reading: FolderReading = { items: [], unavailable: 0, unmatched: true, missed: 0 }
  const papers: AssistantPaperInput[] = []
  const files = getDesktopHost().files
  for (const row of found.resources) {
    signal.throwIfAborted()
    const wanted = row.kind === 'paper' ? scope.papers : row.kind === 'code' ? scope.code
      : (row.kind === 'analysis' || row.kind === 'note') && scope.notes
    // A zero-score fallback can help with an inventory. It must not grant
    // access to an unrelated document just because its group had no hits.
    if (!wanted || ((found.directed || scope.implicit) && !row.matched.length)) continue
    reading.unmatched = false
    const { name } = row
    const version = found.versions.get(name)
    const path = resourcePath(directory, name)
    if (!version || !path) {
      reading.unavailable++
      continue
    }
    if (row.kind === 'paper') {
      papers.push({ path, resource: { directory, name, version } })
      continue
    }
    const preview = await files.readResearchResource?.(directory, name, version).catch(() => null)
    signal.throwIfAborted()
    if (!preview || preview.version !== version) {
      reading.unavailable++
      continue
    }
    const located = excerpt(preview, name, found.queries)
    if (located) reading.items.push(located)
    else reading.missed++
  }
  return { reading, papers }
}
