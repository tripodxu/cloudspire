/**
 * Pure constant leaf extracted from `antigravityAcp.ts` (2,300+ lines) so
 * read-only routes like `sessionsReadRoutes.ts` can reference Antigravity IDs
 * without eagerly evaluating the full ACP runtime.
 */
export const ANTIGRAVITY_PROVIDER_ID = 'antigravity-acp'
export const ANTIGRAVITY_DEFAULT_MODEL = 'agent-default'
