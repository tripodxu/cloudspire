import { useState } from 'react'
import { Send, Square, X } from 'lucide-react'
import { MessageList } from '@/components/chat/MessageList'
import { Button } from '@/components/ui/Button'
import { TextArea } from '@/components/ui/TextArea'
import { useTranslation, t } from '@/i18n'
import { registerSideChatSession, unregisterSideChatSession } from '@/lib/sideChatSessions'
import { useChatStore } from '@/stores/chatStore'
import { useSessionRuntimeStore } from '@/stores/sessionRuntimeStore'
import { useSideChatStore } from '@/stores/sideChatStore'
import { useWorkspaceChatContextStore } from '@/stores/workspaceChatContextStore'
import type { AgentInfo, ReviewMeter } from '@/pages/research/github/client'

export function attachReview(info: AgentInfo, parentSessionId: string) {
  const { sessionId, workDir, runtimeProviderId, runtimeModelId } = info
  if (!sessionId.startsWith('side-github-')) throw new Error()
  registerSideChatSession(sessionId, parentSessionId, workDir)
  if (runtimeModelId) useSessionRuntimeStore.getState().setSelection(sessionId, {
    providerId: runtimeProviderId ?? null, modelId: runtimeModelId,
  })
  useSideChatStore.setState(state => ({
    entries: {
      ...state.entries,
      [sessionId]: { ...info, parentSessionId, title: t('research.github.agent'), ephemeral: true, permissionMode: 'default' },
    },
  }))
  useChatStore.getState().connectToSession(sessionId, { prewarm: false, applyRuntimeSelection: false })
}

export function detachReview(sessionId: string) {
  useChatStore.getState().disconnectSession(sessionId)
  useChatStore.getState().markSessionCompletionRead(sessionId)
  useWorkspaceChatContextStore.getState().clearSession(sessionId)
  useSessionRuntimeStore.getState().clearSelection(sessionId)
  unregisterSideChatSession(sessionId)
  useSideChatStore.setState(state => {
    const { [sessionId]: _removed, ...entries } = state.entries
    return { entries }
  })
}

// Use the normal message and permission renderer. The review accepts explicit
// text only, so do not offer attachments, shell mode or provider switching.
export function Review({ info, close, meter }: { info: AgentInfo; close(): void; meter?: ReviewMeter }) {
  const t = useTranslation()
  const [text, set] = useState('')
  const id = info.sessionId
  const busy = useChatStore(s => (s.sessions[id]?.chatState ?? 'idle') !== 'idle')
  const input = text.trimStart()
  const exhausted = meter && (meter.denied || meter.calls >= meter.limits.maxModelCalls)
  const invalid = input.startsWith('!') || (input.startsWith('/') && !/^\/github-intelligence(?:\s|$)/.test(input))
  function send() {
    if (busy || exhausted || invalid || !text.trim()) return
    if (useChatStore.getState().sendMessage(id, text.trim())) set('')
  }
  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label={t('research.github.agent')}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] px-5 py-3">
        <span className="text-sm font-semibold">{t('research.github.agent')} · {info.runtimeModelId}</span>
        <Button variant="secondary" size="sm" icon={<X size={14} strokeWidth={1.75} />} onClick={close}>
          {t('research.github.closeAgent')}
        </Button>
      </div>
      {meter && <p role="status" className="px-5 pt-2 text-xs leading-5 text-[var(--color-text-secondary)]">
        {t('research.github.used', { calls: meter.calls, max: meter.limits.maxModelCalls,
          tokens: meter.tokens, cap: meter.limits.maxModelTokens, context: meter.context, window: meter.limits.maxContextTokens })}
        {exhausted && ' ' + t('research.github.exhausted')}
      </p>}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <MessageList sessionId={id} visible compact />
      </div>
      <form className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-5 pb-5" onSubmit={e => { e.preventDefault(); send() }}>
        <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{t('research.github.guide')}</p>
        <TextArea rows={3} value={text} maxLength={4000} placeholder={t('sideQuestion.placeholder')} aria-label={t('research.github.agent')}
          error={invalid ? t('research.github.invalid') : undefined} onChange={e => set(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
          }} />
        <div className="flex justify-end">
          {busy
            ? <Button variant="secondary" icon={<Square size={14} strokeWidth={1.75} />} onClick={() => useChatStore.getState().stopGeneration(id)}>{t('common.stop')}</Button>
            : <Button type="submit" disabled={!!exhausted || !text.trim() || invalid} icon={<Send size={14} strokeWidth={1.75} />}>{t('common.send')}</Button>}
        </div>
      </form>
    </section>
  )
}
