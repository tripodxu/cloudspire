import type { TreeTranslator as Translate } from './treeLanguage'
import { displayTreeText } from '../../../../../src/shared/researchTreeLanguage'
import { locator } from '@/pages/research/brainstorm/record'
import { currentFindings, excludedNodes, type ResearchNode, type TreeView } from '../../../../../src/shared/researchTree'

export function kindLabel(kind: string, t: Translate) {
  return kind === 'artifact' || kind === 'paper' || kind === 'github' ? t(`research.brainstorm.kind.${kind}`) : kind
}

export function nodeText(node: ResearchNode, tree: TreeView, t: Translate, full = false) {
  if (node.text) {
    const translated = t.translations?.get(node.id)
    if (translated) return full ? translated : translated + ' · ' + t('research.tree.translated')
    return displayTreeText(node, t.language ?? 'en')
  }
  if ((node.runId && tree.unavailable.includes(node.runId)) || (node.status === 'blocked' && node.evidence.length)) return t('research.tree.noSource')
  if (node.route) return t('research.tree.kind.direction') + ' ' + node.route.replace(/^d/, '')
  return node.kind === 'correction' ? t('research.tree.fallback') : t(`research.tree.kind.${node.kind}`)
}

// Terminal job records and receipt imports are siblings. Resolve the repair by
// the original ticket, without assigning its reservation to the new branch.
export function ticketCorrections(tree: TreeView) {
  const tickets = new Map<string, string>()
  const corrections = new Map<string, { id: string; number: number }>()
  for (const [index, row] of tree.nodes.entries()) {
    if (row.ticketId) tickets.set(row.id, row.ticketId)
    if (row.kind !== 'correction' || !row.parentId || row.status !== 'pending' || row.outdated) continue
    const ticket = tickets.get(row.parentId)
    if (ticket) corrections.set(ticket, { id: row.id, number: index + 1 })
  }
  return corrections
}

export function pendingChecks(tree: TreeView) {
  const rejected = excludedNodes(tree)
  // Count the outstanding decision once. Intermediate agent steps still
  // belong in the history, even when their conclusion has been superseded.
  const byId = new Map(tree.nodes.map(node => [node.id, node]))
  const covered = new Set<string>()
  const latest = new Map<string, string>()
  const corrections = ticketCorrections(tree)
  const settled = new Set(tree.resources.tickets.filter(row => row.status === 'cancelled' ||
    (row.status === 'failed' || row.status === 'finished') && corrections.has(row.plan.ticketId)).map(row => row.plan.ticketId))
  for (const node of tree.nodes) {
    if (node.ticketId) latest.set(node.ticketId, node.id)
    if (!node.runId || !node.parentId) continue
    const parent = byId.get(node.parentId)
    if (!parent || node.runId !== parent.runId) continue
    if (node.kind === 'conclusion' && parent.kind === 'review') {
      covered.add(parent.id)
      if (parent.parentId && byId.get(parent.parentId)?.kind === 'hypothesis') covered.add(parent.parentId)
    }
    if (node.kind === 'hypothesis' && (parent.kind === 'direction' || parent.kind === 'correction')) {
      covered.add(parent.id)
    }
    if (parent.kind === 'hypothesis' && ['plan', 'counterexample', 'review'].includes(node.kind)) covered.add(node.id)
    if (parent.kind === 'run' && ['failed', 'stopped', 'blocked'].includes(parent.status)) covered.add(node.id)
  }
  const unavailable = new Set(tree.unavailable)
  return tree.nodes.filter(node => {
    if (node.outdated || rejected.has(node.id) || covered.has(node.id)) return false
    if (node.runId && unavailable.has(node.runId) && node.kind !== 'run') return false
    if (node.ticketId && (latest.get(node.ticketId) !== node.id || settled.has(node.ticketId))) return false
    return ['disputed', 'blocked', 'stopped', 'failed', 'unverified', 'refuted'].includes(node.status) ||
      node.kind === 'correction' && node.status === 'pending'
  })
}

// Render project text as indented literals. User notes and model output cannot add links or HTML.
function literal(text: string) {
  return text.split(/\r\n?|\n/).map(line => '    ' + line).join('\n')
}

export function formatTree(tree: TreeView, t: Translate) {
  const ids = new Map(tree.nodes.map((n, i) => [n.id, i + 1]))
  const badge = (node: ResearchNode) => [
    '#' + ids.get(node.id), t(`research.tree.kind.${node.kind}`), t(`research.tree.status.${node.status}`),
    node.outdated && t('research.tree.outdated'), node.required && t('research.tree.required'),
    node.shared && t('research.tree.shared'), node.paused && t('research.tree.paused'), node.priority && t('research.tree.priority'),
    node.decision && t(`research.brainstorm.decision.${node.decision}`),
  ].filter(Boolean).join(' · ')
  const body = (node: ResearchNode) => literal(node.text || nodeText(node, tree, t))
  const out = ['# ' + t('research.tree.title'), literal(tree.question),
    literal([tree.id, 'v' + tree.revision, new Date(tree.updatedAt).toISOString()].join(' · '))]
  for (const [title, nodes] of [[t('research.tree.findings'), currentFindings(tree)], [t('research.tree.needsReview'), pendingChecks(tree)]] as const) {
    out.push('## ' + title + ' (' + nodes.length + ')')
    for (const node of nodes) out.push(badge(node), body(node))
  }
  out.push('## ' + t('research.tree.history'))
  for (const node of tree.nodes) {
    out.push('### ' + badge(node) + (node.parentId ? ' ← #' + ids.get(node.parentId) : ''), body(node))
    const meta = [
      node.id, new Date(node.createdAt).toISOString(), node.runRevision && 'v' + node.runRevision,
      node.runId && t('research.tree.run') + ' · ' + node.runId,
      node.agentId && t('research.tree.agent') + ' · ' + node.agentId, node.ticketId,
      node.context?.length && node.context.map(id => '#' + ids.get(id)).join(', '),
    ].filter(Boolean).join(' · ')
    out.push(literal([meta, ...node.evidence].join('\n')))
  }
  for (const run of tree.runs) {
    const { evidence, ...trace } = run
    out.push('## ' + t('research.tree.study') + ' · ' + run.runId, literal(JSON.stringify(trace, null, 2)))
    for (const ref of evidence) out.push(literal([ref.digest, ref.kind, locator({ ref })].join('\n')))
  }
  out.push('## ' + t('research.tree.resources'), literal(JSON.stringify(tree.resources, null, 2)))
  return out.join('\n\n') + '\n'
}
