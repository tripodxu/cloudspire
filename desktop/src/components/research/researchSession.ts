import { basenameOf } from '@/lib/workspace/types'

// Keep the short session identifier in view even when a title begins with
// a long prompt. The select value and all API calls still use the full id.
export function researchSessionLabel(id: string, title?: string | null, workDir?: string | null) {
  return [workDir && basenameOf(workDir), id.slice(0, 8), title?.trim()].filter(Boolean).join(' · ')
}
