import type { SetAppState } from '../../../../Task.js'
import type { ToolUseContext } from '../../../../Tool.js'
import type { EvidenceRef, ResearchSelection } from '../../../../shared/research.js'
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
import { compareWork } from './analysis.js'
import { createArtifacts, fingerprint, researchQueries } from './artifacts.js'
import { createBudget, emptyUsage } from './budget.js'
import {
  localTrialFor, type Kind, type Quote, type Reason, type Report, type RunInput, type RunView, type Stage, type Usage,
} from './contracts.js'
import {
  allowedQuotes, applyResponse, finishReport, needsRecheck, packet,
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
  const trial = localTrialFor(input)
  const definition = options.definition ?? brainstormDefinition
  if (!trustedBrainstorm(definition) || !selection.brainstorm || !options.current() || !areWorkflowsEnabled()) {
    throw Error('Brainstorm unavailable')
  }
  const prepared = prepareWorkflowScript(definition.script)
  if (!prepared.ok) throw Error('Invalid workflow')
  const { meta, vmScript } = prepared
  const state = getDefaultAppState()
  const { policy, search } = workflowPermissions()
  if (!search) throw Error('Workflow permission denied')

  // Use an isolated LocalWorkflowTask. The ordinary CLI task registry publishes SDK events
  // and transcript notifications, neither of which may receive this private run's arguments.
  const task = registerWorkflowTask({
    taskId: runId, workflowRunId: runId, script: definition.script, summary: meta.description,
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
  const signal = controller.signal
  const current = () => !parent.aborted && !signal.aborted && options.current()
  parent.addEventListener('abort', abort, { once: true })
  if (parent.aborted) abort()
  function reason(value: Reason) {
    if (!view.reasons.includes(value)) view.reasons.push(value)
  }
  function checkpoint(usage: Usage) {
    view.usage = { ...usage, networkRequests: (options.prior?.networkRequests ?? 0) + (readers?.networkRequests() ?? 0) }
    options.checkpoint?.({ ...view, reasons: [...view.reasons] })
  }
  function guard() {
    signal.throwIfAborted()
    if (!current()) throw Error('Authorization lost')
  }
  const ledger = createBudget({
    scopeId, selection, signal, current, input, prior: view.usage, checkpoint,
  })
  const queries = trial ? [trial.method] : researchQueries(input.question)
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
  let pending: { key: string; stage: ModelStage; data: ReturnType<typeof packet>; delayMs?: number } | undefined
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
          return { ...row, upstream, title: row.overview ? overviewTitle[kind][input.language] + ' · ' + title : title }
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
    await options.renew?.()
    const permissions = workflowPermissions()
    if (!permissions.verify || dispatch && !permissions.agent) {
      reason('not-authorized')
      throw Error('Permission changed')
    }
    for (const { ref } of rows) await invoke({ action: 'verify', digest: ref.digest })
    guard()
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
    if (included.length < sent.length) {
      for (const coverage of view.coverage) {
        if (!coverage.gaps.includes('limit') && sent.some(row => row.ref.kind === coverage.kind && !included.includes(row))) {
          coverage.gaps.push('limit')
        }
      }
    }
    sent = included
    const key = fingerprint(workflowCacheKey(fingerprint(data.request), {
      model: model.id, digests: sent.map(row => row.ref.digest),
    }, previous))
    previous = key
    const cached = journal?.results.get(key)?.result
    if (typeof cached === 'string') {
      await recheck(sent, true)
      if (applyResponse(cached, data, report, input)) {
        ledger.replay()
        return { replayed: true }
      }
    }
    if (!ledger.available()) { reason('budget'); return null }
    pending = { stage, key, data }
    return { key, replayed: false }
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
          return true
        }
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
          finishReport(report, input.language)
          return { complete: true }
        }
        throw Error('Unexpected research step')
      },
      async runAgentImpl({ prompt, abortController, onAgentId, workflow }) {
        guard()
        if (!model || !pending || prompt !== pending.key) throw Error('Unknown dispatch')
        const { key, data } = pending
        const agentId = runId + '-' + workflow!.agentIndex
        const tokens = ledger.usage().modelTokens
        onAgentId(agentId)
        const response = (ok: boolean, retry = false) => ({
          agentId, tokens: ledger.usage().modelTokens - tokens, toolCalls: 0, value: { ok, retry },
        })
        try {
          const result = await ledger.send(model, data.request, () => recheck(sent, true), abortController.signal)
          guard()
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
    if (signal.aborted) {
      view.status = 'stopped'
      if (!view.reasons.includes('deadline')) reason('cancelled')
    } else if (!current() || outcome.error || outcome.failures.length || !outcome.result) {
      view.status = 'failed'
      if (!view.reasons.includes('stale')) reason('unavailable')
    } else {
      view.status = 'completed'
      view.report = report!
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
