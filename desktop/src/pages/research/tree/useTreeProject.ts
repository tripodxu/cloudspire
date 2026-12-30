import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { TranslationKey } from '@/i18n'
import { messageFor, type BrainstormClient, type Original } from '@/pages/research/brainstorm/client'
import type { TreeAction, TreeHeader, TreeView } from '../../../../../src/shared/researchTree'

type Source = {
  runId: string
  original: Original
  access: ReturnType<BrainstormClient['access']>
  sample: boolean
}
export type Location = { id: string, nodeId: string }

// Opening a project rechecks live source versions. Avoid repeating this work for
// hidden windows or after a dialog closes. A visible window catches up once.
export function scheduleTreeRefresh(count: number, refresh: () => void) {
  const delay = count < 128 ? 1200 : count < 1024 ? 2500 : 5000
  let timer: number | undefined
  const hidden = () => document.visibilityState === 'hidden'
  function cancel() {
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', onVisibility)
  }
  function run() {
    if (hidden()) return
    cancel()
    refresh()
  }
  function onVisibility() {
    window.clearTimeout(timer)
    if (!hidden()) run()
  }
  document.addEventListener('visibilitychange', onVisibility)
  if (!hidden()) timer = window.setTimeout(run, delay)
  return cancel
}

export function useTreeProject(client: BrainstormClient, previous?: Location) {
  const [headers, setHeaders] = useState<TreeHeader[]>([])
  const [tree, setTree] = useState<TreeView>()
  const [selected, select] = useState(previous?.nodeId)
  const [source, show] = useState<Source>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<TranslationKey>()
  const epoch = useRef(0)
  const locked = useRef(false)
  const retry = useRef<{ key: string, id: string }>()
  const node = tree && (tree.nodes.find(n => n.id === selected) ?? tree.nodes[0]!)
  const treeId = previous?.id
  const nodeId = previous?.nodeId

  // Scope asynchronous completions to this particular dialog and session. A user action wins over polling.
  useLayoutEffect(() => () => { epoch.current++; locked.current = false }, [])
  useEffect(() => {
    const token = ++epoch.current
    setBusy(true)
    void Promise.all([client.trees(), treeId ? client.tree(treeId) : undefined]).then(([items, current]) => {
      if (token !== epoch.current || client.closed) return
      setHeaders(items)
      if (current && nodeId && !current.nodes.some(row => row.id === nodeId)) {
        setError('research.tree.noNode')
        return
      }
      setTree(current)
    }, err => {
      if (token === epoch.current && !client.closed) setError(messageFor(err))
    }).finally(() => { if (token === epoch.current) setBusy(false) })
  }, [client, treeId, nodeId])

  useEffect(() => {
    if (!tree?.active.length || busy || error || source) return
    const token = epoch.current
    return scheduleTreeRefresh(tree.nodes.length, () => {
      void client.tree(tree.id).then(next => {
        if (token === epoch.current && !client.closed) setTree(next)
      }, err => {
        if (token === epoch.current && !client.closed) setError(messageFor(err))
      })
    })
  }, [tree, busy, error, source, client])

  async function act(work: () => Promise<() => void>) {
    if (client.closed || locked.current || busy) return false
    const token = ++epoch.current
    locked.current = true
    setBusy(true)
    setError(undefined)
    try {
      const commit = await work()
      if (token !== epoch.current || client.closed) return false
      commit()
      return true
    } catch (err) {
      if (token === epoch.current && !client.closed) {
        show(undefined)
        setError(messageFor(err))
      }
      return false
    } finally {
      if (token === epoch.current) {
        locked.current = false
        setBusy(false)
      }
    }
  }

  function requestId(data: unknown) {
    const key = JSON.stringify(data)
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() }
    return retry.current.id
  }
  function opened(next: TreeView) {
    setTree(next)
    setHeaders(rows => [{ id: next.id, question: next.question, revision: next.revision, updatedAt: next.updatedAt },
      ...rows.filter(row => row.id !== next.id)])
    retry.current = undefined
  }
  function create(question: string) {
    return act(async () => {
      const next = await client.createTree({ question, requestId: requestId({ question }) })
      return () => { opened(next); select(next.nodes[0]!.id) }
    })
  }
  function open(id: string) {
    if (!id) {
      // Starting a blank project is navigation, even though it needs no API call.
      // An earlier poll may already be running when the selector changes.
      epoch.current++
      retry.current = undefined
      setTree(undefined)
      show(undefined)
      select(undefined)
      setError(undefined)
      return
    }
    void act(async () => {
      const next = await client.tree(id)
      return () => { opened(next); select(next.nodes[0]!.id) }
    })
  }
  async function change(action: TreeAction) {
    if (!tree || !node) return false
    const owner = action.action === 'resources' && node.ticketId
      ? tree.resources.tickets.find(ticket => ticket.plan.ticketId === node.ticketId)?.plan.nodeId : undefined
    const linked = action.action === 'attach'
      ? tree.nodes.find(row => row.runId === action.runId && row.kind === 'run') : undefined
    const change = { nodeId: owner ?? linked?.parentId ?? node.id, expectedRevision: tree.revision, ...action }
    return act(async () => {
      const next = await client.tree(tree.id, { ...change, requestId: requestId([tree.id, change]) })
      return () => {
        opened(next)
        if (action.action === 'add' || action.action === 'explore' || action.action === 'attach') {
          const child = next.nodes.slice(tree.nodes.length).find(item => item.parentId === change.nodeId)
          if (child) select(child.id)
        }
      }
    })
  }
  function refresh(options?: { stop?: string, export?: (view: TreeView) => void }) {
    void act(async () => {
      if (!tree) {
        const list = await client.trees()
        return () => setHeaders(list)
      }
      if (options?.stop) await client.stop(options.stop)
      const next = await client.tree(tree.id)
      return () => { opened(next); options?.export?.(next) }
    })
  }
  function verify(digest: string) {
    const runId = tree?.sources[digest]
    if (!runId) return
    void act(async () => {
      const { report, status } = await client.get(runId)
      const quote = report?.evidence.find(q => q.ref.digest === digest)
      if (status !== 'completed' || !quote) throw Error('Source changed')
      const original = await client.verify(runId, quote, report?.localTrial?.sourceDigest)
      const access = client.access(runId)
      return () => show({ runId, original, access, sample: !!report?.localTrial })
    })
  }
  function openGitHub() {
    if (source) void act(async () => {
      await client.openGitHub(source.runId, source.original)
      return () => {}
    })
  }
  return { tree, headers, node, select, source, busy, error, create, open, change, refresh,
    verify, closeSource: () => show(undefined), openGitHub }
}
