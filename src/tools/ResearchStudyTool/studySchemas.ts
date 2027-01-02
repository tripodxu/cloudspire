import { z } from 'zod/v4'
import { columnSpec } from './columns.js'
import { plannedSearch } from './discovery.js'
import { trial } from './experiments.js'
import { measurementSpec } from './measurements.js'
import { note, objective, review, reviewInvocation } from './review.js'
import { section } from './sections.js'
import { timelineInput } from './seriesEvidence.js'
import { evidenceLink, forecastSources, receiptId } from './sources.js'
import { timeAxisSpec } from './timeAxis.js'
import { eventSpec } from './weather.js'

// Registration and provider views need the wire contract, not the analysis,
// replay or reporting engine. One set of schemas validates all three views.
export const criterion = z.strictObject({
  metric: evidenceLink.shape.metric.unwrap().describe('Same outcome path in both results, e.g. change.delta or paired.mae.'),
  op: z.enum(['gt', 'gte', 'lt', 'lte']),
  value: z.number(),
}).describe('Analysis only. Predict before testing. Use the same outcome and cutoff for both cases. Omit for exploration or event skill.')
export const plan = z.strictObject({
  action: z.literal('plan'), purpose: z.enum(['literature', 'analysis', 'design'])
    .describe('literature: check papers or compute from reported figures. analysis: test data or experiment. design: propose a protocol.'),
  deliverable: z.enum(['program', 'document', 'data', 'figure']).optional()
    .describe('Primary file requested by the user. Omit for chat or read-only work.'),
  objectives: z.array(z.strictObject({
    id: objective, question: note, test: note, alternative: note,
    searches: z.array(plannedSearch).min(1).max(4).optional()
      .describe('Literature only, with public search permission. Plan up to 8 distinct queries total. No private terms. Planning does not run them.'),
    criterion: criterion.optional(),
    event: eventSpec.optional().describe('Analysis only. Declare event skill on a shared window, one station or cell per row.'),
    matchFields: z.boolean().optional().describe('True when comparing physical measurements or forecasts'),
  })).min(1).max(8),
})
export const compare = z.strictObject({
  action: z.literal('compare'), objective, comparison: measurementSpec, source: receiptId.optional(),
  alsoFor: z.array(objective).min(1).max(7).optional().describe('Other objectives comparing exactly the same table. Requires its source read ID.'),
})
export const analyze = z.strictObject({
  action: z.literal('analyze'), objective, source: receiptId, columns: columnSpec,
  time: timeAxisSpec.optional(), comparison: measurementSpec.optional(),
  forecastSources: forecastSources.optional(),
})
const opening = [
  plan, z.strictObject({
    action: z.literal('inspect'), offset: z.int().min(0).max(256).optional(), source: receiptId.optional(),
    detail: z.enum(['summary', 'standard', 'full']).optional()
      .describe('Up to 8/32/32 receipts and priority/10/20 leads. Follow nextOffset. source=calculation id reopens one summary by default. Omit offset.'),
  }).refine(input => !input.source || input.offset === undefined, 'Choose a calculation or a list offset.'),
] as const
export const openingStudyInput = z.discriminatedUnion('action', opening)
const steps = [...opening, compare, analyze, timelineInput, trial] as const
export const baseStudyInput = z.discriminatedUnion('action', [...steps, review])
export const studyInput = z.discriminatedUnion('action', [...steps, review, section])
export const studyInvocation = z.discriminatedUnion('action', [...steps, reviewInvocation, section])
