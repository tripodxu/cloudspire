import { buildTool, type ToolDef } from '../../Tool.js'
import { flattenActionUnionSchema } from '../ScheduledTaskTool/schema.js'
import { STUDY_TOOL_NAME } from './receipts.js'
import { runStudyAction, studyInput } from './study.js'

const guidance = `Use this read-only tool to coordinate a scientific investigation. Keep steps concise, budget time for review and a final answer, and fill fields yourself.
1. Use plan once before testing. Give stable objective IDs, a falsifiable test and a competing explanation. Choose analysis for measured results, literature for papers, design for proposals. Set matchFields when comparing physical fields.
2. Use permitted tools to read original data, code and papers. Compare physical metadata with compare. Correct mismatches at source and check again. Use inspect to map results to receipt IDs (newest first, sourceHash is a short digest). Wait for dependencies before calling a dependent tool.
3. Execute the tests. For complete small unquoted CSV/TSV use analyze with source read ID, columns and unique keys. Specify time for a coarser study scale. It computes paired statistics on original rows AND complete calendar groups. Blank/NA/N/A/null/NaN are missing. Bias and signed extremes are estimate minus reference. Row 1 is the first data row. MSE skill is 1 minus model MSE divided by baseline MSE.
4. Review every objective. Use a calculation ID and metric path from statistics, or an exact quote from a successful read or executed output. Include paper metadata with cited passages. A snippet, generated summary, saved file or delegate is not primary evidence. Supported/refuted need basis and a distinct check. For blocked/inconclusive give a limitation. Correct and rerun before reversing a decision. Never upgrade a partial review to proof. Report verified source locations, uncertainties and reproducible steps without printing opaque IDs or transcribing the dataset.`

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
