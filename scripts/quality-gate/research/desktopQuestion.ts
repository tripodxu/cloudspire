// One ordinary composer turn. Only the public catalogues and the model
// response are fixtures. The CLI must execute ResearchStudy itself.
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { readResearchIndex, stripResearchGuidance } from '../../../src/shared/researchRequest'
import type { MockRequest, MockReply } from '../mock-llm/scriptedModel'

export const question = '怎样检验预报是否低估了热带气旋期间的极端降水？'
export const objective = {
  id: 'peaks',
  question: '对齐预报和观测的有效时段后，预报降水峰值是否仍然偏低？',
  alternative: '预报与观测的累计时段不同，造成了峰值偏低的假象。',
  test: '在相同站点配对比较六小时累计降水量，再用十二小时累计量重复检验。',
}
export const paperTitle = 'Offline fixture for extreme precipitation during tropical cyclones'
export const repoName = 'FixtureLab/cyclone-rain'
const call = 'toolu_offline_peaks'

export function repositoryResponse(url: URL) {
  if (url.origin !== 'https://api.github.com' || url.pathname !== '/search/repositories' ||
      !url.searchParams.get('q')?.endsWith(' is:public')) return new Response(null, { status: 403 })
  return Response.json({ total_count: 1, incomplete_results: false, items: [{
    full_name: repoName, html_url: 'https://github.com/' + repoName, private: false, visibility: 'public',
    description: 'Offline precipitation comparison fixture', language: 'Python',
  }] })
}

// No original URL, query or headers go to disk. A blocked request fails the
// run even if production error handling treats it as a recoverable failure.
export type QuestionEvent = 'crossref' | 'blocked'
export function questionNetwork(original: typeof fetch, server: boolean, record: (event: QuestionEvent) => void) {
  return new Proxy(original, {
    apply(request, caller, args: Parameters<typeof fetch>) {
      const [input, init] = args
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.protocol === 'http:' && url.hostname === '127.0.0.1') {
        return Reflect.apply(request, caller, [input, { ...init, redirect: 'error' }])
      }
      if (server && typeof input === 'string' && url.origin === 'https://api.crossref.org' &&
          !url.username && !url.password && url.pathname === '/works' && url.searchParams.get('query.title') &&
          init?.method === 'GET' && init.redirect === 'error' && init.credentials === 'omit' &&
          !new Headers(init.headers).has('authorization') && !new Headers(init.headers).has('cookie')) {
        record('crossref')
        return Promise.resolve(Response.json({ status: 'ok', message: { items: [{
          DOI: '10.1234/offline-precipitation', title: [paperTitle], type: 'journal-article',
        }] } }))
      }
      record('blocked')
      throw Error('Non-loopback request blocked by the offline question fixture')
    },
  })
}

export function installQuestionNetwork(server: boolean) {
  const home = process.env.CLOUDSPIRE_TEST_HOME
  assert.ok(home && home === process.env.HOME && process.env.CLOUDSPIRE_SMOKE_QUESTION === '1')
  globalThis.fetch = questionNetwork(globalThis.fetch, server,
    event => appendFileSync(join(home, 'question-network.log'), event + '\n'))
}

function guided(request: MockRequest) {
  const last = request.messages?.at(-1)
  if (last?.role !== 'user' || !request.tools?.some(t => t.name === 'ResearchStudy')) return false
  const blocks = typeof last.content === 'string' ? [last.content] : last.content?.map(b => b.text)
  return blocks?.some(text => {
    if (!text?.includes(question)) return false
    const raw = text.slice(text.indexOf('<research-brainstorm-request>')).split(/\n+<system-reminder>/u, 1)[0]!
    const index = readResearchIndex(raw)
    return index && stripResearchGuidance(raw).content.trim() === question &&
      index.papers.some(p => p.title === paperTitle) && index.repositories.some(r => r.name === repoName)
  })
}

function planned(request: MockRequest) {
  const last = request.messages?.at(-1)
  if (last?.role !== 'user' || !Array.isArray(last.content)) return false
  const result = last.content.find(b => b.type === 'tool_result' && b.tool_use_id === call)
  if (!result || result.is_error) return false
  const content = Array.isArray(result.content) ? result.content.map(block => block?.text).join('\n') : result.content
  if (typeof content !== 'string') return false
  try {
    const data = JSON.parse(content.split(/\n+<system-reminder>/u, 1)[0]!)
    return data.action === 'plan' && data.status === 'planned' && Array.isArray(data.objectives) &&
      data.objectives.length === 1 && data.objectives[0] === objective.id
  } catch { return false }
}

export function questionReply(request: MockRequest): MockReply {
  if (guided(request)) {
    return { kind: 'message', stopReason: 'tool_use', content: [{
      type: 'tool_use', name: 'ResearchStudy', id: call,
      input: { action: 'plan', purpose: 'analysis', objectives: [objective] },
    }] }
  }
  return { kind: 'message', stopReason: 'end_turn', content: [{
    type: 'text', text: planned(request) ? '已提出对照检验方案，尚未使用观测数据进行检验。' : '检验方案',
  }] }
}

export function verifyQuestion(requests: MockRequest[], events: string[]) {
  const first = requests.findIndex(guided)
  assert.ok(first !== -1, 'Missing guided question with both offline catalogues')
  const tool = requests[first]?.tools?.find(item => item.name === 'ResearchStudy')
  const description = tool && 'description' in tool ? tool.description : undefined
  assert.ok(typeof description === 'string' && /中文.{0,45}计划/u.test(description) &&
    ['question', 'alternative', 'test'].every(key => description.includes(key)), 'Missing Chinese study guidance at the model')
  assert.ok(requests.slice(first + 1).some(planned), 'Missing successful ResearchStudy receipt for the proposed test')
  assert.ok(events.length && events.length <= 2 && events.every(event => event === 'crossref'),
    'Missing offline paper lookup or unexpected network attempt')
  return { guided: true, chineseGuidance: true, planned: true, paperLookups: events.length, blockedRequests: 0 }
}
