import { z } from 'zod/v4'
import { satisfies } from '../../../../utils/semver.js'
import { bounded, classify, repoName, safePath, SyncFailure, unsafe, hash } from './domain.js'
import type { CommitLinks, Label, Observation, Target } from './types.js'
import type { Checkpoint } from './store.js'

// The shared comparator accepts loose versions. Label non-semver releases
// as unknown instead of inferring that the version is outside the range.
const { valid, validRange } = require('semver') as {
  valid(version: string): string | null
  validRange(range: string): string | null
}

const timestamp = z.string().transform(s => Date.parse(s)).pipe(z.int().nonnegative())
const sha = z.string().regex(/^[a-f0-9]{40,64}$/)
const name = z.string().min(1).max(512)
const node = z.string().min(1).max(200)
const body = z.string().nullish()
const counter = z.int().nonnegative()
const repository = z.object({
  node_id: node, full_name: z.string().refine(repoName), private: z.boolean(),
  description: body, updated_at: timestamp, pushed_at: timestamp.nullish(), archived: z.boolean(),
  fork: z.boolean(), stargazers_count: counter, forks_count: counter, open_issues_count: counter,
  topics: z.array(name).max(100).optional(), language: name.nullish(),
})
const release = z.object({
  node_id: node, tag_name: name, name: body, body, draft: z.boolean(), prerelease: z.boolean(),
  published_at: timestamp.nullable(), created_at: timestamp, updated_at: timestamp.optional(),
  target_commitish: z.string().optional(),
})
const issue = z.object({
  number: z.int().positive(), title: name, body, state: z.enum(['open', 'closed']), updated_at: timestamp,
  pull_request: z.object({ merged_at: timestamp.nullish() }).optional(), merged_at: timestamp.nullish(),
  labels: z.array(z.union([z.string(), z.object({ name })])).optional(),
  head: z.object({ sha }).optional(),
})
const commit = z.object({
  sha,
  parents: z.array(z.object({ sha })).max(64).optional(),
  author: z.object({ node_id: node, login: z.string().nullish() }).nullish(),
  commit: z.object({
    message: z.string(),
    author: z.object({ date: timestamp }).nullish(),
    committer: z.object({ date: timestamp }).nullish(),
  }),
})
const tag = z.object({ name, commit: z.object({ sha }) })
const file = z.object({
  filename: name, previous_filename: name.optional(), status: name, patch: body, additions: counter, deletions: counter,
})
const comparison = z.object({
  status: z.enum(['ahead', 'behind', 'diverged', 'identical']),
  total_commits: counter, commits: z.array(commit), files: z.array(file).optional(),
})

export function remote<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (!result.success) throw new SyncFailure('malformed')
  return result.data
}

export function firstSha(data: unknown): string {
  const rows = remote(z.array(commit).length(1), data)
  return rows[0]!.sha
}

export function encodePath(path: string) {
  return path.split('/').map(encodeURIComponent).join('/')
}

export function githubPage(host: string, target: Target, cursor: Pick<Checkpoint, 'gaps' | 'start' | 'page'>, token?: string) {
  const events: Observation[] = []
  const links = new Map<string, CommitLinks>()
  const listed: string[] = []
  const note = (gap: Checkpoint['gaps'][number]) => {
    if (!cursor.gaps.includes(gap)) cursor.gaps.push(gap)
  }
  const safe = (input: string) => !unsafe(input, token)
  const add = (item: Observation) => {
    if (!safe(item.title) || !safe(item.text) || !safe(item.url) || !safe(item.entity) || !safe(item.repoId) ||
      item.stats && !safe(JSON.stringify(item.stats))) {
      note('redacted')
      return
    }
    const title = bounded(item.title.trim() || item.repo, 256)
    const text = bounded(item.text.trim() ? item.text : item.title, 16_384)
    if (!text.trim()) return
    if (text.length < item.text.length) {
      note('truncated')
      item.labels = [...new Set<Label>([...item.labels, 'truncated'])]
    }
    events.push({ ...item, title, text })
  }

  function repo(data: unknown, isPrivate: boolean, prior?: string | null) {
    const r = remote(repository, data)
    if (r.private !== isPrivate || !safe(r.full_name) || !safe(r.node_id)) throw new SyncFailure('revoked')
    const labels: Label[] = []
    if (r.archived) labels.push('archived')
    if (r.fork) labels.push('fork')
    if (prior && prior !== r.full_name) labels.push('renamed')
    if (target.kind === 'project') labels.push('research')
    add({
      kind: 'repository', repo: r.full_name, repoId: r.node_id, entity: 'repository',
      title: r.full_name, text: r.description || r.full_name, url: `https://${host}/${r.full_name}`, at: r.updated_at,
      labels, stats: {
        stars: r.stargazers_count, forks: r.forks_count, issues: r.open_issues_count,
        pushed: r.pushed_at ?? null, topics: r.topics ?? [], language: r.language ?? null,
      },
    })
    return { repoId: r.node_id, repo: r.full_name }
  }

  function project(repo: string, repoId: string) {
    const root = `https://${host}/${repo}`
    function addCommit(c: z.infer<typeof commit>) {
      const at = c.commit.committer?.date ?? c.commit.author?.date
      if (at === undefined) throw new SyncFailure('malformed')
      const parents = c.parents?.map(p => p.sha)
      if (parents && (parents.includes(c.sha) || new Set(parents).size !== parents.length ||
        parents.some(parent => parent.length !== c.sha.length))) throw new SyncFailure('malformed')
      const name = c.author?.login
      // Keep the GitHub handle for the local graph only. Do not fall back
      // to commit.author.email or the free-form identity from a git object.
      const login = name && /^[\w-]{1,100}(?:\[bot\])?$/.test(name) && safe(name) ? name : undefined
      if (parents || login) links.set(c.sha, { parents, login })
      const message = c.commit.message
      add({
        repo, repoId, kind: 'commit', entity: `commit:${c.sha}`, at, sha: c.sha,
        url: `${root}/commit/${c.sha}`, title: message.split('\n', 1)[0] || c.sha, text: message || c.sha,
        labels: classify(message), ...(c.author ? { author: hash(host, c.author.node_id) } : {}),
      })
    }
    function addFiles(files: z.infer<typeof file>[], head: string, base: string | undefined, at: number) {
      if (files.length >= 300) note('truncated')
      for (const change of files) {
        const path = change.filename
        if (!safePath(path) || !safe(path)) {
          note('redacted')
          continue
        }
        if (target.kind === 'file' && path !== target.detail && change.previous_filename !== target.detail) continue
        if (target.kind === 'directory' && !path.startsWith(target.detail + '/') && !change.previous_filename?.startsWith(target.detail + '/')) continue
        const labels: Label[] = []
        if (change.status === 'renamed' || change.status === 'removed' || change.status === 'added') labels.push(change.status)
        else labels.push('modified')
        const patch = change.patch
        if (!patch || patch.split('\n').filter(line => /^[+-]/.test(line)).length < change.additions + change.deletions) {
          // Missing patch can also mean a binary or oversized response. Never infer equality.
          labels.push('truncated')
          note('truncated')
        }
        const url = change.status === 'removed' || !base
          ? `${root}/commit/${head}`
          : `${root}/blob/${head}/${encodePath(path)}`
        add({
          repo, repoId, kind: 'file', entity: `patch:${head}:${path}`, at, sha: head, base, path,
          url, title: path, text: patch || path, labels: classify(patch ?? '', labels, path),
        })
      }
    }
    return {
      release(data: unknown) {
        const r = remote(release, data)
        if (r.draft || target.kind === 'release' && target.detail && r.tag_name !== target.detail) return
        if (!safePath(r.tag_name) || !safe(r.node_id)) {
          note('redacted')
          return
        }
        const entity = `release:${r.node_id}`
        listed.push(entity)
        const title = r.name || r.tag_name
        const labels: Label[] = r.prerelease ? ['prerelease'] : []
        if (target.kind === 'dependency') {
          const detail = target.detail!
          const range = detail.slice(1).includes('@') ? detail.slice(detail.lastIndexOf('@') + 1) : null
          labels.push('dependency')
          const version = valid(r.tag_name)
          labels.push(!version || !range || !validRange(range) ? 'unknown' : satisfies(version, range) ? 'matches' : 'outside')
        }
        add({
          repo, repoId, entity, kind: 'release', title: r.tag_name === title ? title : `${r.tag_name} · ${title}`,
          text: r.body || title, at: r.updated_at ?? r.published_at ?? r.created_at,
          url: `${root}/releases/tag/${encodeURIComponent(r.tag_name)}`,
          labels: classify(`${title}\n${r.body || ''}`, labels),
          ...(sha.safeParse(r.target_commitish).success ? { sha: r.target_commitish } : {}),
        })
      },
      tag(data: unknown, previous: (entity: string) => Observation | null) {
        const t = remote(tag, data)
        if (target.kind === 'release' && target.detail && target.detail !== t.name) return
        if (!safePath(t.name) || !safe(t.name)) {
          note('redacted')
          return
        }
        const entity = `tag:${t.name}`
        listed.push(entity)
        const prior = previous(entity)
        if (prior?.sha === t.commit.sha) return
        add({
          repo, repoId, entity, kind: 'tag', title: t.name, text: t.name,
          at: cursor.start, sha: t.commit.sha, base: prior?.sha,
          url: `${root}/commit/${t.commit.sha}`, labels: prior ? ['moved'] : [],
        })
      },
      issue(data: unknown) {
        const i = remote(issue, data)
        const pr = Boolean(i.pull_request || i.head || target.kind === 'pr')
        if (target.kind === 'issue' && pr || target.kind === 'pr' && !i.head ||
          ['issue', 'pr'].includes(target.kind) && i.number !== Number(target.detail)) throw new SyncFailure('malformed')
        const kind = pr ? 'pr' : 'issue'
        const status = i.merged_at || i.pull_request?.merged_at ? 'merged' : i.state
        const tags = (i.labels ?? []).map(label => typeof label === 'string' ? label : label.name)
        add({
          repo, repoId, kind, entity: `${kind}:${i.number}`, title: `#${i.number} ${i.title}`,
          at: i.updated_at, sha: i.head?.sha, text: i.body || i.title,
          url: `${root}/${pr ? 'pull' : 'issues'}/${i.number}`,
          labels: classify([i.title, i.body, ...tags].join('\n'), [status]),
        })
      },
      commit(data: unknown) { addCommit(remote(commit, data)) },
      single(data: unknown, ref: string) {
        const c = remote(commit.extend({ files: z.array(file) }), data)
        if (c.sha !== ref) throw new SyncFailure('drift')
        addCommit(c)
        addFiles(c.files, ref, undefined, c.commit.committer?.date ?? cursor.start)
      },
      compare(data: unknown, base: string, head: string, first: boolean, next: boolean) {
        const page = remote(comparison, data)
        if (page.status !== 'ahead') note('orphan')
        if (first) {
          if (!page.files) note('truncated')
          else addFiles(page.files, head, base, cursor.start)
          add({
            repo, repoId, kind: 'comparison', entity: `compare:${base}:${head}`,
            title: `${base.slice(0, 8)}…${head.slice(0, 8)}`, text: page.status,
            at: cursor.start, base, sha: head, url: `${root}/compare/${base}...${head}`,
            labels: page.status === 'ahead' ? ['modified'] : ['diverged'],
          })
        }
        if (next && page.commits.length !== 100 ||
          !next && (cursor.page - 1) * 100 + page.commits.length !== page.total_commits) throw new SyncFailure('partial')
        if (target.kind !== 'directory' && target.kind !== 'file') {
          for (const c of page.commits) addCommit(c)
        }
      },
      contents(data: unknown, ref: string) {
        const doc = remote(z.object({ path: name, type: z.literal('file'), content: z.string(), encoding: name, size: counter }), data)
        if (!safePath(doc.path) || !safe(doc.path) || target.kind === 'file' && doc.path !== target.detail) throw new SyncFailure('malformed')
        if (doc.encoding !== 'base64' || doc.size > 1024 * 1024) {
          note('truncated')
          return
        }
        const content = Buffer.from(doc.content, 'base64')
        if (content.length !== doc.size) throw new SyncFailure('partial')
        let text: string
        try {
          text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content)
        } catch {
          note('truncated')
          return
        }
        if (!text.trim() || text.includes('\0')) {
          note('truncated')
          return
        }
        add({
          repo, repoId, kind: 'file', entity: `file:${ref}:${doc.path}`, at: cursor.start,
          url: `${root}/blob/${ref}/${encodePath(doc.path)}`, title: doc.path, text, sha: ref, path: doc.path,
          labels: classify(text, target.kind === 'project' ? ['research'] : [], doc.path),
        })
      },
    }
  }
  return { repo, project, events, listed, note, links }
}
