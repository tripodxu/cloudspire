import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getSideChatParentSessionId } from '@/lib/sideChatSessions'
import { useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSideChatStore } from '@/stores/sideChatStore'
import { attachReview, detachReview, Review } from '@/pages/research/github/Review'

vi.mock('@/components/chat/MessageList', () => ({ MessageList: ({ sessionId }: { sessionId: string }) => <span>{sessionId}</span> }))

const info = { sessionId: 'side-github-fixture', workDir: '/isolated', runtimeModelId: 'mock' }
afterEach(() => vi.restoreAllMocks())

it('does not send a keyboard or button submission after the shared review budget is exhausted', () => {
  useSettingsStore.setState({ locale: 'en' })
  const send = vi.spyOn(useChatStore.getState(), 'sendMessage').mockReturnValue(true)
  const meter = { sessionId: info.sessionId, calls: 2, tokens: 4000, context: 1000, denied: false,
    limits: { maxModelCalls: 2, maxModelTokens: 65536, maxContextTokens: 32768 } }
  render(<Review info={info} close={vi.fn()} meter={meter} />)
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: 'Which release?' } })
  fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(send).not.toHaveBeenCalled()
  expect(screen.getByRole('status').textContent).toContain('4000')
})

it('registers a transient side chat without prewarm and sends only an explicit supported question', () => {
  useSettingsStore.setState({ locale: 'en' })
  const chat = useChatStore.getState()
  const connect = vi.spyOn(chat, 'connectToSession').mockImplementation(() => {})
  const send = vi.spyOn(chat, 'sendMessage').mockReturnValue(true)
  const close = vi.fn()
  attachReview(info, 'parent')
  expect(getSideChatParentSessionId(info.sessionId)).toBe('parent')
  expect(connect).toHaveBeenCalledWith(info.sessionId, { prewarm: false, applyRuntimeSelection: false })
  render(<Review info={info} close={close} />)
  expect(screen.getByText(info.sessionId)).toBeTruthy()
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: '/other' } })
  fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
  expect(send).not.toHaveBeenCalled()
  fireEvent.change(box, { target: { value: '/github-intelligence' } })
  fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
  expect(send).toHaveBeenCalledWith(info.sessionId, '/github-intelligence')
  expect(send).toHaveBeenCalledTimes(1)
  fireEvent.change(box, { target: { value: '!ignored' } })
  fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
  expect(send).toHaveBeenCalledTimes(1)
  fireEvent.change(box, { target: { value: '/github-intelligence compare release notes' } })
  fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
  expect(send).toHaveBeenLastCalledWith(info.sessionId, '/github-intelligence compare release notes')
  fireEvent.click(screen.getByRole('button', { name: 'End review' }))
  expect(close).toHaveBeenCalledTimes(1)
  detachReview(info.sessionId)
  expect(useSideChatStore.getState().entries[info.sessionId]).toBeUndefined()
  expect(getSideChatParentSessionId(info.sessionId)).toBeFalsy()
})
