import { randomUUID } from 'node:crypto'
import {
  researchContextCommandSchema, type EvidenceRef, type ResearchContextCommand,
  type ResearchContextEvent, type ResearchContextResult, type ResearchUnitKey,
} from '../../../shared/research.js'
import { createEvidenceRef } from '../evidence.js'
import { createResearchRun } from '../run.js'
import { ContextHistory, excerpt, fingerprint, left, type Exchange } from './history.js'
import { anchors, ContextLedger, pinned, type Ledger } from './ledger.js'
import { changeFor, type WindowBudget } from './projection.js'
import { createToolOutputReader } from './toolOutput.js'

import { contextEvent, contextPageSize, type ContextState, type MarkKind, type Meter, type Preview } from './protocol.js'
export type { Meter, Preview } from './protocol.js'

type Draft = { preview: Preview; command: ResearchContextCommand; digest: string; viewed: boolean }
type Options = {
  scopeId: string
  sessionId: string
  history: () => ContextHistory
  budget: () => WindowBudget
  valid: () => Promise<boolean>
  verifySource?: (group: Exchange, signal: AbortSignal) => Promise<boolean>
  signal: AbortSignal
  ledger: ContextLedger
  toolDirectory: string
  taskDirectory: string
  retained?: (modified: Date) => boolean
}

export class ContextEngine {
  private drafts = new Map<string, Draft>()
  // Evict the preview text, never re-purpose its ID for a mutation. Like the
  // preview itself this is scoped to one activation, with no preview writes.
  private readonly previewRequests = new Set<string>()
  private writes: Promise<unknown> = Promise.resolve()
  private last?: Meter
  private readonly generation = randomUUID()
  private readonly output
  private constructor(readonly options: Options, private base: Ledger) {
    const pair = (id: string) => this.history.tool(id)
    this.output = createToolOutputReader({
      scopeId: options.scopeId,
      directory: options.toolDirectory,
      taskDirectory: options.taskDirectory,
      retained: options.retained,
      visible: id => {
        const tool = pair(id)
        return !options.signal.aborted && Boolean(tool && (tool.notice ||
          (['Bash', 'PowerShell'].includes(tool.name) && tool.result &&
            typeof tool.result === 'object' && 'persistedOutputPath' in tool.result)))
      },
      identity: id => pair(id)?.binding,
      notice: id => pair(id)?.notice,
      shellResult: id => {
        const tool = pair(id)
        if (tool) return { name: tool.name, result: tool.result }
      },
    })
  }

  static async open(options: Options) {
    return new ContextEngine(options, await options.ledger.load(options.signal))
  }

  get history() { return this.options.history() }
  // A live tool may save evidence before the final assistant block exists.
  // Relink only a verified append of the entire saved prefix. Keep the disk
  // snapshot immutable until a successful write, including on read-only opens.
  private bound?: { base: Ledger; revision: string; value: Ledger }
  get data(): Ledger {
    const history = this.history
    const { revision } = history
    if (this.bound?.base === this.base && this.bound.revision === revision) return this.bound.value
    let value = this.base
    for (const [id, mark] of Object.entries(this.base.marks)) {
      if (!mark.prefixRows || !pinned(mark.kind) || history.group(id)) continue
      const group = history.extension(id, mark.prefixRows, mark.ref)
      if (!group || value.marks[group.key]) continue
      const rebound: ReturnType<typeof anchors> = []
      for (const item of anchors(mark)) {
        const { ref } = item
        // An exact row prefix still owns its marks if another branch used
        // the same ID. Keep sibling citations and the group-wide unpin. Reads
        // and advertised file refs separately require an unambiguous owner.
        if (ref.kind === 'tool-result' && group.pairs.has(ref.sourceId)) {
          rebound.push(item)
        } else if (ref.kind === 'session' && ref.revision === id) {
          const unit = history.readUnit(ref)
          if (!unit || unit.revision !== group.key || ref.end > unit.text.length ||
              createEvidenceRef({ ...unit, revision: id }, ref.start, ref.end).digest !== ref.digest) break
          rebound.push({ ...item, ref: createEvidenceRef(unit, ref.start, ref.end) })
        }
      }
      if (rebound.length !== (mark.related?.length ?? 0) + 1) continue
      if (value === this.base) value = { ...value, marks: { ...value.marks } }
      delete value.marks[id]
      value.marks[group.key] = { ...mark, ...rebound.pop()!, related: rebound, prefixRows: group.rows.length }
    }
    this.bound = { base: this.base, revision, value }
    return value
  }

  get revision() {
    return fingerprint([this.generation, this.history.revision, this.data.revision, this.options.budget()])
  }

  private async permitted(signal: AbortSignal) {
    return !signal.aborted && !this.options.signal.aborted && await this.options.valid() &&
      !signal.aborted && !this.options.signal.aborted
  }

  async valid(signal: AbortSignal) {
    return await this.permitted(signal) && await this.options.ledger.current() &&
      !signal.aborted && !this.options.signal.aborted
  }

  async visible(group: Exchange | undefined, signal: AbortSignal) {
    return Boolean(group && this.history.group(group.key) === group && await this.valid(signal) &&
      (!this.options.verifySource || await this.options.verifySource(group, signal)) &&
      this.history.group(group.key) === group && !signal.aborted && !this.options.signal.aborted)
  }

  private memoryEntry(key: ResearchUnitKey) {
    const mark = this.data.marks[key.sourceId]
    if (!mark || !this.history.group(key.sourceId) || !pinned(mark.kind)) return
    return anchors(mark).find(item => item.ref.digest === key.revision && item.kind === key.unitId && pinned(item.kind))
  }

  private memory(key: ResearchUnitKey) {
    const saved = this.memoryEntry(key)
    if (!saved) return null
    const original = this.history.readUnit(saved.ref)
    if (!original || original.revision !== saved.ref.revision || saved.ref.revision !== key.sourceId) return null
    const text = original.text.slice(saved.ref.start, saved.ref.end)
    if (createEvidenceRef(original, saved.ref.start, saved.ref.end).digest !== saved.ref.digest) return null
    return { scopeId: this.options.scopeId, sourceId: key.sourceId, kind: 'memory' as const,
      revision: saved.ref.digest, unitId: saved.kind, text }
  }

  run(signal: AbortSignal, maxContextTokens = 0) {
    return createResearchRun({
      scopeId: this.options.scopeId, signal,
      selection: { version: 1, memory: 'billion-context' },
      limits: { maxContextTokens },
      sources: {
        session: {
          readUnit: async key => await this.visible(this.history.group(key.revision), signal) ? this.history.readUnit(key) : null,
          search: async query => {
            if (!await this.valid(signal)) throw Error('unavailable')
            return this.history.search(query, new Set(Object.keys(this.data.marks)
              .filter(id => pinned(this.data.marks[id]!.kind))))
          },
        },
        memory: {
          readUnit: async key => await this.visible(this.history.group(key.sourceId), signal) ? this.memory(key) : null,
        },
        'tool-result': {
          readUnit: async key => {
            const tool = this.history.tool(key.sourceId)
            if (!tool || !await this.visible(this.history.group(tool.key), signal)) return null
            return this.output.readUnit(key, signal)
          },
        },
      },
    })
  }

  async page(id: string, offset: number, signal: AbortSignal, revision?: string) {
    const tool = this.history.tool(id)
    if (tool && await this.visible(this.history.group(tool.key), signal)) {
      const result = await this.output.page(id, offset, signal, revision)
      if (await this.valid(signal)) return result
    }
    return { status: 'unavailable' as const }
  }

  private owner(ref: EvidenceRef) {
    return ref.kind === 'memory' ? this.history.group(ref.sourceId) : this.history.owner(ref)
  }

  // Filter out hidden branches before paging. Recheck every selected citation
  // through ResearchRun before it enters a tool response or model request.
  saved(stage?: MarkKind | readonly MarkKind[], limit = Infinity, within?: ReadonlySet<string>) {
    const { marks } = this.data
    const stages = typeof stage === 'string' ? [stage] : stage
    const result: ReturnType<typeof anchors> = []
    for (const id of Object.keys(marks).reverse()) {
      const mark = marks[id]!
      if (!pinned(mark.kind) || !this.history.group(id)) continue
      for (const item of anchors(mark).reverse()) {
        if ((stages && !stages.includes(item.kind)) || !pinned(item.kind) ||
            (within && !within.has(item.ref.digest)) || this.history.owner(item.ref)?.key !== id) continue
        result.push(item)
        if (result.length >= limit) return result
      }
    }
    return result
  }

  state(after: number, limit: number, groupOffset = 0) {
    const events = this.data.events
    const first = events[0]?.sequence ?? 1
    const latest = events.at(-1)?.sequence ?? 0
    const page = events.filter(event => event.sequence > after).slice(0, limit)
    const actions: ResearchContextCommand['action'][] =
      ['pin', 'unpin', 'archive', 'restore', 'preview-compact', 'apply-compact']
    // A management page can split the citations belonging to one exchange.
    // Report the full count so a group-wide unpin can be confirmed in context.
    const counts = (id: string) => {
      const mark = this.data.marks[id]
      return mark && pinned(mark.kind) ? { anchorCount: (mark.related?.length ?? 0) + 1 } : {}
    }
    const plan = Object.entries(this.data.marks).flatMap(([id, mark]) =>
      this.history.group(id) ? anchors(mark).map(item => ({ ...item, id })) : [],
    )
    // Event sequence is independent of the backwards management page.
    const pageOf = <T>(items: T[]) => {
      const end = Math.max(0, items.length - groupOffset)
      return items.slice(Math.max(0, end - contextPageSize), end)
    }
    const more = Math.max(plan.length, this.history.groups.length) > groupOffset + contextPageSize
    return {
      version: 1 as const, sessionId: this.options.sessionId, revision: this.revision, actions,
      groupOffset, nextGroupOffset: more ? groupOffset + contextPageSize : null,
      // Keep ledger extensions on disk. Only the public event contract can
      // leave the CLI, including on the first read of a migrated session.
      events: page.map(event => contextEvent.parse({
        ...event,
        refs: event.refs.filter((ref, index) => {
          if (!this.owner(ref)) return false
          return ref.kind !== 'tool-result' ||
            Boolean(event.pairBindings?.[index] && event.pairBindings[index] === this.history.tool(ref.sourceId)?.binding)
        }),
      })),
      nextAfter: page.length && page.at(-1)!.sequence < latest ? page.at(-1)!.sequence : null,
      gap: after < first - 1 || after > latest,
      incomplete: this.history.incomplete || more || groupOffset > 0,
      recent: pageOf(this.history.groups).flatMap(group => group.units.length ? [{
        ref: excerpt(group.units[0]!), foldable: this.history.canFold(group) && changeFor(group, false).delta < 0,
        canPreview: this.history.canFold(group) && changeFor(group, true).delta < 0,
        excerpt: left(group.units[0]!.text, 100), kind: this.data.marks[group.key]?.kind,
        tools: [...group.pairs.keys()].filter(id => this.history.tool(id)?.key === group.key).slice(0, 8),
        ...counts(group.key),
      }] : []),
      plan: pageOf(plan).map(({ id, kind, ref }): ContextState['plan'][number] => {
        const original = this.memory({ ...ref, sourceId: id, revision: ref.digest, unitId: kind })
        // An expired page cannot authorize a read. The original conversation
        // can still authorize an exchange-wide restore or unpin.
        const source = ref.kind === 'tool-result' ? this.history.group(id)?.units[0] : undefined
        // Once a call ID is ambiguous, expose only its owning exchange for
        // management. It can still be unpinned without advertising the file.
        if (source && this.history.owner(ref)?.key !== id) {
          return { kind, ref: excerpt(source), ...counts(id) }
        }
        return { kind, ref, ...counts(id), ...(source && { groupRef: excerpt(source) }),
          ...(original && { memory: excerpt(original) }) }
      }),
      lastRequest: this.last ?? null,
    }
  }

  private enqueue<T>(work: () => Promise<T>) {
    const pending = this.writes.then(work)
    this.writes = pending.catch(() => {})
    return pending
  }

  private event(action: ResearchContextEvent['action'], requestId: string, revision: string,
    refs: EvidenceRef[], deltaTokens: number | null): Ledger['events'] {
    const page = refs.slice(0, 32)
    const pairBindings = page.some(ref => ref.kind === 'tool-result')
      ? page.map(ref => ref.kind === 'tool-result' ? this.history.tool(ref.sourceId)?.binding ?? null : null)
      : undefined
    return [...this.data.events.slice(-127), {
      sessionId: this.options.sessionId, requestId, revision, refs: page,
      ...(pairBindings && { pairBindings }),
      action, sequence: (this.data.events.at(-1)?.sequence ?? 0) + 1, deltaTokens,
      measurement: deltaTokens === null ? 'unavailable' as const : 'estimated' as const,
    }]
  }

  async record(meter: Meter, refs: EvidenceRef[], action: 'fallback' | 'recall' | 'offload', signal: AbortSignal) {
    return this.enqueue(async () => {
      if (!await this.valid(signal)) return
      const data = { ...this.data, events: this.event(action, meter.requestId, this.revision, refs, meter.deltaTokens) }
      await this.options.ledger.save(data, () => this.valid(signal))
      this.last = meter
      this.base = data
    })
  }

  private async verify(refs: EvidenceRef[], signal: AbortSignal) {
    const run = this.run(signal)
    const selected = new Map<Exchange, EvidenceRef[]>()
    for (const ref of refs) {
      const group = this.owner(ref)
      if (!group?.paired || (await run.resolve('memory', ref)).status !== 'verified') return
      const source = ref.kind === 'memory' ? this.memoryEntry(ref)?.ref : ref
      if (!source) return
      const previous = selected.get(group)
      if (!previous) selected.set(group, [source])
      else if (!previous.some(ref => ref.digest === source.digest)) previous.push(source)
    }
    if (await this.valid(signal)) return selected
  }

  async preview(id: string, signal: AbortSignal) {
    const draft = this.drafts.get(id)
    if (!draft || draft.preview.revision !== this.revision || draft.command.action === 'apply-compact' ||
        Date.parse(draft.preview.expiresAt) <= Date.now() || !await this.verify(draft.command.refs, signal) ||
        draft.preview.revision !== this.revision) return
    draft.viewed = true
    return structuredClone(draft.preview)
  }

  command(input: unknown, signal: AbortSignal, label?: MarkKind): Promise<ResearchContextResult> {
    return this.enqueue(async (): Promise<ResearchContextResult> => {
      try {
        const parsed = researchContextCommandSchema.safeParse(input)
        if (!parsed.success || parsed.data.sessionId !== this.options.sessionId) return { status: 'unavailable' }
        if (!await this.permitted(signal)) return { status: signal.aborted ? 'cancelled' : 'unavailable' }
        if (!await this.options.ledger.current()) return { status: 'conflict' }
        const command = parsed.data
        const { requestId, action, expectedRevision } = command
        const digest = fingerprint([command, label])
        const prior = this.options.ledger.archivedReceipt(requestId) ??
          this.data.receipts.find(r => r.requestId === requestId)
        if (prior) return prior.digest === digest ? { status: 'applied', revision: prior.revision } : { status: 'conflict' }
        if (expectedRevision !== this.revision) return { status: 'conflict' }
        for (const [id, draft] of this.drafts) {
          if (draft.command.requestId === requestId) {
            if (draft.digest !== digest || Date.parse(draft.preview.expiresAt) <= Date.now()) return { status: 'conflict' }
            return { status: 'preview', previewId: id, revision: this.revision, estimatedDeltaTokens: draft.preview.estimatedDeltaTokens }
          }
        }
        if (this.previewRequests.has(requestId)) return { status: 'conflict' }
        const draft = command.action === 'apply-compact' ? this.drafts.get(command.previewId) : undefined
        if (command.action === 'apply-compact' && (!draft?.viewed || draft.preview.incomplete ||
            draft.preview.revision !== this.revision || Date.parse(draft.preview.expiresAt) <= Date.now())) {
          return { status: 'conflict' }
        }
        const selection = draft?.command ?? command
        if (selection.action === 'apply-compact') return { status: 'conflict' }
        const selected = await this.verify(selection.refs, signal)
        if (!selected) return { status: signal.aborted ? 'cancelled' : 'unavailable' }
        if (this.revision !== expectedRevision) return { status: 'conflict' }
        const groups: Preview['groups'] = []
        let delta = 0
        const marks = { ...this.data.marks }
        for (const [group, citations] of selected) {
          const ref = citations[0]!
          const previous = marks[group.key]
          // Pinning a previously folded group also restores its original rows.
          // An ancestor outside the current working set has no planned cost.
          if ((action === 'restore' || action === 'pin') &&
              (previous?.kind === 'summary' || previous?.kind === 'archived') && this.history.canFold(group)) {
            delta -= changeFor(group, previous.kind === 'summary').delta
          }
          if (action === 'pin') {
            // A task can state a constraint and its decision in one exchange.
            // Protect the exchange together, but retain each exact citation.
            const related = previous && pinned(previous.kind)
              ? anchors(previous).filter(item => !citations.some(c => c.digest === item.ref.digest)) : []
            if (related.length + citations.length > 32) return { status: 'unavailable' }
            const additions = citations.map(ref => ({ kind: label ?? 'pinned', ref }))
            // Re-pin places this updated exchange at the end of the saved plan.
            delete marks[group.key]
            marks[group.key] = { ...previous, ...additions.pop()!, related: [...related, ...additions],
              ...(group === this.history.groups.at(-1) && { prefixRows: group.rows.length }) }
          } else if (action === 'unpin') {
            if (!previous || !pinned(previous.kind)) return { status: 'conflict' }
            delete marks[group.key]
          } else if (action === 'restore') {
            if (previous && !['archived', 'summary'].includes(previous.kind)) return { status: 'conflict' }
            marks[group.key] = { ...previous, kind: 'restored', ref }
          } else {
            if (!this.history.canFold(group) || previous && previous.kind !== 'restored') return { status: 'conflict' }
            const change = changeFor(group, action !== 'archive')
            if (change.delta >= 0) return { status: 'conflict' }
            delta += change.delta
            const refs = group.units.map(unit => excerpt(unit))
            for (const item of citations) if (!refs.some(r => r.digest === item.digest)) refs.push(item)
            groups.push({
              effect: change.proposedText ? 'summarize' : 'archive', refs,
              ...(change.proposedText && { proposedText: change.proposedText }),
            })
            marks[group.key] = { ...previous, kind: change.proposedText ? 'summary' : 'archived', ref }
          }
        }
        if (action === 'preview-compact') {
          const preview: Preview = {
            version: 1, sessionId: this.options.sessionId, revision: this.revision, previewId: randomUUID(),
            groups, expiresAt: new Date(Date.now() + 300_000).toISOString(),
            estimatedDeltaTokens: delta, incomplete: false,
          }
          if (this.previewRequests.size >= 4096 || Buffer.byteLength(JSON.stringify(preview)) > 65_536) {
            return { status: 'unavailable' }
          }
          this.previewRequests.add(requestId)
          if (this.drafts.size >= 16) this.drafts.delete(this.drafts.keys().next().value!)
          this.drafts.set(preview.previewId, { preview, command, digest, viewed: false })
          return { status: 'preview', revision: this.revision, previewId: preview.previewId, estimatedDeltaTokens: delta }
        }
        if (draft && fingerprint(groups) !== fingerprint(draft.preview.groups)) return { status: 'conflict' }
        const nextId = randomUUID()
        const revision = fingerprint([this.generation, this.history.revision, nextId, this.options.budget()])
        const data: Ledger = {
          ...this.data, marks, revision: nextId,
          receipts: [...this.data.receipts, { requestId, digest, revision }],
          events: this.event(action, requestId, revision, selection.refs, delta),
        }
        this.base = await this.options.ledger.save(data, async () =>
          await this.valid(signal) && expectedRevision === this.revision &&
          (!draft || Date.parse(draft.preview.expiresAt) > Date.now()))
        return { status: 'applied', revision }
      } catch (error) {
        return { status: signal.aborted || this.options.signal.aborted ? 'cancelled'
          : error instanceof Error && error.message === 'conflict' ? 'conflict' : 'unavailable' }
      }
    })
  }
}
