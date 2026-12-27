import { afterEach, expect, spyOn, test } from 'bun:test'
import * as api from '../../services/api/claude.js'
import type { ToolUseContext } from '../../Tool.js'
import { createAssistantAPIErrorMessage, createAssistantMessage } from '../../utils/messages.js'
import * as pages from './utils.js'
import { WebFetchTool } from './WebFetchTool.js'

const prompt = 'Check the benchmark and evidence against the stated baseline.'
const url = 'https://fixture.invalid/study'
const secret = 'provider details from a synthetic failure'
const restore: (() => void)[] = []

afterEach(() => {
  for (const reset of restore.splice(0)) reset()
})

function setup(content = 'Study text', extra: Partial<pages.FetchedContent> = {}) {
  const fetch = spyOn(pages, 'getURLMarkdownContent').mockResolvedValue({
    code: 200, codeText: 'OK', contentType: 'text/html',
    content, bytes: Buffer.byteLength(content), ...extra,
  })
  const model = spyOn(api, 'queryHaiku').mockResolvedValue(createAssistantMessage({ content: 'Extracted text' }))
  restore.push(() => fetch.mockRestore(), () => model.mockRestore())
  const abortController = new AbortController()
  const ctx = { abortController, options: { isNonInteractiveSession: true } } as ToolUseContext
  const run = async (source = url) => {
    const { data } = await WebFetchTool.call({ url: source, prompt }, ctx)
    return WebFetchTool.mapToolResultToToolResultBlockParam(data, 'read')
  }
  return { run, model, abortController }
}

test('WebFetch rejects a blank response without charging the secondary model', async () => {
  const { run, model } = setup('  \n ', { code: 204 })
  await expect(run()).rejects.toThrow(/no readable text/i)
  expect(model).not.toHaveBeenCalled()
})

test('a provider failure or missing summary cannot become quoted evidence', async () => {
  const { run, model } = setup()
  model.mockResolvedValueOnce(createAssistantAPIErrorMessage({ content: secret }))
    .mockRejectedValueOnce(new Error(secret))
    .mockResolvedValueOnce(createAssistantMessage({ content: [] }))
    .mockResolvedValueOnce(createAssistantMessage({ content: '' }))
    .mockResolvedValueOnce(createAssistantMessage({ content: '   ' }))
  for (let i = 0; i < 5; i++) {
    const problem = await run().then(() => null, e => e)
    expect(problem).toBeInstanceOf(Error)
    expect(problem.message).toMatch(/extract/i)
    expect(problem.message).not.toContain(secret)
    expect(problem.cause).toBeUndefined()
  }
  expect(model).toHaveBeenCalledTimes(5)
})

test('a later text block containing a negative result is retained, internal thinking is excluded', async () => {
  const { run, model } = setup()
  model.mockResolvedValue(createAssistantMessage({ content: [
    { type: 'thinking', thinking: secret, signature: 'fixture' },
    { type: 'text', text: 'FSS improved in training.', citations: [] },
    { type: 'text', text: 'FSS declined on held-out storms.', citations: [] },
  ] }))
  expect((await run()).content).toBe('FSS improved in training.\nFSS declined on held-out storms.')
})

test('source truncation is visible even when the extraction omits it and supplementary characters stay intact', async () => {
  const source = 'a'.repeat(pages.MAX_MARKDOWN_LENGTH - 1) + '🌧 omitted tail'
  const { run, model } = setup(source)
  const result = (await run()).content as string
  expect(result).toMatch(/partial source/i)
  expect(result).toContain(String(pages.MAX_MARKDOWN_LENGTH - 1))
  expect(result).toContain(String(source.length))
  expect(result).toContain('Extracted text')
  const sent = model.mock.calls[0]![0].userPrompt
  expect(sent.isWellFormed()).toBe(true)
  expect(sent).not.toContain('omitted tail')
})

test('output cutoffs are distinguished from complete extractions and keep the saved file reference', async () => {
  const { run, model } = setup('pdf excerpt', {
    contentType: 'application/pdf', persistedPath: 'fixture-study.pdf', persistedSize: 930,
  })
  const message = createAssistantMessage({ content: 'Available paragraph' })
  message.message.stop_reason = 'max_tokens'
  model.mockResolvedValue(message)
  const result = (await run()).content as string
  expect(result).toMatch(/partial extraction/i)
  expect(result).toContain('Available paragraph')
  expect(result).toContain('fixture-study.pdf')
})

test('an HTTP partial response stays visibly partial even in the direct Markdown path', async () => {
  const { run, model } = setup('One section', { code: 206, contentType: 'text/markdown' })
  const result = (await run('https://docs.python.org/fixture')).content
  expect(result).toContain('206')
  expect(result).toContain('One section')
  expect(model).not.toHaveBeenCalled()
})

test('a failed extraction keeps the saved binary discoverable without exposing model errors', async () => {
  const { run, model } = setup('pdf excerpt', {
    contentType: 'application/pdf', persistedPath: 'fixture-study.pdf', persistedSize: 930,
  })
  model.mockRejectedValueOnce(new Error(secret))
  const error = await run().then(() => null, e => e)
  expect(error.message).toContain('fixture-study.pdf')
  expect(error.message).toMatch(/extract/i)
  expect(error.message).not.toContain(secret)
  expect(model).toHaveBeenCalledTimes(1)
})

test('preapproved short markdown is unchanged and cancellation remains an abort', async () => {
  const { run, model, abortController } = setup('Exact markdown', { contentType: 'text/markdown' })
  expect((await run('https://docs.python.org/fixture')).content).toBe('Exact markdown')
  expect(model).not.toHaveBeenCalled()
  model.mockImplementationOnce(async () => {
    abortController.abort()
    return createAssistantAPIErrorMessage({ content: secret })
  })
  await expect(run()).rejects.toMatchObject({ name: 'AbortError' })
})
