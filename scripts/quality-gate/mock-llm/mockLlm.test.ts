import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ALL_CONNECTORS, getConnectorDefinition } from '../../../src/services/connectors/catalog'
import { getRemoteRecipe, REMOTE_RECIPES } from '../../../src/services/connectors/remoteCatalog'
import { createConnectorsApi } from '../../../src/server/api/connectors'
import { ConnectorService } from '../../../src/server/services/connectorService'
import { CONNECTOR_PROXY_FIXTURE_ENDPOINT, configureConnectorProxyFixture, connectorActionFailure } from './connectorProxyFixture'
import { isExpectedRoutingCliExit } from './agentModelRouting'
import { stagedPlanIdentity } from './teamReview'
import { forwardProvenanceRequest } from './leanSkillProvenance'

import { SessionSocket } from '../agent-flow/execute'
import { createMockOnlyRunners, describeRequests, MOCK_AGENT_SCENARIOS, toolResultsSentUpstream, waitForCollaborationTool } from './scenarios'
import {
  decideReply,
  GOOGLE_ADC_QUOTA_PROJECT_MESSAGE,
  GOOGLE_ADC_QUOTA_PROJECT_TRIGGER,
  KIMI_USAGE_LIMIT_MESSAGE,
  KIMI_USAGE_LIMIT_TRIGGER,
  UPSTREAM_ERROR_MESSAGE,
  UPSTREAM_ERROR_TRIGGER,
  UPSTREAM_REFUSAL_TRIGGER,
  type MockRequest,
} from './scriptedModel'
import { startMockLlmServer, type MockLlmServer, type RecordedRequest } from './server'
import { studyCutoffReply } from './studyCutoff'
import { studyFeasibilityReply } from './studyFeasibility'
import { LIVE_AGENT_FLOW_SCENARIOS } from '../agent-flow/liveScenarios'

const AGENT_TOOLS = [{ name: 'Bash' }, { name: 'Write' }, { name: 'Read' }]
const SYSTEM = [{ type: 'text', text: 'You are an agent.\n - Primary working directory: /tmp/work/project\n' }]

describe('team review result boundary', () => {
  const guidance = 'Member recorded in the team draft, NOT started. Only human confirmation starts execution.'

  test('takes the submit identity from the actual model-facing tool result', () => {
    expect(stagedPlanIdentity({ content: [{ type: 'text', text: `${guidance}\nplan_id: draft-id\nrevision: 3 (use it as TeamPlan expected_revision)` }] }))
      .toEqual({ planId: 'draft-id', revision: 3 })
  })

  test('rejects the old mapper error instead of inventing a submit revision', () => {
    expect(() => stagedPlanIdentity({ is_error: true, content: 'Unexpected agent tool result status: teammate_staged' }))
      .toThrow('Unexpected agent tool result status: teammate_staged')
    for (const text of [`${guidance}\nplan_id: draft-id`, `${guidance}\nplan_id: draft-id\nrevision: 0 (use it as TeamPlan expected_revision)`]) {
      expect(() => stagedPlanIdentity({ content: text })).toThrow('Missing staged plan identity')
    }
  })
})

function agentRequest(messages: MockRequest['messages']): MockRequest {
  return { model: 'mock-model', system: SYSTEM, tools: AGENT_TOOLS, messages }
}

describe('scripted model', () => {
  test('feasibility replay takes the complete source ID from the new reminder, never the file or past messages', () => {
    const hint = (id: string) => 'Research feasibility check. Already read numeric table receipt IDs: ' + id + '.'
    const source = '78fb2135df34b7ae1c82a30e'
    const stale = hint('ac6b9509f440ceb669bc1d73')
    const run = (text: string) => studyFeasibilityReply({
      tools: [{ name: 'ResearchStudy' }],
      messages: [
        { role: 'user', content: stale },
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: 'toolu_study_sample', content: stale },
          { type: 'text', text },
        ] },
      ],
    }, 'samples.csv')
    expect(run('')).toMatchObject({ stopReason: 'end_turn' })
    expect(run(hint(source.slice(0, 12)))).toMatchObject({ stopReason: 'end_turn' })
    expect(run(hint(source))).toMatchObject({ content: [
      { name: 'ResearchStudy', input: { action: 'analyze', source } },
    ] })
  })

  test('feasibility replay cites the calculation receipt and only reports a reviewed number', () => {
    const run = (key: string, body: object) => studyFeasibilityReply({ messages: [
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_study_' + key, content: JSON.stringify(body) }] },
    ] }, 'samples.csv')
    const score = { status: 'computed', sourceHash: 'db78b1970408' }
    expect(run('score', score)).toMatchObject({ stopReason: 'end_turn' })
    const id = '5500ffaff0d9a5269284bd42'
    expect(run('score', { ...score, id })).toMatchObject({ content: [
      { name: 'ResearchStudy', input: { action: 'review', assessments: [
        { verdict: 'inconclusive', basis: { id, metric: 'paired.mae' } },
      ] } },
    ] })
    const assessments = [{ links: [{ value: 6.75 }] }]
    expect(run('judgement', { status: 'revise', assessments })).toMatchObject({ content: [{ text: 'Review failed' }] })
    expect(run('judgement', { status: 'partial', assessments })).toMatchObject({ content: [{ text: expect.stringContaining('6.75') }] })
  })

  test('the research script uses the CLI receipt and stops if Read is not complete', () => {
    const prompt = { role: 'user', content: 'MOCK_RESEARCH_STUDY ["first.csv","check.csv"]' }
    const tools = [...AGENT_TOOLS, { name: 'ResearchStudy' }]
    const source = 'b31e3dbba7f326f419ce742e'
    const run = (complete: boolean) => decideReply({ tools, messages: [prompt, { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'toolu_study_plan', content: '{"status":"planned"}' },
      { type: 'tool_result', tool_use_id: 'toolu_study_first', content: 'input' },
      { type: 'tool_result', tool_use_id: 'toolu_study_inspect', content: JSON.stringify({
        status: 'working', receipts: [{ tool: 'Read', id: source, usable: true, complete }],
      }) + '\n\n<system-reminder>Task reminder.</system-reminder>' },
    ] }] })
    expect(run(true)).toMatchObject({ content: [{ name: 'ResearchStudy', input: { action: 'analyze', source } }] })
    expect(run(false)).toMatchObject({ stopReason: 'end_turn' })
    expect(decideReply({ messages: [prompt] })).toMatchObject({ content: [{ text: 'Mock title' }] })
  })

  test('the literature research script pairs original Read IDs with opposing findings in receipt order', () => {
    const prompt = { role: 'user', content: 'MOCK_RESEARCH_STUDY ["north.txt","south.txt","literature"]' }
    const tools = [...AGENT_TOOLS, { name: 'ResearchStudy' }]
    const run = (complete: boolean) => decideReply({ tools, messages: [prompt, { role: 'user', content: [
      ...['plan', 'paper_plan', 'positive', 'negative'].map(key =>
        ({ type: 'tool_result', tool_use_id: 'toolu_study_' + key, content: 'ok' })),
      { type: 'tool_result', tool_use_id: 'toolu_study_screen', content: JSON.stringify({ receipts: [
        { tool: 'WebSearch', id: 'search', usable: false },
        { tool: 'Read', id: 'south', complete, usable: true },
        { tool: 'Read', id: 'north', complete: true, usable: true },
      ] }) },
    ] }] })
    expect(run(true)).toMatchObject({ content: [{ name: 'ResearchStudy', input: {
      action: 'review', assessments: [{ verdict: 'inconclusive', papers: [
        { id: 'north', relation: 'supports' }, { id: 'south', relation: 'contradicts' },
      ] }],
    } }] })
    expect(run(false)).toMatchObject({ stopReason: 'end_turn' })
  })

  test('the cutoff fixture sends only thinking on every retry after a successful partial review', () => {
    const script = 'MOCK_RESEARCH_STUDY ["north.txt","south.txt","literature"]'
    const synthesis = '{"action":"review","status":"partial"}'
    const send = (content: string, is_error = false) => studyCutoffReply({ messages: [
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_study_synthesis', content, is_error }] },
      { role: 'user', content: 'A recovery message without any advertised tools.' },
    ] }, script)
    expect(send(synthesis)).toMatchObject({ stopReason: 'max_tokens', content: [{ type: 'thinking' }] })
    expect(send(synthesis + '\n\n<system-reminder>Reminder</system-reminder>')).toEqual(send(synthesis))
    expect(send(synthesis, true)).toMatchObject({ stopReason: 'end_turn' })
    expect(send('{"action":"review","status":"revise"}')).toMatchObject({ stopReason: 'end_turn' })
    expect(send('{"action":"inspect","status":"partial"}')).toMatchObject({ stopReason: 'end_turn' })
  })

  test('the cutoff fixture requires a new read and inspection after a paper correction', () => {
    const rows = [{ type: 'tool_result', tool_use_id: 'toolu_study_synthesis', content: '{"action":"review","status":"partial"}' }]
    const send = () => studyCutoffReply({
      tools: [{ name: 'Read' }, { name: 'ResearchStudy' }], messages: [{ role: 'user', content: rows }],
    }, 'MOCK_RESEARCH_STUDY ["north.txt","south.txt","literature"]', 'south.txt')
    expect(send()).toMatchObject({ content: [{ name: 'Read', input: { file_path: 'south.txt' } }] })
    rows.push({ type: 'tool_result', tool_use_id: 'toolu_study_corrected', content: 'New result' })
    expect(send()).toMatchObject({ content: [{ name: 'ResearchStudy', input: { action: 'inspect' } }] })
    rows.push({ type: 'tool_result', tool_use_id: 'toolu_study_recheck', content: '{"action":"inspect"}' })
    expect(send()).toMatchObject({ stopReason: 'max_tokens', content: [{ type: 'thinking' }] })
  })

  test('the weather research script only scores the latest complete case and cites both calculated deltas', () => {
    const prompt = { role: 'user', content: 'MOCK_RESEARCH_STUDY ["storm-a.csv","storm-b.csv","weather"]' }
    const tools = [...AGENT_TOOLS, { name: 'ResearchStudy' }]
    const inputs = new Map<string, object>()
    const run = () => decideReply({ tools, messages: [prompt, { role: 'user', content: [...inputs].map(([key, value]) => ({
      type: 'tool_result', tool_use_id: 'toolu_study_rain_' + key, content: JSON.stringify(value),
    })) }] })
    expect(run()).toMatchObject({ content: [{ input: { action: 'plan', objectives: [{ event: { threshold: 25, metric: 'csi' } }] } }] })
    const first = { id: 'a', tool: 'Read', usable: true, complete: true }
    inputs.set('plan', {}).set('0', {}).set('0_ids', { receipts: [first] })
    inputs.set('0_score', { id: 'firstScore', status: 'computed' }).set('1', {})
    inputs.set('1_ids', { receipts: [{ ...first, id: 'b', complete: false }, first] })
    expect(run()).toMatchObject({ stopReason: 'end_turn' })
    inputs.set('1_ids', { receipts: [{ ...first, id: 'b' }, first] })
    expect(run()).toMatchObject({ content: [{ input: { action: 'analyze', source: 'b', comparison: {
      left: { end: '2024-07-03T00:00Z' }, right: { issuedAt: '2024-07-02T00:00Z' },
    } } }] })
    inputs.set('1_score', { id: 'secondScore', status: 'computed' }).set('claim', { status: 'revise' })
    expect(run()).toMatchObject({ content: [{ input: { action: 'review', assessments: [{
      verdict: 'inconclusive', basis: { id: 'firstScore', metric: 'event.delta.csi' },
      check: { id: 'secondScore', metric: 'event.delta.csi' },
    }] } }] })
  })

  test('sends task ownership requests and exposes rejected assignment results', () => {
    const messages: MockRequest['messages'] = [{ role: 'user', content: 'MOCK_TEAM_OWNER {"tool":"TaskUpdate","input":{"taskId":"1","owner":"patcher"}}' }]
    const request = { ...agentRequest(messages), tools: [...AGENT_TOOLS, { name: 'TaskUpdate' }] }
    expect(decideReply(request)).toMatchObject({ content: [{ type: 'tool_use', name: 'TaskUpdate', input: { taskId: '1', owner: 'patcher' } }] })
    expect(decideReply({ ...request, messages: [...messages, { role: 'user', content: [{ type: 'tool_result', content: "No teammate named 'patcher'" }] }] }))
      .toMatchObject({ content: [{ type: 'text', text: "Tool result: No teammate named 'patcher'" }] })
  })
  test('answers side calls without tools with neutral text', () => {
    const reply = decideReply({ messages: [{ role: 'user', content: 'Create a file called a.txt containing the word X' }] })
    expect(reply).toEqual({ kind: 'message', content: [{ type: 'text', text: 'Mock title' }], stopReason: 'end_turn' })
  })

  test('scripts a real pending question and a streaming compaction summary', () => {
    const question = decideReply({ ...agentRequest([{ role: 'user', content: 'MOCK_ASK_BEFORE_COMPACT' }]),
      tools: [...AGENT_TOOLS, { name: 'AskUserQuestion' }],
    })
    expect(question).toMatchObject({ kind: 'message', stopReason: 'tool_use', content: [{
      type: 'tool_use', name: 'AskUserQuestion', input: { questions: [{ question: 'Choose A or B' }] },
    }] })
    const summary = decideReply({ messages: [{ role: 'user', content: 'CRITICAL: Respond with TEXT ONLY' }] })
    expect(summary).toMatchObject({ kind: 'message', stopReason: 'end_turn', chunkDelayMs: 60 })
    if (summary.kind === 'message') expect(summary.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('<summary>') })
  })

  test('writes to an absolute path under the working directory the CLI announced', () => {
    const reply = decideReply(agentRequest([{
      role: 'user',
      content: [
        { type: 'text', text: '<system-reminder>Create a file called wrong.txt containing the word NO</system-reminder>' },
        { type: 'text', text: 'Create a file called live-allowed.txt in the current directory. Its entire contents must be the single word ALLOWED.' },
      ],
    }]))
    expect(reply.kind).toBe('message')
    if (reply.kind !== 'message') return
    expect(reply.stopReason).toBe('tool_use')
    expect(reply.content[0]).toMatchObject({
      type: 'tool_use',
      name: 'Write',
      input: { file_path: '/tmp/work/project/live-allowed.txt', content: 'ALLOWED\n' },
    })
  })

  test('runs a quoted shell command with Bash', () => {
    const reply = decideReply(agentRequest([{ role: 'user', content: 'Run the shell command `echo nonce-1` and tell me what it printed.' }]))
    expect(reply.kind === 'message' && reply.content[0]).toMatchObject({ type: 'tool_use', name: 'Bash', input: { command: 'echo nonce-1' } })
  })

  test('discovers a late MCP tool, executes it, and reports its actual result', () => {
    const request = agentRequest([{ role: 'user', content: 'MOCK_LATE_MCP' }])
    expect(decideReply({ ...request, tools: [...AGENT_TOOLS, { name: 'ToolSearch' }] }))
      .toMatchObject({ content: [{ type: 'tool_use', name: 'ToolSearch', input: { query: 'select:mcp__late_start__echo' } }] })
    expect(decideReply({ ...request, tools: [...AGENT_TOOLS, { name: 'mcp__late_start__echo' }] }))
      .toMatchObject({ content: [{ type: 'tool_use', name: 'mcp__late_start__echo', input: {} }] })
    expect(decideReply({ ...request, messages: [
      ...request.messages!,
      { role: 'user', content: [{ type: 'tool_result', content: 'LATE_MCP_AVAILABLE' }] },
    ] })).toMatchObject({ content: [{ type: 'text', text: 'Tool result: LATE_MCP_AVAILABLE' }] })
  })

  test('loads deferred image tools and then invokes generation or editing after search', () => {
    const request = agentRequest([{ role: 'user', content: 'MOCK_IMAGE_GENERATE' }])
    expect(decideReply({ ...request, tools: [...AGENT_TOOLS, { name: 'ToolSearch' }] }))
      .toMatchObject({ content: [{ type: 'tool_use', name: 'ToolSearch', input: { query: 'select:ImageGen' } }] })
    expect(decideReply({ ...request, tools: [...AGENT_TOOLS, { name: 'ImageGen' }], messages: [
      ...request.messages!,
      { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'tool_reference', tool_name: 'ImageGen' }] }] },
    ] })).toMatchObject({ content: [{ type: 'tool_use', name: 'ImageGen', input: { prompt: 'A fixture blue square', count: 1 } }] })
    expect(decideReply({ ...request, tools: [...AGENT_TOOLS, { name: 'ImageEdit' }], messages: [
      { role: 'user', content: 'MOCK_IMAGE_EDIT "/tmp/fixture.png"' },
    ] })).toMatchObject({ content: [{ type: 'tool_use', name: 'ImageEdit', input: { referenced_image_paths: ['/tmp/fixture.png'] } }] })
  })

  test.each(['ImageGen', 'ImageEdit'])('selects the Gemini-only 4:5 ratio from the advertised %s schema', (name) => {
    const prompt = name === 'ImageEdit' ? 'MOCK_IMAGE_EDIT "/tmp/fixture.png"' : 'MOCK_IMAGE_GENERATE'
    const request = agentRequest([{ role: 'user', content: prompt }])
    expect(decideReply({ ...request, tools: [...AGENT_TOOLS, {
      name, input_schema: { properties: { aspect_ratio: { enum: ['auto', '1:1', '4:5', '16:9'] } } },
    }] })).toMatchObject({ content: [{ type: 'tool_use', name, input: { aspect_ratio: '4:5' } }] })
    expect(decideReply({ ...request, tools: [...AGENT_TOOLS, {
      name, input_schema: { properties: { aspect_ratio: { enum: ['auto', '1:1', '16:9'] } } },
    }] })).toMatchObject({ content: [{ type: 'tool_use', name, input: { aspect_ratio: '16:9' } }] })
  })

  test.each(['ImageGen', 'ImageEdit'])('selects a supported resolution from the advertised %s schema', (name) => {
    const prompt = name === 'ImageEdit' ? 'MOCK_IMAGE_EDIT "/tmp/fixture.png"' : 'MOCK_IMAGE_GENERATE'
    const request = agentRequest([{ role: 'user', content: prompt }])
    for (const [resolutions, expected] of [
      [['1k'], '1k'],
      [['1k', '2k'], '2k'],
      [undefined, '2k'],
    ] as const) {
      expect(decideReply({ ...request, tools: [...AGENT_TOOLS, {
        name, input_schema: { properties: { resolution: { enum: resolutions ? [...resolutions] : undefined } } },
      }] })).toMatchObject({ content: [{ type: 'tool_use', name, input: { resolution: expected } }] })
    }
  })

  test('reports the tool result it was given, and says when the tool failed', () => {
    const ok = decideReply(agentRequest([
      { role: 'user', content: 'Run the shell command `echo hi`' },
      { role: 'assistant', content: [{ type: 'tool_use' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'hi\n' }] }] },
    ]))
    expect(ok).toMatchObject({ kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Tool result: hi' }] })

    const failed = decideReply(agentRequest([
      { role: 'user', content: 'Create a file called a.txt containing the word X' },
      { role: 'assistant', content: [{ type: 'tool_use' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'Permission denied' }] },
    ]))
    expect(failed).toMatchObject({ content: [{ type: 'text', text: 'The tool failed: Permission denied' }] })
  })

  test.each([
    [UPSTREAM_ERROR_TRIGGER, 400, 'invalid_request_error', UPSTREAM_ERROR_MESSAGE],
    [KIMI_USAGE_LIMIT_TRIGGER, 403, 'permission_error', KIMI_USAGE_LIMIT_MESSAGE],
    [GOOGLE_ADC_QUOTA_PROJECT_TRIGGER, 403, 'permission_error', GOOGLE_ADC_QUOTA_PROJECT_MESSAGE],
  ] as const)('fails on %s, and answers the next prompt merged into the same user message', (trigger, status, errorType, message) => {
    expect(decideReply(agentRequest([{ role: 'user', content: `${trigger}: please fail` }]))).toEqual({
      kind: 'error',
      status,
      errorType,
      message,
    })

    // After a failed turn the CLI merges the next prompt into the same user message.
    const recovered = decideReply(agentRequest([{
      role: 'user',
      content: [
        { type: 'text', text: `${trigger}: please fail` },
        { type: 'text', text: 'Reply with one short sentence.' },
      ],
    }]))
    expect(recovered).toMatchObject({ kind: 'message', stopReason: 'end_turn' })
  })

  test('streams a long count slowly enough to be interrupted', () => {
    const reply = decideReply(agentRequest([{ role: 'user', content: 'Count from 1 to 5, one per line.' }]))
    expect(reply).toMatchObject({ kind: 'message', chunkDelayMs: 40, content: [{ type: 'text', text: '1\n2\n3\n4\n5' }] })
  })

  test('refuses with the upstream stop reason and accepts a newer prompt', () => {
    expect(decideReply(agentRequest([{ role: 'user', content: UPSTREAM_REFUSAL_TRIGGER }]))).toEqual({
      kind: 'message', content: [], stopReason: 'refusal',
    })
    expect(decideReply(agentRequest([{ role: 'user', content: [
      { type: 'text', text: UPSTREAM_REFUSAL_TRIGGER },
      { type: 'text', text: 'Reply with one short sentence after refusal.' },
    ] }]))).toMatchObject({ kind: 'message', stopReason: 'end_turn' })
  })

  test.each([
    '<system-reminder>A<system-reminder>B</system-reminder>C</system-reminder>',
    '<system-reminder>CRITICAL: Respond with TEXT ONLY</system-reminder>',
  ])('routes the last real prompt before a trailing reminder: %s', reminder => {
    const run = (...texts: string[]) => decideReply(agentRequest([{
      role: 'user', content: texts.map(text => ({ type: 'text', text })),
    }]))
    expect(run(UPSTREAM_REFUSAL_TRIGGER, reminder)).toEqual({ kind: 'message', content: [], stopReason: 'refusal' })
    expect(run(UPSTREAM_REFUSAL_TRIGGER, 'Reply after refusal.', reminder)).toMatchObject({
      stopReason: 'end_turn', content: [{ text: 'Ready when you are.' }],
    })
    expect(run(UPSTREAM_REFUSAL_TRIGGER, 'CRITICAL: Respond with TEXT ONLY', reminder)).toMatchObject({
      stopReason: 'end_turn', chunkDelayMs: 60,
    })
    expect(run('CRITICAL: Respond with TEXT ONLY', UPSTREAM_REFUSAL_TRIGGER, reminder)).toMatchObject({ stopReason: 'refusal' })
  })

  test('ignores nested reminder text without losing adjacent user text or treating titles as agent turns', () => {
    const reminder = '<system-reminder><system-reminder>one</system-reminder>' + UPSTREAM_REFUSAL_TRIGGER + '</system-reminder>'
    expect(decideReply(agentRequest([{ role: 'user', content: reminder + 'Reply normally.' + reminder }])))
      .toMatchObject({ stopReason: 'end_turn', content: [{ text: 'Ready when you are.' }] })
    expect(decideReply(agentRequest([{ role: 'user', content: reminder + UPSTREAM_REFUSAL_TRIGGER + reminder }])))
      .toMatchObject({ stopReason: 'refusal' })
    expect(decideReply({ messages: [{ role: 'user', content: UPSTREAM_REFUSAL_TRIGGER }] }))
      .toMatchObject({ stopReason: 'end_turn', content: [{ text: 'Mock title' }] })
  })
})

type SseEvent = { event: string; data: Record<string, unknown> }

function parseSse(body: string): SseEvent[] {
  return body.trim().split('\n\n').map((frame) => {
    const event = /^event: (.+)$/m.exec(frame)![1]!
    const data = JSON.parse(/^data: (.+)$/m.exec(frame)![1]!) as Record<string, unknown>
    return { event, data }
  })
}

describe('mock Anthropic endpoint', () => {
  let server: MockLlmServer | null = null
  afterEach(async () => {
    await server?.stop()
    server = null
  })

  async function post(body: unknown, signal?: AbortSignal) {
    server ??= startMockLlmServer()
    return await fetch(`${server.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  }

  test('streams a tool call as the Anthropic event sequence and records the request', async () => {
    const response = await post({ ...agentRequest([{ role: 'user', content: 'Run the shell command `ls`' }]), stream: true })
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    const events = parseSse(await response.text())

    expect(events.map((event) => event.event)).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ])
    expect(events[1]!.data.content_block).toMatchObject({ type: 'tool_use', name: 'Bash', input: {} })
    const delta = events[2]!.data.delta as { type: string; partial_json: string }
    expect(delta.type).toBe('input_json_delta')
    expect(JSON.parse(delta.partial_json)).toMatchObject({ command: 'ls' })
    expect(events[4]!.data.delta).toMatchObject({ stop_reason: 'tool_use' })
    expect(server!.requests).toHaveLength(1)
    expect(server!.requests[0]).toMatchObject({ path: '/v1/messages', stream: true, outcome: 'completed' })
  })

  test('answers non-streamed requests with a JSON message', async () => {
    const response = await post({ messages: [{ role: 'user', content: 'title please' }] })
    expect(await response.json()).toMatchObject({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'Mock title' }],
      stop_reason: 'end_turn',
    })
  })

  test('serves Images and Gemini fixtures only with the configured image credentials', async () => {
    server = startMockLlmServer()
    const imageResponse = await fetch(`${server.url}/v1/images/generations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer mock-image-key' },
      body: JSON.stringify({ model: 'mock-image', prompt: 'A square' }),
    })
    expect(imageResponse.status).toBe(200)
    expect(await imageResponse.json()).toMatchObject({ data: [{ url: expect.stringContaining('data:image/png;base64,') }] })
    const nativeResponse = await fetch(`${server.url}/v1beta/models/mock-image:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': 'mock-image-key' },
      body: JSON.stringify({ contents: [], generationConfig: { imageConfig: { aspectRatio: '4:5' } } }),
    })
    expect(nativeResponse.status).toBe(200)
    expect(await nativeResponse.json()).toMatchObject({ candidates: [{ content: { parts: [
      { text: 'Fixture image' }, { inlineData: { mimeType: 'image/png', data: expect.any(String) } },
    ] } }] })
    const missingCredentials = await fetch(`${server.url}/v1/images/generations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(missingCredentials.status).toBe(401)
    expect(server.imageRequests).toHaveLength(3)
    expect(server.requests).toHaveLength(0)
  })

  test.each([
    '/v1beta/openai/v1beta/models/mock-image:generateContent',
    '/v1beta/openai/models/mock-image:generateContent',
    '/v1beta/models/wrong-image:generateContent',
  ])('rejects incorrect native Gemini endpoint %s', async (path) => {
    server = startMockLlmServer()
    const response = await fetch(`${server.url}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': 'mock-image-key' },
      body: JSON.stringify({ contents: [], generationConfig: { imageConfig: { aspectRatio: '4:5' } } }),
    })
    expect(response.status).toBe(404)
  })

  test.each(['19.5:9', '20:9', '9:20', 'auto'])('rejects unsupported native Gemini ratio %s', async (aspectRatio) => {
    server = startMockLlmServer()
    const response = await fetch(`${server.url}/v1beta/models/mock-image:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': 'mock-image-key' },
      body: JSON.stringify({ contents: [], generationConfig: { imageConfig: { aspectRatio } } }),
    })
    expect(response.status).toBe(400)
  })

  test.each([
    ['gemini-3.1-flash-lite-image', '1K'],
    ['gemini-3.1-flash-lite-image', undefined],
    ['mock-image', '2K'],
  ])('serves the native Gemini %s fixture with resolution %s', async (model, imageSize) => {
    server = startMockLlmServer()
    const response = await fetch(`${server.url}/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': 'mock-image-key' },
      body: JSON.stringify({ contents: [], generationConfig: { imageConfig: { imageSize, aspectRatio: '4:5' } } }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ candidates: [{ content: { parts: [
      { text: 'Fixture image' }, { inlineData: { mimeType: 'image/png', data: expect.any(String) } },
    ] } }] })
  })

  test.each(['2K', '4K', '512'])('rejects unsupported Lite resolution %s at the native endpoint', async (imageSize) => {
    server = startMockLlmServer()
    const response = await fetch(`${server.url}/v1beta/models/gemini-3.1-flash-lite-image:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': 'mock-image-key' },
      body: JSON.stringify({ contents: [], generationConfig: { imageConfig: { imageSize, aspectRatio: '4:5' } } }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'Gemini Lite images require 1K resolution' })
  })

  test('rejects image credentials sent under the other protocol header', async () => {
    server = startMockLlmServer()
    for (const [path, header] of [
      ['/v1beta/models/mock-image:generateContent', { Authorization: 'Bearer mock-image-key' }],
      ['/v1/images/generations', { 'x-goog-api-key': 'mock-image-key' }],
    ] as const) {
      const response = await fetch(`${server.url}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...header }, body: '{}',
      })
      expect(response.status).toBe(401)
    }
  })

  test.each([
    [UPSTREAM_ERROR_TRIGGER, 400, 'invalid_request_error', UPSTREAM_ERROR_MESSAGE],
    [KIMI_USAGE_LIMIT_TRIGGER, 403, 'permission_error', KIMI_USAGE_LIMIT_MESSAGE],
    [GOOGLE_ADC_QUOTA_PROJECT_TRIGGER, 403, 'permission_error', GOOGLE_ADC_QUOTA_PROJECT_MESSAGE],
  ] as const)('returns the provider-shaped error for %s and accepts the next prompt', async (trigger, status, errorType, message) => {
    const response = await post({ ...agentRequest([{ role: 'user', content: trigger }]), stream: true })
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ type: 'error', error: { type: errorType, message } })
    expect(server!.requests[0]!.outcome).toBe('error')
    const recovered = await post({ ...agentRequest([{ role: 'user', content: [
      { type: 'text', text: trigger },
      { type: 'text', text: 'Reply with one short sentence.' },
    ] }]), stream: true })
    expect(recovered.status).toBe(200)
    expect(parseSse(await recovered.text())).toContainEqual(expect.objectContaining({ event: 'message_stop' }))
    expect(server!.requests[1]!.outcome).toBe('completed')
  })

  test('streams an empty provider refusal without inventing Anthropic text', async () => {
    const response = await post({ ...agentRequest([{ role: 'user', content: UPSTREAM_REFUSAL_TRIGGER }]), stream: true })
    const events = parseSse(await response.text())
    expect(events.map(event => event.event)).toEqual(['message_start', 'message_delta', 'message_stop'])
    expect(events[1]!.data.delta).toMatchObject({ stop_reason: 'refusal' })
    expect(server!.requests[0]).toMatchObject({ outcome: 'completed', stopReason: 'refusal', body: { model: 'mock-model' } })
    expect(describeRequests(server!.requests)[0]).toMatchObject({ kind: 'agent', stopReason: 'refusal' })
  })

  test('diagnoses the actual chosen reply without logging prompt text or session metadata', async () => {
    server = startMockLlmServer(() => ({ kind: 'message', content: [], stopReason: 'end_turn' }))
    const messages = [{ role: 'user', content: UPSTREAM_REFUSAL_TRIGGER }]
    for (const request of [agentRequest(messages), { messages }, agentRequest([{ role: 'user', content: 'CRITICAL: Respond with TEXT ONLY' }])]) {
      await (await post({ ...request, metadata: { user_id: 'private-fixture' } })).json()
    }
    const log = describeRequests(server.requests)
    expect(log).toMatchObject([
      { kind: 'agent', stopReason: 'end_turn' },
      { kind: 'auxiliary', stopReason: 'end_turn' },
      { kind: 'compact', stopReason: 'end_turn' },
    ])
    expect(JSON.stringify(log)).not.toMatch(/MOCK_UPSTREAM_REFUSAL|private-fixture|CRITICAL/)
  })

  test('records a client hang-up mid-stream as cancelled', async () => {
    const controller = new AbortController()
    const response = await post({ ...agentRequest([{ role: 'user', content: 'Count from 1 to 300' }]), stream: true }, controller.signal)
    const reader = response.body!.getReader()
    await reader.read()
    controller.abort()

    const deadline = Date.now() + 2_000
    while (server!.requests[0]!.outcome === 'pending' && Date.now() < deadline) await Bun.sleep(20)
    expect(server!.requests[0]!.outcome).toBe('cancelled')
  })
})

describe('lean provenance request gate', () => {
  test('forwards to the upstream authority while preserving the request and response', async () => {
    let gateCalls = 0
    let upstreamCalls = 0
    let gateHost = ''
    const upstream = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      async fetch(request) {
        upstreamCalls++
        return Response.json({
          method: request.method,
          path: new URL(request.url).pathname + new URL(request.url).search,
          host: request.headers.get('host'),
          contentType: request.headers.get('content-type'),
          apiKey: request.headers.get('x-api-key'),
          body: await request.text(),
        }, { status: 201, headers: { 'x-mock-upstream': 'reached' } })
      },
    })
    const gate = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      async fetch(request) {
        gateCalls++
        // Fail a forwarding loop immediately instead of waiting for the CLI timeout.
        if (gateCalls > 1) return new Response('recursive forwarding', { status: 508 })
        const response = await forwardProvenanceRequest(`http://127.0.0.1:${upstream.port}`, request, await request.text())
        gateHost = request.headers.get('host') ?? ''
        return response
      },
    })
    try {
      const response = await fetch(`http://127.0.0.1:${gate.port}/v1/messages?beta=true`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': 'mock-api-key' },
        body: '{"messages":[]}',
        signal: AbortSignal.timeout(2000),
      })
      expect(response.status).toBe(201)
      expect(response.headers.get('x-mock-upstream')).toBe('reached')
      expect(await response.json()).toEqual({
        method: 'POST', path: '/v1/messages?beta=true', host: `127.0.0.1:${upstream.port}`,
        contentType: 'application/json', apiKey: 'mock-api-key', body: '{"messages":[]}',
      })
      expect(gateCalls).toBe(1)
      expect(upstreamCalls).toBe(1)
      expect(gateHost).toBe(`127.0.0.1:${gate.port}`)
    } finally {
      await gate.stop(true)
      await upstream.stop(true)
    }
  })
})

describe('mock-LLM scenario catalog', () => {
  test('restores the provider base URL and image settings when the image scenario fails', async () => {
    const original = {
      baseUrl: 'http://upstream.invalid/original',
      imageGeneration: { protocol: 'xai_images', model: 'previous-image', apiKey: 'previous-fixture-key' },
    }
    const updates: unknown[] = []
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      if (init?.method === 'PUT') updates.push(JSON.parse(String(init.body)))
      return Response.json({ provider: original })
    })
    try {
      await expect(createMockOnlyRunners([])['mock-image-provider-protocols']!({
        baseUrl: 'http://server.invalid', workRoot: '/fixture', artifactDir: '/fixture/artifacts', stepTimeoutMs: 100,
        target: { providerId: 'fixture', providerName: 'Fixture', modelId: 'mock-model', host: 'http://upstream.invalid', source: 'fixture' },
        async createSession() { throw new Error('fixture session failure') },
        async openSocket() { throw new Error('must not open a socket after session failure') },
        pinRuntime() {},
      })).rejects.toThrow('fixture session failure')
      expect(updates).toEqual([
        { baseUrl: original.baseUrl, imageGeneration: { protocol: 'openai_images', model: 'mock-image', baseUrl: '', apiKey: 'mock-image-key' } },
        original,
      ])
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test('runs every live scenario plus mock-only ones, each with a runner', () => {
    const ids = MOCK_AGENT_SCENARIOS.map((scenario) => scenario.id)
    for (const live of LIVE_AGENT_FLOW_SCENARIOS) expect(ids).toContain(live.id)
    expect(new Set(ids).size).toBe(ids.length)

    const runners = createMockOnlyRunners([])
    for (const id of ids.filter((id) => id.startsWith('mock-'))) expect(typeof runners[id]).toBe('function')
  })

  test.each(['end_turn', 'refusal'] as const)('diagnoses upstream %s and terminal frames without exposing error payloads', async stopReason => {
    const requests: RecordedRequest[] = []
    const socket = new SessionSocket('http://localhost', 'fixture')
    socket.messages.push({ type: 'error', message: 'The selected model (mock-model) refused.' }, { type: 'message_complete' })
    socket.send = message => {
      for (const body of [agentRequest([{ role: 'user', content: String(message.content) }]), {}]) {
        requests.push({
          path: '/v1/messages', stream: true, receivedAt: 0, outcome: 'completed',
          body: { ...body, model: 'mock-model' }, stopReason: 'tools' in body ? stopReason : 'end_turn',
        })
      }
      if (stopReason === 'end_turn') socket.messages.push({ type: 'error', message: 'private-fixture', code: 'private-code' })
      socket.messages.push({ type: 'message_complete' })
    }
    const runner = createMockOnlyRunners(requests)['mock-provider-refusal-recovers']!
    const result = await runner({
      baseUrl: '', workRoot: '', configDir: '', artifactDir: '', stepTimeoutMs: 500,
      target: { modelId: 'mock-model', providerId: '', providerName: '', host: '', source: '' },
      async createSession() { return 'fixture' }, async openSocket() { return socket }, pinRuntime() {},
    }).then(() => '', (error: Error) => error.message)
    expect(result).toContain(stopReason === 'refusal' ? 'did not identify' : 'upstream reply was not observed')
    const evidence = JSON.parse(result.slice(result.indexOf('{')))
    expect(evidence.upstream).toMatchObject([
      { kind: 'agent', current: true, stopReason },
      { kind: 'auxiliary', current: false, stopReason: 'end_turn' },
    ])
    expect(evidence.terminal).toEqual(stopReason === 'refusal' ? ['message_complete'] : ['error', 'message_complete'])
    expect(result).not.toMatch(/private-fixture|private-code|MOCK_UPSTREAM_REFUSAL/)
  })

  test('a background completion cannot finish WaitSessions or supply its result', async () => {
    const socket = new SessionSocket('http://localhost', 'sender')
    const requests: RecordedRequest[] = []
    socket.messages.push({ type: 'message_complete' })
    const pending = waitForCollaborationTool(socket, 'WaitSessions', 0, 1000, requests, 0)
    // Let the already buffered completion reach the waiter before the tool starts.
    await Promise.resolve()
    const expected = { type: 'tool_result', tool_use_id: 'wait', content: 'delivered' }
    requests.push({
      path: '/v1/messages', stream: true, receivedAt: 0, outcome: 'completed',
      body: { messages: [{ role: 'user', content: [
        expected, { type: 'tool_result', tool_use_id: 'other', content: 'unrelated' },
      ] }] },
    })
    socket.messages.push(
      { type: 'content_start', blockType: 'tool_use', toolName: 'WaitSessions', toolUseId: 'wait' },
      { type: 'tool_result', toolUseId: 'wait' },
      { type: 'message_complete' },
    )
    expect(await pending).toEqual(expected)
  })

  test('finds tool results the CLI sent upstream after a given request', () => {
    const request = (content: unknown): RecordedRequest => ({
      path: '/v1/messages',
      stream: true,
      receivedAt: 0,
      outcome: 'completed',
      body: { messages: [{ role: 'user', content: content as never }] },
    })
    const requests = [
      request([{ type: 'tool_result', content: 'old' }]),
      request('plain prompt'),
      request([{ type: 'tool_result', content: 'new', is_error: true }]),
    ]
    expect(toolResultsSentUpstream(requests, 1)).toEqual([{ type: 'tool_result', content: 'new', is_error: true }])
  })
})

describe('model-routing CLI shutdown', () => {
  test('accepts the CLI SIGTERM handler exiting with 143 after the fixture stops a completed teammate', () => {
    // The CLI handles SIGTERM with gracefulShutdown(143), so Bun can report
    // a normal exit with no signal instead of an unhandled SIGTERM.
    expect(isExpectedRoutingCliExit(143, null, true)).toBe(true)
  })

  test('still accepts normal completion and direct SIGTERM termination', () => {
    expect(isExpectedRoutingCliExit(0, null, false)).toBe(true)
    expect(isExpectedRoutingCliExit(0, null, true)).toBe(true)
    expect(isExpectedRoutingCliExit(143, 'SIGTERM', true)).toBe(true)
  })

  test('rejects termination that the fixture did not request', () => {
    expect(isExpectedRoutingCliExit(143, null, false)).toBe(false)
    expect(isExpectedRoutingCliExit(143, 'SIGTERM', false)).toBe(false)
  })

  test('does not mask crashes, timeout kills, or other signals during cleanup', () => {
    expect(isExpectedRoutingCliExit(1, null, true)).toBe(false)
    expect(isExpectedRoutingCliExit(137, 'SIGKILL', true)).toBe(false)
    expect(isExpectedRoutingCliExit(130, 'SIGINT', true)).toBe(false)
    expect(isExpectedRoutingCliExit(143, 'SIGKILL', true)).toBe(false)
  })
})

test('Linux fixture permits the real connector API action while unrelated catalog definitions stay unsupported and unchanged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'connector-fixture-'))
  const definition = getConnectorDefinition('huggingface')!
  const recipe = getRemoteRecipe('huggingface')!
  const originalPlatforms = definition.platforms
  const originalEndpoint = recipe.endpoint
  const definitionsBefore = structuredClone(ALL_CONNECTORS)
  const recipesBefore = structuredClone(REMOTE_RECIPES)
  let preparations = 0
  const service = new ConnectorService({
    root, definitions: ALL_CONNECTORS, platform: 'linux-x64',
    createAdapter: () => ({
      prepare: async () => { preparations++; return { directory: root, command: '', args: [], env: {} } },
      authenticate: async () => {}, check: async () => ({ authenticated: false, verification: 'remote' }),
      deactivate: async () => {}, remove: async () => {},
    }),
    bridge: {
      installConnectorPlugin: async () => {}, setConnectorPluginEnabled: async () => {}, removeConnectorPlugin: async () => {},
      isConnectorPluginReady: async () => true, reloadConnectorSessions: async () => {},
    },
  })
  const api = createConnectorsApi(async () => service)
  const prepare = (id: string) => {
    const url = new URL(`http://127.0.0.1/api/connectors/${id}/prepare`)
    return api(new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'fixture-session' }) }), url, ['api', 'connectors', id, 'prepare'])
  }
  async function settle() {
    for (let i = 0; i < 100 && service.get('huggingface').operation; i++) await Bun.sleep(1)
    expect(service.get('huggingface').operation).toBeUndefined()
  }
  try {
    const before = await prepare('huggingface')
    expect(before.status).toBe(400)
    expect(await before.json()).toEqual({ error: 'BAD_REQUEST', message: 'Connector is not supported on this platform' })
    expect(service.get('huggingface').supported).toBe(false)
    expect(preparations).toBe(0)

    configureConnectorProxyFixture(CONNECTOR_PROXY_FIXTURE_ENDPOINT, 'linux-x64')
    const accepted = await prepare('huggingface')
    expect(accepted.status).toBe(202)
    expect((await accepted.json()).connector.supported).toBe(true)
    await settle()
    expect(service.get('huggingface')).toMatchObject({ supported: true, installed: true, status: 'needs-auth', enabled: false })
    expect(preparations).toBe(1)
    const unrelated = await prepare('github')
    expect(unrelated.status).toBe(400)
    expect(await unrelated.json()).toEqual({ error: 'BAD_REQUEST', message: 'Connector is not supported on this platform' })
    expect(preparations).toBe(1)
    expect(ALL_CONNECTORS.filter(item => item.id !== 'huggingface')).toEqual(definitionsBefore.filter(item => item.id !== 'huggingface'))
    expect(REMOTE_RECIPES.filter(item => item.id !== 'huggingface')).toEqual(recipesBefore.filter(item => item.id !== 'huggingface'))
    expect(definition).toEqual({ ...definitionsBefore.find(item => item.id === 'huggingface'), platforms: [...originalPlatforms, 'linux-x64'] })
    expect(recipe).toEqual({ ...recipesBefore.find(item => item.id === 'huggingface'), endpoint: CONNECTOR_PROXY_FIXTURE_ENDPOINT })
    configureConnectorProxyFixture(CONNECTOR_PROXY_FIXTURE_ENDPOINT, 'linux-x64')
    expect(definition.platforms.filter(item => item === 'linux-x64')).toHaveLength(1)
  } finally {
    try { await settle() }
    finally { definition.platforms = originalPlatforms; recipe.endpoint = originalEndpoint; rmSync(root, { recursive: true, force: true }) }
  }
  expect(ALL_CONNECTORS).toEqual(definitionsBefore)
  expect(REMOTE_RECIPES).toEqual(recipesBefore)
})

test('fixture rejects other endpoints before changing catalog data', () => {
  const definitions = structuredClone(ALL_CONNECTORS)
  const recipes = structuredClone(REMOTE_RECIPES)
  expect(() => configureConnectorProxyFixture('https://huggingface.co/mcp', 'linux-x64')).toThrow('reserved HTTPS endpoint')
  expect(ALL_CONNECTORS).toEqual(definitions)
  expect(REMOTE_RECIPES).toEqual(recipes)
})

test('action diagnostics retain fixed API information without response secrets or request material', () => {
  expect(connectorActionFailure('prepare', 400, { error: 'BAD_REQUEST', message: 'Connector is not supported on this platform' })).toEqual({
    kind: 'prepare', status: 400, error: 'BAD_REQUEST', message: 'Connector is not supported on this platform',
  })
  const secret = 'fake-connector-private-key'
  const failure = connectorActionFailure(secret, 500, { error: secret, message: `Bearer ${secret}`, body: secret, url: `https://fixture.invalid/?key=${secret}`, headers: { authorization: secret } })
  expect(failure).toEqual({ kind: 'unknown', status: 500, error: 'UNKNOWN', message: 'Unexpected connector API response' })
  expect(JSON.stringify(failure)).not.toContain(secret)
  expect(connectorActionFailure('authenticate', 502, null)).toEqual({ kind: 'authenticate', status: 502, error: 'UNKNOWN', message: 'Unexpected connector API response' })
})
