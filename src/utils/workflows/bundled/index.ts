import { isGitHubIntelligenceAvailable, isGitHubSideChat } from '../../../tools/GitHubIntelligenceTool/gate.js'
import { isPaperSession } from '../../../tools/ResearchLibraryTool/gate.js'
import { parseWorkflowScript } from '../meta.js'
import type { WorkflowDefinition } from '../types.js'
import { DEEP_RESEARCH_SCRIPT } from './deepResearch.js'

const BUNDLED_SCRIPTS = [DEEP_RESEARCH_SCRIPT]

const cached = new Map<boolean, WorkflowDefinition[]>()

/**
 * Workflows that ship with the CLI.
 *
 * Their metadata is parsed from the same source the runtime executes, so a
 * bundled script whose `meta` drifts out of shape fails the parser here rather
 * than at run time.
 */
export function getBundledWorkflows(): WorkflowDefinition[] {
  if (isGitHubSideChat()) return []
  const papers = isPaperSession()
  const existing = cached.get(papers)
  if (existing) return existing
  const scripts = papers
    ? [...BUNDLED_SCRIPTS, require('../../../tools/ResearchLibraryTool/workflow.js').PAPER_REVIEW_SCRIPT]
    : BUNDLED_SCRIPTS
  const definitions: WorkflowDefinition[] = []
  for (const script of scripts) {
    const parsed = parseWorkflowScript(script)
    if ('error' in parsed) {
      throw new Error(`Bundled workflow failed to parse: ${parsed.error}`)
    }
    definitions.push({
      source: 'built-in',
      name: parsed.meta.name,
      description: parsed.meta.description,
      whenToUse: parsed.meta.whenToUse,
      phases: parsed.meta.phases,
      script,
    })
  }
  cached.set(papers, definitions)
  return definitions
}

// This workflow accepts only verified server results. A normal /<workflow>
// command would expose arbitrary args and require the generic Workflow tool.
export function getBundledGitHubReviewScript(): string | undefined {
  if (!isGitHubIntelligenceAvailable()) return
  return require('../../../tools/GitHubIntelligenceTool/workflow.js').GITHUB_REVIEW_SCRIPT
}

export function resetBundledWorkflowsForTesting(): void {
  cached.clear()
}
