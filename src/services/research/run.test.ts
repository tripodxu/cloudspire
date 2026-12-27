import { describe, expect, test } from 'bun:test'
import type { ResearchUnit } from '../../shared/research.js'
import { createEvidenceRef } from './evidence.js'
import { createResearchRun, type ResearchRunOptions } from './run.js'

const unit: ResearchUnit = {
  scopeId: 'project-a', kind: 'session', sourceId: 'thread', revision: 'r1',
  unitId: 'message.2', text: '先核实数据来源',
}
const ref = createEvidenceRef(unit, 0, unit.text.length)
const options: ResearchRunOptions = {
  scopeId: unit.scopeId,
  signal: new AbortController().signal,
  limits: { maxModelCalls: 3, maxModelTokens: 100, maxContextTokens: 12 },
  selection: { version: 1, memory: 'billion-context', insights: true, brainstorm: true },
}

describe('research run boundaries', () => {
  test('ordinary mode and other opt-ins have zero memory reads, injection and model calls', async () => {
    let reads = 0
    const sources = { session: { readUnit: async () => {
      reads++
      return unit
    } } }
    for (const selection of [
      undefined, { version: 1, memory: 'standard' },
      { version: 1, insights: true, papers: true, github: true, brainstorm: true },
    ]) {
      const run = createResearchRun({ ...options, selection, sources })
      expect(run.enabled('memory')).toBe(false)
      expect(run.consumeContext('memory', 1)).toBe(false)
      expect(run.reserveModel('memory', 1)).toBeNull()
      expect(await run.resolve('memory', ref)).toEqual({ status: 'unavailable' })
      expect(await run.resolve('brainstorm', ref)).toEqual({ status: 'unavailable' })
      expect(run.usage()).toEqual({ modelCalls: 0, modelTokens: 0, reservedTokens: 0, contextTokens: 0 })
    }
    expect(reads).toBe(0)
  })

  test('both source and caller need access, observation never spends tokens', async () => {
    const paper = { ...unit, kind: 'paper' as const }
    const paperRef = createEvidenceRef(paper, 0, 2)
    const run = createResearchRun({
      ...options,
      selection: { version: 1, papers: true, insights: true, brainstorm: true, github: true },
      sources: { paper: { readUnit: async key => key.unitId === paper.unitId ? paper : null } },
    })
    expect((await run.resolve('papers', paperRef)).status).toBe('verified')
    expect((await run.resolve('brainstorm', paperRef)).status).toBe('verified')
    expect((await run.resolve('insights', paperRef)).status).toBe('verified')
    expect((await run.resolve('github', paperRef)).status).toBe('unavailable')
    expect(run.consumeContext('insights', 1)).toBe(false)
    expect(run.reserveModel('insights', 1)).toBeNull()
    expect((await createResearchRun(options).resolve('memory', ref)).status).toBe('unavailable')
  })

  test('a research consumer can search two selected collections and verify each result separately', async () => {
    const sources: ResearchRunOptions['sources'] = {}
    for (const kind of ['paper', 'github'] as const) {
      const item = { ...unit, kind, sourceId: kind + '-1' }
      sources[kind] = {
        search: async query => ({
          refs: query.query === '数据' ? [createEvidenceRef(item, 3, 5)] : [],
          incomplete: kind === 'github',
        }),
        readUnit: async () => item,
      }
    }
    const run = createResearchRun({
      ...options, sources,
      selection: { version: 1, papers: true, github: true, brainstorm: true },
    })
    for (const kind of ['paper', 'github'] as const) {
      const result = await run.search('brainstorm', kind, {
        query: ' 数据 ', sourceIds: [kind + '-1'], limit: 1,
      })
      if (result.status !== 'ok') throw new Error(result.status)
      expect(result.page.incomplete).toBe(kind === 'github')
      expect(result.page.refs).toHaveLength(1)
      const hit = result.page.refs[0]!
      expect(await run.resolve('brainstorm', hit)).toEqual({ status: 'verified', ref: hit, quote: '数据' })
    }
    expect(run.enabled('memory')).toBe(false)
    expect(run.usage().modelCalls).toBe(0)
  })

  test('search rejects invalid scopes, mismatched pages, oversized results and late responses', async () => {
    const query = { query: '数据', sourceIds: [unit.sourceId], limit: 1 }
    let calls = 0
    let refs = [ref]
    const controller = new AbortController()
    const run = createResearchRun({
      ...options, signal: controller.signal,
      sources: { session: {
        readUnit: async () => unit,
        search: async input => {
          calls++
          if (input.cursor) throw new Error('expired')
          return { refs, incomplete: false }
        },
      } },
    })
    for (const invalid of [{ sourceIds: [] }, { query: '  ' }, { limit: 21 }]) {
      expect(await run.search('memory', 'session', { ...query, ...invalid }))
        .toEqual({ status: 'unavailable' })
    }
    expect(await run.search('github', 'session', query)).toEqual({ status: 'unavailable' })
    expect(calls).toBe(0)
    for (const page of [
      [{ ...ref, scopeId: 'another' }], [{ ...ref, sourceId: 'unselected' }],
      [{ ...ref, kind: 'github' as const }], [ref, ref],
    ]) {
      refs = page
      expect(await run.search('memory', 'session', query)).toEqual({ status: 'unavailable' })
    }
    expect(await run.search('memory', 'session', { ...query, cursor: 'old' }))
      .toEqual({ status: 'unavailable' })
    refs = []
    expect(await run.search('memory', 'session', query))
      .toEqual({ status: 'ok', page: { refs: [], incomplete: false } })
    const pending = run.search('memory', 'session', query)
    controller.abort()
    expect(await pending).toEqual({ status: 'cancelled' })
    expect(await run.search('memory', 'session', query)).toEqual({ status: 'cancelled' })
  })

  test('revocation discards a late read, blocks new work and still accounts for in-flight usage', async () => {
    const controller = new AbortController()
    let reads = 0
    const run = createResearchRun({
      ...options, signal: controller.signal,
      sources: { session: { readUnit: async () => {
        reads++
        return unit
      } } },
    })
    const ticket = run.reserveModel('brainstorm', 10)
    const pending = run.resolve('memory', ref)
    controller.abort()
    expect(await pending).toEqual({ status: 'cancelled' })
    expect(await run.resolve('memory', ref)).toEqual({ status: 'cancelled' })
    expect(reads).toBe(1)
    expect(run.enabled('memory')).toBe(false)
    expect(run.consumeContext('memory', 1)).toBe(false)
    expect(run.reserveModel('brainstorm', 1)).toBeNull()
    ticket!.settle(6)
    expect(run.usage().modelTokens).toBe(6)
  })

  test('absent and zero budgets forbid dispatch even for an explicitly chosen feature', () => {
    for (const limits of [undefined, {}, { maxModelCalls: 1 }, { maxModelTokens: 1 }]) {
      const run = createResearchRun({ ...options, limits })
      expect(run.reserveModel('brainstorm', 1)).toBeNull()
      expect(run.consumeContext('memory', 1)).toBe(false)
    }
    expect(() => createResearchRun({ ...options, limits: { maxModelTokens: -1 } })).toThrow()
  })

  test('concurrent stages pre-charge the same budget, then reconcile each mock response once', async () => {
    const run = createResearchRun(options)
    const attempts: number[] = []
    async function mockRequest(bound: number, actual: number) {
      const ticket = run.reserveModel('brainstorm', bound)
      if (!ticket) return
      attempts.push(bound)
      const usage = await Promise.resolve(actual)
      ticket.settle(usage)
      ticket.settle(1)
    }
    const pending = [mockRequest(80, 20), mockRequest(21, 10), mockRequest(20, 12)]
    expect(run.usage().reservedTokens).toBe(100)
    expect(run.reserveModel('memory', 1)).toBeNull()
    await Promise.all(pending)
    expect(attempts).toEqual([80, 20])
    expect(run.usage()).toEqual({ modelCalls: 2, modelTokens: 32, reservedTokens: 0, contextTokens: 0 })
    run.reserveModel('memory', 68)!.settle(1)
    expect(run.reserveModel('brainstorm', 1)).toBeNull()
    expect(run.consumeContext('memory', 11)).toBe(true)
    expect(run.consumeContext('brainstorm', 2)).toBe(false)
    expect(run.consumeContext('brainstorm', 1)).toBe(true)
    expect(run.usage().contextTokens).toBe(12)
  })

  test('uncertain usage costs the full reservation and overages block new attempts', () => {
    const run = createResearchRun(options)
    for (const invalid of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(run.reserveModel('memory', invalid)).toBeNull()
      expect(run.consumeContext('memory', invalid)).toBe(false)
    }
    run.reserveModel('brainstorm', 60)!.settle()
    expect(run.reserveModel('memory', 41)).toBeNull()
    run.reserveModel('brainstorm', 40)!.settle(45)
    expect(run.usage().modelTokens).toBe(105)
    expect(run.reserveModel('memory', 1)).toBeNull()
  })
})
