import { useUIStore } from '@/stores/uiStore'
import { useWorkspaceDraft } from './useWorkspaceDraft'
import { GlobalSearchModal } from '../search/GlobalSearchModal'
import { FindInPageModal } from '../search/FindInPageModal'

// Swift and Settings have no sidebar. Only subscribe to search results when
// the corresponding dialog opens. Standard mode retains sidebar project navigation.
export function StandaloneShortcuts() {
  useWorkspaceDraft()
  const modal = useUIStore(s => s.activeModal)
  const close = useUIStore(s => s.closeModal)
  if (modal === 'globalSearch') return <GlobalSearchModal open onClose={close} />
  if (modal === 'findInPage') return <FindInPageModal open onClose={close} />
  return null
}
