#!/usr/bin/env bun
/**
 * `bun run check:agent-e2e` — the whole agent loop, with only the model faked.
 *
 *   desktop client protocol → real server → real CLI → loopback Anthropic endpoint
 *
 * The mock-CLI lane (`check:agent-flow`) proves the server's protocol; the live lane
 * proves a real model, but needs credentials and money. This lane sits between them:
 * the real CLI runs its real agent loop, real tools touch a real (throwaway) disk,
 * and the model is a script. No credentials, no network, deterministic — so it can
 * gate every pull request.
 *
 * Usage: bun --no-env-file scripts/quality-gate/mock-llm/index.ts [--only <id>[,<id>]] [--list]
 * For extracted Windows builds, use --compiled-sidecar <exe> with the supported --only scenarios.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { executeAgentFlowAgainstProvider, LIVE_SCENARIO_RUNNERS } from '../agent-flow/live'
import { startMockLlmServer } from './server'
import { searchTransportBunOptions } from './searchTransportOptions'
import { runLeanNotificationProvenanceScenario, runLeanProfileScenario } from './leanProfile'
import { runAgentModelRoutingScenario } from './agentModelRouting'
import { runAgentProviderRoutingScenario } from './agentProviderRouting'
import { runTeamReviewScenario } from './teamReview'
import { runTeamRuntimeControlsScenario } from './teamRuntimeControls'
import { runProviderMediaScenario } from './providerMedia'
import { runComputerUseRefreshScenario } from './computerUseRefresh'
import { runBrowserUseRefreshScenario } from './browserUseRefresh'
import { runComputerUseAgentDesktopScenario } from './computerUseAgentDesktop'
import { runConnectorProxyScenario } from './connectorProxy'
import { runResearchContextScenario } from './researchContext'
import { runContextUsageScenario } from './contextUsage'
import { runOutputTokensRecoveryScenario } from './outputTokensRecovery'
import { runStudyCutoffScenario } from './studyCutoff'
import { runStudyFeasibilityScenario } from './studyFeasibility'
import { runStudyScopeScenario } from './studyScope'
import { runStudyGridScenario } from './studyGrid'
import { runStudyMixedScenario } from './studyMixed'
import { runStudyLaunchScenario } from './studyLaunch'
import { runBackgroundNotificationScenario } from './backgroundNotifications'
import { runShellJobScenario } from './shellJobs'
import { runPlanModeModelSwitchScenario } from './planModeModelSwitch'
import { runPaperLibraryScenario } from './paperLibrary'
import { runGitHubScenario } from './github'
import { createMockOnlyRunners, describeRequests, MOCK_AGENT_SCENARIOS } from './scenarios'

const MOCK_MODEL = 'mock-model'
const STEP_TIMEOUT_MS = 60_000
const LEAN_SCENARIO = 'mock-lean-profile'
const MODEL_ROUTING_SCENARIO = 'mock-agent-model-routing'
const PROVIDER_ROUTING_SCENARIO = 'mock-agent-provider-routing'
const PROVIDER_MEDIA_SCENARIO = 'mock-provider-media'
const COMPUTER_USE_SCENARIO = 'mock-computer-use-hot-enable'
const BROWSER_USE_SCENARIO = 'mock-browser-use-hot-enable'
const AGENT_DESKTOP_SCENARIO = 'mock-computer-use-agent-desktop'
const CONNECTOR_PROXY_SCENARIO = 'mock-connector-proxy'
const TEAM_REVIEW_SCENARIO = 'mock-team-review'
const TEAM_RUNTIME_SCENARIO = 'mock-team-runtime-controls'
const RESEARCH_CONTEXT_SCENARIO = 'mock-research-context'
const CONTEXT_SUMMARY_SCENARIO = 'mock-context-summary'
const OUTPUT_TOKENS_SCENARIO = 'mock-output-tokens-recovery'
const STUDY_CUTOFF_SCENARIO = 'mock-study-cutoff'
const STUDY_FEASIBILITY_SCENARIO = 'mock-study-feasibility'
const STUDY_SCOPE_SCENARIO = 'mock-study-scope'
const STUDY_GRID_SCENARIO = 'mock-study-grid'
const STUDY_MIXED_SCENARIO = 'mock-study-mixed'
const STUDY_LAUNCH_SCENARIO = 'mock-study-launch'
const BACKGROUND_NOTIFICATIONS_SCENARIO = 'mock-background-notifications'
const SHELL_JOBS_SCENARIO = 'mock-shell-jobs'
const PLAN_MODE_MODEL_SWITCH_SCENARIO = 'mock-plan-mode-model-switch'
const PAPER_LIBRARY_SCENARIO = 'mock-paper-library'
const GITHUB_SCENARIO = 'mock-github-review'

function listArg(argv: string[], name: string) {
  const index = argv.indexOf(name)
  const value = argv[index + 1]
  if (index === -1 || !value || value.startsWith('--')) return []
  return value.split(',').map((entry) => entry.trim()).filter(Boolean)
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--list')) {
    console.log(`  ${PAPER_LIBRARY_SCENARIO.padEnd(32)} Dedicated paper chat, selected page and note approval through the desktop SDK`)
    console.log(`  ${GITHUB_SCENARIO.padEnd(32)} GitHub review with isolated CLI, offline release evidence and one-time approvals`)
    console.log(`  ${BACKGROUND_NOTIFICATIONS_SCENARIO.padEnd(32)} Settled background agents receive one internal-update instruction while preserving transcript and SDK facts`)
    console.log(`  ${SHELL_JOBS_SCENARIO.padEnd(32)} Local submission fixture and echo preserve identical receipts with guidance only for the job`)
    console.log(`  ${PLAN_MODE_MODEL_SWITCH_SCENARIO.padEnd(32)} ExitPlanMode switches models in-process on Keep planning and across providers on Approve`)
    console.log(`  ${OUTPUT_TOKENS_SCENARIO.padEnd(32)} Bounded output escalation, clean replay and continuation preserve native and explicit budgets`)
    console.log(`  ${STUDY_CUTOFF_SCENARIO.padEnd(32)} Reviewed literature evidence survives a reasoning-only limit while the CLI still fails`)
    console.log(`  ${STUDY_FEASIBILITY_SCENARIO.padEnd(32)} A premature plan is replaced by one receipt-bound calculation, review and tool-free answer`)
    console.log(`  ${STUDY_SCOPE_SCENARIO.padEnd(32)} Mixed station and level readings require an explicit selection and a qualified review`)
    console.log(`  ${STUDY_GRID_SCENARIO.padEnd(32)} Reject a late forecast, replay area weighting and retain a qualified conclusion`)
    console.log(`  ${STUDY_MIXED_SCENARIO.padEnd(32)} Isolate a wrong citation, join forecast originals and refresh only the corrected finding`)
    console.log(`  ${STUDY_LAUNCH_SCENARIO.padEnd(32)} Inspect the workspace, reject an untracked launch and retain the blocked review`)
    console.log(`  ${RESEARCH_CONTEXT_SCENARIO.padEnd(32)} Opt-in memory, reversible compaction, scoped history tool and immediate exit`)
    console.log(`  ${CONTEXT_SUMMARY_SCENARIO.padEnd(32)} Resumed Qwen/DeepSeek context summary, full details and fast repeat controls without model requests`)
    console.log(`  ${CONNECTOR_PROXY_SCENARIO.padEnd(32)} Proxied connector save, persisted plugin reload and real old/new CLI tool calls`)
    console.log(`  ${LEAN_SCENARIO.padEnd(32)} Lean CLI tools, recovery, project instructions and request comparison`)
    console.log(`  ${MODEL_ROUTING_SCENARIO.padEnd(32)} Flash inheritance, saved Claude presets and explicit Agent model selection`)
    console.log(`  ${PROVIDER_ROUTING_SCENARIO.padEnd(32)} Agent pinned to another saved provider, direct and proxied, with its effort`)
    console.log(`  ${PROVIDER_MEDIA_SCENARIO.padEnd(32)} DeepSeek request size, image upload, tool pairing and cached file reuse`)
    console.log(`  ${COMPUTER_USE_SCENARIO.padEnd(32)} Existing CLI refreshes authorized Computer Use tools at the next turn`)
    console.log(`  ${BROWSER_USE_SCENARIO.padEnd(32)} Existing CLI hot-toggles Browser Use tools/skill, runs snapshot/takeover, and keeps 0 tokens when off`)
    console.log(`  ${AGENT_DESKTOP_SCENARIO.padEnd(32)} Native desktop ref actions, errors, interruption and cursor cleanup through the real CLI`)
    console.log(`  ${TEAM_REVIEW_SCENARIO.padEnd(32)} Initial team and running-team additions wait for human review before workers start`)
    console.log(`  ${TEAM_RUNTIME_SCENARIO.padEnd(32)} Main Stop, paused runtime edits and explicit Resume Team survive a real application server restart`)
    for (const scenario of MOCK_AGENT_SCENARIOS) console.log(`  ${scenario.id.padEnd(32)} ${scenario.title}`)
    return
  }

  const only = listArg(argv, '--only')
  const flag = argv.indexOf('--compiled-sidecar')
  const binary = flag >= 0 ? argv[flag + 1] : undefined
  if (flag >= 0) {
    const packaged = [PAPER_LIBRARY_SCENARIO, STUDY_SCOPE_SCENARIO, STUDY_GRID_SCENARIO, STUDY_MIXED_SCENARIO, STUDY_LAUNCH_SCENARIO]
    if (!binary || binary.startsWith('--') || flag !== argv.lastIndexOf('--compiled-sidecar') ||
        !only.length || only.some(id => !packaged.includes(id))) {
      throw new Error('Pass one --compiled-sidecar path and select only supported replays with --only ' + packaged.join(','))
    }
  }
  const compiled = binary ? resolve(binary) : undefined
  const scenarios = only.length > 0
    ? MOCK_AGENT_SCENARIOS.filter((scenario) => only.includes(scenario.id))
    : MOCK_AGENT_SCENARIOS
  const runLean = only.length === 0 || only.includes(LEAN_SCENARIO)
  const runModelRouting = only.length === 0 || only.includes(MODEL_ROUTING_SCENARIO)
  const runProviderRouting = only.length === 0 || only.includes(PROVIDER_ROUTING_SCENARIO)
  const runProviderMedia = only.length === 0 || only.includes(PROVIDER_MEDIA_SCENARIO)
  const runComputerUse = only.length === 0 || only.includes(COMPUTER_USE_SCENARIO)
  const runBrowserUse = only.length === 0 || only.includes(BROWSER_USE_SCENARIO)
  const runAgentDesktop = only.length === 0 || only.includes(AGENT_DESKTOP_SCENARIO)
  const runConnectorProxy = only.length === 0 || only.includes(CONNECTOR_PROXY_SCENARIO)
  const runTeamReview = only.length === 0 || only.includes(TEAM_REVIEW_SCENARIO)
  const runTeamRuntime = only.length === 0 || only.includes(TEAM_RUNTIME_SCENARIO)
  const runResearchContext = only.length === 0 || only.includes(RESEARCH_CONTEXT_SCENARIO)
  const runContextSummary = only.length === 0 || only.includes(CONTEXT_SUMMARY_SCENARIO)
  const runOutputTokens = only.length === 0 || only.includes(OUTPUT_TOKENS_SCENARIO)
  const runStudyCutoff = only.length === 0 || only.includes(STUDY_CUTOFF_SCENARIO)
  const runStudyFeasibility = only.length === 0 || only.includes(STUDY_FEASIBILITY_SCENARIO)
  const runStudyScope = only.length === 0 || only.includes(STUDY_SCOPE_SCENARIO)
  const runStudyGrid = only.length === 0 || only.includes(STUDY_GRID_SCENARIO)
  const runStudyMixed = only.length === 0 || only.includes(STUDY_MIXED_SCENARIO)
  const runStudyLaunch = only.length === 0 || only.includes(STUDY_LAUNCH_SCENARIO)
  const runBackgroundNotifications = only.length === 0 || only.includes(BACKGROUND_NOTIFICATIONS_SCENARIO)
  const runShellJobs = only.length === 0 || only.includes(SHELL_JOBS_SCENARIO)
  const runPlanModeModelSwitch = only.length === 0 || only.includes(PLAN_MODE_MODEL_SWITCH_SCENARIO)
  const runPaperLibrary = only.length === 0 || only.includes(PAPER_LIBRARY_SCENARIO)
  const runGitHub = only.length === 0 || only.includes(GITHUB_SCENARIO)
  if (scenarios.length === 0 && !runResearchContext && !runPaperLibrary && !runGitHub && !runLean && !runModelRouting && !runProviderRouting && !runProviderMedia && !runComputerUse && !runBrowserUse && !runAgentDesktop && !runConnectorProxy && !runTeamReview && !runTeamRuntime && !runContextSummary && !runOutputTokens && !runStudyCutoff && !runStudyFeasibility && !runStudyScope && !runStudyGrid && !runStudyMixed && !runStudyLaunch && !runBackgroundNotifications && !runShellJobs && !runPlanModeModelSwitch) {
    throw new Error(`--only ${only.join(',')} matches no scenario. Use --list.`)
  }

  const rootDir = resolve(import.meta.dir, '../../..')
  const artifactDir = join(rootDir, 'artifacts', 'agent-e2e')
  mkdirSync(artifactDir, { recursive: true })
  if (runResearchContext) {
    await runResearchContextScenario(rootDir, join(artifactDir, 'research-context'))
    console.log(`[agent-e2e] PASS ${RESEARCH_CONTEXT_SCENARIO}`)
  }
  if (runPaperLibrary) {
    await runPaperLibraryScenario(rootDir, join(artifactDir, 'paper-library'), compiled)
    console.log(`[agent-e2e] PASS ${PAPER_LIBRARY_SCENARIO}`)
  }
  if (runGitHub) {
    await runGitHubScenario(rootDir, join(artifactDir, 'github-review'))
    console.log(`[agent-e2e] PASS ${GITHUB_SCENARIO}`)
  }
  if (runPlanModeModelSwitch) {
    await runPlanModeModelSwitchScenario(rootDir, join(artifactDir, 'plan-mode-model-switch'))
    console.log(`[agent-e2e] PASS ${PLAN_MODE_MODEL_SWITCH_SCENARIO}`)
  }
  if (runBackgroundNotifications) {
    await runBackgroundNotificationScenario(rootDir, join(artifactDir, 'background-notifications'))
    console.log(`[agent-e2e] PASS ${BACKGROUND_NOTIFICATIONS_SCENARIO}`)
  }
  if (runShellJobs) {
    await runShellJobScenario(rootDir, join(artifactDir, 'shell-jobs'))
    console.log(`[agent-e2e] PASS ${SHELL_JOBS_SCENARIO}`)
  }
  if (runOutputTokens) {
    await runOutputTokensRecoveryScenario(rootDir, join(artifactDir, 'output-tokens-recovery'))
    console.log(`[agent-e2e] PASS ${OUTPUT_TOKENS_SCENARIO}`)
  }
  if (runStudyCutoff) {
    await runStudyCutoffScenario(rootDir, join(artifactDir, 'study-cutoff'))
    console.log(`[agent-e2e] PASS ${STUDY_CUTOFF_SCENARIO}`)
  }
  if (runStudyFeasibility) {
    await runStudyFeasibilityScenario(rootDir, join(artifactDir, 'study-feasibility'))
    console.log(`[agent-e2e] PASS ${STUDY_FEASIBILITY_SCENARIO}`)
  }
  if (runStudyGrid) {
    await runStudyGridScenario(rootDir, join(artifactDir, 'study-grid'), compiled)
    console.log(`[agent-e2e] PASS ${STUDY_GRID_SCENARIO}`)
  }
  if (runStudyMixed) {
    await runStudyMixedScenario(rootDir, join(artifactDir, 'study-mixed'), compiled)
    console.log(`[agent-e2e] PASS ${STUDY_MIXED_SCENARIO}`)
  }
  if (runStudyLaunch) {
    await runStudyLaunchScenario(rootDir, join(artifactDir, 'study-launch'), compiled)
    console.log(`[agent-e2e] PASS ${STUDY_LAUNCH_SCENARIO}`)
  }
  if (runStudyScope) {
    await runStudyScopeScenario(rootDir, join(artifactDir, 'study-scope'), compiled)
    console.log(`[agent-e2e] PASS ${STUDY_SCOPE_SCENARIO}`)
  }
  if (runContextSummary) {
    await runContextUsageScenario(rootDir, join(artifactDir, 'context-summary'))
    console.log(`[agent-e2e] PASS ${CONTEXT_SUMMARY_SCENARIO}`)
  }
  if (runTeamRuntime) {
    await runTeamRuntimeControlsScenario(rootDir, join(artifactDir, 'team-runtime-controls'))
    console.log(`[agent-e2e] PASS ${TEAM_RUNTIME_SCENARIO}`)
  }
  if (runConnectorProxy) {
    await runConnectorProxyScenario(rootDir, join(artifactDir, 'connector-proxy'))
    console.log(`[agent-e2e] PASS ${CONNECTOR_PROXY_SCENARIO}`)
  }
  if (runTeamReview) {
    await runTeamReviewScenario(rootDir, join(artifactDir, 'team-review'))
    console.log(`[agent-e2e] PASS ${TEAM_REVIEW_SCENARIO}`)
  }
  if (runAgentDesktop) {
    await runComputerUseAgentDesktopScenario(rootDir, join(artifactDir, 'computer-use-agent-desktop'))
    console.log(`[agent-e2e] PASS ${AGENT_DESKTOP_SCENARIO}`)
  }
  if (runComputerUse) {
    const status = await runComputerUseRefreshScenario(rootDir, join(artifactDir, 'computer-use-refresh'))
    console.log(
      `[agent-e2e] ${status === 'passed' ? 'PASS' : 'SKIP'} ${COMPUTER_USE_SCENARIO}${status === 'skipped' ? ' (platform has no Computer Use engine)' : ''}`,
    )
  }
  if (runBrowserUse) {
    await runBrowserUseRefreshScenario(rootDir, join(artifactDir, 'browser-use-refresh'))
    console.log(`[agent-e2e] PASS ${BROWSER_USE_SCENARIO}`)
  }
  if (runProviderMedia) {
    await runProviderMediaScenario(rootDir, join(artifactDir, 'provider-media'))
    console.log(`[agent-e2e] PASS ${PROVIDER_MEDIA_SCENARIO}`)
  }
  if (runModelRouting) {
    await runAgentModelRoutingScenario(rootDir, join(artifactDir, 'model-routing'))
    console.log(`[agent-e2e] PASS ${MODEL_ROUTING_SCENARIO}`)
  }
  if (runProviderRouting) {
    await runAgentProviderRoutingScenario(rootDir, join(artifactDir, 'provider-routing'))
    console.log(`[agent-e2e] PASS ${PROVIDER_ROUTING_SCENARIO}`)
  }
  if (runLean) {
    await runLeanProfileScenario(rootDir, artifactDir)
    await runLeanNotificationProvenanceScenario(rootDir, artifactDir)
    console.log(`[agent-e2e] PASS ${LEAN_SCENARIO}`)
  }
  if (scenarios.length === 0) return

  const upstream = startMockLlmServer()
  console.log('[agent-e2e] real server + real CLI + scripted model — no provider, no credentials, no network')
  console.log(`[agent-e2e] mock upstream: ${upstream.url}`)
  console.log(`[agent-e2e] scenarios: ${scenarios.length}`)

  let results
  try {
    results = await executeAgentFlowAgainstProvider({
      rootDir,
      artifactDir,
      label: 'agent-e2e',
      seedProviders: false,
      stepTimeoutMs: STEP_TIMEOUT_MS,
      scenarios,
      envOverrides: {
        BUN_OPTIONS: searchTransportBunOptions(join(rootDir, 'scripts/quality-gate/mock-llm/searchTransport.ts')),
        MOCK_SEARCH_ORIGIN: upstream.url,
      },
      runners: { ...LIVE_SCENARIO_RUNNERS, ...createMockOnlyRunners(upstream.requests, upstream.imageRequests, upstream.searchRequests) },
      // Registered through the same endpoint the desktop "add provider" form uses,
      // so the provider → CLI env wiring is part of what this lane exercises.
      async resolveTarget({ baseUrl }) {
        const response = await fetch(`${baseUrl}/api/providers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            presetId: 'custom',
            name: 'Mock LLM',
            apiKey: 'mock-api-key',
            baseUrl: upstream.url,
            apiFormat: 'anthropic',
            models: { main: MOCK_MODEL, haiku: MOCK_MODEL, sonnet: MOCK_MODEL, opus: MOCK_MODEL },
          }),
        })
        if (!response.ok) throw new Error(`registering the mock provider failed: ${response.status} ${await response.text()}`)
        const body = await response.json() as { provider?: { id?: string }; id?: string }
        const providerId = body.provider?.id ?? body.id
        if (!providerId) throw new Error(`provider create returned no id: ${JSON.stringify(body)}`)
        return {
          providerId,
          providerName: 'Mock LLM',
          modelId: MOCK_MODEL,
          host: upstream.url,
          source: 'scripts/quality-gate/mock-llm',
        }
      },
    })
  } finally {
    writeFileSync(join(artifactDir, 'upstream-requests.json'), `${JSON.stringify(describeRequests(upstream.requests), null, 2)}\n`)
    await upstream.stop()
  }

  for (const result of results) {
    const suffix = result.detail ? ` — ${result.detail}` : ''
    console.log(`[agent-e2e] ${result.status === 'passed' ? 'PASS' : 'FAIL'} ${result.id} (${result.durationMs}ms)${suffix}`)
  }
  writeFileSync(join(artifactDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`)

  const failed = results.filter((result) => result.status === 'failed')
  console.log(`[agent-e2e] summary: passed=${results.length - failed.length} failed=${failed.length} upstream_requests=${upstream.requests.length} artifacts=${artifactDir}`)
  if (failed.length > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exitCode = 1
})
