import { dateTimeInZone } from '../../../../shared/taskSchedule.js'
import { hash, unavailable } from './domain.js'
import type { Checkpoint, GitHubStore } from './store.js'
import type { Digest, Label, Preferences, Subscription } from './types.js'

const important: ReadonlySet<Label> = new Set(['breaking', 'security', 'archived', 'diverged', 'removed', 'moved'])

function local(now: number, zone: string) {
  const wall = dateTimeInZone(new Date(now).toISOString(), zone)
  if (!wall) unavailable()
  return { date: wall.slice(0, 10), hour: Number(wall.slice(11, 13)) }
}

export function inQuietHours(preferences: Preferences, now: number): boolean {
  const { quietStart: start, quietEnd: end, zone } = preferences
  if (start === end) return false
  const { hour } = local(now, zone)
  return start < end ? hour >= start && hour < end : hour >= start || hour < end
}

export function periodFor(preferences: Preferences, now: number): string {
  const { date } = local(now, preferences.zone)
  if (preferences.digest === 'daily') return date
  const monday = new Date(date + 'T00:00:00Z')
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
  return monday.toISOString().slice(0, 10) + '/7'
}

type DigestRow = Omit<Digest, 'ids' | 'incomplete'> & { ids: string; incomplete: number }
const fields = 'id,source AS subscriptionId,period,created,count,important,delivery,incomplete,ids'
function decode(row: DigestRow): Digest {
  return { ...row, ids: JSON.parse(row.ids), incomplete: !!row.incomplete }
}

// Called in the same transaction as the final page. An outbox row owns only opaque
// references, never a second copy of private release text or notification credentials.
export function recordDigest(store: GitHubStore, sub: Subscription, cursor: Checkpoint, prefs: Preferences, now: number) {
  const { db } = store
  const predicate = `(json_extract(details,'$.kind')='release' OR EXISTS (
    SELECT 1 FROM json_each(json_extract(details,'$.labels')) WHERE value IN (${[...important].map(s => `'${s}'`).join(',')})
  ))`
  const bounds = 'FROM events WHERE source=? AND seq>?'
  const totals = db.query<{ count: number; high: number }, [string, number]>(
    `SELECT COUNT(*) AS count,SUM(${predicate}) AS high ${bounds}`,
  ).get(sub.id, cursor.firstSeq)!
  if (!totals.count) return
  const ids = db.query<{ id: string }, [string, number]>(
    `SELECT id ${bounds} ORDER BY ${predicate} DESC,at DESC,id LIMIT 24`,
  ).all(sub.id, cursor.firstSeq).map(row => row.id)
  const pending = prefs.notify === 'all' || prefs.notify === 'important' && totals.high > 0
  const id = hash(sub.id, cursor.cycle)
  const { changes } = db.query(`INSERT INTO digests(id,source,period,created,count,important,delivery,incomplete,ids)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`).run(
    id, sub.id, periodFor(prefs, now), now, totals.count, totals.high,
    pending ? 'pending' : 'silent', +(!!cursor.gaps.length || totals.count > ids.length), JSON.stringify(ids))
  db.query('UPDATE subscriptions SET digestSeq=(SELECT MAX(seq) FROM events WHERE source=?) WHERE id=?').run(sub.id, sub.id)
  return pending && changes ? id : undefined
}

export function history(store: GitHubStore, source: string, offset = 0) {
  store.get(source, true)
  return store.db.query<DigestRow, [string, number]>(
    `SELECT ${fields} FROM digests WHERE source=? ORDER BY created DESC,id LIMIT 20 OFFSET ?`,
  ).all(source, offset).map(decode)
}

export function claimNotifications(store: GitHubStore, prefs: Preferences, now: number, since: number, ids?: string[]) {
  if (prefs.notify === 'off' || inQuietHours(prefs, now)) return []
  // Claim before sending. A lost acknowledgment or a crash cannot cause redelivery.
  // It may leave the notification unconfirmed, including if the client never received it.
  return store.db.transaction(() => {
    const rows = store.db.query<{ id: string; count: number }, [number, number, string | null, string | null]>(`
      SELECT id,count FROM digests WHERE delivery='pending' AND created>=?
        AND (? OR important>0) AND (? IS NULL OR id IN (SELECT value FROM json_each(?)))
        AND source IN (SELECT id FROM subscriptions WHERE active=1 AND frozen=0)
        ORDER BY created,id LIMIT 64`).all(since, +(prefs.notify === 'all'), ids ? JSON.stringify(ids) : null, ids ? JSON.stringify(ids) : null)
    for (const row of rows) store.db.query("UPDATE digests SET delivery='unconfirmed' WHERE id=?").run(row.id)
    return rows
  }).immediate()
}

export function notificationCount(store: GitHubStore, claims: { id: string; count: number }[]) {
  const total = claims.reduce((sum, row) => sum + row.count, 0)
  if (claims.length < 2) return total
  // Archived evidence IDs are shared by overlapping subscriptions. Only
  // subtract proven duplicates. Digests retain at most 24 IDs each.
  const { duplicates } = store.db.query<{ duplicates: number }, [string]>(`
    SELECT COUNT(*) - COUNT(DISTINCT item.value) AS duplicates
    FROM digests d CROSS JOIN json_each(d.ids) item
    WHERE d.id IN (SELECT value FROM json_each(?))`).get(JSON.stringify(claims.map(row => row.id)))!
  return total - duplicates
}

export function acknowledge(store: GitHubStore, id: string) {
  store.db.query(`UPDATE digests SET delivery='accepted' WHERE id=? AND delivery='unconfirmed'
    AND source IN (SELECT id FROM subscriptions WHERE active=1 AND frozen=0)`).run(id)
}
