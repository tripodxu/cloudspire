import { createPaperSource, type PaperReader } from './source.js'
import { fullTextProjection, searchableText } from './textMatch.js'

/** Deterministic 05/06 integration fixture. No filesystem, credentials, or SQL handles. */
export function paperSourceFixture(scopeId = 'fixture-scope') {
  const sourceId = 'paper-attachment-1'
  const ids = ['page.1.part.1', 'page.1.part.2', 'page.3.part.1']
  const texts = ['研究证据：方法 A；🧪', '研究证据：方法 A；🧪', '研究证据：实验 B']
  let revision = 'parser1'
  let readable = true
  let generation = 0
  const reader: PaperReader = {
    generation: () => String(generation),
    async inspect(id) {
      return readable && id === sourceId ? { revision, count: texts.length, incomplete: true } : null
    },
    scan(id, query, offset, limit) {
      const needle = fullTextProjection(query)
      const rows = id === sourceId && needle ? texts.flatMap((body, ordinal) =>
        ordinal >= offset && searchableText(body).includes(needle)
          ? [{ body, ordinal, unitId: ids[ordinal]! }] : []) : []
      return { rows: rows.slice(0, limit), scanned: texts.length }
    },
    read(id, unitId) {
      const text = texts[ids.indexOf(unitId)]
      return id === sourceId && text ? { unitId, text } : null
    },
  }
  const source = () => createPaperSource({
    scopeId, reader, grantId: 'grant-' + generation, selected: [{ sourceId, revision }],
    canRead: (id, rev) => readable && id === sourceId && rev === revision,
  })
  return {
    scopeId, sourceId, source,
    query: { query: '研究', sourceIds: [sourceId], limit: 1 },
    revoke() { readable = false; generation++ },
    revise() { revision = 'parser2'; generation++ },
  }
}
