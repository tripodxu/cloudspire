import { useMemo } from 'react'
import { libraryApi, type EvidenceRef } from '@/components/research/library/libraryApi'
import { OriginalView } from '@/components/research/library/OriginalView'

type Props = {
  sessionId: string
  revision: string
  access: { origin: string; signal: AbortSignal }
  evidence: EvidenceRef
  onClose(): void
}

export default function PaperOriginal({ sessionId, revision, access, evidence, onClose }: Props) {
  const api = useMemo(() => libraryApi(sessionId, revision, access.origin, access.signal), [sessionId, revision, access])
  return <OriginalView api={api} authorized={!access.signal.aborted}
    sourceId={evidence.sourceId} evidence={evidence} onClose={onClose} />
}
