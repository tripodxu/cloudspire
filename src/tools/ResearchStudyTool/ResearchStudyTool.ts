import { buildTool, type Tool, type ToolDef } from '../../Tool.js'
import { nativeWriter } from '../../query/studyWriter.js'
import { flattenActionUnionSchema } from '../ScheduledTaskTool/schema.js'
import { programTrialSteps } from './experiments.js'
import { resultCheck } from './fileStep.js'
import { STUDY_TOOL_NAME } from './receipts.js'
import { baseStudyInput, openingStudyInput, studyInvocation } from './studySchemas.js'

const planning = `Fill fields yourself. Reserve review and answer turns, plus write and readback for requested files. A plan grants no permission.
Use the requested language or the user's language for question, alternative, test, hypothesis, counterexample, claim and limitation. 中文提问默认用中文。 Preserve original titles, exact quotes, identifiers, code, units, keys and enums.
After brief inventory plan once. Group checks of each falsifiable prediction under a stable objective id. Use literature for claims, methods or arithmetic checked against published text alone. Use analysis to test data or run code. Each plan needs 1..8 objectives with a question, alternative and test of at least two characters each. Set matchFields for physical agreement or skill, not raw summaries. Justify any predeclared criterion and test on two independent cases. For event skill predeclare threshold and CSI or ETS, baseline and unique keys. Hold validation out of tuning. Compare on the same cases before replication.`

const guidance = `${planning}
Shared field instructions apply to both comparison sides and all review links.
Read authorized originals from offset 0. Follow next separately with the same reader until null. Wait for dependencies. Analyze the last complete read id (24 chars), never sourceHash (12). Inspect by nextOffset or source=calculation id, detail=full for omissions. Reopening adds no evidence. Search each authorized public query with WebSearch. Check originals, citations, screening and counterevidence even after empty searches. Snippets, summaries, delegates and generated files are leads only.
Analyze complete unquoted CSV/TSV. Resolve metadata conflicts. For physical data supply comparison or use compare for the same source. Use time for complete calendar statistics. Count qualityRejected before missing (blank/NA/N/A/null/NaN). Rows start at 1 after headers. Errors are estimate minus reference. Skill = 1 − model MSE / baseline MSE.
For decision_time or forecast_cutoff verify valid_time and each forecast's <column>_init_time, <column>_available_at and interval <column>_window_start, including baseline. Separate horizons. Treat unverified availability as retrospective.
For three separate original tables use source=observation ID, forecastSources={estimate,baseline} read IDs and columns.reference/estimate/baseline in the respective files. Require shared station ID or grid cell keys, unit and valid_time on every file, window_start for intervals, and init_time, available_at, decision_time on both forecasts. Check joined row positions before reporting. Never align by row order.
For grids compare byArea.mseSkill with equal-cell mseSkill, report coverage and rank changes. Never infer area from row counts.
Use series for one variable. On mixed tables isolate one series with where, never select on outcomes. Check counts and original rows. Distinguish labels, cadence and observation windows. Quote definitions in zoneProof/windowProof when needed. Otherwise report labels only. Check change endpoints, elapsedMinutes and gaps. Never substitute rows, treat codes as magnitudes or infer onset from first match. Use series.at for points. For same-row arithmetic recheck original inputs, units, time support and convention using one instant and series.combine, even across locations. Cite combined.value only if computed.
${programTrialSteps}
After edits read again and rerun. For reproduce use an earlier analyze id and metric. sourceHash is the first 12 SHA-256 hex digits of the input UTF-8. Check the method. Agreement on one input is not independent.
${resultCheck}
Cite a named output line with definition {label,code} and both returned lines. This only locates text.
Review all objectives together. With repair.id resume only flagged replacements. Write plain claims, changes and limitations. Keep citations on links and paraphrase hypotheses.
Calculation links use result id and metric path within statistics, never quote. For series.at use observation {column,utc,value} instead of metric. Follow via. For diagnostics copy the link exactly, use inconclusive and limitation, never a physical score.
For text or run output quote a unique verbatim passage of 6..640 characters. For papers use the original read id, body quote and exact paper header identifiers. For synthesis use papers (8 per claim, 32 total), relation and shared cohort for reused samples. Bind each number to the population, period and statistic. A quote cannot verify interpretation.
Definite verdicts require independent groups. For a single source report only what it shows, use inconclusive with basis and limitation. Columns or overlapping windows of one record are not replication. Preserve contrary and incomparable results. Mixed evidence is inconclusive. Missing tests are blocked with limitation. Correct and rerun before reversing a decision.
Separate facts, inferences and gaps. Give reproducible steps and source locations. Never invent citations, expose receipt IDs or treat partial review as proof.`

// Each view is a fresh provider schema. Keep all constraints and the first
// copy of every field instruction, including those shared by left/right,
// basis/check, and different actions. The executable Zod schemas stay intact.
export function studyToolSchema(input: Parameters<typeof flattenActionUnionSchema>[0]) {
  const schema = flattenActionUnionSchema(input)
  const seen = new Set<string>()
  function visit(node: unknown) {
    if (!node || typeof node !== 'object') return
    const field = node as Record<string, unknown>
    if (typeof field.description === 'string') {
      if (seen.has(field.description)) delete field.description
      else seen.add(field.description)
    }
    for (const child of Object.values(field)) visit(child)
  }
  visit(schema)
  return schema
}

export const ResearchStudyTool = buildTool({
  name: STUDY_TOOL_NAME,
  searchHint: 'scientific research evidence receipts literature review find papers citations synthesis verification hypotheses meteorology experiment reproduction forecast comparison validation CSI ETS',
  shouldDefer: true,
  maxResultSizeChars: 20_000,
  inputSchema: studyInvocation,
  // The main query advertises staging only when the built-in writer is available.
  inputJSONSchema: studyToolSchema(baseStudyInput),
  isReadOnly: () => true,
  isConcurrencySafe: () => false,
  toAutoClassifierInput: input => input.action,
  async description() { return guidance },
  async prompt() { return guidance },
  renderToolUseMessage(input) { return input.action ?? null },
  async call(input, context) {
    if (input.action === 'stage' && !nativeWriter(context.options.tools)) {
      return { data: { action: input.action, status: 'unavailable', saved: false, next: 'Use the currently available delivery tools.' } }
    }
    const { runStudyAction } = require('./study.js') as typeof import('./study.js')
    return { data: runStudyAction(studyInvocation.parse(input), context.messages, context.agentId) }
  },
  mapToolResultToToolResultBlockParam(data, toolUseID) {
    return { type: 'tool_result', tool_use_id: toolUseID, content: JSON.stringify(data) }
  },
} satisfies ToolDef<typeof studyInvocation, Record<string, unknown>>)

// Before a plan, every other action would only ask the model to plan first.
// Execution and discovery use the registered tool throughout.
const openingHint = planning + ' Use inspect to list receipts. Plan only authorized public searches. A successful plan exposes the analysis and review actions. ' + programTrialSteps
let openingView: Tool | undefined
export function openingStudyTool() {
  return openingView ??= {
    ...ResearchStudyTool,
    inputJSONSchema: studyToolSchema(openingStudyInput),
    async description() { return openingHint },
    async prompt() { return openingHint },
  }
}
