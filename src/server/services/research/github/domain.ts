import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import { scanForSecrets } from '../../../../services/teamMemorySync/secretScanner.js'
import { githubTargetInputSchema } from '../../../../tools/GitHubIntelligenceTool/schema.js'
import { researchIdSchema } from '../../../../shared/research.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import type { Change, Gap, GitHubEvent, Label, Observation, Preferences, Target } from './types.js'

// Match a full release identifier. Search expressions and GLOB metacharacters are not release tags.
export const versionTag = /^v?\d+\.\d+\.\d+(?:-[a-z0-9-]+(?:\.[a-z0-9-]+)*)?(?:\+[a-z0-9-]+(?:\.[a-z0-9-]+)*)?$/i

export function hash(...parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export class SyncFailure extends Error {
  constructor(readonly gap: Gap, readonly retryAt = 0) { super(gap) }
}

export function invalid(): never {
  throw ApiError.badRequest('Invalid GitHub request')
}

export function unavailable(): never {
  throw ApiError.notFound('GitHub selection unavailable')
}

export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (!result.success) invalid()
  return result.data
}

// Reject the entire field. Replacing a token creates text which was never in the source.
export function unsafe(value: string, token?: string): boolean {
  return Boolean(token && value.includes(token)) || !value.isWellFormed() ||
    /(?:\b(?:bearer|basic)\s+[\w+./=-]+|\bgh[opusr]_[a-z0-9_]{6,}|github_pat_|https?:\/\/[^/\s]+@|[?&](?:access_token|token|signature|x-amz-signature|sig|key)=)/i.test(value) ||
    scanForSecrets(value).length > 0
}

export function bounded(text: string, max: number): string {
  if (text.length <= max) return text
  const prefix = text.slice(0, max)
  return prefix.isWellFormed() ? prefix : prefix.slice(0, -1)
}

export const cleanInput = z.string().trim().min(1).max(256)
  .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value) && !unsafe(value))
const owner = /^(?!-)[a-z\d-]{1,100}(?<!-)$/i
export function repoName(value: string): boolean {
  const [org, name, ...rest] = value.split('/')
  return !rest.length && !!org && owner.test(org) && !!name && /^[a-z\d._-]{1,100}$/i.test(name) && !/^\.{1,2}$/.test(name)
}

export function discovery(kind: Target['kind']) {
  return ['topic', 'keyword', 'organization', 'developer'].includes(kind)
}

export function safePath(value: string): boolean {
  return value.length <= 512 && !/[\\?#\p{Cc}\p{Cf}]/u.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..')
}

const keywordOperators = /[:?&"\\]/
const targetInput = githubTargetInputSchema.extend({
  value: cleanInput,
  detail: cleanInput.optional(),
}).refine(({ kind, value, detail }) => {
  if (discovery(kind)) {
    if (detail || value.length > 128) return false
    if (kind === 'keyword') return !keywordOperators.test(value)
    if (kind === 'topic') return /^[a-z0-9][a-z0-9-]{0,49}$/i.test(value)
    return owner.test(value)
  }
  if (!repoName(value)) return false
  if (kind === 'repository') return !detail
  if (!detail) return kind === 'release'
  if (kind === 'issue' || kind === 'pr') return /^[1-9]\d{0,9}$/.test(detail)
  if (kind === 'project') return /^[\p{L}\p{N}./_():+ -]{1,160}$/u.test(detail)
  if (kind === 'dependency') return /^@?[\w.-]+(?:\/[\w.-]+)?(?:@[\w.*+<>=~^ |.-]+)?$/.test(detail)
  return safePath(detail) && (kind === 'file' || kind === 'directory' || !/[\s~^:*[]|\.\.|@\{/.test(detail))
})

// Validate the complete command before normalizing its target. File paths
// and branch names keep their case even when the repository name changes.
function normalizeTarget({ kind, value, detail }: Target): Target {
  return { kind, value: value.toLowerCase(), ...(detail ? { detail } : {}) }
}

export const targetSchema = targetInput.transform(normalizeTarget)
export const changeSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('follow'), target: targetInput }),
  z.strictObject({ action: z.enum(['pause', 'resume', 'unfollow']), subscriptionId: researchIdSchema }),
]).transform((command): Change => command.action === 'follow'
  ? { action: command.action, target: normalizeTarget(command.target) }
  : command)

const hour = z.int().min(0).max(23)
export const preferenceSchema: z.ZodType<Preferences> = z.strictObject({
  auto: z.enum(['off', 'hourly', 'daily', 'weekly']),
  digest: z.enum(['daily', 'weekly']),
  notify: z.enum(['off', 'important', 'all']),
  zone: z.string().min(1).max(80).refine(zone => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone })
      return true
    } catch { return false }
  }),
  hour,
  quietStart: hour,
  quietEnd: hour,
})

export const initialPreferences: Preferences = {
  auto: 'off', digest: 'daily', notify: 'off', zone: 'UTC', hour: 9, quietStart: 22, quietEnd: 8,
}

export function revisionOf(event: Observation): string {
  const { kind, repoId, entity, title, text, at, labels, sha, base, path, stats, author } = event
  // A file pinned by commit and a comparison pinned at both ends have no
  // mutable upstream timestamp. Reading them later must not create a revision.
  const timestamp = kind === 'file' || kind === 'comparison' ? undefined : at
  const content = hash(kind, repoId, entity, title, text, timestamp, labels, sha, base, path, stats, author)
  return event.restoredAfter ? hash(content, event.restoredAfter) : content
}

export function materialize(input: Observation, subscriptionId: string, seen: number): GitHubEvent {
  const revision = revisionOf(input)
  return { ...input, revision, subscriptionId, seen, id: hash(input.repoId, input.entity, revision) }
}

export function classify(text: string, labels: Label[] = [], path = ''): Label[] {
  const set = new Set<Label>(labels)
  if (/breaking[ -]change|^[a-z]+(?:\([^)\n]*\))?!:|不兼容|破坏性变更/im.test(text)) set.add('breaking')
  if (/\bfeat(?:ure)?(?:s)?\b|新增|新功能/i.test(text)) set.add('feature')
  if (/\b(?:fix(?:ed|es)?|bug(?:fix)?)\b|修复/i.test(text)) set.add('fix')
  if (/\b(?:security|CVE-\d{4}-\d+|GHSA-\w+-)\b|安全修复/i.test(text)) set.add('security')
  if (/(^|\/)(?:changelog|changes|releases?|news)(?:[./_-]|$)/i.test(path)) set.add('changelog')
  if (/(^|\/)(?:api|openapi|swagger|schema|graphql)(?:[./_-]|$)|\.proto$/i.test(path) || /\bAPI\b/.test(text)) set.add('api')
  if (/(^|\/)(?:\.github|config|settings)(?:[./_-]|$)|\.(?:toml|ya?ml|ini|config\.\w+)$/i.test(path)) set.add('config')
  if (/(^|\/)(?:package(?:-lock)?\.json|.*\.lock|go\.mod|Cargo\.toml|requirements.*\.txt|pyproject\.toml)$/i.test(path)) set.add('dependency')
  if (!set.size) set.add('unknown')
  return [...set].sort()
}
