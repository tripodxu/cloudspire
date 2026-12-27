import { afterEach, expect, spyOn, test } from 'bun:test'
import type { ToolUseContext } from '../../Tool.js'
import * as claude from '../../services/api/claude.js'
import * as backend from './backend.js'
import { WebSearchTool } from './WebSearchTool.js'

const sensitive = 'synthetic-user@fixture.invalid fixture-credential'
const hit = { title: 'Survey', url: 'https://example.invalid/publication' }
const page = (content: unknown) => ({ type: 'web_search_tool_result', tool_use_id: 'fixture', content })
const answer = (...content: unknown[]) => ({ type: 'assistant', message: { content } })
const apiFailure = { ...answer({ type: 'text', text: sensitive }), isApiErrorMessage: true }
const failedPage = page({ type: 'web_search_tool_result_error', error_code: 'too_many_requests' })
let fetchMock: ReturnType<typeof spyOn> | undefined
afterEach(() => fetchMock?.mockRestore())

async function search(
  events: unknown[],
  options: { disabled?: boolean; fallback?: Response; controller?: AbortController } = {},
) {
  const { disabled, fallback, controller = new AbortController() } = options
  const resolver = spyOn(backend, 'resolveWebSearchProvider').mockReturnValue({
    provider: disabled ? 'disabled' : 'anthropic', settings: { tavilyApiKey: 'fixture-fallback' },
  })
  const mark = spyOn(backend, 'markAnthropicNativeUnsupported').mockImplementation(() => {})
  const stream = spyOn(claude, 'queryModelWithStreaming').mockImplementation(async function* () {
    for (const event of events) {
      if (event instanceof Error) throw event
      if (typeof event === 'function') {
        event()
        continue
      }
      yield event as never
    }
  })
  fetchMock = spyOn(globalThis, 'fetch')
  if (fallback) fetchMock.mockResolvedValue(fallback)
  else fetchMock.mockRejectedValue(new Error('Offline fixture'))
  try {
    const { data } = await WebSearchTool.call({ query: 'fixture search' }, {
      abortController: controller, options: { mainLoopModel: 'fixture', agentDefinitions: { activeAgents: [] } },
      getAppState: () => ({ toolPermissionContext: {} }),
    } as unknown as ToolUseContext, undefined as never, undefined as never, undefined)
    expect(stream).toHaveBeenCalledTimes(disabled ? 0 : 1)
    expect(fetchMock).toHaveBeenCalledTimes(fallback ? 1 : 0)
    expect(mark).toHaveBeenCalledTimes(fallback ? 1 : 0)
    expect(Object.keys(data).sort()).toEqual(['durationSeconds', 'query', 'results'])
    expect(JSON.stringify(data)).not.toContain(sensitive)
    return WebSearchTool.mapToolResultToToolResultBlockParam(data, 'call')
  } finally {
    stream.mockRestore()
    mark.mockRestore()
    resolver.mockRestore()
  }
}

test('unconfigured search reports a tool error without requiring nonexistent citations', async () => {
  const block = await search([], { disabled: true })
  expect(block.is_error).toBeTrue()
  expect(block.content).toContain('not configured')
  expect(block.content).not.toContain('MUST include')
})

for (const [name, event] of [
  ['terminal API error', apiFailure], ['failed search', answer(failedPage)],
  ['commentary without a search', answer({ type: 'text', text: 'A plausible unsupported answer' })],
] as const) {
  test(name + ' cannot be presented as a completed search', async () => {
    const block = await search([event])
    expect(block.is_error).toBeTrue()
    expect(block.content).not.toContain('MUST include')
    expect(block.content).not.toContain('No links found')
    expect(block.content).not.toContain('A plausible unsupported answer')
  })
}

test('a completed empty result is not a failed request or a demand for citations', async () => {
  const block = await search([answer(page([]))])
  expect(block.is_error).not.toBeTrue()
  expect(block.content).toContain('No links found')
  expect(block.content).not.toContain('MUST include')
})

test('untrusted links and an unsuccessful page cannot manufacture a usable citation', async () => {
  const block = await search([answer(failedPage, page([{ ...hit, url: 'javascript:invalid' }]))])
  expect(block.is_error).toBeTrue()
  expect(block.content).not.toContain('javascript:')
  expect(block.content).not.toContain('MUST include')
})

test('a rejected native request reports a safe failure instead of upstream diagnostics', async () => {
  await expect(search([new Error(sensitive)])).rejects.toThrow(/native web search failed/i)
})

test('only an existing native schema mismatch selects the configured fallback once', async () => {
  const fallback = Response.json({ results: [hit] })
  const block = await search([new Error('unsupported tool schema ' + sensitive)], { fallback })
  expect(block.content).toContain('Search provider: tavily')
  expect(block.content).toContain(hit.url)
  expect(block.content).not.toContain(sensitive)
})

test('a stream ending after cancellation cannot return a usable source', async () => {
  const controller = new AbortController()
  const cancel = () => controller.abort(new Error('cancelled by caller'))
  await expect(search([answer(page([hit])), cancel], { controller })).rejects.toThrow('cancelled by caller')
  expect(fetchMock).not.toHaveBeenCalled()
})

for (const [name, event] of [['API error', apiFailure], ['search error', answer(failedPage)]] as const) {
  test('a partial ' + name + ' retains the successful source and marks incomplete coverage', async () => {
    const block = await search([answer(page([hit])), event])
    expect(block.is_error).not.toBeTrue()
    expect(block.content).toMatch(/partial|incomplete/i)
    expect(block.content).toContain(hit.url)
    expect(block.content).toContain('markdown hyperlinks')
  })
}

test('ordinary success keeps its links and commentary in the original format', async () => {
  const block = await search([answer(page([hit]), { type: 'text', text: 'Search summary' })])
  expect(block.is_error).not.toBeTrue()
  expect(block.content).toContain('Links: ' + JSON.stringify([hit]) + '\n\nSearch summary')
  expect(block.content).toContain('markdown hyperlinks')
})

test('replaying older output does not repeat arbitrary diagnostics or turn a malformed link into a citation', () => {
  const replay = (results: unknown[]) => WebSearchTool.mapToolResultToToolResultBlockParam({
    query: 'old search', results: results as never, durationSeconds: 1,
  }, 'old-call')
  const error = replay(['API Error: ' + sensitive])
  expect(error.is_error).toBeTrue()
  expect(error.content).not.toContain(sensitive)
  const invalid = replay([null, { tool_use_id: 'old', content: [{ ...hit, url: 'not-a-url' }] }])
  expect(invalid.content).not.toContain('MUST include')
  expect(invalid.content).not.toContain('not-a-url')
  const valid = replay([null, { tool_use_id: 'old', content: [hit] }])
  expect(valid.content).toContain(hit.url)
})

test('a partial external result does not expose credentials in a malformed URL', async () => {
  const invalid = { ...hit, url: 'https://synthetic:fixture-credential@example.invalid/path' }
  fetchMock = spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ results: [hit, invalid] }))
    .mockResolvedValueOnce(Response.json({ results: [invalid] }))
  const call = () => backend.searchWithExternalProvider('tavily', { query: 'fixture' }, 'fake', new AbortController().signal)
  const result = await call()
  expect(JSON.stringify(result)).not.toContain('fixture-credential')
  const block = WebSearchTool.mapToolResultToToolResultBlockParam(result, 'call')
  expect(block.content).toContain(hit.url)
  expect(block.content).toMatch(/partial|incomplete/i)
  await expect(call()).rejects.toThrow('invalid results payload')
})

for (const provider of ['tavily', 'brave'] as const) {
  test(provider + ' exposes the failure code without echoing upstream identities or retrying', async () => {
    fetchMock = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: sensitive }, { status: 429 }))
    const call = backend.searchWithExternalProvider(provider, { query: 'fixture' }, 'fake', new AbortController().signal)
    await expect(call).rejects.toThrow('429')
    await expect(call).rejects.not.toThrow(sensitive)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  test(provider + ' differentiates an invalid payload from a real empty list', async () => {
    fetchMock = spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ error: sensitive }))
      .mockResolvedValueOnce(Response.json(provider === 'brave' ? { web: { results: [] } } : { results: [] }))
    const call = () => backend.searchWithExternalProvider(provider, { query: 'fixture' }, 'fake', new AbortController().signal)
    await expect(call()).rejects.toThrow('invalid results payload')
    expect((await call()).results[1]).toMatchObject({ content: [] })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
}
