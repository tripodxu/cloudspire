import { expect, it, vi } from 'vitest'
import type { BrainstormClient } from '@/pages/research/brainstorm/client'
import { view } from '@/pages/research/brainstorm/report.fixture'
import type { TreeCommand, TreeCreate, TreeView } from '../../../../../src/shared/researchTree'
import { emptyResources } from '../../../../../src/shared/researchResources'
import { ResearchRecord } from './researchRecord'

function setup() {
  const controller = new AbortController()
  let tree: TreeView
  const client = {
    current: vi.fn(() => true),
    createTree: vi.fn(async ({ question }: TreeCreate) => {
      tree = {
        id: 'project', version: 2, revision: 1, question, updatedAt: 1, resources: emptyResources(),
        nodes: [{ id: 'root', kind: 'question', status: 'pending', text: question, createdAt: 1, evidence: [] }],
        runs: [], active: [], resumable: [], reusable: [], sources: {}, unavailable: [], localOnly: [],
      }
      return tree
    }),
    tree: vi.fn(async (id: string, input?: TreeCommand) => {
      expect(id).toBe(tree.id)
      if (input) {
        if (input.action !== 'attach') throw new Error('An attachment must reference a real run')
        expect(input).toMatchObject({ action: 'attach', nodeId: 'root', expectedRevision: tree.revision })
        tree = { ...tree, revision: tree.revision + 1,
          nodes: [...tree.nodes, { id: 'r' + input.runRevision, parentId: 'root', text: 'Run',
            kind: 'run', status: 'completed', createdAt: 2, evidence: [] }],
          runs: [{ runId: input.runId, revision: input.runRevision, workflowRunId: 'run', status: 'completed',
            stage: 'report', reasons: [], evidence: [], modelCalls: 1, modelTokens: 100, reservedTokens: 0, concurrency: 1 }],
        }
      }
      return tree
    }),
  }
  const record = new ResearchRecord(client as unknown as BrainstormClient, controller.signal)
  return { client, record, controller }
}

it('records confirmed reports only once and serializes reviews against the latest revision', async () => {
  const { record, client } = setup()
  await record.record([{ ...view, status: 'failed' }, { ...view, report: undefined }])
  expect(client.createTree).not.toHaveBeenCalled()
  await Promise.all([record.record([view]), record.record([view]), record.record([{ ...view, revision: 3 }])])
  expect(client.createTree).toHaveBeenCalledExactlyOnceWith({ question: view.report!.question, requestId: expect.any(String) })
  const writes = client.tree.mock.calls.flatMap(([, command]) => command ? [command] : [])
  expect(writes).toMatchObject([{ runId: 'job', runRevision: 2 }, { runId: 'job', runRevision: 3 }])
  expect(record.current).toEqual({ id: 'project', nodeIds: ['root', 'r2', 'r3'] })
})

it('retries the same create after an uncertain receipt and never attaches a revoked run', async () => {
  const { record, client } = setup()
  client.createTree.mockRejectedValueOnce(new Error('Lost response'))
  await expect(record.record([view])).rejects.toThrow('Lost response')
  client.current.mockReturnValue(false)
  await expect(record.record([view])).rejects.toThrow('expired')
  expect(client.createTree.mock.calls[0]).toEqual(client.createTree.mock.calls[1])
  expect(client.tree).not.toHaveBeenCalled()
})

it('allows an explicit empty project and stops all follow-up writes on cancellation', async () => {
  const { record, client, controller } = setup()
  await record.record([], 'Which observation could falsify this?')
  expect(record.current).toEqual({ id: 'project', nodeIds: ['root'] })
  controller.abort()
  await expect(record.record([view])).rejects.toThrow()
  expect(client.tree).not.toHaveBeenCalled()
})
