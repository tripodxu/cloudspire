import type { ReactNode } from 'react'
import { LockKeyhole, type LucideIcon } from 'lucide-react'

type Title = { icon: LucideIcon; title: string }

/** Only mounted for an open research tab. Scope comes from its grant, never from a newly active chat. */
export function ResearchHeader({ icon: Icon, title, scope, children }: Title & {
  scope: string
  children: ReactNode
}) {
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--color-border)] px-5 py-3">
      <div className="flex min-w-0 flex-1 basis-44 items-center gap-3">
        <Icon size={20} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-secondary)]" />
        <div className="min-w-0">
          <h1 className="truncate text-[15px] font-semibold leading-5" title={title}>{title}</h1>
          {scope && <p className="truncate text-xs leading-5 text-[var(--color-text-secondary)]" title={scope}>{scope}</p>}
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">{children}</div>
    </header>
  )
}

export function ResearchStart({ icon: Icon, title, status, intro, features, children, note }: Title & {
  status: string
  intro: string
  features: ReadonlyArray<readonly [LucideIcon, string]>
  children: ReactNode
  note: string
}) {
  return (
    <div className="@container scrollbar-autohide flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="m-auto grid w-full max-w-[540px] gap-6 px-6 py-8 @[760px]:max-w-[940px] @[760px]:grid-cols-2 @[760px]:items-center @[760px]:gap-10 @[760px]:px-12">
        <div className="min-w-0">
          <div className="mb-4 flex items-center gap-3">
            <Icon size={26} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
            <h1 className="text-[26px] font-semibold leading-tight">{title}</h1>
          </div>
          <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{intro}</p>
          <ul className="mt-5 space-y-3">
            {features.map(([Glyph, label]) => (
              <li key={label} className="flex items-start gap-3 text-[13px] leading-5">
                <Glyph size={16} strokeWidth={1.75} className="mt-0.5 shrink-0 text-[var(--color-text-secondary)]" aria-hidden="true" />
                {label}
              </li>
            ))}
          </ul>
        </div>
        <div className="flex min-w-0 flex-col gap-4 border-t border-[var(--color-border)] pt-6 @[760px]:border-l @[760px]:border-t-0 @[760px]:py-2 @[760px]:pl-10">
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--color-text-secondary)]">
            <LockKeyhole size={14} strokeWidth={1.75} aria-hidden="true" />
            {status}
          </div>
          {children}
          <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{note}</p>
        </div>
      </div>
    </div>
  )
}
