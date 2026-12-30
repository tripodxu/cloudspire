import '@testing-library/jest-dom'
import { createHash, webcrypto } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import { useSettingsStore } from '@/stores/settingsStore'
import { clearResearch, startResearch, useResearchChannel } from './channel'
import { planResearch } from './intent'
import ResearchResponse from './ResearchResponse'
// Load the real worker before the first UI wait starts on a cold test run.
import './run'

vi.mock('@/lib/sessionMarkdown', () => ({ downloadTextFile: vi.fn() }))

const original = window.desktopHost
const folder = 'D:\\private-field-notes'
const file = folder + '\\local.csv'
const rows = 'time,obs,forecast\nprivate-a,8,11\nprivate-b,3,2\nprivate-c,NA,6'
const input = (text: string) => ({ name: 'local.csv', data: btoa(text) })
const read = vi.fn<typeof browserHost.files.readResearchFile>()
const request = '先提出假设，然后执行、复核并交付报告'
const current = () => useResearchChannel.getState().active
const button = () => screen.getByRole('button', { name: 'Export Markdown' })

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected transport')))
  useSettingsStore.setState({ locale: 'en' })
  read.mockReset().mockResolvedValue(input(rows))
  window.desktopHost = {
    ...browserHost, kind: 'electron', isDesktop: true,
    files: {
      ...browserHost.files, readResearchFile: read,
      listResearchData: async () => [file], listResearchPapers: async () => [],
      readResearchTableHeader: async () => 'time,obs,forecast',
    },
  }
})

afterEach(() => {
  cleanup()
  clearResearch('chat')
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  window.desktopHost = original
})

async function ask(text: string, follow = false, enabled = true) {
  const route = planResearch({
    text, enabled, workDir: '/project', reuse: false, pendingTable: follow ? current()?.worker?.folderTables : undefined,
    attachments: follow ? [] : [{ path: folder, isDirectory: true }],
  })
  if (route?.type !== 'local') throw new Error('Expected a private table request')
  if (follow) expect(route).toMatchObject({ localOnly: true, tableFollowUp: true, samples: [file] })
  act(() => { expect(startResearch('chat', { request: route, language: 'en' })).toBe(true) })
  await waitFor(() => expect(current()?.busy).toBe(false))
}

it.each([false, true])('delivers a checked report in the chat and rereads only on export (%s)', async enabled => {
  render(<ResearchResponse sessionId="chat" />)
  await ask(request, false, enabled)
  const hash = createHash('sha256').update(rows).digest('hex')
  expect(screen.getByRole('heading', { name: 'Local comparison report' })).toBeVisible()
  expect(screen.getByText(/Removing one pair can change/)).toBeVisible()
  expect(screen.getByText(/2 of 3 rows.*1 excluded.*1 missing.*0 rejected/)).toBeVisible()
  expect(screen.getByText(/forecast − obs.*Mean difference 1.*MAE 2/)).toBeVisible()
  expect(read).toHaveBeenCalledExactlyOnceWith(file)
  expect(downloadTextFile).not.toHaveBeenCalled()
  fireEvent.click(button())
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledOnce())
  expect(read).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenLastCalledWith(file)
  const [markdown, name] = vi.mocked(downloadTextFile).mock.calls[0]!
  expect(name).toMatch(/\.md$/)
  expect(markdown).toContain(hash)
  expect(markdown).toContain('Use zero as the baseline')
  expect(markdown).toContain('Removing one pair can change')
  expect(markdown).toContain('Removing data row 1')
  expect(markdown).toContain('no independent sample')
  expect(markdown).not.toMatch(/private-|D:\\|8,11|3,2|NA,6/)
  expect(fetch).not.toHaveBeenCalled()
})

it('reports baseline and candidate on the same rows, preserving the exclusions and first reversal on export', async () => {
  const data = 'time,obs,base,new,QC\nprivate-a,1,NA,3,01\nprivate-b,0,5,1,01\nprivate-c,0,1,3,01\nprivate-d,9,8,9,00'
  read.mockResolvedValue(input(data))
  render(<ResearchResponse sessionId="chat" />)
  await ask('只保留 QC 为 01，以 obs 为观测，base 为基线，new 为候选，比较误差并交付报告')
  expect(screen.getByText(/Which forecast has lower mean squared error/)).toBeVisible()
  expect(screen.getByRole('row', { name: /baseline base/i })).toHaveTextContent(/3.*3\.60555/)
  expect(screen.getByRole('row', { name: /candidate new/i })).toHaveTextContent(/2.*2\.23607/)
  expect(screen.getByText(/data row 2/i)).toBeVisible()
  fireEvent.click(button())
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledOnce())
  const markdown = vi.mocked(downloadTextFile).mock.calls[0]![0]
  expect(markdown).toContain(createHash('sha256').update(data).digest('hex'))
  expect(markdown).toContain('2 of 4 rows')
  expect(markdown).toContain('1 missing')
  expect(markdown).toMatch(/1 rejected.*quality/)
  expect(markdown).toContain('Removing data row 2')
  expect(markdown).toContain('does not survive every deletion')
  expect(markdown).toContain('no independent evidence')
  expect(markdown).toContain('01')
  expect(markdown).not.toMatch(/private-|D:\\|0,1,3|0,5,1|9,8,9/)
  expect(fetch).not.toHaveBeenCalled()
})

it('keeps exact decimal ties in the displayed and exported rankings', async () => {
  read.mockResolvedValue(input('obs,candidate,baseline\n.2,.3,.1\n2.5,2.75,2.25'))
  const { container } = render(<ResearchResponse sessionId="chat" />)
  await ask('比较 obs、baseline 和 candidate 的 MAE 和 RMSE 并交付报告')
  expect(container).toHaveTextContent('Both forecasts have the same MAE')
  expect(container).toHaveTextContent('Both forecasts have the same RMSE')
  expect(container).not.toHaveTextContent(/has lower (?:MAE|RMSE) on these rows|Removing data row/i)
  fireEvent.click(button())
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledOnce())
  const markdown = vi.mocked(downloadTextFile).mock.calls[0]![0]
  expect(markdown).toContain('MSE skill 0')
  expect(markdown).toContain('Smaller absolute error 0 · Equal 2 · Larger 0')
  expect(markdown).not.toMatch(/data row|skill -|e-\d+/i)
  expect(fetch).not.toHaveBeenCalled()
})

const opposite = 'obs,candidate,baseline,QC\nNA,5,7,01\n0,0,50,00\n0,0,NA,01\n0,NA,8,01\n10,16,7,01\n10,10,13,01\n10,10,8,01'

it.each([false, true])('keeps the requested MAE direction and deletion counts through follow-up and export (%s)', async enabled => {
  read.mockResolvedValue(input(opposite))
  const { container } = render(<ResearchResponse sessionId="chat" />)
  await ask('Keep only QC = 01, compare MAE of candidate and baseline against obs', false, enabled)
  expect(screen.getByText(/candidate has lower MAE/i)).toBeVisible()
  expect(screen.getByText(/data row 6/i)).toBeVisible()
  expect(container).not.toHaveTextContent(/MSE skill|lower MSE|data row 5/i)
  await ask('Export a Markdown report', true, enabled)
  expect(screen.getByText(/Which forecast has lower MAE/i)).toBeVisible()
  fireEvent.click(button())
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledOnce())
  const markdown = vi.mocked(downloadTextFile).mock.calls[0]![0]
  expect(markdown).toMatch(/candidate has lower MAE/i)
  expect(markdown).toMatch(/1 positive.*1 negative.*1 zero/i)
  expect(markdown).toContain('data row 6')
  expect(markdown).toContain('does not survive every deletion')
  expect(markdown).not.toMatch(/MSE skill|lower MSE|mean squared error|data row 5|10,16,7/)
})

it('separates opposite MAE and RMSE directions, hypotheses and first changed rows in the UI and export', async () => {
  read.mockResolvedValue(input(opposite))
  render(<ResearchResponse sessionId="chat" />)
  await ask('只保留 QC 为 01，比较 obs、baseline 和 candidate 的平均绝对误差和均方根误差并交付报告')
  expect(screen.getByText(/candidate has lower MAE on these rows/i)).toBeVisible()
  expect(screen.getByText(/baseline has lower RMSE on these rows/i)).toBeVisible()
  fireEvent.click(button())
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledOnce())
  const markdown = vi.mocked(downloadTextFile).mock.calls[0]![0]
  expect(markdown).toMatch(/MAE[^\n]*data row 6/i)
  expect(markdown).toMatch(/RMSE[^\n]*data row 5/i)
  expect(markdown).toMatch(/MAE[^\n]*does not survive every deletion/i)
  expect(markdown).toMatch(/RMSE[^\n]*rules out the hypothesis/i)
})

it('reports signed mean differences without declaring a better forecast or a robustness claim', async () => {
  read.mockResolvedValue(input(opposite))
  const { container } = render(<ResearchResponse sessionId="chat" />)
  await ask('只保留 QC 为 01，比较 obs、baseline 和 candidate 的平均差并交付报告')
  expect(container).toHaveTextContent(/baseline −0\.666667|baseline -0\.666667/i)
  fireEvent.click(button())
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledOnce())
  const markdown = vi.mocked(downloadTextFile).mock.calls[0]![0]
  expect(markdown).toMatch(/mean difference.*baseline -0\.666667.*candidate 2/i)
  expect(markdown).not.toMatch(/hypothesis|advantage|MSE skill|lower MSE|lower MAE|smaller absolute error/i)
})

it('can report a previous three-column comparison without adding a threshold or a second sample', async () => {
  read.mockResolvedValue(input('obs,baseline,candidate\n0,0,1\n1,1,1'))
  render(<ResearchResponse sessionId="chat" />)
  await ask('Compare errors of candidate and baseline against obs', false, false)
  expect(screen.getByText(/baseline is perfect.*undefined/i)).toBeVisible()
  await ask('Export a Markdown report', true, false)
  fireEvent.click(button())
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledOnce())
  const markdown = vi.mocked(downloadTextFile).mock.calls[0]![0]
  expect(markdown).toMatch(/baseline is perfect.*undefined/i)
  expect(markdown).not.toMatch(/MSE skill 0|candidate keeps its advantage|mean difference stays/i)
  expect(fetch).not.toHaveBeenCalled()
})

it('keeps a report request tied to the preceding comparison and admits insufficient support', async () => {
  read.mockResolvedValue(input('obs,forecast\n3,5\nNA,2'))
  render(<ResearchResponse sessionId="chat" />)
  await ask('提出并检验假设')
  expect(screen.queryByText('Export Markdown')).toBeNull()
  await ask('请生成研究报告', true)
  expect(button()).toBeVisible()
  expect(screen.getByText(/Only one valid pair/)).toBeVisible()
  expect(screen.queryByText(/stays positive|one pair can change/i)).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
})

it('does not promote a proposal to row access or an ambiguous result to a report', async () => {
  render(<ResearchResponse sessionId="chat" />)
  await ask('提出可检验的假设并交付报告')
  expect(read).not.toHaveBeenCalled()
  expect(screen.queryByText('Export Markdown')).toBeNull()
  read.mockResolvedValue(input('obs,forecast,other\n1,2,4\n3,4,6'))
  await ask(request)
  expect(screen.queryByText('Export Markdown')).toBeNull()
  expect(screen.queryByText('Local comparison report')).toBeNull()
})

it('invalidates the visible report when even the original byte encoding has changed', async () => {
  render(<ResearchResponse sessionId="chat" />)
  await ask(request)
  read.mockResolvedValue(input(rows.replaceAll('\n', '\r\n')))
  fireEvent.click(button())
  expect(await screen.findByRole('alert')).toHaveTextContent(/changed/i)
  expect(current()?.progress?.tables).toBeUndefined()
  expect(current()?.worker).toBeUndefined()
  expect(downloadTextFile).not.toHaveBeenCalled()
})

it('keeps each report bound to its own table when a directory contains multiple ordinary tables', async () => {
  const other = folder + '\\other.csv'
  const second = 'obs,forecast\n2,3\n4,6'
  window.desktopHost!.files.listResearchData = async () => [file, other]
  read.mockImplementation(async path => path === file ? input(rows) : { ...input(second), name: 'other.csv' })
  render(<ResearchResponse sessionId="chat" />)
  await ask(request)
  const buttons = screen.getAllByRole('button', { name: 'Export Markdown' })
  expect(buttons).toHaveLength(2)
  fireEvent.click(buttons[1]!)
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledOnce())
  const markdown = vi.mocked(downloadTextFile).mock.calls[0]![0]
  expect(markdown).toContain(createHash('sha256').update(second).digest('hex'))
  expect(markdown).toContain('other.csv')
  expect(markdown).not.toContain('local.csv')
  expect(read).toHaveBeenLastCalledWith(other)
  expect(fetch).not.toHaveBeenCalled()
})

it('drops a pending export on a selection change without clearing the new turn', async () => {
  render(<ResearchResponse sessionId="chat" />)
  await ask(request)
  let finish!: (value: ReturnType<typeof input>) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  fireEvent.click(button())
  expect(button()).toBeDisabled()
  await ask('提出可检验的假设')
  const inventory = current()?.progress?.folder
  expect(inventory).toBeDefined()
  await act(async () => { finish(input(rows)) })
  expect(current()?.progress?.folder).toBe(inventory)
  expect(downloadTextFile).not.toHaveBeenCalled()
})

it('discards an export in flight if the user switches chats and reopens the original chat', async () => {
  const { rerender } = render(<ResearchResponse sessionId="chat" />)
  await ask(request)
  let finish!: (value: ReturnType<typeof input>) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  fireEvent.click(button())
  act(() => { clearResearch('chat') })
  rerender(<ResearchResponse sessionId="other" />)
  rerender(<ResearchResponse sessionId="chat" />)
  expect(screen.queryByText('Export Markdown')).toBeNull()
  await act(async () => { finish(input(rows)) })
  expect(current()).toBeUndefined()
  expect(downloadTextFile).not.toHaveBeenCalled()
})
