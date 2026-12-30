import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../pr/test-environment'
import { getProviderIndexPath, loadProviderIndex } from '../providerTargets'
import { describeUserStateMutations, fingerprintUserState, realUserConfigDir } from '../sandbox'
import { studyNames } from './studySessionTools'
import { missingReviewNote, partialReviewNote, reportRecovery, studyHandoff, studyRestart } from '../../../src/tools/ResearchStudyTool/reportNotes'

// Use the CLI wire name here: the host must not initialize the product tool
// registry (or the user's configuration) during a dry run.
export const nativeStudyTool = 'ResearchStudy'

export function expectedStudyTools(baseline: boolean) {
  return baseline ? [...studyNames] : [...studyNames, nativeStudyTool]
}

export function matchesStudyTools(names: unknown, baseline: boolean): names is string[] {
  return matchesGatewayTools(names, baseline ? 'baseline' : 'candidate')
}

type GatewayProfile = 'baseline' | 'candidate' | 'native'

function matchesGatewayTools(names: unknown, profile: GatewayProfile): names is string[] {
  const expected = profile === 'native' ? [nativeStudyTool, 'Read', 'Write', 'Bash'] : expectedStudyTools(profile === 'baseline')
  return Array.isArray(names) && names.length === expected.length && new Set(names).size === expected.length &&
    names.every(name => typeof name === 'string' && expected.includes(name))
}

// Observe only controls already present on this request. The transport can
// omit or translate them. Never infer whether the upstream model honored them.
type Format = 'anthropic' | 'openai_chat' | 'openai_responses'
type ObserveWire = (format: string, body: unknown) => void

function wireControls(format: Format, body: unknown) {
  if (typeof body === 'string') {
    try { body = JSON.parse(body) } catch { body = undefined }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { thinking: 'unavailable', effort: 'unavailable' }
  }
  const fields = body as {
    thinking?: { type?: unknown }, output_config?: { effort?: unknown },
    reasoning_effort?: unknown, reasoning?: { effort?: unknown },
  }
  const effort = format === 'openai_chat' ? fields.reasoning_effort
    : format === 'openai_responses' ? fields.reasoning?.effort : fields.output_config?.effort
  function label(value: unknown, known: string[]) {
    if (value === undefined) return 'omitted'
    return typeof value === 'string' && known.includes(value) ? value : 'other'
  }
  return {
    thinking: label(fields.thinking?.type, ['enabled', 'adaptive', 'disabled']),
    effort: label(effort, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
  }
}
type DeliveryControls = {
  cli: ReturnType<typeof wireControls>
  upstream?: ReturnType<typeof wireControls> & { format: Format }
}

export type StudyTarget = {
  model: string
  outputCap?: number
  modelControls?: Readonly<Record<string, string>>
  send: (body: string, signal: AbortSignal, observe?: ObserveWire) => Promise<Response>
  close: () => void
}

// Only invoked by the opt-in command. The real provider credentials never
// enter the CLI environment, MCP, tool output, summaries or the model context.
export async function openStudyProvider(home: string, outputTokens = 8192): Promise<StudyTarget> {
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
      buildProviderManagedEnv, getPresetDefaultEnv, getPresetUpstreamHeaders } = await import('../../../src/server/services/providerRuntimeEnv')
    const { studyModelControls } = await import('./studyModelControls')
    const { normalizeModelStringForAPI } = await import('../../../src/utils/model/model')
    const { resolveModelApiBaseUrl, resolveModelApiRule } = await import('../../../src/shared/modelApiFormats')
    const { isLoopbackHost } = await import('../../../src/server/h5AccessPolicy')
    const runtime = readSavedProviderRuntime(config, activeId)
    if (!runtime?.provider.models.main) throw Error('No API-backed main model')
    const { provider } = runtime
    const model = normalizeModelStringForAPI(provider.models.main)
    // Match the selected model's product capability mapping. Keep all URLs,
    // auth, image settings and other models in the parent process.
    const modelControls = studyModelControls(model, buildProviderManagedEnv(provider))
    const { outputBudget } = await import('../../../src/server/services/providerTextCompletion')
    const outputCap = outputBudget({ provider, modelId: model, maxTokens: outputTokens })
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
      return { model, outputCap, modelControls, close, send(body, signal, observe) {
        let sent = false
        return handleProxyRequest(
          new Request(url, { method: 'POST', body, signal, headers: { 'content-type': 'application/json' } }), url,
          (input, init) => {
            // A translator recovery retry must not silently spend another request.
            if (sent) throw Error('One upstream dispatch per admitted request')
            sent = true
            observe?.(format, init?.body)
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
    return { model, outputCap, modelControls, close, send(body, signal, observe) {
      observe?.('anthropic', body)
      return dispatch(endpoint, { method: 'POST', body, headers, signal })
    } }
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

// query.ts appends a continuation after an output cutoff. The CLI joins it
// to the reminder from progress.ts with a newline between the two text blocks.
// Match only this top-level pair. A source may quote either instruction.
const continuation = 'Output token limit hit. Resume directly — no apology, no recap of what you were doing. ' +
  'Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.\n'
const recoveryKinds = new Map([
  [continuation, 'continue'], [reportRecovery + '\n', 'report'],
  [studyRestart + '\n', 'restart'], [studyHandoff + '\n', 'handoff'],
] as const)
const finalNote = ' Give a concise final answer now. Write without tools using only results already obtained. ' +
  'Lead with the findings and limitations. State the latest review status. Never imply a failed or missing review passed.\n</system-reminder>'

const start = '<system-reminder>\nActive ResearchStudy. Keep each step short. Do not repeat raw data.'
const filePrefix = start + ' The last file call'
const fileStopNote = filePrefix + ' was truncated and discarded. State this first. Do not claim it was saved or run. Do not retry it.'

const checkedFileStopNote = fileStopNote + ' An earlier file was saved and read back in full. Report that separately. Only the later write was discarded. Readback does not prove execution.'

function isFinalNote(text: unknown, opening = start) {
  if (typeof text !== 'string' || !text.startsWith(opening) || !text.endsWith(finalNote)) return false
  // Match the exact sequence from withStudyReminder, including at most
  // one final review status. Never allow arbitrary prose in a copied note.
  const unverified = ' Report the unverified file status explicitly. Separate saving, complete readback and execution.'
  const prefixEnd = opening === start && text.startsWith(unverified, start.length)
    ? start.length + unverified.length : opening.length
  const middle = text.slice(prefixEnd, -finalNote.length)
  const status = [' ' + missingReviewNote, ' ' + partialReviewNote].find(note => middle.endsWith(note))
  const metadata = (status ? middle.slice(0, -status.length) : middle)
    .replace(/ Incomplete evidence window\. Do not claim full coverage\.$/, '')
  if (!metadata) return true
  const prefix = ' New receipts in order: '
  if (!metadata.startsWith(prefix) || !metadata.endsWith('.')) return false
  const rows = metadata.slice(prefix.length, -1).split(', ', 9)
  return rows.length <= 8 && rows.every(row =>
    /^[a-f0-9]{24} (discovery|read|command|write|delegate|other) ([a-f0-9]{12} )?(usable|context only|pending|failed|partial)$/.test(row))
}

// Observe the CLI wire request before provider translation. Never interpret
// an instruction in source text or a nested tool result as a delivery flag.
function deliveryFlags(body: StudyRequest) {
  const last = Array.isArray(body.messages) ? body.messages.at(-1) : undefined
  let result = false, studyReminder = false, finalReminder = false, retryReminder = false, resumed = false
  let continued = false, fileStop = false, invalidFileStop = false, planningReminder = false
  let draftReminder = false, revisionHint = false, reportHint = false
  let recovery: ReturnType<typeof recoveryKinds.get>
  if (last?.role === 'user' && Array.isArray(last.content)) {
    const [resume, note] = last.content
    if (last.content.length === 2 && resume?.type === 'text') recovery = recoveryKinds.get(resume.text)
    continued = !!recovery &&
      note?.type === 'text' && typeof note.text === 'string' && note.text.startsWith('<system-reminder>\nActive ResearchStudy.') &&
      note.text.endsWith('</system-reminder>')
    resumed = continued && isFinalNote(note.text)
    // Observe a draft prompt on a plain continuation too. It cannot
    // authorize a tool change or establish a prior successful study.
    const draftHint = 'for one short first part now and stop.'
    const revision = 'For a small correction send just '
    draftReminder = continued && note.text.includes(draftHint)
    revisionHint = continued && note.text.includes(revision)
    const tail = last.content.at(-1)
    for (const block of last.content) {
      if (block?.type === 'tool_result') result = true
      // Observability only. A planning hint never unlocks a delivery or a
      // retry. Do not retain text or accept instructions nested in results.
      if (block === tail && (result || resume?.text === continuation) && block?.type === 'text' &&
          typeof block.text === 'string' && block.text.startsWith('<system-reminder>\nResearch planning. ') &&
          block.text.trimEnd().endsWith('</system-reminder>')) planningReminder = true
      if (result && block === tail && block?.type === 'text' && typeof block.text === 'string' &&
          block.text.startsWith('<system-reminder>\nResearch report. ') &&
          block.text.trimEnd().endsWith('</system-reminder>')) reportHint = true
      // A malformed or displaced file report cannot fall through to the
      // ordinary final-turn marker, even in the very last budget slot.
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.startsWith(filePrefix)) {
        if (block !== tail || (!result && !continued) ||
            !(isFinalNote(block.text, fileStopNote) || isFinalNote(block.text, checkedFileStopNote))) invalidFileStop = true
        else fileStop = true
        continue
      }
      if (result && block?.type === 'text' && typeof block.text === 'string' &&
          block.text.startsWith('<system-reminder>\nActive ResearchStudy.') && block.text.trimEnd().endsWith('</system-reminder>')) {
        studyReminder = true
        draftReminder ||= block === tail && block.text.includes(draftHint)
        revisionHint ||= block === tail && block.text.includes(revision)
        finalReminder ||= block.text.includes('Give a concise final answer now.')
        retryReminder ||= block.text.startsWith('<system-reminder>\nActive ResearchStudy. The previous ResearchStudy call was truncated.')
      }
    }
  }
  return {
    forcedNoTools: body.tool_choice?.type === 'none', studyReminder: studyReminder || resumed || fileStop,
    finalReminder: finalReminder || resumed || fileStop, ...(retryReminder && { retryReminder }), ...(resumed && { resumed }),
    ...(planningReminder && { planningReminder: true }),
    ...(reportHint && { reportHint: true }),
    ...(draftReminder && { draftReminder: true }),
    ...(revisionHint && { revisionHint: true }),
    ...(fileStop && { fileStop: true }),
    ...(invalidFileStop && { invalidFileStop: true }),
    // A continuation alone cannot authorize a reduced tool list.
    ...(continued && { continuation: true, recovery }),
  }
}

// Longer individual responses must fit inside the original maximum study
// budget. The default trial and each provider's own ceiling remain unchanged.
export function studyOutputLimit(turns: number, tokens: number) {
  if (!Number.isSafeInteger(turns) || turns < 1 || turns > 24 ||
      !Number.isSafeInteger(tokens) || tokens < 1 || tokens > 16384 || turns * tokens > 24 * 8192) {
    throw Error('Invalid study budget. Limit the product of --max-turns and --output-tokens to 196608.')
  }
  return tokens
}

export function studyGateway(target: StudyTarget, maxTurns: number, signal: AbortSignal, baseline: boolean, outputTokens = 8192) {
  return startGateway(target, maxTurns, signal, baseline ? 'baseline' : 'candidate', outputTokens)
}

// A separate caller opts into the fixed native CLI profile. The replay
// gateway cannot select this profile or add local tools to an MCP session.
export function nativeStudyGateway(target: StudyTarget, maxTurns: number, signal: AbortSignal, outputTokens = 8192) {
  return startGateway(target, maxTurns, signal, 'native', outputTokens)
}

// Neither a thrown fetch error nor its code is safe to copy into an export.
// A missing response is distinct from an HTTP error or a model cutoff.
function transportFailure(error: unknown, aborted: boolean) {
  if (aborted) return 'aborted'
  if (!error || typeof error !== 'object') return 'unknown'
  const detail = error as { name?: unknown, code?: unknown, cause?: { code?: unknown } }
  if (detail.name === 'AbortError') return 'aborted'
  if (detail.name === 'TimeoutError') return 'timeout'
  const code = detail.code ?? detail.cause?.code
  if (typeof code !== 'string') return 'unknown'
  if (/^(?:ENOTFOUND|EAI_AGAIN|EAI_NONAME)$/.test(code)) return 'dns'
  if (/^(?:ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT)$/.test(code)) return 'timeout'
  if (/^(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ENETUNREACH|EHOSTUNREACH|ConnectionRefused|ConnectionClosed|SocketClosed)$/.test(code)) return 'connection'
  if (/^(?:ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_VERIFY_|UNABLE_TO_GET_ISSUER_|DEPTH_ZERO_SELF_SIGNED_)/.test(code)) return 'tls'
  return 'unknown'
}

function startGateway(target: StudyTarget, maxTurns: number, signal: AbortSignal, profile: GatewayProfile, outputTokens: number) {
  const baseline = profile === 'baseline'
  const limit = studyOutputLimit(maxTurns, outputTokens)
  const outputCap = Math.min(target.outputCap ?? limit, limit)
  if (!Number.isSafeInteger(outputCap) || outputCap < 1) throw Error('Invalid provider output limit')
  const key = crypto.randomUUID()
  const receipts: (ReturnType<typeof deliveryFlags> & {
    bytes: number; maxTokens: number; status: number; deliveryControls?: DeliveryControls; requestControls?: DeliveryControls
    failure?: ReturnType<typeof transportFailure>
  })[] = []
  // Keep no model-supplied values, request fragments or server errors in diagnostics.
  const rejected = new Set<'aborted' | 'budget' | 'model' | 'output' | 'tools'>()
  const hasStudy = () => receipts.some(row => row.status === 200 && row.studyReminder)
  let retried = false, closed = false
  const server = Bun.serve({
    port: 0, hostname: '127.0.0.1', idleTimeout: 0, maxRequestBodySize: 2 * 1024 * 1024,
    async fetch(request) {
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/v1/messages' ||
        request.headers.get('x-api-key') !== key) return new Response(null, { status: 403 })
      const body = await request.json() as StudyRequest
      const { resumed, invalidFileStop, ...flags } = deliveryFlags(body)
      const previous = receipts.at(-1)
      // A completed or partial review suppresses non-final reminders, so
      // the last successful study marker may predate the interrupted reply.
      // A discarded file call can end a study early. The only new request
      // is a tool-free report within the original cap. It closes the gateway.
      const afterWrite = flags.fileStop && previous?.status === 200 &&
        (previous.studyReminder || (previous.continuation && hasStudy())) &&
        Math.min(body.max_tokens, outputCap) <= previous.maxTokens
      const delivery = !baseline && (flags.fileStop ? afterWrite : receipts.length === maxTurns - 1) && receipts.length > 0 &&
        flags.forcedNoTools && flags.finalReminder && Array.isArray(body.tools) && !body.tools.length &&
        (!resumed || (previous?.status === 200 && hasStudy()))
      const retry = !baseline && !retried && receipts.length < maxTurns - 1 &&
        previous?.status === 200 && previous.studyReminder && flags.retryReminder && !flags.finalReminder &&
        (!body.tool_choice || body.tool_choice.type === 'auto') &&
        Math.min(body.max_tokens, outputCap) <= previous.maxTokens &&
        Array.isArray(body.tools) && body.tools.length === 1 && body.tools[0]?.name === nativeStudyTool
      const allowedTools = !invalidFileStop && Array.isArray(body.tools) && (flags.retryReminder ? retry
        : resumed || flags.fileStop || (flags.finalReminder && flags.forcedNoTools) ? delivery
        : matchesGatewayTools(body.tools.map(tool => tool?.name), profile))
      const reason = signal.aborted ? 'aborted'
        : closed || receipts.length >= maxTurns ? 'budget'
        : body.model !== target.model ? 'model'
        : !Number.isSafeInteger(body.max_tokens) || body.max_tokens <= 0 || body.max_tokens > limit ? 'output'
        : !allowedTools ? 'tools' : undefined
      if (reason) {
        rejected.add(reason)
        return new Response(null, { status: 400 })
      }
      body.max_tokens = Math.min(body.max_tokens, outputCap)
      const payload = JSON.stringify(body)
      const controls: DeliveryControls = { cli: wireControls('anthropic', body) }
      const observe: ObserveWire = (format, wire) => {
        if (format === 'anthropic' || format === 'openai_chat' || format === 'openai_responses') {
          controls.upstream = { format, ...wireControls(format, wire) }
        }
      }
      const row: (typeof receipts)[number] = { bytes: Buffer.byteLength(payload), maxTokens: body.max_tokens, status: 0, ...flags,
        ...(delivery ? { deliveryControls: controls } : { requestControls: controls }),
        ...(delivery && { toolCount: 0 }), ...(retry && { toolCount: 1 }) }
      if (retry) retried = true
      if (delivery) closed = true
      receipts.push(row)
      try {
        const res = await target.send(payload, AbortSignal.any([signal, request.signal]), observe)
        row.status = res.status
        if (res.ok) return res
        await res.body?.cancel()
      } catch (error) {
        if (!row.status) row.failure = transportFailure(error, signal.aborted || request.signal.aborted)
      }
      return new Response(null, { status: 400 })
    },
  })
  return {
    key, endpoint: server.url.origin, receipts, outputCap, blocked: () => rejected.size > 0,
    rejectedBy: () => [...rejected], close: () => server.stop(true),
  }
}
