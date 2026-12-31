import {
  allowsTreeModel, branchInputs, dependentNodes, type ResearchTree, type TreeCommand, type TreeCreate, type TreeView,
} from '../../../../shared/researchTree.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import type { TreeTranslation } from '../../../../shared/researchTreeLanguage.js'
import type { Access } from './access.js'
import { fingerprint } from './artifacts.js'
import { runInput, type Quote, type RunInput, type RunView } from './contracts.js'
import { denied } from './project.js'
import type { BrainstormTask } from './task.js'
import type { ResearchTrees } from './tree.js'
import { changed, containsPassage, resolvePassages, treeRunUpdate } from './treeNodes.js'
import { translateNode } from './treeTranslation.js'

type Session = { access: Access; tasks: Map<string, BrainstormTask> }
type ResearchOperations = {
  inspect(runId: string): Promise<RunView>
  recover(receiptOwner: string, runId: string): RunView | undefined
  prepare(input: RunInput, onSettled: (view: RunView) => void): BrainstormTask
  resume(task: BrainstormTask, requestId: string): BrainstormTask
  start(task: BrainstormTask): void
}

type Explore = Extract<TreeCommand, { action: 'explore' }>

function exploration(access: Access, input: Explore, seed?: BrainstormTask) {
  if (seed && (seed.view.status !== 'completed' || !seed.view.report || seed.view.report.localTrial)) changed()
  // A saved notebook is not a new source grant. Reuse only the exact, still live selection.
  const baseline = seed?.input
  if (input.modelId && (input.modelId !== access.project.model?.id ||
    baseline && baseline.model?.id !== input.modelId)) denied()
  if (!input.modelId && (input.calls || input.tokens)) throw ApiError.badRequest('Unexpected model budget')
  const parsed = runInput.safeParse({
    requestId: input.requestId, question: input.question, language: input.language, strategy: 'dispute',
    chosen: baseline?.chosen ?? { online: false }, materials: baseline?.materials ?? [],
    paperOverview: baseline?.paperOverview, githubOverview: baseline?.githubOverview,
    model: input.modelId ? baseline?.model ?? { id: input.modelId, kinds: [], allowPrivate: false } : undefined,
    budget: { calls: input.calls, tokens: input.tokens, seconds: input.seconds, concurrency: input.concurrency },
    exploration: { directions: input.directions },
  })
  if (!parsed.success) throw ApiError.badRequest('Invalid exploration')
  return parsed.data
}

export function openTrees(db: ResearchTrees, { access, tasks }: Session, signal: AbortSignal, ops: ResearchOperations) {
  const { principal, scopeId, projectKey } = access.project
  const owner = fingerprint('research-notebook', principal, projectKey, scopeId)
  function guard() {
    signal.throwIfAborted()
    access.guard()
  }

  function reconcile(id: string) {
    let tree = db.get(owner, id)
    for (const run of tree.runs) {
      const { runId, status, receiptOwner } = run
      if (status === 'completed') continue
      const job = tasks.get(runId)
      if (job && job.view.status !== 'running' && treeRunUpdate(run, job.view)) {
        tree = db.finish(owner, id, job.view)
      }
      if (!job && status === 'running' && receiptOwner) {
        const lost = ops.recover(receiptOwner, runId)
        if (lost) tree = db.finish(owner, id, lost)
      }
    }
    return tree
  }

  async function project(tree: ResearchTree): Promise<TreeView> {
    guard()
    const sources: Record<string, string> = {}
    const unavailable = new Set<string>()
    const localOnly = new Set<string>()
    const active: TreeView['active'] = []
    const resumable: TreeView['resumable'] = []
    const wanted = new Set(tree.runs.flatMap(run => run.evidence.map(ref => ref.digest)))
    const quotes = new Map<string, string>()
    // Rebind a lost material only on exact edition/position/digest equality under a live grant.
    // Never contact a private GitHub source merely to open a project.
    const checked = new Map<string, BrainstormTask>()
    for (const [runId, task] of [...tasks].reverse()) {
      const { report, status } = task.view
      if (!report || status !== 'completed' || !report.evidence.some(q => wanted.has(q.ref.digest))) continue
      if (task.input.chosen.online && task.input.chosen.github?.sourceIds.length) continue
      try {
        await task.read(signal)
        guard()
        if (tasks.get(runId) !== task) continue
        checked.set(runId, task)
        for (const { ref, quote } of report.evidence) {
          if (wanted.delete(ref.digest)) {
            sources[ref.digest] = runId
            quotes.set(ref.digest, quote)
          }
        }
      } catch { guard() }
    }
    for (const run of tree.runs) {
      delete run.receiptOwner
      const task = tasks.get(run.runId)
      // A fast local run may have settled while we rechecked a different source.
      // Re-read the new revision and its evidence before returning an idle project.
      if (run.status === 'running' && task && task.view.status !== 'running') {
        return project(db.finish(owner, tree.id, task.view))
      }
      if (task?.view.status === 'running') {
        const { stage, exploration, usage } = task.view
        for (const node of tree.nodes) {
          if (node.runId !== run.runId) continue
          if (node.kind === 'run') node.status = 'running'
          const step = node.route && exploration?.find(item => item.id === node.route)
          if (step) node.status = step.status
        }
        active.push({
          runId: run.runId, stage, started: exploration?.length ?? 0,
          finished: exploration?.filter(n => n.status !== 'running' && n.status !== 'pending').length ?? 0,
          calls: usage.modelCalls, tokens: usage.modelTokens + usage.reservedTokens,
        })
      } else if (task?.resumable && task.input.exploration && !task.input.chosen.online) {
        const { model, budget } = task.input
        const { usage } = task.view
        const calls = Math.max(0, budget.calls - usage.modelCalls)
        const tokens = Math.max(0, budget.tokens - usage.modelTokens - usage.reservedTokens)
        if (!model || calls && tokens) resumable.push({ runId: run.runId, modelId: model?.id, kinds: model?.kinds ?? [], calls, tokens })
      }
      if (run.evidence.some(ref => !sources[ref.digest]) || task && task.view.revision !== run.revision) {
        unavailable.add(run.runId)
        delete run.trial
      }
      if (run.evidence.some(ref => {
        const grant = checked.get(sources[ref.digest]!)?.input.model
        return !grant || !grant.kinds.some(kind => kind === ref.kind)
      })) localOnly.add(run.runId)
    }
    // A source can be revoked while another live owner is being checked.
    guard()
    for (const [key, task] of checked) if (tasks.get(key) !== task) changed()
    // Resolve every locator before publishing any part of a run. A missing quote on
    // its last child must also conceal the job title and its earlier conclusions.
    const missing = new Set<string>()
    const restricted = new Set<string>()
    for (const node of tree.nodes) {
      if (!node.excerpts) continue
      if (node.excerpts.some(part => {
        const source = checked.get(sources[part.digest]!)
        const quote = source?.view.report?.evidence.find(q => q.ref.digest === part.digest)
        return !quote || !source?.input.model?.kinds.some(kind => kind === quote.ref.kind)
      })) {
        restricted.add(node.id)
        if (node.runId) localOnly.add(node.runId)
      }
      if (!resolvePassages(node, quotes)) {
        missing.add(node.id)
        if (node.runId) unavailable.add(node.runId)
      }
    }
    const privateNodes = dependentNodes(tree, n => !!n.ticketId || restricted.has(n.id) || !!n.runId && localOnly.has(n.runId))
    const blocked = dependentNodes(tree, n => missing.has(n.id) || !!n.runId && unavailable.has(n.runId))
    for (const node of tree.nodes) {
      if (node.runId && privateNodes.has(node.id)) localOnly.add(node.runId)
      if (!blocked.has(node.id)) continue
      if (node.runId) unavailable.add(node.runId)
      node.shared = false
      if (!node.runId && !missing.has(node.id)) continue
      node.text = ''
      delete node.excerpts
      node.status = 'blocked'
    }
    for (const run of tree.runs) if (unavailable.has(run.runId)) delete run.trial
    const reusable = [...checked].flatMap(([runId, task]) => {
      if (task.view.report?.localTrial) return []
      const model = task.input.model
      return [{ runId, modelId: model?.id, kinds: model?.kinds ?? [] }]
    })
    const ready = resumable.filter(run => !unavailable.has(run.runId) && !(run.modelId && localOnly.has(run.runId)))
    return { ...tree, active, sources, reusable, resumable: ready, unavailable: [...unavailable], localOnly: [...localOnly] }
  }

  return {
    list() { guard(); return db.list(owner) },
    async create(input: TreeCreate) { guard(); return project(db.create(owner, input)) },
    async get(id: string) { guard(); return project(reconcile(id)) },
    async translate(id: string, input: TreeTranslation) {
      guard()
      return translateNode(access, signal, input, async () => {
        const view = await project(db.get(owner, id))
        const node = view.nodes.find(row => row.id === input.nodeId)
        if (!node || db.get(owner, id).revision !== input.expectedRevision) changed()
        // A pasted excerpt retains the same grants as the source it came from.
        for (const key of new Set(Object.values(view.sources))) {
          const task = tasks.get(key)
          if (!task?.view.report) changed()
          for (const { quote, ref } of task.view.report.evidence) {
            if (view.sources[ref.digest] !== key) continue
            const grant = task.input.model
            if ((!grant || grant.id !== input.modelId || !grant.kinds.some(kind => kind === ref.kind)) &&
                (node.evidence.includes(ref.digest) || containsPassage(node.text, quote))) changed()
          }
        }
        return view
      })
    },
    async update(id: string, input: TreeCommand) {
      guard()
      let attach: RunView | undefined
      let prepare: (() => RunView) | undefined
      let next: BrainstormTask | undefined
      let sources: Quote[] | undefined
      if (input.action === 'attach') {
        attach = await ops.inspect(input.runId)
      } else if (input.action === 'resume') {
        const view = await project(reconcile(id))
        prepare = () => {
          // Check live dependencies again at dispatch. Keep this inside the write
          // callback so replay of a completed request still returns its receipt.
          if (!view.resumable.some(run => run.runId === input.runId && run.modelId === input.modelId)) denied()
          const job = tasks.get(input.runId)
          if (!job?.resumable || job.input.chosen.online || !job.input.exploration ||
            input.modelId !== job.input.model?.id) changed()
          if (input.modelId && !allowsTreeModel(view, input.nodeId, [], job.input.exploration.directions, job.input.question)) denied()
          next = ops.resume(job, input.requestId)
          return next.view
        }
      } else if (input.action === 'explore' || input.action === 'add') {
        const view = await project(reconcile(id))
        sources = [...new Set(Object.values(view.sources))].flatMap(key => {
          const task = tasks.get(key)
          if (!task?.view.report) changed()
          return task.view.report.evidence.filter(q => view.sources[q.ref.digest] === key)
        })
        if (input.action === 'add') {
          guard()
          return project(db.change(owner, id, input, undefined, { sources, receiptOwner: access.owner }))
        }
        const parent = view.nodes.find(n => n.id === input.nodeId)
        if (!parent || parent.runId && view.unavailable.includes(parent.runId)) changed()
        if (input.modelId) {
          if (!allowsTreeModel(view, input.nodeId, input.context, input.directions, input.question) ||
              input.sourceRunId && view.localOnly.includes(input.sourceRunId)) denied()
          // A direction can be prefilled from a sibling, or a passage pasted into
          // the question without selecting a note. Check before reserving a call.
          const fields = [input.question, ...input.directions]
          for (const { quote, ref } of sources) {
            const grant = tasks.get(view.sources[ref.digest]!)?.input.model
            if ((!grant || grant.id !== input.modelId || !grant.kinds.some(kind => kind === ref.kind)) &&
              fields.some(field => containsPassage(field, quote))) denied()
          }
        }
        const available = new Set(branchInputs(view, input.nodeId).map(n => n.id))
        if (input.context.some(key => !available.has(key))) changed()
        const seed = input.sourceRunId ? tasks.get(input.sourceRunId) : undefined
        if (input.sourceRunId) {
          if (!seed || !view.reusable.some(r => r.runId === input.sourceRunId)) changed()
        }
        const request = exploration(access, input, seed)
        prepare = () => {
          next = ops.prepare(request, view => db.finish(owner, id, view))
          return next.view
        }
      }
      guard()
      let value: ResearchTree
      try {
        // Check command identity, project revision and branch pause BEFORE reserving a run.
        // No model or source work starts until the pending node has committed.
        value = db.change(owner, id, input, prepare ?? attach, { sources, receiptOwner: access.owner })
      } catch (error) {
        next?.dispose()
        throw error
      }
      if (next) ops.start(next)
      return project(value)
    },
  }
}
