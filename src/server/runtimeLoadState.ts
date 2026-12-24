/**
 * Lightweight runtime-load flags shared between `src/server/index.ts` and
 * read-only boot routes so idle queries (e.g. sidebar session list, live status,
 * idle memory trim) never pull heavy WebSocket/CLI/Agent modules into memory
 * before the first live session or WebSocket connection actually starts.
 */

let serverStarted = false
let sessionRuntimeLoaded = false
let teamWatcherImported = false
let cronSchedulerImported = false
let conversationServiceImported = false
let wsHandlerImported = false

export function isServerStarted(): boolean {
  return serverStarted
}

export function markServerStarted(): void {
  serverStarted = true
}

export function markServerStopped(): void {
  serverStarted = false
}

export function isSessionRuntimeLoaded(): boolean {
  return sessionRuntimeLoaded
}

export function markSessionRuntimeLoaded(): void {
  sessionRuntimeLoaded = true
}

export function isTeamWatcherImported(): boolean {
  return teamWatcherImported
}

export function markTeamWatcherImported(): void {
  teamWatcherImported = true
}

export function isCronSchedulerImported(): boolean {
  return cronSchedulerImported
}

export function markCronSchedulerImported(): void {
  cronSchedulerImported = true
}

export function isConversationServiceImported(): boolean {
  return conversationServiceImported
}

export function markConversationServiceImported(): void {
  conversationServiceImported = true
}

export function isWsHandlerImported(): boolean {
  return wsHandlerImported
}

export function markWsHandlerImported(): void {
  wsHandlerImported = true
}
