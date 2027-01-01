import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod/v4'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import { isTextOnlyImageModel } from '../../services/api/imageInputRefusals.js'
import { parts } from '../../services/research/context/history.js'
import { matchesEvidenceQuote } from '../../services/research/evidence.js'
import type { Tool, ToolUseContext } from '../../Tool.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import type { createPaperClient } from './bridge.js'
import { getPaperBridge } from './gate.js'
import { printedLabels, type PaperToolInput } from './input.js'
import { currentPaperPrompt, isDirectPaperPrompt, type Row } from './supplied.js'

type Request = Extract<PaperToolInput, { action: 'inspectFigure' }>
const box = z.strictObject({
  x: z.number().nonnegative(), y: z.number().nonnegative(), width: z.number().positive(), height: z.number().positive(),
})
const digest = z.string().regex(/^[a-f0-9]{64}$/u)
const images = new WeakMap<object, { data: string; allowed: () => boolean }>()

// Image bytes belong in the actual image block only, never in textual
// metadata, model-controlled tool arguments or a second persisted copy.
export function approvedCrop(result: object) {
  const image = images.get(result)
  images.delete(result)
  if (!image?.allowed()) return
  return { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: image.data } }
}

function visualQuestion(rows: Row[]) {
  const user = currentPaperPrompt(rows)
  if (!user || user.sessionId && user.sessionId !== getPaperBridge()?.sessionId) return
  const text = parts(user).filter(p => p.type === 'text').map(p => p.text).join('\n')
  if (/(?:不要|别|禁止|无需|不允许|不可).{0,12}(?:看图|截图|图像|原图|上传|发给|发送|分享|外发)|(?:仅|只限)本地|local[- ]only|(?:do not|don't|never) (?:send|share|upload|inspect)/iu.test(text)) return
  if (!/原图|插图|这张图|图[例像中上里形片]|分图|色标|坐标轴|曲线|读数|图\s*\d|legend|colou?r ?(?:bar|scale)|axis|axes|panel|pixels?|fig(?:ure)?\.?\s*\d|figure|plot|chart|image/iu.test(text) ||
      !/复核|核对|核实|查验|检查|辨认|看清|重新看|查看|读数|确认|是否|存疑|颠倒|反了|verify|check|inspect|confirm|re[- ]?read|uncertain|reversed?|disput/iu.test(text)) return
  return printedLabels(text, 64).filter(l => l.kind === 'figure')
}

// A generic gateway being able to carry image blocks says nothing about its
// current model. Require a completed image turn in this same conversation
// or the selected account provider's own declared input modalities.
async function imageSupport(rows: Row[], model: string) {
  if (!model || isTextOnlyImageModel(model)) return false
  if (isEnvTruthy(process.env.CLOUDSPIRE_DEEPSEEK_OAUTH_PROVIDER)) {
    const { DEEPSEEK_ACCOUNT_MODEL_CATALOG } = await import('../../services/deepseekAuth/modelCatalog.js')
    const entry = DEEPSEEK_ACCOUNT_MODEL_CATALOG.find(m => m.id === model)
    if (entry) return entry.inputModalities.includes('image')
  }
  const sessionId = getPaperBridge()?.sessionId
  let replied = false
  for (let i = rows.length - 1; i >= Math.max(0, rows.length - 4096); i--) {
    const row = rows[i]!
    if (row.isCompactSummary || row.type === 'system' && row.subtype === 'compact_boundary') break
    if (row.sessionId && row.sessionId !== sessionId || row.isMeta || row.isSynthetic || row.isVirtual ||
        row.isVisibleInTranscriptOnly || row.isSidechain || row.agentId || row.isApiErrorMessage) continue
    if (row.type === 'assistant') {
      const message = row.message as { model?: string; id?: string } | undefined
      replied = !!(message?.model === model && message.id && parts(row).some(p => p.type === 'text' && p.text?.trim()))
    } else if (isDirectPaperPrompt(row)) {
      if (replied && parts(row).some(p => p.type === 'image' && 'source' in p && z.object({
        type: z.literal('base64'), media_type: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
        data: z.string().min(8),
      }).safeParse(p.source).success)) return true
      replied = false
    }
  }
  return false
}

export async function inspectSelectedFigure(
  input: Request, client: ReturnType<typeof createPaperClient>, context: ToolUseContext,
  canUseTool: CanUseToolFn, parent: Parameters<Tool['call']>[3],
): Promise<Record<string, unknown>> {
  const rows = context.messages ?? []
  const local = { status: 'local-only', imageRead: false, rawDataRead: false, ref: input.ref }
  const requested = visualQuestion(rows)
  if (!requested) return { ...local, reason: 'visual-review-not-requested' }
  const preview = await client.request(input)
  const bounds = box.safeParse(preview.bounds)
  const { ref } = input
  if (!isDeepStrictEqual(preview.ref, ref) || typeof preview.label !== 'string' || !matchesEvidenceQuote(ref, preview.label) ||
      !Number.isSafeInteger(preview.page)) return { ...local, reason: 'unavailable' }
  const location = { ...local, label: preview.label, page: preview.page, bounds: bounds.data }
  const [printed] = printedLabels(preview.label)
  if (!printed || requested.length && !requested.some(q => q.number === printed.number && q.panel === printed.panel)) {
    return { ...location, reason: 'different-figure' }
  }
  const token = digest.safeParse(preview.region)
  if (preview.status !== 'located' || !bounds.success || !token.success) return { ...location, reason: 'review-page' }

  const activeModel = () => context.options.refreshMainLoopModel?.() ?? context.options.mainLoopModel
  const model = activeModel()
  const allowed = () => {
    try {
      client.check()
      const { mode, shouldAvoidPermissionPrompts } = context.getAppState().toolPermissionContext
      return !context.agentId && !shouldAvoidPermissionPrompts && (mode === 'default' || mode === 'acceptEdits') &&
        model === activeModel() && !isTextOnlyImageModel(model)
    } catch { return false }
  }
  const tool = context.options.tools.find(t => t.name === 'ResearchLibrary')
  if (!tool || !context.toolUseId || !allowed() || !await imageSupport(rows, model) || !allowed()) {
    return { ...location, reason: 'no-confirmed-image-access' }
  }
  // A normal read grant, an always-allow rule or a hook is not a decision
  // to share this region. Request exactly one SDK decision after locating it.
  const message = '仅本次将所选论文的这张局部图像发送给当前模型进行复核？图像将保留在对话记录中。'
  const proposal = { action: input.action, approval: message, model, sourceId: ref.sourceId, label: preview.label,
    page: preview.page, bounds: bounds.data, revision: ref.revision }
  const approval = await canUseTool(tool, structuredClone(proposal), context, parent, context.toolUseId, {
    behavior: 'ask', message, decisionReason: { type: 'safetyCheck', reason: message, classifierApprovable: false },
  })
  if (approval.behavior !== 'allow' || approval.userModified || approval.decisionReason?.type !== 'permissionPromptTool' ||
      approval.decisionReason.permissionPromptToolName !== tool.name || !isDeepStrictEqual(approval.updatedInput, proposal) ||
      !allowed()) return { ...location, reason: 'not-approved' }

  const response = await client.request({ ...input, region: token.data })
  const { png } = response
  if (response.status !== 'rendered' || response.page !== preview.page || !isDeepStrictEqual(response.bounds, bounds.data) ||
      !isDeepStrictEqual(response.ref, ref) || typeof png !== 'string' || !png.startsWith('iVBORw0KGgo') ||
      createHash('sha256').update(Buffer.from(png, 'base64')).digest('hex') !== response.digest || !allowed()) {
    return { ...location, reason: 'render-unavailable' }
  }
  const result = { ...location, status: 'region-prepared', digest: response.digest, exactReadingsVerified: false }
  images.set(result, { data: png, allowed })
  return result
}
