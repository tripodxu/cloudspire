import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { withResearchGuidance } from '@/lib/researchRequest'
import { ensureLocaleLoaded } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import type { UIMessage } from '@/types/chat'
import { useResearchChannel } from './channel'
import { ResearchPlan } from './ResearchPlan'
import { planResearch, type ResearchRequest } from './intent'

const question = '夜间温差的趋势有多稳定？'
const user: UIMessage = {
  type: 'user_text', id: 'u', content: question, timestamp: 1, modelContent: withResearchGuidance(question),
}
const goal = { id: 't', question: '是否存在稳定趋势？', alternative: '观测站点迁移', test: '按同一批站点重算趋势' }
const plan: UIMessage = {
  type: 'tool_use', id: 'p', toolName: 'ResearchStudy', toolUseId: 'test', timestamp: 2,
  input: { action: 'plan', objectives: [goal] },
}
const result: UIMessage = {
  type: 'tool_result', id: 'r', toolUseId: 'test', timestamp: 3, isError: false,
  content: JSON.stringify({ action: 'plan', status: 'planned', objectives: ['t'], raw: 'not displayed' }),
}

beforeEach(() => useSettingsStore.setState({ locale: 'zh' }))
afterEach(() => {
  cleanup()
  useResearchChannel.setState({ active: undefined })
})

it('uses the language of the question for tentative steps and the source panel without changing the desktop setting', async () => {
  await ensureLocaleLoaded('zh')
  useSettingsStore.setState({ locale: 'en' })
  render(<ResearchPlan messages={[{ ...user, awaitingReplay: true }]} sessionId="chat" running />)
  expect(screen.getByRole('region', { name: '研究计划' })).toHaveTextContent('盘点资料')
  expect(screen.getByRole('button', { name: /候选资料/ })).toHaveTextContent('检索中')
  expect(useSettingsStore.getState().locale).toBe('en')
})

it('shows a tentative path first, replaces it with accepted goals and never labels an interrupted tool as confirmed', () => {
  const { rerender } = render(<ResearchPlan messages={[user]} sessionId="chat" running />)
  const region = screen.getByRole('region', { name: '研究计划' })
  expect(within(region).getByText('正在制定计划')).toBeVisible()
  expect(region.textContent).not.toContain('完成')
  rerender(<ResearchPlan messages={[user, plan, { ...result, isError: true }]} sessionId="chat" running={false} />)
  expect(region).toHaveTextContent('未收到有效计划')
  expect(region).not.toHaveTextContent(goal.question)
  rerender(<ResearchPlan messages={[user, plan, result]} sessionId="chat" running={false} />)
  expect(region).toHaveTextContent(goal.question)
  expect(region).toHaveTextContent(goal.alternative)
  expect(region).toHaveTextContent(goal.test)
  expect(region).not.toHaveTextContent('not displayed')
  const toggle = within(region).getByRole('button', { name: '研究计划' })
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByText(goal.test)).not.toBeInTheDocument()
  rerender(<ResearchPlan messages={[user, plan, result, { ...user, id: 'other' }]} sessionId="chat" running />)
  expect(screen.getByText('正在制定计划')).toBeVisible()
  expect(screen.queryByText(goal.question)).not.toBeInTheDocument()
  rerender(<ResearchPlan messages={[user, plan, result, { ...user, id: 'ordinary', modelContent: '' }]} sessionId="chat" running />)
  expect(screen.queryByRole('region')).not.toBeInTheDocument()
})

it('distinguishes folder discovery, reading previous matches and reading in one turn', async () => {
  await ensureLocaleLoaded('zh')
  useSettingsStore.setState({ locale: 'en' })
  function request(text: string) {
    const route = planResearch({ text, enabled: true, workDir: '/tmp', attachments: [], reuse: false })
    if (route?.type !== 'local') throw new Error('Expected a local folder request')
    return route
  }
  const show = (request: ResearchRequest) => act(() => {
    useResearchChannel.setState({ active: { sessionId: 'chat', enabled: true, busy: true,
      turn: { language: 'zh', request }, progress: { stage: 'reading', runs: [] } } })
  })
  const listing = request('请查找 "/private/field notes" 中与降水相关的论文和脚本，只列清单。')
  show(listing)
  render(<ResearchPlan sessionId="chat" messages={[]} running={false} />)
  const steps = () => within(screen.getByRole('list', { name: '拟进行' }))
    .getAllByRole('listitem').map(item => item.textContent)
  expect(steps()).toEqual(['在指定目录中筛选资料', '列出可用资料与限制'])
  show({ ...listing, question: '再读刚才找到的脚本', folders: [], folderScope: undefined, resourceFollowUp: true })
  expect(steps()).toEqual(['从上次清单中筛选资料', '核对文件版本，定位原文'])
  show({ ...listing, question: '只看刚才找到的论文', folders: [], folderScope: undefined, inventoryFollowUp: true })
  expect(steps()).toEqual(['从上次清单中筛选资料', '列出可用资料与限制'])
  show(request('请查找并阅读 "/private/field notes" 中与降水相关的论文。'))
  expect(steps()).toEqual(['在指定目录中筛选资料', '核对文件版本，定位原文'])
  expect(screen.getByRole('region')).not.toHaveTextContent('/private')
  expect(screen.getByRole('region')).not.toHaveTextContent('竞争假设')
})

it('gives a local turn priority over older chat history without copying a private path or showing another session', () => {
  useResearchChannel.setState({ active: { sessionId: 'chat', enabled: true, busy: true,
    turn: { language: 'zh', request: { type: 'local', question: '比较站点', localOnly: true,
      folders: ['/private/experiment'], papers: [], samples: [], repositories: [], materials: [], innovate: true,
      sync: false, confirmFollow: false, reuse: false } }, progress: { stage: 'reading', runs: [] },
  } })
  const { rerender } = render(<ResearchPlan sessionId="chat" messages={[user, plan, result]} running={false} />)
  const region = screen.getByRole('region')
  expect(region).toHaveTextContent('仅本机')
  expect(region).not.toHaveTextContent(goal.test)
  expect(region).not.toHaveTextContent('/private')
  rerender(<ResearchPlan sessionId="different" messages={[]} running={false} />)
  expect(screen.queryByRole('region')).not.toBeInTheDocument()
  act(() => useResearchChannel.setState({ active: undefined }))
})
