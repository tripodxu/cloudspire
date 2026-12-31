import { expect, test } from 'bun:test'
import { withResearchGuidance, readResearchIndex } from '../../../src/shared/researchRequest'
import { discoverPapers } from '../../../src/server/services/research/library/discover'
import { discoverRepositories } from '../../../src/server/services/research/github/discover'
import { fixtureRuntime } from '../../../src/server/services/research/github/github.fixture'
import { prepareDiscovery } from '../../../src/server/services/research/researchDiscovery'
import { runStudyAction, studyInput } from '../../../src/tools/ResearchStudyTool/study'
import { requestsAnalysis } from '../../../src/shared/analysisRequest'
import type { Message } from '../../../src/types/message'
import type { MockRequest } from '../mock-llm/scriptedModel'
import { calculationQuestion, fixture, watchDraft } from './desktopCalculation'
import {
  blockedQuestion, paperTitle, question, questionNetwork, questionReply, repositoryResponse, repoName, verifyQuestion,
} from './desktopQuestion'

async function discover(prompt: string) {
  const { planResearch } = await import('../../../desktop/src/pages/research/assistant/intent.js')
  expect(planResearch({ text: prompt, enabled: true, reuse: false, workDir: '/fixture/project', attachments: [] }))
    .toMatchObject({ type: 'agent' })
  const { state, runtime } = fixtureRuntime()
  state.override = repositoryResponse
  const events: string[] = []
  let now = 1000
  const transport = questionNetwork((async () => { throw Error('Unexpected HTTP') }) as unknown as typeof fetch,
    true, event => events.push(event))
  const base = withResearchGuidance(prompt)
  const content = await prepareDiscovery('offline', base, new AbortController().signal, {
    grant: async () => new AbortController().signal,
    papers: (term, signal) => discoverPapers(term, signal, { transport, now: () => now }),
    repositories: (term, signal) => discoverRepositories(term, signal, runtime),
    wait: async ms => { now += ms },
  })
  const index = readResearchIndex(content)
  expect(index?.papers.map(row => row.title)).toEqual([paperTitle])
  expect(index?.repositories.map(row => row.name)).toEqual([repoName])
  expect(state.requests).toHaveLength(1)
  expect(state.credentials).toBe(0)
  const tools = [{ name: 'ResearchStudy', description: '中文提问时用中文撰写计划，包含 question、alternative、test。' }, { name: 'Glob' }]
  const request: MockRequest = { messages: [{ role: 'user', content: [{ type: 'text', text: content }] }], tools }
  return { base, content, request, tools, events }
}

test('an ordinary question reaches both offline catalogues and needs a matching successful plan receipt', async () => {
  const { base, content, request, tools, events } = await discover(question)
  expect(requestsAnalysis(content)).toBeFalse()
  const reply = questionReply(request)
  if (reply.kind !== 'message' || reply.content[0]?.type !== 'tool_use') throw Error('Expected a tool invocation')
  const call = reply.content[0]
  const user = { type: 'user', uuid: crypto.randomUUID(), message: { role: 'user', content } } as Message
  const result = runStudyAction(studyInput.parse(call.input), [user])
  expect(result).toMatchObject({ action: 'plan', status: 'planned' })
  const receipt = { type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(result) as unknown }
  const next = (changes: Partial<typeof receipt> & { is_error?: boolean } = {}): MockRequest => ({
    tools, messages: [{ role: 'user', content: [{ ...receipt, ...changes }] }],
  })
  expect(verifyQuestion([request, next()], events)).toMatchObject({ planned: true, paperLookups: 2 })
  expect(verifyQuestion([request, next({ content: [{ type: 'text', text: JSON.stringify(result) },
    { type: 'text', text: '<system-reminder>Offline context</system-reminder>' }] })], events).planned).toBeTrue()
  for (const bad of [next({ type: 'text' }), next({ tool_use_id: 'earlier' }), next({ is_error: true }),
    next({ content: JSON.stringify({ ...result, objectives: ['elsewhere'] }) }), next({ content: 'Plan recorded' })]) {
    expect(() => verifyQuestion([request, bad], events)).toThrow('receipt')
  }
  expect(() => verifyQuestion([next(), request], events)).toThrow('receipt')
  expect(() => verifyQuestion([{ ...request, tools: [{ name: 'ResearchStudy' }] }, next()], events)).toThrow('Chinese')
  expect(() => verifyQuestion([request, next()], [...events, 'blocked'])).toThrow('network')
  for (const plain of [question, base]) {
    expect(() => verifyQuestion([{ tools, messages: [{ role: 'user', content: plain }] }, next()], events)).toThrow('catalogues')
  }
})

test('missing observations require a real plan, an empty CSV search, inspection and an unlinked blocked review in order', async () => {
  const { request, content, events } = await discover(blockedQuestion)
  expect(requestsAnalysis(content)).toBeTrue()
  const history = [{ type: 'user', uuid: crypto.randomUUID(), message: { role: 'user', content } }] as Message[]
  const requests = [request]
  for (const action of ['plan', 'Glob', 'inspect', 'review']) {
    const prior = requests.at(-1)!
    const reply = questionReply(prior, true)
    if (reply.kind !== 'message' || reply.content[0]?.type !== 'tool_use') throw Error('Missing ' + action)
    const call = reply.content[0]
    expect(reply.content).toHaveLength(1)
    expect(call.name).toBe(action === 'Glob' ? 'Glob' : 'ResearchStudy')
    if (action === 'Glob') expect(call.input).toEqual({ pattern: '*.csv' })
    else expect(call.input.action).toBe(action)
    const result = action === 'Glob' ? 'No files found' : runStudyAction(studyInput.parse(call.input), history)
    const receipt = { type: 'tool_result', tool_use_id: call.id, content: typeof result === 'string' ? result : JSON.stringify(result) }
    const assistant = { role: 'assistant', content: [call] }
    const user = { role: 'user', content: [receipt] }
    const uuid = crypto.randomUUID()
    history.push({ type: 'assistant', uuid, message: assistant } as Message,
      { type: 'user', uuid: crypto.randomUUID(), sourceToolAssistantUUID: uuid, message: user } as Message)
    requests.push({ ...prior, messages: [...prior.messages!, assistant, user] })
  }
  const [first, planned, empty, inventory, partial] = requests
  expect(verifyQuestion(requests, events, true)).toMatchObject({ planned: true, globMatches: 0, review: 'partial', blocked: 1 })
  expect(questionReply(partial!, true)).toMatchObject({ stopReason: 'end_turn' })
  const changed = (row: MockRequest, patch: object) => {
    const messages = row.messages!
    const last = messages.at(-1)!
    if (!Array.isArray(last.content)) throw Error('Missing result')
    return { ...row, messages: [...messages.slice(0, -1), { ...last, content: [{ ...last.content[0], ...patch }] }] }
  }
  for (const wrong of [changed(empty!, { content: 'station.csv' }), changed(empty!, { is_error: true }),
    changed(empty!, { tool_use_id: 'wrong' }), changed(empty!, { type: 'text' })]) {
    expect(questionReply(wrong, true)).toMatchObject({ stopReason: 'end_turn' })
    expect(() => verifyQuestion([first!, planned!, wrong, inventory!, partial!], events, true)).toThrow()
  }
  for (const invalid of [requests.slice(0, -1), [...requests, partial!], [first!, planned!, inventory!, empty!, partial!],
    [...requests, changed(empty!, { is_error: true })],
    [...requests.slice(0, -1), changed(partial!, { content: '已受阻' })]]) {
    expect(() => verifyQuestion(invalid, events, true)).toThrow()
  }
  expect(() => verifyQuestion(requests, events)).toThrow()
})

test('the calculation requests an empirical main turn and excludes all public catalogues', async () => {
  const { planResearch } = await import('../../../desktop/src/pages/research/assistant/intent.js')
  expect(planResearch({ text: calculationQuestion, enabled: true, reuse: false, workDir: '/fixture/project', attachments: [] }))
    .toEqual({ type: 'agent' })
  const attempts: string[] = []
  const unexpected = async (request: string) => { attempts.push(request); throw Error('Unexpected public search') }
  const content = await prepareDiscovery('offline', withResearchGuidance(calculationQuestion), new AbortController().signal,
    { grant: unexpected, papers: unexpected, repositories: unexpected, wait: async () => {} })
  expect(requestsAnalysis(content)).toBeTrue()
  expect(attempts).toEqual([])
  expect(readResearchIndex(content)).toEqual({
    searches: [{ status: 'restricted' }], papers: [], github: { status: 'restricted' }, repositories: [],
  })
})

test('the desktop guard catches a draft removed before the final screenshot', () => {
  const start = new Function('document', 'window', 'MutationObserver', watchDraft)
  function check(removed: string) {
    const page = {} as { checkFixtureAnswer(): void }
    start({ body: { textContent: fixture.final } }, page, class {
      observe() {}
      disconnect() {}
      takeRecords() { return [{ addedNodes: [], removedNodes: [{ textContent: removed }] }] }
    })
    page.checkFixtureAnswer()
  }
  expect(() => check('仅有计划')).not.toThrow()
  expect(() => check(fixture.early.slice(0, 7))).toThrow('Premature calculation answer displayed')
})

test('question network only forwards loopback and never follows redirects or forwards unexpected reads', async () => {
  const forwarded: RequestInit[] = []
  const original = Object.assign(async (_: unknown, init: RequestInit) => {
    forwarded.push(init)
    return new Response(null, { status: 204 })
  }, { preconnect: fetch.preconnect })
  for (const server of [false, true]) {
    const events: string[] = []
    const transport = questionNetwork(original as typeof fetch, server, event => events.push(event))
    await transport('http://127.0.0.1:1234/v1/messages', { method: 'POST', redirect: 'follow' })
    const paper = 'https://api.crossref.org/works?query.title=rain'
    const read = { method: 'GET', credentials: 'omit', redirect: 'error' } as const
    for (const input of ['https://example.invalid/', 'https://127.0.0.1.invalid/', 'https://api.crossref.org/works/1']) {
      expect(() => transport(input, read)).toThrow('blocked')
    }
    expect(() => transport(paper, { ...read, headers: { authorization: 'mock' } })).toThrow('blocked')
    if (server) expect((await transport(paper, read)).ok).toBeTrue()
    else expect(() => transport(paper, read)).toThrow('blocked')
    expect(events.filter(event => event === 'blocked')).toHaveLength(server ? 4 : 5)
  }
  expect(forwarded).toEqual(Array(2).fill({ method: 'POST', redirect: 'error' }))
})
