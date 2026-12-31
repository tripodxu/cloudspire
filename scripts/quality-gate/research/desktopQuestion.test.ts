import { expect, test } from 'bun:test'
import { withResearchGuidance, readResearchIndex } from '../../../src/shared/researchRequest'
import { discoverPapers } from '../../../src/server/services/research/library/discover'
import { discoverRepositories } from '../../../src/server/services/research/github/discover'
import { fixtureRuntime } from '../../../src/server/services/research/github/github.fixture'
import { prepareDiscovery } from '../../../src/server/services/research/researchDiscovery'
import { runStudyAction, studyInput } from '../../../src/tools/ResearchStudyTool/study'
import type { Message } from '../../../src/types/message'
import type { MockRequest } from '../mock-llm/scriptedModel'
import {
  paperTitle, question, questionNetwork, questionReply, repositoryResponse, repoName, verifyQuestion,
} from './desktopQuestion'

test('an ordinary question reaches both offline catalogues and needs a matching successful plan receipt', async () => {
  const { state, runtime } = fixtureRuntime()
  state.override = repositoryResponse
  const events: string[] = []
  let now = 1000
  const transport = questionNetwork((async () => { throw Error('Unexpected HTTP') }) as unknown as typeof fetch,
    true, event => events.push(event))
  const base = withResearchGuidance(question)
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
  const tools = [{ name: 'ResearchStudy', description: '中文提问时用中文撰写计划，包含 question、alternative、test。' }]
  const request: MockRequest = { messages: [{ role: 'user', content: [{ type: 'text', text: content }] }], tools }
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
