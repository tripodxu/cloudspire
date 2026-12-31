import { useEffect, useId, useRef, useState } from 'react'
import { FolderOpen, X } from 'lucide-react'
import { ApiError } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Progress } from '@/components/ui/Progress'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { TextArea } from '@/components/ui/TextArea'
import { useTranslation, type TranslationKey } from '@/i18n'
import { readFileAsDataUrl } from '@/lib/composerAttachments'
import { usePaperDrop } from './usePaperDrop'
import {
  libraryError, requestId, titleOf, type Detail, type ImportResult, type Job, type LibraryApi,
} from '@/components/research/library/libraryApi'

type PaperImportProps = {
  api: LibraryApi
  initialFiles?: File[]
  target?: Detail & { relinkSourceId?: string }
  onClose(): void
  onImported(id?: string): void
}

type Source = 'files' | 'paste' | 'project'
type Receipts = Extract<ImportResult, { items: unknown }>['items']
type Task = {
  id: string
  attempt: string
  file?: File
  receipts?: Receipts
  error?: TranslationKey
}

const MiB = 1024 * 1024
const isPdf = (file: File) => /\.pdf$/i.test(file.name)
const format = (file: File) => {
  if (/\.bib(tex)?$/i.test(file.name)) return 'bibtex'
  if (/\.ris$/i.test(file.name)) return 'ris'
  if (/\.json$/i.test(file.name)) return 'zotero'
}

function fileProblem(files: File[], attach: boolean): TranslationKey | undefined {
  if (attach && files.length > 1) return 'research.library.ingest.unsupported'
  for (const file of files) {
    if (!file.size || !isPdf(file) && (attach || !format(file))) return 'research.library.ingest.unsupported'
    if (file.size > (isPdf(file) ? 32 : 8) * MiB) return 'research.library.tooLarge'
  }
}

async function readPdf(file: File) {
  const url = await readFileAsDataUrl(file).catch(() => '')
  const data = url.split(',')[1]
  if (!data) throw new ApiError(400, null)
  return { storage: 'managed', name: file.name, data }
}

function jobError(code?: string): TranslationKey {
  switch (code) {
    case 'BAD_REQUEST': return 'research.library.invalid'
    case 'NOT_FOUND': return 'research.library.unavailable'
    case 'FORBIDDEN': return 'research.library.unauthorized'
    case 'CONFLICT': return 'research.library.changed'
    case 'AMBIGUOUS_EDITION': return 'research.library.ambiguous'
    case 'RELINK_MISMATCH': return 'research.library.relinkMismatch'
    case 'TOO_LARGE': return 'research.library.tooLarge'
    default: return 'research.library.error'
  }
}

async function cancelJob(api: LibraryApi, job: Job) {
  if (api.signal.aborted || job.status !== 'running') return
  try {
    await api.remove('jobs/' + encodeURIComponent(job.id))
  } catch {
    // Loss of the library grant also stops server-side work.
  }
}

function beforePoll(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const timer = window.setTimeout(finish, 250)
    function finish() {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    signal.addEventListener('abort', finish, { once: true })
  })
}

export function PaperImport({ api, target, initialFiles, onClose, onImported }: PaperImportProps) {
  const t = useTranslation()
  const relink = target?.attachments.find(file => file.sourceId === target.relinkSourceId &&
    file.revoked && file.pendingScope && file.storage === 'external')
  const [source, setSource] = useState<Source>(target?.relinkSourceId ? 'project' : 'files')
  const [files, setFiles] = useState<File[]>(initialFiles ?? [])
  const [path, setPath] = useState('')
  const [drafts, setDrafts] = useState({ files: '', paste: '', project: '' })
  const text = drafts[source]
  const setText = (value: string) => setDrafts(previous => ({ ...previous, [source]: value }))
  const [layout, setLayout] = useState(false)
  const [ocr, setOcr] = useState(false)
  const [available, setAvailable] = useState<boolean>()
  const [revoked, setRevoked] = useState(api.signal.aborted)
  const [tasks, setTasks] = useState<Task[]>([])
  const [current, setCurrent] = useState<number>()
  const lifetime = useRef<AbortController | null>(null)
  const job = useRef<Job | undefined>(undefined)
  const resume = useRef<number | undefined>(undefined)
  const picker = useRef<HTMLInputElement>(null)
  const changed = useRef(new Set<string>())
  const errorId = useId()
  const relative = path.trim()
  const title = target?.relinkSourceId ? t('research.library.relink')
    : target ? t('research.library.ingest.attach') : t('research.library.import')
  const mismatched = !!target?.relinkSourceId && (!relink || relink.options.layout !== layout ||
    relink.options.ocr !== (!!available && ocr))
  const running = current !== undefined
  const drop = usePaperDrop(source === 'files' && !running && !revoked && !api.signal.aborted, files => {
    setFiles(files)
    setText('')
  })
  const hasPdf = source === 'project' || (source === 'files' && (!!target || !files.length || files.some(isPdf)))
  const single = source === 'project' || (source === 'files' && files.length === 1 && isPdf(files[0]!))
  const empty = source === 'files' ? !files.length : source === 'paste' ? !text.trim() : !relative
  const invalidPath = relative && (!/\.pdf$/i.test(relative) || /[:\0]/.test(relative) ||
    relative.split(/[\\/]/).some(segment => !segment || segment === '..'))
  const problem = source === 'files' ? fileProblem(files, !!target)
    : source === 'project' && invalidPath ? 'research.library.ingest.invalidPath' : undefined
  const done = tasks.filter(task => task.receipts || task.error).length
  const failed = tasks.some(task => task.error)
  const progress = t('research.library.ingest.progress', { done, total: tasks.length })

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    const { signal } = controller
    signal.addEventListener('abort', () => {
      if (job.current) void cancelJob(api, job.current)
      job.current = undefined
    }, { once: true })
    const revoke = () => {
      controller.abort()
      setRevoked(true)
    }
    if (api.signal.aborted) revoke()
    else {
      api.signal.addEventListener('abort', revoke)
      const checkOcr = async () => {
        try {
          const result = await api.get<{ ocr: { available: boolean } }>('capabilities', signal)
          if (!signal.aborted) setAvailable(result?.ocr?.available === true)
        } catch (error) {
          if (signal.aborted) return
          if (error instanceof ApiError && error.status === 403) revoke()
          else setAvailable(false)
        }
      }
      void checkOcr()
    }
    return () => {
      api.signal.removeEventListener('abort', revoke)
      controller.abort()
    }
  }, [api])

  function refresh() {
    const ids = changed.current
    if (!ids.size || api.signal.aborted) return
    const id = ids.size === 1 ? ids.values().next().value : undefined
    ids.clear()
    onImported(id)
  }

  function close() {
    lifetime.current?.abort()
    refresh()
    onClose()
  }

  async function start(task: Task, signal: AbortSignal) {
    const { file, id } = task
    const request = { requestId: id }
    if (file && !isPdf(file)) {
      let content: string
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      } catch {
        throw new ApiError(400, null)
      }
      signal.throwIfAborted()
      return api.post<ImportResult>('import', { ...request, format: format(file), input: content }, signal)
    }
    if (source === 'paste') return api.post<ImportResult>('import', { ...request, input: text.trim() }, signal)

    const pdf = file ? await readPdf(file) : { storage: 'external', relative }
    signal.throwIfAborted()
    const citation = target ? { target: {
      id: target.id, expectedRevision: target.revision,
      ...(target.relinkSourceId && { sourceId: target.relinkSourceId }),
    } }
      : single && text.trim() ? { input: text.trim() } : {}
    const item = { ...request, ...citation, pdf, options: { layout, ocr: !!available && ocr } }
    // One PDF in memory at a time. Keep the launch receipt even on close so
    // a late job ID can be cancelled. The parent grant still guards the POST.
    return api.post<ImportResult>('import', { requestId: task.attempt, items: [item] })
  }

  async function run() {
    const signal = lifetime.current?.signal
    if (!signal || signal.aborted || running || empty || problem || mismatched) return
    const queue: Task[] = tasks.length ? tasks.slice() : (source === 'files' ? files : [undefined]).map(file => ({
      id: requestId(), attempt: requestId(), file,
    }))
    // A disconnected request may own the library's only live job, even
    // when an earlier file also failed. Resume it before any other retry.
    const order = [...queue.keys()]
    if (resume.current !== undefined) order.unshift(...order.splice(resume.current, 1))
    resume.current = undefined
    for (const index of order) {
      if (signal.aborted) return
      const task = queue[index]!
      if (task.receipts) continue
      setCurrent(index)
      queue[index] = { ...task, error: undefined }
      setTasks(queue.slice())
      try {
        // After a poll failure, resume the known job. After a transport
        // failure, replay the same envelope. Neither path resubmits a write.
        const result = job.current ?? await start(task, signal)
        if (signal.aborted) {
          if ('status' in result) void cancelJob(api, result)
          return
        }
        if ('items' in result) {
          if (!result.items?.length) throw new ApiError(503, null)
          queue[index] = { ...task, error: undefined, receipts: result.items }
        } else {
          job.current = result
          const route = 'jobs/' + encodeURIComponent(result.id)
          let latest: Job = result
          while (latest.status === 'running') {
            await beforePoll(signal)
            signal.throwIfAborted()
            latest = await api.get<Job>(route, signal)
            signal.throwIfAborted()
            if (latest.id !== result.id) throw new ApiError(503, null)
          }
          const { status, results } = latest
          job.current = undefined
          const row = results[0]
          if (status !== 'completed' || !row?.items?.length || row.error) {
            // A terminal envelope is cached by the server. Retry only the
            // failed item under a fresh envelope with its original write ID.
            queue[index] = {
              ...task, attempt: requestId(),
              error: status === 'completed' ? jobError(row?.error) : 'research.library.ingest.stopped',
            }
            if (status !== 'completed' || row?.error === 'FORBIDDEN') break
            continue
          }
          queue[index] = { ...task, error: undefined, receipts: row.items }
        }
        for (const item of queue[index]!.receipts!) changed.current.add(item.id)
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof ApiError && error.status === 403) {
          lifetime.current?.abort()
          setRevoked(true)
          return
        }
        queue[index] = { ...task, error: libraryError(error) }
        if (error instanceof ApiError && error.status === 404) job.current = undefined
        if (!job.current && error instanceof ApiError && [400, 413].includes(error.status)) continue
        resume.current = index
        break
      }
    }
    if (signal.aborted) return
    setTasks(queue)
    setCurrent(undefined)
    refresh()
  }

  function receipt(items: Receipts) {
    const created = items.filter(r => r.outcome === 'created').length
    const updated = items.filter(r => r.outcome === 'updated').length
    const unchanged = items.filter(r => r.outcome === 'unchanged').length
    const conflicts = items.filter(r => r.outcome === 'conflict').length
    const partial = items.filter(r => r.quality && r.quality !== 'text').length
    return (
      <>
        <p>{t('research.library.ingest.receipt', { created, updated, unchanged })}</p>
        {conflicts > 0 && <p>{t('research.library.ingest.conflicts', { count: conflicts })}</p>}
        {partial > 0 && <p>{t('research.library.ingest.incomplete', { count: partial })}</p>}
        {items.some(r => r.reparseSuggested) && <p>{t('research.library.ingest.reuse')}</p>}
      </>
    )
  }

  function edit() {
    resume.current = undefined
    setFiles(tasks.flatMap(task => !task.receipts && task.file ? [task.file] : []))
    setTasks([])
  }

  const choose = target ? t('research.library.ingest.choosePdf') : t('research.library.ingest.choose')
  const footer = (
    <>
      <Button variant="secondary" onClick={close}>
        {running && !revoked ? t('common.cancel') : t('common.close')}
      </Button>
      {!revoked && !running && failed && !job.current && (
        <Button variant="secondary" onClick={edit}>{t('research.library.ingest.edit')}</Button>
      )}
      {!revoked && (!tasks.length || running || failed) && (
        <Button loading={running} disabled={empty || !!problem || mismatched} onClick={() => void run()}
          aria-describedby={failed || problem && source === 'files' ? errorId : undefined}>
          {failed && !running ? t('common.retry') : title}
        </Button>
      )}
    </>
  )

  return (
    <Modal open title={title} typography="interface" onClose={close} footer={footer}>
      <div className="space-y-4 text-[13px] text-[var(--color-text-secondary)]">
        {revoked ? (
          <p role="alert">{t('research.library.unauthorized')}</p>
        ) : tasks.length ? (
          <>
            <div role="status" className="space-y-2">
              <p>{progress}</p>
              <Progress label={progress} value={100 * done / tasks.length} indeterminate={running && tasks.length === 1} />
              {running && <p>{t('research.library.ingest.running')}</p>}
            </div>
            <ul id={errorId} className="divide-y divide-[var(--color-outline)]">
              {tasks.map((task, i) => (
                <li key={task.id} className="py-2">
                  {task.file && <p className="truncate font-medium text-[var(--color-text-primary)]">{task.file.name}</p>}
                  {task.error ? <p role="alert" className="text-[var(--color-error)]">{t(task.error)}</p>
                    : task.receipts ? receipt(task.receipts)
                    : <p>{current === i ? t('common.loading') : t('research.library.ingest.waiting')}</p>}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            {target && <p className="truncate font-medium text-[var(--color-text-primary)]">{titleOf(target)}</p>}
            {target?.relinkSourceId ? (
              <div className="space-y-1 break-words">
                <span className="font-medium text-[var(--color-text-primary)]">{relink?.name}</span>
                <p>{t(relink ? 'research.library.relinkHint' : 'research.library.relinkMismatch')}
                  {relink?.options.layout && ' · ' + t('research.library.ingest.layout')}
                  {relink?.options.ocr && ' · ' + t('research.library.ingest.ocr')}
                </p>
              </div>
            ) : <SegmentedControl<Source>
              label={t('research.library.ingest.source')}
              layout="fill"
              size="sm"
              value={source}
              onChange={setSource}
              items={[
                { value: 'files', label: t('research.library.ingest.files') },
                ...(!target ? [{ value: 'paste' as const, label: t('research.library.ingest.paste') }] : []),
                { value: 'project', label: t('research.library.ingest.project') },
              ]}
            />}
            {source === 'files' && (
              <div className="space-y-2">
                <input ref={picker} type="file" hidden tabIndex={-1} aria-label={choose}
                  accept={target ? '.pdf' : '.pdf,.bib,.bibtex,.ris,.json'} multiple={!target}
                  onChange={event => {
                    setFiles(Array.from(event.currentTarget.files ?? []))
                    setText('')
                    event.currentTarget.value = ''
                  }}
                />
                <div {...drop.events} className={`flex flex-col items-center gap-2 rounded-[var(--radius-lg)] border border-dashed px-4 py-5 text-center ${drop.dragging
                  ? 'border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-on-brand-soft)]'
                  : 'border-[var(--color-outline)] bg-[var(--color-surface-container-low)]'}`}>
                  <Button variant="secondary" icon={<FolderOpen size={16} strokeWidth={1.75} aria-hidden />}
                    onClick={() => picker.current?.click()} aria-describedby={problem ? errorId : undefined}>
                    {choose}
                  </Button>
                  <p className="text-xs leading-5">{t('research.library.ingest.drop')}</p>
                </div>
                {!!files.length && (
                  <ul className="max-h-28 overflow-y-auto text-[var(--color-text-primary)]">
                    {files.map((file, index) => (
                      <li key={index} className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">{file.name}</span>
                        <IconButton size="sm" icon={<X size={14} strokeWidth={1.75} />}
                          label={t('attachments.remove', { name: file.name })}
                          onClick={() => { setFiles(files.filter((_, i) => i !== index)); setText('') }} />
                      </li>
                    ))}
                  </ul>
                )}
                {problem && <p id={errorId} role="alert" className="text-[var(--color-error)]">{t(problem)}</p>}
                {!target && <p>{t('research.library.ingest.types')}</p>}
                {hasPdf && <p>{t('research.library.ingest.managed')}</p>}
              </div>
            )}
            {source === 'project' && (
              <Input label={t('research.library.ingest.path')} value={path} autoComplete="off" spellCheck={false}
                hint={t('research.library.ingest.linked')} error={problem ? t(problem) : undefined}
                onChange={event => setPath(event.currentTarget.value)}
              />
            )}
            {!target && (single || source === 'paste') && (
              <TextArea label={single ? t('research.library.ingest.link') : t('research.library.ingest.text')}
                rows={single ? 2 : 6} value={text} onChange={event => setText(event.currentTarget.value)}
                spellCheck={false} autoComplete="off" hint={single ? undefined : t('research.library.ingest.textHint')}
              />
            )}
            {hasPdf && (
              <div className="space-y-3">
                <Checkbox label={t('research.library.ingest.layout')} checked={layout} disabled={!!relink && !relink.options.layout}
                  onChange={event => setLayout(event.currentTarget.checked)} />
                <Checkbox label={t('research.library.ingest.ocr')} checked={!!available && ocr} disabled={!available || !!relink && !relink.options.ocr}
                  description={available === undefined ? t('common.loading')
                    : available ? t('research.library.ingest.ocrHint') : t('research.library.ingest.noOcr')}
                  onChange={event => setOcr(event.currentTarget.checked)} />
              </div>
            )}
            <p className="text-xs">{t('research.library.ingest.offline')}</p>
          </>
        )}
      </div>
    </Modal>
  )
}
