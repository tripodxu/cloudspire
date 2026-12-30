import { expect, test } from 'bun:test'
import { MAX_EVIDENCE_CHARS } from '../../../../shared/research.js'
import { localTrialFor, resumeInput, runInput } from './contracts.js'

const localTrial = {
  version: 1, method: 'rain-24h', endTime: '2024-06-20T00:00Z', threshold: 25,
}
const material = { title: 'fixture', text: 'end_time,amount_mm', localTrial }
const input = {
  requestId: 'local', question: 'Check a local sample', language: 'zh' as const, strategy: 'batch' as const,
  chosen: { online: false }, materials: [material],
  budget: { calls: 0, tokens: 0, seconds: 30, concurrency: 1 },
}

test('a paper overview needs an explicit selection and cannot be added to a local trial', () => {
  const study = { ...input, materials: [{ title: 'report', text: 'Source.' }], paperOverview: true }
  expect(runInput.safeParse(study).success).toBeFalse()
  expect(runInput.safeParse({ ...input, paperOverview: true }).success).toBeFalse()
  const papers = { revision: 'v', expectedPicks: [{ id: 'p', revision: 'r', sourceId: 's', sourceRevision: 't' }] }
  const withPapers = { ...study, chosen: { online: false, papers }, materials: [] }
  expect(runInput.parse(withPapers)).toEqual(withPapers)
  expect(runInput.safeParse({ ...withPapers, paperOverview: 'yes' }).success).toBeFalse()
})

test('a repository overview requires nonempty selected subscriptions and cannot be added to a trial', () => {
  const study = { ...input, materials: [{ title: 'report', text: 'Source.' }], githubOverview: true }
  const github = { revision: 'r', epoch: 'e', sourceIds: ['selected'] }
  const selected = { ...study, chosen: { online: false, github }, materials: [] }
  expect(runInput.parse(selected)).toEqual(selected)
  expect(runInput.safeParse(study).success).toBeFalse()
  expect(runInput.safeParse({ ...input, githubOverview: true }).success).toBeFalse()
  expect(runInput.safeParse({ ...study, chosen: { online: false, github: { ...github, sourceIds: [] } } }).success).toBeFalse()
  expect(runInput.safeParse({ ...selected, githubOverview: 'yes' }).success).toBeFalse()
  expect(runInput.safeParse({ ...selected, paperOverview: true }).success).toBeFalse()
})

test('a local trial requires one full verifiable material and no model or external sources', () => {
  expect(runInput.safeParse(input).success).toBeTrue()
  const cap = 'x'.repeat(MAX_EVIDENCE_CHARS)
  expect(runInput.safeParse({ ...input, materials: [{ ...material, text: cap }] }).success).toBeTrue()
  for (const patch of [
    { materials: [{ ...material, text: cap + 'x' }] }, { materials: [{ ...material, text: 'x\uD800' }] },
    { materials: [material, { title: 'other', text: 'other' }] },
    { materials: [{ title: 'other', text: 'other' }, material] },
    { chosen: { online: true } },
    { chosen: { online: false, github: { revision: 'r', epoch: 'e', sourceIds: [] } } },
    { chosen: { online: false, papers: { revision: 'r', expectedPicks: [{ id: 'p', revision: 'x', sourceId: 's' }] } } },
    { budget: { ...input.budget, calls: 1 } }, { budget: { ...input.budget, tokens: 1 } },
    { model: { id: 'm', kinds: ['artifact'], allowPrivate: false }, budget: { ...input.budget, calls: 1, tokens: 2000 } },
    { materials: [{ ...material, localTrial: { ...localTrial, command: 'fixture' } }] },
  ]) expect(runInput.safeParse({ ...input, ...patch }).success).toBeFalse()
})

test('restoring a local receipt cannot add network or model permissions', () => {
  const restore = { requestId: 'continue', confirm: true, online: false, restore: input }
  expect(resumeInput.safeParse(restore).success).toBeTrue()
  expect(resumeInput.safeParse({ ...restore, online: true }).success).toBeFalse()
  expect(resumeInput.safeParse({
    ...restore, model: { id: 'm', kinds: ['artifact'], allowPrivate: false },
  }).success).toBeFalse()
})

test('existing materials remain unaffected by local sample constraints', () => {
  const generic = {
    ...input, materials: [{ title: 'review', text: 'p'.repeat(8192) }],
    chosen: { online: true }, model: { id: 'model', kinds: ['artifact'], allowPrivate: false },
    budget: { ...input.budget, calls: 1, tokens: 4000 },
  }
  const result = runInput.safeParse(generic)
  expect(result.success).toBeTrue()
  expect(JSON.stringify(result.data)).not.toContain('localTrial')
})

test('only an explicit exploration can plan from the question alone, never from local-trial rows', () => {
  const question = {
    ...input, materials: [], exploration: { directions: [] },
    model: { id: 'planner', kinds: [], allowPrivate: false }, budget: { ...input.budget, calls: 5, tokens: 80_000 },
  }
  expect(runInput.parse(question)).toEqual(question)
  expect(runInput.parse({ ...question, exploration: { directions: ['  bias ', 'sampling'] } })
    .exploration?.directions).toEqual(['bias', 'sampling'])
  for (const patch of [
    { exploration: undefined }, { exploration: { directions: [' '] } },
    { exploration: { directions: ['x'.repeat(281)] } },
    { exploration: { directions: ['a', 'b', 'c', 'd', 'e'] } },
    { exploration: { directions: ['a', ' a '] } },
    { materials: [{ title: 'paper', text: 'Private material' }] },
    { model: { ...question.model, kinds: ['paper'] } },
    { model: { ...question.model, allowPrivate: true } },
  ]) expect(runInput.safeParse({ ...question, ...patch }).success).toBeFalse()
  expect(runInput.safeParse({ ...input, exploration: question.exploration }).success).toBeFalse()
  const resume = { requestId: 'continue', confirm: true, online: false, model: question.model }
  expect(resumeInput.safeParse(resume).success).toBeFalse()
  expect(resumeInput.safeParse({ ...resume, restore: question }).success).toBeTrue()
  expect(resumeInput.safeParse({ ...resume, restore: input }).success).toBeFalse()
  expect(() => localTrialFor({ ...runInput.parse(question), exploration: { directions: [' '] } })).toThrow()
  expect(() => localTrialFor({ ...runInput.parse(question), exploration: undefined })).toThrow()
  expect(() => localTrialFor({ ...runInput.parse(question), exploration: undefined, model: undefined })).toThrow()
})
