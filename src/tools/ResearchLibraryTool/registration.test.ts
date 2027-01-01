import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../scripts/pr/test-environment.js'

type Captured = { tools: { name: string }[], messages: unknown, system: unknown }

test('the real tool pool, skills, workflows and model transport expose papers only for a granted SDK launch', async () => {
  const home = mkdtempSync(join(tmpdir(), 'paper-launch-'))
  const original = { ...process.env }
  const argv = process.argv
  const captured: Captured[] = []
  const unexpected: string[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request: Request) {
      const path = new URL(request.url).pathname
      if (path !== '/v1/messages') {
        unexpected.push(path)
        return new Response(null, { status: 404 })
      }
      captured.push(await request.json() as Captured)
      const events = [
        { type: 'message_start', message: {
          id: 'msg_paper', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content: [],
          stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 },
        } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ]
      return new Response(events.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''),
        { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  const globals = globalThis as typeof globalThis & { MACRO?: { BUILD_TIME: string } }
  const macro = globals.MACRO
  let cleanup: (() => void) | undefined
  try {
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, createSandboxedTestEnvironment(home, {
      NODE_ENV: 'production', ANTHROPIC_API_KEY: 'offline-fixture', ANTHROPIC_BASE_URL: server.url.origin,
      CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1', CLAUDE_CODE_MAX_RETRIES: '0',
      CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLOUDSPIRE_DESKTOP_SERVER_URL: server.url.origin,
      CLOUDSPIRE_SESSION_COLLABORATION_TOKEN: 'fixture', CLOUDSPIRE_SESSION_ID: 'paper-session',
    }, original))
    globals.MACRO = { ...macro, BUILD_TIME: '' }
    const { enableConfigs } = await import('../../utils/config.js')
    enableConfigs()
    const { getEmptyToolPermissionContext } = await import('../../Tool.js')
    const { assembleToolPool, getAllBaseTools, getMergedTools, getTools } = await import('../../tools.js')
    const { getBundledSkills, clearBundledSkills } = await import('../../skills/bundledSkills.js')
    const { initBundledSkills } = await import('../../skills/bundled/index.js')
    const { getBundledWorkflows, resetBundledWorkflowsForTesting } = await import('../../utils/workflows/bundled/index.js')
    const { filterToolsForAgent } = await import('../AgentTool/agentToolUtils.js')
    const { queryModelWithStreaming } = await import('../../services/api/claude.js')
    const { createUserMessage } = await import('../../utils/messages.js')
    const { asSystemPrompt } = await import('../../utils/systemPromptType.js')
    const { getAgentProfile, setAgentProfile } = await import('../../utils/agentProfile.js')
    const previousProfile = getAgentProfile()
    const initialized = getBundledSkills().length > 0
    cleanup = () => {
      setAgentProfile(previousProfile)
      resetBundledWorkflowsForTesting()
      clearBundledSkills()
      if (initialized) initBundledSkills()
    }
    setAgentProfile('standard')
    const base = server.url.origin.replace('http:', 'ws:') + '/sdk/paper-session?token=fixture'
    const previousNames: string[][] = []
    const permission = getEmptyToolPermissionContext()
    for (const suffix of ['', '&paperGrant=' + crypto.randomUUID(), '&paperGrant=invalid', '']) {
      const enabled = previousNames.length === 1
      process.argv = [argv[0]!, 'cloudspire', '--print', '--sdk-url', base + suffix, '--session-id', 'paper-session']
      clearBundledSkills()
      initBundledSkills()
      const skill = getBundledSkills().find(s => s.name === 'paper-library')
      expect(!!skill).toBe(enabled)
      if (skill?.type === 'prompt') {
        expect(skill.allowedTools).toEqual([])
        const blocks = await skill.getPromptForCommand('Compare methods', {} as never)
        expect(JSON.stringify(blocks)).toContain('Compare methods')
        expect(JSON.stringify(blocks)).toContain('textComparison')
      }
      const workflows = getBundledWorkflows().map(w => w.name)
      expect(workflows.includes('deep-research')).toBe(true)
      expect(workflows.includes('paper-review')).toBe(enabled)
      const pool = getTools(permission)
      if (enabled) {
        const external = [{ name: 'mcp__project__read' } as import('../../Tool.js').Tool]
        for (const registry of [getAllBaseTools(), getMergedTools(permission, external), assembleToolPool(permission, external)]) {
          expect(registry.map(tool => tool.name)).toEqual(['ResearchLibrary'])
        }
        expect(assembleToolPool({ ...permission, alwaysDenyRules: { session: ['ResearchLibrary'] } }, external)).toEqual([])
      }
      previousNames.push(pool.map(tool => tool.name))
      expect(pool.some(tool => tool.name === 'ResearchLibrary')).toBe(enabled)
      expect(filterToolsForAgent({ tools: pool, isBuiltIn: true }).some(t => t.name === 'ResearchLibrary')).toBe(false)
      expect(getTools({ ...permission, alwaysDenyRules: { session: ['ResearchLibrary'] } })
        .some(t => t.name === 'ResearchLibrary')).toBe(false)
      for await (const _ of queryModelWithStreaming({
        messages: [createUserMessage({ content: 'fixture' })],
        systemPrompt: asSystemPrompt(['fixture']), thinkingConfig: { type: 'disabled' },
        tools: pool.filter(t => t.name === 'Read' || t.name === 'ResearchLibrary'),
        signal: AbortSignal.timeout(10_000),
        options: {
          model: 'claude-sonnet-4-6', querySource: 'sdk', agents: [], isNonInteractiveSession: true,
          hasAppendSystemPrompt: false, mcpTools: [], enablePromptCaching: false,
          getToolPermissionContext: async () => permission,
        },
      })) { /* Capture the serialized model request. */ }
      expect(captured).toHaveLength(previousNames.length)
    }
    expect(unexpected).toEqual([])
    expect(previousNames[1]).toEqual(['ResearchLibrary'])
    for (const names of previousNames.slice(2)) expect(names).toEqual(previousNames[0]!)
    const [ordinary, selected, invalid, closed] = captured
    expect(ordinary!.tools.map(t => t.name)).toEqual(['Read'])
    expect(selected!.tools.map(t => t.name)).toContain('ResearchLibrary')
    expect(JSON.stringify(selected)).not.toContain('paperGrant')
    for (const result of [invalid!, closed!]) {
      for (const field of ['tools', 'system', 'messages'] as const) {
        expect(JSON.stringify(result[field])).toEqual(JSON.stringify(ordinary![field]))
      }
    }
    expect(existsSync(join(process.env.CLAUDE_CONFIG_DIR!, 'cloudspire', 'research'))).toBe(false)
  } finally {
    server.stop(true)
    process.argv = argv
    cleanup?.()
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, original)
    if (macro === undefined) delete globals.MACRO
    else globals.MACRO = macro
    removeTestSandbox(home, 'paper-launch')
  }
}, 30_000)
