import { expect, spyOn, test } from 'bun:test'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../scripts/pr/test-environment.js'
import type { StreamEvent } from '../types/message.js'
import type { Tool, ToolUseContext } from '../Tool.js'
import type { QueryParams } from '../query.js'
import type { EffortValue } from '../utils/effort.js'

test('study delivery preserves a final tool-free answer, user settings and scoped retries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cs-study-delivery-'))
  const cwd = process.cwd()
  const original = { ...process.env }
  const env = createSandboxedTestEnvironment(root, {
    CLAUDE_CODE_SIMPLE: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0',
    CLAUDE_CODE_MODEL_MAX_OUTPUT_TOKENS: JSON.stringify({ 'fixture-projection': 4096 }),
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
    const { createAssistantAPIErrorMessage, createAssistantMessage, createUserMessage, createCompactBoundaryMessage } =
      await import('../utils/messages.js')
    const { asSystemPrompt } = await import('../utils/systemPromptType.js')
    const { ResearchStudyTool } = await import('../tools/ResearchStudyTool/ResearchStudyTool.js')
    const { FileWriteTool } = await import('../tools/FileWriteTool/FileWriteTool.js')
    const { FileReadTool } = await import('../tools/FileReadTool/FileReadTool.js')
    const { StreamAssistantCommitBuffer } = await import('../services/api/streamAssistantCommitBuffer.js')
    const { commitOutputLimitResponse, createOutputLimitErrorMessage } =
      await import('../services/api/streamResponseBoundary.js')
    const { withResearchGuidance } = await import('../shared/researchRequest.js')
    const user = createUserMessage({ content: 'Check the evidence.' })
    const start = createUserMessage({ content: withResearchGuidance('Check the evidence.') })
    const inventory = createAssistantMessage({ content: [
      { type: 'tool_use', id: 'list', name: 'mcp__data__list', input: {} },
    ] })
    const listed = createUserMessage({ sourceToolAssistantUUID: inventory.uuid, content: [
      { type: 'tool_result', tool_use_id: 'list', content: 'private-catalog' },
    ] })
    const plan = createAssistantMessage({ content: [
      { type: 'tool_use', id: 'plan', name: ResearchStudyTool.name, input: {
        action: 'plan', purpose: 'literature', deliverable: 'document',
        objectives: [{ id: 'a', question: 'What is supported?', test: 'Check sources', alternative: 'Insufficient data' }],
      } },
    ] })
    const result = createUserMessage({ sourceToolAssistantUUID: plan.uuid, content: [
      { type: 'tool_result', tool_use_id: 'plan', content: '{"action":"plan","status":"planned","objectives":["a"]}' },
    ] })
    const review = createAssistantMessage({ content: [
      { type: 'tool_use', id: 'review', name: ResearchStudyTool.name, input: {
        action: 'review', assessments: [{ id: 'a', verdict: 'blocked', claim: 'Private draft', limitation: 'Insufficient evidence' }],
      } },
    ] })
    const partial = createUserMessage({ sourceToolAssistantUUID: review.uuid, content: [
      { type: 'tool_result', tool_use_id: 'review', content: JSON.stringify({
        action: 'review', status: 'partial', assessments: [{ id: 'a', verdict: 'blocked', links: [] }], blocked: 1,
      }) },
    ] })
    const reportPlan = createAssistantMessage({ content: [
      { type: 'tool_use', id: 'report-plan', name: ResearchStudyTool.name, input: {
        action: 'plan', purpose: 'literature',
        objectives: [{ id: 'a', question: 'Check original', test: 'Locate a quote', alternative: 'No source' }],
      } },
    ] })
    const reportStart = createUserMessage({ sourceToolAssistantUUID: reportPlan.uuid, content: [
      { type: 'tool_result', tool_use_id: 'report-plan', content: '{"action":"plan","status":"planned","objectives":["a"]}' },
    ] })
    const old = createAssistantMessage({ content: [
      { type: 'tool_use', name: ResearchStudyTool.name, id: 'old-claim', input: {
        action: 'review', assessments: [{ id: 'a', verdict: 'blocked', claim: 'Bad previous claim.' }] } },
    ] })
    const revise = createUserMessage({ sourceToolAssistantUUID: old.uuid, content: [
      { type: 'tool_result', tool_use_id: 'old-claim', content: '{"action":"review","status":"revise","issues":[]}' },
    ] })
    const report = [user, inventory, listed, reportPlan, reportStart, old, revise, review, partial]
    const thinking = { type: 'enabled' as const, budgetTokens: 4000 }
    async function capture(active: boolean | 'inventory' | 'report' | 'subagent', maxTurns: number, effort: EffortValue | undefined,
      override = false, retryFile?: 'review' | 'file' | 'exhausted' | 'cutoff') {
      let state = getDefaultAppState()
      state = { ...state, effortValue: effort, advisorModel: 'fixture-advisor' }
      const context = {
        ...(active === 'subagent' && { agentId: 'study-worker' }),
        options: {
          commands: [], debug: false, mainLoopModel: 'fixture-model',
          tools: retryFile ? [ResearchStudyTool, FileWriteTool, FileReadTool] : [ResearchStudyTool],
          verbose: false, thinkingConfig: thinking, effortValueOverridesEnv: override,
          mcpClients: [], mcpResources: {}, isNonInteractiveSession: true,
          agentDefinitions: { activeAgents: [], allAgents: [] },
        },
        ...((retryFile === 'file' || retryFile === 'exhausted') && { apiAttemptBudget: { remaining: retryFile === 'file' ? 1 : 0 } }),
        abortController: new AbortController(), readFileState: new Map(),
        getAppState: () => state, setAppState: update => { state = update(state) },
        setInProgressToolUseIDs() {}, setResponseLength() {}, updateFileHistoryState() {}, updateAttributionState() {},
        messages: [],
      } as ToolUseContext
      const calls: unknown[] = []
      let advertised: Tool | undefined
      const params: QueryParams = {
        messages: active === 'report' ? report : active === 'inventory' ? [start, inventory, listed]
          : retryFile ? [user, plan, result, review, partial] : active === true ? [user, plan, result] : [user],
        systemPrompt: asSystemPrompt([]),
        userContext: {}, systemContext: {}, querySource: 'sdk', maxTurns, toolUseContext: context,
        canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
        deps: {
          async *callModel({ messages, thinkingConfig, options, tools }) {
            advertised ??= tools.find(tool => tool.name === ResearchStudyTool.name)
            if (active === 'report') {
              const sent = JSON.stringify(messages)
              expect(sent).toContain('private-catalog')
              expect(sent).toContain('Insufficient evidence')
              expect(sent.includes('old-claim')).toBe(maxTurns !== 1)
              expect(JSON.stringify(report)).toContain('Bad previous claim.')
            }
            const preparation = JSON.stringify(messages.at(-1)).includes('Research planning.')
            expect(preparation).toBe(active === 'inventory' && maxTurns > 1)
            if (preparation) expect(JSON.stringify(messages.at(-1))).not.toContain('private-catalog')
            calls.push({ thinkingConfig, tools: tools.length, toolChoice: options.toolChoice, effort: options.effortValue,
              override: options.effortValueOverridesEnv, advisor: options.advisorModel, maxTokens: options.maxOutputTokensOverride })
            if (retryFile === 'cutoff') {
              if (maxTurns === 1) {
                const event = (event: object) => ({ type: 'stream_event', event }) as StreamEvent
                const text = 'Unfinished research claim'
                yield event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
                yield event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
                yield createAssistantMessage({ content: text })
                yield event({ type: 'content_block_stop', index: 0 })
                yield event({ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 512 } })
              }
              yield createOutputLimitErrorMessage({ stopReason: 'max_tokens', maxOutputTokens: 512, truncatedToolUse: false })
              return
            }
            if (retryFile && calls.length === 1) {
              const block = { type: 'tool_use' as const, id: 'abandoned',
                name: retryFile === 'review' ? ResearchStudyTool.name : FileWriteTool.name, input: { action: 'inspect' } }
              if (retryFile === 'file') yield createAssistantMessage({ content: 'Unconfirmed file success.' })
              const abandoned = createAssistantMessage({ content: [block] })
              const buffer = new StreamAssistantCommitBuffer<typeof abandoned>({ deferToolUseCommit: true })
              buffer.add(abandoned, 'tool_use')
              const commit = commitOutputLimitResponse(buffer, 'max_tokens', {
                source: 'explicit', blocks: [block], completed: new Set([0]), messages: [abandoned],
              })!
              yield createOutputLimitErrorMessage({
                stopReason: 'max_tokens', maxOutputTokens: 512, truncatedToolUse: commit.truncatedToolUse, commit,
              })
            } else if (retryFile === 'file' && calls.length === 2) {
              expect(tools).toEqual([])
              expect(options.apiAttemptBudget?.remaining).toBe(1)
              expect(options.disableNonStreamingFallback).toBe(true)
              expect(options.fallbackModel).toBeUndefined()
              yield createAssistantMessage({ content: 'No file was saved.' })
            } else if (retryFile === 'review' && calls.length === 2) {
              expect(tools).toEqual([ResearchStudyTool])
              expect(options.apiAttemptBudget?.remaining).toBe(1)
              yield createAssistantMessage({ content: [
                { type: 'tool_use', id: 'replacement', name: ResearchStudyTool.name, input: { action: 'inspect' } },
              ] })
            } else yield createAssistantMessage({ content: 'Unresolved.' })
          },
          microcompact: async messages => ({ messages }), autocompact: async () => ({ wasCompacted: false }), uuid: randomUUID,
        },
      }
      const run = query(params)
      const failures: string[] = []
      const visible: string[] = []
      for await (const row of run) {
        if (row.type === 'assistant' || row.type === 'stream_event') {
          visible.push(JSON.stringify(row.type === 'assistant' ? row.message.content : row.event))
        }
        if (row.type === 'assistant' && row.isApiErrorMessage) failures.push(JSON.stringify(row.message.content))
        if (row.type === 'assistant' && retryFile === 'file') {
          expect(JSON.stringify(row.message.content)).not.toContain('Unconfirmed file success.')
        }
      }
      if (maxTurns === 1 && active === true && !retryFile) expect(visible.join('')).toContain('Unresolved.')
      if (maxTurns === 1 && retryFile === 'cutoff') {
        expect(visible.join('')).not.toContain('Unfinished research claim')
        expect(visible.join('')).toContain('"output_tokens":512')
      }
      const attempts = retryFile === 'cutoff' ? Math.min(4, maxTurns) : 1
      expect(calls).toHaveLength(retryFile === 'review' ? 3 : retryFile === 'file' ? 2 : attempts)
      if (!active || active === 'inventory') {
        expect(advertised?.inputJSONSchema?.properties?.action).toEqual({ type: 'string', enum: ['plan', 'inspect'] })
        expect(advertised?.inputJSONSchema?.properties).not.toHaveProperty('assessments')
        expect(advertised?.inputSchema).toBe(ResearchStudyTool.inputSchema)
        expect(advertised?.shouldDefer).toBe(ResearchStudyTool.shouldDefer)
        expect(advertised?.searchHint).toBe(ResearchStudyTool.searchHint)
        expect(context.options.tools[0]).toBe(ResearchStudyTool)
      } else if (!retryFile && maxTurns > 1) {
        // A reviewed plan can still be revised after its active reminder ends.
        expect(advertised).toBe(ResearchStudyTool)
        expect(advertised?.inputJSONSchema?.properties).toHaveProperty('assessments')
      }
      if (retryFile === 'cutoff') {
        expect(failures).toHaveLength(1)
        expect(failures[0]).toContain('Unresolved objectives at the last review 1/1')
        expect(failures[0]).not.toMatch(/Private draft|Insufficient evidence/)
      }
      if (retryFile === 'file') {
        expect(context.apiAttemptBudget?.remaining).toBe(0)
        expect(calls[1]).toMatchObject({ tools: 0, maxTokens: 512, toolChoice: { type: 'none' },
          thinkingConfig: { type: 'disabled' } })
      }
      if (retryFile === 'review') {
        expect(calls[0]).toMatchObject({ tools: 3, thinkingConfig: thinking })
        expect(calls[1]).toMatchObject({ tools: 1, maxTokens: 512 })
        expect(calls[2]).toMatchObject({ tools: 0, toolChoice: { type: 'none' }, thinkingConfig: { type: 'disabled' } })
      }
      expect(state.effortValue).toBe(effort)
      expect(context.options.thinkingConfig).toEqual({ type: 'enabled', budgetTokens: 4000 })
      expect(state.advisorModel).toBe('fixture-advisor')
      return calls[0]
    }

    const empirical = createUserMessage({ content: withResearchGuidance('用观测数据计算降水预报的误差并复核。') })
    const empiricalPlan = createAssistantMessage({ content: [
      { type: 'tool_use', id: 'report-plan', name: ResearchStudyTool.name, input: {
        action: 'plan', purpose: 'analysis',
        objectives: [{ id: 'a', question: 'Forecast bias?', test: 'Compare pairs', alternative: 'Missing data' }],
      } },
    ] })
    const csv = 'observed,predicted\n2,3\n3,7'
    const reading = createAssistantMessage({ content: [
      { type: 'tool_use', id: 'read', name: 'mcp__store__read', input: {} },
    ] })
    const read = createUserMessage({ sourceToolAssistantUUID: reading.uuid, content: [
      { type: 'tool_result', tool_use_id: 'read', content: JSON.stringify({
        name: 'private.csv', text: csv, offset: 0, next: null, sha256: createHash('sha256').update(csv).digest('hex'),
      }) },
    ] })
    const accepted = createUserMessage({ sourceToolAssistantUUID: empiricalPlan.uuid, content: reportStart.message.content })
    function correctionContext(remaining: number) {
      let state = getDefaultAppState()
      return {
        options: {
          commands: [], debug: false, mainLoopModel: 'fixture-model', tools: [ResearchStudyTool, FileWriteTool, FileReadTool],
          verbose: false, thinkingConfig: thinking, mcpClients: [], mcpResources: {}, isNonInteractiveSession: true,
          agentDefinitions: { activeAgents: [], allAgents: [] },
        },
        abortController: new AbortController(), readFileState: new Map(),
        getAppState: () => state, setAppState: update => { state = update(state) },
        setInProgressToolUseIDs() {}, setResponseLength() {}, updateFileHistoryState() {}, updateAttributionState() {},
        messages: [], apiAttemptBudget: { remaining },
      } as ToolUseContext
    }
    const initial = [empirical, empiricalPlan, accepted, reading, read]
    const { BashTool } = await import('../tools/BashTool/BashTool.js')
    // The model may still request a command after a reminder. Count actual
    // entries into the tool, including concurrent calls from a single reply.
    const command = 'python3 /project/check.py /project/data.csv'
    async function launches(mode: 'pending' | 'failed' | 'parallel' | 'late' | 'new' | 'ordinary' | 'edited' | 'inventory') {
      const history = mode === 'ordinary' ? [user] : [...initial]
      const previous = mode === 'failed' ? 3 : mode === 'pending' ? 1 : 0
      for (let i = 0; i < previous; i++) {
        const id = 'attempt-' + i
        const invocation = createAssistantMessage({ content: [
          { type: 'tool_use', name: 'Bash', id, input: { command, run_in_background: mode === 'pending' } },
        ] })
        history.push(invocation, createUserMessage({ sourceToolAssistantUUID: invocation.uuid, content: [
          { type: 'tool_result', tool_use_id: id, content: 'no final result', is_error: mode === 'failed' },
        ] }))
      }
      const context = correctionContext(8)
      let started = 0
      const shell = { ...BashTool, call: async () => {
        started++
        return { data: { stdout: 'result', stderr: '', interrupted: false } }
      } } as Tool
      context.options.tools = [ResearchStudyTool, shell]
      let prompts = 0
      const run = query({
        messages: history, systemPrompt: asSystemPrompt([]), userContext: {}, systemContext: {},
        querySource: 'sdk', maxTurns: mode === 'late' || mode === 'ordinary' ? 2 : 6, toolUseContext: context,
        canUseTool: async (_tool, input) => ({ behavior: 'allow',
          updatedInput: mode === 'edited' ? { command: 'python3 -c "print(1)"' } :
            mode === 'inventory' ? { command: 'pwd' } : input }),
        deps: {
          async *callModel() {
            if (prompts++ === 0) yield createAssistantMessage({ content: Array.from(
              { length: mode === 'parallel' ? 2 : 1 },
              (_, i) => ({ type: 'tool_use' as const, id: 'run-' + i, name: 'Bash', input: { command } }),
            ) })
            else yield createAssistantMessage({ content: 'Execution status reported.' })
          },
          microcompact: async messages => ({ messages }), autocompact: async () => ({ wasCompacted: false }), uuid: randomUUID,
        },
      })
      const errors = []
      for await (const row of run) if (row.type === 'user') errors.push(JSON.stringify(row.message.content))
      expect(prompts).toBe(2)
      return { started, stopped: errors.some(text => text.includes('Study execution')) }
    }
    expect(await launches('new')).toEqual({ started: 1, stopped: false })
    expect(await launches('ordinary')).toEqual({ started: 1, stopped: false })
    expect(await launches('pending')).toEqual({ started: 0, stopped: true })
    expect(await launches('failed')).toEqual({ started: 0, stopped: true })
    expect(await launches('parallel')).toEqual({ started: 1, stopped: true })
    expect(await launches('late')).toEqual({ started: 0, stopped: true })
    expect(await launches('edited')).toEqual({ started: 0, stopped: true })
    expect(await launches('inventory')).toEqual({ started: 1, stopped: false })
    const { createAttachmentMessage } = await import('../utils/attachments.js')
    const stop = 'Stop the previous task.'
    const queued = createAttachmentMessage({ type: 'queued_command', commandMode: 'prompt', prompt: stop })
    for (const mode of ['gap', 'bounded', 'budget', 'cancel', 'refusal', 'unsafe', 'badSource', 'failedCheck', 'stopped'] as const) {
      const context = correctionContext(mode === 'budget' ? 2 : 4)
      let calls = 0
      const displayed: string[] = []
      const run = query({
        messages: mode === 'stopped' ? [...initial, queued] : initial, systemPrompt: asSystemPrompt([]),
        userContext: {}, systemContext: {}, querySource: 'sdk', maxTurns: mode === 'gap' ? undefined : 4, toolUseContext: context,
        canUseTool: async () => { throw Error('No external tool should reach execution') },
        deps: {
          async *callModel({ messages, tools, options }) {
            ++calls
            if (calls === 1) {
              const draft = createAssistantMessage({ content: 'A plan without a test' })
              draft.message.stop_reason = mode === 'refusal' ? 'refusal' : 'end_turn'
              if (mode === 'cancel') context.abortController.abort('interrupt')
              yield draft
              return
            }
            expect(tools.map(tool => tool.name)).toEqual(['ResearchStudy'])
            expect(options.apiAttemptBudget?.remaining).toBe(1)
            const sent = JSON.stringify(messages.at(-1))
            expect(sent).toContain('feasibility check')
            expect(sent).not.toMatch(/private|A plan without|truncated|observed,predicted/)
            if (mode === 'unsafe' || mode === 'badSource' || mode === 'failedCheck') {
              yield createAssistantMessage({ content: 'Unverified positive result.' })
              if (mode === 'failedCheck') {
                yield createAssistantAPIErrorMessage({ content: 'Provider error', error: 'unknown' })
                return
              }
              if (mode === 'badSource') {
                yield createAssistantMessage({ content: [
                  { type: 'tool_use', id: 'mismatch', name: 'ResearchStudy', input: {
                    action: 'analyze', source: '0'.repeat(24), objective: 'a', columns: { reference: 'observed', estimate: 'predicted' },
                  } },
                ] })
                return
              }
              yield createAssistantMessage({ content: [
                { type: 'tool_use', id: 'unknown', name: 'Write', input: { file_path: 'should-not-run', content: 'no' } },
              ] })
            } else {
              const gap = createAssistantMessage({ content: 'Cannot match the valid times.' })
              gap.message.stop_reason = 'end_turn'
              yield gap
            }
          },
          microcompact: async messages => ({ messages }), autocompact: async () => ({ wasCompacted: false }), uuid: randomUUID,
        },
      })
      for await (const row of run) {
        if (row.type !== 'assistant') continue
        for (const part of row.message.content) {
          expect(part.type).not.toBe('tool_use')
          if (part.type === 'text') displayed.push(part.text)
        }
      }
      const retry = ['gap', 'bounded', 'unsafe', 'badSource', 'failedCheck'].includes(mode)
      expect(calls).toBe(retry ? 2 : 1)
      if (retry) {
        expect(context.apiAttemptBudget?.remaining).toBe(3)
        expect(displayed.join('')).not.toContain('Unverified positive result')
        if (mode === 'failedCheck') expect(displayed).toEqual(['Provider error'])
        else if (mode === 'unsafe' || mode === 'badSource') expect(displayed.join('')).toContain('No replacement action was run')
        else expect(displayed).toEqual(['Cannot match the valid times.'])
      } else if (mode !== 'cancel') expect(displayed).toEqual(['A plan without a test'])
    }

    const { collectStudyReceipts } = await import('../tools/ResearchStudyTool/receipts.js')
    const source = collectStudyReceipts(initial).receipts[0]!.id
    for (const mode of ['compact', 'newTurn', 'queued', 'notification', 'revise', 'denied', 'cancel'] as const) {
      const context = correctionContext(5)
      const calls: string[][] = [], prompts: string[] = [], visible: string[] = []
      const nextHuman = mode === 'newTurn' || mode === 'queued'
      const run = query({
        messages: initial, systemPrompt: asSystemPrompt([]), userContext: {}, systemContext: {},
        querySource: 'sdk', maxTurns: 5, toolUseContext: context,
        canUseTool: async (tool, input) => tool.name === 'ResearchStudy' && mode !== 'denied'
          ? { behavior: 'allow', updatedInput: input }
          : { behavior: 'deny', message: 'Denied.', decisionReason: { type: 'other', reason: 'Test denial' } },
        deps: {
          async *callModel({ messages, tools }) {
            calls.push(tools.map(tool => tool.name))
            prompts.push(JSON.stringify(messages))
            if (calls.length === 1) {
              const draft = createAssistantMessage({ content: 'Initial unverified claim.' })
              draft.message.stop_reason = 'end_turn'
              yield draft
            } else if (calls.length === 2) {
              yield createAssistantMessage({ content: 'Preliminary unverified claim.' })
              yield createAssistantMessage({ content: [{ type: 'tool_use', name: 'ResearchStudy', id: 'measure',
                input: { action: 'analyze', source, objective: 'a', columns: {
                  reference: mode === 'revise' ? 'absent' : 'observed', estimate: 'predicted',
                } } }] })
              if (mode === 'cancel') context.abortController.abort('interrupt')
            } else if (calls.length === 3 && !nextHuman) {
              yield createAssistantMessage({ content: 'Review unverified claim.' })
              yield review
            } else yield createAssistantMessage({ content: 'No further work.' })
          },
          microcompact: async messages => {
            if (calls.length !== 2) return { messages }
            if (mode === 'newTurn') return { messages: [...messages, createUserMessage({ content: stop })] }
            if (mode === 'queued') return { messages: [...messages, queued] }
            if (mode === 'notification') return { messages: [...messages, createAttachmentMessage({
              type: 'queued_command', commandMode: 'task-notification', prompt: 'Background status.',
            })] }
            return { messages }
          },
          autocompact: async () => calls.length === 2 && mode === 'compact' ? { compactionResult: {
            boundaryMarker: createCompactBoundaryMessage('auto', 90_000),
            summaryMessages: [createUserMessage({ content: 'Summary only.', isCompactSummary: true })],
            attachments: [], hookResults: [],
          } } : {},
          uuid: randomUUID,
        },
      })
      for await (const row of run) {
        if (row.type === 'assistant' || row.type === 'stream_event') visible.push(JSON.stringify(row))
      }
      const original = ['ResearchStudy', 'Write', 'Read']
      const tail = mode === 'compact' || mode === 'cancel' ? [] : nextHuman ? [original] : [['ResearchStudy'], []]
      expect(calls).toEqual([original, ['ResearchStudy'], ...tail])
      expect(visible.join('')).not.toContain('unverified claim.')
      expect(prompts.join('')).not.toContain('unverified claim.')
      if (nextHuman) {
        expect(prompts.at(-1)).toContain(stop)
        expect(prompts.at(-1)).not.toContain('Active ResearchStudy.')
      }
      if (mode === 'cancel') expect(visible.join('')).not.toContain('measure')
      if (mode === 'compact') expect(visible.join('')).toContain('isApiErrorMessage')
    }

    const { studyInput, runStudyAction } = await import('../tools/ResearchStudyTool/study.js')
    const prior = [user, reportPlan, reportStart]
    const request = review.message.content[0]!
    if (request.type !== 'tool_use') throw new Error('Missing test review')
    const checked = runStudyAction(studyInput.parse(request.input), prior)
    expect(checked.status).toBe('partial')
    const verified = [...prior, review, createUserMessage({ sourceToolAssistantUUID: review.uuid, content: [
      { type: 'tool_result', tool_use_id: 'review', content: JSON.stringify(checked) },
    ] })]

    const { ContextTurn, modelBudget } = await import('../services/research/context/turn.js')
    const { ContextEngine } = await import('../services/research/context/engine.js')
    const { ContextHistory } = await import('../services/research/context/history.js')
    const { ContextLedger } = await import('../services/research/context/ledger.js')
    async function projection(signal: AbortSignal) {
      const sessionId = randomUUID()
      const history = new ContextHistory('scope', sessionId)
      history.append([createUserMessage({ content: 'Earlier question' }), createAssistantMessage({ content: 'Private source.' })])
      expect(history.hasText).toBe(true)
      const engine = await ContextEngine.open({
        scopeId: 'scope', sessionId, signal, history: () => history, valid: async () => true,
        budget: () => modelBudget('fixture-projection'), ledger: new ContextLedger(root, 'scope', sessionId),
        toolDirectory: join(root, 'results'), taskDirectory: join(root, 'tasks'),
      })
      return new ContextTurn(engine, true, signal)
    }

    for (const end of ['limit', 'empty', 'thinking', 'placeholder', 'blocked', 'failed', 'plainError',
      'cancel', 'child', 'done', 'recover', 'projected-empty', 'projected-thinking', 'projected-done',
      'projected-revoke', 'projected-ordinary'] as const) {
      let state = getDefaultAppState()
      const grant = new AbortController()
      const contextTurn = end.startsWith('projected-') ? await projection(grant.signal) : undefined
      const context = {
        ...(contextTurn && { apiAttemptBudget: { remaining: 1 } }),
        ...(end === 'child' && { agentId: 'study-worker' }),
        options: {
          commands: [], debug: false, mainLoopModel: contextTurn ? 'fixture-projection' : 'fixture-model',
          tools: [ResearchStudyTool],
          verbose: false, thinkingConfig: thinking,
          mcpClients: [], mcpResources: {}, isNonInteractiveSession: true,
          agentDefinitions: { activeAgents: [], allAgents: [] },
        },
        abortController: new AbortController(), readFileState: new Map(),
        getAppState: () => state, setAppState: update => { state = update(state) },
        setInProgressToolUseIDs() {}, setResponseLength() {}, updateFileHistoryState() {}, updateAttributionState() {},
        messages: [],
      } as ToolUseContext
      let calls = 0
      let projected = false
      const failure = createAssistantAPIErrorMessage({ content: 'API Error: unavailable', error: 'unknown' })
      const run = query({
        messages: end === 'projected-ordinary' ? [user] : verified.slice(), systemPrompt: asSystemPrompt([]), contextTurn,
        userContext: {}, systemContext: {}, querySource: 'sdk', maxTurns: end === 'recover' ? 4 : 1, toolUseContext: context,
        canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
        deps: {
          async *callModel({ tools, options }) {
            ++calls
            projected = tools.some(tool => tool.name === 'ResearchContext') && options.apiAttemptBudget?.remaining === 1
            if (end === 'projected-revoke') {
              grant.abort()
              return
            }
            if (end === 'done' || end === 'projected-done' || (end === 'recover' && calls > 1)) {
              yield createAssistantMessage({ content: 'Complete original response' })
            } else if (end === 'failed' || end === 'child') {
              if (end === 'failed') yield createAssistantMessage({ content: 'Unverified success.' })
              yield failure
            } else if (end === 'plainError') {
              yield createAssistantAPIErrorMessage({ content: 'API Error: file size' })
            } else if (end === 'placeholder') {
              yield createAssistantMessage({ content: '<context>hidden content</context>' })
            } else if (end === 'blocked') {
              yield createAssistantMessage({ content: [
                { type: 'text', text: 'Unverified success. File saved.', citations: [] },
                { type: 'tool_use', name: ResearchStudyTool.name, id: 'late', input: { action: 'inspect' } },
              ] })
            } else if (end === 'empty' || end === 'projected-empty' || end === 'projected-ordinary') return
            else {
              yield createAssistantMessage({ content: [{ type: 'thinking', thinking: 'internal only', signature: 'opaque' }] })
              if (end === 'cancel') context.abortController.abort('interrupt')
              if (end !== 'thinking' && end !== 'projected-thinking') {
                yield createOutputLimitErrorMessage({ stopReason: 'max_tokens', maxOutputTokens: 512, truncatedToolUse: false })
              }
            }
          },
          microcompact: async messages => ({ messages }), autocompact: async () => ({ wasCompacted: false }), uuid: randomUUID,
        },
      })
      const replies = []
      for await (const row of run) {
        if (row.type !== 'assistant') continue
        for (const part of row.message.content) {
          if (part.type === 'text') replies.push({ text: part.text, uuid: row.uuid, id: row.message.id,
            failure: row.isApiErrorMessage, error: row.error })
        }
      }
      expect(calls).toBe(end === 'recover' ? 2 : 1)
      if (contextTurn) {
        contextTurn.withdraw()
        expect(projected).toBe(true)
        expect(context.apiAttemptBudget?.remaining).toBe(0)
      }
      if (end === 'projected-empty' || end === 'projected-thinking') {
        expect(replies).toMatchObject([{ text: 'The model returned no visible research report.', failure: true, error: 'unknown' }])
      } else if (end === 'done' || end === 'recover' || end === 'projected-done') {
        expect(replies.map(row => row.text)).toEqual(['Complete original response'])
      } else if (end === 'cancel' || end === 'projected-revoke' || end === 'projected-ordinary') expect(replies).toEqual([])
      else if (end === 'child') expect(replies.map(row => row.text)).toEqual(['API Error: unavailable'])
      else {
        expect(replies).toHaveLength(2)
        const [brief, error] = replies
        expect(brief!.text).toContain('Partial research report')
        expect(brief!.text).toContain('Objective 1 · blocked')
        expect(brief!.text).not.toMatch(/private|internal|Insufficient evidence/i)
        expect(brief!.failure).toBeFalsy()
        expect(error!.failure).toBe(true)
        expect(error!.error).toBeDefined()
        expect(error!.uuid).not.toBe(brief!.uuid)
        expect(error!.id).not.toBe(brief!.id)
        if (end === 'limit') expect(error!.error).toBe('max_output_tokens')
        if (end === 'failed') expect(error!.uuid).toBe(failure.uuid)
      }
    }

    process.env.CLAUDE_CODE_EFFORT_LEVEL = 'max'
    const normal = { thinkingConfig: thinking, tools: 1, effort: 'high', override: false, advisor: 'fixture-advisor' }
    expect(await capture(false, 1, 'high')).toMatchObject(normal)
    expect(await capture('subagent', 2, 'high')).toMatchObject(normal)
    expect(await capture('inventory', 1, 'high')).toMatchObject(normal)
    expect(await capture('inventory', 4, 'high')).toMatchObject(normal)
    expect(await capture(true, 2, 'high')).toMatchObject(normal)
    const final = { thinkingConfig: { type: 'disabled' }, tools: 0, toolChoice: { type: 'none' },
      advisor: undefined, maxTokens: undefined }
    await capture('report', 1, 'high')
    await capture('report', 3, 'high')
    expect(await capture(true, 1, 'high')).toEqual({ ...final, effort: 'low', override: true })
    expect(await capture(true, 1, 0, true)).toEqual({ ...final, effort: 0, override: true })
    process.env.CLAUDE_CODE_EFFORT_LEVEL = 'unset'
    expect(await capture(true, 1, undefined)).toEqual({ ...final, effort: undefined, override: false })
    delete process.env.CLAUDE_CODE_EFFORT_LEVEL
    expect(await capture(true, 1, undefined)).toEqual({ ...final, effort: 'low', override: true })
    await capture(true, 1, 'high', false, 'cutoff')
    // Exhausting response recovery before the turn ceiling must surface
    // the same matched review counts, without appending an extra request.
    await capture(true, 8, 'high', false, 'cutoff')
    await capture(true, 3, 'high', false, 'review')
    await capture(true, 2, 'high', false, 'file')
    await capture(true, 2, 'high', false, 'exhausted')
    // Stop hooks still run and can surface a blocker. They must not restore
    // the full tool list after the model was asked only to report.
    const hooks = await import('./stopHooks.js')
    for (const interrupted of [true, false]) {
      const hook = spyOn(hooks, 'handleStopHooks').mockImplementationOnce(async function* () {
        const block = createUserMessage({ content: 'Continue working', isMeta: true })
        yield block
        return { blockingErrors: [block], preventContinuation: false }
      })
      try {
        await capture(true, interrupted ? 8 : 1, 'high', false, interrupted ? 'file' : undefined)
        expect(hook).toHaveBeenCalledTimes(1)
      } finally { hook.mockRestore() }
    }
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
