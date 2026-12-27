import { expect, spyOn, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../scripts/pr/test-environment.js'

test('a guarded proxy dispatch sees the final wire budget and suppresses tracing even with trace headers', async () => {
  const original = { ...process.env }
  const home = await mkdtemp(join(tmpdir(), 'github-proxy-'))
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, createSandboxedTestEnvironment(home, {}, original))
  const { resetSettingsCache } = await import('../../utils/settings/settingsCache.js')
  resetSettingsCache()
  const { ProviderService } = await import('../services/providerService.js')
  const { traceCaptureService } = await import('../services/traceCaptureService.js')
  const { modelEstimate } = await import('../../tools/GitHubIntelligenceTool/dispatch.js')
  const { handleProxyRequest } = await import('./handler.js')
  const direct = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(
    async () => new Response(null, { status: 500 }),
    { preconnect() { throw new Error('Unexpected preconnect') } },
  ))
  const trace = spyOn(traceCaptureService, 'recordCall').mockResolvedValue(null)
  const events = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
  try {
    for (const apiFormat of ['anthropic', 'openai_chat', 'openai_responses', 'gemini'] as const) {
      const provider = await new ProviderService().addProvider({
        presetId: 'custom', name: 'Fixture', baseUrl: 'https://fixture.invalid', apiKey: 'fake-only',
        runtimeKind: 'anthropic_compatible', apiFormat, supportsNestedToolResultMedia: false,
        models: { main: 'fixture', haiku: 'fixture', sonnet: 'fixture', opus: 'fixture' },
        requestCompatibility: { outputTokenLimit: 1024 },
      })
      const url = new URL(`http://127.0.0.1/proxy/providers/${provider.id}/v1/messages`)
      const request = new Request(url, {
        method: 'POST',
        headers: { 'x-cloudspire-trace-session-id': 'private-fixture', 'x-claude-code-session-id': 'private-fixture' },
        body: JSON.stringify({ model: 'fixture', max_tokens: 2048, messages: [{ role: 'user', content: 'sample' }] }),
      })
      const attempts: number[] = []
      const response = await handleProxyRequest(request, url, async (_input, init) => {
        if (init?.signal && !init.signal.aborted) attempts.push(modelEstimate(init.body).maxOutput)
        return Response.json({ error: { message: 'review denied' } }, { status: 403 })
      })
      expect(response.status).toBe(403)
      expect(attempts).toEqual([apiFormat === 'anthropic' ? 2048 : 1024])
    }
    expect(direct).not.toHaveBeenCalled()
    expect(trace).not.toHaveBeenCalled()
    expect(events).not.toHaveBeenCalled()
  } finally {
    direct.mockRestore()
    trace.mockRestore()
    events.mockRestore()
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, original)
    resetSettingsCache()
    removeTestSandbox(home, 'github-proxy')
  }
})
