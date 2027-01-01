import { useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { connectionSignal } from '@/api/connectionScope'
import { researchLanguage } from '../../../../../src/shared/researchLanguage'
import { StatusDot } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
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
import { clearResearch, setResearchEnabled, stageRepository, startResearch, unstagePapers, useResearchChannel } from './channel'
import { hasResearchSource, isFolderStudy, refersToFolderResources, planResearch, requestsFolderRows, isTreeRequest, spacedDirectoryRoot, withoutLocalDirectives, type ComposerSource, type MentionDraft, type ResearchRequest } from './intent'
import { inventoryQuestion } from './inventoryScope'
import { requestsPoint, requestsTimeChange } from './tableScope'

// Only the switch follows an open tab. On return all project capabilities
// must be acquired again. Never retain source selections or old worker state.
const paused = new Map<string, { scope: string; forget(): void }>()

function leaveTab(id: string, scope: string) {
  const active = useResearchChannel.getState().active
  if (active?.sessionId !== id) return
  const open = () => useTabStore.getState().tabs.some(tab => tab.type === 'session' && tab.sessionId === id)
  if (active.enabled && open()) {
    paused.get(id)?.forget()
    const connection = connectionSignal()
    const unsubscribe = useTabStore.subscribe(() => { if (!open()) forget() })
    function forget() {
      unsubscribe()
      connection.removeEventListener('abort', forget)
      paused.delete(id)
    }
    paused.set(id, { scope, forget })
    connection.addEventListener('abort', forget, { once: true })
  }
  clearResearch(id)
}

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
  const scope = JSON.stringify([generation, profile, workDir, sessionId])
  const owner = useRef<{ id: string; scope: string }>()
  const enabled = available && (sessionId ? !!slot?.enabled : armedDraft === scope)
  const picks = enabled ? slot?.picks : undefined
  const repository = enabled ? slot?.repository : undefined
  const staged = !!(picks?.length || repository)
  const selection = !available ? null : runtime ?? resolveActiveProviderRuntimeSelection(
    providerId, providerName, providers, defaultModel,
  )
  const provider = selection && providers.find(item => item.id === selection.providerId)
  const target = provider && selection?.modelId
    ? { provider: provider.name, model: selection.modelId.replace(/\[(?:1|2)m\]/gi, '') } : undefined

  useLayoutEffect(() => {
    if (sessionId || !visible || !enabled) return
    const draft = Symbol()
    useResearchChannel.setState({ draft })
    return () => {
      if (useResearchChannel.getState().draft === draft) useResearchChannel.setState({ draft: undefined })
    }
  }, [enabled, sessionId, visible])

  useLayoutEffect(() => {
    if (!sessionId) return
    const previous = paused.get(sessionId)
    previous?.forget()
    if (owner.current?.id === sessionId && owner.current.scope !== scope) clearResearch(sessionId)
    if (!available) {
      clearResearch(sessionId)
      return
    }
    // Library, GitHub, context and settings cover the same chat. Only a
    // different chat, a closed owner, or a scope change ends its live work.
    if (previous?.scope === scope && useTabStore.getState().activeTabId === sessionId &&
        !useResearchChannel.getState().active) setResearchEnabled(sessionId, true)
    const binding = { id: sessionId, scope }
    owner.current = binding
    function retained(state: ReturnType<typeof useTabStore.getState>) {
      if (state.activeTabId === sessionId) return true
      const foreground = state.tabs.find(tab => tab.sessionId === state.activeTabId)
      return foreground && foreground.type !== 'session' &&
        state.tabs.some(tab => tab.sessionId === sessionId && tab.type === 'session')
    }
    const unsubscribe = useTabStore.subscribe(state => {
      if (!retained(state)) leaveTab(binding.id, binding.scope)
    })
    return () => {
      unsubscribe()
      queueMicrotask(() => {
        if (owner.current === binding && !retained(useTabStore.getState())) leaveTab(binding.id, binding.scope)
      })
    }
  }, [sessionId, available, scope])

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
  const asksForRows = (text: string) => !!folder && requestsFolderRows(text) &&
    (!hasResearchSource(text) || isFolderStudy(text) || (requestsPoint(text) && !hasResearchSource(withoutLocalDirectives(text))))
  const reuse = !!slot?.worker?.reusable
  function plan(text: string, attachments: ComposerSource[], commands?: readonly { name: string }[], draft?: MentionDraft) {
    if (commands?.length && !staged && !attachments.length) {
      const name = spacedDirectoryRoot(text.trim())
      if (name && commands.some(command => command.name === name)) return
    }
    // Resolve explicit tree operations before the folder metric shortcut,
    // including after the local scope or its node index has been cleared.
    if (isTreeRequest(text)) {
      return planResearch({ text, attachments, workDir, enabled: enabled && visible, reuse, index: slot?.index })
    }
    if (!available || !visible) {
      if (!attachments.length && !hasResearchSource(text)) return
      // Switching profile or losing access to a local worker must not turn
      // a private analysis into a chat upload. Public links still work.
      const route = planResearch({ text, attachments, workDir, enabled: false, reuse: false,
        draft: visible && !slot?.enabled && !armedDraft ? draft : undefined })
      if (route?.type === 'error') return route
      if (route?.type === 'local' && (route.localOnly || route.folders.length || route.papers.some(paper => 'path' in paper))) {
        return { type: 'error', key: 'research.assistant.pathError' } as const
      }
      return
    }
    if (staged) {
      const route = planResearch({ text, attachments, workDir, enabled, reuse: true })
      if (route?.type !== 'local' || !route.reuse || attachments.length || route.tree) {
        return { type: 'error', key: 'research.workspace.scopeConflict' } as const
      }
      return {
        ...route, reuse: false, selectedPapers: picks, selectedRepository: repository,
        repositories: repository ? [repository.name] : [],
      }
    }
    if (!attachments.length && asksForRows(text)) {
      const paths = slot?.worker?.folderTables
      if (!paths || folder?.more) return { type: 'error', key: folder?.more
        ? 'research.assistant.limit' : 'research.assistant.pathError' } as const
      if (requestsPoint(text) && (paths.length !== 1 || slot?.progress?.loaded)) {
        return { type: 'error', key: 'research.assistant.pointIssue' } as const
      }
      const route = planResearch({ text, attachments: paths.map(path => ({ path })), workDir, enabled, reuse: false })
      if (route?.type === 'local' && route.localOnly && route.samples.length === paths.length) {
        return { ...route, tableFollowUp: true as const }
      }
      return { type: 'error', key: 'research.assistant.pathError' } as const
    }
    const pendingColumns = slot?.progress?.tables?.map(table => table.columns.map(column => column.name))
    return planResearch({
      text, attachments, workDir, enabled, reuse, draft, loaded: slot?.progress?.loaded, pendingTrial, pendingTable, pendingColumns,
      publicRepositoriesOnly: slot?.worker?.publicRepositoriesOnly,
      pendingInventory, pendingFolder: !!folder, pendingResources: !!folder?.resources,
      index: slot?.index, catalog: enabled && (!sessionId || !!slot?.workspace),
    })
  }

  function protectDraft(text: string, attachments: ComposerSource[] = []) {
    const message = text.replace(/^\s*\/btw(?:\s+|$)/i, '')
    if (staged || isTreeRequest(message) || (folder && isFolderStudy(message)) ||
        (folder?.resources && refersToFolderResources(message)) ||
        (pendingInventory && (requestsPoint(message) || requestsTimeChange(message)))) return true
    if (pendingTrial || pendingTable || (!attachments.length && asksForRows(message)) || (pendingInventory && inventoryQuestion(message, pendingInventory))) return true
    if (!attachments.length && !hasResearchSource(text, reuse)) return false
    return enabled || !!plan(message, attachments)
  }

  // A branch launch may asynchronously replace an empty chat. Only the switch
  // belongs to the new chat. Even a paused trial can hold paths from the old one.
  function canStartFresh(request: ResearchRequest) {
    return !request.reuse && !request.atNode && !request.selectedPapers && !request.selectedRepository &&
      !request.resourceFollowUp && !request.inventoryFollowUp && !request.tableFollowUp && request.samples !== pendingTrial?.samples &&
      !(request.tree && !request.question && slot?.index)
  }

  function ownsSession(id = sessionId) {
    const server = useServerConnectionStore.getState()
    if (!sessionId || !id || !visible || useTabStore.getState().activeTabId !== id ||
        server.switching || server.activeProfileId !== profile) return false
    if (!available) return true
    const current = useResearchChannel.getState().active
    if (server.activeMode !== 'local' || (id === sessionId && owner.current?.scope !== scope)) return false
    if (!enabled) return !current || (current.sessionId === id && !current.enabled)
    if (current?.sessionId !== id || !current.enabled || current.busy) return false
    if (id !== sessionId) return true
    // Module readiness may change while creating the session. A fresh switch
    // activation, including off then on, has a different workspace.
    return slot?.workspace ? current.workspace === slot.workspace && !slot.workspace.closed : current === slot
  }

  function submit(id: string, request: ResearchRequest) {
    if (!available || !visible || useTabStore.getState().activeTabId !== id ||
        useServerConnectionStore.getState().activeProfileId !== profile ||
        useServerConnectionStore.getState().switching || useServerConnectionStore.getState().activeMode !== 'local') return false
    const current = useResearchChannel.getState().active
    if ((request.resourceFollowUp || request.inventoryFollowUp || request.tableFollowUp) && slot?.progress !== current?.progress) return false
    if (sessionId && request.innovate && (!current?.enabled || current.sessionId !== id)) return false
    if (sessionId && sessionId !== id) {
      if (!canStartFresh(request) || current?.worker || current?.index) return false
    } else if (request.tree && sessionId &&
        (slot?.worker !== current?.worker || slot?.index !== current?.index)) return false
    const bound = useSessionRuntimeStore.getState().selections[id]
    if (request.innovate && selection && bound &&
        (bound.providerId !== selection.providerId || bound.modelId !== selection.modelId)) return false
    if (request.innovate && !sessionId) setResearchEnabled(id, true)
    if (!startResearch(id, { request, language: researchLanguage(request.question, language), target })) return false
    if (!sessionId) armDraft(undefined)
    return true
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
  const modules = slot?.modules
  const partial = sessionId && (!modules || Object.values(modules).includes('unavailable'))
  const connecting = modules && Object.values(modules).includes('connecting')
  const model = target && target.provider + ' · ' + target.model
  const notice = enabled && (
    <div className="mx-2 mb-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-[var(--color-text-secondary)]">
      <details className="min-w-0 flex-1 basis-52">
        <summary className="flex min-w-0 cursor-pointer list-none items-center gap-2 rounded-[var(--radius-sm)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          <StatusDot tone={partial ? 'warning' : connecting ? 'info' : 'brand'} pulse={connecting} />
          <span className="shrink-0 font-medium text-[var(--color-text-primary)]">
            {partial ? t('research.workspace.unavailable') : connecting ? t('research.workspace.connecting')
              : compact ? title : !sessionId ? t('research.workspace.draft') : t('research.workspace.ready')}
          </span>
          <span className="truncate">{model ? t('research.workspace.model', { model }) : t('research.assistant.local')}</span>
        </summary>
        <div className="mt-1 space-y-1 [overflow-wrap:anywhere]">
          <p>{t('research.workspace.auto')}</p>
          {model && <p>{t('research.assistant.share', { model })}</p>}
          <p>{t('research.workspace.policy')}</p>
        </div>
      </details>
      {partial && sessionId && <Button variant="ghost" size="sm" disabled={connecting || slot?.busy}
        onClick={() => slot?.workspace ? void slot.workspace.retry() : setResearchEnabled(sessionId, true)}>
        {t('common.retry')}
      </Button>}
      {sessionId && slot?.agent && !slot.agent.recording && (slot.index || slot.agent.error) && (
        <Button variant="ghost" size="sm" className="min-w-0 max-w-full"
          onClick={() => useResearchChannel.setState({ openPanel: sessionId })}>
          <span className="truncate">{slot.agent.error ? t('research.tree.unsaved')
            : t('research.workspace.recorded', { count: slot.index!.nodeIds.length })}</span>
        </Button>
      )}
      {sessionId && repository && <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-[var(--radius-control)] bg-[var(--color-brand-soft)] ps-2 text-[var(--color-on-brand-soft)]">
        <span className="truncate" dir="ltr">{repository.name}</span>
        <IconButton size="xs" label={t('research.workspace.removeRepo')} onClick={() => stageRepository(sessionId)}
          icon={<X size={13} strokeWidth={1.75} />} />
      </span>}
      {sessionId && picks?.length ? <span className="inline-flex items-center gap-1 rounded-[var(--radius-control)] bg-[var(--color-brand-soft)] ps-2 text-[var(--color-on-brand-soft)]">
        {t('research.workspace.picks', { count: picks.length })}
        <IconButton size="xs" label={t('research.workspace.removePicks')} onClick={() => unstagePapers(sessionId)}
          icon={<X size={13} strokeWidth={1.75} />} />
      </span> : null}
    </div>
  )
  // The inventory can answer questions only about the already displayed metadata.
  const placeholder = !available || !visible ? undefined
    : staged ? t('research.assistant.followup')
    : pendingTable ? t('research.assistant.tableFollowup')
    : pendingTrial ? t('research.assistant.trialFollowup')
    : folder?.resources?.some(row => row.kind !== 'dataset' && row.kind !== 'table') ? t('research.assistant.nextResources')
    : slot?.progress?.dataset || slot?.progress?.tableHeader || folder ? t('research.assistant.nextSource')
    : reuse ? t('research.assistant.followup')
    : enabled ? t('research.assistant.placeholder') : undefined
  return {
    busy: !!slot?.busy, enabled, hasTarget: !!target, toggle, notice, placeholder,
    plan, protectDraft, submit, ownsSession, canStartFresh,
  }
}
