import { Database } from 'bun:sqlite'
import { closeSync, existsSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { emptyResources, reservedTicket } from '../../../../shared/researchResources.js'
import {
  storedTreeSchema, treeLimits, type ResearchTree, type TreeCommand, type TreeCreate, type TreeHeader,
} from '../../../../shared/researchTree.js'
import { getClaudeConfigHomeDir } from '../../../../utils/envUtils.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { LOCAL_INDEX_BUSY_TIMEOUT_MS, prepareManagedDatabasePath } from '../../localIndex/managedDatabasePath.js'
import { fingerprint } from './artifacts.js'
import type { Quote, RunView } from './contracts.js'
import { announceDirections, changed, editTree, finishTreeRun } from './treeNodes.js'

const filename = 'research-trees.sqlite'

// Keep space for work already accepted. A note, attachment, or tracking
// update must never take the last slot needed to finish a running job.
function documentBudget(tree: ResearchTree, starting?: Extract<TreeCommand, { action: 'explore' | 'resume' }>) {
  const active = new Set(tree.runs.filter(row => row.status === 'running').map(row => row.runId))
  if (starting?.action === 'resume') active.add(starting.runId)
  const next = starting?.action === 'explore' ? 1 : 0
  const running = active.size + next
  // Each direction has at most two sets of five steps, plus direction and correction.
  // Announced directions are stable nodes that will be reused at completion.
  const announced = active.size ? tree.nodes.filter(n => n.kind === 'direction' && n.route && n.runId && active.has(n.runId)).length : 0
  let slots = next + running * 4 * (1 + 5 + 1 + 5) - announced
  // Allow for encoded model fields, citation lists and exact-passage locators.
  // The initial write also needs the question and up to four user directions.
  let reservedKiB = running * 2048 - announced + (starting ? 64 : 0)
  for (const ticket of tree.resources.tickets) {
    if (!reservedTicket(ticket)) continue
    // One receipt, one settlement, and at most one repair across the two.
    // The receipt summary is persisted both on the ticket and in the tree.
    const outcome = ticket.receipt?.outcome
    slots += !outcome ? 3 : outcome === 'incomplete' || outcome === 'leakage' ? 1 : 2
    reservedKiB += ticket.receipt ? 6 : 38
  }
  if (tree.nodes.length + slots > treeLimits.nodes) throw new ApiError(507, 'Project full')
  return (16 * 1024 - reservedKiB) * 1024
}

// Project notes are opt-in and separate from temporary research sources, chat transcripts and billing receipts.
export function migrateTrees(db: Database) {
  db.transaction(() => {
    const version = db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version
    if (version === 2) return
    if (version > 2 || !version && db.query("SELECT 1 FROM sqlite_master WHERE type='table'").get()) {
      throw Error('Unsupported project database')
    }
    if (!version) {
      db.exec(`
        CREATE TABLE trees (
          owner TEXT NOT NULL, id TEXT NOT NULL, question TEXT NOT NULL, revision INTEGER NOT NULL,
          updatedAt INTEGER NOT NULL, document TEXT NOT NULL, PRIMARY KEY (owner,id)
        );
        CREATE INDEX by_project ON trees(owner,updatedAt);
        CREATE TABLE writes (owner TEXT, requestId TEXT, intent TEXT NOT NULL, treeId TEXT NOT NULL,
          PRIMARY KEY (owner,requestId));
      `)
    } else {
      // Preserve extensions when upgrading notebooks that predate resource tracking.
      const update = db.query('UPDATE trees SET document=? WHERE owner=? AND id=?')
      // A failed migration must not leave a cached cursor partway through the next retry.
      using rows = db.prepare<{ owner: string, id: string, document: string }, []>('SELECT owner,id,document FROM trees')
      for (const row of rows.iterate()) {
        const old = JSON.parse(row.document)
        if (old.version !== 1 || old.id !== row.id) changed()
        const next = storedTreeSchema.parse({ ...old, version: 2, resources: old.resources ?? emptyResources() })
        update.run(JSON.stringify(next), row.owner, row.id)
      }
    }
    db.exec('PRAGMA user_version=2')
  }).immediate()
}

export class ResearchTrees {
  private readonly db: Database

  constructor(home = getClaudeConfigHomeDir()) {
    const path = home === ':memory:' ? home : join(home, 'cloudspire', 'db', filename)
    if (home !== ':memory:') {
      prepareManagedDatabasePath({ databasePath: path, filename, scope: home })
      if (!existsSync(path)) closeSync(openSync(path, 'wx', 0o600))
    }
    this.db = new Database(path, { strict: true })
    try {
      this.db.exec('PRAGMA busy_timeout=' + LOCAL_INDEX_BUSY_TIMEOUT_MS + '; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON')
      migrateTrees(this.db)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  close() { this.db.close() }

  list(owner: string): TreeHeader[] {
    return this.db.query<TreeHeader, [string]>(
      'SELECT id,question,revision,updatedAt FROM trees WHERE owner=? ORDER BY updatedAt DESC,rowid DESC',
    ).all(owner)
  }

  get(owner: string, id: string) {
    const row = this.db.query<{ document: string }, [string, string]>(
      'SELECT document FROM trees WHERE owner=? AND id=?',
    ).get(owner, id)
    if (!row) throw ApiError.notFound('Unknown research project')
    const tree = storedTreeSchema.parse(JSON.parse(row.document))
    if (tree.id !== id) changed()
    return tree
  }

  private save(owner: string, tree: ResearchTree) {
    tree.updatedAt = Date.now()
    tree.revision++
    const budget = documentBudget(tree)
    const json = JSON.stringify(storedTreeSchema.parse(tree))
    if (Buffer.byteLength(json) > budget) throw new ApiError(507, 'Project full')
    if (tree.revision === 1) {
      this.db.query('INSERT INTO trees(owner,id,question,revision,updatedAt,document) VALUES(?,?,?,?,?,?)')
        .run(owner, tree.id, tree.question, tree.revision, tree.updatedAt, json)
    } else {
      const saved = this.db.query('UPDATE trees SET updatedAt=?,revision=?,document=? WHERE owner=? AND id=? AND revision=?')
        .run(tree.updatedAt, tree.revision, json, owner, tree.id, tree.revision - 1)
      if (saved.changes !== 1) changed()
    }
    return tree
  }

  private commit(owner: string, id: string | null, input: TreeCreate | TreeCommand, edit: () => ResearchTree) {
    let intent: string
    try { intent = fingerprint(id, input) } catch { throw ApiError.badRequest('Invalid project command') }
    return this.db.transaction(() => {
      const prior = this.db.query<{ intent: string, treeId: string }, [string, string]>(
        'SELECT intent,treeId FROM writes WHERE owner=? AND requestId=?',
      ).get(owner, input.requestId)
      if (prior) {
        if (prior.intent !== intent) changed()
        return this.get(owner, prior.treeId)
      }
      const tree = this.save(owner, edit())
      this.db.query('INSERT INTO writes VALUES(?,?,?,?)').run(owner, input.requestId, intent, tree.id)
      return tree
    }).immediate()
  }

  create(owner: string, input: TreeCreate) {
    return this.commit(owner, null, input, () => ({
      id: crypto.randomUUID(), question: input.question, updatedAt: Date.now(), revision: 0, version: 2,
      nodes: [{ id: crypto.randomUUID(), kind: 'question', text: input.question, status: 'pending', createdAt: Date.now(), evidence: [] }],
      runs: [], resources: emptyResources(),
    }))
  }

  change(owner: string, id: string, input: TreeCommand, run?: RunView | (() => RunView),
    context?: { sources?: Quote[], receiptOwner: string }) {
    return this.commit(owner, id, input, () => {
      const tree = this.get(owner, id)
      if (input.action === 'explore' || input.action === 'resume') {
        // Check before allocating a run receipt or consuming a resumable journal.
        const budget = documentBudget(tree, input)
        if (Buffer.byteLength(JSON.stringify(tree)) > budget) throw new ApiError(507, 'Project full')
      }
      editTree(tree, input, run, context?.sources)
      if (context && (input.action === 'explore' || input.action === 'resume')) {
        const row = input.action === 'resume' ? tree.runs.find(r => r.runId === input.runId) : tree.runs.at(-1)
        if (row?.status === 'running') row.receiptOwner = context.receiptOwner
      }
      return tree
    })
  }

  // A late completion updates its own branch against the latest project revision, retaining concurrent notes.
  finish(owner: string, id: string, view: RunView) {
    return this.db.transaction(() => {
      const tree = this.get(owner, id)
      const dirty = view.status === 'running' ? announceDirections(tree, view) : finishTreeRun(tree, view)
      return dirty ? this.save(owner, tree) : tree
    }).immediate()
  }
}
