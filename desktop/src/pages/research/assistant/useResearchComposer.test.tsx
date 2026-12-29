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
