import { z } from 'zod/v4'
import { normalizeAnthropicBaseUrl } from '../../../../services/api/anthropicBaseUrl.js'
import { resolveModelApiBaseUrl, resolveModelApiRule } from '../../../../shared/modelApiFormats.js'
import { AbortError, getErrnoCode, isAbortError } from '../../../../utils/errors.js'
import { normalizeModelStringForAPI } from '../../../../utils/model/model.js'
import { getTokenCountFromUsage } from '../../../../utils/tokens.js'
import { isLoopbackHost } from '../../../h5AccessPolicy.js'
import { buildOpenaiEndpoint, isAzureOpenaiEndpoint } from '../../../proxy/openaiEndpoint.js'
import { anthropicToOpenaiChat } from '../../../proxy/transform/anthropicToOpenaiChat.js'
import { anthropicToOpenaiResponses } from '../../../proxy/transform/anthropicToOpenaiResponses.js'
import { openaiUsageToAnthropic } from '../../../proxy/transform/usage.js'
import type { AnthropicRequest } from '../../../proxy/transform/types.js'
import type { SavedProvider } from '../../../types/provider.js'
import { getNetworkProxyFetchOptions, loadNetworkSettings, resolveProviderNetworkSettings } from '../../networkSettings.js'
import { outputBudget, stripThinkBlocks } from '../../providerTextCompletion.js'
import {
  buildProviderAuthEnv, getPresetDefaultEnv, getPresetModelApiFormats, getPresetUpstreamHeaders,
  resolveProviderApiFormat, resolveProviderApiKey,
} from '../../providerRuntimeEnv.js'
import { fingerprint } from './artifacts.js'
import type { BoundModel, ModelResponse } from './inference.js'

const block = z.object({ type: z.string(), text: z.string().optional() })
const responseSchema = z.object({
  content: z.array(block).optional(),
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).optional(),
  output: z.array(z.object({ type: z.string(), content: z.array(block).optional() })).optional(),
  usage: z.unknown().optional(),
})
const count = z.int().nonnegative().optional()
const counters = z.object({
  input_tokens: count, output_tokens: count, prompt_tokens: count, completion_tokens: count, total_tokens: count,
  cache_creation_input_tokens: count, cache_read_input_tokens: count,
  input_tokens_details: z.object({ cached_tokens: count }).optional(),
  prompt_tokens_details: z.object({ cached_tokens: count }).optional(),
})

// Only the native transport can opt in to the workflow's one metered retry.
// Never attach the upstream URL, error cause, headers or response body.
export class RetryableModelError extends Error {
  constructor(readonly delayMs = 0) {
    super('Model unavailable')
  }
}

const temporaryNetworkCodes = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ConnectionRefused', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN',
  'ENETUNREACH', 'EHOSTUNREACH', 'ERR_NETWORK', 'ERR_SOCKET_CLOSED', 'ERR_STREAM_PREMATURE_CLOSE',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
])

function httpFailure(response: Response) {
  const unavailable = Error('Model unavailable')
  if (![429, 500, 502, 503, 504, 529].includes(response.status)) return unavailable
  const after = response.headers.get('retry-after')
  if (after === null) return response.status === 429 ? unavailable : new RetryableModelError()
  // A rate limit needs an explicit future retry point. Do not truncate a long
  // wait to the remaining workflow time, or interpret an invalid date as zero.
  const delay = /^\d+$/.test(after) ? Number(after) * 1000
    : new Date(after).toUTCString() === after ? Date.parse(after) - Date.now() : NaN
  return Number.isSafeInteger(delay) && delay > 0 ? new RetryableModelError(delay) : unavailable
}

async function responseText(response: Response, format: string): Promise<ModelResponse> {
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {})
    throw httpFailure(response)
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    if ((size += chunk.byteLength) > 512 * 1024) throw Error('Response too large')
    chunks.push(chunk)
  }
  const body = responseSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  const raw = format === 'anthropic' ? body.content?.filter(b => b.type === 'text').map(b => b.text).join('')
    : format === 'openai_chat' ? body.choices?.[0]?.message.content
    : body.output?.filter(b => b.type === 'message').flatMap(b => b.content ?? [])
      .filter(b => b.type === 'output_text').map(b => b.text).join('')
  const text = stripThinkBlocks(raw ?? '').trim()
  if (!text) throw Error('Missing text')
  const billed = counters.safeParse(body.usage)
  if (!billed.success) return { text }
  const usage = format === 'anthropic' ? billed.data : openaiUsageToAnthropic(billed.data)
  const total = getTokenCountFromUsage(usage as Parameters<typeof getTokenCountFromUsage>[0])
  const outputTokens = usage.output_tokens ?? 0
  if (billed.data.total_tokens !== undefined && billed.data.total_tokens !== total) return { text }
  return { text, usage: { inputTokens: total - outputTokens, outputTokens } }
}

/** Reuse saved API routes, model mapping, proxy policy and wire codecs. No SDK-level retries. */
export function bindModel(
  provider: SavedProvider, requested: string, current: () => boolean,
): BoundModel | undefined {
  if (!requested || !provider.baseUrl || provider.runtimeKind !== 'anthropic_compatible' ||
    provider.requestCompatibility?.outputTokenField === 'omit') return
  const model = normalizeModelStringForAPI(requested)
  const rule = resolveModelApiRule(getPresetModelApiFormats(provider.presetId), model)
  const format = rule?.apiFormat ?? resolveProviderApiFormat(provider)
  const base = resolveModelApiBaseUrl(provider.baseUrl, rule)
  if (format !== 'anthropic' && format !== 'openai_chat' && format !== 'openai_responses') return
  if (!URL.canParse(base) || isAzureOpenaiEndpoint(base)) return
  const target = new URL(base)
  if (target.username || target.password || target.search || target.hash ||
    (target.protocol !== 'https:' && !(target.protocol === 'http:' && isLoopbackHost(target.hostname)))) return
  const url = format === 'anthropic' ? normalizeAnthropicBaseUrl(base).replace(/\/+$/, '') + '/v1/messages'
    : buildOpenaiEndpoint(base, format === 'openai_chat' ? 'chat/completions' : 'responses')
  const defaults = getPresetDefaultEnv(provider.presetId)
  const key = resolveProviderApiKey(provider, defaults)
  const headers = new Headers({ 'Content-Type': 'application/json' })
  const presetHeaders = getPresetUpstreamHeaders(provider.presetId)
  for (const [name, value] of Object.entries(presetHeaders)) {
    if (value.includes('{')) return
    headers.set(name, value)
  }
  if (format === 'anthropic') {
    const auth = buildProviderAuthEnv(provider, defaults, false)
    if (auth.ANTHROPIC_API_KEY) headers.set('x-api-key', auth.ANTHROPIC_API_KEY)
    if (auth.ANTHROPIC_AUTH_TOKEN) headers.set('Authorization', 'Bearer ' + auth.ANTHROPIC_AUTH_TOKEN)
    headers.set('anthropic-version', '2023-06-01')
  } else if (key) headers.set('Authorization', 'Bearer ' + key)
  if (!headers.has('x-api-key') && !headers.has('Authorization') && !isLoopbackHost(target.hostname)) return
  return {
    id: fingerprint(provider.id, model, format, url),
    label: provider.name + ' · ' + model + ' · ' + target.host,
    async prepare(request) {
      if (!current()) return null
      const max = outputBudget({ provider, modelId: model, maxTokens: request.maxOutputTokens })
      const source: AnthropicRequest = {
        model, max_tokens: max, system: request.system, stream: false,
        // The metered study requires a complete JSON answer within the same
        // small output budget as the other structured provider completions.
        ...(format === 'anthropic' && { thinking: { type: 'disabled' as const } }),
        messages: [{ role: 'user', content: request.content }],
      }
      const options = { requestCompatibility: provider.requestCompatibility }
      const wire = format === 'anthropic' ? source : format === 'openai_chat'
        ? anthropicToOpenaiChat(source, options) : anthropicToOpenaiResponses(source, options)
      const outputLimit = 'max_output_tokens' in wire ? wire.max_output_tokens
        : 'max_completion_tokens' in wire ? wire.max_completion_tokens : 'max_tokens' in wire ? wire.max_tokens : undefined
      if (!outputLimit || outputLimit > max) return null
      const body = JSON.stringify(wire)
      const settings = resolveProviderNetworkSettings(await loadNetworkSettings(), provider.proxy)
      const network = getNetworkProxyFetchOptions(settings, url)
      return {
        body, outputLimit, current,
        async send(signal) {
          if (signal.aborted) throw new AbortError('Request cancelled')
          if (!current()) throw Error('Provider changed')
          try {
            const response = await fetch(url, { ...network, method: 'POST', body, headers, signal, redirect: 'error' })
            return await responseText(response, format)
          } catch (error) {
            if (signal.aborted || isAbortError(error)) throw new AbortError('Request cancelled')
            if (!current()) throw Error('Provider changed')
            if (error instanceof RetryableModelError) throw error
            const code = getErrnoCode(error) ?? (error instanceof Error ? getErrnoCode(error.cause) : undefined)
            if (code && temporaryNetworkCodes.has(code)) throw new RetryableModelError()
            throw Error('Model unavailable')
          }
        },
      }
    },
  }
}
