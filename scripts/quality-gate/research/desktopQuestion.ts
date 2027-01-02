// One composer turn per isolated project. Only the public catalogues and
// provider are fixtures. The CLI executes ResearchStudy and Glob itself.
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { readResearchIndex, stripResearchGuidance } from '../../../src/shared/researchRequest'
import type { MockRequest, MockReply } from '../mock-llm/scriptedModel'

export const question = '怎样检验预报是否低估了热带气旋期间的极端降水？'
export const blockedQuestion = '请用当前项目的 CSV 观测和预报数据实算热带气旋期间的极端降水峰值偏差，判断预报是否偏低。'
export const blockedAnswer = '当前项目未找到 CSV 文件，尚无法计算降水峰值偏差。请提供同站点、同一累计时段的观测和预报数据。'
export const objective = {
  id: 'peaks',
  question: '对齐预报和观测的有效时段后，预报降水峰值是否仍然偏低？',
  alternative: '预报与观测的累计时段不同，造成了峰值偏低的假象。',
  test: '在相同站点配对比较六小时累计降水量，再用十二小时累计量重复检验。',
}
export const paperTitle = 'Offline fixture for extreme precipitation during tropical cyclones'
export const referenceTitle = 'Offline baseline for extreme precipitation during tropical cyclones'
export const citationTitle = 'Offline evaluation of extreme precipitation during tropical cyclones'
export const repoName = 'FixtureLab/cyclone-rain'
const call = 'toolu_offline_peaks'
const missing = { plan: call + '_plan', glob: call + '_glob', inspect: call + '_inspect', review: call + '_review' }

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
export type QuestionEvent = 'crossref' | 'citations' | 'blocked'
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
      if (server && input === 'https://api.semanticscholar.org/graph/v1/paper/DOI:10.1234%2Foffline-precipitation' +
          '?fields=title,externalIds,references.title,references.year,references.externalIds,citations.title,citations.year,citations.externalIds' &&
          init?.method === 'GET' && init.redirect === 'error' && init.credentials === 'omit' && init.body == null &&
          init.referrerPolicy === 'no-referrer' && !new Headers(init.headers).has('authorization') && !new Headers(init.headers).has('cookie')) {
        record('citations')
        return Promise.resolve(Response.json({
          title: paperTitle, externalIds: { DOI: '10.1234/offline-precipitation' },
          references: [{ title: referenceTitle, externalIds: { DOI: '10.1234/offline-reference' } }],
          citations: [{ title: citationTitle, externalIds: { DOI: '10.1234/offline-citation' } }],
        }))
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

function guided(request: MockRequest, prompt: string) {
  const last = request.messages?.at(-1)
  if (last?.role !== 'user' || !request.tools?.some(t => t.name === 'ResearchStudy')) return false
  const blocks = typeof last.content === 'string' ? [last.content] : last.content?.map(b => b.text)
  return blocks?.some(text => {
    if (!text?.includes(prompt)) return false
    const raw = text.slice(text.indexOf('<research-brainstorm-request>')).split(/\n+<system-reminder>/u, 1)[0]!
    const index = readResearchIndex(raw)
    return index && stripResearchGuidance(raw).content.trim() === prompt &&
      index.papers.some(p => p.title === paperTitle) && index.repositories.some(r => r.name === repoName) &&
      index.trail?.seed === '10.1234/offline-precipitation' && index.trail.status === 'ok' &&
      index.papers.some(p => p.direction === 'reference' && p.title === referenceTitle) &&
      index.papers.some(p => p.direction === 'citation' && p.title === citationTitle)
  })
}

// Only the last user message can advance a tool chain. Earlier turns, an
// error, extra parallel results and prose that quotes a result do not count.
function stage(request: MockRequest, blocked: boolean) {
  if (guided(request, blocked ? blockedQuestion : question)) return 'guided'
  const last = request.messages?.at(-1)
  if (last?.role !== 'user' || !Array.isArray(last.content)) return
  const results = last.content.filter(b => b.type === 'tool_result')
  const [result] = results
  if (!result) return
  if (results.length !== 1 || result.is_error) return 'unexpected'
  const content = Array.isArray(result.content) ? result.content.map(block => block?.text).join('\n') : result.content
  if (typeof content !== 'string') return 'unexpected'
  const text = content.split(/\n+<system-reminder>/u, 1)[0]!
  const id = result.tool_use_id
  if (blocked && id === missing.glob && text === 'No files found') return 'empty'
  try {
    const data = JSON.parse(text)
    const expected = Array.isArray(data?.objectives) && data.objectives.length === 1 && data.objectives[0] === objective.id
    if (id === (blocked ? missing.plan : call) && data?.action === 'plan' && data.status === 'planned' && expected) return 'planned'
    if (!blocked) return 'unexpected'
    const search = data?.receipts?.[0]
    if (id === missing.inspect && data?.action === 'inspect' && data.status === 'working' && expected &&
        data.truncated === false && data.nextOffset === null && Array.isArray(data.receipts) && data.receipts.length === 1 &&
        search?.tool === 'Glob' && search.kind === 'discovery' && search.state === 'ok' && search.usable === false &&
        typeof search.id === 'string' && /^[a-f0-9]{24}$/.test(search.id)) return 'inspected'
    const row = data?.assessments?.[0]
    if (id === missing.review && data?.action === 'review' && data.status === 'partial' && data.blocked === 1 &&
        data.readBack === 0 && Array.isArray(data.assessments) && data.assessments.length === 1 &&
        row?.id === objective.id && row.verdict === 'blocked' && Array.isArray(row.links) && !row.links.length) return 'partial'
  } catch { return 'unexpected' }
  return 'unexpected'
}

function invoke(id: string, input: Record<string, unknown>, name = 'ResearchStudy'): MockReply {
  return { kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', name, id, input }] }
}

export function questionReply(request: MockRequest, blocked = false): MockReply {
  const step = stage(request, blocked)
  if (step === 'guided') return invoke(blocked ? missing.plan : call,
    { action: 'plan', purpose: 'analysis', objectives: [objective] })
  if (blocked && step === 'planned' && request.tools?.some(tool => tool.name === 'Glob')) {
    return invoke(missing.glob, { pattern: '*.csv' }, 'Glob')
  }
  if (step === 'empty') return invoke(missing.inspect, { action: 'inspect' })
  if (step === 'inspected') return invoke(missing.review, { action: 'review', assessments: [{
    id: objective.id, verdict: 'blocked', claim: '目前无法判断预报是否低估了峰值。',
    limitation: '当前项目未找到 CSV 文件，缺少可配对的同站点、同一累计时段的观测和预报记录。',
  }] })
  return { kind: 'message', stopReason: 'end_turn', content: [{
    type: 'text', text: step === 'partial' ? blockedAnswer
      : !blocked && step === 'planned' ? '已提出对照检验方案，尚未使用观测数据进行检验。' : '检验方案',
  }] }
}

export function verifyQuestion(requests: MockRequest[], events: string[], blocked = false) {
  const stages = requests.map(request => stage(request, blocked))
  const first = stages.indexOf('guided')
  assert.ok(first !== -1, 'Missing guided question with both offline catalogues')
  const tool = requests[first]?.tools?.find(item => item.name === 'ResearchStudy')
  const description = tool && 'description' in tool ? tool.description : undefined
  assert.ok(typeof description === 'string' && /中文.{0,45}计划/u.test(description) &&
    ['question', 'alternative', 'test'].every(key => description.includes(key)), 'Missing Chinese study guidance at the model')
  assert.deepEqual(stages.filter(Boolean), blocked ? ['guided', 'planned', 'empty', 'inspected', 'partial'] : ['guided', 'planned'],
    'Missing, reordered or duplicate research receipt')
  assert.deepEqual(events, ['crossref', 'crossref', 'citations'],
    'Missing offline paper lookup or unexpected network attempt')
  return { guided: true, chineseGuidance: true, planned: true,
    paperLookups: events.filter(event => event === 'crossref').length,
    citationLookups: events.filter(event => event === 'citations').length, blockedRequests: 0,
    ...(blocked && { globMatches: 0, review: 'partial', blocked: 1 }) }
}
