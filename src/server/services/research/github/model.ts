import { githubBody } from '../../../api/research/github.js'
import { githubDispatchScope } from './agent.js'
import { estimateSchema } from './budget.js'
import { unavailable } from './domain.js'
import { githubHost } from './host.js'
import type { ModelEstimate } from './types.js'

export { modelEstimate } from '../../../../tools/GitHubIntelligenceTool/dispatch.js'

// For a managed provider the existing proxy calls this at the last send.
// A direct provider's dedicated CLI checks in at the same boundary.
export async function authorizeModel(caller: string, signal: AbortSignal, estimate: ModelEstimate): Promise<void> {
  const turn = githubDispatchScope(caller)
  if (!turn) unavailable()
  const task = AbortSignal.any([signal, turn.signal])
  task.throwIfAborted()
  await githubHost.admit(caller, task, estimate)
  task.throwIfAborted()
  if (githubDispatchScope(caller)?.signal !== turn.signal) unavailable()
}

export async function handleModelAdmission(req: Request, caller: string): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store', 'x-should-retry': 'false' }
  try {
    if (req.method !== 'POST' || new URL(req.url).search) unavailable()
    const estimate = estimateSchema.parse(await githubBody(req))
    await authorizeModel(caller, req.signal, estimate)
    return new Response(null, { status: 204, headers })
  } catch {
    return new Response(null, { status: 403, headers })
  }
}
