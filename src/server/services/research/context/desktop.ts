import { conversationService } from '../../conversationService.js'
import { sessionService } from '../../sessionService.js'
import { isSideChatId } from '../../sideChatRegistry.js'
import { canAuthorizeNextUserTurn, isSessionObservedByRemoteClient } from '../../../ws/handler.js'
import { ContextHost } from './host.js'

export const contextHost = new ContextHost({
  async scope(sessionId, live) {
    if (isSideChatId(sessionId)) return
    // The acknowledged process owns the current cwd and profile. Opening the
    // launch projection after each append would scan the transcript again.
    if (live) {
      const file = await sessionService.findSessionFile(sessionId)
      const workDir = conversationService.getSessionWorkDir(sessionId)
      if (!file || !workDir) return
      return JSON.stringify([file.filePath, workDir, file.projectDir])
    }
    const info = await sessionService.getSessionLaunchInfo(sessionId)
    if (!info || info.agentProfile === 'lean' || info.runtimeProviderId === 'antigravity-acp') return
    return JSON.stringify([info.filePath, info.workDir, info.projectDir])
  },
  instance: id => conversationService.getSessionInstanceId(id),
  idle: canAuthorizeNextUserTurn,
  model: id => JSON.stringify(conversationService.getSessionRuntimeSelection(id)) ?? '',
  permit: id => sessionService.shouldPersistSession() && !sessionService.isSessionArchived(id) &&
    !conversationService.isTeamWorkerSession(id) && !conversationService.isAntigravitySession(id) &&
    !isSessionObservedByRemoteClient(id),
  control: (...args) => conversationService.requestControl(...args),
  register(id, claim) {
    if (claim) {
      conversationService.contextTurns ??= new Map()
      conversationService.contextTurns.set(id, { claim, revoke: () => contextHost.detachRuntime(id) })
    } else {
      conversationService.contextTurns?.delete(id)
      if (!conversationService.contextTurns?.size) conversationService.contextTurns = undefined
    }
  },
})
