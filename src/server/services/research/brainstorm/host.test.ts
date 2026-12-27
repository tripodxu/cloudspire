import { expect, spyOn, test } from 'bun:test'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { resolveResearchSelection, type ResearchUnit } from '../../../../shared/research.js'
import * as permissions from '../../../../utils/permissions/permissionsLoader.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import { answer, questions } from './comparison.fixture.js'
import type { RunInput } from './contracts.js'
import { createBrainstormHost } from './host.js'
import type { BoundModel } from './inference.js'
import type { SourceGrant, SourcePorts } from './sources.js'

const controller = () => new AbortController()
const enable = { requestId: 'enable', module: 'brainstorm', value: true, expectedRevision: 'off' } as const
const project = { projectKey: 'project', scopeId: 'scope', principal: 'local', current: () => true }

test('closing a pending enable prevents a late project lookup from opening or deleting a newer watch', async () => {
  const late = Promise.withResolvers<typeof project>()
  let first = true
  const host = createBrainstormHost({ home: ':memory:', project: async () => {
    if (first) { first = false; return late.promise }
    return project
  } })
  const { signal } = controller()
  const sessionId = 'session'
  try {
    const pending = host.select(sessionId, enable, () => true, signal)
    await host.select(sessionId, { ...enable, value: false }, () => true, signal)
    const { revision } = await host.select(sessionId, { ...enable, requestId: 'next' }, () => true, signal)
    host.watch({ sessionId, revision }, signal)
    late.resolve(project)
    await expect(pending).rejects.toThrow()
    const api = await host.open({ sessionId, revision }, signal)
    host.close()
    await expect(api.get('hidden')).rejects.toThrow()
  } finally { host.close() }
})

async function setup(respond = answer) {
  const sessionId = 'session'
  const consent = controller()
  const watch = controller()
  const { signal } = watch
  const sourceId = 'subscription'
  const grant: SourceGrant & { kind: 'github' } = {
    ...project, kind: 'github', sessionId, signal: consent.signal, revision: 'g', epoch: 'e',
    account: 'viewer', grantId: 'access', subscriptions: [{ sourceId, generation: 1, visibility: 'private' }],
  }
  const sample = questions[0]!
  const unit: ResearchUnit = {
    scopeId: project.scopeId, sourceId, unitId: 'event1', kind: 'github', revision: 'version1',
    text: 'Private delta encoding does not reduce transfer time on archive chunks.',
  }
  const actions = { views: 0, payloads: [] as string[], beforeSend: () => {}, onSend: async () => {} }
  const sources: SourcePorts = {
    grant: () => grant,
    githubHost: {
      async withSource(_, ids, signal, use) {
        actions.views++
        return use({
          scopeId: project.scopeId, sourceIds: ids,
          source: {
            kind: 'github',
            async search() {
              actions.views++
              return { incomplete: false, refs: [createEvidenceRef(unit, 0, unit.text.length)] }
            },
            async readUnit() { actions.views++; return { ...unit } },
          },
        }, signal)
      },
    },
  }
  const model: BoundModel = {
    id: 'demo', label: 'demo',
    async prepare(input) {
      const body = JSON.stringify(input)
      actions.beforeSend()
      return { body, outputLimit: input.maxOutputTokens, async send() {
        actions.payloads.push(body)
        await actions.onSend()
        return { text: respond(sample, input), usage: { inputTokens: 123, outputTokens: 250 } }
      } }
    },
  }
  const host = createBrainstormHost({ home: ':memory:', sources, project: async () => ({
    ...project, model, selection: resolveResearchSelection({ version: 1, github: true }),
  }) })
  const { revision } = await host.select(sessionId, enable, () => true, signal)
  const key = { sessionId, revision }
  const reader = host.watch(key, signal).getReader()
  await reader.read()
  const api = await host.open(key, signal)
  const input: RunInput = {
    requestId: 'joint', question: sample.question, strategy: 'dispute', language: 'en',
    materials: sample.materials, budget: { calls: 3, tokens: 24000, concurrency: 2, seconds: 30 },
    chosen: { github: { revision: 'g', epoch: 'e', sourceIds: [sourceId] }, online: true },
    model: { id: 'demo', kinds: ['github', 'artifact'], allowPrivate: false },
  }
  return { api, actions, input, reader, host, consent, grant, unit }
}

const table = [
  'issue_time,valid_time,unit,obs,baseline,candidate',
  '2024-02-29T12:00Z,2024-02-29T18:00Z,degC,5,7,4',
  '2024-02-29T18:00Z,2024-03-01T00:00Z,degC,0,2,1',
].join('\r\n')
const paired = {
  version: 1, method: 'paired-mae', endTime: '2024-03-01T08:00+08:00',
  threshold: 1, count: 2, stepHours: 6, unit: 'degC',
} as const
const local: RunInput = {
  requestId: 'paired', question: '样本能否达到改善目标？', language: 'zh', strategy: 'batch',
  materials: [{ title: 'private-fixture', text: table, localTrial: paired }],
  chosen: { online: false }, budget: { calls: 0, tokens: 0, concurrency: 1, seconds: 30 },
}

test('local trial covers every row without query matching, model preparation or private borrow', async () => {
  const { host, api, actions } = await setup()
  let prepared = 0
  actions.beforeSend = () => { prepared++ }
  try {
    const view = await host.details('session', host.snapshot('session').revision, controller().signal)
    expect(view.localTrialVersion).toBe(1)
    const { runId } = await api.create(local)
    await migrationMaintenance.drain()
    const completed = await api.get(runId)
    expect(completed).toMatchObject({
      status: 'completed', reasons: [], usage: { modelCalls: 0, networkRequests: 0, modelTokens: 0 },
      coverage: [{ kind: 'artifact', verified: 1, pages: 1, gaps: [] }],
      report: {
        works: [], queries: [], candidates: [], subquestions: [],
        localTrial: { status: 'met', validRows: 2, issues: [], paired: { reduction: 1, leadHours: 6 } },
      },
    })
    // Polling never returns the private sample. Only explicit verification does.
    expect(JSON.stringify(completed)).not.toContain('private-fixture')
    expect(JSON.stringify(completed)).not.toContain('issue_time')
    const ref = completed.report!.evidence[0]!.ref
    expect(ref).toMatchObject({ start: 0, end: table.length })
    expect(await api.verify(runId, ref.digest)).toMatchObject({ quote: table, original: table })
    expect((await api.create(local)).runId).toBe(runId)
    await expect(api.create({
      ...local, materials: [{ ...local.materials[0]!, localTrial: { ...paired, threshold: 2 } }],
    })).rejects.toThrow()
    expect(prepared).toBe(0)
    expect(actions.payloads).toEqual([])
    expect(actions.views).toBe(0)
    host.revoke('session')
    await expect(api.get(runId)).rejects.toThrow()
    await expect(api.verify(runId, ref.digest)).rejects.toThrow()
  } finally { host.close() }
})

test('incomplete local samples and denied rechecks never produce research claims', async () => {
  const { host, api, actions } = await setup()
  const mock = spyOn(permissions, 'loadAllPermissionRulesFromDisk').mockReturnValue([])
  try {
    const { runId } = await api.create({
      ...local, materials: [{ ...local.materials[0]!, text: table.split('\r\n').slice(0, 2).join('\n') }],
    })
    await migrationMaintenance.drain()
    const result = await api.get(runId)
    expect(result.report?.localTrial).toMatchObject({
      status: 'insufficient', expectedRows: 2, validRows: 1, issues: [{ code: 'coverage', count: 1 }],
    })
    expect(result.report?.localTrial?.paired).toBeUndefined()
    expect(result.report?.candidates).toEqual([])
    mock.mockReturnValue([{
      ruleValue: { toolName: 'ResearchBrainstorm', ruleContent: 'verify' },
      ruleBehavior: 'deny', source: 'userSettings',
    }])
    await expect(api.get(runId)).rejects.toThrow()
    expect(actions.payloads).toEqual([])
    expect(actions.views).toBe(0)
  } finally { mock.mockRestore(); host.close() }
})

test('mixing local samples with a bound model or repository fails before any borrow even for direct host calls', async () => {
  const { host, api, input, actions } = await setup()
  try {
    for (const patch of [
      { model: input.model, budget: input.budget },
      { chosen: input.chosen }, { materials: [...input.materials, ...local.materials] },
    ]) await expect(api.create({ ...local, ...patch })).rejects.toThrow()
    await migrationMaintenance.drain()
    expect(actions.views).toBe(0)
    expect(actions.payloads).toEqual([])
  } finally { host.close() }
})

async function sourceRevoked(reader: ReadableStreamDefaultReader<Uint8Array>, runId: string) {
  const { value } = await reader.read()
  expect(JSON.parse(new TextDecoder().decode(value))).toMatchObject({ type: 'source-revoked', runs: [runId] })
}

test('editing or rejecting a candidate discards its trial draft permanently without new model calls', async () => {
  const { host, input, api, actions } = await setup((sample, request) => {
    const reply = answer(sample, request)
    if (request.stage !== 'propose') return reply
    const base = JSON.parse(reply).candidates[0]
    const plan = { ...base.plan, measurement: 'MAE reduction', falsification: 'Gain < 1 degC',
      success: 'MAE reduction >= 1 degC; 2 pairs every 6 h; end 2024-03-01T08:00+08:00' }
    return JSON.stringify({ candidates: ['Compare station forecasts', 'Check the coastal sites'].map(statement =>
      ({ ...base, statement, plan, trialId: 'T1' })) })
  })
  try {
    input.question += '\nLocal trial: MAE reduction >= 1 degC; 2 pairs every 6 h; end 2024-03-01T08:00+08:00'
    const { runId } = await api.create(input)
    await migrationMaintenance.drain()
    const initial = await api.get(runId)
    const [first, second] = initial.report!.candidates
    expect(initial.report!.candidates.map(item => item.trialDraft)).toEqual([paired, paired])
    expect(initial.report!.localTrial).toBeUndefined()
    expect(actions.payloads).toHaveLength(2)
    expect(actions.payloads[1]).not.toContain('trialDraft')
    expect(actions.payloads[1]).not.toContain('trialId')
    const edited = await api.review(runId, {
      requestId: 'edit', candidateId: first!.id, expectedRevision: initial.revision, decision: 'keep', statement: 'New hypothesis',
    })
    expect(edited.report!.candidates[0]).not.toHaveProperty('trialDraft')
    expect(edited.report!.candidates[1]!.trialDraft).toEqual(paired)
    const rejected = await api.review(runId, {
      requestId: 'reject', candidateId: second!.id, expectedRevision: edited.revision, decision: 'reject', statement: second!.statement,
    })
    expect(rejected.report!.candidates[1]).not.toHaveProperty('trialDraft')
    await api.review(runId, {
      requestId: 'undo', candidateId: first!.id, expectedRevision: rejected.revision, decision: 'open', statement: first!.statement,
    })
    const final = await api.get(runId)
    expect(final.report!.candidates.every(item => !item.trialDraft)).toBeTrue()
    expect(actions.payloads).toHaveLength(2)
  } finally { host.close() }
})

test('consent to read privately cannot affect a public review or trigger a private follow-up', async () => {
  const { host, api, input, actions, consent, reader } = await setup()
  try {
    const { runId } = await api.create(input)
    await migrationMaintenance.drain()
    const view = await api.get(runId)
    expect(actions.payloads.length).toBe(2)
    expect(actions.payloads.join('\n')).not.toContain('Private')
    expect(actions.payloads.join('\n')).not.toContain('does not reduce')
    expect(view.usage.networkRequests).toBe(actions.views)
    const item = view.report!.candidates[0]!
    expect(item.disputed).toBeTrue()
    expect(item.links.some(l => l.ref.kind === 'github' && l.relation === 'contradicts')).toBeTrue()
    const before = actions.views
    consent.abort()
    await sourceRevoked(reader, runId)
    expect(host.snapshot('session').selection.brainstorm).toBeTrue()
    await expect(api.get(runId)).rejects.toThrow()
    await expect(api.verify(runId, item.links[0]!.ref.digest)).rejects.toThrow()
    expect(actions.views).toBe(before)
  } finally { host.close() }
})

test('an account, visibility, grant or generation change after displaying the choices stops the very first borrow', async () => {
  for (const field of ['account', 'visibility', 'generation', 'grantId']) {
    const { host, api, input, grant, actions } = await setup()
    try {
      if (field === 'visibility') grant.subscriptions[0]!.visibility = 'public'
      else if (field === 'generation') grant.subscriptions[0]!.generation++
      else if (field === 'grantId') grant.grantId = 'new'
      else grant.account = 'changed'
      await expect(api.create(input)).rejects.toThrow()
      expect(actions.views).toBe(0)
      expect(actions.payloads).toEqual([])
    } finally { host.close() }
  }
})

test('an invalidated revision between preparation and dispatch or a mid-call revocation cannot release a report', async () => {
  for (const when of ['before', 'during']) {
    const { host, api, input, actions, unit, consent, reader } = await setup()
    try {
      input.model!.allowPrivate = true
      if (when === 'before') actions.beforeSend = () => { unit.revision = 'version2' }
      else actions.onSend = async () => { consent.abort() }
      const { runId } = await api.create(input)
      await migrationMaintenance.drain()
      expect(actions.payloads.length).toBe(when === 'before' ? 0 : 1)
      await sourceRevoked(reader, runId)
      await expect(api.get(runId)).rejects.toThrow()
    } finally { host.close() }
  }
})

test('workflow and operation policy are checked before private borrow, including a later check on export', async () => {
  const mock = spyOn(permissions, 'loadAllPermissionRulesFromDisk')
  try {
    for (const action of ['workflow', 'search', 'verify']) {
      mock.mockReturnValue([])
      const { host, api, input, actions } = await setup()
      const deny = () => mock.mockReturnValue([{
        ruleValue: action === 'workflow' ? { toolName: 'Workflow', ruleContent: 'research-brainstorm' }
          : { toolName: 'ResearchBrainstorm', ruleContent: action },
        ruleBehavior: action === 'search' ? 'ask' : 'deny', source: 'userSettings',
      }])
      try {
        if (action !== 'verify') deny()
        const { runId } = await api.create(input)
        await migrationMaintenance.drain()
        if (action === 'verify') {
          deny()
          const prior = actions.views
          await expect(api.get(runId)).rejects.toThrow()
          expect(actions.views).toBe(prior)
        } else {
          expect(actions.views).toBe(0)
          expect(actions.payloads.length).toBe(0)
          expect((await api.get(runId)).reasons).toContain('not-authorized')
        }
      } finally { host.close() }
    }
  } finally { mock.mockRestore() }
})

test('withdrawing an unselected repository cannot revoke a local-only report or its owner', async () => {
  const { host, api, input, consent, actions } = await setup()
  try {
    const { runId } = await api.create({
      ...input, chosen: { online: false }, model: undefined, budget: { ...input.budget, calls: 0, tokens: 0 },
    })
    await migrationMaintenance.drain()
    const before = await api.get(runId)
    expect(before.status).toBe('completed')
    expect(before.report?.evidence.length).toBeGreaterThan(0)
    consent.abort()
    expect(await api.get(runId)).toEqual(before)
    expect(actions.views).toBe(0)
    expect(actions.payloads).toEqual([])
  } finally { host.close() }
})
