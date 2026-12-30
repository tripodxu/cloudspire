import { useLayoutEffect, useRef, useState } from 'react'
import { Switch } from '@/components/ui/Switch'
import { Tooltip } from '@/components/ui/Tooltip'
import { useTranslation } from '@/i18n'
import { isDesktopRuntime } from '@/lib/desktopRuntime'
import { resolveActiveProviderRuntimeSelection } from '@/lib/runtimeSelection'
import { useProviderStore } from '@/stores/providerStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSessionRuntimeStore } from '@/stores/sessionRuntimeStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import type { RuntimeSelection } from '@/types/runtime'
import { clearResearch, setResearchEnabled, startResearch, useResearchChannel } from './channel'
import { hasResearchSource, planResearch, requestsFolderRows, type ComposerSource, type ResearchRequest } from './intent'
import { inventoryQuestion } from './inventoryScope'

type Options = {
  eligible: boolean
  sessionId?: string | null
  workDir: string
  visible: boolean
  runtime?: RuntimeSelection
  generation: string
  compact?: boolean
}

export function useResearchComposer({ eligible, workDir, sessionId, visible, runtime, generation, compact }: Options) {
  const t = useTranslation()
  const local = useServerConnectionStore(s => s.activeMode === 'local' && !s.switching)
  const profile = useServerConnectionStore(s => s.activeProfileId)
  const available = eligible && local && isDesktopRuntime()
  const language = useSettingsStore(s => s.locale)
  const defaultModel = useSettingsStore(s => s.currentModel?.id)
  const providerName = useSettingsStore(s => s.activeProviderName)
  const providerId = useProviderStore(s => s.activeId)
  const providers = useProviderStore(s => s.providers)
  const slot = useResearchChannel(s => sessionId && s.active?.sessionId === sessionId ? s.active : undefined)
  const [armedDraft, armDraft] = useState<string>()
  const scope = JSON.stringify([generation, profile, workDir])
  const owner = useRef<{ id: string; scope: string }>()
  const enabled = available && (sessionId ? !!slot?.enabled : armedDraft === scope)
  const selection = !available ? null : runtime ?? resolveActiveProviderRuntimeSelection(
    providerId, providerName, providers, defaultModel,
  )
  const provider = selection && providers.find(item => item.id === selection.providerId)
  const target = provider && selection?.modelId
    ? { provider: provider.name, model: selection.modelId.replace(/\[(?:1|2)m\]/gi, '') } : undefined

  useLayoutEffect(() => {
    if (!sessionId) return
    if (owner.current?.id === sessionId && owner.current.scope !== scope) clearResearch(sessionId)
    if (!available || !visible) {
      clearResearch(sessionId)
      return
    }
    // A cleared transcript or a change of worktree/profile ends this scope.
    // StrictMode can immediately remount the same chat on its first render.
    const binding = { id: sessionId, scope }
    owner.current = binding
    const unsubscribe = useTabStore.subscribe(state => {
      if (state.activeTabId !== sessionId) clearResearch(sessionId)
    })
    return () => {
      unsubscribe()
      queueMicrotask(() => {
        if (owner.current === binding) clearResearch(sessionId)
      })
    }
  }, [sessionId, available, scope, visible])

  const pendingTrial = slot?.progress?.error === 'research.assistant.trialNeeds' ? slot.turn?.request : undefined
  const folder = slot?.progress?.folder
  const pendingTable = slot?.progress?.tables?.length ? slot.worker?.folderTables ?? slot.turn?.request.samples : undefined
  const metadata = slot?.progress?.dataset?.metadata
  const pendingInventory = metadata
    ? [...metadata.variables, ...metadata.dimensions].map(item => item.name)
    : slot?.progress?.tableHeader?.fields ?? folder?.entries.flatMap(item => item.kind === 'table' ? item.fields
      : item.kind === 'dataset' ? [...item.metadata.variables, ...item.metadata.dimensions].map(field => field.name) : [])
  // Whether a computation belongs to the visible folder is independent of
  // whether the selection is complete enough to perform it.
  const asksForRows = (text: string) => !!folder && requestsFolderRows(text) && !hasResearchSource(text)
  const reuse = !!slot?.worker?.reusable
  function plan(text: string, attachments: ComposerSource[]) {
    if (!available || !visible) {
      if (!attachments.length && !hasResearchSource(text)) return
      // Switching profile or losing access to a local worker must not turn
      // a private analysis into a chat upload. Public links still work.
      const route = planResearch({ text, attachments, workDir, enabled: false, reuse: false })
      if (route?.type === 'error') return route
      if (route?.type === 'local' && (route.localOnly || route.folders.length || route.papers.some(paper => 'path' in paper))) {
        return { type: 'error', key: 'research.assistant.pathError' } as const
      }
      return
    }
    if (!attachments.length && asksForRows(text)) {
      const paths = slot?.worker?.folderTables
      if (!paths || folder?.more) return { type: 'error', key: folder?.more
        ? 'research.assistant.limit' : 'research.assistant.pathError' } as const
      const route = planResearch({ text, attachments: paths.map(path => ({ path })), workDir, enabled, reuse: false })
      if (route?.type === 'local' && route.localOnly && route.samples.length === paths.length) {
        return { ...route, tableFollowUp: true as const }
      }
      return { type: 'error', key: 'research.assistant.pathError' } as const
    }
    const pendingColumns = slot?.progress?.tables?.map(table => table.columns.map(column => column.name))
    return planResearch({
      text, attachments, workDir, enabled, reuse, loaded: slot?.progress?.loaded, pendingTrial, pendingTable, pendingColumns,
      pendingInventory,
    })
  }

  function protectDraft(text: string, attachments: ComposerSource[] = []) {
    const message = text.replace(/^\s*\/btw(?:\s+|$)/i, '')
    if (pendingTrial || pendingTable || (!attachments.length && asksForRows(message)) || (pendingInventory && inventoryQuestion(message, pendingInventory))) return true
    if (!attachments.length && !hasResearchSource(text, reuse)) return false
    return enabled || !!plan(message, attachments)
  }

  function submit(id: string, request: ResearchRequest) {
    if (!available || !visible || useTabStore.getState().activeTabId !== id ||
        useServerConnectionStore.getState().activeProfileId !== profile ||
        useServerConnectionStore.getState().switching || useServerConnectionStore.getState().activeMode !== 'local') return false
    if ((request.inventoryFollowUp || request.tableFollowUp) && slot?.progress !== useResearchChannel.getState().active?.progress) return false
    const bound = useSessionRuntimeStore.getState().selections[id]
    if (request.innovate && selection && bound &&
        (bound.providerId !== selection.providerId || bound.modelId !== selection.modelId)) return false
    if (!sessionId) armDraft(undefined)
    return startResearch(id, { request, language, target })
  }

  const title = t('research.brainstorm.title')
  const toggle = available && (
    <Tooltip content={t('research.assistant.hint')} placement="top-start">
      <span className="inline-flex shrink-0 items-center px-1.5">
        <Switch size="sm" checked={enabled} label={title} labelHidden={compact}
          onChange={value => {
            if (sessionId) setResearchEnabled(sessionId, value)
            else armDraft(value ? scope : undefined)
          }} />
      </span>
    </Tooltip>
  )
  const notice = enabled && (
    <div className="mx-1 mb-1 rounded-[var(--radius-control)] bg-[var(--color-brand-soft)] px-2.5 py-1.5 text-xs leading-5 text-[var(--color-text-secondary)] [overflow-wrap:anywhere]">
      {compact && <span className="font-medium text-[var(--color-text-primary)]">{title} · </span>}
      <span>{target ? t('research.assistant.share', { model: target.provider + ' · ' + target.model }) : t('research.assistant.local')}</span>
    </div>
  )
  // The inventory can answer questions only about the already displayed metadata.
  const placeholder = !available || !visible ? undefined
    : pendingTable ? t('research.assistant.tableFollowup')
    : pendingTrial ? t('research.assistant.trialFollowup')
    : slot?.progress?.dataset || slot?.progress?.tableHeader || folder ? t('research.assistant.nextSource')
    : reuse ? t('research.assistant.followup')
    : enabled ? t('research.assistant.placeholder') : undefined
  return { busy: !!slot?.busy, enabled, hasTarget: !!target, toggle, notice, placeholder, plan, protectDraft, submit }
}
