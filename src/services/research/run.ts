import {
  isResearchEnabled,
  researchIdSchema,
  researchLimitsSchema,
  researchPageSchema,
  researchQuerySchema,
  resolveResearchSelection,
  type EvidenceResolution,
  type ResearchLimits,
  type ResearchModule,
  type ResearchQuery,
  type ResearchSearchResult,
  type ResearchSource,
  type ResearchSourceKind,
} from '../../shared/research.js'
import { resolveEvidence } from './evidence.js'

const owner: Record<ResearchSourceKind, ResearchModule> = {
  session: 'memory',
  'tool-result': 'memory',
  memory: 'memory',
  paper: 'papers',
  github: 'github',
  web: 'brainstorm',
  artifact: 'brainstorm',
}

export type ResearchRunOptions = {
  scopeId: string
  selection?: unknown
  signal: AbortSignal
  // Supply only readers bound to sources the host has authorized for this run.
  sources?: Partial<Record<ResearchSourceKind, ResearchSource>>
  limits?: ResearchLimits
}

function positive(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0
}

/** One owner per run. Share this instance across stages, retries and child requests. */
export function createResearchRun(options: ResearchRunOptions) {
  const scopeId = researchIdSchema.parse(options.scopeId)
  const { signal } = options
  const selection = resolveResearchSelection(options.selection)
  const sources = { ...options.sources }
  const limits = researchLimitsSchema.parse(options.limits ?? {})
  let modelCalls = 0
  let modelTokens = 0
  let reservedTokens = 0
  let contextTokens = 0

  function enabled(module: ResearchModule) {
    return !signal.aborted && isResearchEnabled(selection, module)
  }

  function sourceFor(module: ResearchModule, kind: ResearchSourceKind) {
    const sourceModule = owner[kind]
    if (!enabled(module) || !enabled(sourceModule)) return
    if (module === sourceModule || module === 'insights' || module === 'brainstorm') {
      return sources[kind]
    }
  }

  async function search(
    module: ResearchModule,
    kind: ResearchSourceKind,
    input: ResearchQuery,
  ): Promise<ResearchSearchResult> {
    if (signal.aborted) return { status: 'cancelled' }
    const source = sourceFor(module, kind)
    if (!source?.search) return { status: 'unavailable' }
    const query = researchQuerySchema.safeParse(input)
    if (!query.success) return { status: 'unavailable' }
    const { limit, sourceIds } = query.data
    const selected = new Set(sourceIds)
    try {
      const result = await source.search(query.data, signal)
      if (signal.aborted) return { status: 'cancelled' }
      const page = researchPageSchema.safeParse(result)
      if (
        !page.success || page.data.refs.length > limit ||
        page.data.refs.some(ref =>
          ref.scopeId !== scopeId || ref.kind !== kind || !selected.has(ref.sourceId),
        )
      ) return { status: 'unavailable' }
      return { status: 'ok', page: page.data }
    } catch {
      return { status: signal.aborted ? 'cancelled' : 'unavailable' }
    }
  }

  async function resolve(module: ResearchModule, ref: unknown): Promise<EvidenceResolution> {
    if (signal.aborted) return { status: 'cancelled' }
    if (!enabled(module)) return { status: 'unavailable' }
    return resolveEvidence(scopeId, ref, async (key, abort) => {
      return sourceFor(module, key.kind)?.readUnit(key, abort) ?? null
    }, signal)
  }

  // Charge the fully rendered addition, including labels and framing, before injecting.
  function consumeContext(module: ResearchModule, tokens: number): boolean {
    if (
      module === 'insights' || !enabled(module) || !positive(tokens) ||
      tokens > limits.maxContextTokens - contextTokens
    ) return false
    contextTokens += tokens
    return true
  }

  // Reserve synchronously before dispatch. Failed or unmetered attempts keep the charge.
  function reserveModel(module: ResearchModule, upperBound: number) {
    if (
      module === 'insights' || !enabled(module) || !positive(upperBound) ||
      modelCalls >= limits.maxModelCalls ||
      upperBound > limits.maxModelTokens - modelTokens - reservedTokens
    ) return null

    modelCalls++
    reservedTokens += upperBound
    let settled = false
    return {
      settle(actualTokens?: number): void {
        if (settled) return
        settled = true
        reservedTokens -= upperBound
        const charge = positive(actualTokens) ? actualTokens : upperBound
        modelTokens = Math.min(Number.MAX_SAFE_INTEGER, modelTokens + charge)
      },
    }
  }

  return {
    enabled,
    search,
    resolve,
    consumeContext,
    reserveModel,
    usage: () => ({ modelCalls, modelTokens, reservedTokens, contextTokens }),
  }
}

export type ResearchRun = ReturnType<typeof createResearchRun>
