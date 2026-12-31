import { ChartNoAxesCombined, MessagesSquare, ListTree } from 'lucide-react'
import { useTranslation } from '../../i18n'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SessionAttentionMark } from '../layout/SessionAttentionMark'
import { sessionNeedsAttention } from '../../lib/sessionAttention'
import { useChatStore } from '../../stores/chatStore'
import { useTrajectoryViewStore, type SessionViewMode } from '../../stores/trajectoryViewStore'

/** The session header keeps both the event ledger and local inspector near chat. */
export function TrajectoryViewSwitch({ sessionId, insights = false }: { sessionId: string; insights?: boolean }) {
  const t = useTranslation()
  const selected = useTrajectoryViewStore((state) => state.modes[sessionId] ?? 'chat')
  const mode = selected === 'insights' && !insights ? 'chat' : selected
  const setMode = useTrajectoryViewStore((state) => state.setMode)
  // Approval and question cards render in the chat, which 轨迹 hides; the mark
  // on 对话 is the only sign one is waiting while the ledger is up.
  const needsAttention = useChatStore((state) => sessionNeedsAttention(state.sessions[sessionId]))
  const chatLabel = t('trajectory.switch.chat')
  return (
    <SegmentedControl<SessionViewMode>
      as="tablist"
      size="sm"
      layout="auto"
      label={t('trajectory.switch.label')}
      value={mode}
      onChange={(next) => setMode(sessionId, next)}
      items={[
        {
          value: 'chat',
          label: mode !== 'chat' && needsAttention
            ? <>{chatLabel}<SessionAttentionMark label={t('sidebar.sessionNeedsAttention')} /></>
            : chatLabel,
          icon: <MessagesSquare size={14} strokeWidth={1.75} aria-hidden />,
        },
        { value: 'trajectory', label: t('trajectory.switch.trajectory'), icon: <ListTree size={14} strokeWidth={1.75} aria-hidden /> },
        ...(insights ? [{
          value: 'insights' as const, label: t('research.insights.context'), title: t('research.insights.title'),
          icon: <ChartNoAxesCombined size={14} strokeWidth={1.75} aria-hidden />,
        }] : []),
      ]}
    />
  )
}
