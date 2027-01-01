import { z } from 'zod/v4'
import { evidenceRefSchema, researchIdSchema } from '../../shared/research.js'

export const githubEvidenceRefSchema = evidenceRefSchema.safeExtend({ kind: z.literal('github') })
const query = z.string().trim().min(1).max(512)
const commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const relative = z.string().min(1).max(256)
  .regex(/^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^\\?#%\p{Cc}\p{Cf}/]+(?:\/[^\\?#%\p{Cc}\p{Cf}/]+)*$/u)
const page = {
  subscriptionId: researchIdSchema.optional(),
  query: query.optional(),
  limit: z.int().min(1).max(20).optional(),
}

export const githubTargetInputSchema = z.strictObject({
  kind: z.enum([
    'repository', 'organization', 'developer', 'topic', 'keyword', 'release',
    'issue', 'pr', 'branch', 'file', 'directory', 'dependency', 'project',
  ]),
  value: z.string().trim().min(1).max(256),
  detail: z.string().trim().min(1).max(256).optional(),
})

// The server also validates the target for the chosen scope and repository.
// Agent inputs cannot name the host, account, session, credentials or grant.
export const githubToolInputSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('events'), ...page }),
  z.strictObject({ action: z.literal('search'), ...page, query }),
  z.strictObject({ action: z.literal('follow'), target: githubTargetInputSchema }),
  z.strictObject({ action: z.literal('pause'), subscriptionId: researchIdSchema }),
  z.strictObject({ action: z.literal('resume'), subscriptionId: researchIdSchema }),
  z.strictObject({ action: z.literal('unfollow'), subscriptionId: researchIdSchema }),
  z.strictObject({ action: z.literal('sync'), subscriptionId: researchIdSchema }),
  z.strictObject({ action: z.literal('analyze'), ...page }),
  z.strictObject({ action: z.literal('resolve'), ref: githubEvidenceRefSchema }),
  z.strictObject({
    action: z.literal('trace'), subscriptionId: researchIdSchema, generation: z.int().nonnegative(),
    head: commit.optional().describe('Full head from list. Omit only if no head is recorded.'),
    online: z.boolean().optional().describe('Only with an explicit public read request and network access. Default is cached evidence only.'),
    path: relative.optional().describe('Exact repository path from candidates. Omit for discovery.'),
    offset: z.int().min(0).max(100_000).optional().describe('Continue candidate discovery with next from the same head.'),
    parameter: z.string().max(96).regex(/^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/).optional(),
    line: z.int().positive().max(1_048_576).optional().describe('One-based exact source line if known.'),
    paper: z.string().trim().min(1).max(256).optional().describe('DOI or arXiv identifier to locate in documentation.'),
    runRevision: commit.optional().describe('Full commit reported by the run, never inferred from a repository URL.'),
    previous: z.strictObject({ source: digest.optional(), readme: digest.optional() }).optional()
      .describe('Fingerprints from the same trace on an earlier head. Re-check each excerpt independently.'),
  }),
])

export type GitHubToolInput = z.infer<typeof githubToolInputSchema>
