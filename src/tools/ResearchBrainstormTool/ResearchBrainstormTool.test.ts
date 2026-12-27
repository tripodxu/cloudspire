import { expect, test } from 'bun:test'
import type { ToolUseContext } from '../../Tool.js'
import { getBundledSkills } from '../../skills/bundledSkills.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { getAllBaseTools } from '../../tools.js'
import { brainstormDefinition, trustedBrainstorm } from '../../utils/workflows/bundled/brainstorm.js'
import { getBundledWorkflows } from '../../utils/workflows/bundled/index.js'
import { createBrainstormTool } from './ResearchBrainstormTool.js'
import { brainstormGuide, brainstormSkill } from './skill.js'

test('the default tool, workflow and Skill lists do not advertise research to ordinary chat', async () => {
  expect(getAllBaseTools().map(t => t.name)).not.toContain('ResearchBrainstorm')
  expect(getBundledSkills().map(s => s.name)).not.toContain(brainstormSkill.name)
  const workflows = getBundledWorkflows().map(workflow => workflow.name)
  expect(workflows).toContain('deep-research')
  expect(workflows).not.toContain(brainstormDefinition.name)
  expect(await brainstormGuide()).toMatchObject({ en: expect.stringContaining('zero budget'), zh: expect.stringContaining('零预算') })
  expect(trustedBrainstorm({ ...brainstormDefinition, source: 'projectSettings' })).toBeFalse()
  expect(trustedBrainstorm({ ...brainstormDefinition, script: 'return 42' })).toBeFalse()
  expect(trustedBrainstorm({ ...brainstormDefinition, filePath: 'override.js' })).toBeFalse()
})

test('native reads require the exact owning context and a live grant even if a caller skips the initial check', async () => {
  const state = getDefaultAppState()
  let active = true
  let calls = 0
  const context = { abortController: new AbortController(), getAppState: () => state } as unknown as ToolUseContext
  const tool = createBrainstormTool(context, () => active, async () => {
    calls++
    if (calls === 2) active = false
    return { count: 7 }
  })
  const input = { action: 'search', kind: 'paper' } as const
  const invoke = (ctx: ToolUseContext) => tool.call(input, ctx)
  expect(tool.inputSchema.safeParse({ ...input, scopeId: 'forged' }).success).toBeFalse()
  expect(tool.inputSchema.safeParse({ action: 'execute', script: 'irrelevant' }).success).toBeFalse()
  expect(await tool.checkPermissions(input, { ...context })).toMatchObject({ behavior: 'deny' })
  await expect(invoke({ ...context })).rejects.toThrow()
  expect(calls).toBe(0)
  expect((await invoke(context)).data).toEqual({ count: 7 })
  await expect(invoke(context)).rejects.toThrow()
  expect(tool.isEnabled()).toBeFalse()
  active = true
  context.abortController.abort()
  await expect(invoke(context)).rejects.toThrow()
  expect(calls).toBe(2)
})
