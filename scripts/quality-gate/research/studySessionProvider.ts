import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../pr/test-environment'
import { getProviderIndexPath, loadProviderIndex } from '../providerTargets'
import { describeUserStateMutations, fingerprintUserState, realUserConfigDir } from '../sandbox'
import { studyNames } from './studySessionTools'

// Use the CLI wire name here: the host must not initialize the product tool
// registry (or the user's configuration) during a dry run.
export const nativeStudyTool = 'ResearchStudy'

export function expectedStudyTools(baseline: boolean) {
  return baseline ? [...studyNames] : [...studyNames, nativeStudyTool]
}

export function matchesStudyTools(names: unknown, baseline: boolean): names is string[] {
  const expected = expectedStudyTools(baseline)
  return Array.isArray(names) && names.length === expected.length && new Set(names).size === expected.length &&
    names.every(name => typeof name === 'string' && expected.includes(name))
}

export type StudyTarget = {
  model: string
  outputCap?: number
  send: (body: string, signal: AbortSignal) => Promise<Response>
  close: () => void
}

// Only invoked by the opt-in command. The real provider credentials never
// enter the CLI environment, MCP, tool output, summaries or the model context.
export async function openStudyProvider(home: string): Promise<StudyTarget> {
  const config = realUserConfigDir()
  const before = fingerprintUserState(config)
  const { activeId } = loadProviderIndex(config)
  if (!activeId) throw Error('An active saved API provider is required')
  const original = { ...process.env }
  const env = createSandboxedTestEnvironment(home, { CLOUDSPIRE_SKIP_DOTENV: '1', DISABLE_TELEMETRY: '1' })
  function close() {
    for (const name of Object.keys(process.env)) delete process.env[name]
    Object.assign(process.env, original)
    if (describeUserStateMutations(before, fingerprintUserState(config)).length) throw Error('User state changed')
  }
  try {
    for (const name of Object.keys(process.env)) delete process.env[name]
    Object.assign(process.env, env)
    const { readSavedProviderRuntime, getPresetModelApiFormats, resolveProviderApiFormat, buildProviderAuthEnv,
      getPresetDefaultEnv, getPresetUpstreamHeaders } = await import('../../../src/server/services/providerRuntimeEnv')
    const { normalizeModelStringForAPI } = await import('../../../src/utils/model/model')
    const { resolveModelApiBaseUrl, resolveModelApiRule } = await import('../../../src/shared/modelApiFormats')
    const { isLoopbackHost } = await import('../../../src/server/h5AccessPolicy')
    const runtime = readSavedProviderRuntime(config, activeId)
    if (!runtime?.provider.models.main) throw Error('No API-backed main model')
    const { provider } = runtime
    const model = normalizeModelStringForAPI(provider.models.main)
    const { outputBudget } = await import('../../../src/server/services/providerTextCompletion')
    const outputCap = outputBudget({ provider, modelId: model, maxTokens: 8192 })
    if (!Number.isSafeInteger(outputCap) || outputCap < 1) throw Error('Invalid provider output limit')
    const rule = resolveModelApiRule(getPresetModelApiFormats(provider.presetId), model)
    const format = rule?.apiFormat ?? resolveProviderApiFormat(provider)
    const target = new URL(resolveModelApiBaseUrl(provider.baseUrl, rule))
    if (!['anthropic', 'openai_chat', 'openai_responses'].includes(format) ||
      target.username || target.password || target.search || target.hash ||
      target.protocol !== 'https:' && !(target.protocol === 'http:' && isLoopbackHost(target.hostname)) ||
      provider.requestCompatibility?.outputTokenField === 'omit') throw Error('Unsupported study endpoint')
    const { getNetworkProxyFetchOptions, loadNetworkSettings, resolveProviderNetworkSettings } =
      await import('../../../src/server/services/networkSettings')
    const settings = resolveProviderNetworkSettings(await loadNetworkSettings(), provider.proxy)
    const dispatch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin !== target.origin || loadProviderIndex(config).activeId !== activeId) throw Error('Provider changed')
      return fetch(input, { ...init, ...getNetworkProxyFetchOptions(settings, url.href), redirect: 'error' })
    }
    if (runtime.needsProxy) {
      // The normal compatibility translator reads only this isolated provider.
      mkdirSync(join(env.CLAUDE_CONFIG_DIR, 'cloudspire'), { recursive: true })
      writeFileSync(getProviderIndexPath(env.CLAUDE_CONFIG_DIR), JSON.stringify({
        activeId, providers: [provider],
      }), { flag: 'wx', mode: 0o600 })
      const { handleProxyRequest } = await import('../../../src/server/proxy/handler')
      const url = new URL('http://127.0.0.1/proxy/providers/' + encodeURIComponent(activeId) + '/v1/messages')
      return { model, outputCap, close, send(body, signal) {
        let sent = false
        return handleProxyRequest(
          new Request(url, { method: 'POST', body, signal, headers: { 'content-type': 'application/json' } }), url,
          (input, init) => {
            // A translator recovery retry must not silently spend another request.
            if (sent) throw Error('One upstream dispatch per admitted request')
            sent = true
            return dispatch(input, init)
          },
        )
      } }
    }
    if (format !== 'anthropic') throw Error('Unsupported direct study format')
    const { normalizeAnthropicBaseUrl } = await import('../../../src/services/api/anthropicBaseUrl')
    const endpoint = normalizeAnthropicBaseUrl(target.href).replace(/\/+$/, '') + '/v1/messages'
    const headers = new Headers({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01' })
    for (const [name, value] of Object.entries(getPresetUpstreamHeaders(provider.presetId))) {
      if (!value.includes('{')) headers.set(name, value)
    }
    const auth = buildProviderAuthEnv(provider, getPresetDefaultEnv(provider.presetId), false)
    if (auth.ANTHROPIC_API_KEY) headers.set('x-api-key', auth.ANTHROPIC_API_KEY)
    if (auth.ANTHROPIC_AUTH_TOKEN) headers.set('authorization', 'Bearer ' + auth.ANTHROPIC_AUTH_TOKEN)
    if (!headers.has('authorization') && !headers.has('x-api-key') && !isLoopbackHost(target.hostname)) throw Error('No API key')
    return { model, outputCap, close, send: (body, signal) => dispatch(endpoint, { method: 'POST', body, headers, signal }) }
  } catch (error) {
    close()
    throw error
  }
}

type StudyRequest = {
  model: string
  max_tokens: number
  tools?: { name: string }[]
  tool_choice?: { type?: string }
  messages?: { role?: string; content?: unknown }[]
}

// Observe the CLI wire request before provider translation. Never interpret
// an instruction in source text or a nested tool result as a delivery flag.
function deliveryFlags(body: StudyRequest) {
  const last = Array.isArray(body.messages) ? body.messages.at(-1) : undefined
  let result = false, studyReminder = false, finalReminder = false, retryReminder = false
  if (last?.role === 'user' && Array.isArray(last.content)) {
    for (const block of last.content) {
      if (block?.type === 'tool_result') result = true
      if (result && block?.type === 'text' && typeof block.text === 'string' &&
          block.text.startsWith('<system-reminder>\nActive ResearchStudy.') && block.text.trimEnd().endsWith('</system-reminder>')) {
        studyReminder = true
        finalReminder ||= block.text.includes('Give a concise final answer now.')
        retryReminder ||= block.text.startsWith('<system-reminder>\nActive ResearchStudy. The previous ResearchStudy call was truncated.')
      }
    }
  }
  return { forcedNoTools: body.tool_choice?.type === 'none', studyReminder, finalReminder,
    ...(retryReminder && { retryReminder }) }
}

export function studyGateway(target: StudyTarget, maxTurns: number, signal: AbortSignal, baseline: boolean) {
  const key = crypto.randomUUID()
  const receipts: (ReturnType<typeof deliveryFlags> & { bytes: number; maxTokens: number; status: number })[] = []
  // Keep no model-supplied values, request fragments or server errors in diagnostics.
  const rejected = new Set<'aborted' | 'budget' | 'model' | 'output' | 'tools'>()
  let retried = false
  const server = Bun.serve({
    port: 0, hostname: '127.0.0.1', idleTimeout: 0, maxRequestBodySize: 2 * 1024 * 1024,
    async fetch(request) {
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/v1/messages' ||
        request.headers.get('x-api-key') !== key) return new Response(null, { status: 403 })
      const body = await request.json() as StudyRequest
      const flags = deliveryFlags(body)
      const delivery = !baseline && receipts.length === maxTurns - 1 && receipts.length > 0 &&
        flags.forcedNoTools && flags.finalReminder && Array.isArray(body.tools) && !body.tools.length
      const previous = receipts.at(-1)
      const retry = !baseline && !retried && receipts.length < maxTurns - 1 &&
        previous?.status === 200 && previous.studyReminder && flags.retryReminder && !flags.finalReminder &&
        (!body.tool_choice || body.tool_choice.type === 'auto') &&
        Math.min(body.max_tokens, target.outputCap ?? 8192) <= previous.maxTokens &&
        Array.isArray(body.tools) && body.tools.length === 1 && body.tools[0]?.name === nativeStudyTool
      const reason = signal.aborted ? 'aborted'
        : receipts.length >= maxTurns ? 'budget'
        : body.model !== target.model ? 'model'
        : !Number.isSafeInteger(body.max_tokens) || body.max_tokens <= 0 || body.max_tokens > 8192 ? 'output'
        : !Array.isArray(body.tools) || (flags.retryReminder ? !retry
          : !delivery && !matchesStudyTools(body.tools.map(tool => tool?.name), baseline))
          ? 'tools' : undefined
      if (reason) {
        rejected.add(reason)
        return new Response(null, { status: 400 })
      }
      body.max_tokens = Math.min(body.max_tokens, target.outputCap ?? 8192)
      const payload = JSON.stringify(body)
      const row = { bytes: Buffer.byteLength(payload), maxTokens: body.max_tokens, status: 0, ...flags,
        ...(delivery && { toolCount: 0 }), ...(retry && { toolCount: 1 }) }
      if (retry) retried = true
      receipts.push(row)
      try {
        const res = await target.send(payload, AbortSignal.any([signal, request.signal]))
        row.status = res.status
        if (res.ok) return res
        await res.body?.cancel()
      } catch { /* Never forward endpoint failures containing private provider metadata. */ }
      return new Response(null, { status: 400 })
    },
  })
  return {
    key, endpoint: server.url.origin, receipts, blocked: () => rejected.size > 0,
    rejectedBy: () => [...rejected], close: () => server.stop(true),
  }
}
