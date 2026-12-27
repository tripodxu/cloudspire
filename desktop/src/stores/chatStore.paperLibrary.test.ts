import { afterEach, expect, test, vi } from 'vitest'
import { sessionsApi } from '../api/sessions'
import { createDefaultSessionState, useChatStore } from './chatStore'

afterEach(() => {
  useChatStore.setState({ sessions: {} })
  vi.restoreAllMocks()
})

const library = { name: 'paper-library', description: 'Check evidence' }
const ordinary = { name: 'paper-library-tools', description: 'Independent command' }
const project = { ...library, description: 'Local skill', source: 'project' as const, kind: 'skill' as const }
const revoked = { type: 'system_notification' as const, subtype: 'paper_library_revoked' }

test('paper revocation discards delayed command discovery without another GET or a change to other sessions', async () => {
  const get = vi.spyOn(sessionsApi, 'getSlashCommands').mockResolvedValue({ commands: [library, ordinary] })
  const peer = { ...createDefaultSessionState(), slashCommands: [library] }
  useChatStore.setState({ sessions: {
    selected: { ...createDefaultSessionState(), slashCommands: [ordinary] },
    peer,
  } })
  const send = useChatStore.getState().handleServerMessage
  send('selected', { type: 'system_notification', subtype: 'slash_commands', data: [library] })
  expect(get).toHaveBeenCalledTimes(1)
  expect(useChatStore.getState().sessions.selected?.slashCommands).toContainEqual(library)
  send('selected', revoked)
  await Promise.resolve()
  expect(get).toHaveBeenCalledTimes(1)
  expect(useChatStore.getState().sessions.selected?.slashCommands).toEqual([ordinary])
  expect(useChatStore.getState().sessions.peer).toBe(peer)
})

test('the dedicated event leaves a user-defined skill with the same name intact', () => {
  const get = vi.spyOn(sessionsApi, 'getSlashCommands').mockResolvedValue({ commands: [] })
  useChatStore.setState({ sessions: { selected: {
    ...createDefaultSessionState(), slashCommands: [project, ordinary],
  } } })
  useChatStore.getState().handleServerMessage('selected', revoked)
  expect(get).not.toHaveBeenCalled()
  expect(useChatStore.getState().sessions.selected?.slashCommands).toEqual([project, ordinary])
})
