import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { sessionsApi } from '@/api/sessions'
import { deferred, label, pick } from '@/components/research/library/catalog.testHelpers'
import type { EvidenceRef, LibraryApi, Selection } from '@/components/research/library/libraryApi'
import { translate } from '@/i18n'
import { useChatStore } from '@/stores/chatStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useTabStore } from '@/stores/tabStore'
import { openPairedChat } from '../library/pairedChat'
import { PaperReview } from './PaperReview'
import type { PaperFigureResult } from './paperFigureEvidence'

vi.mock('../library/pairedChat', () => ({ openPairedChat: vi.fn() }))
vi.mock('@/components/research/library/OriginalView', () => ({
  OriginalView: ({ evidence }: { evidence: EvidenceRef }) => <div role="dialog" aria-label={evidence.digest} />,
}))

const question = 'Please inspect Figure 2 in the selected paper.'
const source = pick('alpha')
const ref: EvidenceRef = {
  version: 1, scopeId: 'scope', sourceId: source.sourceId, revision: source.sourceRevision!, kind: 'paper',
  unitId: 'unit', start: 0, end: 8, digest: 'a'.repeat(64),
}
const span = { ref, page: 3, quote: 'Figure 2' }
const result: PaperFigureResult = {
  incomplete: false, checked: 1, files: 1,
  items: [{ kind: 'figure', number: '2', title: 'Study alpha', evidence: 'caption-only',
    label: span, caption: { ...span, quote: 'Figure 2. Study region' }, mentions: [] }],
}

function setup(localOnly = false, text = question) {
  const state: Selection = {
    version: 1, sessionId: 'active', revision: 'grant', available: ['papers'], picks: [source],
    selection: { version: 1, papers: true, memory: 'standard', github: false, insights: false, brainstorm: true },
  }
  useSessionStore.setState({ sessions: [{
    id: 'active', workDir: '/project', workDirExists: true, title: 'Test', createdAt: '2026-01-01',
    modifiedAt: '2026-01-01', messageCount: 1, projectPath: '/project',
  }] })
  useTabStore.setState({ activeTabId: 'active' })
  vi.spyOn(useSessionStore.getState(), 'hydrateHistoricalSessions').mockReturnValue([])
  vi.mocked(openPairedChat).mockImplementation(async next => { useTabStore.setState({ activeTabId: next.chatId }) })
  const create = vi.spyOn(sessionsApi, 'create').mockResolvedValue({ sessionId: 'new' })
  const grant = new AbortController()
  const api = {
    signal: grant.signal, state: vi.fn().mockResolvedValue(state), chat: vi.fn().mockResolvedValue({ ...state, chatId: 'new', paperScope: 'reviewed-session' }),
    post: vi.fn().mockResolvedValue([{ sourceId: source.sourceId, title: 'Study alpha', file: 'methods.pdf' }]),
    get: vi.fn(), update: vi.fn(), remove: vi.fn(), choose: vi.fn(), locate: vi.fn(), file: vi.fn(),
  } satisfies LibraryApi
  const verifyOriginals = vi.fn().mockResolvedValue(undefined)
  const subscribe = vi.fn((_callback: () => void) => () => {})
  const reader = { ...state, api, verifyOriginals, subscribe }
  render(<PaperReview result={result} question={text} reader={reader} localOnly={localOnly} />)
  return { api, verifyOriginals, create, grant, subscribe, state }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  useChatStore.setState({ sessions: {} })
  useTabStore.setState({ activeTabId: null, tabs: [] })
  useSessionStore.setState({ sessions: [] })
})
const discuss = () => screen.queryByRole('button', { name: translate('en', 'research.assistant.paperDiscuss') })
async function review() {
  fireEvent.click(discuss()!)
  return screen.findByRole('dialog', { name: label('chat') })
}

it('opens the anchored original without offering a model to a local-only request and withdraws immediately', async () => {
  const { api, create, subscribe } = setup(true)
  expect(discuss()).toBeNull()
  fireEvent.click(screen.getByText('Figure 2'))
  expect(await screen.findByRole('dialog', { name: ref.digest })).toBeInTheDocument()
  expect(api.post).toHaveBeenCalledWith('review', { expectedPicks: [source] })
  expect(api.chat).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  act(() => subscribe.mock.calls[0]![0]())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('Figure 2')).toBeNull()
})

it('rechecks the file and only prefills the question after confirming the reviewed selection', async () => {
  const { create, api, verifyOriginals } = setup()
  const dialog = await review()
  expect(dialog).toHaveTextContent('methods.pdf')
  expect(create).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('button', { name: translate('en', 'common.cancel') }))
  expect(api.chat).not.toHaveBeenCalled()
  fireEvent.click(within(await review()).getByRole('button', { name: label('newChat') }))
  await waitFor(() => expect(useChatStore.getState().sessions.new?.composerPrefill?.text).toBe(question))
  expect(useChatStore.getState().sessions.new?.messages).toEqual([])
  expect(create).toHaveBeenCalledOnce()
  expect(verifyOriginals).toHaveBeenCalledTimes(3)
  expect(api.chat).toHaveBeenCalledWith('new', [source])
  expect(openPairedChat).toHaveBeenCalledOnce()
})

it('does not send or prefill an old review after replacement between reading and confirmation', async () => {
  const { create, api, state } = setup()
  const dialog = await review()
  api.state.mockResolvedValue({ ...state, picks: [pick('replacement')] })
  fireEvent.click(within(dialog).getByRole('button', { name: label('newChat') }))
  expect(await screen.findByRole('alert')).toHaveTextContent(label('changed'))
  expect(create).not.toHaveBeenCalled()
  expect(openPairedChat).not.toHaveBeenCalled()
  expect(useChatStore.getState().sessions.new).toBeUndefined()
})

it('withdraws the review when the local original disappears before confirmation', async () => {
  const { verifyOriginals, api, create } = setup()
  const dialog = await review()
  verifyOriginals.mockRejectedValueOnce(new Error('file disappeared'))
  fireEvent.click(within(dialog).getByRole('button', { name: label('newChat') }))
  expect(await screen.findByRole('alert')).toHaveTextContent(label('changed'))
  expect(screen.queryByText('Figure 2')).toBeNull()
  expect(create).not.toHaveBeenCalled()
  expect(api.chat).not.toHaveBeenCalled()
})

it.each([
  'Check the bias in Figure 2 and compare lab/restricted/bias.md',
  'Check Figure 2 using measurements\\station.txt',
  'Check Figure 2 with field／sites／site.txt',
])('a question containing a local path does not become a draft in the paired chat: %s', async text => {
  setup(false, text)
  const dialog = await review()
  expect(dialog).not.toHaveTextContent(translate('en', 'research.assistant.paperDraft'))
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: label('newChat') })) })
  expect(openPairedChat).toHaveBeenCalledOnce()
  expect(useChatStore.getState().sessions.new?.composerPrefill).toBeUndefined()
})

it('uses the language of a Chinese question for the review and consent within an English UI', async () => {
  const { api } = setup(false, '请确认论文图 2 的图注。')
  fireEvent.click(await screen.findByRole('button', { name: '让模型核对选集' }))
  const dialog = await screen.findByRole('dialog', { name: translate('zh', 'research.library.chat') })
  expect(dialog).toHaveTextContent(translate('zh', 'research.assistant.paperDraft'))
  fireEvent.click(within(dialog).getByRole('button', { name: translate('zh', 'common.cancel') }))
  expect(api.chat).not.toHaveBeenCalled()
})

it('drops a delayed selection review on revocation', async () => {
  const { api, grant } = setup()
  const later = deferred<unknown[]>()
  api.post.mockReturnValue(later.promise)
  fireEvent.click(discuss()!)
  await waitFor(() => expect(api.post).toHaveBeenCalledOnce())
  await act(async () => {
    grant.abort()
    later.resolve([{ sourceId: source.sourceId, title: 'Old title' }])
    await later.promise
  })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(discuss()).toBeNull()
  expect(screen.queryByText('Old title')).toBeNull()
})
