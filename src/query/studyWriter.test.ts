import { expect, test } from 'bun:test'
import { resolve } from 'node:path'
import type { Message } from '../types/message.js'
import { getEmptyToolPermissionContext, type Tool, type Tools } from '../Tool.js'
import { FileWriteTool } from '../tools/FileWriteTool/FileWriteTool.js'
import { ResearchStudyTool } from '../tools/ResearchStudyTool/ResearchStudyTool.js'
import { baseStudyInput, openingStudyInput, runStudyAction, studyInput } from '../tools/ResearchStudyTool/study.js'
import { flattenActionUnionSchema } from '../tools/ScheduledTaskTool/schema.js'
import { normalizeContentFromAPI } from '../utils/messages.js'
import { withStudyOpening, withStudyWriter } from './studyWriter.js'

const path = resolve('study-notes.txt')
const tools = [ResearchStudyTool, FileWriteTool] as Tools
const plan = { action: 'plan', purpose: 'design', objectives: [
  { id: 'one', question: 'Does the test transfer?', test: 'Use another station', alternative: 'Depends on location' },
] }

function fixture() {
  const rows = [{ type: 'user', uuid: 'human', message: { content: 'Prepare a protocol' } }] as unknown as Message[]
  const run = (input: object) => {
    const id = String(rows.length)
    const result = runStudyAction(studyInput.parse(input), rows)
    rows.push({ type: 'assistant', uuid: id + '_request',
      message: { content: [{ type: 'tool_use', name: 'ResearchStudy', id, input }] } } as unknown as Message)
    rows.push({ type: 'user', uuid: id + '_result', sourceToolAssistantUUID: id + '_request', toolUseResult: result,
      message: { content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify(result) }] } } as unknown as Message)
    return result
  }
  run(plan)
  const one = run({ action: 'stage', file_path: path, text: 'line one  \r\n' })
  const two = run({ action: 'stage', file_path: path, after: one.id, text: '第二行\n' })
  return { rows, one: one.id, two: two.id }
}

function normalized(view: Tools, input: object) {
  const [block] = normalizeContentFromAPI([{ type: 'tool_use', name: 'Write', id: 'finish', input }], view)
  if (block?.type !== 'tool_use') throw Error('Lost Write request')
  return block.input
}

test('the opening schema keeps every planning field and does not poison later API schemas', async () => {
  const { toolToAPISchema } = await import('../utils/api.js')
  const wire = (view: Tools) => toolToAPISchema(view[0]!, {
    tools: view, agents: [], getToolPermissionContext: async () => getEmptyToolPermissionContext(),
  })
  const entry = withStudyOpening(tools)
  expect(entry[1]).toBe(FileWriteTool)
  expect(entry[0]?.call).toBe(ResearchStudyTool.call)
  const fields = entry[0]!.inputJSONSchema!.properties!
  const original = ResearchStudyTool.inputJSONSchema!.properties!
  expect(Object.keys(fields).sort()).toEqual(['action', 'deliverable', 'detail', 'objectives', 'offset', 'purpose', 'source'])
  for (const key of Object.keys(fields).filter(key => key !== 'action')) expect(fields[key]).toEqual(original[key])
  const first = await wire(entry)
  const full = await wire(tools)
  const staged = await wire(withStudyWriter(tools, fixture().rows))
  expect(first).toMatchObject({ input_schema: { properties: { action: { enum: ['plan', 'inspect'] } } } })
  expect(full).toHaveProperty('input_schema.properties.assessments')
  expect(staged).toHaveProperty('input_schema.properties.edits')
  expect(await wire(withStudyOpening(tools))).toEqual(first)
  expect(await wire(tools)).toEqual(full)
  // Measure the provider object, including its UTF-8 prompt. Preserve every
  // schema constraint and distinct field instruction in each API view.
  function contract(input: unknown) {
    const descriptions = new Set<string>()
    const structure = JSON.stringify(input, (key, value) => {
      if (key !== 'description' || typeof value !== 'string') return value
      descriptions.add(value)
      return undefined
    })
    return { structure: JSON.parse(structure), descriptions }
  }
  for (const [sent, schema, cap] of [
    [first, openingStudyInput, 5_200], [full, baseStudyInput, 27_500], [staged, studyInput, 29_000],
  ] as const) {
    if (!('input_schema' in sent)) throw new Error('Expected a research tool declaration')
    expect(contract(sent.input_schema)).toEqual(contract(flattenActionUnionSchema(schema)))
    // Check the actual request too: compact prose relies on these limits.
    const note = { type: 'string', minLength: 2, maxLength: 600 }
    expect(sent.input_schema).toMatchObject({ properties: { objectives: {
      minItems: 1, maxItems: 8, items: {
        required: expect.arrayContaining(['id', 'question', 'alternative', 'test']),
        properties: { question: note, alternative: note, test: note },
      },
    } } })
    expect(Buffer.byteLength(JSON.stringify(sent))).toBeLessThan(cap)
  }
})

test('an absent, replaced or ambiguous study tool is never injected or narrowed', () => {
  const alias = { ...FileWriteTool, name: 'external', aliases: ['ResearchStudy'] } as Tool
  for (const choice of [[FileWriteTool], [{ ...ResearchStudyTool }], [...tools, alias]] as Tools[]) {
    expect(withStudyOpening(choice)).toBe(choice)
  }
})

test('the visible Write request, validation, permission classifier and execution all see the exact assembled bytes', () => {
  const { rows, one, two } = fixture()
  const view = withStudyWriter(tools, rows)
  expect(view[0]?.inputJSONSchema?.properties).toHaveProperty('after')
  expect(view[1]?.inputJSONSchema?.properties).toHaveProperty('study_draft')
  expect(tools[0]?.inputJSONSchema?.properties).not.toHaveProperty('after')
  expect(tools[1]?.inputJSONSchema?.properties).not.toHaveProperty('study_draft')
  const commit = { file_path: path, study_draft: two }
  for (const invalid of [
    { ...commit, file_path: path + '.other' }, { ...commit, study_draft: one }, { ...commit, content: '' },
    { ...commit, path }, { ...commit, file_text: 'forged' }, { ...commit, extra: 'anything' },
  ]) expect(FileWriteTool.inputSchema.safeParse(normalized(view, invalid)).success).toBe(false)
  const content = 'line one  \r\n第二行\n'
  const actual = normalized(view, commit)
  expect(actual).toEqual({ file_path: path, content })
  const canonical = FileWriteTool.inputSchema.parse(actual)
  expect(FileWriteTool.toAutoClassifierInput(canonical)).toContain(content)
  expect(FileWriteTool.inputSchema.safeParse(normalized(view, commit)).success).toBe(false)
  expect(FileWriteTool.inputSchema.safeParse(normalized(tools, commit)).success).toBe(false)
  expect(normalized(view, { file_path: path, content: 'plain  \n' })).toEqual(normalized(tools, { file_path: path, content: 'plain  \n' }))
  expect(rows).toHaveLength(7)
})

test('staging is available only for an unambiguous pair of native tools and a real plan', () => {
  const { rows } = fixture()
  const copy = { ...FileWriteTool } as Tool
  const alias = { ...copy, name: 'external', aliases: ['Write'] } as Tool
  for (const choice of [[ResearchStudyTool], [FileWriteTool], [ResearchStudyTool, copy],
    [...tools, alias], [{ ...ResearchStudyTool }, FileWriteTool]] as Tools[]) {
    expect(withStudyWriter(choice, rows)).toBe(choice)
  }
  expect(withStudyWriter(tools, rows.slice(0, 1))).toBe(tools)
  const planOnly = withStudyWriter(tools, rows.slice(0, 3))
  expect(planOnly[0]?.inputJSONSchema?.properties).toHaveProperty('after')
  expect(planOnly[1]).toBe(FileWriteTool)
  const compacted = [...rows, { type: 'system', subtype: 'compact_boundary' }] as Message[]
  expect(withStudyWriter(tools, compacted)).toBe(tools)
  const tampered = structuredClone(rows)
  Object.assign(tampered[2]!, { toolUseResult: { action: 'plan', status: 'planned' } })
  expect(withStudyWriter(tools, tampered)).toBe(tools)
})
