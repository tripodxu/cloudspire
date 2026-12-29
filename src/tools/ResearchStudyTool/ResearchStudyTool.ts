import { buildTool, type ToolDef } from '../../Tool.js'
import { flattenActionUnionSchema } from '../ScheduledTaskTool/schema.js'
import { STUDY_TOOL_NAME } from './receipts.js'
import { runStudyAction, studyInput } from './study.js'

const guidance = `Coordinate a scientific investigation in this main turn. No file, network or shell access here. Fill the fields yourself using actual evidence.
1. plan once with falsifiable objectives, an alternative and test each. Use analysis for empirical claims, literature for papers, design for proposals. Set matchFields for physical comparisons.
2. Inspect the original data, papers, methods and code with permitted tools. Compare physical fields with compare before execution. Fix mismatches at source and recheck. Run tests and independent counterchecks with available tools. For small aligned unquoted CSV/TSV, analyze computes common-sample paired errors from a complete original read. Blank/NA/N/A/null/NaN are gaps. MSE skill is 1 minus model MSE divided by baseline MSE.
3. inspect lists receipts newest first. Only match unique verbatim passages from successful reads/execution or computed statistics. A search snippet, WebFetch summary, written file or delegate is not primary evidence. Never infer a paper from a title, DOI, abstract or bibliography. Supply paper metadata for each cited study.
4. review all objectives before delivery. Use basis and a distinct check for supported/refuted, limitation for blocked/inconclusive. Repair failures and rerun before a changed verdict, explaining the change. Separate dependent calls into successive turns. Report uncertainty and provenance. A located quotation is not proof of a claim.`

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
