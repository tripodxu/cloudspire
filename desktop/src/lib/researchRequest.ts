import { currentResearchRequest, readResearchIndex } from '../../../src/shared/researchRequest'

// The CLI and desktop use one exact research envelope. Keep this module
// as the desktop import path for the composer, history and edit flows.
export { readResearchIndex, stripResearchGuidance, withResearchGuidance } from '../../../src/shared/researchRequest'

// This lifetime belongs only to the visible renderer's workspace. It is not
// an authorization token. The host independently checks both module grants.
let owner: { sessionId: string; signal: AbortSignal } | undefined

export function registerResearchInput(sessionId: string, signal: AbortSignal) {
  if (signal.aborted) return
  owner = { sessionId, signal }
  signal.addEventListener('abort', () => {
    if (owner?.signal === signal) owner = undefined
  }, { once: true })
}

export function discoverOnSend(sessionId: string, content: string) {
  return owner?.sessionId === sessionId && !owner.signal.aborted && currentResearchRequest(content) && !readResearchIndex(content)
}
