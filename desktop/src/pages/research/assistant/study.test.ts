import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { runInput, type SelectionView } from '../../../../../src/server/services/research/brainstorm/contracts'
import { resolveResearchSelection } from '../../../../../src/shared/research'
import type { ResearchRequest } from './intent'
import { prepareStudy } from './study'

const pick = { id: 'edition', revision: 'record', sourceId: 'pdf', sourceRevision: 'page' }
const selection: SelectionView = {
  version: 1, sessionId: 'chat', revision: 'grant', available: [], recent: [],
  selection: resolveResearchSelection({ version: 1, papers: true, github: true, brainstorm: true }),
  papers: { revision: 'chosen', expectedPicks: [pick] },
  github: { revision: 'repos', epoch: 'now', subscriptions: [
    { id: 'watched', label: 'org/repo', private: false },
    { id: 'unused', label: 'org/other', private: true },
  ] },
  model: { id: 'bound', label: 'Active · selected · localhost' },
}
const papers = { picks: [pick], readable: 1 }
const github = { ids: ['watched'], publicOnly: true }
const target = { provider: 'Active', model: 'selected' }
const materials = [{ title: 'Collected earlier', text: 'An unclassified excerpt from the previous question.' }]

function prepare(question: string, overrides: Partial<ResearchRequest> = {}, view = selection,
  picks = papers, repos = github) {
  const request: ResearchRequest = {
    type: 'local', question, innovate: true, reuse: true, papers: [], repositories: [], folders: [], samples: [],
    materials, confirmFollow: false, localOnly: false, sync: false, ...overrides,
  }
  return runInput.parse(prepareStudy(request, 'zh', view, picks, repos, target, 'Default question'))
}

beforeEach(() => { vi.stubGlobal('crypto', webcrypto) })
afterEach(() => { vi.unstubAllGlobals() })

test.each(['另起一个课题，只查公开文献，评估降水偏差', 'Continue the comparison using papers only.', '继续复核，不要使用代码'])(
  'the accepted study cannot look up or share an excluded repository on reuse (%s)', question => {
    const study = prepare(question)
    expect(study.chosen).toEqual({ online: false, papers: selection.papers })
    expect(study.paperOverview).toBe(true)
    expect(study.githubOverview).toBeUndefined()
    expect(study.materials).toEqual([])
    expect(study.model?.kinds).toEqual(['paper'])
    expect(study.question).toBe(question)
    expect(JSON.stringify(study)).not.toContain('watched')
  },
)

test('GitHub-only reuse carries one public grant, never a PDF, a different subscription or earlier excerpts', () => {
  const study = prepare('只参考 GitHub，比较新版与上版的变化')
  expect(study.chosen).toEqual({ online: false, github: { revision: 'repos', epoch: 'now', sourceIds: ['watched'] } })
  expect(study.githubOverview).toBe(true)
  expect(study.paperOverview).toBeUndefined()
  expect(study.materials).toEqual([])
  expect(study.model?.kinds).toEqual(['github'])
})

test('a request without a matching source cannot fall back to an excluded channel or anonymous material', () => {
  expect(() => prepare('只查论文', {}, selection, { ...papers, readable: 0 })).toThrow('research.assistant.noText')
  expect(() => prepare('Only GitHub', {}, selection, papers, { ...github, ids: [] })).toThrow('research.assistant.noText')
  expect(() => prepare('Skip code and skip papers.')).toThrow('research.assistant.noText')
})

test('a narrowed study still checks the included edition, subscription and model restrictions', () => {
  const missing = { ...selection, papers: undefined }
  expect(() => prepare('Only papers', {}, missing)).toThrow('research.brainstorm.changed')
  expect(() => prepare('Only GitHub', {}, selection, papers, { ...github, publicOnly: false })).toThrow('research.brainstorm.changed')
  const study = prepare('Only GitHub. Compare local changes.', { localOnly: true }, missing)
  expect(study.chosen.github?.sourceIds).toEqual(['watched'])
  expect(study.model).toBeUndefined()
  expect(study.budget).toMatchObject({ calls: 0, tokens: 0 })
})

test('unrestricted reuse, quoted terms and excerpts explicitly supplied in this turn keep their scope', () => {
  for (const question of ['Which assumptions changed?', '解释术语“只查论文”的含义']) {
    const study = prepare(question)
    expect(study.materials).toEqual(materials)
    expect(study.model?.kinds).toEqual(['artifact', 'github', 'paper'])
  }
  const current = prepare('只读论文，并核对我粘贴的引文', { reuse: false })
  expect(current.materials).toEqual(materials)
  expect(current.model?.kinds).toEqual(['artifact', 'paper'])
})
