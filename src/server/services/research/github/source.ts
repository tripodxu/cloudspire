import { createEvidenceRef } from '../../../../services/research/evidence.js'
import {
  researchQuerySchema, researchUnitKeySchema,
  type ResearchPage, type ResearchQuery, type ResearchSource, type ResearchUnit,
} from '../../../../shared/research.js'
import { bounded, hash, unavailable, unsafe } from './domain.js'
import type { GitHubStore } from './store.js'
import type { EventSummary, GitHubEvent, Subscription } from './types.js'

function unit(scopeId: string, event: GitHubEvent): ResearchUnit {
  return {
    scopeId, kind: 'github', sourceId: event.subscriptionId, unitId: event.id,
    revision: event.revision, text: event.text,
  }
}

export function summarize(scopeId: string, event: GitHubEvent, max = 480): EventSummary {
  const { text, author: _author, entity: _entity, ...metadata } = event
  const quote = bounded(text, max)
  const start = quote.trim() ? 0 : text.search(/\S/u)
  const actual = start === 0 ? quote : bounded(text.slice(start), max)
  const summary: EventSummary = {
    ...metadata, quote: actual, ref: createEvidenceRef(unit(scopeId, event), start, start + actual.length),
  }
  if (event.kind === 'file') summary.fileFormat = event.entity.startsWith('patch:') ? 'patch' : 'file'
  return summary
}

function matchSpan(text: string, query: string) {
  // Compute offsets on the original UTF-16 string, even when case conversion changes its length.
  const match = new RegExp(query.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&'), 'iu').exec(text)
  if (!match) return null
  let start = Math.max(0, match.index - 128)
  if (start && /[\uDC00-\uDFFF]/.test(text[start]!)) start--
  const end = start + bounded(text.slice(start), 1024).length
  return { start, end }
}

export type GitHubSourceOptions = {
  scopeId: string
  grantId: string
  selected: readonly Pick<Subscription, 'id' | 'generation'>[]
  reader: Pick<GitHubStore, 'get' | 'event' | 'events'>
  canRead: (id: string, signal: AbortSignal) => boolean | Promise<boolean>
}

export function createGitHubSource(options: GitHubSourceOptions): Required<ResearchSource> & { kind: 'github' } {
  const { scopeId, grantId, canRead, reader } = options
  const grants = new Map(options.selected.map(s => [s.id, s.generation]))
  const valid = (id: string, signal: AbortSignal) => {
    signal.throwIfAborted()
    if (!grants.has(id) || reader.get(id, true).generation !== grants.get(id)) unavailable()
  }
  async function check(id: string, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!grants.has(id) || !await canRead(id, signal)) unavailable()
    valid(id, signal)
  }

  return {
    kind: 'github',
    async readUnit(input, signal) {
      const result = researchUnitKeySchema.safeParse(input)
      if (!result.success || result.data.scopeId !== scopeId || result.data.kind !== 'github') return null
      const { sourceId, unitId } = result.data
      try {
        await check(sourceId, signal)
        const event = reader.event(sourceId, unitId)
        if (!event || event.subscriptionId !== sourceId || event.id !== unitId || event.labels.includes('unlisted')) return null
        await check(sourceId, signal)
        return unit(scopeId, event)
      } catch { return null }
    },
    async search(input: ResearchQuery, signal): Promise<ResearchPage> {
      const { sourceIds, query, cursor, limit } = researchQuerySchema.parse(input)
      const ids = [...new Set(sourceIds)]
      if (unsafe(query) || ids.some(id => !grants.has(id))) unavailable()
      const digest = (index: number, offset: number) => hash(scopeId, grantId, [...grants], ids, query, limit, index, offset)
      const [which, skip, marker, extra] = cursor?.split('.') ?? []
      let index = cursor ? Number(which) : 0
      let offset = cursor ? Number(skip) : 0
      if (cursor && (extra !== undefined || marker !== digest(index, offset) || !Number.isSafeInteger(index) ||
        !Number.isSafeInteger(offset) || offset < 0 || offset > 100_000 || index < 0 || index >= ids.length)) unavailable()
      const page: ResearchPage = { refs: [], incomplete: false }
      for (const id of ids) {
        await check(id, signal)
        const sub = reader.get(id, true)
        if (sub.lastSuccess === null || sub.gaps.length) page.incomplete = true
      }
      // Keep the caller's selection order. Always recheck membership before touching a body.
      for (; index < ids.length; index++, offset = 0) {
        const id = ids[index]!
        valid(id, signal)
        const rows = reader.events(id, { query, offset, limit: limit - page.refs.length + 1, citableOnly: true })
        for (const event of rows) {
          if (page.refs.length === limit || offset === 100_000) {
            if (offset === 100_000) page.incomplete = true
            else page.nextCursor = `${index}.${offset}.${digest(index, offset)}`
            break
          }
          offset++
          const match = matchSpan(event.text, query)
          if (event.subscriptionId !== id || event.labels.includes('unlisted') || !match) {
            page.incomplete = true
            continue
          }
          page.refs.push(createEvidenceRef(unit(scopeId, event), match.start, match.end))
        }
        if (page.nextCursor || offset >= 100_000) break
      }
      for (const id of ids) valid(id, signal)
      return page
    },
  }
}
