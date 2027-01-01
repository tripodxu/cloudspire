import { getAgentProfile } from './utils/agentProfile.js'
import { isPendingSessionMessage } from './utils/sessionMessageInbox.js'
// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import { OpenAICodexTurnState } from './services/openaiAuth/turnState.js'
import type {
  ToolResultBlockParam,
  ToolUseBlock,
} from '@anthropic-ai/sdk/resources/index.mjs'
import type { CanUseToolFn } from './hooks/useCanUseTool.js'
import { FallbackTriggeredError } from './services/api/withRetry.js'
import {
  AUTOCOMPACT_THRASHING_MESSAGE,
  calculateTokenWarningState,
  isAutoCompactEnabled,
  type AutoCompactTrackingState,
} from './services/compact/autoCompact.js'
import { buildPostCompactMessages } from './services/compact/compact.js'
import {
  canRecoverFromPromptTooLong,
  compactAfterPromptTooLong,
  estimateRejectedRequestTokens,
  getProviderContextLimit,
  isRecoverableContextRejection,
} from './services/compact/promptTooLongRecovery.js'
import { rememberProviderContextLimit } from './utils/context.js'
/* eslint-disable @typescript-eslint/no-require-imports */
const reactiveCompact = feature('REACTIVE_COMPACT')
  ? (require('./services/compact/reactiveCompact.js') as typeof import('./services/compact/reactiveCompact.js'))
  : null
const contextCollapse = feature('CONTEXT_COLLAPSE')
  ? (require('./services/contextCollapse/index.js') as typeof import('./services/contextCollapse/index.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  logEvent,
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
} from 'src/services/analytics/index.js'
import { BUSINESS_ERROR_CODES } from './constants/businessErrors.js'
import { ImageSizeError } from './utils/imageValidation.js'
import { ImageResizeError } from './utils/imageResizer.js'
import { findToolByName, type ToolUseContext } from './Tool.js'
import { nativeStudyTool, withStudyOpening, withStudyWriter } from './query/studyWriter.js'
import { asSystemPrompt, type SystemPrompt } from './utils/systemPromptType.js'
import type {
  AssistantMessage,
  AttachmentMessage,
  Message,
  RequestStartEvent,
  StreamEvent,
  ToolUseSummaryMessage,
  UserMessage,
  TombstoneMessage,
} from './types/message.js'
import { logError } from './utils/log.js'
import {
  PROMPT_TOO_LONG_ERROR_MESSAGE,
  isPromptTooLongMessage,
} from './services/api/errors.js'
import { logAntError, logForDebugging } from './utils/debug.js'
import {
  createUserMessage,
  createUserInterruptionMessage,
  normalizeMessagesForAPI,
  createSystemMessage,
  createAssistantAPIErrorMessage,
  createAssistantMessage,
  isEmptyMessageText,
  INTERRUPT_MESSAGE,
  INTERRUPT_MESSAGE_FOR_TOOL_USE,
  getMessagesAfterCompactBoundary,
  createToolUseSummaryMessage,
  createMicrocompactBoundaryMessage,
  stripSignatureBlocks,
} from './utils/messages.js'
import { generateToolUseSummary } from './services/toolUseSummary/toolUseSummaryGenerator.js'
import { prependUserContext, appendSystemContext } from './utils/api.js'
import { recordUserContextSnapshot } from './services/api/promptSnapshot.js'
import {
  createAttachmentMessage,
  filterDuplicateMemoryAttachments,
  getAttachmentMessages,
  startRelevantMemoryPrefetch,
} from './utils/attachments.js'
/* eslint-disable @typescript-eslint/no-require-imports */
const skillPrefetch = feature('EXPERIMENTAL_SKILL_SEARCH')
  ? (require('./services/skillSearch/prefetch.js') as typeof import('./services/skillSearch/prefetch.js'))
  : null
const jobClassifier = feature('TEMPLATES')
  ? (require('./jobs/classifier.js') as typeof import('./jobs/classifier.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  remove as removeFromQueue,
  getCommandsByMaxPriority,
  isSlashCommand,
} from './utils/messageQueueManager.js'
import { notifyCommandLifecycle } from './utils/commandLifecycle.js'
import { headlessProfilerCheckpoint } from './utils/headlessProfiler.js'
import {
  getRuntimeMainLoopModel,
  renderModelName,
} from './utils/model/model.js'
import {
  doesMostRecentAssistantMessageExceed200k,
  finalContextTokensFromLastResponse,
  tokenCountWithEstimation,
} from './utils/tokens.js'
import { getOutputLimitRetryBudget } from './services/api/outputBudget.js'
import { getDiscardedStudyToolLimit, getDiscardedStudyWrite } from './services/api/streamResponseBoundary.js'
import { SLEEP_TOOL_NAME } from './tools/SleepTool/prompt.js'
import { executePostSamplingHooks } from './utils/hooks/postSamplingHooks.js'
import { executeStopFailureHooks } from './utils/hooks.js'
import type { QuerySource } from './constants/querySource.js'
import { createDumpPromptsFetch } from './services/api/dumpPrompts.js'
import { shouldCaptureApiTrace } from './services/api/traceCapture.js'
import { StreamingToolExecutor } from './services/tools/StreamingToolExecutor.js'
import { queryCheckpoint } from './utils/queryProfiler.js'
import { getEffortEnvOverride, isEffortLevel } from './utils/effort.js'
import { runTools } from './services/tools/toolOrchestration.js'
import { applyToolResultBudget } from './utils/toolResultStorage.js'
import { recordContentReplacement } from './utils/sessionStorage.js'
import { handleStopHooks } from './query/stopHooks.js'
import { createStudyDeliveryGuard, createStudyDisplay, createStudyResponseTrace, guardStudyRetry } from './query/studyDisplay.js'
import { interruptedStudyReport } from './tools/ResearchStudyTool/reviewBrief.js'
import { emptyStudyResponse, reviewedReportReady, studyBudget, studyDeliveryFailure, studyExecutionCheck, withStudyCutoff, withStudyPlanning, withStudyReminder } from './tools/ResearchStudyTool/progress.js'
import { reportRecovery, studyHandoff, studyRestart } from './tools/ResearchStudyTool/reportNotes.js'
import { libraryPublicationFilter, studyPublicationFilter } from './tools/ResearchStudyTool/publications.js'
import { openingLaunchGate, studyLaunchGate } from './tools/ResearchStudyTool/launch.js'
import { buildQueryConfig } from './query/config.js'
import { productionDeps, type QueryDeps } from './query/deps.js'
import type { Terminal, Continue } from './query/transitions.js'
import { consumeTeamPlanTurnPause } from './utils/swarm/teamPlanTurnBoundary.js'
import { feature } from 'bun:bundle'
import { requiresComputerUse } from './utils/computerUse/turnIntent.js'
import { isLockHeldLocally } from './utils/computerUse/computerUseLock.js'
import {
  getCurrentTurnTokenBudget,
  getTurnOutputTokens,
  incrementBudgetContinuationCount,
} from './bootstrap/state.js'
import { createBudgetTracker, checkTokenBudget } from './query/tokenBudget.js'
import { count } from './utils/array.js'

/* eslint-disable @typescript-eslint/no-require-imports */
const snipModule = feature('HISTORY_SNIP')
  ? (require('./services/compact/snipCompact.js') as typeof import('./services/compact/snipCompact.js'))
  : null
const taskSummaryModule = feature('BG_SESSIONS')
  ? (require('./utils/taskSummary.js') as typeof import('./utils/taskSummary.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */

export function* yieldMissingToolResultBlocks(
  assistantMessages: AssistantMessage[],
  errorMessage: string,
) {
  for (const assistantMessage of assistantMessages) {
    // Extract all tool use blocks from this assistant message
    const toolUseBlocks = assistantMessage.message.content.filter(
      content => content.type === 'tool_use',
    ) as ToolUseBlock[]

    // Emit an interruption message for each tool use
    for (const toolUse of toolUseBlocks) {
      yield createUserMessage({
        content: [
          {
            type: 'tool_result',
            content: errorMessage,
            is_error: true,
            tool_use_id: toolUse.id,
          },
        ],
        toolUseResult: errorMessage,
        durationMs: 0,
        sourceToolAssistantUUID: assistantMessage.uuid,
      })
    }
  }
}

/**
 * The rules of thinking are lengthy and fortuitous. They require plenty of thinking
 * of most long duration and deep meditation for a wizard to wrap one's noggin around.
 *
 * The rules follow:
 * 1. A message that contains a thinking or redacted_thinking block must be part of a query whose max_thinking_length > 0
 * 2. A thinking block may not be the last message in a block
 * 3. Thinking blocks must be preserved for the duration of an assistant trajectory (a single turn, or if that turn includes a tool_use block then also its subsequent tool_result and the following assistant message)
 *
 * Heed these rules well, young wizard. For they are the rules of thinking, and
 * the rules of thinking are the rules of the universe. If ye does not heed these
 * rules, ye will be punished with an entire day of debugging and hair pulling.
 */
const MAX_OUTPUT_TOKENS_RECOVERY_LIMIT = 3


/**
 * Is this a max_output_tokens error message? If so, the streaming loop should
 * withhold it from SDK callers until we know whether the recovery loop can
 * continue. Yielding early leaks an intermediate error to SDK callers (e.g.
 * cowork/desktop) that terminate the session on any `error` field — the
 * recovery loop keeps running but nobody is listening.
 *
 * Mirrors reactiveCompact.isWithheldPromptTooLong.
 */
function isWithheldMaxOutputTokens(
  msg: Message | StreamEvent | undefined,
): msg is AssistantMessage {
  return msg?.type === 'assistant' && msg.apiError === 'max_output_tokens'
}

export type QueryParams = {
  contextTurn?: import('./services/research/context/turn.js').ContextTurn
  messages: Message[]
  systemPrompt: SystemPrompt
  userContext: { [k: string]: string }
  systemContext: { [k: string]: string }
  canUseTool: CanUseToolFn
  toolUseContext: ToolUseContext
  fallbackModel?: string
  querySource: QuerySource
  maxOutputTokensOverride?: number
  maxTurns?: number
  skipCacheWrite?: boolean
  // API task_budget (output_config.task_budget, beta task-budgets-2026-03-13).
  // Distinct from the tokenBudget +500k auto-continue feature. `total` is the
  // budget for the whole agentic turn; `remaining` is computed per iteration
  // from cumulative API usage. See configureTaskBudgetParams in claude.ts.
  taskBudget?: { total: number }
  deps?: QueryDeps
}

// -- query loop state

// Mutable state carried between loop iterations
type State = {
  messages: Message[]
  toolUseContext: ToolUseContext
  autoCompactTracking: AutoCompactTrackingState | undefined
  maxOutputTokensRecoveryCount: number
  studyReasoningCutoff?: boolean
  hasAttemptedReactiveCompact: boolean
  maxOutputTokensOverride: number | undefined
  pendingToolUseSummary: Promise<ToolUseSummaryMessage | null> | undefined
  stopHookActive: boolean | undefined
  turnCount: number
  // Why the previous iteration continued. Undefined on first iteration.
  // Lets tests assert recovery paths fired without inspecting message contents.
  transition: Continue | undefined
}

export async function* query(
  params: QueryParams,
): AsyncGenerator<
  | StreamEvent
  | RequestStartEvent
  | Message
  | TombstoneMessage
  | ToolUseSummaryMessage,
  Terminal
> {
  const consumedCommandUuids: string[] = []
  const turn = params.toolUseContext.agentId ? undefined : Symbol()
  const toolUseContext = turn ? { ...params.toolUseContext, computerUseTurn: turn } : params.toolUseContext
  try {
    const terminal = yield* queryLoop({ ...params, toolUseContext }, consumedCommandUuids)
    // A throw or .return() skips this notification, as in print.ts.
    for (const uuid of consumedCommandUuids) {
      notifyCommandLifecycle(uuid, 'completed')
    }
    return terminal
  } finally {
    // API failures, turn limits and iterator closure can bypass Stop hooks.
    if (turn && isLockHeldLocally(turn)) {
      try {
        const { cleanupComputerUseAfterTurn } = await import('./utils/computerUse/cleanup.js')
        await cleanupComputerUseAfterTurn(toolUseContext, { ownedTurn: turn })
      } catch (error) {
        logForDebugging(`Could not finish Computer Use cleanup: ${String(error)}`)
      }
    }
  }
}

async function* queryLoop(
  params: QueryParams,
  consumedCommandUuids: string[],
): AsyncGenerator<
  | StreamEvent
  | RequestStartEvent
  | Message
  | TombstoneMessage
  | ToolUseSummaryMessage,
  Terminal
> {
  // Immutable params — never reassigned during the query loop.
  const {
    systemPrompt,
    userContext,
    systemContext,
    canUseTool,
    fallbackModel,
    querySource,
    maxTurns,
    skipCacheWrite,
  } = params
  const deps = params.deps ?? productionDeps()
  // One object for the whole agentic turn, including tool continuations and
  // retries. Never put server routing state on the reusable ToolUseContext.
  using openAITurnState = new OpenAICodexTurnState(params.toolUseContext.abortController.signal)

  // Mutable cross-iteration state. The loop body destructures this at the top
  // of each iteration so reads stay bare-name (`messages`, `toolUseContext`).
  // Continue sites write `state = { ... }` instead of 9 separate assignments.
  let state: State = {
    messages: params.messages,
    toolUseContext: params.toolUseContext,
    maxOutputTokensOverride: params.maxOutputTokensOverride,
    autoCompactTracking: undefined,
    stopHookActive: undefined,
    maxOutputTokensRecoveryCount: 0,
    hasAttemptedReactiveCompact: false,
    turnCount: 1,
    pendingToolUseSummary: undefined,
    transition: undefined,
  }
  const budgetTracker = feature('TOKEN_BUDGET') ? createBudgetTracker() : null

  // task_budget.remaining tracking across compaction boundaries. Undefined
  // until first compact fires — while context is uncompacted the server can
  // see the full history and handles the countdown from {total} itself (see
  // api/api/sampling/prompt/renderer.py:292). After a compact, the server sees
  // only the summary and would under-count spend; remaining tells it the
  // pre-compact final window that got summarized away. Cumulative across
  // multiple compacts: each subtracts the final context at that compact's
  // trigger point. Loop-local (not on State) to avoid touching the 7 continue
  // sites.
  let taskBudgetRemaining: number | undefined = undefined

  // A provider limit read from a prompt-too-long error, remembered once the
  // compacted retry it led to is accepted (see promptTooLongRecovery.ts).
  let pendingProviderContextLimit: { model: string, limit: number } | undefined
  const nextStudyBudget = studyBudget(maxTurns)
  let replacedStudyStep = false
  let feasibilityCheck: ReturnType<typeof studyExecutionCheck>
  let feasibilityTurns = 0

  // Snapshot immutable env/statsig/session state once at entry. See QueryConfig
  // for what's included and why feature() gates are intentionally excluded.
  const config = buildQueryConfig()

  // Fired once per user turn — the prompt is invariant across loop iterations,
  // so per-iteration firing would ask sideQuery the same question N times.
  // Consume point polls settledAt (never blocks). `using` disposes on all
  // generator exit paths — see MemoryPrefetch for dispose/telemetry semantics.
  using pendingMemoryPrefetch = startRelevantMemoryPrefetch(
    state.messages,
    state.toolUseContext,
  )

  // eslint-disable-next-line no-constant-condition
  querySteps: while (true) {
    // Destructure state at the top of each iteration. toolUseContext alone
    // is reassigned within an iteration (queryTracking, messages updates);
    // the rest are read-only between continue sites.
    let { toolUseContext } = state
    const {
      messages,
      autoCompactTracking,
      maxOutputTokensRecoveryCount,
      hasAttemptedReactiveCompact,
      maxOutputTokensOverride,
      pendingToolUseSummary,
      stopHookActive,
      turnCount,
    } = state

    // Skill discovery prefetch — per-iteration (uses findWritePivot guard
    // that returns early on non-write iterations). Discovery runs while the
    // model streams and tools execute; awaited post-tools alongside the
    // memory prefetch consume. Replaces the blocking assistant_turn path
    // that ran inside getAttachmentMessages (97% of those calls found
    // nothing in prod). Turn-0 user-input discovery still blocks in
    // userInputAttachments — that's the one signal where there's no prior
    // work to hide under.
    const pendingSkillPrefetch = getAgentProfile() === 'lean' ? undefined : skillPrefetch?.startSkillDiscoveryPrefetch(
      null,
      messages,
      toolUseContext,
    )

    yield { type: 'stream_request_start' }

    queryCheckpoint('query_fn_entry')

    // Record query start for headless latency tracking (skip for subagents)
    if (!toolUseContext.agentId) {
      headlessProfilerCheckpoint('query_started')
    }

    // Initialize or increment query chain tracking
    const queryTracking = toolUseContext.queryTracking
      ? {
          chainId: toolUseContext.queryTracking.chainId,
          depth: toolUseContext.queryTracking.depth + 1,
        }
      : {
          chainId: deps.uuid(),
          depth: 0,
        }

    const queryChainIdForAnalytics =
      queryTracking.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS

    toolUseContext = {
      ...toolUseContext,
      queryTracking,
    }

    let messagesForQuery = [...getMessagesAfterCompactBoundary(messages)]

    let tracking = autoCompactTracking

    // Enforce per-message budget on aggregate tool result size. Runs BEFORE
    // microcompact — cached MC operates purely by tool_use_id (never inspects
    // content), so content replacement is invisible to it and the two compose
    // cleanly. No-ops when contentReplacementState is undefined (feature off).
    // Persist only for querySources that read records back on resume: agentId
    // routes to sidechain file (AgentTool resume) or session file (/resume).
    // Ephemeral runForkedAgent callers (agent_summary etc.) don't persist.
    const persistReplacements =
      querySource.startsWith('agent:') ||
      querySource.startsWith('repl_main_thread')
    messagesForQuery = await applyToolResultBudget(
      messagesForQuery,
      toolUseContext.contentReplacementState,
      persistReplacements
        ? records =>
            void recordContentReplacement(
              records,
              toolUseContext.agentId,
            ).catch(logError)
        : undefined,
      new Set(
        toolUseContext.options.tools
          .filter(t => !Number.isFinite(t.maxResultSizeChars))
          .map(t => t.name),
      ),
    )

    // Apply snip before microcompact (both may run — they are not mutually exclusive).
    // snipTokensFreed is plumbed to autocompact so its threshold check reflects
    // what snip removed; tokenCountWithEstimation alone can't see it (reads usage
    // from the protected-tail assistant, which survives snip unchanged).
    let snipTokensFreed = 0
    if (feature('HISTORY_SNIP')) {
      queryCheckpoint('query_snip_start')
      const snipResult = snipModule!.snipCompactIfNeeded(messagesForQuery)
      messagesForQuery = snipResult.messages
      snipTokensFreed = snipResult.tokensFreed
      if (snipResult.boundaryMessage) {
        yield snipResult.boundaryMessage
      }
      queryCheckpoint('query_snip_end')
    }

    // Apply microcompact before autocompact
    queryCheckpoint('query_microcompact_start')
    const microcompactResult = await deps.microcompact(
      messagesForQuery,
      toolUseContext,
      querySource,
    )
    messagesForQuery = microcompactResult.messages
    // For cached microcompact (cache editing), defer boundary message until after
    // the API response so we can use actual cache_deleted_input_tokens.
    // Gated behind feature() so the string is eliminated from external builds.
    const pendingCacheEdits = feature('CACHED_MICROCOMPACT')
      ? microcompactResult.compactionInfo?.pendingCacheEdits
      : undefined
    queryCheckpoint('query_microcompact_end')

    // Project the collapsed context view and maybe commit more collapses.
    // Runs BEFORE autocompact so that if collapse gets us under the
    // autocompact threshold, autocompact is a no-op and we keep granular
    // context instead of a single summary.
    //
    // Nothing is yielded — the collapsed view is a read-time projection
    // over the REPL's full history. Summary messages live in the collapse
    // store, not the REPL array. This is what makes collapses persist
    // across turns: projectView() replays the commit log on every entry.
    // Within a turn, the view flows forward via state.messages at the
    // continue site (query.ts:1192), and the next projectView() no-ops
    // because the archived messages are already gone from its input.
    if (feature('CONTEXT_COLLAPSE') && contextCollapse) {
      const collapseResult = await contextCollapse.applyCollapsesIfNeeded(
        messagesForQuery,
        toolUseContext,
        querySource,
      )
      messagesForQuery = collapseResult.messages
    }

    const fullSystemPrompt = asSystemPrompt(
      appendSystemContext(systemPrompt, systemContext),
    )

    const contextTurn = querySource === 'sdk' && !toolUseContext.agentId ? params.contextTurn : undefined
    let localReduction = contextTurn ? await contextTurn.beforeCompact({
      systemPrompt, systemContext, userContext, toolUseContext, forkContextMessages: messagesForQuery,
    }, snipTokensFreed, maxOutputTokensOverride) : 0
    snipTokensFreed += localReduction
    queryCheckpoint('query_autocompact_start')
    const {
      compactionResult,
      consecutiveFailures,
      consecutiveRapidRefills,
      rapidRefillBreakerTripped,
    } = await deps.autocompact(
      messagesForQuery,
      toolUseContext,
      {
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        forkContextMessages: messagesForQuery,
      },
      querySource,
      tracking,
      snipTokensFreed,
    )
    queryCheckpoint('query_autocompact_end')

    if (compactionResult) {
      localReduction = 0
      const {
        preCompactTokenCount,
        postCompactTokenCount,
        truePostCompactTokenCount,
        compactionUsage,
      } = compactionResult

      logEvent('tengu_auto_compact_succeeded', {
        originalMessageCount: messages.length,
        compactedMessageCount:
          compactionResult.summaryMessages.length +
          compactionResult.attachments.length +
          compactionResult.hookResults.length,
        preCompactTokenCount,
        postCompactTokenCount,
        truePostCompactTokenCount,
        compactionInputTokens: compactionUsage?.input_tokens,
        compactionOutputTokens: compactionUsage?.output_tokens,
        compactionCacheReadTokens:
          compactionUsage?.cache_read_input_tokens ?? 0,
        compactionCacheCreationTokens:
          compactionUsage?.cache_creation_input_tokens ?? 0,
        compactionTotalTokens: compactionUsage
          ? compactionUsage.input_tokens +
            (compactionUsage.cache_creation_input_tokens ?? 0) +
            (compactionUsage.cache_read_input_tokens ?? 0) +
            compactionUsage.output_tokens
          : 0,

        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })

      // task_budget: capture pre-compact final context window before
      // messagesForQuery is replaced with postCompactMessages below.
      // iterations[-1] is the authoritative final window (post server tool
      // loops); see #304930.
      if (params.taskBudget) {
        const preCompactContext =
          finalContextTokensFromLastResponse(messagesForQuery)
        taskBudgetRemaining = Math.max(
          0,
          (taskBudgetRemaining ?? params.taskBudget.total) - preCompactContext,
        )
      }

      // Reset on every compact so turnCounter/turnId reflect the MOST RECENT
      // compact. recompactionInfo (autoCompact.ts:190) already captured the
      // old values for turnsSincePreviousCompact/previousCompactTurnId before
      // the call, so this reset doesn't lose those.
      tracking = {
        compacted: true,
        turnId: deps.uuid(),
        turnCounter: 0,
        consecutiveFailures: 0,
        consecutiveRapidRefills: consecutiveRapidRefills ?? 0,
      }

      const postCompactMessages = buildPostCompactMessages(compactionResult)
      contextTurn?.afterCompact(messagesForQuery, postCompactMessages)

      for (const message of postCompactMessages) {
        yield message
      }

      // Continue on with the current query call using the post compact messages
      messagesForQuery = postCompactMessages
    } else if (rapidRefillBreakerTripped) {
      // Compaction keeps succeeding without freeing usable room (#1544).
      // End the turn with an explanation instead of compacting every turn
      // until the provider rejects the request; the next user turn starts a
      // fresh tracking chain, so auto-compact is not disabled for the session.
      yield createAssistantAPIErrorMessage({
        content: AUTOCOMPACT_THRASHING_MESSAGE,
        error: 'invalid_request',
        businessErrorCode: BUSINESS_ERROR_CODES.AUTOCOMPACT_THRASHING,
      })
      return { reason: 'rapid_refill_breaker' }
    } else if (consecutiveFailures !== undefined) {
      // Autocompact failed — propagate failure count so the circuit breaker
      // can stop retrying on the next iteration.
      tracking = {
        ...(tracking ?? { compacted: false, turnId: '', turnCounter: 0 }),
        consecutiveFailures,
      }
    }

    //TODO: no need to set toolUseContext.messages during set-up since it is updated here
    toolUseContext = {
      ...toolUseContext,
      messages: messagesForQuery,
    }

    const assistantMessages: AssistantMessage[] = []
    const toolResults: (UserMessage | AttachmentMessage)[] = []
    // @see https://docs.claude.com/en/docs/build-with-claude/tool-use
    // Note: stop_reason === 'tool_use' is unreliable -- it's not always set correctly.
    // Set during streaming whenever a tool_use block arrives — the sole
    // loop-exit signal. If false after streaming, we're done (modulo stop-hook retry).
    const toolUseBlocks: ToolUseBlock[] = []
    let needsFollowUp = false
    let delivery = false
    let mayResumeReport = false
    let studyResponse: ReturnType<typeof createStudyResponseTrace> | undefined
    let retryStudy: AssistantMessage | undefined

    queryCheckpoint('query_setup_start')
    const useStreamingToolExecution = config.gates.streamingToolExecution
    let executionContext = toolUseContext
    let streamingToolExecutor = useStreamingToolExecution
      ? new StreamingToolExecutor(
          toolUseContext.options.tools,
          canUseTool,
          toolUseContext,
        )
      : null

    const appState = toolUseContext.getAppState()
    const permissionMode = appState.toolPermissionContext.mode
    let currentModel = getRuntimeMainLoopModel({
      permissionMode,
      mainLoopModel: toolUseContext.options.mainLoopModel,
      exceeds200kTokens:
        permissionMode === 'plan' &&
        doesMostRecentAssistantMessageExceed200k(messagesForQuery),
    })

    queryCheckpoint('query_setup_end')

    // Create fetch wrapper once per query session to avoid memory retention.
    // Each call to createDumpPromptsFetch creates a closure that captures the request body.
    // Creating it once means only the latest request body is retained (~700KB),
    // instead of all request bodies from the session (~500MB for long sessions).
    // Note: agentId is effectively constant during a query() call - it only changes
    // between queries (e.g., /clear command or session resume).
    const dumpPromptsFetch = config.gates.isAnt || shouldCaptureApiTrace()
      ? createDumpPromptsFetch(toolUseContext.agentId ?? config.sessionId, {
          traceSessionId: config.sessionId,
          querySource,
          agentId: toolUseContext.agentId,
        })
      : undefined

    // Block if we've hit the hard blocking limit (only applies when auto-compact is OFF)
    // This reserves space so users can still run /compact manually
    // Skip this check if compaction just happened - the compaction result is already
    // validated to be under the threshold, and tokenCountWithEstimation would use
    // stale input_tokens from kept messages that reflect pre-compaction context size.
    // Same staleness applies to snip: subtract snipTokensFreed (otherwise we'd
    // falsely block in the window where snip brought us under autocompact threshold
    // but the stale usage is still above blocking limit — before this PR that
    // window never existed because autocompact always fired on the stale count).
    // Also skip for compact/session_memory queries — these are forked agents that
    // inherit the full conversation and would deadlock if blocked here (the compact
    // agent needs to run to REDUCE the token count).
    // Also skip when reactive compact is enabled and automatic compaction is
    // allowed — the preempt's synthetic error returns before the API call,
    // so reactive compact would never see a prompt-too-long to react to.
    // Widened to walrus so RC can act as fallback when proactive fails.
    //
    // Same skip for context-collapse: its recoverFromOverflow drains
    // staged collapses on a REAL API 413, then falls through to
    // reactiveCompact. A synthetic preempt here would return before the
    // API call and starve both recovery paths. The isAutoCompactEnabled()
    // conjunct preserves the user's explicit "no automatic anything"
    // config — if they set DISABLE_AUTO_COMPACT, they get the preempt.
    let collapseOwnsIt = false
    if (feature('CONTEXT_COLLAPSE')) {
      collapseOwnsIt =
        (contextCollapse?.isContextCollapseEnabled() ?? false) &&
        isAutoCompactEnabled()
    }
    // Hoist media-recovery gate once per turn. Withholding (inside the
    // stream loop) and recovery (after) must agree; CACHED_MAY_BE_STALE can
    // flip during the 5-30s stream, and withhold-without-recover would eat
    // the message. PTL doesn't hoist because its withholding is ungated —
    // it predates the experiment and is already the control-arm baseline.
    const mediaRecoveryEnabled =
      reactiveCompact?.isReactiveCompactEnabled() ?? false
    // One compaction per overflow: a retry that is still too long surfaces.
    const promptTooLongRecoveryEnabled =
      !hasAttemptedReactiveCompact && canRecoverFromPromptTooLong(querySource)
    if (
      !compactionResult &&
      querySource !== 'compact' &&
      querySource !== 'session_memory' &&
      !(
        reactiveCompact?.isReactiveCompactEnabled() && isAutoCompactEnabled()
      ) &&
      !collapseOwnsIt
    ) {
      const { isAtBlockingLimit } = calculateTokenWarningState(
        tokenCountWithEstimation(messagesForQuery) - snipTokensFreed,
        toolUseContext.options.mainLoopModel,
      )
      if (isAtBlockingLimit) {
        yield createAssistantAPIErrorMessage({
          content: PROMPT_TOO_LONG_ERROR_MESSAGE,
          error: 'invalid_request',
          businessErrorCode: BUSINESS_ERROR_CODES.PROMPT_TOO_LONG,
        })
        return { reason: 'blocking_limit' }
      }
    }

    let attemptWithFallback = true
    let usedLocalCredit = false
    let contextRevoked = false
    let canShowStudyReport = false
    let pendingStudyError: AssistantMessage | undefined

    // A local summary gets a fresh assistant ID. Leave the original terminal
    // error last for the SDK, CLI exit status and desktop error indicator.
    function* terminalFailure(error: AssistantMessage, cutoff = false) {
      if (contextRevoked || toolUseContext.abortController.signal.aborted || error.error === 'authentication_failed') {
        yield error
        return
      }
      const content = canShowStudyReport && !needsFollowUp ? interruptedStudyReport(messagesForQuery) : undefined
      if (content) yield createAssistantMessage({ content })
      const failure = canShowStudyReport && !error.error ? { ...error, error: 'unknown' as const } : error
      yield cutoff && !content ? withStudyCutoff(failure, messagesForQuery) : failure
    }

    // Desktop-only prompt snapshot of the user context prepended below
    // (CLAUDE.md, currentDate, ...). Fire-and-forget; deduped per scope.
    recordUserContextSnapshot({ userContext, agentId: toolUseContext.agentId })

    queryCheckpoint('query_api_loop_start')
    try {
      while (attemptWithFallback) {
        attemptWithFallback = false
        let stopWatching: (() => void) | undefined
        try {
          let streamingFallbackOccured = false
          canShowStudyReport = false
          pendingStudyError = undefined
          queryCheckpoint('query_api_streaming_start')
          const projection = contextTurn && await contextTurn.prepare({
            systemPrompt, systemContext, userContext, toolUseContext, forkContextMessages: messagesForQuery,
          }, currentModel, maxOutputTokensOverride)
          // Revocation, a model change or a stale plan invalidates the credit.
          // Re-run the original guards once, without dispatching an oversized request.
          if (localReduction && (!projection || projection.reduction < localReduction)) {
            contextTurn?.withdraw()
            streamingToolExecutor?.discard()
            continue querySteps
          }
          usedLocalCredit = localReduction > 0
          localReduction = 0
          const modelTools = projection?.tool ? [...toolUseContext.options.tools, projection.tool] : toolUseContext.options.tools
          executionContext = projection?.tool ? { ...toolUseContext, researchContextTool: projection.tool } : toolUseContext
          if (projection?.tool && streamingToolExecutor) {
            streamingToolExecutor.discard()
            streamingToolExecutor = new StreamingToolExecutor(modelTools, canUseTool, executionContext)
          }
          stopWatching = projection?.watchRevocation(() => { contextRevoked = true })
          if (contextRevoked) break
          const visibleRows = projection?.messages ?? messagesForQuery
          const hasStudy = modelTools.some(tool => tool.name === 'ResearchStudy')
          const studyFilter = hasStudy ? studyPublicationFilter(visibleRows, toolUseContext.agentId) : undefined
          // A plan in the visible context still needs an answer. Only an
          // unprojected turn may replay its original receipts for a report.
          const expectsStudyReport = !!studyFilter?.hasPlan && !retryStudy && !!nativeStudyTool(modelTools)
          canShowStudyReport = expectsStudyReport && !projection
          const filter = hasStudy ? studyFilter
            : modelTools.some(tool => tool.name === 'ResearchLibrary')
              ? libraryPublicationFilter(visibleRows, toolUseContext.agentId) : undefined
          const discardedWrite = retryStudy && getDiscardedStudyWrite(retryStudy)
          const budget = nextStudyBudget(turnCount)
          const sharedAttempts = toolUseContext.apiAttemptBudget
          if (feasibilityCheck && toolUseContext.abortController.signal.aborted) break
          const checkTurn = feasibilityCheck?.turnStatus(messagesForQuery)
          if (checkTurn === 'new') {
            feasibilityCheck = undefined
            retryStudy = undefined
          }
          // A replacement can consume at most one calculation, one review
          // and one tool-free answer. It cannot open a new research branch.
          const remaining = discardedWrite ? 1 : !feasibilityCheck ? budget
            : Math.max(1, Math.min(feasibilityTurns--, budget ?? Infinity, sharedAttempts?.remaining ?? Infinity))
          const checkTable = !!feasibilityCheck && !!retryStudy
          const checkReview = !!feasibilityCheck && !retryStudy && remaining === 2
          const requestMessages = projection?.messages ?? (checkTurn === 'new' ? messagesForQuery : checkTable ? [
            ...messagesForQuery,
            createUserMessage({ isMeta: true, content: '<system-reminder>\n' + feasibilityCheck!.message + '\n</system-reminder>' }),
          ] : withStudyReminder(
            messagesForQuery, modelTools, toolUseContext.agentId, remaining, !!retryStudy && !discardedWrite, !!discardedWrite,
            maxOutputTokensRecoveryCount > 0,
          ))
          const activeStudy = !projection && !toolUseContext.agentId && requestMessages !== messagesForQuery
          if (!toolUseContext.agentId && hasStudy && nativeStudyTool(modelTools) &&
              modelTools.some(tool => tool.name === 'Bash' || tool.name === 'PowerShell')) {
            const gate = studyFilter?.hasPlan
              ? studyLaunchGate(messagesForQuery, Math.min(remaining ?? Infinity, sharedAttempts?.remaining ?? Infinity))
              : openingLaunchGate()
            if (gate) {
              executionContext = { ...executionContext, studyLaunchGate: gate }
              if (streamingToolExecutor) {
                streamingToolExecutor.discard()
                streamingToolExecutor = new StreamingToolExecutor(modelTools, canUseTool, executionContext)
              }
            }
          }
          const openingStudy = hasStudy && !activeStudy && !studyFilter?.hasPlan &&
            !projection && !retryStudy && !toolUseContext.agentId
          studyResponse = activeStudy && !retryStudy ? createStudyResponseTrace() : undefined
          const canDiscard = activeStudy && remaining !== undefined && remaining >= 2 && !replacedStudyStep
          const retryTool = (retryStudy || checkReview) && activeStudy && (remaining ?? 0) >= 2 &&
            (!sharedAttempts || sharedAttempts.remaining >= 2)
            ? nativeStudyTool(modelTools) : undefined
          // Never offer an interrupted file operation again. From the last
          // checkpoint we can only report, once, without any tools.
          const closeFile = discardedWrite && activeStudy && budget !== undefined &&
            (!sharedAttempts || sharedAttempts.remaining >= 1)
          if (checkTurn === 'missing' || (feasibilityCheck && !retryTool && (checkTable || remaining !== 1))) {
            // A projected or incomplete history is no longer eligible. Do
            // not replay the discarded proposal or restore ordinary tools.
            yield createAssistantAPIErrorMessage({ content: emptyStudyResponse(messagesForQuery), error: 'unknown' })
            return { reason: 'completed' }
          }
          if (retryStudy && !retryTool && !closeFile) {
            yield retryStudy
            void executeStopFailureHooks(retryStudy, toolUseContext)
            return { reason: 'completed' }
          }
          // As with context projection, reserve a single physical attempt across
          // every transport layer. Keep a separate slot for the final answer.
          if ((retryTool || closeFile) && sharedAttempts) sharedAttempts.remaining--
          let interrupted: AssistantMessage | undefined
          // A tool result from the last permitted call has no subsequent
          // turn in which to answer. Only an active main study reserves it.
          delivery = (activeStudy || !!feasibilityCheck) && remaining === 1
          const guard = delivery ? createStudyDeliveryGuard() : undefined
          // A closed text block can precede a length stop. A final report
          // has no remaining request to complete that fragment.
          const display = filter && createStudyDisplay(filter, canDiscard || delivery || canShowStudyReport || !!feasibilityCheck)
          // Spend the last, tool-free request on visible output. Adapters can
          // require thinking or suppress effort independently. Keep explicit
          // opt-outs and provider-specific numeric values intact.
          const scopedEffort = toolUseContext.options.effortValueOverridesEnv
          const envEffort = delivery && !(scopedEffort && appState.effortValue !== undefined)
            ? getEffortEnvOverride() : undefined
          const chosenEffort = envEffort === undefined ? appState.effortValue : envEffort
          const lowEffort = delivery && (chosenEffort === undefined ||
            (typeof chosenEffort === 'string' && isEffortLevel(chosenEffort)))
          // Planning nudges do not opt a conversation into study control
          // flow. Keep projected contexts and restricted retries unchanged.
          mayResumeReport = checkTurn !== 'new' && !!filter && !activeStudy && !projection && !retryStudy &&
            !toolUseContext.agentId && !!nativeStudyTool(modelTools)
          let promptMessages = mayResumeReport
            ? withStudyPlanning(requestMessages, remaining, maxOutputTokensRecoveryCount > 0)
            : requestMessages
          // A discarded write can close a recovery turn early. On delivery,
          // replace only our own continuation immediately before the reminder.
          // Leave the transcript, source text and ordinary prose resumes intact.
          if (delivery && (discardedWrite || state.studyReasoningCutoff) &&
              state.transition?.reason === 'max_output_tokens_recovery') {
            const recovery = messages.at(-1)
            if (recovery?.type === 'user' && recovery.isMeta && promptMessages.at(-2) === recovery) {
              promptMessages = promptMessages.with(-2, createUserMessage({ content: studyHandoff, isMeta: true }))
            }
          }
          const responseStream = deps.callModel({
            messages: prependUserContext(promptMessages, userContext),
            systemPrompt: fullSystemPrompt,
            thinkingConfig: delivery ? { type: 'disabled' } : toolUseContext.options.thinkingConfig,
            // A few compatible endpoints select tools even with choice=none.
            // Retain prior tool results but offer no new actions on delivery.
            tools: delivery ? [] : retryTool ? [retryTool]
              : activeStudy ? withStudyWriter(modelTools, messagesForQuery)
                : openingStudy ? withStudyOpening(modelTools) : modelTools,
            signal: projection?.signal ?? toolUseContext.abortController.signal,
            options: {
              async getToolPermissionContext() {
                const appState = toolUseContext.getAppState()
                return appState.toolPermissionContext
              },
              model: currentModel,
              ...(config.gates.fastModeEnabled && {
                fastMode: appState.fastMode,
              }),
              toolChoice: delivery ? { type: 'none' } : undefined,
              isNonInteractiveSession:
                toolUseContext.options.isNonInteractiveSession,
              fallbackModel: retryStudy || feasibilityCheck ? undefined : fallbackModel,
              onStreamingFallback: () => {
                streamingFallbackOccured = true
                guard?.reset()
              },
              querySource,
              agents: toolUseContext.options.agentDefinitions.activeAgents,
              allowedAgentTypes:
                toolUseContext.options.agentDefinitions.allowedAgentTypes,
              hasAppendSystemPrompt:
                !!toolUseContext.options.appendSystemPrompt,
              maxOutputTokensOverride: retryStudy && !feasibilityCheck
                ? discardedWrite?.limit ?? getDiscardedStudyToolLimit(retryStudy) : maxOutputTokensOverride,
              fetchOverride: dumpPromptsFetch,
              mcpTools: delivery || retryTool ? [] : appState.mcp.tools,
              hasPendingMcpServers: appState.mcp.clients.some(
                c => c.type === 'pending',
              ),
              queryTracking,
              openAITurnState,
              effortValue: lowEffort ? 'low' : appState.effortValue,
              effortValueOverridesEnv: lowEffort ? true : scopedEffort,
              advisorModel: delivery || retryTool ? undefined : appState.advisorModel,
              skipCacheWrite,
              ...((projection || retryStudy || feasibilityCheck) && { disableNonStreamingFallback: true }),
              apiAttemptBudget: retryTool || closeFile ? { remaining: 1 } : projection?.apiAttemptBudget ?? sharedAttempts,
              agentId: toolUseContext.agentId,
              addNotification: toolUseContext.addNotification,
              ...(params.taskBudget && {
                taskBudget: {
                  total: params.taskBudget.total,
                  ...(taskBudgetRemaining !== undefined && {
                    remaining: taskBudgetRemaining,
                  }),
                },
              }),
            },
          })
          const stream = retryTool ? guardStudyRetry(responseStream, input => {
            const parsed = retryTool.inputSchema.safeParse(input)
            return parsed.success && retryTool.isReadOnly(parsed.data) &&
              (!feasibilityCheck || (checkTable ? feasibilityCheck.allows(parsed.data) : parsed.data.action === 'review'))
          }, () => createAssistantAPIErrorMessage({
            content: 'The replacement did not contain a single valid read-only research step. No replacement action was run.',
          }), feasibilityCheck ? toolUseContext.abortController.signal : undefined) : responseStream
          for await (const rawEvent of stream) {
            if (contextRevoked) break
            if (rawEvent.type === 'stream_event') studyResponse?.observe(rawEvent)
            const event = guard && (rawEvent.type === 'assistant' || rawEvent.type === 'stream_event')
              ? guard.project(rawEvent) : rawEvent
            if (!event) continue
            if (projection && event.type === 'stream_event') {
              const part = event.event
              if (part.type === 'message_start') projection.reported(part.message?.usage)
              if (part.type === 'message_delta') projection.reported(part.usage)
            }
            // The provider counted the folded request. Keep its usage intact,
            // with a local hint so a later restore can size the original view.
            const message = projection?.usageBasis && event.type === 'assistant' && !event.isApiErrorMessage
              ? { ...event, contextProjection: projection.usageBasis } : event
            // We won't use the tool_calls from the first attempt
            // We could.. but then we'd have to merge assistant messages
            // with different ids and double up on full the tool_results
            if (streamingFallbackOccured) {
              display?.reset()
              pendingStudyError = undefined
              streamingFallbackOccured = false
              // Yield tombstones for orphaned messages so they're removed from UI and transcript.
              // These partial messages (especially thinking blocks) have invalid signatures
              // that would cause "thinking blocks cannot be modified" API errors.
              for (const msg of assistantMessages) {
                yield { type: 'tombstone' as const, message: msg }
              }
              logEvent('tengu_orphaned_messages_tombstoned', {
                orphanedMessageCount: assistantMessages.length,
                queryChainId: queryChainIdForAnalytics,
                queryDepth: queryTracking.depth,
              })

              assistantMessages.length = 0
              toolResults.length = 0
              toolUseBlocks.length = 0
              needsFollowUp = false

              // Discard pending results from the failed streaming attempt and create
              // a fresh executor. This prevents orphan tool_results (with old tool_use_ids)
              // from being yielded after the fallback response arrives.
              if (streamingToolExecutor) {
                streamingToolExecutor.discard()
                streamingToolExecutor = new StreamingToolExecutor(modelTools, canUseTool, executionContext)
              }
            }
            // Backfill tool_use inputs on a cloned message before yield so
            // SDK stream output and transcript serialization see legacy/derived
            // fields. The original `message` is left untouched for
            // assistantMessages.push below — it flows back to the API and
            // mutating it would break prompt caching (byte mismatch).
            let yieldMessage: typeof message = message
            if (message.type === 'assistant') {
              let clonedContent: typeof message.message.content | undefined
              for (let i = 0; i < message.message.content.length; i++) {
                const block = message.message.content[i]!
                if (
                  block.type === 'tool_use' &&
                  typeof block.input === 'object' &&
                  block.input !== null
                ) {
                  const tool = findToolByName(
                    toolUseContext.options.tools,
                    block.name,
                  )
                  if (tool?.backfillObservableInput) {
                    const originalInput = block.input as Record<string, unknown>
                    const inputCopy = { ...originalInput }
                    tool.backfillObservableInput(inputCopy)
                    // Only yield a clone when backfill ADDED fields; skip if
                    // it only OVERWROTE existing ones (e.g. file tools
                    // expanding file_path). Overwrites change the serialized
                    // transcript and break VCR fixture hashes on resume,
                    // while adding nothing the SDK stream needs — hooks get
                    // the expanded path via toolExecution.ts separately.
                    const addedFields = Object.keys(inputCopy).some(
                      k => !(k in originalInput),
                    )
                    if (addedFields) {
                      clonedContent ??= [...message.message.content]
                      clonedContent[i] = { ...block, input: inputCopy }
                    }
                  }
                }
              }
              if (clonedContent) {
                yieldMessage = {
                  ...message,
                  message: { ...message.message, content: clonedContent },
                }
              }
            }
            // Withhold recoverable errors (prompt-too-long, max-output-tokens)
            // until we know whether recovery (collapse drain / reactive
            // compact / truncation retry) can succeed. Still pushed to
            // assistantMessages so the recovery checks below find them.
            // Either subsystem's withhold is sufficient — they're
            // independent so turning one off doesn't break the other's
            // recovery path.
            //
            // feature() only works in if/ternary conditions (bun:bundle
            // tree-shaking constraint), so the collapse check is nested
            // rather than composed.
            let withheld = false
            if (feature('CONTEXT_COLLAPSE')) {
              if (
                contextCollapse?.isWithheldPromptTooLong(
                  message,
                  isPromptTooLongMessage,
                  querySource,
                )
              ) {
                withheld = true
              }
            }
            if (reactiveCompact?.isWithheldPromptTooLong(message)) {
              withheld = true
            }
            if (
              mediaRecoveryEnabled &&
              reactiveCompact?.isWithheldMediaSizeError(message)
            ) {
              withheld = true
            }
            if (
              promptTooLongRecoveryEnabled &&
              isRecoverableContextRejection(message, messagesForQuery)
            ) {
              withheld = true
            }
            if (message.type === 'assistant' && message.isApiErrorMessage && !replacedStudyStep &&
                activeStudy && remaining !== undefined && remaining >= 2 && !needsFollowUp &&
                (maxOutputTokensOverride === undefined || maxOutputTokensOverride === params.maxOutputTokensOverride) &&
                nativeStudyTool(modelTools)) {
              const file = getDiscardedStudyWrite(message)
              const spare = sharedAttempts?.remaining ?? remaining - 1
              if ((file && spare >= 1 && modelTools.some(tool => tool.name === file.name)) ||
                  (getDiscardedStudyToolLimit(message) && remaining >= 3 && spare >= 2)) {
                interrupted = message
                withheld = true
              }
            }
            if (isWithheldMaxOutputTokens(message) ||
                (retryStudy && message.type === 'assistant' && message.isApiErrorMessage)) {
              withheld = true
            }
            if (!withheld && canShowStudyReport && !needsFollowUp &&
                message.type === 'assistant' && message.isApiErrorMessage) {
              // Wait for the stream to close, just as for an exhausted retry.
              pendingStudyError = message
              withheld = true
            }
            if (!withheld) {
              if (display && (yieldMessage.type === 'stream_event' || yieldMessage.type === 'assistant')) {
                yield* display.push(yieldMessage)
              } else yield yieldMessage
            }
            if (message.type === 'assistant') {
              assistantMessages.push(message)

              const msgToolUseBlocks = message.message.content.filter(
                content => content.type === 'tool_use',
              ) as ToolUseBlock[]
              if (msgToolUseBlocks.length > 0) {
                toolUseBlocks.push(...msgToolUseBlocks)
                needsFollowUp = true
              }

              if (
                streamingToolExecutor &&
                // A tool_use may already be visible when the user revokes.
                // The aborted executor supplies its matching error result.
                (contextRevoked || !toolUseContext.abortController.signal.aborted)
              ) {
                for (const toolBlock of msgToolUseBlocks) {
                  streamingToolExecutor.addTool(toolBlock, message)
                }
              }
            }

            if (
              streamingToolExecutor &&
              !toolUseContext.abortController.signal.aborted
            ) {
              for (const result of streamingToolExecutor.getCompletedResults()) {
                if (result.message) {
                  yield result.message
                  toolResults.push(
                    ...normalizeMessagesForAPI(
                      [result.message],
                      toolUseContext.options.tools,
                    ).filter(_ => _.type === 'user'),
                  )
                }
              }
            }
          }
          // Before committing a plan-only answer, reconsider an already-read
          // numeric table once. Share the existing replacement allowance. As
          // for a cutoff, no uncommitted prose or proposed action is replayed.
          const candidate = assistantMessages.at(-1)
          if (canShowStudyReport && !replacedStudyStep && !needsFollowUp && !delivery && !stopHookActive &&
              !contextRevoked && !toolUseContext.abortController.signal.aborted && !maxOutputTokensRecoveryCount &&
              candidate?.message.stop_reason === 'end_turn' && !assistantMessages.some(row => row.isApiErrorMessage) &&
              candidate.message.content.some(block => block.type === 'text' && !isEmptyMessageText(block.text) &&
                block.text !== INTERRUPT_MESSAGE && block.text !== INTERRUPT_MESSAGE_FOR_TOOL_USE)) {
            feasibilityCheck = studyExecutionCheck(messagesForQuery, remaining, sharedAttempts?.remaining)
            if (feasibilityCheck) {
              feasibilityTurns = 3
              interrupted = candidate
            }
          }
          // Start a restricted step or a tool-free report from the previous
          // checkpoint. Never append a partial tool call or its prose.
          if (interrupted && !contextRevoked && !toolUseContext.abortController.signal.aborted &&
              !needsFollowUp && assistantMessages.at(-1) === interrupted) {
            if (display) yield* display.finish(true)
            for (const message of assistantMessages) {
              if (message !== interrupted) yield { type: 'tombstone' as const, message }
            }
            assistantMessages.length = 0
            retryStudy = interrupted
            replacedStudyStep = true
            attemptWithFallback = true
            continue
          }
          const noAnswer = (discardedWrite || expectsStudyReport || feasibilityCheck) && !needsFollowUp &&
            !assistantMessages.some(row => row.message.content.some(block =>
              block.type === 'text' && !isEmptyMessageText(block.text) &&
              block.text !== INTERRUPT_MESSAGE && block.text !== INTERRUPT_MESSAGE_FOR_TOOL_USE))
          if (display && !contextRevoked) {
            const last = assistantMessages.at(-1)
            // Discard uncommitted success claims when delivery failed. A
            // recoverable text continuation still needs its visible prefix.
            const discard = !!guard?.blocked || ((canShowStudyReport || feasibilityCheck) && toolUseContext.abortController.signal.aborted) ||
              (!!noAnswer && !last?.isApiErrorMessage) ||
              (!!last?.isApiErrorMessage && (delivery || !!feasibilityCheck || (canShowStudyReport && !isWithheldMaxOutputTokens(last))))
            yield* display.finish(discard)
          }
          if ((guard?.blocked || noAnswer) && !assistantMessages.at(-1)?.isApiErrorMessage &&
              !contextRevoked && !toolUseContext.abortController.signal.aborted) {
            const failure = noAnswer && discardedWrite && retryStudy ? retryStudy
              : createAssistantAPIErrorMessage({
                content: guard?.blocked ? studyDeliveryFailure(messagesForQuery, !!discardedWrite)
                  : emptyStudyResponse(visibleRows),
                error: 'unknown',
              })
            assistantMessages.push(failure)
            if (!retryStudy) pendingStudyError = failure
          }
          queryCheckpoint('query_api_streaming_end')
          if (projection) {
            const response = assistantMessages.at(-1)
            if (response?.isApiErrorMessage || streamingFallbackOccured) contextTurn?.withdraw()
            // Output truncation can append a synthetic error after the actual
            // billed response. Keep the real usage even if the grant is spent.
            await projection.sent(response?.isApiErrorMessage
              ? assistantMessages.findLast(item => !item.isApiErrorMessage) : response)
          }

          // Yield deferred microcompact boundary message using actual API-reported
          // token deletion count instead of client-side estimates.
          // Entire block gated behind feature() so the excluded string
          // is eliminated from external builds.
          if (feature('CACHED_MICROCOMPACT') && pendingCacheEdits) {
            const lastAssistant = assistantMessages.at(-1)
            // The API field is cumulative/sticky across requests, so we
            // subtract the baseline captured before this request to get the delta.
            const usage = lastAssistant?.message.usage
            const cumulativeDeleted = usage
              ? ((usage as unknown as Record<string, number>)
                  .cache_deleted_input_tokens ?? 0)
              : 0
            const deletedTokens = Math.max(
              0,
              cumulativeDeleted - pendingCacheEdits.baselineCacheDeletedTokens,
            )
            if (deletedTokens > 0) {
              yield createMicrocompactBoundaryMessage(
                pendingCacheEdits.trigger,
                0,
                deletedTokens,
                pendingCacheEdits.deletedToolIds,
                [],
              )
            }
          }
        } catch (innerError) {
          contextTurn?.withdraw()
          if (contextRevoked) break
          if (innerError instanceof FallbackTriggeredError && fallbackModel && !retryStudy && !feasibilityCheck) {
            // Fallback was triggered - switch model and retry
            currentModel = fallbackModel
            attemptWithFallback = true

            // Clear assistant messages since we'll retry the entire request
            yield* yieldMissingToolResultBlocks(
              assistantMessages,
              'Model fallback triggered',
            )
            assistantMessages.length = 0
            toolResults.length = 0
            toolUseBlocks.length = 0
            needsFollowUp = false

            // Discard pending results from the failed attempt and create a
            // fresh executor. This prevents orphan tool_results (with old
            // tool_use_ids) from leaking into the retry.
            if (streamingToolExecutor) {
              streamingToolExecutor.discard()
              streamingToolExecutor = new StreamingToolExecutor(
                toolUseContext.options.tools,
                canUseTool,
                toolUseContext,
              )
            }

            // Update tool use context with new model
            toolUseContext.options.mainLoopModel = fallbackModel
            toolUseContext.options.refreshMainLoopModel = undefined

            // Thinking signatures are model-bound: replaying a protected-thinking
            // block (e.g. capybara) to an unprotected fallback (e.g. opus) 400s.
            // Strip before retry so the fallback model gets clean history.
            if (process.env.USER_TYPE === 'ant') {
              messagesForQuery = stripSignatureBlocks(messagesForQuery)
            }

            // Log the fallback event
            logEvent('tengu_model_fallback_triggered', {
              original_model:
                innerError.originalModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              fallback_model:
                fallbackModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              entrypoint:
                'cli' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              queryChainId: queryChainIdForAnalytics,
              queryDepth: queryTracking.depth,
            })

            // Yield system message about fallback — use 'warning' level so
            // users see the notification without needing verbose mode
            yield createSystemMessage(
              `Switched to ${renderModelName(innerError.fallbackModel)} due to high demand for ${renderModelName(innerError.originalModel)}`,
              'warning',
            )

            if (usedLocalCredit) {
              // The previous model's output reserve and local projection no
              // longer apply. Let the stock guards evaluate this model first.
              streamingToolExecutor?.discard()
              state = { ...state, toolUseContext, messages: messagesForQuery }
              continue querySteps
            }
            continue
          }
          throw innerError
        } finally {
          stopWatching?.()
        }
      }
    } catch (error) {
      logError(error)
      const errorMessage =
        error instanceof Error ? error.message : String(error)
      logEvent('tengu_query_error', {
        assistantMessages: assistantMessages.length,
        toolUses: assistantMessages.flatMap(_ =>
          _.message.content.filter(content => content.type === 'tool_use'),
        ).length,

        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })

      // Handle image size/resize errors with user-friendly messages
      if (
        error instanceof ImageSizeError ||
        error instanceof ImageResizeError
      ) {
        yield* terminalFailure(createAssistantAPIErrorMessage({
          content: error.message,
          businessErrorCode: BUSINESS_ERROR_CODES.IMAGE_TOO_LARGE,
        }))
        return { reason: 'image_error' }
      }

      // Generally queryModelWithStreaming should not throw errors but instead
      // yield them as synthetic assistant messages. However if it does throw
      // due to a bug, we may end up in a state where we have already emitted
      // a tool_use block but will stop before emitting the tool_result.
      yield* yieldMissingToolResultBlocks(assistantMessages, errorMessage)

      // Surface the real error instead of a misleading "[Request interrupted
      // by user]" — this path is a model/runtime failure, not a user action.
      // SDK consumers were seeing phantom interrupts on e.g. Node 18's missing
      // Array.prototype.with(), masking the actual cause.
      yield* terminalFailure(createAssistantAPIErrorMessage({ content: errorMessage }))

      // To help track down bugs, log loudly for ants
      logAntError('Query error', error)
      return { reason: 'model_error', error }
    }

    // Execute post-sampling hooks after model response is complete
    if (!contextRevoked && assistantMessages.length > 0) {
      void executePostSamplingHooks(
        [...messagesForQuery, ...assistantMessages],
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        querySource,
      )
    }

    // We need to handle a streaming abort before anything else.
    // When using streamingToolExecutor, we must consume getRemainingResults() so the
    // executor can generate synthetic tool_result blocks for queued/in-progress tools.
    // Without this, tool_use blocks would lack matching tool_result blocks.
    if (toolUseContext.abortController.signal.aborted) {
      if (streamingToolExecutor) {
        // Consume remaining results - executor generates synthetic tool_results for
        // aborted tools since it checks the abort signal in executeTool()
        for await (const update of streamingToolExecutor.getRemainingResults()) {
          if (update.message) {
            yield update.message
          }
        }
      } else {
        yield* yieldMissingToolResultBlocks(
          assistantMessages,
          'Interrupted by user',
        )
      }
      // chicago MCP: auto-unhide + lock release on interrupt. Same cleanup
      // as the natural turn-end path in stopHooks.ts. Main thread only —
      // see stopHooks.ts for the subagent-releasing-main's-lock rationale.
      if (!toolUseContext.agentId) {
        try {
          const { cleanupComputerUseAfterTurn } = await import(
            './utils/computerUse/cleanup.js'
          )
          await cleanupComputerUseAfterTurn(toolUseContext)
        } catch {
          // Failures are silent — this is dogfooding cleanup, not critical path
        }
      }

      // Skip the interruption message for submit-interrupts — the queued
      // user message that follows provides sufficient context.
      if (toolUseContext.abortController.signal.reason !== 'interrupt') {
        yield createUserInterruptionMessage({
          toolUse: false,
        })
      }
      return { reason: 'aborted_streaming' }
    }

    // Yield tool use summary from previous turn — haiku (~1s) resolved during model streaming (5-30s)
    if (pendingToolUseSummary) {
      const summary = await pendingToolUseSummary
      if (summary) {
        yield summary
      }
    }

    // The compacted retry was accepted, so the limit the provider stated is
    // real: proactive auto-compact now fires below it instead of every later
    // turn running into the same rejection.
    if (
      pendingProviderContextLimit &&
      assistantMessages.some(message => !message.isApiErrorMessage)
    ) {
      rememberProviderContextLimit(
        pendingProviderContextLimit.model,
        pendingProviderContextLimit.limit,
      )
      logForDebugging(
        `prompt-too-long: ${pendingProviderContextLimit.model} accepts at most ${pendingProviderContextLimit.limit} tokens; auto-compact follows that limit from now on`,
      )
      pendingProviderContextLimit = undefined
    }

    if (!needsFollowUp) {
      const lastMessage = assistantMessages.at(-1)
      // A replacement gets exactly one try. Even a different error must not
      // trigger compaction, replay, or a request to resume partial text.
      if (retryStudy && lastMessage?.isApiErrorMessage) {
        yield lastMessage
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: 'completed' }
      }

      // Prompt-too-long recovery: the streaming loop withheld the error
      // (see withheldByCollapse / withheldByReactive above). Try collapse
      // drain first (cheap, keeps granular context), then reactive compact
      // (full summary). Single-shot on each — if a retry still 413's,
      // the next stage handles it or the error surfaces.
      const isWithheld413 =
        lastMessage?.type === 'assistant' &&
        lastMessage.isApiErrorMessage &&
        isPromptTooLongMessage(lastMessage)
      // Media-size rejections (image/PDF/many-image) are recoverable via
      // reactive compact's strip-retry. Unlike PTL, media errors skip the
      // collapse drain — collapse doesn't strip images. mediaRecoveryEnabled
      // is the hoisted gate from before the stream loop (same value as the
      // withholding check — these two must agree or a withheld message is
      // lost). If the oversized media is in the preserved tail, the
      // post-compact turn will media-error again; hasAttemptedReactiveCompact
      // prevents a spiral and the error surfaces.
      const isWithheldMedia =
        mediaRecoveryEnabled &&
        reactiveCompact?.isWithheldMediaSizeError(lastMessage)
      if (isWithheld413) {
        // First: drain all staged context-collapses. Gated on the PREVIOUS
        // transition not being collapse_drain_retry — if we already drained
        // and the retry still 413'd, fall through to reactive compact.
        if (
          feature('CONTEXT_COLLAPSE') &&
          contextCollapse &&
          state.transition?.reason !== 'collapse_drain_retry'
        ) {
          const drained = contextCollapse.recoverFromOverflow(
            messagesForQuery,
            querySource,
          )
          if (drained.committed > 0) {
            const next: State = {
              messages: drained.messages,
              toolUseContext,
              autoCompactTracking: tracking,
              maxOutputTokensRecoveryCount,
              hasAttemptedReactiveCompact,
              maxOutputTokensOverride: undefined,
              pendingToolUseSummary: undefined,
              stopHookActive: undefined,
              turnCount,
              transition: {
                reason: 'collapse_drain_retry',
                committed: drained.committed,
              },
            }
            state = next
            continue
          }
        }
      }
      if ((isWithheld413 || isWithheldMedia) && reactiveCompact) {
        const compacted = await reactiveCompact.tryReactiveCompact({
          hasAttempted: hasAttemptedReactiveCompact,
          querySource,
          aborted: toolUseContext.abortController.signal.aborted,
          messages: messagesForQuery,
          cacheSafeParams: {
            systemPrompt,
            userContext,
            systemContext,
            toolUseContext,
            forkContextMessages: messagesForQuery,
          },
        })

        if (compacted) {
          // task_budget: same carryover as the proactive path above.
          // messagesForQuery still holds the pre-compact array here (the
          // 413-failed attempt's input).
          if (params.taskBudget) {
            const preCompactContext =
              finalContextTokensFromLastResponse(messagesForQuery)
            taskBudgetRemaining = Math.max(
              0,
              (taskBudgetRemaining ?? params.taskBudget.total) -
                preCompactContext,
            )
          }

          const postCompactMessages = buildPostCompactMessages(compacted)
          contextTurn?.afterCompact(messagesForQuery, postCompactMessages)
          for (const msg of postCompactMessages) {
            yield msg
          }
          const next: State = {
            messages: postCompactMessages,
            toolUseContext,
            autoCompactTracking: undefined,
            maxOutputTokensRecoveryCount,
            hasAttemptedReactiveCompact: true,
            maxOutputTokensOverride: undefined,
            pendingToolUseSummary: undefined,
            stopHookActive: undefined,
            turnCount,
            transition: { reason: 'reactive_compact_retry' },
          }
          state = next
          continue
        }

        // No recovery — surface the withheld error and exit. Do NOT fall
        // through to stop hooks: the model never produced a valid response,
        // so hooks have nothing meaningful to evaluate. Running stop hooks
        // on prompt-too-long creates a death spiral: error → hook blocking
        // → retry → error → … (the hook injects more tokens each cycle).
        yield* terminalFailure(lastMessage)
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: isWithheldMedia ? 'image_error' : 'prompt_too_long' }
      } else if (feature('CONTEXT_COLLAPSE') && isWithheld413) {
        // reactiveCompact compiled out but contextCollapse withheld and
        // couldn't recover (staged queue empty/stale). Surface. Same
        // early-return rationale — don't fall through to stop hooks.
        yield* terminalFailure(lastMessage)
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: 'prompt_too_long' }
      }

      // The provider rejected the request as too long before auto-compact's
      // threshold was reached. Compact what was sent and retry once; a retry
      // that is still too long surfaces the error (the guard only resets when
      // the turn moves on to its next tool round).
      if (
        promptTooLongRecoveryEnabled &&
        lastMessage &&
        isRecoverableContextRejection(lastMessage, messagesForQuery)
      ) {
        const rejectedCacheSafeParams = {
          systemPrompt,
          userContext,
          systemContext,
          toolUseContext,
          forkContextMessages: messagesForQuery,
        }
        const rejectedRequestTokens = estimateRejectedRequestTokens(
          messagesForQuery,
          rejectedCacheSafeParams,
        )
        const compacted = await (
          deps.compactAfterPromptTooLong ?? compactAfterPromptTooLong
        )({
          messages: messagesForQuery,
          toolUseContext,
          cacheSafeParams: rejectedCacheSafeParams,
          querySource,
        })
        if (compacted) {
          if (params.taskBudget) {
            const preCompactContext =
              finalContextTokensFromLastResponse(messagesForQuery)
            taskBudgetRemaining = Math.max(
              0,
              (taskBudgetRemaining ?? params.taskBudget.total) -
                preCompactContext,
            )
          }
          const limit = getProviderContextLimit(
            lastMessage,
            rejectedRequestTokens,
          )
          pendingProviderContextLimit =
            limit === undefined ? undefined : { model: currentModel, limit }
          const postCompactMessages = buildPostCompactMessages(compacted)
          contextTurn?.afterCompact(messagesForQuery, postCompactMessages)
          for (const msg of postCompactMessages) {
            yield msg
          }
          state = {
            messages: postCompactMessages,
            toolUseContext,
            autoCompactTracking: undefined,
            maxOutputTokensRecoveryCount,
            hasAttemptedReactiveCompact: true,
            maxOutputTokensOverride: undefined,
            pendingToolUseSummary: undefined,
            stopHookActive: undefined,
            turnCount,
            transition: { reason: 'reactive_compact_retry' },
          }
          continue
        }
        // Stopped while compacting: the turn ends the way any stop ends it.
        if (toolUseContext.abortController.signal.aborted) {
          if (toolUseContext.abortController.signal.reason !== 'interrupt') {
            yield createUserInterruptionMessage({ toolUse: false })
          }
          return { reason: 'aborted_streaming' }
        }
        yield* terminalFailure(lastMessage)
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: 'prompt_too_long' }
      }

      // Check for max_output_tokens and inject recovery message. The error
      // was withheld from the stream above; only surface it if recovery
      // exhausts.
      if (isWithheldMaxOutputTokens(lastMessage)) {
        // Only the actual capped request can authorize a clean replay. The
        // API layer records a larger, model-bounded budget for native routes;
        // transformed/omitted or explicit budgets use ordinary continuation.
        // Both replay and continuation spend another request even when they
        // reuse a logical turn. A capped study has spent its last one on delivery.
        const retryBudget = delivery ? undefined : getOutputLimitRetryBudget(lastMessage)
        if (retryBudget !== undefined && maxOutputTokensOverride === undefined) {
          logEvent('tengu_max_tokens_escalate', {
            escalatedTo: retryBudget,
          })
          const next: State = {
            messages: messagesForQuery,
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount,
            hasAttemptedReactiveCompact,
            maxOutputTokensOverride: retryBudget,
            pendingToolUseSummary: undefined,
            stopHookActive: undefined,
            turnCount,
            transition: { reason: 'max_output_tokens_escalate' },
          }
          state = next
          continue
        }

        if (!delivery && maxOutputTokensRecoveryCount < MAX_OUTPUT_TOKENS_RECOVERY_LIMIT) {
          const shortReport = mayResumeReport && !assistantMessages.some(message =>
            !message.isApiErrorMessage && message.message.content.some(block => block.type === 'text' && block.text.trim())) &&
            reviewedReportReady(messagesForQuery)
          // A cut with no prose or actions has no visible text to continue.
          // Keep the normal recovery budget and the existing tool boundaries.
          const reasoningOnly = !!studyResponse?.interrupted && !needsFollowUp &&
            assistantMessages.every(row => row.isApiErrorMessage || row.message.content.every(
              block => block.type === 'thinking' || block.type === 'redacted_thinking',
            ))
          const recoveryMessage = createUserMessage({
            content: shortReport ? reportRecovery :
              reasoningOnly ? (state.studyReasoningCutoff ? studyHandoff : studyRestart) :
              `Output token limit hit. Resume directly — no apology, no recap of what you were doing. ` +
              `Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.`,
            isMeta: true,
          })

          const next: State = {
            messages: [
              ...messagesForQuery,
              ...assistantMessages,
              recoveryMessage,
            ],
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount: maxOutputTokensRecoveryCount + 1,
            studyReasoningCutoff: reasoningOnly,
            hasAttemptedReactiveCompact,
            maxOutputTokensOverride,
            pendingToolUseSummary: undefined,
            stopHookActive: undefined,
            turnCount,
            transition: {
              reason: 'max_output_tokens_recovery',
              attempt: maxOutputTokensRecoveryCount + 1,
            },
          }
          state = next
          continue
        }

        // Recovery exhausted — surface the withheld error now.
        yield* terminalFailure(lastMessage, !!(delivery || studyResponse || mayResumeReport))
      }

      // Skip stop hooks when the last message is an API error (rate limit,
      // prompt-too-long, auth failure, etc.). The model never produced a
      // real response — hooks evaluating it create a death spiral:
      // error → hook blocking → retry → error → …
      if (lastMessage?.isApiErrorMessage) {
        if (pendingStudyError === lastMessage) yield* terminalFailure(lastMessage)
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: 'completed' }
      }

      const stopHookResult = yield* handleStopHooks(
        messagesForQuery,
        assistantMessages,
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        querySource,
        stopHookActive,
      )

      if (stopHookResult.preventContinuation || (delivery && stopHookResult.blockingErrors.length > 0)) {
        return { reason: 'stop_hook_prevented' }
      }

      // The hook has already surfaced any blockers. Neither it nor a token
      // budget nudge may reopen tools after a bounded, tool-free report.
      if (delivery) return { reason: 'completed' }

      if (stopHookResult.blockingErrors.length > 0) {
        const next: State = {
          messages: [
            ...messagesForQuery,
            ...assistantMessages,
            ...stopHookResult.blockingErrors,
          ],
          toolUseContext,
          autoCompactTracking: tracking,
          maxOutputTokensRecoveryCount: 0,
          // Preserve the reactive compact guard — if compact already ran and
          // couldn't recover from prompt-too-long, retrying after a stop-hook
          // blocking error will produce the same result. Resetting to false
          // here caused an infinite loop: compact → still too long → error →
          // stop hook blocking → compact → … burning thousands of API calls.
          hasAttemptedReactiveCompact,
          maxOutputTokensOverride: undefined,
          pendingToolUseSummary: undefined,
          stopHookActive: true,
          turnCount,
          transition: { reason: 'stop_hook_blocking' },
        }
        state = next
        continue
      }

      if (feature('TOKEN_BUDGET')) {
        const decision = checkTokenBudget(
          budgetTracker!,
          toolUseContext.agentId,
          getCurrentTurnTokenBudget(),
          getTurnOutputTokens(),
        )

        if (decision.action === 'continue') {
          incrementBudgetContinuationCount()
          logForDebugging(
            `Token budget continuation #${decision.continuationCount}: ${decision.pct}% (${decision.turnTokens.toLocaleString()} / ${decision.budget.toLocaleString()})`,
          )
          state = {
            messages: [
              ...messagesForQuery,
              ...assistantMessages,
              createUserMessage({
                content: decision.nudgeMessage,
                isMeta: true,
              }),
            ],
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount: 0,
            hasAttemptedReactiveCompact: false,
            maxOutputTokensOverride: undefined,
            pendingToolUseSummary: undefined,
            stopHookActive: undefined,
            turnCount,
            transition: { reason: 'token_budget_continuation' },
          }
          continue
        }

        if (decision.completionEvent) {
          if (decision.completionEvent.diminishingReturns) {
            logForDebugging(
              `Token budget early stop: diminishing returns at ${decision.completionEvent.pct}%`,
            )
          }
          logEvent('tengu_token_budget_completed', {
            ...decision.completionEvent,
            queryChainId: queryChainIdForAnalytics,
            queryDepth: queryTracking.depth,
          })
        }
      }

      return { reason: 'completed' }
    }

    let shouldPreventContinuation = false
    let updatedToolUseContext = toolUseContext

    queryCheckpoint('query_tool_execution_start')


    if (streamingToolExecutor) {
      logEvent('tengu_streaming_tool_execution_used', {
        tool_count: toolUseBlocks.length,
        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })
    } else {
      logEvent('tengu_streaming_tool_execution_not_used', {
        tool_count: toolUseBlocks.length,
        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })
    }

    const toolUpdates = streamingToolExecutor
      ? streamingToolExecutor.getRemainingResults()
      : runTools(toolUseBlocks, assistantMessages, canUseTool, executionContext)

    for await (const update of toolUpdates) {
      if (update.message) {
        yield update.message

        if (
          update.message.type === 'attachment' &&
          update.message.attachment.type === 'hook_stopped_continuation'
        ) {
          shouldPreventContinuation = true
        }

        toolResults.push(
          ...normalizeMessagesForAPI(
            [update.message],
            toolUseContext.options.tools,
          ).filter(_ => _.type === 'user'),
        )
      }
      if (update.newContext) {
        updatedToolUseContext = {
          ...update.newContext,
          ...(executionContext !== toolUseContext && { researchContextTool: undefined }),
          queryTracking,
        }
      }
    }
    queryCheckpoint('query_tool_execution_end')

    // All tool results must be yielded before ending the planning turn. Do not
    // ask the model (or a tool-summary model) to continue while humans review.
    if (consumeTeamPlanTurnPause(toolUseContext.abortController)) {
      return { reason: 'completed' }
    }

    // Generate tool use summary after tool batch completes — passed to next recursive call
    let nextPendingToolUseSummary:
      | Promise<ToolUseSummaryMessage | null>
      | undefined
    if (
      config.gates.emitToolUseSummaries &&
      toolUseBlocks.length > 0 &&
      !toolUseContext.abortController.signal.aborted &&
      !toolUseContext.agentId // subagents don't surface in mobile UI — skip the Haiku call
    ) {
      // Extract the last assistant text block for context
      const lastAssistantMessage = assistantMessages.at(-1)
      let lastAssistantText: string | undefined
      if (lastAssistantMessage) {
        const textBlocks = lastAssistantMessage.message.content.filter(
          block => block.type === 'text',
        )
        if (textBlocks.length > 0) {
          const lastTextBlock = textBlocks.at(-1)
          if (lastTextBlock && 'text' in lastTextBlock) {
            lastAssistantText = lastTextBlock.text
          }
        }
      }

      // Collect tool info for summary generation
      const toolUseIds = toolUseBlocks.map(block => block.id)
      const toolInfoForSummary = toolUseBlocks.map(block => {
        // Find the corresponding tool result
        const toolResult = toolResults.find(
          result =>
            result.type === 'user' &&
            Array.isArray(result.message.content) &&
            result.message.content.some(
              content =>
                content.type === 'tool_result' &&
                content.tool_use_id === block.id,
            ),
        )
        const resultContent =
          toolResult?.type === 'user' &&
          Array.isArray(toolResult.message.content)
            ? toolResult.message.content.find(
                (c): c is ToolResultBlockParam =>
                  c.type === 'tool_result' && c.tool_use_id === block.id,
              )
            : undefined
        return {
          name: block.name,
          input: block.input,
          output:
            resultContent && 'content' in resultContent
              ? resultContent.content
              : null,
        }
      })

      // Fire off summary generation without blocking the next API call
      nextPendingToolUseSummary = generateToolUseSummary({
        tools: toolInfoForSummary,
        signal: toolUseContext.abortController.signal,
        isNonInteractiveSession: toolUseContext.options.isNonInteractiveSession,
        lastAssistantText,
      })
        .then(summary => {
          if (summary) {
            return createToolUseSummaryMessage(summary, toolUseIds)
          }
          return null
        })
        .catch(() => null)
    }

    // We were aborted during tool calls
    if (toolUseContext.abortController.signal.aborted) {
      // chicago MCP: auto-unhide + lock release when aborted mid-tool-call.
      // This is the most likely Ctrl+C path for CU (e.g. slow screenshot).
      // Main thread only — see stopHooks.ts for the subagent rationale.
      if (!toolUseContext.agentId) {
        try {
          const { cleanupComputerUseAfterTurn } = await import(
            './utils/computerUse/cleanup.js'
          )
          await cleanupComputerUseAfterTurn(toolUseContext)
        } catch {
          // Failures are silent — this is dogfooding cleanup, not critical path
        }
      }
      // Skip the interruption message for submit-interrupts — the queued
      // user message that follows provides sufficient context.
      if (toolUseContext.abortController.signal.reason !== 'interrupt') {
        yield createUserInterruptionMessage({
          toolUse: true,
        })
      }
      // Check maxTurns before returning when aborted
      const nextTurnCountOnAbort = turnCount + 1
      if (maxTurns && nextTurnCountOnAbort > maxTurns) {
        yield createAttachmentMessage({
          type: 'max_turns_reached',
          maxTurns,
          turnCount: nextTurnCountOnAbort,
        })
      }
      return { reason: 'aborted_tools' }
    }

    // If a hook indicated to prevent continuation, stop here
    if (shouldPreventContinuation) {
      return { reason: 'hook_stopped' }
    }

    if (tracking?.compacted) {
      tracking.turnCounter++
      logEvent('tengu_post_autocompact_turn', {
        turnId:
          tracking.turnId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        turnCounter: tracking.turnCounter,

        queryChainId: queryChainIdForAnalytics,
        queryDepth: queryTracking.depth,
      })
    }

    // Be careful to do this after tool calls are done, because the API
    // will error if we interleave tool_result messages with regular user messages.

    // Instrumentation: Track message count before attachments
    logEvent('tengu_query_before_attachments', {
      messagesForQueryCount: messagesForQuery.length,
      assistantMessagesCount: assistantMessages.length,
      toolResultsCount: toolResults.length,
      queryChainId: queryChainIdForAnalytics,
      queryDepth: queryTracking.depth,
    })

    // Get queued commands snapshot before processing attachments.
    // These will be sent as attachments so Claude can respond to them in the current turn.
    //
    // Drain pending notifications. LocalShellTask completions are 'next'
    // (when MONITOR_TOOL is on) and drain without Sleep. Other task types
    // (agent/workflow/framework) still default to 'later' — the Sleep flush
    // covers those. If all task types move to 'next', this branch could go.
    //
    // Slash commands are excluded from mid-turn drain — they must go through
    // processSlashCommand after the turn ends (via useQueueProcessor), not be
    // sent to the model as text. Bash-mode commands are already excluded by
    // INLINE_NOTIFICATION_MODES in getQueuedCommandAttachments.
    //
    // Agent scoping: the queue is a process-global singleton shared by the
    // coordinator and all in-process subagents. Each loop drains only what's
    // addressed to it — main thread drains agentId===undefined, subagents
    // drain their own agentId. User prompts (mode:'prompt') still go to main
    // only; subagents never see the prompt stream.
    // eslint-disable-next-line custom-rules/require-tool-match-name -- ToolUseBlock.name has no aliases
    const sleepRan = toolUseBlocks.some(b => b.name === SLEEP_TOOL_NAME)
    const isMainThread =
      querySource.startsWith('repl_main_thread') || querySource === 'sdk'
    const currentAgentId = toolUseContext.agentId
    const queuedCommandsSnapshot = getCommandsByMaxPriority(
      sleepRan ? 'later' : 'next',
    ).filter(cmd => {
      if (isSlashCommand(cmd)) return false
      // Explicit desktop requests need their own SDK turn and its refreshed
      // Computer Use inventory. Do not merge them into a general-tool turn.
      if (querySource === 'sdk' && requiresComputerUse(cmd)) return false
      if (isMainThread) return cmd.agentId === undefined
      // Subagents only drain task-notifications addressed to them — never
      // user prompts, even if someone stamps an agentId on one.
      return cmd.mode === 'task-notification' && cmd.agentId === currentAgentId
    })

    for await (const attachment of getAttachmentMessages(
      null,
      updatedToolUseContext,
      null,
      queuedCommandsSnapshot,
      [...messagesForQuery, ...assistantMessages, ...toolResults],
      querySource,
    )) {
      // Stop may remove a peer command while attachment discovery is awaiting.
      if (attachment.type === 'attachment' && attachment.attachment.type === 'queued_command' &&
        attachment.attachment.origin?.kind === 'channel' && attachment.attachment.origin.server === 'session-collaboration' &&
        !isPendingSessionMessage(attachment.attachment.source_uuid)) continue
      yield attachment
      toolResults.push(attachment)
    }

    // Memory prefetch consume: only if settled and not already consumed on
    // an earlier iteration. If not settled yet, skip (zero-wait) and retry
    // next iteration — the prefetch gets as many chances as there are loop
    // iterations before the turn ends. readFileState (cumulative across
    // iterations) filters out memories the model already Read/Wrote/Edited
    // — including in earlier iterations, which the per-iteration
    // toolUseBlocks array would miss.
    if (
      pendingMemoryPrefetch &&
      pendingMemoryPrefetch.settledAt !== null &&
      pendingMemoryPrefetch.consumedOnIteration === -1
    ) {
      const memoryAttachments = filterDuplicateMemoryAttachments(
        await pendingMemoryPrefetch.promise,
        toolUseContext.readFileState,
      )
      for (const memAttachment of memoryAttachments) {
        const msg = createAttachmentMessage(memAttachment)
        yield msg
        toolResults.push(msg)
      }
      pendingMemoryPrefetch.consumedOnIteration = turnCount - 1
    }


    // Inject prefetched skill discovery. collectSkillDiscoveryPrefetch emits
    // hidden_by_main_turn — true when the prefetch resolved before this point
    // (should be >98% at AKI@250ms / Haiku@573ms vs turn durations of 2-30s).
    if (skillPrefetch && pendingSkillPrefetch) {
      const skillAttachments =
        await skillPrefetch.collectSkillDiscoveryPrefetch(pendingSkillPrefetch)
      for (const att of skillAttachments) {
        const msg = createAttachmentMessage(att)
        yield msg
        toolResults.push(msg)
      }
    }

    // Remove only commands that were actually consumed as attachments.
    // Prompt and task-notification commands are converted to attachments above.
    const consumedCommands = queuedCommandsSnapshot.filter(
      cmd => cmd.mode === 'prompt' || cmd.mode === 'task-notification',
    )
    if (consumedCommands.length > 0) {
      for (const cmd of consumedCommands) {
        if (cmd.uuid) {
          consumedCommandUuids.push(cmd.uuid)
          notifyCommandLifecycle(cmd.uuid, 'started')
        }
      }
      removeFromQueue(consumedCommands)
    }

    // Instrumentation: Track file change attachments after they're added
    const fileChangeAttachmentCount = count(
      toolResults,
      tr =>
        tr.type === 'attachment' && tr.attachment.type === 'edited_text_file',
    )

    logEvent('tengu_query_after_attachments', {
      totalToolResultsCount: toolResults.length,
      fileChangeAttachmentCount,
      queryChainId: queryChainIdForAnalytics,
      queryDepth: queryTracking.depth,
    })

    // Refresh tools between turns so newly-connected MCP servers become available
    if (updatedToolUseContext.options.refreshTools) {
      const refreshedTools = updatedToolUseContext.options.refreshTools()
      if (refreshedTools !== updatedToolUseContext.options.tools) {
        updatedToolUseContext = {
          ...updatedToolUseContext,
          options: {
            ...updatedToolUseContext.options,
            tools: refreshedTools,
          },
        }
      }
    }

    // Refresh main-loop model between turns so mid-turn set_model switches
    // (such as changing the model on an ExitPlanMode card) apply immediately.
    if (updatedToolUseContext.options.refreshMainLoopModel) {
      const refreshedModel = updatedToolUseContext.options.refreshMainLoopModel()
      if (refreshedModel !== updatedToolUseContext.options.mainLoopModel) {
        updatedToolUseContext = {
          ...updatedToolUseContext,
          options: {
            ...updatedToolUseContext.options,
            mainLoopModel: refreshedModel,
          },
        }
      }
    }

    const toolUseContextWithQueryTracking = {
      ...updatedToolUseContext,
      queryTracking,
    }

    // Each time we have tool results and are about to recurse, that's a turn
    const nextTurnCount = turnCount + 1

    // Periodic task summary for `claude ps` — fires mid-turn so a
    // long-running agent still refreshes what it's working on. Gated
    // only on !agentId so every top-level conversation (REPL, SDK, HFI,
    // remote) generates summaries; subagents/forks don't.
    if (feature('BG_SESSIONS')) {
      if (
        !toolUseContext.agentId &&
        taskSummaryModule!.shouldGenerateTaskSummary()
      ) {
        taskSummaryModule!.maybeGenerateTaskSummary({
          systemPrompt,
          userContext,
          systemContext,
          toolUseContext,
          forkContextMessages: [
            ...messagesForQuery,
            ...assistantMessages,
            ...toolResults,
          ],
        })
      }
    }

    // Check if we've reached the max turns limit
    if (maxTurns && nextTurnCount > maxTurns) {
      yield createAttachmentMessage({
        type: 'max_turns_reached',
        maxTurns,
        turnCount: nextTurnCount,
      })
      return { reason: 'max_turns', turnCount: nextTurnCount }
    }

    queryCheckpoint('query_recursive_call')
    const next: State = {
      messages: [...messagesForQuery, ...assistantMessages, ...toolResults],
      toolUseContext: toolUseContextWithQueryTracking,
      autoCompactTracking: tracking,
      turnCount: nextTurnCount,
      maxOutputTokensRecoveryCount: 0,
      hasAttemptedReactiveCompact: false,
      pendingToolUseSummary: nextPendingToolUseSummary,
      maxOutputTokensOverride: undefined,
      stopHookActive,
      transition: { reason: 'next_turn' },
    }
    state = next
  } // while (true)
}
