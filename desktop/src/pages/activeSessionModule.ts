// Share the first import across tab restoration, draft edits and React.lazy.
// A speculative load must never create a session or permanently cache a failure.
const load = () => import('./ActiveSession').then(mod => ({ default: mod.ActiveSession }))
let pending: ReturnType<typeof load> | undefined

export function loadActiveSessionModule() {
  return pending ??= load().catch(error => {
    pending = undefined
    throw error
  })
}

export function preloadActiveSession() {
  return loadActiveSessionModule().catch(() => undefined)
}
