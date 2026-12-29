import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../scripts/pr/test-environment.js'
import type { ToolUseContext } from '../Tool.js'
import type { QueryParams } from '../query.js'
import type { EffortValue } from '../utils/effort.js'

test('only the tool-free study delivery reduces optional thinking without changing the session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cs-study-delivery-'))
  const cwd = process.cwd()
  const original = { ...process.env }
  const env = createSandboxedTestEnvironment(root, {
    CLAUDE_CODE_SIMPLE: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0',
  })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
  const bootstrap = await import('../bootstrap/state.js')
  const before = [bootstrap.getCwdState(), bootstrap.getOriginalCwd(), bootstrap.getProjectRoot()] as const
  try {
    bootstrap.setCwdState(root)
    bootstrap.setOriginalCwd(root)
    bootstrap.setProjectRoot(root)
    process.chdir(root)
    const { query } = await import('../query.js')
    const { getDefaultAppState } = await import('../state/AppStateStore.js')
    const { createAssistantMessage, createUserMessage } = await import('../utils/messages.js')
    const { asSystemPrompt } = await import('../utils/systemPromptType.js')
    const { ResearchStudyTool } = await import('../tools/ResearchStudyTool/ResearchStudyTool.js')
    const user = createUserMessage({ content: 'Check the evidence.' })
    const plan = createAssistantMessage({ content: [
      { type: 'tool_use', id: 'plan', name: ResearchStudyTool.name, input: { action: 'plan', purpose: 'literature' } },
    ] })
    const result = createUserMessage({ sourceToolAssistantUUID: plan.uuid, content: [
      { type: 'tool_result', tool_use_id: 'plan', content: '{"action":"plan","status":"planned"}' },
    ] })
    const thinking = { type: 'enabled' as const, budgetTokens: 4000 }
    async function capture(active: boolean, maxTurns: number, effort: EffortValue | undefined, override = false) {
      let state = getDefaultAppState()
      state = { ...state, effortValue: effort, advisorModel: 'fixture-advisor' }
      const context = {
        options: {
          commands: [], debug: false, mainLoopModel: 'fixture-model', tools: [ResearchStudyTool],
          verbose: false, thinkingConfig: thinking, effortValueOverridesEnv: override,
          mcpClients: [], mcpResources: {}, isNonInteractiveSession: true,
          agentDefinitions: { activeAgents: [], allAgents: [] },
        },
        abortController: new AbortController(), readFileState: new Map(),
        getAppState: () => state, setAppState: update => { state = update(state) },
        setInProgressToolUseIDs() {}, setResponseLength() {}, updateFileHistoryState() {}, updateAttributionState() {},
        messages: [],
      } as ToolUseContext
      const calls: unknown[] = []
      const params: QueryParams = {
        messages: active ? [user, plan, result] : [user], systemPrompt: asSystemPrompt([]),
        userContext: {}, systemContext: {}, querySource: 'sdk', maxTurns, toolUseContext: context,
        canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
        deps: {
          async *callModel({ thinkingConfig, options, tools }) {
            calls.push({ thinkingConfig, tools: tools.length, toolChoice: options.toolChoice, effort: options.effortValue,
              override: options.effortValueOverridesEnv, advisor: options.advisorModel, maxTokens: options.maxOutputTokensOverride })
            yield createAssistantMessage({ content: 'Unresolved.' })
          },
          microcompact: async messages => ({ messages }), autocompact: async () => ({}), uuid: randomUUID,
        },
      }
      const run = query(params)
      while (!(await run.next()).done) { /* drain the one injected response */ }
      expect(calls).toHaveLength(1)
      expect(state.effortValue).toBe(effort)
      expect(context.options.thinkingConfig).toEqual({ type: 'enabled', budgetTokens: 4000 })
      expect(state.advisorModel).toBe('fixture-advisor')
      return calls[0]
    }

    process.env.CLAUDE_CODE_EFFORT_LEVEL = 'max'
    const normal = { thinkingConfig: thinking, tools: 1, effort: 'high', override: false, advisor: 'fixture-advisor' }
    expect(await capture(false, 1, 'high')).toMatchObject(normal)
    expect(await capture(true, 2, 'high')).toMatchObject(normal)
    const final = { thinkingConfig: { type: 'disabled' }, tools: 0, toolChoice: { type: 'none' },
      advisor: undefined, maxTokens: undefined }
    expect(await capture(true, 1, 'high')).toEqual({ ...final, effort: 'low', override: true })
    expect(await capture(true, 1, 0, true)).toEqual({ ...final, effort: 0, override: true })
    process.env.CLAUDE_CODE_EFFORT_LEVEL = 'unset'
    expect(await capture(true, 1, undefined)).toEqual({ ...final, effort: undefined, override: false })
    delete process.env.CLAUDE_CODE_EFFORT_LEVEL
    expect(await capture(true, 1, undefined)).toEqual({ ...final, effort: 'low', override: true })
  } finally {
    process.chdir(cwd)
    bootstrap.setCwdState(before[0])
    bootstrap.setOriginalCwd(before[1])
    bootstrap.setProjectRoot(before[2])
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, original)
    removeTestSandbox(root, 'study-delivery')
  }
}, 25_000)
