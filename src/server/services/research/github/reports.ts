import { invalid, unavailable } from './domain.js'
import { summarize } from './source.js'
import type { GitHubStore } from './store.js'
import type { Digest, Feed } from './types.js'

const pageSize = 24
const maxBatches = 4096
const delivery = ['accepted', 'silent', 'pending', 'unconfirmed'] as const
type Totals = Pick<Digest, 'period' | 'created' | 'count' | 'important'> & { incomplete: number; priority: number }

// Keep the original local day or Monday assigned at collection. A later zone or
// schedule change must not move events between historical reports.
const totals = `SELECT period, MAX(created) AS created, SUM(count) AS count,
  SUM(important) AS important, MAX(incomplete) AS incomplete,
  MAX(CASE delivery WHEN 'accepted' THEN 0 WHEN 'silent' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END) AS priority
  FROM digests WHERE source=?`

function checkOffset(offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) invalid()
}

// Only the archived ids establish membership. A delayed sync can include items
// seen before midnight, and the original publication date can be years earlier.
// Filter before paging so a missing or unlisted event never steals a page slot.
function links(store: GitHubStore, source: string, period: string, limit: number, offset: number) {
  const row = store.db.query<{ available: number; ids: string }, [string, string, number, number, number]>(`
    WITH batches AS (
      SELECT source, id, created, ids FROM digests WHERE source=? AND period=?
      ORDER BY created DESC, id LIMIT ?
    ), ranked AS (
      SELECT e.id, b.created, b.id AS batch, item.key AS position,
        ROW_NUMBER() OVER (PARTITION BY e.id ORDER BY b.created DESC, b.id, item.key) AS occurrence
      FROM batches b JOIN json_each(b.ids) item
      -- Keep json_each ahead of events so SQLite probes (source,id) once per
      -- reference instead of scanning every event in the source for each batch.
      CROSS JOIN events e ON e.source=b.source AND e.id=item.value
      WHERE item.type='text' AND item.key BETWEEN 0 AND 23
        AND NOT EXISTS (SELECT 1 FROM json_each(e.details,'$.labels') WHERE value='unlisted')
    ), linked AS (
      SELECT * FROM ranked WHERE occurrence=1
    )
    SELECT (SELECT COUNT(*) FROM linked) AS available, json_group_array(id) AS ids FROM (
      SELECT id FROM linked ORDER BY created DESC, batch, position LIMIT ? OFFSET ?
    )`).get(source, period, limit, pageSize, offset)!
  return { available: row.available, ids: JSON.parse(row.ids) as string[] }
}

export function periods(store: GitHubStore, source: string, offset = 0): Digest[] {
  checkOffset(offset)
  return store.db.transaction(() => {
    store.get(source, true)
    const rows = store.db.query<Totals, [string, number]>(`${totals}
      GROUP BY period ORDER BY MAX(created) DESC, period DESC LIMIT 20 OFFSET ?`).all(source, offset)
    return rows.map(({ priority, incomplete, ...row }) => {
      // A preview reads at most 24 batches and no event bodies. It is not an outbox id.
      const { ids } = links(store, source, row.period, pageSize, 0)
      return {
        ...row, id: row.period, subscriptionId: source, ids,
        delivery: delivery[priority] ?? 'unconfirmed',
        incomplete: !!incomplete || ids.length !== row.count,
      }
    })
  }).deferred()
}

export function periodEvents(store: GitHubStore, source: string, period: string, offset = 0): Feed {
  checkOffset(offset)
  if (!/^\d{4}-\d{2}-\d{2}(?:\/7)?$/.test(period)) invalid()
  return store.db.transaction(() => {
    store.get(source, true)
    const row = store.db.query<Totals, [string, string]>(`${totals} AND period=? GROUP BY period`).get(source, period)
    if (!row) unavailable()
    // Bound expansion independently of lifetime history. Keep the real total
    // even if a batch saved only a sample or some old references are gone.
    const { ids, available } = links(store, source, period, maxBatches, offset)
    const events = ids.flatMap(id => {
      const event = store.event(source, id)
      if (!event || event.labels.includes('unlisted')) return []
      return [summarize(store.identity.scopeId, event)]
    })
    return {
      events, more: offset + ids.length < available,
      incomplete: !!row.incomplete || available !== row.count || events.length !== ids.length,
    }
  }).deferred()
}
