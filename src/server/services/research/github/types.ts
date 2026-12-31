import type { EvidenceRef } from '../../../../shared/research.js'

export type TargetKind =
  | 'repository' | 'organization' | 'developer' | 'topic' | 'keyword' | 'release' | 'issue'
  | 'pr' | 'branch' | 'file' | 'directory' | 'dependency' | 'project'

export type Target = { kind: TargetKind; value: string; detail?: string }
export type EventKind = 'repository' | 'release' | 'tag' | 'issue' | 'pr' | 'commit' | 'file' | 'comparison'
export type Label =
  | 'feature' | 'breaking' | 'fix' | 'security' | 'api' | 'config' | 'changelog'
  | 'dependency' | 'archived' | 'fork' | 'prerelease' | 'merged' | 'closed' | 'open'
  | 'renamed' | 'removed' | 'added' | 'modified' | 'diverged' | 'moved' | 'unlisted'
  | 'truncated' | 'binary' | 'research' | 'matches' | 'outside' | 'unknown'
export type Gap =
  | 'budget' | 'rate' | 'poll' | 'network' | 'revoked' | 'missing' | 'malformed' | 'partial' | 'drift'
  | 'deadline' | 'truncated' | 'history' | 'redacted' | 'orphan' | 'unlisted' | 'limit' | 'changed'
export type Stats = { stars: number; forks: number; issues: number; pushed: number | null; topics: string[]; language: string | null }
export type Observation = {
  kind: EventKind
  repo: string
  repoId: string
  entity: string
  title: string
  // Exact, bounded text from one remote field. Never a generated summary.
  text: string
  url: string
  at: number
  labels: Label[]
  sha?: string
  base?: string
  author?: string
  path?: string
  stats?: Stats
  // Prior observation when the same release text reappears without a new publication time.
  restoredAfter?: string
}
export type GitHubEvent = Observation & {
  id: string
  subscriptionId: string
  revision: string
  seen: number
}
export type EventSummary = Omit<GitHubEvent, 'text' | 'author' | 'entity'> & {
  quote: string
  ref: EvidenceRef
  fileFormat?: 'file' | 'patch'
}
export type Subscription = {
  id: string
  target: Target
  active: boolean
  frozen: boolean
  repo: string | null
  repoId: string | null
  head: string | null
  lastAttempt: number | null
  lastSuccess: number | null
  gaps: Gap[]
  generation: number
}
export type SubscriptionList = {
  subscriptions: (Subscription & { nextAt?: number })[]
  retryAt?: number
}
export type AccessMode = 'offline' | 'public' | 'private'
export type NetworkUsage = { requests: number; bytes: number; unchanged: number }
export type ConnectionState = {
  network?: NetworkUsage
  epoch: string
  mode: AccessMode
  host: string
  login?: string
  preferences: Preferences
  agent?: string
}
export type ControlState = {
  version: 1
  sessionId: string
  revision: string
  selection: import('../../../../shared/research.js').ResearchSelection
  available: ['github']
  access?: ConnectionState
}
export type ReviewLimits = Required<import('../../../../shared/research.js').ResearchLimits>
export type ModelEstimate = { inputBytes: number; maxOutput: number }
export type ReviewMeter = {
  sessionId: string
  calls: number
  tokens: number
  context: number
  denied: boolean
  limits: ReviewLimits
}
export type AgentInfo = {
  sessionId: string
  workDir: string
  runtimeProviderId?: string | null
  runtimeModelId?: string
}
export type Feed = { events: EventSummary[]; incomplete: boolean; more: boolean }
// Missing parents indicate a legacy/incomplete observation, while [] is
// GitHub's explicit root commit. Do not infer ancestry from dates or order.
export type CommitLinks = { parents?: string[]; login?: string }
export type HistoryCommit = CommitLinks & {
  sha: string
  repo: string
  at: number
  title: string
  message: string
  truncated: boolean
}
export type CommitHistory = { commits: HistoryCommit[]; more: boolean; incomplete: boolean; head?: string }
export type Detail = { subscription: Subscription; trend: Trend; briefs: Digest[]; nextAt: number }
export type Comparison = {
  left: EventSummary
  right: EventSummary
  truncated: boolean
  lines: { kind: 'added' | 'removed' | 'same'; text: string }[]
}
export type Ranked = { results: Recommendation[]; incomplete: boolean; sampled: number }
export type Change = { action: 'follow'; target: Target } |
  { action: 'pause' | 'resume' | 'unfollow'; subscriptionId: string }
export type Preferences = {
  auto: 'off' | 'hourly' | 'daily' | 'weekly'
  digest: 'daily' | 'weekly'
  notify: 'off' | 'important' | 'all'
  zone: string
  hour: number
  quietStart: number
  quietEnd: number
}
export type Digest = {
  id: string
  subscriptionId: string
  period: string
  created: number
  count: number
  important: number
  delivery: 'silent' | 'pending' | 'unconfirmed' | 'accepted'
  incomplete: boolean
  ids: string[]
}
export type Counters = { requests: number; bytes: number; unchanged: number; received: number; inserted: number }
export type SyncReport = Counters & {
  subscriptionId: string
  complete: boolean
  gaps: Gap[]
  nextAt: number
  durationMs: number
}
export type Job = {
  id: string
  status: 'running' | 'done' | 'cancelled' | 'failed'
  reports: SyncReport[]
  total: number
}
export type Trend = {
  stats: Stats | null
  baseline: number | null
  stars: number | null
  forks: number | null
  commits: number
  contributors: number
  closed: number
  releases: number
  previous: { commits: number; contributors: number; closed: number; releases: number }
  incomplete: boolean
}
export type Recommendation = {
  repo: string
  score: number
  evidence: EventSummary
  reasons: Partial<Record<'topic' | 'keyword' | 'subscription' | 'paper' | 'linked' | 'maintenance' | 'recent' | 'archived', number>>
}
