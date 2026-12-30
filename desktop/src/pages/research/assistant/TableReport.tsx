import { useState, type ReactNode } from 'react'
import { Download } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { useTranslation } from '@/i18n'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import { useResearchChannel, verifyTableReport } from './channel'
import type { LocalTable, TableReportSource } from './trials'
import { tableReportContent } from './tableReportContent'

export function TableReport({ source, table, children }: {
  source: TableReportSource, table: LocalTable, children: ReactNode
}) {
  const t = useTranslation()
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)
  const report = tableReportContent(table, source.version, t)
  if (!report) return <>{children}</>

  return (
    <section className="space-y-2 rounded-[var(--radius-control)] bg-[var(--color-surface-hover)] px-3 py-2">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{report.title}</h3>
        <Button type="button" size="sm" variant="secondary" icon={<Download size={14} aria-hidden="true" />}
          loading={checking} onClick={async event => {
            const button = event.currentTarget
            setChecking(true)
            setFailed(false)
            try {
              if (await verifyTableReport(source) && button.isConnected &&
                  useResearchChannel.getState().active?.progress?.tables?.includes(table)) {
                downloadTextFile(report.markdown, 'research-' + source.version.slice(0, 12) + '.md')
              }
            } catch { setFailed(true) }
            finally { setChecking(false) }
          }}>{t('research.assistant.reportExport')}</Button>
      </header>
      {failed && <p role="alert" className="text-xs text-[var(--color-error)]">{t('research.assistant.reportFailed')}</p>}
      <p className="font-medium">{report.question}</p>
      {report.claim && <p>{report.claim}</p>}
      {report.pair ? <>
        <p className="tabular-nums">{report.pair.scope}</p>
        <p className="font-medium tabular-nums">{report.pair.metrics}</p>
      </> : children}
      {report.finding && <p>{report.finding}</p>}
      {report.pair && <div className="space-y-1 text-xs text-[var(--color-text-secondary)]">
        <p>{report.pair.criterion}</p>
        <p>{report.pair.limits}</p>
      </div>}
      <details className="space-y-2">
        <summary className="cursor-pointer rounded-[var(--radius-sm)] text-xs focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {t('research.assistant.reportVersion')} · SHA-256 {source.version.slice(0, 12)}…
        </summary>
        <code className="block break-all text-xs">{source.version}</code>
        {report.pair && <>
          {children}
          <p className="text-xs">{report.pair.check}</p>
          {report.pair.halves.map(half => <p key={half} className="text-xs tabular-nums">{half}</p>)}
        </>}
      </details>
    </section>
  )
}
