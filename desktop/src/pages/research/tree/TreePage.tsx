import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { useTreeTranslation as useTranslation } from './treeLanguage'

type Props<T> = {
  items: T[]
  children: (item: T) => ReactNode
  list?: boolean
  size?: number
}

// Never mount an entire project's findings or job history just to show the first few items.
export function TreePage<T>({ items, children, list, size = 6 }: Props<T>) {
  const t = useTranslation()
  const [offset, setOffset] = useState(0)
  const start = offset < items.length ? offset : 0
  const page = items.slice(start, start + size).map(children)
  return <>
    {list ? <ul className="divide-y divide-[var(--color-border)]">{page}</ul> : page}
    {items.length > size && <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Button size="sm" variant="secondary" disabled={!start} onClick={() => setOffset(start - size)}>
        {t('research.library.previous')}
      </Button>
      <span className="text-xs tabular-nums text-[var(--color-text-secondary)]" aria-live="polite">
        {start + 1}–{Math.min(items.length, start + size)} / {items.length}
      </span>
      <Button size="sm" variant="secondary" disabled={start + size >= items.length} onClick={() => setOffset(start + size)}>
        {t('research.library.next')}
      </Button>
    </div>}
  </>
}
