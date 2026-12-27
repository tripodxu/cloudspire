import type { WorkflowDefinition } from '../types.js'

// Deliberately outside global discovery. Only a confirmed local run installs these capabilities.
// The VM sees dispatch keys and counts, never material, private titles or user-provided script text.
export const BRAINSTORM_SCRIPT = `export const meta = {
  name: 'research-brainstorm',
  description: 'Compare selected evidence and design falsifiable tests.',
  phases: [
    { title: 'search' }, { title: 'compare' }, { title: 'propose' },
    { title: 'challenge' }, { title: 'dispute' }, { title: 'report' },
  ],
}
phase('search')
const read = await parallel(args.kinds.map(kind => () => workflow('search', kind)))
if (read.some(row => !row)) throw Error('Search interrupted')
phase('compare')
await workflow('compare')
for (const stage of ['propose', 'challenge', 'dispute']) {
  if (stage === 'dispute' && args.strategy !== 'dispute') break
  const plan = await workflow('admit', stage)
  if (!plan) break
  phase(stage)
  if (plan.replayed) continue
  let outcome = await agent(plan.key, { label: stage, phase: stage })
  if (outcome.retry && await workflow('retry', stage)) {
    outcome = await agent(plan.key, { label: stage, phase: stage })
  }
  if (!outcome.ok) break
}
phase('report')
return await workflow('finish')
`

export const brainstormDefinition: Readonly<WorkflowDefinition> = Object.freeze({
  name: 'research-brainstorm', source: 'built-in',
  description: 'Compare selected evidence and design falsifiable tests.',
  script: BRAINSTORM_SCRIPT,
})

export function trustedBrainstorm(definition: WorkflowDefinition) {
  return definition.source === 'built-in' && !definition.filePath &&
    definition.name === brainstormDefinition.name && definition.script === BRAINSTORM_SCRIPT
}
