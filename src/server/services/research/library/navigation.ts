import { ApiError } from '../../../middleware/errorHandler.js'
import type { Operation } from './ingest.js'
import { labelsSchema, type LibraryNavigation } from './model.js'

const labelFields = labelsSchema.pick({
  status: true, favorite: true, folder: true, collections: true, categories: true, tags: true, topics: true,
})
const groups = ['folder', 'collection', 'category', 'tag', 'topic'] as const
type Group = typeof groups[number]
type Item = { name: string; count: number }

// A desktop-only view of the whole project. The agent's selectedCatalog
// continues to see exactly its authorized sources, never these other labels.
export async function libraryNavigation(op: Operation): Promise<LibraryNavigation> {
  op.check()
  const { store } = op
  const generation = store.generation()
  const total = store.count()
  const check = () => {
    op.check()
    if (store.generation() !== generation) throw ApiError.conflict('Library changed')
  }
  const counts = { unread: 0, reading: 0, read: 0, paused: 0, favorite: 0 }
  const buckets = new Map(groups.map(field => [field, new Map<string, Item>()]))
  let incomplete = false
  function collect(group: Group, values: readonly string[]) {
    const tally = buckets.get(group)!
    const seen = new Set<string>()
    for (const name of values) {
      if (!name || name !== name.trim()) continue
      // Match the catalog's exact folder paths and case-insensitive labels.
      const key = group === 'folder' ? name : name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const item = tally.get(key)
      if (item) item.count++
      else if (tally.size < 128) tally.set(key, { name, count: 1 })
      else incomplete = true
    }
  }

  let after = ''
  let scanned = 0
  let bytes = 0
  const limit = Math.min(total, 10_000)
  while (scanned < limit && bytes < 8 * 1024 * 1024) {
    const rows = store.readBatch(() => {
      check()
      return store.navigationLabels(after, Math.min(16, limit - scanned))
    })
    if (!rows.length) throw ApiError.conflict('Incomplete library')
    for (const { id, fields } of rows) {
      const [key, status, favorite, folder, collections, categories, tags, topics] = JSON.parse(fields)
      if (key !== id) throw ApiError.conflict('Paper identity mismatch')
      const labels = labelFields.parse({
        status: status ?? undefined, favorite: favorite ?? undefined, folder: folder ?? undefined,
        collections: collections ?? undefined, categories: categories ?? undefined,
        tags: tags ?? undefined, topics: topics ?? undefined,
      })
      counts[labels.status]++
      if (labels.favorite) counts.favorite++
      const ancestors = Array.from(labels.folder.matchAll(/\//g), match => labels.folder.slice(0, match.index))
      collect('folder', [...ancestors, labels.folder])
      collect('collection', labels.collections)
      collect('category', labels.categories)
      collect('tag', labels.tags)
      collect('topic', labels.topics)
      after = id
      scanned++
      bytes += Buffer.byteLength(fields)
    }
    if (scanned < limit) await new Promise<void>(resolve => setImmediate(resolve))
  }
  check()
  return {
    total, scanned, counts, incomplete: incomplete || scanned < total,
    groups: groups.map(field => ({
      field,
      items: [...buckets.get(field)!.values()].sort((a, b) => a.name.localeCompare(b.name)),
    })),
  }
}
