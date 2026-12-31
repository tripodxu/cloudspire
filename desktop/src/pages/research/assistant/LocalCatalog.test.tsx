import '@testing-library/jest-dom'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ensureLocaleLoaded } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { planResearch } from './intent'
import { useResearchChannel } from './channel'
import ResearchResponse from './ResearchResponse'
import { ResearchSession, type Progress } from './run'
import type { ResearchWorkspace } from './workspace'

const route = (text: string, reuse = false, catalog = true) =>
  planResearch({ text, enabled: true, reuse, catalog, workDir: '/project', attachments: [] })

afterEach(() => {
  cleanup()
  useResearchChannel.setState({ active: undefined })
  useSettingsStore.setState({ locale: 'en' })
})

it('routes explicit offline discovery to the local indexes without requiring paths, modules or an old selection', () => {
  for (const question of [
    '仅本机，帮我查干旱相关论文', '仅本机，自行找与降水有关的资源', '仅本机，检索干旱文献排除 GitHub',
    '仅本机，从文献库搜索干旱', '只用本地资料查找风速相关的 GitHub 仓库',
    'Local only, find literature and repositories on cloud feedback',
  ]) {
    expect(route(question), question).toMatchObject({
      type: 'local', localOnly: true, catalogOnly: true, reuse: false, sync: false, confirmFollow: false,
    })
  }
  expect(route('在本机文献库搜索干旱相关的论文', true)).toMatchObject({ catalogOnly: true, reuse: false })
  expect(route('仅本机，在已选论文中检索干旱', true)).toMatchObject({ type: 'local', reuse: true })
  expect(route('仅本机，在已选论文中检索干旱')).toMatchObject({ type: 'error' })
  expect(route('仅本机，查找干旱论文', false, false)?.type).toBe('error')
  expect(route('帮我查干旱相关论文和 GitHub 仓库')).toEqual({ type: 'agent' })
})

it('never substitutes a catalog for a missing path, import, attachment or arbitrary local command', () => {
  for (const question of [
    '仅本机，查找 D:\\case\\bad.exe 的论文', '仅本机，打开并导入干旱论文',
    '仅本机，帮我写一个程序搜索论文', '仅本机，查找指定目录下的论文', '仅本机，检索论文中 rain AND snow',
  ]) expect(route(question)?.type, question).toBe('error')
})

it('renders completed local matches directly and never opens the inference path or GitHub subscription setup', async () => {
  const routeResult = route('仅本机，帮我查干旱相关论文')
  if (routeResult?.type !== 'local') throw Error('Expected an offline inventory')
  const discoverLocal = vi.fn(async () => ({
    papers: { status: 'ok', items: [{ title: 'Offline evidence on drought', id: 'paper-id' }], incomplete: false },
    repositories: { status: 'excluded', items: [], incomplete: false },
  }))
  const connect = vi.fn()
  const worker = new ResearchSession('session', vi.fn(), { discoverLocal, connect } as unknown as ResearchWorkspace)
  const updates: Progress[] = []
  await worker.run(routeResult, 'zh', undefined, update => updates.push(update))
  expect(discoverLocal).toHaveBeenCalledOnce()
  expect(connect).not.toHaveBeenCalled()
  expect(updates.map(r => r.stage)).toEqual(['reading', 'ready'])
  const progress = updates.at(-1)!
  expect(progress.runs).toEqual([])
  expect(worker.reusable).toBe(false)
  await ensureLocaleLoaded('zh')
  useSettingsStore.setState({ locale: 'zh' })
  useResearchChannel.setState({ active: {
    sessionId: 'session', enabled: true, progress, worker, turn: { request: routeResult, language: 'zh' },
  } })
  const { rerender } = render(<ResearchResponse sessionId="session" />)
  expect(screen.getByText('Offline evidence on drought')).toBeVisible()
  expect(screen.getByText('本轮未纳入检索')).toBeVisible()
  rerender(<ResearchResponse sessionId="other" />)
  expect(screen.queryByText('Offline evidence on drought')).toBeNull()
  await worker.close()
})
