import { z } from 'zod/v4'
import { evidenceRefSchema, researchIdSchema } from '../../shared/research.js'

export const githubEvidenceRefSchema = evidenceRefSchema.safeExtend({ kind: z.literal('github') })
const query = z.string().trim().min(1).max(512)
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
])

export type GitHubToolInput = z.infer<typeof githubToolInputSchema>
