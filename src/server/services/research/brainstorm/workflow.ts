import type { SetAppState } from '../../../../Task.js'
import type { ToolUseContext } from '../../../../Tool.js'
import type { EvidenceRef, ResearchSelection } from '../../../../shared/research.js'
import { researchLanguage } from '../../../../shared/researchLanguage.js'
import { getDefaultAppState } from '../../../../state/AppStateStore.js'
import {
  pauseWorkflowTask, registerWorkflowTask, updateWorkflowProgressBatch,
} from '../../../../tasks/LocalWorkflowTask/LocalWorkflowTask.js'
import { createBrainstormTool, operationBlocked } from '../../../../tools/ResearchBrainstormTool/ResearchBrainstormTool.js'
import { applyPermissionRulesToPermissionContext } from '../../../../utils/permissions/permissions.js'
import { loadAllPermissionRulesFromDisk } from '../../../../utils/permissions/permissionsLoader.js'
import { sleep } from '../../../../utils/sleep.js'
import { brainstormDefinition, trustedBrainstorm } from '../../../../utils/workflows/bundled/brainstorm.js'
import { areWorkflowsEnabled } from '../../../../utils/workflows/enabled.js'
import { createWorkflowSharedCounters } from '../../../../utils/workflows/harness.js'
import { workflowCacheKey, type WorkflowJournalSnapshot } from '../../../../utils/workflows/journal.js'
import { createLimiter } from '../../../../utils/workflows/limiter.js'
import { executeWorkflowScript, prepareWorkflowScript } from '../../../../utils/workflows/runtime.js'
import type { WorkflowDefinition } from '../../../../utils/workflows/types.js'
import { compareWork, reviewOrder } from './analysis.js'
import { createArtifacts, fingerprint, researchQueries } from './artifacts.js'
import { createBudget, emptyUsage } from './budget.js'
import {
  localTrialFor, type Kind, type Quote, type Reason, type Report, type RunInput, type RunView, type Stage, type Usage,
} from './contracts.js'
import { createExploration, explorationScript } from './exploration.js'
import {
  allowedQuotes, applyResponse, finishReport, limitReview, needsRecheck, packet,
  type BoundModel, type ModelStage,
} from './inference.js'
import { evaluateLocalTrial } from './localTrial.js'
import { RetryableModelError } from './provider.js'
import type { Coverage, SourceReaders } from './sources.js'

const overviewTitle: Record<'paper' | 'github', Record<RunInput['language'], string>> = {
  paper: { zh: '论文概览', 'zh-TW': '論文概覽', en: 'Paper overview', jp: '論文の概要', kr: '논문 개요' },
  github: {
    zh: '仓库活动概览', 'zh-TW': '儲存庫活動概覽', en: 'Repository activity overview',
    jp: 'リポジトリの活動概要', kr: '저장소 활동 개요',
  },
}

export type WorkflowOptions = {
  runId: string
  input: RunInput
  scopeId: string
  selection: ResearchSelection
  signal: AbortSignal
  current: () => boolean
  readers?: SourceReaders
  model?: BoundModel
  prior?: Usage
  definition?: WorkflowDefinition
  checkpoint?: (view: RunView) => void
  /** A source- and request-bound, volatile journal. Never put model output in the session transcript. */
  journal?: WorkflowJournalSnapshot
  renew?: () => Promise<void>
  evidenceSnapshot?: (digest: string) => void
}

export function initialView(runId: string, input: RunInput, usage = emptyUsage()): RunView {
  return {
    version: 1, revision: 1, runId, workflowRunId: runId, stage: 'scope', status: 'running',
    budget: input.budget, usage, reasons: [], coverage: [], restoreRequired: false,
  }
}

export function workflowPermissions() {
  const base = getDefaultAppState().toolPermissionContext
  const policy = applyPermissionRulesToPermissionContext(base, loadAllPermissionRulesFromDisk())
  const verify = areWorkflowsEnabled() && !operationBlocked(policy, 'Workflow', brainstormDefinition.name) &&
    !operationBlocked(policy, 'ResearchBrainstorm', 'verify')
  const search = verify && !operationBlocked(policy, 'ResearchBrainstorm', 'search')
  return { policy, verify, search, agent: search && !operationBlocked(policy, 'Agent', 'workflow-subagent') }
}

export async function executeBrainstorm(options: WorkflowOptions): Promise<RunView> {
  const { runId, input, selection, readers, model, scopeId } = options
  const language = researchLanguage(input.question, input.language)
  const trial = localTrialFor(input)
  const definition = options.definition ?? brainstormDefinition
  if (!trustedBrainstorm(definition) || !selection.brainstorm || !options.current() || !areWorkflowsEnabled()) {
    throw Error('Brainstorm unavailable')
  }
  const script = input.exploration ? explorationScript : definition.script
  const prepared = prepareWorkflowScript(script)
  if (!prepared.ok) throw Error('Invalid workflow')
  const { meta, vmScript } = prepared
  const state = getDefaultAppState()
  const { policy, search } = workflowPermissions()
  if (!search) throw Error('Workflow permission denied')

  // Use an isolated LocalWorkflowTask. The ordinary CLI task registry publishes SDK events
  // and transcript notifications, neither of which may receive this private run's arguments.
  const task = registerWorkflowTask({
    taskId: runId, workflowRunId: runId, script, summary: meta.description,
    workflowName: meta.name, phases: meta.phases,
  })
  let app = { ...state, toolPermissionContext: policy, tasks: { ...state.tasks, [runId]: task } }
  const setAppState: SetAppState = update => { app = update(app) }
  const controller = task.abortController!
  const context = {
    abortController: controller, getAppState: () => app, setAppState,
    options: { mainLoopModel: model?.id ?? 'local', tools: [] },
  } as unknown as ToolUseContext
  const view = initialView(runId, input, options.prior)
  const parent = readers ? AbortSignal.any([options.signal, readers.signal]) : options.signal
  const abort = () => pauseWorkflowTask(runId, setAppState)
  const deadline = Date.now() + input.budget.seconds * 1000
  const timeout = setTimeout(() => { reason('deadline'); abort() }, input.budget.seconds * 1000)
  timeout.unref?.()
  // A failed lease or source check cancels every in-flight transport. Keep
  // this separate from the workflow's user-stop signal so the run still fails.
  const invalidation = new AbortController()
  const signal = AbortSignal.any([controller.signal, invalidation.signal])
  const current = () => !parent.aborted && !signal.aborted && options.current()
  parent.addEventListener('abort', abort, { once: true })
  if (parent.aborted) abort()
  function reason(value: Reason) {
    if (!view.reasons.includes(value)) view.reasons.push(value)
  }
  function checkpoint(usage: Usage) {
    view.usage = { ...usage, networkRequests: (options.prior?.networkRequests ?? 0) + (readers?.networkRequests() ?? 0) }
    try {
      options.checkpoint?.({ ...view, reasons: [...view.reasons] })
    } catch (error) {
      // A lost writer lease applies to every queued branch, not just the one
      // attempting to precharge. Do not treat it as a model transport failure.
      invalidation.abort()
      throw error
    }
  }
  function guard() {
    signal.throwIfAborted()
    if (!current()) throw Error('Authorization lost')
  }
  const ledger = createBudget({
    scopeId, selection, signal, current, input, prior: view.usage, checkpoint,
  })
  const queries = trial ? [trial.method] : researchQueries(input.question)
  // Keep a search term for each user-selected direction without raising the
  // existing query cap. Automatic planning never issues extra source queries.
  if (input.exploration?.directions.length) {
    const terms = input.exploration.directions.flatMap(d => researchQueries(d).slice(0, 1))
    queries.splice(0, queries.length, ...new Set([...terms, ...queries]))
    queries.splice(8)
  }
  if (!queries.length) queries.push(input.question.slice(0, 512))
  const kinds: Kind[] = []
  if (input.materials.length) kinds.push('artifact')
  if (input.chosen.papers?.expectedPicks.length) kinds.push('paper')
  if (input.chosen.github?.sourceIds.length) kinds.push('github')
  const local = createArtifacts(scopeId, input.materials, selection, signal)
  const found = new Map<Kind, { hits: Quote[]; coverage: Coverage }>()
  const index = new Map<string, Quote>()
  const shared = { ...createWorkflowSharedCounters(), limiter: createLimiter(input.budget.concurrency) }
  const journal = options.journal
  let previous = fingerprint(definition.script, runId)
  let report: Report
  let exploration: ReturnType<typeof createExploration> | undefined
  type ReviewPacket = { key: string; data: ReturnType<typeof packet> }
  let pending: { key: string; stage: ModelStage; current: ReviewPacket; smaller: (() => ReviewPacket)[]; delayMs?: number } | undefined
  let sent: Quote[] = []

  async function verify(ref: EvidenceRef) {
    const response = ref.kind === 'artifact' ? await local.resolve(ref) : await readers?.resolve(ref)
    guard()
    if (response?.status !== 'verified' || response.quote !== index.get(ref.digest)?.quote) {
      reason(response?.status === 'stale' ? 'stale' : 'unavailable')
      throw Error('Evidence invalidated')
    }
  }

  const tool = createBrainstormTool(context, current, async action => {
    if (action.action === 'verify') {
      const hit = index.get(action.digest)
      if (!hit) throw Error('Unknown evidence')
      await verify(hit.ref)
      return { count: 1 }
    }
    const kind = action.kind
    if (!kinds.includes(kind)) throw Error('Not selected')
    if (kind === 'artifact') found.set(kind, await local.search(queries))
    else if (!readers) found.set(kind, { hits: [], coverage: { kind, pages: 0, verified: 0, gaps: ['unavailable'] } })
    else {
      const data = await readers.search(kind, queries, kind === 'paper' ? input.paperOverview : input.githubOverview)
      found.set(kind, {
        coverage: data.coverage,
        hits: data.hits.map(row => {
          const { title, upstream } = readers.describe(row.ref)
          return { ...row, upstream, title: row.overview ? overviewTitle[kind][language] + ' · ' + title : title }
        }),
      })
    }
    const result = found.get(kind)!
    view.coverage = kinds.flatMap(key => found.get(key)?.coverage ?? [])
    checkpoint(ledger.usage())
    return { count: result.hits.length }
  })

  async function invoke(input: Parameters<typeof tool.call>[0]) {
    const permission = await tool.checkPermissions(input, context)
    if (permission.behavior !== 'allow') throw Error('Research denied')
    return (await tool.call(input, context)).data
  }

  async function recheck(rows: Quote[], dispatch = false) {
    guard()
    try {
      await options.renew?.()
      const permissions = workflowPermissions()
      if (!permissions.verify || dispatch && !permissions.agent) {
        reason('not-authorized')
        throw Error('Permission changed')
      }
      for (const { ref } of rows) await invoke({ action: 'verify', digest: ref.digest })
      guard()
    } catch (error) {
      invalidation.abort()
      throw error
    }
  }

  async function admit(stage: ModelStage) {
    if (trial) return null
    if (!report.evidence.length) { reason('no-evidence'); return null }
    if (!input.model || !model || input.model.id !== model.id) { reason('no-model'); return null }
    if (!workflowPermissions().agent) {
      reason('not-authorized')
      return null
    }
    sent = allowedQuotes(input, readers?.privateIds ?? [], report.evidence)
    if (!sent.length) { reason('not-authorized'); return null }
    if (stage !== 'propose' && !report.candidates.length) return null
    const visible = compareWork(input, queries, sent, [])
    const conflicts = visible.conflicts.flatMap(c => c.links)
    if (stage === 'dispute' && !needsRecheck(report.candidates, conflicts)) return null
    const data = packet(stage, input, sent, report.candidates, conflicts,
      stage === 'dispute' ? index => report.evidence[index]?.ref.digest : undefined,
      readers?.uncertainNotation)
    const included = [...data.lookup.values()].flat()
    recordLimits(sent, included)
    sent = included
    const key = fingerprint(workflowCacheKey(fingerprint(data.request), {
      model: model.id, digests: sent.map(row => row.ref.digest),
    }, previous))
    // At most six proposals enter a review. Try the full request first.
    // Smaller packets keep the full evidence and remove one lower-priority
    // candidate at a time. The subset is part of the journal identity.
    const order = data.reviewIds.size > 1
      ? reviewOrder(report.candidates.filter(item => data.reviewIds.has(item.id)), conflicts) : []
    const smaller = order.slice(1).map((_, i) => {
      const ids = order.slice(0, -1 - i)
      const subset = fingerprint(key, ids)
      return { key: subset, get: () => ({ key: subset, data: limitReview(data, ids) }) }
    })
    const full = { key, data }
    previous = key
    if (journal?.results.size) {
      const cached = [{ key, get: () => full }, ...smaller].find(row => journal.results.has(row.key))
      const result = cached && journal.results.get(cached.key)?.result
      if (cached && typeof result === 'string') {
        await recheck(sent, true)
        if (applyResponse(result, cached.get().data, report, input)) {
          previous = cached.key
          if (cached.key !== key) reason('budget')
          ledger.replay()
          return { replayed: true }
        }
      }
    }
    if (!ledger.available()) { reason('budget'); return null }
    pending = { key, stage, current: full, smaller: smaller.map(row => row.get) }
    return { key, replayed: false }
  }

  function recordLimits(permitted: Quote[], included: Quote[]) {
    if (included.length >= permitted.length) return
    for (const coverage of view.coverage) {
      if (!coverage.gaps.includes('limit') && permitted.some(row => row.ref.kind === coverage.kind && !included.includes(row))) {
        coverage.gaps.push('limit')
      }
    }
  }

  try {
    const outcome = await executeWorkflowScript({
      vmScript, runId, workflowName: meta.name, toolUseContext: context, shared,
      args: { kinds, strategy: input.strategy },
      canUseTool: async () => ({
        behavior: 'deny', message: 'General tools disabled', decisionReason: { type: 'other', reason: 'Evidence only' },
      }),
      onProgress(event) {
        if (!current()) return
        updateWorkflowProgressBatch(runId, [event], setAppState)
        if (event.type === 'workflow_phase') {
          view.stage = event.title as Stage
          checkpoint(ledger.usage())
        }
      },
      onAgentController(key, active) {
        if (active) task.agentControllers?.set(key, active)
        else task.agentControllers?.delete(key)
      },
      // Fixed native operations only. Never resolve nested workflows by a user- or project-controlled name.
      async runNestedWorkflow(action, arg) {
        guard()
        if (action === 'search') return shared.limiter(() => invoke({ action, kind: arg as Kind }))
        if (action === 'compare') {
          for (const kind of kinds) for (const hit of found.get(kind)!.hits) index.set(hit.ref.digest, hit)
          options.evidenceSnapshot?.(fingerprint([...index.keys()]))
          const evidence = [...index.values()]
          if (trial) {
            const sample = evidence[0]
            if (evidence.length !== 1 || sample?.ref.kind !== 'artifact' || sample.ref.start !== 0 ||
                sample.ref.end !== input.materials[0]!.text.length) throw Error('Incomplete trial source')
            await recheck(evidence)
            report = {
              question: input.question, subquestions: [], queries: [], evidence, works: [],
              conflicts: [], gaps: [], combinations: [], candidates: [],
              localTrial: evaluateLocalTrial(trial, sample.quote),
            }
          } else report = compareWork(input, queries, evidence, view.coverage)
          if (input.exploration) {
            const permitted = allowedQuotes(input, readers?.privateIds ?? [], evidence)
            exploration = createExploration({
              input, report, permitted, runId, deadline, journal, model, ledger, reason, guard, recheck,
              notation: readers?.uncertainNotation,
              agentAllowed: workflowPermissions().agent,
              progress(steps) {
                if (!current()) return
                view.exploration = steps
                checkpoint(ledger.usage())
              },
            })
            recordLimits(permitted, exploration.included)
          }
          return true
        }
        if (action === 'branches' && exploration) return exploration.jobs(arg as Parameters<typeof exploration.jobs>[0])
        if (action === 'admit') return admit(arg as ModelStage)
        if (action === 'retry') {
          if (!pending || pending.stage !== arg || pending.delayMs === undefined || !ledger.available()) return false
          if (pending.delayMs >= deadline - Date.now()) return false
          if (pending.delayMs) await sleep(pending.delayMs, signal)
          guard()
          return Date.now() < deadline && ledger.available()
        }
        if (action === 'finish') {
          await recheck(report.evidence)
          finishReport(report, language)
          return { complete: true }
        }
        throw Error('Unexpected research step')
      },
      async runAgentImpl({ prompt, abortController, onAgentId, workflow }) {
        guard()
        // On resume a previously missing branch can occupy a cached reviewer's
        // ordinal. Include the trusted VM task key to keep authors distinct.
        const agentId = runId + '-' + workflow!.agentIndex + (exploration ? '-' + prompt : '')
        onAgentId(agentId)
        if (exploration) return exploration.run(prompt, agentId, AbortSignal.any([signal, abortController.signal]))
        if (!model || !pending || prompt !== pending.key) throw Error('Unknown dispatch')
        const before = ledger.usage().modelCalls
        const tokens = ledger.usage().modelTokens
        const response = (ok: boolean, retry = false) => ({
          agentId, tokens: ledger.usage().modelTokens - tokens, toolCalls: 0, value: { ok, retry },
        })
        try {
          let result = await ledger.send(model, pending.current.data.request, () => recheck(sent, true), abortController.signal)
          guard()
          // Shrink only a preflight rejection. A billed attempt, cancellation,
          // revoked grant or transport error never buys another physical call.
          while (result.reason === 'budget' && pending.smaller.length && ledger.available() &&
              ledger.usage().modelCalls === before) {
            reason('budget')
            pending.current = pending.smaller.shift()!()
            previous = pending.current.key
            result = await ledger.send(model, pending.current.data.request, () => recheck(sent, true), abortController.signal)
            guard()
          }
          const { key, data } = pending.current
          if (result.reason) {
            reason(result.reason)
            return response(false)
          }
          if (!result.result || !applyResponse(result.result, data, report, input)) {
            reason('invalid-result')
            return response(false)
          }
          journal?.results.set(key, { agentId, result: result.result })
          return response(true)
        } catch (error) {
          guard()
          if (view.reasons.some(r => r === 'stale' || r === 'unavailable' || r === 'not-authorized')) throw Error('Source invalidated')
          reason('model-failed')
          if (!(error instanceof RetryableModelError) || abortController.signal.aborted) return response(false)
          pending.delayMs = error.delayMs
          return response(false, ledger.available())
        }
      },
    })
    if (controller.signal.aborted) {
      view.status = 'stopped'
      if (!view.reasons.includes('deadline')) reason('cancelled')
    } else if (!current() || outcome.error || outcome.failures.length || !outcome.result) {
      view.status = 'failed'
      if (!view.reasons.includes('stale')) reason('unavailable')
    } else {
      view.status = 'completed'
      view.report = report!
      if (exploration) view.exploration = exploration.steps()
    }
    view.usage = {
      ...ledger.usage(), networkRequests: (options.prior?.networkRequests ?? 0) + (readers?.networkRequests() ?? 0),
    }
    return view
  } finally {
    clearTimeout(timeout)
    parent.removeEventListener('abort', abort)
    controller.abort()
    task.agentControllers?.clear()
  }
}
