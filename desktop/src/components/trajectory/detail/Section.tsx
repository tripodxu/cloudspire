import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

import { Badge } from '@/components/ui/Badge'

const MAX_SECTION_OPEN_STATE_ENTRIES = 256
const sectionOpenState = new Map<string, boolean>()

function setSectionOpenState(key: string, value: boolean): void {
  if (sectionOpenState.has(key)) sectionOpenState.delete(key)
  sectionOpenState.set(key, value)
  while (sectionOpenState.size > MAX_SECTION_OPEN_STATE_ENTRIES) {
    const oldest = sectionOpenState.keys().next().value
    if (oldest !== undefined) sectionOpenState.delete(oldest)
  }
}
const TraceSectionScopeContext = createContext('default')

export function resetTraceSectionState(): void {
  sectionOpenState.clear()
}

export function TraceSectionStateProvider({
  scopeId,
  children,
}: {
  scopeId: string
  children: ReactNode
}) {
  return (
    <TraceSectionScopeContext.Provider value={scopeId}>
      {children}
    </TraceSectionScopeContext.Provider>
  )
}

export function Section({
  scopeId,
  sectionKey,
  title,
  badge,
  actions,
  defaultOpen = false,
  children,
}: {
  scopeId?: string
  sectionKey: string
  title: string
  badge?: string | number
  actions?: ReactNode
  defaultOpen?: boolean
  children: ReactNode
}) {
  const contextScopeId = useContext(TraceSectionScopeContext)
  const resolvedScopeId = scopeId ?? contextScopeId
  const stateKey = useMemo(() => `${resolvedScopeId}:${sectionKey}`, [resolvedScopeId, sectionKey])
  const [open, setOpen] = useState(() => sectionOpenState.get(stateKey) ?? defaultOpen)

  useEffect(() => {
    setOpen(sectionOpenState.get(stateKey) ?? defaultOpen)
  }, [stateKey, defaultOpen])

  const toggle = () => {
    setOpen((previous) => {
      setSectionOpenState(stateKey, !previous)
      return !previous
    })
  }

  return (
    <section className="border-t border-[var(--color-border)] first:border-t-0">
      <div className="flex min-h-[40px] items-center gap-2 pb-1 pt-2">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-control)] text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
        >
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            className={`shrink-0 text-[var(--color-text-tertiary)] transition-transform ${open ? 'rotate-90' : ''}`}
          />
          <span className="truncate text-[13px] font-semibold text-[var(--color-text-primary)]">
            {title}
          </span>
          {badge !== undefined ? (
            <Badge tone="neutral" size="xs" pill={false} mono>
              {badge}
            </Badge>
          ) : null}
        </button>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
      {open ? <div className="pb-4">{children}</div> : null}
    </section>
  )
}
