import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { preloadAllLocales, t, translate } from '@/i18n'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { clearResearch, useResearchChannel } from './channel'
import { PAPERS_TAB_ID, GITHUB_TAB_ID, useTabStore } from '@/stores/tabStore'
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

it.each([false, true])('keeps the resource follow-up draft private and pinned to the visible listing (%s)', enabled => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const worker = { hasFolderSelection: true, closed: false, close: async () => {} } as ResearchSession
  const folder = { entries: [], more: false, resources: [{ kind: 'paper' as const, name: 'study.pdf', size: 77, matched: ['wind'] }] }
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled, worker, progress: { stage: 'ready', runs: [], folder },
  } })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/work', generation: '1',
  }))
  expect(result.current.placeholder).toBe(t('research.assistant.nextResources'))
  for (const text of ['请读刚才找到的论文', '读刚刚找到的论文并比较结果', '读取刚才的脚本，判断它如何计算降水']) {
    expect(result.current.protectDraft(text)).toBe(true)
    const request = result.current.plan(text, [])
    expect(request, text).toMatchObject({ type: 'local', resourceFollowUp: true, localOnly: true })
    if (request?.type === 'local') expect(result.current.canStartFresh(request)).toBe(false)
  }
  expect(result.current.plan('请把刚才的论文发送到外部', [])).toMatchObject({ type: 'error' })
})

it('gives a registered slash command precedence over a spaced POSIX folder unless explicitly quoted', () => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/work', generation: '1',
  }))
  const text = '/field measurements/stations'
  const commands = [{ name: 'field' }]
  expect(result.current.plan(text, [], [])).toMatchObject({ folders: [text], folderScope: 'auto' })
  expect(result.current.plan(text, [], commands)).toBeUndefined()
  expect(result.current.plan('"' + text + '"', [], commands)).toMatchObject({ folders: [text] })
})

it.each([true, false])('only leaves a proven public repository for an explicit new public search (%s)', publicRepositoriesOnly => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const worker = { reusable: true, publicRepositoriesOnly, restricted: false, close: async () => {} } as ResearchSession
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: true, worker, progress: { stage: 'ready', runs: [],
      loaded: { readable: 0, titles: [], repositories: ['org/code'], incomplete: false } },
  } })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/project', generation: '1',
  }))
  const next = result.current.plan('另起一个课题，只查公开文献，评估降水偏差', [])
  if (publicRepositoriesOnly) expect(next).toEqual({ type: 'agent' })
  else expect(next).toMatchObject({ type: 'local', reuse: true })
  expect(result.current.plan('继续验证刚才的降水偏差', [])).toMatchObject({ type: 'local', reuse: true })
})

it('preserves the same live research when browsing sources and drops it before another conversation', async () => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const tabs = useTabStore.getState()
  tabs.openTab('chat', 'Project')
  const close = vi.fn(async () => {})
  const worker = { close, reusable: true } as unknown as ResearchSession
  useResearchChannel.setState({ active: { sessionId: 'chat', enabled: true, worker, busy: true } })
  const { result, rerender } = renderHook(({ visible }) => useResearchComposer({
    eligible: true, visible, sessionId: 'chat', workDir: '/project', generation: '1',
  }), { initialProps: { visible: true } })
  try {
    act(() => tabs.openTab(PAPERS_TAB_ID, 'Papers', 'papers'))
    rerender({ visible: false })
    act(() => tabs.openTab(GITHUB_TAB_ID, 'GitHub', 'github'))
    await act(async () => { tabs.setActiveTab('chat') })
    rerender({ visible: true })
    expect(close).not.toHaveBeenCalled()
    expect(result.current.enabled).toBe(true)
    expect(useResearchChannel.getState().active?.worker).toBe(worker)
    act(() => tabs.openTab('other', 'Unrelated'))
    expect(useResearchChannel.getState().active).toBeUndefined()
    expect(close).toHaveBeenCalledOnce()
  } finally {
    act(() => useTabStore.setState({ tabs: [], activeTabId: null }))
  }
})

it('restores just the switch when returning to the same live project tab, never its grants, picks or worker', async () => {
  const tabs = useTabStore.getState()
  tabs.openTab('chat', 'Project')
  const close = vi.fn(async () => {})
  useResearchChannel.setState({ active: { sessionId: 'chat', enabled: true, worker: { close } as unknown as ResearchSession,
    repository: { subscriptionId: 'private', name: 'example/code' } } })
  const { result, rerender, unmount } = renderHook(({ id, dir }) => useResearchComposer({
    eligible: true, visible: true, sessionId: id, workDir: dir, generation: '1',
  }), { initialProps: { id: 'chat', dir: '/project' } })
  try {
    act(() => tabs.openTab('other', 'Unrelated'))
    rerender({ id: 'other', dir: '/second' })
    expect(result.current.enabled).toBe(false)
    expect(close).toHaveBeenCalledOnce()
    act(() => tabs.setActiveTab('chat'))
    rerender({ id: 'chat', dir: '/project' })
    expect(result.current.enabled).toBe(true)
    expect(useResearchChannel.getState().active?.repository).toBeUndefined()
    expect(useResearchChannel.getState().active?.worker).toBeUndefined()
    act(() => tabs.setActiveTab('other'))
    rerender({ id: 'other', dir: '/second' })
    act(() => tabs.setActiveTab('chat'))
    rerender({ id: 'chat', dir: '/different-project' })
    expect(result.current.enabled).toBe(false)
  } finally {
    unmount()
    act(() => useTabStore.setState({ tabs: [], activeTabId: null }))
  }
})

it.each([true, false])('links directly to the agent plan and never describes an incomplete write as saved (confirmed=%s)', confirmed => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: true, index: { id: 'project', nodeIds: ['root', 'plan'] },
    agent: { id: 'current', lifetime: new AbortController(), error: confirmed ? undefined : 'research.tree.unsaved' },
  } })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/project', generation: '1',
  }))
  render(<>{result.current.notice}</>)
  const saved = t('research.workspace.recorded', { count: 2 })
  if (!confirmed) expect(screen.queryByText(saved)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: confirmed ? saved : t('research.tree.unsaved') }))
  expect(useResearchChannel.getState().openPanel).toBe('chat')
  useResearchChannel.setState({ openPanel: undefined })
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

it('routes each displayed hypothesis command back to the current local table only', async () => {
  await preloadAllLocales()
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const file = '/workspace/private/wind.tsv'
  const worker = { folderTables: [file], closed: false, close: async () => {} } as ResearchSession
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: true, worker, progress: { stage: 'ready', runs: [], folder: {
      entries: [{ kind: 'table', name: 'wind.tsv', fields: ['time', 'forecast', 'obs'] }], more: false,
    } },
  } })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/project', generation: '1',
  }))
  for (const locale of ['zh', 'zh-TW', 'en', 'jp', 'kr'] as const) {
    const text = translate(locale, 'research.assistant.proposalCommand')
    expect(result.current.protectDraft(text), locale).toBe(true)
    expect(result.current.plan(text, []), locale).toMatchObject({
      type: 'local', tableFollowUp: true, localOnly: true, samples: [file], papers: [], repositories: [],
    })
  }
})

it.each([false, true])('keeps the joint paper and table follow-up bound to the visible folder (%s)', enabled => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const file = '/workspace/private/wind.tsv'
  const worker = { folderTables: [file], closed: false, close: async () => {} } as ResearchSession
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled, worker, progress: { stage: 'ready', runs: [], folder: {
      entries: [{ kind: 'table', name: 'wind.tsv', fields: ['time', 'forecast', 'obs'] }], more: false, paperNames: ['wind.pdf'],
    } },
  } })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/project', generation: '1',
  }))
  for (const text of ['结合论文和表格，先提出一个可检验的假设', 'Using the papers and tables, propose a testable hypothesis']) {
    expect(result.current.protectDraft(text)).toBe(true)
    expect(result.current.plan(text, []), text).toMatchObject({ type: 'local', inventoryFollowUp: true, samples: [], localOnly: true })
  }
  for (const text of ['检验假设', '结合论文和表格，先提假设再检验', 'Using the papers and tables, test the hypothesis']) {
    expect(result.current.protectDraft(text)).toBe(true)
    expect(result.current.plan(text, []), text).toMatchObject({
      type: 'local', tableFollowUp: true, localOnly: true, samples: [file], papers: [], question: text,
    })
  }
})

it.each([false, true])('requires a single current table for local point arithmetic (innovation %s)', enabled => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/project', generation: '1',
  }))
  const files = ['/project/private/a.csv', '/project/private/b.tsv']
  for (const count of [1, 2]) {
    const selected = files.slice(0, count)
    const worker = { reusable: false, closed: false, folderTables: selected, close: async () => {} } as ResearchSession
    act(() => useResearchChannel.setState({ active: {
      sessionId: 'chat', enabled, worker, progress: { stage: 'ready', runs: [], folder: {
        entries: selected.map(name => ({ kind: 'table', name, fields: ['time', 'u', 'v'] })), more: false,
      } },
    } }))
    for (const text of ['仅本机处理，求 2024-01-01T00:00Z 时 u 和 v 的模长', 'u minus v at 2024-01-01T00:00Z']) {
      expect(result.current.protectDraft(text)).toBe(true)
      expect(result.current.plan(text, [])).toMatchObject(count === 1
        ? { type: 'local', tableFollowUp: true, localOnly: true, samples: selected, question: text.replace(/^仅本机处理，/u, '') }
        : { type: 'error' })
    }
  }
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
  for (const text of ['基于这些资料提出可检验的假设', '提出假设']) {
    expect(result.current.protectDraft(text), text).toBe(true)
    expect(result.current.plan(text, []), text).toMatchObject({
      type: 'local', inventoryFollowUp: true, localOnly: true, samples: [],
    })
  }
  for (const text of ['统计 obs_322 的均值', '求 temp_321 的最大值', '提出并检验假设', '仅在本地，提出假设并复核']) {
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
    for (const text of ['提出并检验假设', '统计均值', 'secretobs 和 secretpred 的相关系数是多少？', 'RMSE of secretobs and secretpred?',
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

it('reserves explicit tree operations for the current session after a switch or a source change', () => {
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const { result } = renderHook(() => useResearchComposer({
    eligible: true, visible: true, sessionId: 'chat', workDir: '/project', generation: '1',
  }))
  const question = '#2: compare the mean of private_obs'
  const worker = { reusable: false, closed: false, close: async () => {} } as ResearchSession
  act(() => useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: true, worker, index: { id: 'project', nodeIds: ['root', 'second'] },
    progress: { stage: 'ready', runs: [] },
  } }))
  expect(result.current.plan(question, [])).toMatchObject({
    type: 'local', tree: true, localOnly: true, atNode: { id: 'project', nodeId: 'second' },
  })
  act(() => useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: true,
    worker: { reusable: false, closed: false, close: async () => {} } as ResearchSession,
    progress: { stage: 'ready', runs: [], folder: {
      entries: [{ kind: 'table', name: 'a.csv', fields: ['private_obs'] }], more: true,
    } },
  } }))
  expect(result.current.plan(question, [])).toEqual({ type: 'error', key: 'research.tree.noNode' })
  expect(result.current.plan('研究树：比较平均值', [])).toMatchObject({
    type: 'local', tree: true, localOnly: true, samples: [],
  })
  expect(result.current.plan('private_obs 的单位是什么？', [])).toMatchObject({ inventoryFollowUp: true })
  act(() => clearResearch('chat'))
  for (const text of ['研究树：本地问题', '研究树 #2：私有备注', question, '＃2']) {
    expect(result.current.protectDraft(text), text).toBe(true)
    expect(result.current.protectDraft('/btw ' + text), text).toBe(true)
    expect(result.current.plan(text, []), text).toMatchObject({ type: 'error' })
  }
  expect(result.current.protectDraft('#2: fix the bug')).toBe(false)
  expect(result.current.plan('研究树状结构如何表示？', [])).toBeUndefined()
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
    for (const draft of ['研究树：私有课题', 'Research tree #2: verify this', '#2: Compare stations', '＃2']) {
      expect(protectDraft(draft), draft).toBe(true)
      expect(protectDraft('/btw ' + draft), draft).toBe(true)
      expect(plan(draft, []), draft).toMatchObject({ type: 'error' })
    }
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
