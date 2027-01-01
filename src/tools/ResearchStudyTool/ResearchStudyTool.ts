import { buildTool, type Tool, type ToolDef } from '../../Tool.js'
import { nativeWriter } from '../../query/studyWriter.js'
import { flattenActionUnionSchema } from '../ScheduledTaskTool/schema.js'
import { programTrialSteps } from './experiments.js'
import { resultCheck } from './fileStep.js'
import { STUDY_TOOL_NAME } from './receipts.js'
import { baseStudyInput, openingStudyInput, runStudyAction, studyInvocation } from './study.js'

const planning = `Coordinate research in this conversation. Fill fields yourself. Reserve time to review and answer, even if evidence is missing.
Use the user's requested language or the language of their question for every prose field, including question, alternative, test, hypothesis, counterexample, claim and limitation. 中文提问时，除非另有语言要求，用中文撰写计划、假设、检验方法、反例和复核意见。 Keep original titles, exact quotes, identifiers, code, units, keys and enums unchanged.
1. Plan once after a brief inventory. Group metrics and counterexamples testing the same prediction under one objective. Each objective needs id, question, alternative and test. Use a stable id and a falsifiable prediction. Choose literature for evidence in papers (including quantitative findings reported there), analysis for tests you will execute on data, design for protocols. Set matchFields when testing agreement or skill between physical measurements. A descriptive calculation on raw values alone does not test agreement. Set deliverable only for an explicitly requested file. Reserve write, readback, review and answer turns. A plan grants no file permissions.
For an explicit numerical prediction predeclare objectives[].criterion with the computed outcome path, operator and justified cutoff. Do not invent a cutoff for exploration. Cite the same metric on two independent cases. Preserve contrary results and use inconclusive for mixed evidence.
For event skill, predeclare a physical threshold, operator and CSI or ETS in objectives[].event. Specify the validTime column, baseline, unique site keys and matched forecast window. Hold the validation sample out of tuning. Test changes on the same cases before replication.`

const guidance = `${planning}
2. Read permitted originals. Start at offset 0, follow each next separately with the same reader until null and use the last complete read id. Inspect recent IDs with detail=summary, older ones via nextOffset, more leads via full. Use read id (24 chars) for analysis. sourceHash (12) only matches files. Reopen a calculation with inspect and source=calculation id. Use detail=full for omitted fields. Reopening adds no independent evidence. Wait for dependencies. Snippets, summaries, generated files and delegates are leads only. WebSearch each authorized public query in the plan. Check screening, originals, citations, alternatives and null results. Report gaps. Empty searches cannot exclude counterevidence.
3. For complete unquoted CSV/TSV use analyze with objective, source, columns (reference, estimate, keys) and comparison for physical data. Share one comparison only via compare with source and alsoFor for the same table. Resolve metadata conflicts. Include time for complete calendar statistics in addition to raw scores. Blank/NA/N/A/null/NaN are missing. Use optional quality on columns or series only with a documented row flag and exact allowed codes. Count qualityRejected separately before checking missing values. Differences are estimate minus reference. Row numbers start at 1 after headers. MSE skill is 1 minus model MSE divided by baseline MSE.
Use source clocks for forecasts. For decision_time or forecast_cutoff require valid_time and each forecast's <column>_init_time and <column>_available_at, including the baseline. For intervals verify <column>_window_start. Separate different decision horizons. Without evidence of availability treat scores as retrospective.
For three separate original tables use source=observation ID, forecastSources={estimate,baseline} read IDs and columns.reference/estimate/baseline in the respective files. Require shared station ID or grid cell keys, unit and valid_time on every file, window_start for intervals, and init_time, available_at, decision_time on both forecasts. Check joined row positions before reporting. Never align by row order.
For grid forecasts compare one valid window at a time. With documented positive grid cell areas, use columns.cellArea, a baseline, spatial keys and a common valid_time. Compare byArea.mseSkill with equal-cell mseSkill, report coverage and any change of ranking. Do not infer area from row counts.
For one observed variable over time use series. For a mixed table select one object, level, forecast run and member with series.where [{column, equals}] copied literally from the source. Never select on the outcome. Check selection counts and original row numbers. Overlapping observation windows on the same record are not independent. Distinguish the row label, sampling interval and observation window. For timestamps without offsets supply the documented fixed zone and zoneProof. For window start or end also give durationMinutes and windowProof. Quote the original field definitions. If unknown, describe label values only. For a quantitative change use series.change with exact from and to ISO instants including offsets. Check endpoint status, elapsedMinutes and interior gaps. Never substitute another row or treat category codes as magnitudes. Do not infer event onset from the first match.
To verify individual readings use series.at with up to 12 distinct instants per value column. Check the original data row and status before writing conclusions. For a point use its calculation id and observation {column, utc, value} instead of metric or quote. Different fields of one table are not independent evidence. To recheck a derived value, use original inputs and an explicit convention. For arithmetic on one row, supply series.value, one series.at instant and series.combine {column, operation}. Use this even when the two values describe different locations. Check units and time support separately. For difference or ratio, value is first. For magnitude or direction use east then north and specify directionTo or directionFrom. Cite combined.value only if computed. A diagnostic receipt allows an inconclusive finding with a limitation, never a physical score.
${programTrialSteps}
Name one change and its parent for repairs, sensitivity and replication. After edits read again and rerun. For independent checks use separate original inputs. To reproduce an analyze metric, first run analyze. Have the program compute one JSON object with sourceHash (first 12 SHA-256 hex digits of input UTF-8 text), metric and value. Pass the calculation id and metric as reproduce. Verify the implementation. A match on the same input is not independent evidence.
Before citing script results or writing a report, check each number. ${resultCheck}
For a named program result, include definition {label, code} when one exact output label occurs in its defining code. Quote the corresponding output line. Use the returned line numbers to cite both. A located label cannot validate the method.
4. Review every objective in one short call. If given repair.id, set resume to it and send only the flagged replacements. Copy any applicable diagnostic link verbatim into basis or check for an inconclusive finding with a limitation. Never use a file hash as an id. For other calculations cite the result id, metric path inside statistics and, if known, exact value. Follow via on each reviewed link. A value copied from a report is not a recomputation. For a paper use the original read id, a short unique verbatim body quote and paper {title, doi} from that header. For a preprint use its exact printed arXiv identifier and version. Use {title, author, year} if no article identifier is verified. Copy the exact title. Use plain text for claim, change and limitation. Paraphrase hypotheses without quotation marks. Keep references on evidence links. Other evidence needs id and exact quote. For literature synthesis use papers instead of basis/check (up to 8 per claim and 32 total). Include id, exact quote, paper, relation and a shared cohort for reused samples. Use scopeQuote for a separate definition in the same paper. Bind each number to what was counted, over which samples and interval, and how it was summarized. A located quotation alone cannot confirm your interpretation. Preserve contrary and incomparable findings. Definite verdicts require corroboration from distinct evidence groups. One source can document what it reports, not independently confirm it: use inconclusive with basis and limitation. Use blocked with limitation for missing tests. Correct and rerun before reversing a decision.
5. Distinguish sampling intervals, durations, gaps defining events and total observation windows. Report measured facts, inferences, limits and reproducible steps with source locations. Never invent citations, expose receipt IDs or call an incomplete review proof.`

export const ResearchStudyTool = buildTool({
  name: STUDY_TOOL_NAME,
  searchHint: 'scientific research evidence receipts literature review find papers citations synthesis verification hypotheses meteorology experiment reproduction forecast comparison validation CSI ETS',
  shouldDefer: true,
  maxResultSizeChars: 20_000,
  inputSchema: studyInvocation,
  // The main query advertises staging only when the built-in writer is available.
  inputJSONSchema: flattenActionUnionSchema(baseStudyInput),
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
    inputJSONSchema: flattenActionUnionSchema(openingStudyInput),
    async description() { return openingHint },
    async prompt() { return openingHint },
  }
}
