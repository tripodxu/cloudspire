import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../pr/test-environment'
import { getProviderIndexPath, loadProviderIndex } from '../providerTargets'
import { describeUserStateMutations, fingerprintUserState, realUserConfigDir } from '../sandbox'
import { digest, studyNames } from './studySessionTools'
import { requestsAnalysis } from '../../../src/shared/analysisRequest.js'
import { reviewCounts } from '../../../src/shared/researchReview'
import {
  empiricalNote, feasibilityNote, lastReviewNote, missingReviewNote, partialReviewNote, pointRowsNote, reportRecovery,
  studyHandoff, studyRestart,
} from '../../../src/tools/ResearchStudyTool/reportNotes'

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
  let draftReminder = false, revisionHint = false, reportHint = false, checkReminder = false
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
      if (result && block?.type === 'text' && typeof block.text === 'string' &&
          block.text.startsWith('<system-reminder>\nResearch feasibility check.')) checkReminder = true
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
    ...(checkReminder && { checkReminder: true }),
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

type StudyScope = { prompt: string, sources: readonly { name: string, sha256: string }[] }

export function studyGateway(target: StudyTarget, maxTurns: number, signal: AbortSignal, baseline: boolean, outputTokens = 8192,
  scope?: StudyScope) {
  return startGateway(target, maxTurns, signal, baseline ? 'baseline' : 'candidate', outputTokens, scope)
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

// Only the isolated candidate may take the three restricted steps below.
// Bind them to the configured question and the complete prior exchange. Tail
// reminders move on each request, and cache hints move independently of it.
type Rows = NonNullable<StudyRequest['messages']>
function trail(rows: Rows) {
  return digest(JSON.stringify(rows, (key, value) => key === 'cache_control' ? undefined : value))
}

function step(body: StudyRequest) {
  const rows = body.messages
  if (!Array.isArray(rows)) return
  const message = rows.at(-2), reply = rows.at(-1)
  if (message?.role !== 'assistant' || !Array.isArray(message.content) ||
      reply?.role !== 'user' || !Array.isArray(reply.content) || reply.content.length > 2) return
  const calls = message.content.filter(block => block?.type === 'tool_use')
  const call = calls[0], [result, note] = reply.content
  if (calls.length !== 1 || typeof call?.id !== 'string' || !call.id || result?.type !== 'tool_result' ||
      result.tool_use_id !== call.id || result.is_error || (note && (note.type !== 'text' || typeof note.text !== 'string'))) return
  const text = Array.isArray(result.content) && result.content.length === 1 && result.content[0]?.type === 'text'
    ? result.content[0].text : result.content
  if (typeof text !== 'string') return
  try {
    const data = JSON.parse(text)
    if (!data || typeof data !== 'object') return
    return {
      previous: trail(rows.slice(0, -2)), current: trail([...rows.slice(0, -1), { ...reply, content: [result] }]),
      name: call.name, input: call.input, data, note: typeof note?.text === 'string' ? note.text : '',
    }
  } catch { return }
}

type Check = {
  phase: 'ordinary' | 'review' | 'answer'
  current: string
  objectives: string[]
  originals: Set<string>
  reads: Map<string, string>
  points?: boolean
}
const opportunity = ' 2 model turns left including this one. Reserve one for delivery.' +
  ' Finish now with short, separate calls. Keep only essential findings, limitations and reproducible steps. Avoid long reasoning and code dumps. ' +
  lastReviewNote + '\n</system-reminder>'

// No prompts, source data or model text in the checkpoint or its diagnostics.
function advanceCheck(body: StudyRequest, { prompt, sources }: StudyScope, state?: Check): Check | undefined {
  const rows = body.messages
  if (!state && Array.isArray(rows) && rows.length === 1 && rows[0]?.role === 'user') {
    const content = rows[0].content
    if (!Array.isArray(content)) return
    const copy = content.slice(), tail = copy.at(-1)
    if (tail?.type === 'text' && typeof tail.text === 'string' && tail.text.startsWith('<system-reminder>\nResearch planning. ')) copy.pop()
    const user = copy.at(-1)
    if (user?.type !== 'text' || (user.text !== prompt && user.text !== prompt + '\n')) return
    copy[copy.length - 1] = { ...user, text: prompt }
    return { phase: 'ordinary', current: trail([{ ...rows[0], content: copy }]),
      objectives: [], originals: new Set(), reads: new Map() }
  }
  const pair = state && step(body)
  if (!state || !pair || state.current !== pair.previous) return
  const { input, data, name, note, current } = pair
  if (name === nativeStudyTool) {
    if (data.action !== input?.action) return
    if (data.action === 'plan') {
      if (data.status === 'revise' && !state.objectives.length) return { ...state, current }
      if (data.status !== 'planned' || input.purpose !== 'analysis' || input.deliverable ||
          !Array.isArray(data.objectives) || !data.objectives.length || data.objectives.length > 8 ||
          !data.objectives.every((id: unknown, i: number) => typeof id === 'string' && input.objectives?.[i]?.id === id)) return
      return { ...state, current, objectives: data.objectives }
    }
    if (data.action === 'inspect' && ['working', 'idle'].includes(data.status)) {
      // A read before the plan has no active-study reminder. Its handle
      // becomes visible only after an inspection of the same original.
      const reads = new Map(state.reads)
      if (Array.isArray(data.receipts)) for (const row of data.receipts) {
        if (row?.tool === 'mcp__study__read' && row.kind === 'read' && row.state === 'ok' &&
            row.usable === true && row.complete === true && state.originals.has(row.sourceHash) &&
            typeof row.id === 'string' && /^[a-f0-9]{24}$/.test(row.id)) reads.set(row.id, row.sourceHash)
      }
      return { ...state, current, reads }
    }
    if (data.action === 'review' && data.status === 'partial' && reviewCounts(data)?.blocked === state.objectives.length &&
        data.assessments.every((row: { links?: unknown }) => Array.isArray(row.links) && !row.links.length)) return { ...state, current }
    return
  }
  if (name === 'mcp__study__list') return { ...state, current }
  if (name !== 'mcp__study__read' || data.kind !== 'input' || data.name !== input?.name ||
      data.offset !== 0 || data.next !== null || typeof data.text !== 'string' || digest(data.text) !== data.sha256 ||
      !sources.some(item => item.name.startsWith('input/') && item.name === data.name && item.sha256 === data.sha256)) return
  const hash = data.sha256.slice(0, 12)
  const reads = new Map(state.reads)
  if (note.startsWith(start)) {
    for (const match of note.matchAll(/\b([a-f0-9]{24}) read ([a-f0-9]{12}) usable\b/g)) {
      if (match[2] === hash) reads.set(match[1]!, hash)
    }
  }
  return { ...state, current, reads, originals: new Set(state.originals).add(hash) }
}

function restrictedCheck(body: StudyRequest, state: Check) {
  const pair = step(body)
  if (!pair || !state.objectives.length) return
  const { previous, current, name, input, data, note } = pair
  if (state.phase === 'ordinary') {
    if (current !== state.current) return
    const sources = note.match(/\b[a-f0-9]{24}\b/g) ?? []
    if (!sources.length || sources.length > 3 || new Set(sources).size !== sources.length ||
        sources.some(id => !state.reads.has(id)) || note !== '<system-reminder>\n' + feasibilityNote(sources) + '\n</system-reminder>') return
    return { ...state, phase: 'review' as const, reads: new Map(sources.map(id => [id, state.reads.get(id)!])) }
  }
  if (previous !== state.current || name !== nativeStudyTool || !input || data.action !== input.action) return
  const revision = data.status === 'revise' && Array.isArray(data.issues) && data.issues.length > 0
  if (state.phase === 'review') {
    if (!['analyze', 'series'].includes(input.action) || !state.objectives.includes(input.objective) ||
        !state.reads.has(input.source) || (!revision && (data.status !== 'computed' ||
          data.objective !== input.objective || data.sourceHash !== state.reads.get(input.source)))) return
    const points = !revision && input.action === 'series' && !!data.statistics?.points
    const correction = revision ? ' Address the issues, repair and rerun if possible. Otherwise qualify or mark blocked.' : ''
    if (note !== start + (points ? ' ' + pointRowsNote : '') + correction + opportunity) return
    return { ...state, current, phase: 'answer' as const, points }
  }
  if (input.action !== 'review') return
  const opening = start + (state.points ? ' ' + pointRowsNote : '')
  // A rejected review may close with a tool-free gap report only. It
  // cannot issue another tool request or claim the link was verified.
  if (revision) return note === opening + finalNote ? 'delivery' : undefined
  const counts = reviewCounts(data)
  if (!counts || counts.objectives !== state.objectives.length ||
      !data.assessments.every((row: { id: string }) => state.objectives.includes(row.id))) return
  if (note === opening + ' ' + empiricalNote(counts) + (data.status === 'partial' ? ' ' + partialReviewNote : '') + finalNote) return 'delivery'
}

function startGateway(target: StudyTarget, maxTurns: number, signal: AbortSignal, profile: GatewayProfile,
  outputTokens: number, scope?: StudyScope) {
  const created = performance.now()
  const baseline = profile === 'baseline'
  const limit = studyOutputLimit(maxTurns, outputTokens)
  const outputCap = Math.min(target.outputCap ?? limit, limit)
  if (!Number.isSafeInteger(outputCap) || outputCap < 1) throw Error('Invalid provider output limit')
  const key = crypto.randomUUID()
  const receipts: (ReturnType<typeof deliveryFlags> & {
    bytes: number; maxTokens: number; status: number; deliveryControls?: DeliveryControls; requestControls?: DeliveryControls
    // Offset from gateway creation and time to Response or throw. Neither measures body completion.
    sendOffsetMs: number; sendDurationMs?: number
    failure?: ReturnType<typeof transportFailure>
  })[] = []
  // Keep no model-supplied values, request fragments or server errors in diagnostics.
  const rejected = new Set<'aborted' | 'budget' | 'model' | 'output' | 'tools'>()
  const hasStudy = () => receipts.some(row => row.status === 200 && row.studyReminder)
  const empirical = profile === 'candidate' && scope && requestsAnalysis(scope.prompt) ? scope : undefined
  let check: Check | undefined
  let retried = false, closed = false
  const server = Bun.serve({
    port: 0, hostname: '127.0.0.1', idleTimeout: 0, maxRequestBodySize: 2 * 1024 * 1024,
    async fetch(request) {
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/v1/messages' ||
        request.headers.get('x-api-key') !== key) return new Response(null, { status: 403 })
      const body = await request.json() as StudyRequest
      const { resumed, invalidFileStop, ...flags } = deliveryFlags(body)
      const previous = receipts.at(-1)
      const restricted = !!check && check.phase !== 'ordinary'
      const reduced = Array.isArray(body.tools) && body.tools.length === 1 && body.tools[0]?.name === nativeStudyTool
      const remaining = maxTurns - receipts.length
      const transition = check && previous?.status === 200 && Math.min(body.max_tokens, outputCap) <= previous.maxTokens &&
        (restricted || (flags.checkReminder && !retried && remaining >= 3 && reduced)) ? restrictedCheck(body, check) : undefined
      const finish = transition === 'delivery' && flags.forcedNoTools && flags.finalReminder && body.tools?.length === 0
      const follow = transition && transition !== 'delivery' && reduced && (!body.tool_choice || body.tool_choice.type === 'auto')
      // A completed or partial review suppresses non-final reminders, so
      // the last successful study marker may predate the interrupted reply.
      // A discarded file call can end a study early. The only new request
      // is a tool-free report within the original cap. It closes the gateway.
      const afterWrite = flags.fileStop && previous?.status === 200 &&
        (previous.studyReminder || (previous.continuation && hasStudy())) &&
        Math.min(body.max_tokens, outputCap) <= previous.maxTokens
      const delivery = finish || (!restricted && !baseline && (flags.fileStop ? afterWrite : receipts.length === maxTurns - 1) && receipts.length > 0 &&
        flags.forcedNoTools && flags.finalReminder && Array.isArray(body.tools) && !body.tools.length &&
        (!resumed || (previous?.status === 200 && hasStudy())))
      const retry = !baseline && !retried && receipts.length < maxTurns - 1 &&
        previous?.status === 200 && previous.studyReminder && flags.retryReminder && !flags.finalReminder &&
        (!body.tool_choice || body.tool_choice.type === 'auto') &&
        Math.min(body.max_tokens, outputCap) <= previous.maxTokens &&
        Array.isArray(body.tools) && body.tools.length === 1 && body.tools[0]?.name === nativeStudyTool
      const allowedTools = !invalidFileStop && Array.isArray(body.tools) && (restricted || flags.checkReminder ? follow || finish
        : flags.retryReminder ? retry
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
      const details = { bytes: Buffer.byteLength(payload), maxTokens: body.max_tokens, status: 0, ...flags,
        ...(delivery ? { deliveryControls: controls } : { requestControls: controls }),
        ...(delivery && { toolCount: 0 }), ...((retry || follow) && { toolCount: 1 }) }
      if (transition && transition !== 'delivery') check = transition
      else if (empirical && !retried && (!receipts.length || (check && previous?.status === 200))) {
        check = advanceCheck(body, empirical, check)
      } else check = undefined
      if (retry || follow) retried = true
      if (delivery) closed = true
      const sent = performance.now()
      const row: (typeof receipts)[number] = { ...details, sendOffsetMs: Math.floor(sent - created) }
      receipts.push(row)
      try {
        let res: Response
        try {
          res = await target.send(payload, AbortSignal.any([signal, request.signal]), observe)
        } finally {
          row.sendDurationMs = Math.floor(performance.now() - sent)
        }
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
