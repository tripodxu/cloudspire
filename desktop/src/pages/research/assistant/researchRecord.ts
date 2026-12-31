import type { BrainstormClient, RunView } from '@/pages/research/brainstorm/client'
import type { TreeView } from '../../../../../src/shared/researchTree'
import type { TreeIndex } from './intent'

function indexOf(tree: TreeView): TreeIndex {
  return { id: tree.id, nodeIds: tree.nodes.map(node => node.id) }
}

// Only the tree service can turn a completed receipt into evidence and findings.
// Never put a PDF path, file contents or transcript in a fabricated tree node.
export class ResearchRecord {
  private index?: TreeIndex
  private initial?: { requestId: string; question: string }
  private tail = Promise.resolve()

  constructor(private readonly client: BrainstormClient, private readonly signal: AbortSignal) {}

  get current() { return this.index }

  record(runs: RunView[], question?: string) {
    const result = this.tail.then(() => this.write(runs, question))
    this.tail = result.then(() => {}, () => {})
    return result
  }

  private async write(runs: RunView[], question?: string) {
    const completed = runs.filter(view => view.status === 'completed' && view.report)
    const title = question || completed[0]?.report?.question
    if (!title) return this.index
    this.signal.throwIfAborted()
    this.initial ??= { requestId: crypto.randomUUID(), question: title }
    let tree = this.index ? await this.client.tree(this.index.id) : await this.client.createTree(this.initial)
    this.signal.throwIfAborted()
    const root = tree.nodes[0]
    if (!root || root.kind !== 'question' || tree.question !== this.initial.question) throw new Error('Research project changed')
    this.index = indexOf(tree)
    for (const view of completed) {
      this.signal.throwIfAborted()
      if (!this.client.current(view.runId)) throw new Error('Research receipt expired')
      const previous = tree.runs.find(row => row.runId === view.runId)
      if (previous && previous.revision >= view.revision) continue
      const updated = await this.client.tree(tree.id, {
        requestId: crypto.randomUUID(), expectedRevision: tree.revision,
        nodeId: root.id, action: 'attach', runId: view.runId, runRevision: view.revision,
      })
      this.signal.throwIfAborted()
      if (updated.id !== tree.id || !updated.runs.some(row => row.runId === view.runId && row.revision === view.revision)) {
        throw new Error('Unconfirmed research record')
      }
      tree = updated
      this.index = indexOf(tree)
    }
    return this.index
  }
}
