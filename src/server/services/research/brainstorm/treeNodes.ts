import { isDeepStrictEqual } from 'node:util'
import type { EvidenceLink } from '../../../../shared/research.js'
import { researchLanguage } from '../../../../shared/researchLanguage.js'
import {
  branchInputs, dependentNodes, excludedNodes, treeLimits, treePath, type ResearchNode, type ResearchTree, type TreeCommand,
} from '../../../../shared/researchTree.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import type { Quote, RunView } from './contracts.js'
import { changeResources } from './resources.js'

export function changed(): never {
  throw ApiError.conflict('Research project changed')
}

export function appendNode(tree: ResearchTree, parent: ResearchNode, values: Pick<ResearchNode, 'text' | 'kind' | 'status'> & Partial<ResearchNode>) {
  const row: ResearchNode = { id: crypto.randomUUID(), parentId: parent.id, createdAt: Date.now(), evidence: [], ...values }
  tree.nodes.push(row)
  return row
}

// Revisions append a new path. Never erase earlier reasoning, results or the rejected attempt.
function invalidate(tree: ResearchTree, start: string) {
  const affected = dependentNodes(tree, node => node.id === start)
  for (const node of tree.nodes) {
    if (affected.has(node.id) && node.kind !== 'question') {
      node.outdated = true
      node.shared = false
    }
  }
}

function describe(view: RunView) {
  const { runId, workflowRunId, revision, status, stage, reasons, report, usage, budget } = view
  return {
    runId, workflowRunId, revision, status: status === 'revoked' ? 'blocked' as const : status,
    stage, reasons, modelCalls: usage.modelCalls, modelTokens: usage.modelTokens,
    reservedTokens: usage.reservedTokens, concurrency: budget.concurrency, budget,
    evidence: report?.evidence.map(({ ref }) => ref) ?? [],
    ...(report?.localTrial && { trial: report.localTrial }),
  }
}

// Compare the full saved receipt, including the charged usage of a resumed
// run. The status and revision alone may be identical after a second stop.
export function treeRunUpdate(saved: ResearchTree['runs'][number], view: RunView) {
  const next = describe(view)
  return isDeepStrictEqual(saved, next) ? undefined : next
}

export function containsPassage(text: string, quote: string) {
  const value = quote.trim()
  return !!value && (value.length >= 8 || text.trim() === value) && text.includes(value)
}

// A review may need to repeat an observation verbatim. Store the locator instead of
// turning the notebook into a second copy of the selected documents.
export function referencePassages(node: ResearchNode, evidence: Quote[]) {
  if (!node.text || node.excerpts || !evidence.length) return
  const anchors = new Map<string, string>()
  for (const { quote, ref } of evidence) {
    if (containsPassage(node.text, quote)) anchors.set(quote.trim(), ref.digest)
  }
  if (!anchors.size) return
  const refs = [...anchors].sort(([a], [b]) => b.length - a.length)
  const hits: { at: number; digest: string }[] = []
  let next = ''
  for (let i = 0; i < node.text.length;) {
    const match = refs.find(([value]) => node.text.startsWith(value, i))
    if (!match) { next += node.text[i++]; continue }
    hits.push({ at: next.length, digest: match[1] })
    next += '\uFFFC'
    i += match[0].length
  }
  node.text = next
  node.excerpts = hits
}

export function resolvePassages(node: ResearchNode, checked: ReadonlyMap<string, string>) {
  if (!node.excerpts) return true
  let result = ''
  let index = 0
  for (const { at, digest } of node.excerpts) {
    const quote = checked.get(digest)?.trim()
    if (!quote || at < index || node.text[at] !== '\uFFFC') return false
    result += node.text.slice(index, at) + quote
    index = at + 1
  }
  node.text = result + node.text.slice(index)
  delete node.excerpts
  return true
}

function attachResults(tree: ResearchTree, job: ResearchNode, view: RunView) {
  const { report, runId } = view
  if (!report || view.status !== 'completed') return
  const known = new Set(report.evidence.map(item => item.ref.digest))
  referencePassages(job, report.evidence)
  const evidence = report.evidence
  function add(parent: ResearchNode, kind: ResearchNode['kind'], text: string, status: ResearchNode['status'],
    refs: string[], agentId?: string) {
    if (refs.some(key => !known.has(key))) changed()
    const node = appendNode(tree, parent, {
      kind, text, status, runId, evidence: [...new Set(refs)], ...(agentId && { agentId }),
      ...((job.outdated || parent.outdated && kind !== 'correction') && { outdated: true }),
    })
    referencePassages(node, evidence)
    return node
  }
  if (report.localTrial) {
    const state = report.localTrial.status
    const trial = add(job, 'experiment', report.localTrial.spec.method, state === 'insufficient' ? 'blocked' : 'completed', [...known])
    if (state !== 'met') add(trial, 'correction', '', 'pending', [...known])
    return
  }
  if (view.exploration?.length) {
    const byId = new Map<string, ResearchNode>()
    const supersedes = new Map<string, ResearchNode>()
    const announced = new Map(tree.nodes.filter(n => n.parentId === job.id && n.runId === runId && n.route).map(n => [n.route, n]))
    for (const step of view.exploration) {
      const parent = step.parentId ? byId.get(step.parentId) : job
      if (!parent || byId.has(step.id)) changed()
      // A suggestion, failed repair or unfinished hypothesis is not a
      // replacement. Only a completed review emits a successor conclusion.
      const replaced = step.kind === 'correction' && parent.kind === 'conclusion' && step.status !== 'blocked'
        ? parent : step.parentId && supersedes.get(step.parentId)
      if (replaced) {
        if (step.kind === 'conclusion') replaced.outdated = true
        else supersedes.set(step.id, replaced)
      }
      const active = announced.get(step.id)
      if (active) {
        if (step.kind !== 'direction' || active.parentId !== parent.id) changed()
        active.status = step.status
        if (!active.text) active.text = step.text
        if (step.agentId) active.agentId = step.agentId
        referencePassages(active, evidence)
        byId.set(step.id, active)
        continue
      }
      const row = add(parent, step.kind, step.text, step.status, step.evidence, step.agentId)
      byId.set(step.id, row)
    }
    return
  }
  function links(values: EvidenceLink[]) {
    return values.map(link => link.ref.digest)
  }
  // Ordinary Brainstorm proposals are hypotheses. Reviews and decisions don't turn them into verified results.
  for (const item of report.candidates) {
    const hypothesis = add(job, 'hypothesis', item.statement, item.disputed ? 'disputed' : 'unverified',
      item.edited ? [] : links(item.links))
    hypothesis.decision = item.decision
    if (item.edited) continue
    const { measurement, success, stop, resources, falsification } = item.plan
    const protocol = [measurement, success, stop].join('\n')
    const costed = protocol + '\n' + resources
    // The notebook allows 2,000 characters per node. Keep whole fields.
    const parts = costed.length > 2000 ? [protocol, resources] : [costed]
    for (const part of parts) add(hypothesis, 'plan', part, 'pending', links(item.links))
    add(hypothesis, 'counterexample', item.counterexample + '\n' + falsification, 'unverified', links(item.links))
    for (const critique of item.critiques) add(hypothesis, 'review', critique, item.disputed ? 'disputed' : 'unverified', links(item.links))
  }
  if (!report.candidates.length) {
    for (const question of report.subquestions.filter(text => text !== report.question)) add(job, 'direction', question, 'pending', [])
  }
}

export function announceDirections(tree: ResearchTree, view: RunView) {
  const job = tree.nodes.find(n => n.runId === view.runId && n.kind === 'run')
  if (job?.status !== 'running' || tree.nodes.some(n => n.runId === view.runId && n.route)) return false
  let added = false
  for (const step of view.exploration ?? []) {
    if (step.kind !== 'direction' || step.parentId) continue
    // A stable slot is enough to let people annotate the branch while the model is
    // working. Release generated text only after final source checks have succeeded.
    appendNode(tree, job, { kind: 'direction', runId: view.runId, route: step.id, text: '', status: 'pending',
      ...(job.outdated && { outdated: true }) })
    added = true
  }
  return added
}

export function finishTreeRun(tree: ResearchTree, view: RunView) {
  const index = tree.runs.findIndex(row => row.runId === view.runId)
  const job = tree.nodes.find(row => row.kind === 'run' && row.runId === view.runId)
  if (index === -1 || !job || job.status === 'completed') return false
  // Schema parsing may reorder fields. A read-only refresh must not advance
  // the revision and invalidate a pending resume or a user's edit.
  const info = treeRunUpdate(tree.runs[index]!, view)
  if (!info) return false
  tree.runs[index] = info
  job.status = info.status
  job.runRevision = info.revision
  job.evidence = info.evidence.map(ref => ref.digest)
  if (info.status !== 'completed') {
    for (const node of tree.nodes) if (node.runId === view.runId && node.route) node.status = info.status
  }
  attachResults(tree, job, view)
  return true
}

// A failed data check needs a new method even when the scheduler reports success.
// Keep these suggestions separate from the job record and from automatic dispatch.
const repair = {
  leakage: {
    zh: '按空间块重新划分训练集和测试集。先确认两组没有重复样本和空间块，再比较各区域、各类别的错误数。',
    'zh-TW': '按空間區塊重新劃分訓練集和測試集。先確認兩組沒有重複樣本和空間區塊，再比較各區域、各類別的錯誤數。',
    en: 'Split training and test data by spatial block. Check that neither samples nor blocks overlap before comparing errors by region and class.',
    jp: '空間ブロックごとに訓練用とテスト用に分け直します。サンプルとブロックに重複がないことを確認し、地域別・クラス別に誤りを比較します。',
    kr: '공간 블록별로 훈련 및 테스트 데이터를 다시 나눕니다. 표본과 블록이 겹치지 않는지 확인한 후 지역과 클래스별 오류를 비교합니다.',
  },
  incomplete: {
    zh: '按站点和季节核对缺测。对齐时间与单位，比较相同观测样本上的误差，并说明未覆盖的范围。',
    'zh-TW': '按測站和季節核對缺測。對齊時間與單位，比較相同觀測樣本上的誤差，並說明未涵蓋的範圍。',
    en: 'Inspect missing pairs by station and season. Align times and units, compare errors on the same observations and report coverage gaps.',
    jp: '観測点と季節ごとに欠測を確認します。時刻と単位をそろえ、同じ観測で誤差を比較し、対象外の範囲を明記します。',
    kr: '관측소와 계절별 결측치를 확인합니다. 시각과 단위를 맞추고 동일한 관측 자료로 오차를 비교한 뒤 누락 범위를 기록합니다.',
  },
  failed: {
    zh: '核对原作业的退出码、日志、输入版本和资源用量。定位失败步骤后，用小样本验证修正方案。',
    'zh-TW': '核對原作業的結束代碼、日誌、輸入版本和資源用量。定位失敗步驟後，用小樣本驗證修正方案。',
    en: 'Check the original job’s exit code, logs, input version and resource use. Isolate the failing step and test the fix on a small sample.',
    jp: '元のジョブの終了コード、ログ、入力バージョン、資源使用量を確認します。失敗した手順を特定し、少量のデータで修正を検証します。',
    kr: '원래 작업의 종료 코드, 로그, 입력 버전 및 자원 사용량을 확인합니다. 실패한 단계를 찾아 소량의 표본으로 수정안을 검증합니다.',
  },
}

function recordExperiment(tree: ResearchTree, parent: ResearchNode, command: Extract<TreeCommand, { action: 'resources' }>) {
  const { input, language = researchLanguage(tree.question, 'en') } = command
  if (input.type === 'reserve' && (parent.outdated || excludedNodes(tree, true).has(parent.id))) changed()
  const { state, record } = changeResources(tree.resources, input, { treeId: tree.id, nodeId: parent.id, now: Date.now() })
  tree.resources = state
  if (!record) return
  // Settle late jobs, but never resurrect a path superseded while they were running.
  const stale = parent.outdated || tree.nodes.some(n => n.ticketId === record.ticketId && n.outdated)
  const experiment = appendNode(tree, parent, { kind: 'experiment', ...record, ...(stale && { outdated: true }) })
  if (stale || record.status !== 'blocked') return
  const outcome = state.tickets.find(t => t.plan.ticketId === record.ticketId)?.receipt?.outcome
  const invalidData = outcome === 'leakage' || outcome === 'incomplete'
  // A receipt can arrive before the terminal record. Never fork again on settlement.
  const reason = input.type === 'receipt' && invalidData ? outcome :
    input.type === 'finish' && input.status === 'failed' && !invalidData ? 'failed' : undefined
  if (reason) appendNode(tree, experiment, { kind: 'correction', status: 'pending', text: repair[reason][language] })
}

export function editTree(tree: ResearchTree, input: TreeCommand, run?: RunView | (() => RunView), sources: Quote[] = []) {
  const path = treePath(tree, input.nodeId)
  const parent = path.at(-1)
  if (!parent || tree.revision !== input.expectedRevision) changed()
  switch (input.action) {
    case 'add': {
      // A second alternative from historical evidence must not retire the first
      // correction. Correct the live alternative itself to replace it instead.
      if (input.kind === 'correction' && !parent.outdated) invalidate(tree, parent.id)
      const note = appendNode(tree, parent, {
        kind: input.kind, status: 'unverified', text: input.text, required: input.required,
        ...(parent.outdated && input.kind !== 'correction' && { outdated: true }),
      })
      referencePassages(note, sources)
      if (note.excerpts) note.evidence = [...new Set(note.excerpts.map(hit => hit.digest))]
      return
    }
    case 'flag':
      if (input.name === 'shared' && input.value && (parent.outdated || parent.decision === 'reject' || !parent.text)) changed()
      parent[input.name] = input.value
      return
    case 'decide':
      parent.decision = input.decision
      if (input.decision === 'reject') parent.shared = false
      return
    case 'resources':
      return recordExperiment(tree, parent, input)
    case 'resume': {
      if (parent.kind !== 'run' || parent.runId !== input.runId || excludedNodes(tree, true).has(parent.id) ||
        parent.outdated || typeof run !== 'function' || !['failed', 'stopped'].includes(parent.status)) changed()
      const job = run()
      if (job.runId !== input.runId || job.status !== 'running' || !finishTreeRun(tree, job)) changed()
      return
    }
    case 'explore':
    case 'attach': {
      const inputs = input.action === 'explore' ? input.context : []
      if (input.action === 'explore') {
        const available = new Set(branchInputs(tree, parent.id).map(n => n.id))
        if (parent.outdated || excludedNodes(tree, true).has(parent.id) || inputs.some(id => !available.has(id))) changed()
      }
      const prior = input.action === 'attach' ? tree.runs.find(row => row.runId === input.runId) : undefined
      if (!prior && tree.runs.length >= treeLimits.runs) throw new ApiError(507, 'Project full')
      const view = typeof run === 'function' ? run() : run
      if (!view || !prior && tree.runs.some(r => r.runId === view.runId)) changed()
      if (input.action === 'attach' && (view.runId !== input.runId || view.revision !== input.runRevision ||
          view.status !== 'completed' || !view.report)) changed()
      const info = describe(view)
      if (prior) {
        // A human review changes the report, not its materials or the model bill.
        // Supersede the linked path at its original parent, including downstream uses.
        const previous = tree.nodes.filter(n => n.kind === 'run' && n.runId === view.runId).at(-1)
        if (!previous || previous.parentId !== parent.id || prior.status !== 'completed' ||
          info.revision <= prior.revision || info.workflowRunId !== prior.workflowRunId ||
          info.modelCalls !== prior.modelCalls || info.modelTokens !== prior.modelTokens ||
          info.evidence.length !== prior.evidence.length ||
          info.evidence.some((ref, i) => ref.digest !== prior.evidence[i]?.digest)) changed()
        previous.runRevision = prior.revision
        invalidate(tree, previous.id)
        Object.assign(prior, info)
      } else {
        tree.runs.push(info)
      }
      const job = appendNode(tree, parent, {
        kind: 'run', text: input.action === 'explore' ? input.question : view.report!.question,
        runId: view.runId, runRevision: view.revision, status: info.status, context: inputs,
        ...(parent.outdated && { outdated: true }),
        evidence: info.evidence.map(ref => ref.digest),
      })
      // Announce the user's own directions as soon as the job commits. The workflow
      // updates these same nodes, preserving notes or corrections added while it runs.
      if (input.action === 'explore') {
        referencePassages(job, sources)
        input.directions.forEach((text, i) => {
          const active = appendNode(tree, job, { kind: 'direction', text, status: 'pending', runId: view.runId, route: 'd' + (i + 1) })
          referencePassages(active, sources)
        })
      }
      attachResults(tree, job, view)
    }
  }
}
