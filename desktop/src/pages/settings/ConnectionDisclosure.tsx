import { ChevronDown } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useSettingsDestination, type SettingsDestination } from '@/pages/SettingsDestination'
import './connectionDetails.css'

interface ConnectionDisclosureProps {
  name: NonNullable<SettingsDestination['fold']>
  label: string
  initiallyOpen?: boolean
  onCollapse?: () => void
  children: () => ReactNode
}

/** Defer mounting expensive controls, then retain their drafts when collapsed. */
export function ConnectionDisclosure({ name, label, initiallyOpen, onCollapse, children }: ConnectionDisclosureProps) {
  const destination = useSettingsDestination()
  const [state, setState] = useState<'unvisited' | 'open' | 'closed'>(
    initiallyOpen || destination.fold === name ? 'open' : 'unvisited',
  )
  const section = useRef<HTMLDetailsElement>(null)

  useEffect(() => {
    if (destination.fold !== name) return
    setState('open')
    const frame = requestAnimationFrame(() => {
      section.current?.querySelector('summary')?.focus({ preventScroll: true })
      section.current?.scrollIntoView?.({ block: 'start' })
    })
    return () => cancelAnimationFrame(frame)
  }, [destination, name])

  return (
    <details
      ref={section}
      className="connection-disclosure"
      data-fold={name}
      open={state === 'open'}
      onToggle={({ currentTarget }) => {
        if (!currentTarget.open) onCollapse?.()
        setState(currentTarget.open ? 'open' : 'closed')
      }}
    >
      <summary>
        {label}
        <ChevronDown size={15} strokeWidth={1.75} aria-hidden="true" />
      </summary>
      {state !== 'unvisited' && children()}
    </details>
  )
}
