import { toolMatchesName, type Tool, type ToolInputJSONSchema, type Tools } from '../Tool.js'
import type { Message } from '../types/message.js'
import type { Draft } from '../tools/ResearchStudyTool/drafts.js'

// Only the API view holds these references. The execution registry, hooks,
// authorizer and transcript receive an ordinary, fully materialized Write.
const views = new WeakMap<Tool, Map<string, Draft>>()
let stageSchema: ToolInputJSONSchema | undefined

export function nativeStudyTool(tools: Tools) {
  const { ResearchStudyTool } = require('../tools/ResearchStudyTool/ResearchStudyTool.js') as
    typeof import('../tools/ResearchStudyTool/ResearchStudyTool.js')
  const selected = tools.filter(tool => toolMatchesName(tool, ResearchStudyTool.name))
  return selected.length === 1 && selected[0] === ResearchStudyTool ? selected[0] : undefined
}

export function withStudyOpening(tools: Tools): Tools {
  const study = nativeStudyTool(tools)
  if (!study) return tools
  const { openingStudyTool } = require('../tools/ResearchStudyTool/ResearchStudyTool.js') as
    typeof import('../tools/ResearchStudyTool/ResearchStudyTool.js')
  return tools.map(tool => tool === study ? openingStudyTool() : tool)
}

export function nativeWriter(tools: Tools) {
  const { FileWriteTool } = require('../tools/FileWriteTool/FileWriteTool.js') as
    typeof import('../tools/FileWriteTool/FileWriteTool.js')
  const selected = tools.filter(tool => toolMatchesName(tool, FileWriteTool.name))
  return selected.length === 1 && selected[0] === FileWriteTool ? selected[0] : undefined
}

// Only called for an active main study. Never layer this onto a projected
// context, restricted retry, subagent or an unrelated chat.
export function withStudyWriter(tools: Tools, messages: Message[]): Tools {
  const study = nativeStudyTool(tools)
  if (!study) return tools
  const writer = nativeWriter(tools)
  if (!writer) return tools
  const { collectStudyReceipts } = require('../tools/ResearchStudyTool/receipts.js') as typeof import('../tools/ResearchStudyTool/receipts.js')
  const { verifiedStudyPlan } = require('../tools/ResearchStudyTool/publications.js') as typeof import('../tools/ResearchStudyTool/publications.js')
  const history = collectStudyReceipts(messages)
  const plan = history.checkpoints.find(verifiedStudyPlan)
  if (!plan || history.truncated || !history.available) return tools

  const { currentDrafts } = require('../tools/ResearchStudyTool/sections.js') as typeof import('../tools/ResearchStudyTool/sections.js')
  const drafts = currentDrafts(history, plan.index)
  if (!stageSchema) {
    const { studyInput } = require('../tools/ResearchStudyTool/study.js') as typeof import('../tools/ResearchStudyTool/study.js')
    const { studyToolSchema } = require('../tools/ResearchStudyTool/ResearchStudyTool.js') as
      typeof import('../tools/ResearchStudyTool/ResearchStudyTool.js')
    stageSchema = studyToolSchema(studyInput)
  }
  const staged: Tool = { ...study, inputJSONSchema: stageSchema,
    async prompt(options) {
      return (await study.prompt(options)) +
        ' For a long requested file, start early. Stage one small complete section per response with action stage, file_path and text. Continue with after using the previous id. For a small revision to a long file, stage a new path using source (the complete native Read id) and edits instead of text. Keep each old_string unique and literal. Finish with Write using only the identical file_path and study_draft. Reserve time to read back, review and report. Never count a draft as delivered or run.'
    },
  }
  if (!drafts.size) return tools.map(tool => tool === study ? staged : tool)

  const { zodToJsonSchema } = require('../utils/zodToJsonSchema.js') as typeof import('../utils/zodToJsonSchema.js')
  const schema = zodToJsonSchema(writer.inputSchema) as ToolInputJSONSchema
  const view: Tool = { ...writer, inputJSONSchema: {
    ...schema, required: ['file_path'], additionalProperties: false,
    properties: { ...schema.properties,
      study_draft: { type: 'string', pattern: '^[a-f0-9]{24}$', description: 'Instead of content, use the latest stage id for this exact path to submit a completed file.' },
    },
  } }
  views.set(view, drafts)
  return tools.map(tool => tool === study ? staged : tool === writer ? view : tool)
}

// Never interpret literal content or accept a mixed/aliased request. An
// unresolved reference goes to the strict canonical schema and fails there.
export function takeStudyDraft(tool: Tool, input: unknown) {
  const drafts = views.get(tool)
  if (!drafts || !input || typeof input !== 'object' || Array.isArray(input) ||
      !Object.hasOwn(input, 'file_path') || !Object.hasOwn(input, 'study_draft') || Object.keys(input).length !== 2) return
  const { file_path, study_draft } = input as Record<string, unknown>
  if (typeof file_path !== 'string' || typeof study_draft !== 'string') return
  const draft = drafts.get(file_path)
  if (!draft || draft.id !== study_draft) return
  drafts.delete(file_path)
  return { file_path, content: draft.content }
}
