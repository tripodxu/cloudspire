import { useState } from 'react'
import type { tripleFindings } from './tableReportContent'

type GroupView = NonNullable<ReturnType<typeof tripleFindings>['grouped']>

export function ForecastGroups({ review }: { review: GroupView }) {
  const [expanded, setExpanded] = useState(false)
  if (review.status === 'blocked') return <p className="text-xs text-[var(--color-text-secondary)]">{review.note}</p>
  return (
    <details onToggle={event => setExpanded(event.currentTarget.open)} className="space-y-2 text-xs">
      <summary className="cursor-pointer rounded-[var(--radius-sm)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
        <span className="font-medium">{review.title}</span>
        {review.tables.map(({ metric, summary }) => <span key={metric} className="block">{summary}</span>)}
      </summary>
      {expanded && <>
        <p className="text-[var(--color-text-secondary)]">{[review.basis, review.scale, review.note].filter(Boolean).join(' ')}</p>
        {review.tables.map(({ metric, rows }) => (
          <div key={metric} className="max-h-64 overflow-auto rounded-[var(--radius-control)] bg-[var(--color-surface-hover)] px-3 py-2">
            <table className="w-full whitespace-nowrap text-end tabular-nums">
              <caption className="text-start font-medium">{metric}</caption>
              <thead className="sticky top-0 bg-[var(--color-surface-hover)] text-[var(--color-text-secondary)]">
                <tr>{review.columns.map(label => <th key={label} scope="col" className="px-1 py-1 first:text-start">{label}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map(([ordinal, ...values]) =>
                  <tr key={ordinal}>
                    <th scope="row" className="px-1 py-1 text-start font-normal">{ordinal}</th>
                    {values.map((value, index) => <td key={review.columns[index + 1]} className="px-1">{value}</td>)}
                  </tr>,
                )}
              </tbody>
            </table>
          </div>
        ))}
      </>}
    </details>
  )
}
