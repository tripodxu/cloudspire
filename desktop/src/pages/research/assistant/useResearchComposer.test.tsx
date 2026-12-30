import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { t } from '@/i18n'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { clearResearch, useResearchChannel } from './channel'
import type { ResearchSession } from './run'
import { useResearchComposer } from './useResearchComposer'

vi.mock('@/lib/desktopRuntime', async original => ({
  ...await original<typeof import('@/lib/desktopRuntime')>(),
  isDesktopRuntime: () => true,
}))

afterEach(() => {
  cleanup()
  clearResearch('chat')
})

function composer(readable: number, repositories: string[]) {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: false,
    worker: { reusable: true, close: async () => {} } as ResearchSession,
    progress: {
      stage: 'ready', runs: [],
      loaded: { titles: [], readable, repositories, incomplete: false },
    },
  } })
  return renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/project', generation: '1',
  })).result.current
}

it('uses the same composer to suggest another source after an inventory and restores ordinary chat on close', () => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/project', generation: '1',
  }))
  expect(result.current.placeholder).toBeUndefined()
  act(() => useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: false,
    worker: { reusable: false, close: async () => {} } as ResearchSession,
    progress: { stage: 'ready', runs: [], tableHeader: { name: 'data.csv', fields: ['a', 'b'] } },
  } }))
  expect(result.current.placeholder).toBe(t('research.assistant.nextSource'))
  expect(result.current.plan('Explain a front', [])).toBeUndefined()
  act(() => { clearResearch('chat') })
  expect(result.current.placeholder).toBeUndefined()
})

it.each([false, true])('keeps folder inventory questions local and uses only the listed tables for a calculation (%s)', enabled => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/project', generation: '1',
  }))
  const files = ['/project/observations/a.csv', '/project/observations/b.tsv']
  const worker = { reusable: false, closed: false, folderTables: files, close: async () => {} } as ResearchSession
  act(() => useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled, worker, progress: { stage: 'ready', runs: [], folder: {
      entries: [{ kind: 'table', name: 'a.csv', fields: ['obs_322'] },
        { kind: 'table', name: 'b.tsv', fields: ['temp_321'] }], more: false,
    } },
  } }))
  expect(result.current.placeholder).toBe(t('research.assistant.nextSource'))
  expect(result.current.plan('temp_321 的单位是什么？', [])).toMatchObject({
    type: 'local', inventoryFollowUp: true, samples: [], localOnly: true,
  })
  for (const text of ['统计 obs_322 的均值', '求 temp_321 的最大值']) {
    expect(result.current.plan(text, []), text).toMatchObject({
      type: 'local', tableFollowUp: true, samples: files, folders: [], localOnly: true,
    })
    expect(result.current.protectDraft(text)).toBe(true)
  }
  expect(result.current.plan('只看列名，不要计算', [])).not.toMatchObject({ samples: files })
  for (const text of ['如何计算均值？', '什么是平均气温？', '写一段介绍平均气温的文字', 'Explain the meaning of bias']) {
    expect(result.current.plan(text, []), text).toEqual(enabled ? { type: 'agent' } : undefined)
  }
  expect(result.current.plan('如何计算 obs_322 的均值？', [])).toMatchObject({
    type: 'local', inventoryFollowUp: true, samples: [], localOnly: true,
  })
  expect(result.current.plan('请盘点 /project/new.nc 的变量', [])).toMatchObject({ dataset: '/project/new.nc' })
  expect(result.current.plan('Explain a front', [])).toEqual(enabled ? { type: 'agent' } : undefined)
  act(() => clearResearch('chat'))
  expect(result.current.protectDraft('统计 obs_322 的均值')).toBe(false)
})

it.each([false, true])('keeps calculations on incomplete or mixed inventories off the provider (%s)', enabled => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/project', generation: '1',
  }))
  const worker = { reusable: false, closed: false, close: async () => {} } as ResearchSession
  const table = { kind: 'table' as const, name: 'a.csv', fields: ['secretobs', 'secretpred'] }
  for (const more of [false, true]) {
    const entries = more ? ['a', 'b', 'c', 'd'].map(file => ({ ...table, name: file + '.csv' })) : [
      table, { kind: 'dataset' as const, name: 'wind.nc', metadata: {
        format: 'CDF-2' as const, status: 'ok' as const, dimensions: [], variables: [],
        time: { source: 'unknown' as const, reason: 'absent' as const },
      } },
    ]
    act(() => useResearchChannel.setState({ active: {
      sessionId: 'chat', enabled, worker, progress: { stage: 'ready', runs: [], folder: { entries, more } },
    } }))
    for (const text of ['统计均值', 'secretobs 和 secretpred 的相关系数是多少？', 'RMSE of secretobs and secretpred?',
      'QC="01"', '求 secretobs 的最大值']) {
      expect(result.current.protectDraft(text), text).toBe(true)
      expect(result.current.plan(text, []), text).toMatchObject({
        type: 'error', key: more ? 'research.assistant.limit' : 'research.assistant.pathError',
      })
    }
    for (const text of ['这个目录有多少文件？', '哪些文件有 secretobs？', 'How many files?', '解释 secretobs 的中位数']) {
      expect(result.current.protectDraft(text), text).toBe(true)
      expect(result.current.plan(text, []), text).toMatchObject({
        type: 'local', inventoryFollowUp: true, samples: [], localOnly: true,
      })
    }
    expect(result.current.plan('Explain the meaning of bias', [])).toEqual(enabled ? { type: 'agent' } : undefined)
  }
})

it.each([false, true])('keeps explicit inventory follow-ups in the local panel until it closes (innovation %s)', enabled => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/project', generation: '1',
  }))
  const worker = { reusable: false, closed: false, close: async () => {} } as ResearchSession
  for (const inventory of [
    { dataset: { name: 'data.nc', metadata: {
      format: 'CDF-2' as const, status: 'ok' as const, dimensions: [],
      variables: [{ name: 'station_q17', type: 'double' as const, dimensions: [], units: 'K' }],
      time: { source: 'unknown' as const, reason: 'absent' as const },
    } } },
    { tableHeader: { name: 'observations.csv', fields: ['time', 'a', 'station_q17', 'Temp, °C'] } },
  ]) {
    act(() => useResearchChannel.setState({ active: {
      sessionId: 'chat', enabled, worker, progress: { stage: 'ready', runs: [], ...inventory },
    } }))
    for (const text of [
      '刚才这个文件中 station_q17 的单位和时间范围是什么？', 'station_q17 的均值是多少？',
      'Which dimensions does station_q17 have?', 'station_q17', '这份文件中有哪些变量？',
      'Does this dataset cover the full month?', '時間範圍呢？', '有哪些变量？', 'How many dimensions?',
    ]) {
      expect(result.current.plan(text, []), text).toMatchObject({
        type: 'local', inventoryFollowUp: true, innovate: enabled, question: text,
        localOnly: true, reuse: false, sync: false, samples: [], papers: [],
      })
      expect(result.current.protectDraft(text)).toBe(true)
      expect(result.current.protectDraft('/btw ' + text)).toBe(true)
    }
    for (const text of ['Explain a front', 'What time is it?', '时间坐标和时间范围的区别是什么？', '这表示什么意思？',
      'How does a barometer work?', 'What are the units of a barometer?', 'What are the units of station_q170?']) {
      expect(result.current.plan(text, []), text).toEqual(enabled ? { type: 'agent' } : undefined)
      expect(result.current.protectDraft(text), text).toBe(false)
    }
    expect(result.current.plan('/clear', [])).toBeUndefined()
    expect(result.current.plan('写一个脚本解释时间维度', [])?.type).not.toBe('local')
    expect(result.current.plan('请盘点 /project/new.grib2 的变量', [])).toMatchObject({
      type: 'local', dataset: '/project/new.grib2',
    })
    expect(result.current.plan('不要读取刚才的文件，告诉我 station_q17 的单位', [])).toMatchObject({ type: 'error' })
    expect(result.current.plan('Which units for station_q17? https://example.org/verify', [])).toMatchObject({ type: 'error' })
    act(() => { clearResearch('chat') })
    expect(result.current.plan('station_q17 的单位是什么？', [])).toBeUndefined()
    expect(result.current.protectDraft('station_q17 的单位是什么？')).toBe(false)
  }
})

it('protects local questions without paths from draft optimization but leaves ordinary drafts alone', () => {
  const { plan, protectDraft, placeholder } = composer(2, [])
  expect(placeholder).toBe(t('research.assistant.followup'))
  const question = '对比刚才两篇论文的方法'
  expect(plan(question, [])).toMatchObject({ type: 'local', reuse: true, innovate: false })
  expect(protectDraft(question)).toBe(true)
  expect(protectDraft('比较 React 和 Vue')).toBe(false)
  expect(plan('只看列名，不要计算', [])).toMatchObject({ type: 'error' })
  expect(protectDraft('只看列名，不要计算')).toBe(true)
  expect(plan('这个仓库最近有什么更新？', [])).toMatchObject({ type: 'error' })
  expect(protectDraft('这个仓库最近有什么更新？')).toBe(true)
})

it('keeps a repository follow-up offline and cannot use the repository as a paper', () => {
  const { plan, protectDraft } = composer(0, ['org/repo'])
  const question = 'What changed in this repository?'
  expect(plan(question, [])).toMatchObject({ type: 'local', reuse: true, sync: false })
  expect(protectDraft(question)).toBe(true)
  expect(plan('总结刚才这篇论文', [])).toMatchObject({ type: 'error' })
})

it.each([true, false])('never falls back to chat when local research is unavailable (visible=%s)', visible => {
  useServerConnectionStore.setState({ activeMode: visible ? 'remote' : 'local', switching: false })
  try {
    const { plan, protectDraft } = renderHook(() => useResearchComposer({
      eligible: true, visible, sessionId: 'chat', workDir: '/project', generation: '1',
    })).result.current
    const text = '分析 D:\\lab\\private.csv 的字段'
    expect(plan(text, [])).toMatchObject({ type: 'error' })
    expect(protectDraft(text)).toBe(true)
    const table = [{ path: 'D:\\lab\\private.tsv' }]
    expect(plan('只看列名，不要计算', table)).toMatchObject({ type: 'error' })
    expect(protectDraft('只看列名，不要计算', table)).toBe(true)
    const attachments = [{ name: 'private.h5', data: 'fixture' }]
    expect(plan('有哪些变量？', attachments)).toMatchObject({ type: 'error' })
    expect(protectDraft('有哪些变量？', attachments)).toBe(true)
    expect(plan('解释大气环流', [])).toBeUndefined()
    expect(protectDraft('解释大气环流')).toBe(false)
    expect(plan('https://github.com/org/repo', [])).toBeUndefined()
  } finally {
    act(() => useServerConnectionStore.setState({ activeMode: 'local', switching: false }))
  }
})
