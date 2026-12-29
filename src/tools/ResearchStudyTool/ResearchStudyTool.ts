import { buildTool, type ToolDef } from '../../Tool.js'
import { flattenActionUnionSchema } from '../ScheduledTaskTool/schema.js'
import { STUDY_TOOL_NAME } from './receipts.js'
import { runStudyAction, studyInput } from './study.js'

const guidance = `Coordinate research in this conversation. Fill fields yourself. Keep time for review and an answer, even with missing evidence.
1. Plan once. Give each distinct hypothesis a stable objective ID, falsifiable test and competing explanation. Group metrics testing the same question. Use analysis for measured results, literature for papers, design for proposals. Set matchFields for physical comparisons.
2. Read the permitted originals. Use inspect for receipt IDs (newest first). Use the 24-character id as source, matching the 12-character sourceHash to the file digest when available. Wait for dependent results. Search snippets, summaries, generated files and delegates are leads only.
3. Execute. For a complete unquoted CSV/TSV call analyze with objective, source, columns (reference, estimate, keys), and comparison for physical data. To share one comparison across objectives, use compare with source and alsoFor before scoring that same table. Resolve metadata conflicts at source. Include time for coarser periods to get both raw and complete calendar statistics. Blank/NA/N/A/null/NaN are missing. Signed differences are estimate minus reference. Rows start at 1 after headers. MSE skill is 1 minus model MSE divided by baseline MSE.
4. Review every original objective. For a calculation, use its returned id and metric path inside statistics. For other evidence use id and exact quote from an original read or execution. Include paper metadata only on links to verified passages. Supported/refuted require a basis and an independent check. Rereading or rescoring one source is not independent. Use inconclusive or blocked with a specific limitation when necessary. Correct and rerun before reversing a decision. Report source locations, uncertainties and reproducible steps without receipt IDs or raw dumps. Never present an incomplete review as proof.`

export const ResearchStudyTool = buildTool({
  name: STUDY_TOOL_NAME,
  searchHint: 'scientific research evidence receipts literature verification hypotheses meteorology comparison validation',
  shouldDefer: true,
  maxResultSizeChars: 20_000,
  inputSchema: studyInput,
  inputJSONSchema: flattenActionUnionSchema(studyInput),
  isReadOnly: () => true,
  isConcurrencySafe: () => false,
  toAutoClassifierInput: input => input.action,
  async description() { return guidance },
  async prompt() { return guidance },
  renderToolUseMessage(input) { return input.action ?? null },
  async call(input, context) {
    return { data: runStudyAction(studyInput.parse(input), context.messages, context.agentId) }
  },
  mapToolResultToToolResultBlockParam(data, toolUseID) {
    return { type: 'tool_result', tool_use_id: toolUseID, content: JSON.stringify(data) }
  },
} satisfies ToolDef<typeof studyInput, Record<string, unknown>>)
