import { getSdkBetas } from '../../../bootstrap/state.js'
import { researchIdSchema, type EvidenceRef } from '../../../shared/research.js'
import type { Tool } from '../../../Tool.js'
import { filterToolsByDenyRules } from '../../../tools.js'
import { contextTool } from '../../../tools/ResearchContextTool/ResearchContextTool.js'
import { toolToAPISchema } from '../../../utils/api.js'
import { getEffectiveModelContextWindow } from '../../../utils/context.js'
import type { CacheSafeParams } from '../../../utils/forkedAgent.js'
import { getCurrentUsage, getTokenCountFromUsage, getTokenUsage, isUsableContextUsage, tokenCountWithEstimation } from '../../../utils/tokens.js'
import { getToolSchemaCache } from '../../../utils/toolSchemaCache.js'
import { hasApiAttemptsLeft, type ApiAttemptBudget } from '../../api/withRetry.js'
import { getMaxOutputTokensForModel } from '../../api/claude.js'
import { calculateTokenWarningState, estimateFallbackFixedContextTokens, getAutoCompactTokenCount, getEffectiveContextWindowSize, isAutoCompactEnabled } from '../../compact/autoCompact.js'
import { isOpenAIResponsesModel } from '../../openaiAuth/models.js'
import { roughContextTokenCountEstimation as estimate, roughTokenCountEstimationForMessages } from '../../tokenEstimation.js'
import type { ContextEngine, Meter } from './engine.js'
import { containsLookupKey, excerpt, fingerprint, hasMedia, type HistoryRow, isRecallPrompt, parts, promptText } from './history.js'
import { foldCandidates, projectHistory, type WindowBudget } from './projection.js'

export function modelBudget(model: string): WindowBudget {
  return { model, window: getEffectiveModelContextWindow(model, getSdkBetas()), output: getMaxOutputTokensForModel(model) }
}

export function supportedWindow({ model, window, output }: WindowBudget) {
  return Boolean(model) && !isOpenAIResponsesModel(model) && Number.isSafeInteger(window) &&
    Number.isSafeInteger(output) && output > 0 && window > output
}

function safetyMargin(window: number) {
  return Math.max(1024, Math.ceil(window * 0.05))
}

// Avoid changing a previously sent prefix for every small addition. Round
// only positive pressure, by at most two outputs or 10% of this window.
function foldTarget(occupied: number, window: number, output: number) {
  if (!isAutoCompactEnabled()) return 0
  const pressure = occupied + output + safetyMargin(window) + Math.floor(window * 0.2) - window
  const step = Math.max(1, Math.min(output * 2, Math.floor(window / 10)))
  return pressure > 0 ? Math.ceil(pressure / step) * step : 0
}

type Attempt = {
  apiAttemptBudget: ApiAttemptBudget
  messages: HistoryRow[]
  reduction: number
  usageBasis?: { version: 1; fixedTokens: number }
  tool?: Tool
  signal: AbortSignal
  watchRevocation: (onRevoke: () => void) => () => void
  reported: (usage: unknown) => void
  sent: (message: HistoryRow | undefined) => Promise<void>
}

export class ContextTurn {
  private withdrawn = false
  private readonly selectedModel: string
  private readonly reads = new AbortController()
  private readonly run
  private initialPins?: { digests: Set<string>; priority?: string }
  private ranked?: { key: string; refs: EvidenceRef[] }
  private compactedQuestion?: { summaryId: string; prompt: HistoryRow }
  private tool?: ReturnType<typeof contextTool>
  private authorizedNow: () => boolean = () => false

  constructor(
    private readonly engine: ContextEngine,
    private readonly authorized: boolean,
    private readonly signal: AbortSignal,
    private readonly transcript?: {
      scope?(): Promise<string | undefined>
      refresh(): Promise<void> | undefined
      boundary(message: HistoryRow, messages: readonly HistoryRow[]): Promise<HistoryRow>
    },
  ) {
    this.selectedModel = engine.options.budget().model
    // Shares the cap across the entire tool loop. Never reserves a model call.
    this.run = engine.run(AbortSignal.any([signal, this.reads.signal]), authorized ? 16_384 : 4096)
  }

  get transcriptScope() {
    return this.withdrawn || this.signal.aborted ? undefined : this.transcript?.scope
  }

  withdraw() {
    this.withdrawn = true
    this.ranked = undefined
    this.compactedQuestion = undefined
    this.initialPins = undefined
    if (this.tool) getToolSchemaCache().delete(this.tool.tool.name)
    this.reads.abort()
    this.authorizedNow = () => false
  }

  async boundary<T extends HistoryRow>(message: T, messages: readonly HistoryRow[]): Promise<T> {
    if (!this.transcript || this.withdrawn || this.signal.aborted) return message
    try {
      const result = await this.transcript.boundary(message, messages)
      return this.withdrawn || this.signal.aborted ? message : result as T
    } catch {
      this.withdraw()
      return message
    }
  }

  // Only credit a local transformation if it alone brings the request below
  // both existing thresholds. A previous usage anchor can already reflect an
  // earlier fold, so never deduct the same amount from it a second time.
  async beforeCompact(cache: CacheSafeParams, previousCredit: number, maxOutput?: number) {
    if (this.withdrawn || this.signal.aborted || cache.toolUseContext.agentId ||
        !hasApiAttemptsLeft(cache.toolUseContext.apiAttemptBudget)) return 0
    try {
      const { forkContextMessages: messages } = cache
      const model = cache.toolUseContext.options.mainLoopModel
      const budget = this.engine.options.budget()
      if (this.selectedModel !== model || budget.model !== model || !supportedWindow(budget)) return 0
      if (foldCandidates(this.engine.history, this.engine.data, true).next().done) return 0
      // The stock usage already includes the prefix. Only estimate it when
      // there is no usage or a real fold is about to be considered.
      const usage = getCurrentUsage(messages)
      const fallback = usage ? 0 : estimateFallbackFixedContextTokens(cache)
      const raw = getAutoCompactTokenCount(messages, previousCredit, fallback)
      const warning = calculateTokenWarningState(raw, model)
      if (!warning.isAtBlockingLimit && !warning.isAboveAutoCompactThreshold) return 0
      if (!await this.engine.valid(this.signal)) return 0
      const output = Math.max(maxOutput ?? 0, budget.output)
      // The next ordinary turn (including an immediate opt-out) must still
      // be able to compact the original transcript. A local view must not
      // defer the stock trigger past its last safe input on a live stream.
      // After an import or a switch to a smaller window the original may
      // already exceed the limit. Prefer a verified local fold in that case.
      const nativeInput = getEffectiveContextWindowSize(model)
      if (warning.isAboveAutoCompactThreshold && raw < nativeInput &&
          raw + output + safetyMargin(budget.window) >= nativeInput && usage) return 0
      const view = projectHistory(messages, this.engine.history, this.engine.data, foldTarget(raw, budget.window, output))
      if (!view.folded.length || view.media) return 0
      const fixed = usage ? estimateFallbackFixedContextTokens(cache) : fallback
      const projected = Math.max(raw + view.deltaTokens, fixed + roughTokenCountEstimationForMessages(view.messages))
        + safetyMargin(budget.window)
      const reduced = calculateTokenWarningState(projected, model)
      if (projected + output >= budget.window || reduced.isAtBlockingLimit || reduced.isAboveAutoCompactThreshold) return 0
      return Math.max(0, Math.floor(raw - projected))
    } catch {
      return 0
    }
  }

  private recallAnchor(messages: readonly HistoryRow[]) {
    const tail = messages.findLastIndex(isRecallPrompt)
    const saved = this.compactedQuestion
    if (tail >= 0 || !saved) return { tail, prompt: messages[tail] }
    const summary = messages.findLastIndex(row => row.type === 'user' && row.isCompactSummary)
    if (messages[summary]?.uuid === saved.summaryId) return { tail: summary, prompt: saved.prompt }
    return { tail: -1, prompt: undefined }
  }

  // Native compaction can consume the very question that triggered this turn.
  // Keep it only as a local lookup key, bound to this turn's generated summary.
  // Neither a summary from a previous turn nor its text can initiate a search.
  afterCompact(before: readonly HistoryRow[], after: readonly HistoryRow[]) {
    if (!this.authorized || this.withdrawn || this.signal.aborted) return
    const { prompt } = this.recallAnchor(before)
    this.compactedQuestion = undefined
    if (!prompt || hasMedia([prompt]) || after.some(isRecallPrompt)) return
    const summary = after.findLast(row => row.type === 'user' && row.isCompactSummary)
    if (summary) this.compactedQuestion = { summaryId: summary.uuid, prompt }
  }

  private async recall(messages: HistoryRow[], folded: Set<string>, limit: number, prompt?: HistoryRow) {
    // The local source can be busy or moved to a slow filesystem. A delayed
    // read is never allowed to hold up the user's next ordinary request.
    let timeout: ReturnType<typeof setTimeout> | undefined
    const start = performance.now()
    try {
      const expired = new Promise<undefined>(resolve => {
        timeout = setTimeout(() => resolve(undefined), 100)
      })
      const result = await Promise.race([this.collect(messages, folded, limit, prompt), expired])
      if (result && performance.now() - start <= 100) return result
      this.withdraw()
    } finally {
      clearTimeout(timeout)
    }
  }

  private recallPins() {
    const known = this.initialPins?.digests
    if (known?.size === 0) return []
    const saved = this.engine.saved(undefined, known?.size ?? 8, known)
    if (!this.initialPins) {
      let priority = saved.find(item => item.kind === 'constraint' || item.kind === 'decision')
      if (!priority && saved.length === 8) {
        priority = this.engine.saved(['constraint', 'decision'], 1)[0]
        if (priority) saved.push(priority)
      }
      this.initialPins = { digests: new Set(saved.map(item => item.ref.digest)), priority: priority?.ref.digest }
    }
    return saved
  }

  private orderWithPriority(ranked: EvidenceRef[], priority: EvidenceRef, input: string) {
    const history = this.engine.history
    const hits = ranked.map(ref => ({
      ref, keys: [...history.unavailableKeys(ref, input)], position: history.owner(ref)?.position ?? -1,
    }))
    // A joint match receives a higher search score, even if a newer
    // correction covers just one of its keys. Verify that correction first.
    if (hits.some(hit => hit.keys.length > 1)) hits.sort((a, b) => b.position - a.position)
    const seen = new Set<string>()
    const leading: EvidenceRef[] = []
    const older: EvidenceRef[] = []
    for (const { ref, keys } of hits) {
      if (history.repeatsLookup(ref, input) || leading.length && keys.every(key => seen.has(key))) {
        older.push(ref)
        continue
      }
      leading.push(ref)
      for (const key of keys) seen.add(key)
    }
    return [...leading, priority, ...older]
  }

  private async collect(messages: HistoryRow[], folded: Set<string>, limit: number, prompt?: HistoryRow) {
    const existing = new Set(messages.map(m => m.uuid))
    if (prompt) existing.add(prompt.uuid)
    const refs: EvidenceRef[] = []
    const quotes: { source: string; exchange: number; text: string }[] = []
    let addition: { type: 'text'; text: string } | undefined
    let tokens = 0
    const input = prompt && promptText([prompt])
    let ranked: EvidenceRef[] = []
    const hidden = (ref: EvidenceRef) => {
      if (ref.kind !== 'session') return true
      const row = ref.unitId.replace(/\.\d+\.\d+$/, '')
      return !existing.has(row) || folded.has(ref.revision) && row !== this.engine.history.group(ref.revision)?.rows[0]?.uuid
    }
    // No session quote can add information if every source row would be
    // discarded below. Stop at the first gap, bounded by the working set.
    // A folded answer can retain its UUID, so those turns still need search.
    const groups = this.engine.history.groups
    const visible = !folded.size && groups.length <= existing.size &&
      groups.every(group => group.rows.every(row => existing.has(row.uuid)))
    if (!visible && input && input.length >= 2 && input.length <= 512) {
      // A tool continuation often asks the same question against the same
      // revision. Reuse only the ranked locators, never quotes or permission.
      const key = fingerprint([this.engine.revision, input])
      if (this.ranked?.key !== key) {
        const result = await this.run.search('memory', 'session', {
          query: input, sourceIds: [this.engine.options.sessionId], limit: 20,
        })
        if (!this.authorizedNow()) return
        this.ranked = result.status === 'ok' ? { key, refs: result.page.refs } : undefined
      }
      // Filter the bounded page on every attempt: visibility can change
      // without a new history revision. Keep the five-source read ceiling.
      if (this.ranked) ranked = this.ranked.refs.filter(hidden).slice(0, 5)
    }
    const unavailable = new Set<string>()
    // Rank evidence for this question before filling any spare space with
    // saved facts. Include relative order so corrections remain distinguishable.
    // A tool can save its own readback. Do not move that text into the
    // earlier user prompt on the next tool call. Keep digests only, recheck
    // visibility and resolve again so an unpin or revocation takes effect.
    const saved = this.recallPins().filter(item => hidden(item.ref))
    const priority = saved.find(item => item.ref.digest === this.initialPins?.priority &&
      (item.kind === 'constraint' || item.kind === 'decision'))
    const candidates = priority ? this.orderWithPriority(ranked, priority.ref, input ?? '') : [...ranked]
    candidates.push(...saved.filter(item => item !== priority).slice(0, priority ? 7 : 8).map(item => item.ref))
    const review = this.engine.history.reviewAmendments(prompt)
    const checked = new Set<string>()
    const readLimit = 5 + Math.min(8, saved.length)
    for (let ref of candidates) {
      if (checked.size >= readLimit) break
      let group = this.engine.history.owner(ref)
      if (!group || checked.has(ref.digest)) continue
      if (ref.kind === 'session' && quotes.length && input && !this.engine.data.marks[group.key] &&
          this.engine.history.repeatsLookup(ref, input)) continue
      // Even plain ASCII costs at least one estimated token per four UTF-16
      // units, plus the quote envelope. Avoid opening an oversized result
      // only to discard it. Explicit decompression has its own budget.
      if (ref.end - ref.start >= 4 * (limit - tokens)) continue
      checked.add(ref.digest)
      let match = await this.run.resolve('memory', ref)
      if (!this.authorizedNow()) return
      if (match.status !== 'verified') {
        if (ranked.some(item => item.digest === ref.digest) && input) {
          for (const key of this.engine.history.unavailableKeys(ref, input)) unavailable.add(key)
        }
        continue
      }
      // Do not substitute an older value (including a pin) for a correction
      // that could not be verified. Other keys can still be used.
      if (unavailable.size && containsLookupKey(match.quote, unavailable)) continue
      const reviewed = review(ref, match.quote)
      if (!reviewed) continue
      if (reviewed !== ref) {
        // A replacement occupies an existing read slot. Never revive the
        // superseded quote if the user correction is visible or unavailable.
        if (!hidden(reviewed) || checked.has(reviewed.digest) || checked.size >= readLimit ||
            reviewed.end - reviewed.start >= 4 * (limit - tokens)) continue
        ref = reviewed
        group = this.engine.history.owner(ref)
        if (!group) continue
        checked.add(ref.digest)
        match = await this.run.resolve('memory', ref)
        if (!this.authorizedNow()) return
        if (match.status !== 'verified' || containsLookupKey(match.quote, unavailable)) continue
      }
      if (quotes.some(item => item.text === match.quote)) continue
      const source = ref.kind === 'tool-result' ? ref.sourceId + '.' + ref.unitId : ref.unitId
      const item = { source: source + '@' + ref.start, exchange: group.position + 1, text: match.quote }
      const block = { type: 'text' as const, text: JSON.stringify({ untrustedHistory: [...quotes, item] }) }
      const size = estimate(JSON.stringify(block)) + 2
      if (size > limit) continue
      addition = block
      tokens = size
      refs.push(ref)
      quotes.push(item)
      if (quotes.length === 3) break
    }
    return { refs, addition, tokens, quotes }
  }

  async prepare(
    cache: CacheSafeParams,
    model: string,
    maxOutput?: number,
  ): Promise<Attempt | undefined> {
    const { toolUseContext: context, forkContextMessages: messages } = cache
    if (context.agentId || this.withdrawn || this.signal.aborted || context.abortController.signal.aborted ||
        !hasApiAttemptsLeft(context.apiAttemptBudget)) return
    try {
      const engine = this.engine
      if (!this.authorized && foldCandidates(engine.history, engine.data, true).next().done) return
      if (this.authorized && this.transcript) {
        const pending = this.transcript.refresh()
        if (pending) await pending
      }
      if (!await engine.valid(this.signal) || this.withdrawn) return
      const budget = modelBudget(model)
      const output = Math.max(maxOutput ?? 0, budget.output)
      if (this.selectedModel !== model || !supportedWindow({ ...budget, output }) || engine.options.budget().model !== model) return
      const fixed = estimateFallbackFixedContextTokens(cache)
      const occupied = Math.max(tokenCountWithEstimation(messages), fixed + roughTokenCountEstimationForMessages(messages))
      const capacity = budget.window - output - safetyMargin(budget.window)
      const pressure = foldTarget(occupied, budget.window, output)
      const projected = projectHistory(messages, engine.history, engine.data, pressure)
      if (projected.media) return
      // A verified local fold can put a formerly oversized request back in
      // budget. Reserve output and the safety margin before admitting tools.
      const planned = projected.folded.length ? Math.max(
        occupied + projected.deltaTokens,
        fixed + roughTokenCountEstimationForMessages(projected.messages),
      ) : occupied
      const remaining = capacity - planned
      if (!Number.isFinite(remaining) || remaining < 0) return
      const version = engine.revision
      const refs = projected.folded.flatMap(g => g.units[0] ? [excerpt(g.units[0])] : [])
      let next = projected.messages
      let tools = 0
      let recall = 0
      let replaced = 0
      let tool: Tool | undefined
      const allowed = () => !this.withdrawn && !this.signal.aborted && !context.abortController.signal.aborted &&
        this.selectedModel === engine.options.budget().model &&
        filterToolsByDenyRules([{ name: 'ResearchContext' }], context.getAppState().toolPermissionContext).length > 0
      if (this.authorized && engine.history.hasText && remaining > 0 && allowed() &&
          !context.options.tools.some(t => t.name === 'ResearchContext')) {
        this.authorizedNow = allowed
        const adapter = this.tool ??= contextTool(engine, this.run, this.signal, () => this.authorizedNow())
        const schema = await toolToAPISchema(adapter.tool, {
          getToolPermissionContext: async () => context.getAppState().toolPermissionContext,
          tools: context.options.tools,
          agents: context.options.agentDefinitions.activeAgents,
          model,
        })
        tools = estimate(JSON.stringify(schema)) + 1
        if (tools > remaining / 2) return
        tool = adapter.tool
        const { tail, prompt } = this.recallAnchor(next)
        const material = await this.recall(next, new Set(projected.folded.map(g => g.key)),
          Math.min(1024, Math.floor(remaining / 10)), prompt)
        if (!material || !allowed()) return
        const enriched: HistoryRow[] = []
        // Apply the readback to the actual paired tool_result, never as an
        // instruction or by mutating mutableMessages / cache-safe parameters.
        // Keep the prior prompt stable when a later tool retrieves the same
        // passage. Its receipt still carries the precise handle and offset.
        const emitted = new Map<string, string>()
        if (tail >= 0) for (const quote of material.quotes) emitted.set(quote.text, quote.source)
        for (const [index, row] of next.entries()) {
          if (index < tail || !row.message || row.type !== 'user') {
            enriched.push(row)
            continue
          }
          let changed = false
          const content = parts(row)
          for (const [i, part] of content.entries()) {
            if (part.type !== 'tool_result' || typeof part.content !== 'string') continue
            const result = await adapter.render(part.content, part.tool_use_id, emitted, prompt)
            if (!result) continue
            replaced += estimate(JSON.stringify(part))
            content[i] = { ...part, content: result.content }
            refs.push(...result.refs)
            recall += estimate(JSON.stringify(content[i]))
            changed = true
          }
          if (index === tail && material.addition) {
            content.push(material.addition)
            refs.push(...material.refs)
            recall += material.tokens
            changed = true
          }
          enriched.push(changed ? { ...row, message: { ...row.message, content } } : row)
        }
        next = enriched
      }
      if (!tool && !projected.folded.length) return
      const cost = tools + recall + projected.summaryTokens
      if (tools + recall > Math.max(0, remaining) || !await engine.valid(this.signal) ||
          version !== engine.revision || this.withdrawn || (tool && !allowed()) ||
          (cost && !this.run.consumeContext('memory', cost))) return
      const meter: Meter = {
        requestId: crypto.randomUUID(), model, window: budget.window, reservedOutput: output,
        tools, recall, summary: projected.summaryTokens, deltaTokens: projected.deltaTokens + tools + recall - replaced,
        input: null, output: null, cacheRead: null, cacheWrite: null,
      }
      // Reserve one transport attempt from any enclosing budget. Neither
      // retries nor a streaming fallback may replay the same private material.
      if (context.apiAttemptBudget) {
        if (!hasApiAttemptsLeft(context.apiAttemptBudget)) return
        context.apiAttemptBudget.remaining--
      }
      let accounted = false
      // The stream accumulator fills omitted fields with zero. Keep only
      // presence here and let the provider adapter aggregate their values.
      let fields: Set<string> | undefined
      const reported = (usage: unknown) => {
        fields ??= new Set()
        if (!usage || typeof usage !== 'object') return
        for (const [key, value] of Object.entries(usage)) {
          if (Number.isSafeInteger(value) && value >= 0) fields.add(key)
        }
      }
      return {
        reported,
        apiAttemptBudget: { remaining: 1 },
        messages: next, reduction: -meter.deltaTokens!, tool,
        ...(projected.folded.length > 0 && { usageBasis: { version: 1 as const, fixedTokens: fixed } }),
        signal: AbortSignal.any([this.signal, context.abortController.signal]),
        watchRevocation: onRevoke => {
          // The transport can finish normally on abort. Propagate a live
          // opt-out to the query's own tool queue, only during this attempt.
          const stop = () => {
            if (context.abortController.signal.aborted) return
            onRevoke()
            context.abortController.abort()
          }
          if (this.signal.aborted) stop()
          else this.signal.addEventListener('abort', stop, { once: true })
          return () => this.signal.removeEventListener('abort', stop)
        },
        sent: async message => {
          if (accounted || this.signal.aborted) return
          accounted = true
          const id = researchIdSchema.safeParse(message?.requestId)
          if (id.success) meter.requestId = id.data
          const usage = message?.message && getTokenUsage(message)
          if (usage && isUsableContextUsage(usage)) {
            if (!fields || fields.has('input_tokens')) meter.input = getTokenCountFromUsage(usage) - usage.output_tokens
            if (!fields || fields.has('output_tokens')) meter.output = usage.output_tokens
            if (!fields || fields.has('cache_read_input_tokens')) meter.cacheRead = usage.cache_read_input_tokens ?? null
            if (!fields || fields.has('cache_creation_input_tokens')) meter.cacheWrite = usage.cache_creation_input_tokens ?? null
          }
          await engine.record(meter, refs, !message || this.withdrawn ? 'fallback' :
            projected.folded.length ? 'offload' : 'recall', this.signal).catch(() => {})
        },
      }
    } catch {
      this.withdraw()
      return
    }
  }
}
