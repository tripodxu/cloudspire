import type { Database } from 'bun:sqlite'
import { z } from 'zod/v4'
import { researchIdSchema } from '../../../../shared/research.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { changeSchema, discovery, hash, invalid, materialize, parse, repoName, revisionOf, SyncFailure, targetSchema, unavailable, unsafe, versionTag } from './domain.js'
import type { Identity } from './database.js'
import type { Change, CommitLinks, Gap, GitHubEvent, Observation, Subscription } from './types.js'

const hex = z.string().regex(/^[a-f0-9]{40,64}$/)
const boundary = '[^a-z0-9._+-]'
const time = z.int().nonnegative()
const checkpointSchema = z.strictObject({
  cycle: researchIdSchema,
  start: time,
  phase: z.int().min(0).max(16),
  page: z.int().min(1).max(10_000),
  first: hex.nullable(),
  ref: hex.nullable(),
  gaps: z.array(z.enum(['truncated', 'history', 'redacted', 'unlisted', 'orphan'])).max(8),
  firstSeq: time,
  missingBase: z.boolean().optional(),
  resumeExact: z.boolean().optional(),
  pollUntil: time.optional(),
  previous: hex.optional(),
})

export type Checkpoint = z.infer<typeof checkpointSchema>
export type Validator = {
  etag?: string
  modified?: string
  next: boolean
  signature: string
  entities?: string[]
  gaps?: Checkpoint['gaps']
  ref?: string
  repo?: string
  repoId?: string
  notBefore?: number
}

type SubRow = Omit<Subscription, 'target' | 'active' | 'frozen' | 'gaps'> & {
  target: string; active: number; frozen: number; gaps: string; checkpoint: string | null; digestSeq: number
}
type EventRow = { source: string; id: string; at: number; seen: number; revision: string; entity: string; body: string; details: string }

export function decodeEvent(row: EventRow, host: string): GitHubEvent {
  const { id, source: subscriptionId, at, seen, revision, entity, body: text } = row
  const event: GitHubEvent = { ...JSON.parse(row.details), id, subscriptionId, entity, text, at, seen, revision }
  if (!repoName(event.repo) || !event.url.startsWith(`https://${host}/${event.repo}`) ||
    ![undefined, '/', '#'].includes(event.url[`https://${host}/${event.repo}`.length]) ||
    event.url.includes('?') || revisionOf(event) !== revision || hash(event.repoId, entity, revision) !== id) unavailable()
  return event
}

function subscription(row: SubRow): Subscription {
  const { id, repo, repoId, head, generation, lastAttempt, lastSuccess } = row
  const target = JSON.parse(row.target)
  const parsed = targetSchema.safeParse({ kind: target?.kind, value: target?.value, detail: target?.detail })
  if (!parsed.success || !researchIdSchema.safeParse(id).success ||
    repo && !repoName(repo) || head && !hex.safeParse(head).success) unavailable()
  return {
    id, repo, repoId, head, generation, lastAttempt, lastSuccess, target: parsed.data,
    active: row.active === 1, frozen: row.frozen !== 0, gaps: JSON.parse(row.gaps),
  }
}

export type CommitPage = {
  cursor: Checkpoint
  links?: ReadonlyMap<string, CommitLinks>
  validator?: { key: string; value: Validator }
  firstValidator?: { key: string; value: Validator }
  items: Observation[]
  canonical?: { repo: string; repoId: string }
  listed?: string[]
  finishListing?: boolean
  complete?: boolean
}

export class GitHubStore {
  constructor(readonly db: Database, readonly identity: Identity) {}

  close() { this.db.close() }

  list(): Subscription[] {
    return this.db.query<SubRow, []>('SELECT * FROM subscriptions ORDER BY rowid LIMIT 64').all().map(subscription)
  }

  get(id: string, visible = false): Subscription {
    const row = this.db.query<SubRow, [string]>('SELECT * FROM subscriptions WHERE id=?').get(id)
    if (!row || (visible && (row.active !== 1 || row.frozen !== 0))) unavailable()
    return subscription(row)
  }

  change(requestId: string, input: Change): { id: string } {
    const change = parse(changeSchema, input)
    const inputHash = hash(change)
    return this.db.transaction(() => {
      const previous = this.db.query<{ inputHash: string; result: string }, [string]>(
        'SELECT inputHash,result FROM receipts WHERE id=?',
      ).get(requestId)
      if (previous) {
        if (previous.inputHash !== inputHash) throw ApiError.conflict('Request changed')
        return { id: previous.result }
      }
      let id: string
      if (change.action === 'follow') {
        const target = change.target
        // Authenticated discovery could disclose repositories after a permission change.
        // Only accept an explicit named repo in this partition.
        if (this.identity.visibility === 'private' && discovery(target.kind)) invalid()
        const key = hash(target)
        // Preserve legacy keys and any unknown persisted target fields.
        const subscriptions = this.list()
        const found = subscriptions.find(s => hash(s.target) === key)
        id = found?.id ?? crypto.randomUUID()
        if (!found) {
          if (subscriptions.length >= 64) throw ApiError.conflict('Subscription limit')
          this.db.query('INSERT INTO subscriptions(id,targetKey,target,active) VALUES(?,?,?,1)').run(id, key, JSON.stringify(target))
        }
      } else {
        id = this.get(change.subscriptionId).id
        if (change.action === 'unfollow') {
          this.db.query('DELETE FROM subscriptions WHERE id=?').run(id)
        } else {
          this.db.query(`UPDATE subscriptions SET active=?,generation=generation+1,checkpoint=NULL WHERE id=?`).run(
            change.action === 'resume' ? 1 : 0, id)
          this.db.query("UPDATE digests SET delivery='silent' WHERE source=? AND delivery='pending'").run(id)
        }
      }
      this.db.query('INSERT INTO receipts(id,inputHash,result) VALUES(?,?,?)').run(requestId, inputHash, id)
      return { id }
    }).immediate()
  }

  pollUntil(source: string): number {
    const row = this.db.query<{ deadline: number | null }, [string]>(
      "SELECT json_extract(checkpoint,'$.pollUntil') AS deadline FROM subscriptions WHERE id=?",
    ).get(source)
    return row?.deadline ?? 0
  }

  begin(sub: Subscription, now: number): Checkpoint {
    return this.db.transaction(() => {
      const row = this.db.query<SubRow, [string]>('SELECT * FROM subscriptions WHERE id=?').get(sub.id)
      if (!row || row.active !== 1 || row.generation !== sub.generation) unavailable()
      const prior = row.checkpoint ? checkpointSchema.parse(JSON.parse(row.checkpoint)) : null
      const cursor: Checkpoint = prior ?? {
        cycle: crypto.randomUUID(), start: now, phase: 0, page: 1, first: null, ref: null, gaps: [],
        // A discarded page cursor must not discard facts from an interrupted listing.
        firstSeq: row.digestSeq,
      }
      this.db.query("UPDATE subscriptions SET lastAttempt=?,checkpoint=?,gaps='[\"partial\"]' WHERE id=?").run(
        now, JSON.stringify(cursor), sub.id)
      return cursor
    }).immediate()
  }

  validator(sub: Subscription, key: string): Validator | undefined {
    const row = this.db.query<{ validator: string }, [string, string]>(
      'SELECT validator FROM pages WHERE source=? AND cacheKey=?',
    ).get(sub.id, key)
    if (!row) return
    const data: Validator = JSON.parse(row.validator)
    if (!hex.safeParse(data.signature).success || data.ref && !hex.safeParse(data.ref).success ||
      data.repo && !repoName(data.repo) || typeof data.next !== 'boolean') throw new SyncFailure('malformed')
    return data
  }

  quota() {
    return this.db.query<{ untilMs: number; failures: number }, []>('SELECT untilMs,failures FROM partition').get()!
  }

  defer(until: number) {
    this.db.query('UPDATE partition SET untilMs=MAX(untilMs,?),failures=failures+1').run(until)
  }

  clearDeferral(now: number) {
    this.db.query('UPDATE partition SET failures=0,untilMs=0 WHERE untilMs<=? AND failures>0').run(now)
  }

  private insert(source: string, item: Observation, now: number, sweep = now, links?: CommitLinks): boolean {
    const { text, at, entity, ...rest } = item
    const { id, revision } = materialize(item, source, now)
    const added = this.db.query(`INSERT INTO events(source,id,entity,at,seen,revision,body,details)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(source,id) DO NOTHING`)
      .run(source, id, entity, at, now, revision, text, JSON.stringify(rest)).changes
    if (links) {
      const parents = links.parents ? JSON.stringify(links.parents) : null
      const login = links.login ?? null
      this.db.query(`INSERT INTO commit_links(source,id,parents,login,checksum) VALUES(?,?,?,?,?)
        ON CONFLICT(source,id) DO UPDATE SET parents=excluded.parents,login=excluded.login,checksum=excluded.checksum
        WHERE commit_links.parents IS NULL AND excluded.parents IS NOT NULL`)
        .run(source, id, parents, login, hash(source, id, parents, login))
    }
    if (added) return true
    if (item.kind !== 'release' || !entity.startsWith('release:') || item.restoredAfter) return false
    // Some Release responses have only published_at. If A is observed again
    // after B, retain A's original timestamp and cite this transition separately.
    // Same-sweep duplicates and replays of the current text remain idempotent.
    const previous = this.latest(source, entity)
    if (!previous || previous.seen >= sweep || previous.at !== at ||
      revisionOf({ ...previous, restoredAfter: undefined }) === revision) return false
    return this.insert(source, { ...item, restoredAfter: previous.id }, now, sweep)
  }

  // A committed page includes its facts, representation validators and resume point.
  // Only the transaction for the last complete page can advance the success watermark.
  commit(sub: Subscription, page: CommitPage, now: number): number {
    const { id } = sub
    const { cursor } = page
    return this.db.transaction(() => {
      let inserted = 0
      for (const item of page.items) {
        const links = item.kind === 'commit' && item.sha ? page.links?.get(item.sha) : undefined
        if (this.insert(id, item, now, cursor.start, links)) inserted++
      }
      for (const validator of [page.validator, page.firstValidator]) {
        if (!validator) continue
        this.db.query(`INSERT INTO pages(source,cacheKey,validator,used) VALUES(?,?,?,?)
          ON CONFLICT(source,cacheKey) DO UPDATE SET validator=excluded.validator,used=excluded.used`).run(
          id, validator.key, JSON.stringify(validator.value), now)
      }
      if (page.listed?.length) {
        this.db.query(`INSERT INTO listed(source,entity,cycle)
          SELECT ?,value,? FROM json_each(?) WHERE true
          ON CONFLICT(source,entity) DO UPDATE SET cycle=excluded.cycle WHERE cycle<>excluded.cycle`)
          .run(id, cursor.cycle, JSON.stringify(page.listed))
      }
      if (page.finishListing) {
        // Absence from a complete listing is a local observation, not proof of deletion.
        // A short page of disappearances must never drop the remaining observations.
        let after = ''
        for (;;) {
          const lost = this.db.query<{ entity: string }, [string, string, string]>(
            'SELECT entity FROM listed WHERE source=? AND cycle<>? AND entity>? ORDER BY entity LIMIT 100',
          ).all(id, cursor.cycle, after)
          if (!lost.length) break
          if (!cursor.gaps.includes('unlisted')) cursor.gaps.push('unlisted')
          for (const { entity } of lost) {
            const last = this.latest(id, entity)
            if (!last) continue
            if (this.insert(id, {
              kind: last.kind, repo: last.repo, repoId: last.repoId, entity: `absent:${entity}`,
              title: last.title, text: last.title, url: last.url, at: now, labels: ['unlisted'],
            }, now)) inserted++
          }
          after = lost[lost.length - 1]!.entity
        }
        this.db.query('DELETE FROM listed WHERE source=? AND cycle<>?').run(id, cursor.cycle)
      }
      const next = page.complete ? null : JSON.stringify(cursor)
      const advance = page.complete && !cursor.gaps.some(reason => reason !== 'unlisted')
      const changes = this.db.query(`UPDATE subscriptions SET
        repo=COALESCE(?,repo),repoId=COALESCE(?,repoId),checkpoint=?,generation=generation+1,
        gaps=?,head=COALESCE(?,head),lastSuccess=COALESCE(?,lastSuccess),frozen=CASE WHEN ? THEN 0 ELSE frozen END
        WHERE id=? AND generation=? AND active=1`).run(
        page.canonical?.repo ?? null, page.canonical?.repoId ?? null, next,
        JSON.stringify(page.complete ? cursor.gaps : ['partial', ...cursor.gaps]),
        advance ? cursor.ref : null, advance ? cursor.start : null, page.complete ? 1 : 0,
        id, sub.generation,
      ).changes
      if (changes !== 1) throw new SyncFailure('changed')
      if (page.complete) {
        this.db.query(`DELETE FROM pages WHERE source=? AND cacheKey IN
          (SELECT cacheKey FROM pages WHERE source=? ORDER BY used DESC LIMIT -1 OFFSET 1024)`).run(id, id)
      }
      return inserted
    }).immediate()
  }

  stop(sub: Subscription, gap: Gap, retryAt = 0) {
    const frozen = gap === 'revoked' || gap === 'missing'
    const reset = frozen || gap === 'drift' || gap === 'malformed'
    this.db.query(`UPDATE subscriptions SET gaps=?,frozen=CASE WHEN ? THEN 1 ELSE frozen END,
      checkpoint=CASE WHEN ? THEN NULL WHEN ? THEN json_set(checkpoint,'$.resumeExact',json('true'),'$.pollUntil',?) ELSE checkpoint END,
      generation=generation+1 WHERE id=? AND generation=? AND active=1`)
      .run(JSON.stringify([gap]), +frozen, +reset, +(retryAt > 0), Math.ceil(retryAt), sub.id, sub.generation)
  }

  latest(id: string, entity: string) {
    const row = this.db.query<EventRow, [string, string]>(
      'SELECT * FROM events WHERE source=? AND entity=? ORDER BY seq DESC LIMIT 1',
    ).get(id, entity)
    return row && decodeEvent(row, this.identity.host)
  }

  event(source: string, id: string): GitHubEvent | null {
    this.get(source, true)
    const row = this.db.query<EventRow, [string, string]>(
      'SELECT * FROM events WHERE source=? AND id=?',
    ).get(source, id)
    return row && decodeEvent(row, this.identity.host)
  }

  // A GitHub account may be linked or unlinked after a commit is published.
  // Keep every evidence revision, but display that immutable SHA only once.
  // Prefer a row with real parent metadata to a legacy observation.
  historyEvents(source: string, offset: number, limit: number) {
    this.get(source, true)
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100) invalid()
    return this.db.query<EventRow, [string, number, number]>(`
      SELECT e.* FROM events e
      WHERE e.source=? AND e.entity LIKE 'commit:%' AND e.seq=(
        SELECT c.seq FROM events c LEFT JOIN commit_links l ON l.source=c.source AND l.id=c.id
        WHERE c.source=e.source AND c.entity=e.entity
        ORDER BY l.parents IS NOT NULL DESC,c.seq DESC LIMIT 1
      ) ORDER BY e.at DESC,e.id LIMIT ? OFFSET ?`,
    ).all(source, limit, offset).map(row => decodeEvent(row, this.identity.host))
  }

  commitLinks(source: string, ids: string[]) {
    this.get(source, true)
    if (ids.length > 100) invalid()
    const links = new Map<string, CommitLinks>()
    type Row = { id: string; parents: string | null; login: string | null; checksum: string }
    const rows = this.db.query<Row, [string, string]>(`
      SELECT id,parents,login,checksum FROM commit_links WHERE source=? AND id IN (SELECT value FROM json_each(?))`,
    ).all(source, JSON.stringify(ids))
    for (const { id, parents, login, checksum } of rows) {
      if (hash(source, id, parents, login) !== checksum) unavailable()
      links.set(id, {
        parents: parents === null ? undefined : z.array(hex).max(64).parse(JSON.parse(parents)),
        login: login ?? undefined,
      })
    }
    return links
  }

  activity(source: string, limit: number): GitHubEvent[] {
    this.get(source, true)
    // Only statistics and stable keys are needed for this projection. Do not
    // materialize up to 10,000 bodies on the desktop detail path.
    const rows = this.db.query<Omit<EventRow, 'body'>, [string, number]>(`
      SELECT source,id,at,seen,revision,entity,details FROM events WHERE source=? ORDER BY at DESC,id LIMIT ?`,
    ).all(source, limit)
    return rows.map(({ source: subscriptionId, details, ...row }) => ({
      ...JSON.parse(details), ...row, subscriptionId, text: '',
    }))
  }

  events(source: string, options: {
    limit: number; offset?: number; query?: string; since?: number; kind?: string; repoId?: string; citableOnly?: boolean
    reviewOnly?: boolean
  }): GitHubEvent[] {
    this.get(source, true)
    const { query, limit, offset = 0, since = 0, kind, repoId } = options
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10_000 || offset < 0 || offset > 100_000 || (query && unsafe(query))) invalid()
    const version = options.reviewOnly && query && versionTag.test(query) ? query : ''
    const word = '*' + boundary + version.toLowerCase()
    const params = {
      source, since, limit, offset, kind: kind ?? '', repoId: repoId ?? '', query: query ?? '',
      citable: Number(!!options.citableOnly), review: Number(!!options.reviewOnly),
      version, mention: word + boundary + '*', sentence: word + '.' + boundary + '*',
      origin: 'https://' + this.identity.host + '/', releasePath: '/releases/tag/' + encodeURIComponent(version),
    }
    // Filter before both limits. A release tag is a locator for its own revision, never the quotation.
    // A body can mention the version anywhere, including immediately before a sentence-ending period.
    return this.db.query<EventRow, [typeof params]>(`
      SELECT * FROM events WHERE source=$source AND at>=$since AND ($citable=0 OR entity NOT LIKE 'absent:%')
        AND ($kind='' OR json_extract(details,'$.kind')=$kind) AND ($repoId='' OR json_extract(details,'$.repoId')=$repoId)
        AND ($review=0 OR json_extract(details,'$.kind') NOT IN ('repository','tag'))
        AND ($query='' OR (instr(lower(body),lower($query))>0 AND (
          $version='' OR (' ' || lower(body) || ' ') GLOB $mention OR (' ' || lower(body) || ' ') GLOB $sentence
        )) OR (
          $version<>'' AND json_extract(details,'$.kind')='release'
          AND json_extract(details,'$.url')=$origin || json_extract(details,'$.repo') || $releasePath
          AND (json_extract(details,'$.title')=$version OR instr(json_extract(details,'$.title'),$version || ' · ')=1)
        ))
      ORDER BY at DESC,id LIMIT $limit OFFSET $offset`)
      .all(params)
      .map(row => decodeEvent(row, this.identity.host))
  }
}
