import { opendir, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { sessionService } from '../../sessionService.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { agentPath, checkedFile, sourceStamp } from './access.js'
import { identifier, PRICE_SOURCE, stableKey } from './accounting.js'
import { sampleSession, scanBudget, type Budget } from './sample.js'
import type { SessionRead } from './timeline.js'
import { ACTIVITY_BINS, type AgentNode } from './wire.js'

type Sample = Awaited<ReturnType<typeof sampleSession>>

// Use the same bounded, de-duplicated sample as the usage cards. A time bin
// represents recorded messages, not inferred process uptime. Never fill gaps
// using file dates, parent activity, or the moment the dashboard was opened.
function messageActivity(samples: Map<string, Sample>, agents: AgentNode[]) {
  let start = Infinity
  let end = -Infinity
  for (const sample of samples.values()) {
    for (const { timestamp } of sample.counts) {
      if (timestamp === null) continue
      const time = Date.parse(timestamp)
      start = Math.min(start, time)
      end = Math.max(end, time)
    }
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return
  for (const agent of agents) {
    const counts = Array<number>(ACTIVITY_BINS).fill(0)
    let undated = 0
    for (const { timestamp } of samples.get(agent.id)!.counts) {
      if (timestamp === null) { undated++; continue }
      const position = end === start ? 0 : (Date.parse(timestamp) - start) / (end - start)
      const bin = Math.min(ACTIVITY_BINS - 1, Math.floor(position * ACTIVITY_BINS))
      counts[bin] = counts[bin]! + 1
    }
    agent.activity = { counts, undated }
  }
  return { start, end }
}

function node(id: string, sample: Sample): AgentNode {
  const calls = [...sample.tools.values()].filter(tool => tool.name !== null)
  const tools = sample.counts.reduce((sum, message) => sum + message.tools, 0)
  const sizes = calls.flatMap(tool => [tool.inputBytes, tool.resultBytes]).filter(x => x !== null)
  // Preserve real empty results. A call with a missing result only has a
  // lower bound, not a measured input + result size.
  const complete = tools > 0 && calls.length === tools && sizes.length === 2 * tools && !calls.some(call => call.ambiguous)
  return {
    id, name: null, owner: null, toolId: null,
    state: sample.failed ? 'failed' : sample.lastStop === 'end_turn' ? 'completed' : 'unknown',
    tools,
    toolBytes: complete ? sizes.reduce((sum, size) => sum + size, 0) : null,
    inputBytes: null, resultBytes: null, durationMs: null,
    totals: sample.totals,
  }
}

// Omitted owners occur on both root launches and legacy nested runs.
// A null owner marks invalid metadata or a broken cycle.
type Child = { id: string; path: string; owner: string | null | undefined; tool: string | null; name: string | null }

async function metadata(read: SessionRead, id: string, path: string): Promise<Child> {
  await checkedFile(path.replace(/\.jsonl$/, '.meta.json'))
  const meta = await sessionService.getSubagentMetadata(read.sessionId, id)
  return {
    id, path, name: identifier(meta?.agentType), tool: identifier(meta?.toolUseId),
    owner: meta?.ownerAgentId === undefined ? undefined : identifier(meta.ownerAgentId),
  }
}

// A sidechain can contain the entire inherited parent prefix. Use only exact
// record identities. Time or an Agent ID in model output cannot establish a link.
export async function agentSource(read: SessionRead, id: string, snapshotOnly = false): Promise<SessionRead> {
  const file = await agentPath(read, id)
  const ancestors = [{ id: 'main', path: read.path, stamp: sourceStamp(await checkedFile(read.path)) }]
  let partial = false
  let cursor = id
  let path = file
  const seen = new Set([id])
  try {
    while (true) {
      read.signal.throwIfAborted()
      const { owner } = await metadata(read, cursor, path)
      if (owner === null) partial = true
      if (!owner || owner === 'main') break
      if (seen.has(owner) || seen.size >= 4) { partial = true; break }
      seen.add(owner)
      cursor = owner
      path = await agentPath(read, owner)
      ancestors.push({ id: owner, path, stamp: sourceStamp(await checkedFile(path)) })
    }
  } catch {
    read.signal.throwIfAborted()
    partial = true
  }

  // A change in the owner chain can change which rows are inherited even
  // when the child file has not changed. Original reads recheck metadata
  // only, without rescanning up to four ancestor histories on both sides.
  const lineage = stableKey(ancestors.map(item => [item.id, item.stamp]), partial)
  const source = { ...read, path: file, lineage }
  if (snapshotOnly) return source
  const inherited = new Set<string>()
  const budget = scanBudget()
  for (const item of ancestors) {
    read.signal.throwIfAborted()
    if (budget.rows <= 0) { partial = true; break }
    const sample = await sampleSession({ ...read, path: item.path }, budget, item.id === 'main' ? undefined : item.id)
    if ((sample.stamp ?? sourceStamp(await checkedFile(item.path))) !== item.stamp) {
      throw ApiError.conflict('Reload page')
    }
    for (const key of sample.keys) inherited.add(key)
    partial ||= sample.incomplete
  }
  return { ...source, inherited, partial }
}

export function agentDirectory(read: SessionRead) {
  return join(dirname(read.path), read.sessionId, 'subagents')
}

export async function readFamily(read: SessionRead, budget: Budget, withLinks: boolean) {
  const { signal } = read
  const main = await sampleSession(read, budget, undefined, withLinks)
  const samples = new Map<string, Sample>([['main', main]])
  let incomplete = main.incomplete
  const directory = agentDirectory(read)
  const children = new Map<string, Child>()
  try {
    if (await realpath(directory) !== join(await realpath(dirname(read.path)), read.sessionId, 'subagents')) {
      throw new Error('Unknown agent directory')
    }
    let visited = 0
    for await (const file of await opendir(directory)) {
      signal.throwIfAborted()
      if (++visited > 512 || children.size >= 32 || budget.children <= 0 || budget.bytes <= 0 || budget.rows <= 0) {
        incomplete = true
        break
      }
      const id = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/.exec(file.name)?.[1]
      if (!id || id === 'main' || !file.isFile()) continue
      budget.children--
      const path = join(directory, file.name)
      children.set(id, { id, path, owner: null, name: null, tool: null })
      if (withLinks) {
        try { children.set(id, await metadata(read, id, path)) }
        catch { signal.throwIfAborted(); incomplete = true }
      }
    }
  } catch (error) {
    signal.throwIfAborted()
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') incomplete = true
  }
  const inherited = new Set(main.keys)
  const pending = new Set(children.keys())
  while (pending.size) {
    signal.throwIfAborted()
    if (budget.bytes <= 0 || budget.rows <= 0) { incomplete = true; break }
    const next = [...pending].find(id => !pending.has(children.get(id)?.owner ?? ''))
    const id = next ?? pending.values().next().value!
    pending.delete(id)
    const child = children.get(id)!
    if (!next) { child.owner = null; incomplete = true }
    try {
      const sample = await sampleSession({ ...read, path: child.path, inherited }, budget, id, withLinks)
      incomplete ||= sample.incomplete
      samples.set(id, sample)
      for (const key of sample.keys) inherited.add(key)
    } catch {
      signal.throwIfAborted()
      incomplete = true
    }
  }
  return { samples, children, incomplete }
}

export async function readAgents(read: SessionRead) {
  const family = await readFamily(read, scanBudget(), true)
  const agents: AgentNode[] = []
  let { incomplete } = family
  const edges = new Map<string, Array<{ agent: AgentNode; owner: string; tool: string }>>()
  for (const [id, sample] of family.samples) {
    const agent = node(id, sample)
    agents.push(agent)
    const meta = family.children.get(id)
    if (!meta) continue
    const { owner = 'main', tool } = meta
    agent.name = meta.name
    if (!owner || !tool || owner === id) continue
    const key = JSON.stringify([owner, tool])
    const candidates = edges.get(key) ?? []
    candidates.push({ agent, owner, tool })
    edges.set(key, candidates)
  }
  // A sidecar alone is not proof. Require the actual launch in the named
  // owner's transcript and reject ambiguous links.
  for (const candidates of edges.values()) {
    if (candidates.length !== 1) { incomplete = true; continue }
    const { agent, owner, tool } = candidates[0]!
    const call = family.samples.get(owner)?.tools.get(tool)
    if (!call || call.ambiguous || (call.name !== 'Agent' && call.name !== 'Task') || (call.agentId && call.agentId !== agent.id)) continue
    if (family.children.get(agent.id)?.owner === undefined) {
      // Without a persisted owner, another launch with the same tool ID
      // needs a distinct target or a direct child ID in the main result.
      const collision = [...family.samples].some(([id, sample]) => {
        if (id === owner || id === agent.id) return false
        const other = sample.tools.get(tool)
        if (other?.name !== 'Agent' && other?.name !== 'Task') return false
        return other.agentId === agent.id || (!call.agentId && !other.agentId)
      })
      if (collision) { incomplete = true; continue }
    }
    agent.owner = owner
    agent.toolId = tool
    agent.inputBytes = call.inputBytes
    agent.resultBytes = call.resultBytes
    agent.durationMs = call.durationMs
    // The parent result describes the launch, which can precede a
    // child's follow-up turn or terminal API failure.
    if (agent.state === 'failed' || family.samples.get(agent.id)?.resumed) continue
    if (call.error || call.status === 'failed') agent.state = 'failed'
    else if (call.status === 'completed') agent.state = 'completed'
    else if (call.status === 'async_launched' && agent.state === 'unknown') agent.state = 'pending'
  }
  const activityRange = messageActivity(family.samples, agents)
  return { version: 1, sessionId: read.sessionId, revision: read.revision, priceSource: PRICE_SOURCE, agents, incomplete,
    ...(activityRange && { activityRange }) }
}
