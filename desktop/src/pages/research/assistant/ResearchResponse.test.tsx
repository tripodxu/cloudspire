import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ensureLocaleLoaded } from '@/i18n'
import { report, view } from '@/pages/research/brainstorm/report.fixture'
import type { ResearchDatasetMetadata } from '@/lib/desktopHost/researchDataset'
import { useSettingsStore } from '@/stores/settingsStore'
import { inspectTable } from '../../../../../src/tools/ResearchStudyTool/columns'
import { clearResearch, startResearch, useResearchChannel } from './channel'
import { planResearch } from './intent'
import { inspectLocalTable } from './localTable'
import ResearchResponse from './ResearchResponse'
import type { BoundRun, Progress, ResearchSession } from './run'

// Keep the real routing, channel and embedded report. Only the worker that
// reads files, contacts providers and watches the session is replaced.
const { execute, release } = vi.hoisted(() => ({
  execute: vi.fn<ResearchSession['run']>(),
  release: vi.fn(async () => {}),
}))
vi.mock('./run', () => ({
  assistantError: (error: Error) => error.message,
  ResearchSession: class {
    run = execute
    close = release
    hasFolderSelection = true
    client = {}
    selection = { recent: [] }
  },
}))

const paper = 'D:\\Private studies\\rainfall.pdf'
const loaded = { titles: ['Rainfall', 'Orography'], readable: 1, repositories: [], incomplete: false }

function show(text: string, enabled = true) {
  const request = planResearch({ text, enabled, workDir: '/project', attachments: [], reuse: false })
  if (request?.type !== 'local') throw new Error('Expected a local research turn')
  startResearch('chat', { request, language: 'en' })
  return render(<ResearchResponse sessionId="chat" />)
}

function ready(result: Partial<Progress>) {
  execute.mockImplementationOnce(async (_request, _locale, _target, update) => {
    update({ stage: 'ready', runs: [], ...result })
  })
}

beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
})

afterEach(() => {
  cleanup()
  clearResearch('chat')
  execute.mockReset()
  release.mockClear()
})

const inventory: ResearchDatasetMetadata = {
  format: 'CDF-2', status: 'ok',
  dimensions: [{ name: 'time', size: 12, unlimited: true }, { name: 'sensor', size: 4, unlimited: false }],
  variables: Array.from({ length: 9 }, (_, i) => ({
    name: 'reading_' + i, type: 'float', dimensions: ['time', 'sensor'], units: i ? 'V' : 'mV',
  })),
  time: {
    source: 'coordinate', variable: 'time', units: 'hours since 2008-01-01', calendar: 'gregorian',
    start: '2008-01-01T00:00:00.000Z', end: '2008-02-02T00:00:00.000Z',
  },
}

function showDataset(metadata: ResearchDatasetMetadata) {
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: false,
    progress: { stage: 'ready', runs: [], dataset: { name: 'D:\\private\\instrument.nc', metadata } },
  } })
  return render(<ResearchResponse sessionId="chat" />)
}

it.each([true, false])('shows the focused inventory field and the limits of a local lookup (header %s)', async header => {
  const fields = Array.from({ length: 32 }, (_, i) => 'field_' + i)
  ready(header ? { tableHeader: { name: 'data.csv', fields } }
    : { dataset: { name: 'data.nc', metadata: inventory } })
  const { container } = show(header ? 'Only show column names\nD:\\private\\data.csv' : 'D:\\private\\data.nc', false)
  const field = header ? 'field_31' : 'reading_8'
  expect(await screen.findByText(field)).not.toBeVisible()
  const text = 'What is the mean of ' + field + '?'
  const request = planResearch({
    text, enabled: false, workDir: '/project', attachments: [], reuse: false,
    pendingInventory: header ? fields : inventory.variables.map(variable => variable.name),
  })
  if (request?.type !== 'local') throw new Error('Expected a local inventory lookup')
  act(() => { expect(startResearch('chat', { request, language: 'en' })).toBe(true) })
  expect(screen.getByText(text)).toBeVisible()
  expect(screen.getByText(field)).toBeVisible()
  expect(screen.getByText(header ? /no data rows were read/i : /cannot confirm measurement values/i)).toBeVisible()
  if (!header) expect(screen.getByText(field).closest('li')).toHaveTextContent(/time × sensor.*V/)
  fireEvent.click(screen.getByText(header ? /more columns/i : /more variables/i))
  expect(screen.getByText(header ? 'field_0' : 'reading_0')).toBeVisible()
  expect(container).not.toHaveTextContent('private')
  expect(execute).toHaveBeenCalledTimes(1)
})

it('distinguishes a visible unmatched lead from a partial scan or a confirmed hit', async () => {
  ready({ folder: { entries: [], more: false, coverage: {
    directories: 1, scanned: 3, skipped: 0, candidates: 3, truncated: false,
  }, resources: [
    { name: 'wind.py', kind: 'code', size: 44, matched: ['wind'] },
    { name: 'note.md', kind: 'note', size: 55, matched: [], fallback: true },
  ] } })
  show('Find resources about wind in ./work')
  const row = await screen.findByText('note.md')
  expect(row.closest('li')).toHaveTextContent(/No topic match/i)
  expect(screen.getByText('wind.py').closest('li')).not.toHaveTextContent(/No topic match/i)
  expect(screen.queryByText(/Partial list/i)).toBeNull()
})

it('shows discovery coverage, relative names, matching terms and a truncated selection without opening code', () => {
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: true, progress: {
      stage: 'ready', runs: [], folder: {
        more: true, coverage: { directories: 4, candidates: 9, scanned: 22, skipped: 6, truncated: true },
        resources: [
          { name: 'src/rain.py', kind: 'code', size: 45, title: 'Compare stations', matched: ['rain'] },
          { name: 'failed/results.md', kind: 'analysis', size: 33, title: 'Null finding', matched: [] },
          { name: 'east/obs.csv', kind: 'table', size: 102, matched: [] },
          { name: 'west/obs.csv', kind: 'table', size: 94, matched: [] },
        ],
        entries: ['east/obs.csv', 'west/obs.csv'].map(name => ({ name, kind: 'table', fields: ['time', 'rain'] })),
      },
    },
  } })
  const { container } = render(<ResearchResponse sessionId="chat" />)
  expect(screen.getByRole('heading', { name: 'Folder resources' })).toBeVisible()
  expect(screen.getByText(/4 folders.*22 entries checked/)).toBeVisible()
  expect(screen.getByText(/Partial list/)).toBeVisible()
  expect(screen.getByText(/Matched rain/)).toBeVisible()
  expect(screen.getByText('src/rain.py')).toBeVisible()
  expect(screen.getByText('Null finding')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'east/obs.csv' })).toBeVisible()
  expect(screen.getByRole('heading', { name: 'west/obs.csv' })).toBeVisible()
  expect(container).not.toHaveTextContent(/first 4 data files|top-level data files/i)
  expect(screen.queryByRole('button', { name: /run|execute/i })).toBeNull()
})

const listing: NonNullable<Progress['folder']> = {
  entries: [], more: false, coverage: { directories: 3, scanned: 7, skipped: 1, candidates: 6, truncated: false },
  resources: [
    { name: 'paper.pdf', kind: 'paper', size: 100, matched: ['rain'] },
    { name: 'east/report.md', kind: 'analysis', size: 12, matched: ['rain'] },
    { name: 'west/report.md', kind: 'analysis', size: 55, matched: ['rain'] },
    { name: 'east/notes.txt', kind: 'note', size: 48, matched: ['rain'] },
    { name: 'west/notes.txt', kind: 'note', size: 21, matched: ['rain'] },
    { name: 'src/filter.py', kind: 'code', size: 570, matched: ['rain'] },
  ],
}

it('shows located lines ahead of metadata-only candidates, keeping code and links inert', () => {
  const source = '  # rain <img src=x> [data](https://example.org) <script>void 0</script>'
  const items = [
    { name: 'west/report.md', text: '## [Rain](file:///local)', line: 7, truncated: false },
    { name: 'west/notes.txt', text: 'Rain under a bridge', line: 12, truncated: false },
    { name: 'src/filter.py', text: source, line: 301, truncated: true },
  ]
  useResearchChannel.setState({ active: { sessionId: 'chat', enabled: true, progress: {
    stage: 'ready', runs: [], folder: { ...listing, reading: { items, unavailable: 1, unmatched: false, missed: 1 } },
  } } })
  const { container } = render(<ResearchResponse sessionId="chat" />)
  expect(screen.getByRole('heading', { name: /File excerpts.*3/ })).toBeVisible()
  expect(screen.getByText(/No scripts were run/i)).toBeVisible()
  expect(screen.getByText(/verify.*context/i)).toBeVisible()
  expect(screen.getByText(/no match in the preview.*1/i)).toBeVisible()
  expect(screen.getByText(/unavailable.*1.*changed.*restricted/i)).toBeVisible()
  for (const item of items) {
    const label = screen.getByText(item.name)
    expect(label).toBeVisible()
    const row = label.closest('li')!
    expect(row).toHaveTextContent('Line ' + item.line)
    expect(row.querySelector('blockquote')?.textContent).toBe(item.text)
    expect(!!row.textContent?.includes('Partial preview')).toBe(item.truncated)
  }
  expect(container.querySelector('blockquote code')?.textContent).toBe(source)
  expect(container.querySelector('a, img, script, iframe, textarea, input')).toBeNull()
  expect(screen.queryByText(/Read the papers you found/)).toBeNull()
  expect(screen.getByText('east/report.md')).not.toBeVisible()
  expect(screen.getByText('paper.pdf')).not.toBeVisible()
  fireEvent.click(screen.getByText(/Show 3 more files/))
  expect(screen.getByText('paper.pdf')).toBeVisible()
  expect(screen.getByText('east/report.md')).toBeVisible()
  expect(screen.getByText('east/report.md').closest('li')?.querySelector('blockquote')).toBeNull()
})

it('distinguishes an empty reading scope from previews with no match and an available PDF reading', () => {
  const display = (unmatched: boolean, missed: number, paperReading?: Progress['paperReading']) => useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: true, progress: { stage: 'ready', runs: [], paperReading, folder: {
      ...listing, reading: { items: [], unavailable: 0, unmatched, missed },
    } },
  } })
  display(true, 0)
  render(<ResearchResponse sessionId="chat" />)
  expect(screen.getByText(/No listed files matched this reading request/)).toBeVisible()
  expect(screen.queryByText(/no match in the preview/i)).toBeNull()
  act(() => { display(false, 2) })
  expect(screen.queryByText(/No listed files matched/)).toBeNull()
  expect(screen.getByText(/no match in the preview.*2/i)).toBeVisible()
  act(() => { display(false, 0, { incomplete: false, papers: [{ title: 'Paper', items: [
    { text: 'Rainfall was measured hourly.', section: 'methods', page: 2, paragraph: 3, ocr: false },
  ] }] }) })
  expect(screen.getByText('Rainfall was measured hourly.')).toBeVisible()
  expect(screen.queryByText(/no match in the preview|No listed files matched|File excerpts/i)).toBeNull()
})

it('does not promote a fallback filename to a confirmed topical match in a later list', async () => {
  ready({ folder: { ...listing, resources: [
    { name: 'drought.py', kind: 'code', size: 100, fallback: true, matched: [] },
    { name: 'rain.pdf', kind: 'paper', size: 88, matched: ['rain'] },
  ] } })
  const { container } = show('Find papers and scripts about rainfall in ./field.')
  expect(await screen.findByText('drought.py')).toBeVisible()
  const request = planResearch({ text: 'List the scripts about drought you found', enabled: true,
    workDir: '/project', attachments: [], reuse: false, pendingFolder: true, pendingResources: true })
  if (request?.type !== 'local' || !request.inventoryFollowUp) throw Error('Expected a local listing')
  act(() => { expect(startResearch('chat', { request, language: 'en' })).toBe(true) })
  expect(container).not.toHaveTextContent(/drought\.py|rain\.pdf/)
  expect(screen.getByText(/No listed file matches this request/i)).toBeVisible()
  expect(execute).toHaveBeenCalledTimes(1)
})

it('filters a metadata follow-up within the current folder without rerunning a worker or showing earlier evidence', async () => {
  const folder = {
    ...listing, coverage: { ...listing.coverage!, scanned: 10, candidates: 8 },
    resources: [...listing.resources!,
      { name: 'model/drought.py', kind: 'code' as const, size: 88, matched: [] },
      { name: 'readings.csv', kind: 'table' as const, size: 140, matched: [] },
    ],
    entries: [{ name: 'readings.csv', kind: 'table' as const, fields: ['private_header'] }],
    reading: { items: [{ name: 'src/filter.py', line: 8, text: 'Earlier script excerpt', truncated: false }],
      unavailable: 0, unmatched: false, missed: 0 },
  }
  ready({ folder, loaded, model: 'Earlier model', tables: [
    { name: 'previous.csv', ...inspectLocalTable('time,forecast,obs\n1,3,1\n2,6,3', '检验假设') },
  ], paperReading: { incomplete: false, papers: [{ title: 'Paper', items: [
    { text: 'Earlier PDF excerpt', section: 'methods', page: 3, paragraph: 2, ocr: false },
  ] }] } })
  const { container } = show('Find papers and scripts in ./field.')
  expect(await screen.findByText('Earlier script excerpt')).toBeVisible()
  expect(screen.getByText('Earlier PDF excerpt')).toBeVisible()
  function list(text: string) {
    const request = planResearch({ text, enabled: true, workDir: '/project', attachments: [], reuse: false,
      pendingFolder: true, pendingResources: true, pendingInventory: ['private_header'] })
    if (request?.type !== 'local' || !request.inventoryFollowUp) throw Error('Expected a local listing')
    act(() => { expect(startResearch('chat', { request, language: 'en' })).toBe(true) })
    expect(screen.getByText(text)).toBeVisible()
    expect(container).not.toHaveTextContent(/Earlier|previous\.csv|Orography|private_header|No data rows|cannot confirm measurement/i)
  }
  list('刚才查到了哪些论文？')
  expect(screen.getByText('paper.pdf')).toBeVisible()
  expect(container).not.toHaveTextContent(/\.py|\.csv|\.md|\.txt|Read the papers you found/i)
  list('just list the scripts you found')
  expect(screen.getByText('src/filter.py')).toBeVisible()
  expect(screen.getByText('model/drought.py')).toBeVisible()
  expect(screen.queryByText('paper.pdf')).toBeNull()
  list('List the scripts about drought you found')
  expect(screen.getByText('model/drought.py')).toBeVisible()
  expect(screen.queryByText('src/filter.py')).toBeNull()
  list('List the scripts about hail you found')
  expect(container).not.toHaveTextContent(/\.py|\.pdf|\.txt|\.csv|\.md/i)
  expect(screen.getByText(/10 entries checked/)).toBeVisible()
  expect(execute).toHaveBeenCalledTimes(1)
  expect(useResearchChannel.getState().active?.progress?.folder).toBe(folder)
})

it.each([
  ['zh', '读刚才找到的论文'], ['zh-TW', '讀剛才找到的論文'], ['en', 'Read the papers you found'],
  ['jp', 'Read the papers you found'], ['kr', 'Read the papers you found'],
] as const)('offers a usable same-composer reading example only for matched papers in %s', async (locale, example) => {
  await ensureLocaleLoaded(locale)
  useSettingsStore.setState({ locale })
  ready({ folder: listing })
  show('请帮我查找 D:/实验 资料 中的论文')
  expect(await screen.findByText(new RegExp(example))).toBeVisible()
  expect(planResearch({ text: example, enabled: true, workDir: '/project', attachments: [], reuse: false,
    pendingFolder: true, pendingResources: true, pendingInventory: [] })).toMatchObject({
    type: 'local', resourceFollowUp: true, localOnly: true,
  })
  const active = useResearchChannel.getState().active!
  act(() => { useResearchChannel.setState({ active: { ...active, progress: {
    stage: 'ready', runs: [], folder: { ...listing, resources: listing.resources!.map(row => ({ ...row, matched: [] })) },
  } } }) })
  expect(screen.queryByText(new RegExp(example))).toBeNull()
})

it('keeps a limited folder inventory beside paper excerpts and isolates an unreadable file', () => {
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: false, progress: {
      stage: 'ready', runs: [], folder: { more: true, entries: [
        { kind: 'table', name: 'D:\\private\\sensor.csv', fields: ['time', 'speed'] },
        { kind: 'unavailable', name: '/private/broken.tsv' },
        { kind: 'dataset', name: '/private/series.nc', metadata: inventory },
        { kind: 'table', name: '/private/control.tsv', fields: ['station', 'period', 'value'] },
      ] },
      paperReading: { incomplete: false, papers: [{ title: 'Methods', items: [
        { text: 'Sensor placement', section: 'methods', page: 3, paragraph: 2, ocr: false },
      ] }] },
    },
  } })
  const { container } = render(<ResearchResponse sessionId="chat" />)
  expect(screen.getByRole('heading', { name: 'Local dataset inventory' })).toBeVisible()
  expect(screen.getByText(/first 4 data files/i)).toHaveTextContent(/incomplete/i)
  expect(screen.getByText(/top-level data files/i)).toHaveTextContent(/column names/i)
  expect(screen.getByRole('heading', { name: 'sensor.csv' })).toBeVisible()
  expect(screen.getByText('speed')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'broken.tsv' }).parentElement).toHaveTextContent(/unavailable/i)
  expect(screen.getByRole('heading', { name: 'series.nc' })).toBeVisible()
  expect(screen.getByText('reading_0')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'control.tsv' })).toBeVisible()
  expect(screen.getByText('3 columns')).toBeVisible()
  expect(screen.getByText('Sensor placement').closest('figure')).toHaveTextContent('Page 3 · ¶ 2')
  expect(container).not.toHaveTextContent(/private|RMSE|MAE|mean |Saved to the local library/i)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('shows a missing paper text notice alongside usable folder fields', () => {
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: true, progress: {
      stage: 'ready', runs: [], loaded: { ...loaded, titles: ['Scan'], readable: 0 },
      folder: { more: false, entries: [{ kind: 'table', name: 'obs.csv', fields: ['ts', 'signal'] }] },
    },
  } })
  render(<ResearchResponse sessionId="chat" />)
  expect(screen.getByText(/No verifiable text is available/)).toBeVisible()
  expect(screen.getByText('signal')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('lets each dataset expand independently and leaves a format failure visible', () => {
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: false, progress: {
      stage: 'ready', runs: [], folder: { more: false, entries: [
        { kind: 'dataset', name: '/private/one.nc', metadata: inventory },
        { kind: 'dataset', name: '/private/two.nc', metadata: {
          ...inventory, status: 'partial', variables: [{ name: 'probe', dimensions: [], type: 'int' }],
        } },
        { kind: 'dataset', name: '/private/problem.nc', metadata: { ...inventory, status: 'invalid' } },
      ] },
    },
  } })
  const { container } = render(<ResearchResponse sessionId="chat" />)
  const summaries = container.querySelectorAll('details > summary')
  const second = Array.from(summaries).find(node => node.textContent?.includes('two.nc'))!
  expect(second).toBeVisible()
  expect(second).toHaveTextContent(/variables.*1.*partial inventory/i)
  expect(screen.getByText('probe')).not.toBeVisible()
  expect(screen.getByText(/damaged or incomplete/i)).toBeVisible()
  fireEvent.click(second)
  expect(screen.getByText('probe')).toBeVisible()
  expect(screen.getByText('reading_0')).not.toBeVisible()
  fireEvent.click(second)
  expect(screen.getByText('probe')).not.toBeVisible()
  expect(container).not.toHaveTextContent('private')
})

it.each([false, true])('shows a falsifiable proposal on request only for the active table header (innovation %s)', enabled => {
  const source = { kind: 'table' as const, name: 'wind.csv', fields: ['time', 'forecast', 'obs'] }
  const progress: Progress = { stage: 'ready', runs: [], folder: { more: false, entries: [source] } }
  const worker = {
    folderHypothesis: { source, reference: 'obs', estimate: 'forecast' }, close: release,
  } as unknown as ResearchSession
  useResearchChannel.setState({ active: { sessionId: 'chat', enabled, progress, worker } })
  const { container } = render(<ResearchResponse sessionId="chat" />)
  const heading = () => screen.queryByRole('heading', { name: 'Hypothesis to test' })
  expect(heading()).toBeNull()
  const ask = (text: string) => {
    const request = planResearch({
      text, enabled, workDir: '/project', attachments: [], reuse: false, pendingInventory: source.fields, pendingFolder: true,
    })
    if (request?.type !== 'local' || !request.inventoryFollowUp) throw new Error('Expected a local header question')
    act(() => { expect(startResearch('chat', { request, language: 'en' })).toBe(true) })
  }
  ask('提出假设')
  expect(heading()).toBeVisible()
  expect(container).toHaveTextContent('forecast − obs')
  expect(container).toHaveTextContent(/zero.*remove.*sign/i)
  expect(container).toHaveTextContent(/fewer than two/i)
  expect(screen.getByText('Test the hypothesis')).toBeVisible()
  expect(screen.getByText(/no data rows were read/i)).toBeVisible()
  expect(screen.queryByText('RMSE')).toBeNull()
  for (const text of ['只看前 2 行，提出假设', '有哪些字段？', '给这个目录做研究']) {
    ask(text)
    expect(heading()).toBeNull()
  }
  ask('Propose a testable hypothesis')
  expect(heading()).toBeVisible()
  act(() => useResearchChannel.setState(({ active }) => ({ active: {
    ...active!, progress: { ...progress, folder: { more: false, entries: [{ ...source }] } },
  } })))
  expect(heading()).toBeNull()
  expect(execute).not.toHaveBeenCalled()
})

it('distinguishes a header proposal, its tested bytes and a paper excerpt from an unrelated paper', () => {
  const source = { kind: 'table' as const, name: 'wind.csv', fields: ['time', 'forecast', 'obs'] }
  const proposal = { source, reference: 'obs', estimate: 'forecast', headerVersion: 'a'.repeat(64) }
  const request = planResearch({
    text: '结合论文和表格提出可检验的假设', enabled: false, workDir: '/project', reuse: false,
    attachments: [{ path: '/private', isDirectory: true }],
  })
  if (request?.type !== 'local') throw new Error('Expected a local folder')
  const worker = { folderHypothesis: proposal, close: release } as unknown as ResearchSession
  useResearchChannel.setState({ active: { sessionId: 'chat', enabled: false, worker, turn: { request, language: 'en' },
    progress: { stage: 'ready', runs: [], folder: { more: false, entries: [source], paperNames: ['wind.pdf', 'other.pdf'] } },
  } })
  const { container } = render(<ResearchResponse sessionId="chat" />)
  expect(screen.getByText('wind.pdf')).toBeVisible()
  expect(screen.getByText(/PDF.*file names only/i)).toBeVisible()
  expect(screen.getByText(/read.*table.*PDFs.*locally/i)).toBeVisible()
  expect(container).toHaveTextContent(proposal.headerVersion)
  expect(container).not.toHaveTextContent('RMSE')
  const text = 'The mean difference between forecast and obs was positive.'
  act(() => useResearchChannel.setState(({ active }) => ({ active: {
    ...active!, progress: {
      stage: 'ready', runs: [], loaded: { ...loaded, titles: ['Wind', 'Other'], readable: 2 },
      tables: [{ name: 'wind.csv', ...inspectLocalTable('time,forecast,obs\n1,3,1\n2,6,3', '检验假设') }],
      folderStudy: { proposal, tableVersion: 'b'.repeat(64) },
      paperReading: { incomplete: false, papers: [
        { title: 'Wind', version: 'c'.repeat(64), items: [{ text, page: 7, paragraph: 3, section: 'results', ocr: false }] },
        { title: 'Other', version: 'd'.repeat(64), items: [] },
      ] },
    },
  } })))
  expect(screen.getByRole('heading', { name: 'Hypothesis from the table header' })).toBeVisible()
  expect(screen.queryByText('Test the hypothesis')).toBeNull()
  expect(screen.getByText('The sample supports the hypothesis.')).toBeVisible()
  expect(screen.getByText(text).closest('figure')).toHaveTextContent(/Wind.*7.*3/)
  expect(screen.getByText(text).closest('figure')).toHaveTextContent('c'.repeat(64))
  expect(screen.getByText(/No matching passage/i).parentElement).toHaveTextContent('Other')
  for (const c of 'abcd') expect(container).toHaveTextContent(c.repeat(64))
  expect(container).not.toHaveTextContent('/private')
})

it.each([false, true])('focuses a folder lookup on the same local snapshot without reading rows (innovation %s)', enabled => {
  const fields = Array.from({ length: 20 }, (_, i) => 'field_' + i)
  const progress: Progress = { stage: 'ready', runs: [], folder: { more: false, entries: [
    { kind: 'table', name: '/private/header.csv', fields },
    { kind: 'dataset', name: '/private/other.nc', metadata: {
      ...inventory, variables: [{ name: 'other_sensor', dimensions: [], type: 'float' }],
    } },
    { kind: 'dataset', name: 'D:\\private\\source.nc', metadata: inventory },
  ] } }
  useResearchChannel.setState({ active: { sessionId: 'chat', enabled, progress } })
  const { container } = render(<ResearchResponse sessionId="chat" />)
  expect(screen.getByText('field_19')).not.toBeVisible()
  expect(screen.getByText('reading_8')).not.toBeVisible()
  const request = planResearch({
    text: 'Compare the units of field_19 and reading_8', enabled, workDir: '/project',
    attachments: [], reuse: false, pendingInventory: [...fields, 'reading_8'],
  })
  if (request?.type !== 'local' || !request.inventoryFollowUp) throw new Error('Expected an inventory follow-up')
  act(() => useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled, progress, turn: { request, language: 'en' },
  } }))
  expect(screen.getByText('field_19')).toBeVisible()
  expect(screen.getByText('reading_8')).toBeVisible()
  expect(screen.getByText('other_sensor')).not.toBeVisible()
  expect(screen.getByText('reading_8').closest('li')).toHaveTextContent(/time × sensor.*V/)
  expect(screen.getByText(/cannot confirm measurement values/i)).toBeVisible()
  expect(screen.queryByText(/first 4 data files/i)).toBeNull()
  expect(screen.getByText('field_0')).not.toBeVisible()
  fireEvent.click(screen.getByText(/more columns/i))
  expect(screen.getByText('field_0')).toBeVisible()
  expect(container).not.toHaveTextContent('private')
  expect(execute).not.toHaveBeenCalled()
})

it('shows all labels and the column count for a small header without paths or row statistics', async () => {
  ready({ tableHeader: { name: 'data.csv', fields: ['observed', 'predicted', '站号'] } })
  const { container } = show('Only show the column names\nD:\\private\\data.csv', false)
  expect(await screen.findByRole('heading', { name: 'data.csv' })).toBeVisible()
  expect(screen.getAllByRole('listitem').map(row => row.textContent)).toEqual(['observed', 'predicted', '站号'])
  expect(screen.getByText(/nothing was uploaded/i)).toBeVisible()
  expect(screen.getByText('3 columns')).toBeVisible()
  expect(container.querySelector('details')).toBeNull()
  expect(container).not.toHaveTextContent(/private|missing|average|rows|MAE|RMSE/i)
})

it('preserves the order of a wide header while expanding and collapsing the remaining labels in place', async () => {
  const fields = Array.from({ length: 174 }, (_, index) => 'field_' + (index + 1))
  fields[15] = 'very_long_label_'.repeat(32)
  fields[16] = '温度, "A"'
  ready({ tableHeader: { name: 'D:\\private\\instruments.csv', fields } })
  const { container } = show('Only show the column names\nD:\\private\\instruments.csv')
  expect(await screen.findByRole('heading', { name: 'instruments.csv' })).toBeVisible()
  expect(screen.getByText('174 columns')).toBeVisible()
  const more = screen.getByText(/more columns.*158/i)
  expect(more.tagName).toBe('SUMMARY')
  expect(screen.getByText(fields[15]!)).toBeVisible()
  expect(screen.getByText(fields[16]!)).not.toBeVisible()
  expect(screen.getByText(fields[173]!)).not.toBeVisible()
  fireEvent.click(more)
  expect(screen.getAllByRole('listitem').map(label => label.textContent)).toEqual(fields)
  expect(screen.getByText(fields[16]!)).toBeVisible()
  expect(screen.getByText(fields[173]!)).toBeVisible()
  fireEvent.click(more)
  expect(screen.getByText(fields[16]!)).not.toBeVisible()
  expect(screen.getByText(fields[15]!)).toBeVisible()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(container).not.toHaveTextContent(/private|missing|average|rows|MAE|RMSE/i)
  expect(execute).toHaveBeenCalledTimes(1)
})

it('shows dataset coordinate extrema, dimensions and collapsible variable units without exposing the local path', () => {
  const { container } = showDataset(inventory)
  expect(screen.getByRole('heading', { name: 'Local dataset inventory' })).toBeVisible()
  expect(screen.getByRole('heading', { name: 'instrument.nc' })).toBeVisible()
  expect(container).not.toHaveTextContent('private')
  expect(container).toHaveTextContent('CDF-2')
  expect(container).toHaveTextContent(/time\s*12.*unlimited/i)
  expect(container).toHaveTextContent(/sensor\s*4/i)
  expect(screen.getByText(/time coordinate extrema/i)).toBeVisible()
  expect(screen.getByText(/continuous coverage/i)).toBeVisible()
  expect(screen.getByText('2008-01-01T00:00:00.000Z')).toBeVisible()
  expect(screen.getByText('2008-02-02T00:00:00.000Z')).toBeVisible()
  expect(screen.getByText('gregorian')).toBeVisible()
  expect(screen.getByText('mV')).toBeVisible()
  expect(screen.getByText('reading_0')).toBeVisible()
  const more = screen.getByText(/more variables/i)
  expect(screen.getByText('reading_8')).not.toBeVisible()
  fireEvent.click(more)
  expect(screen.getByText('reading_8')).toBeVisible()
  fireEvent.click(more)
  expect(screen.getByText('reading_8')).not.toBeVisible()
  expect(screen.getByText(/nothing was uploaded/i)).toBeVisible()
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('labels a dataset declaration as unverified and retains the stated offset without claiming coordinate checks', () => {
  const start = '2008-01-01T01:00:00+01:00'
  showDataset({ ...inventory, status: 'partial', variables: [
    { name: 'instrument_id', type: 'int', dimensions: [] },
  ], time: { source: 'declared', reason: 'ambiguous', start, end: '2008-02-02T00:00:00Z' } })
  expect(screen.getByText(/partial inventory/i)).toBeVisible()
  expect(screen.getByText(/file-declared.*unverified/i)).toBeVisible()
  expect(screen.getByText(/multiple possible time/i)).toBeVisible()
  expect(screen.getByText(start)).toBeVisible()
  expect(screen.getByText(/unit unavailable/i)).toBeVisible()
  expect(screen.getByText(/scalar/i)).toBeVisible()
  expect(screen.queryByText(/time coordinate extrema/i)).toBeNull()
})

it.each([
  ['absent', /no time coordinate/i], ['ambiguous', /multiple possible time/i],
  ['unsupported', /time encoding/i], ['limit', /time axis exceeds/i], ['incomplete', /incomplete or invalid/i],
] as const)('explains an unknown dataset time range (%s) without suggesting field coverage', (reason, message) => {
  showDataset({ ...inventory, status: 'partial', time: { source: 'unknown', reason } })
  expect(screen.getByText(/time range unknown/i)).toBeVisible()
  expect(screen.getByText(message)).toBeVisible()
  expect(screen.queryByText(/file-declared|time coordinate extrema/i)).toBeNull()
})

it.each([
  ['unsupported', /format or variant/i], ['invalid', /damaged or incomplete/i], ['limit', /file exceeds/i],
] as const)('distinguishes a dataset inspection failure (%s) and hides unusable metadata', (status, message) => {
  showDataset({ ...inventory, format: status === 'unsupported' ? 'HDF5' : 'CDF-1', status })
  expect(screen.getByText(message)).toBeVisible()
  expect(screen.getByText(status === 'unsupported' ? 'HDF5' : 'CDF-1')).toBeVisible()
  expect(screen.queryByText('reading_0')).toBeNull()
  expect(screen.queryByText('2008-01-01T00:00:00.000Z')).toBeNull()
})

it('keeps a local dataset path out of both the loading state and the read error', async () => {
  ready({ error: 'research.assistant.datasetError' })
  const { container } = show('Inspect D:\\private\\instrument.nc', false)
  expect(screen.getByRole('heading', { name: 'Local dataset inventory' })).toBeVisible()
  expect(container).not.toHaveTextContent('private')
  expect(await screen.findByRole('alert')).toHaveTextContent(/local path and permissions/i)
  expect(container).not.toHaveTextContent('private')
  expect(screen.queryByText(/Saved to the local library/)).toBeNull()
})

it('shows two forecasts on the same rows and the first influential source row', async () => {
  const question = 'Compare MAE of candidate and baseline against obs'
  const result = inspectLocalTable('obs,baseline,candidate\n1,NA,3\n0,5,1\n0,1,3', question)
  ready({ tables: [{ name: 'readings.csv', ...result }] })
  const { container } = show('D:\\private\\readings.csv\n' + question, false)
  expect(await screen.findByText(/2 of 3 rows.*1 missing/i)).toBeVisible()
  expect(screen.getByRole('rowheader', { name: 'baseline' }).closest('tr')).toHaveTextContent(/3.*3\.60555/)
  expect(screen.getByRole('rowheader', { name: 'candidate' }).closest('tr')).toHaveTextContent(/2.*2\.23607/)
  expect(screen.getByText(/candidate has lower MAE on these rows/i)).toBeVisible()
  expect(screen.getByText(/data row 2/i)).toBeVisible()
  fireEvent.click(screen.getByText(/smaller absolute error/i))
  expect(screen.getByText(/1 positive.*1 negative/i)).toBeVisible()
  expect(screen.getByText(/independent evidence/i)).toBeVisible()
  expect(container).not.toHaveTextContent(/private|Pearson|Saved to the local library|MSE skill|lower MSE/i)
})

it.each([
  ['0,0,1\n1,1,1', /baseline has lower MAE/i, /0 positive.*1 negative.*1 zero/i],
  ['0,0,0\n1,1,1', /same MAE/i, /0 positive.*0 negative.*2 zero/i],
  ['1,1,1', /same MAE/i, /only one common row/i],
] as const)('keeps MAE defined for a perfect baseline on %s', async (rows, direction, deletion) => {
  const question = 'Compare MAE of candidate and baseline against obs'
  const result = inspectLocalTable('obs,baseline,candidate\n' + rows, question)
  ready({ tables: [{ name: 'summary.csv', ...result }] })
  const { container } = show('D:\\private\\summary.csv\n' + question)
  expect(await screen.findByText(direction)).toBeVisible()
  fireEvent.click(screen.getByText(/smaller absolute error/i))
  expect(screen.getByText(deletion)).toBeVisible()
  expect(container).not.toHaveTextContent(/undefined|MSE skill/i)
})

it('distinguishes a perfect baseline from zero skill and suppresses unrelated column means', async () => {
  const question = 'Compare candidate and baseline RMSE against obs'
  const result = inspectLocalTable('obs,baseline,candidate,other\n0,0,4,88761', question)
  ready({ tables: [{ name: 'summary.csv', ...result }] })
  const { container } = show('D:\\private\\summary.csv\n' + question)
  expect(await screen.findByText(/baseline is perfect.*undefined/i)).toBeVisible()
  expect(screen.getByText(/baseline has lower RMSE on these rows/i)).toBeVisible()
  fireEvent.click(screen.getByText(/smaller absolute error/i))
  expect(screen.getByText(/only one common row/i)).toBeVisible()
  expect(container).not.toHaveTextContent(/88761|MSE skill 0|private/i)
})

it('keeps the deletion check and its limits next to the actual raw pairs', async () => {
  const { inspectLocalTable } = await import('./localTable')
  const table = inspectLocalTable('obs,sim\n1,6\n3,1\n4,2\n1,3', '提出假设并复核')
  ready({ tables: [{ name: 'record.csv', ...table }] })
  show('提出假设并复核\nD:\\record.csv', true)
  expect(await screen.findByText(/one pair can change/i)).toBeVisible()
  const verify = screen.getByText(/recalculated on the same rows/i)
  fireEvent.click(verify)
  expect(screen.getByText(/first 2 pairs/i)).toHaveTextContent('3.5')
  expect(screen.getByText(/last 2 pairs/i)).toHaveTextContent('MAE 2')
  expect(screen.getByText(/no independent sample/i)).toBeVisible()
})

it('shows the subtraction direction, sample support and limitations locally before opening a model workspace', async () => {
  const { inspectLocalTable } = await import('./localTable')
  ready({ tables: [
    { name: 'a.csv', ...inspectLocalTable('time,obs,sim\nprivate1,10,11\nprivate2,,9\nprivate3,9,12', 'Compare obs and sim') },
    { name: 'b.csv', ...inspectLocalTable('x,y,z\n1,2,3', 'Compare columns') },
  ] })
  show('Compare obs and sim\nD:\\a.csv\nD:\\b.csv', false)
  expect(await screen.findByRole('heading', { name: 'a.csv' })).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Local table analysis' })).toBeVisible()
  expect(screen.getByText(/2 of 3/)).toHaveTextContent('sim − obs')
  expect(screen.getByText('RMSE')).toBeVisible()
  expect(screen.getByText(/name the two columns/i)).toBeVisible()
  expect(screen.getByText(/units and alignment/i)).toBeVisible()
  expect(screen.queryByText(/private1/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('heading', { name: 'a.csv' })).toBeNull()
})

it('shows applied missing-value codes and withholds a full-table mean when a requested filter was not applied', async () => {
  ready({ tables: [
    { name: 'shared.csv', rows: 2, columns: [], missingValues: [-999] },
    { name: 'selection.csv', rows: 2, issue: 'unsupported', columns: [
      { name: 'wind', numeric: true, valid: 2, missing: 0, mean: 995, min: 1, max: 1989 },
    ] },
  ] })
  show('Analyze D:\\shared.csv\nD:\\selection.csv')
  expect(await screen.findByText(/treated as missing include -999/)).toBeVisible()
  expect(screen.getByText(/requested filter/)).toBeVisible()
  expect(screen.getByText('wind')).toBeVisible()
  expect(screen.queryByText(/995/)).toBeNull()
})

const readings = [
  'timestamp,speed,QC',
  '2024-01-01T00:00Z,8,01',
  '2024-01-01T01:00Z,,Good',
  '2024-01-01T02:00Z,9876,good',
  '2024-01-01T03:00Z,0,Good',
].join('\n')
const quality = 'keep only QC = 01 or Good'

function showChange(from: string, to: string) {
  const question = quality + '; change in speed from ' + from + ' to ' + to
  ready({ tables: [{ name: 'sensor.csv', ...inspectLocalTable(readings, question) }] })
  return show('Analyze D:\\sensor.csv', false)
}

it('keeps the original row count and shows literal quality codes with accepted-row statistics', async () => {
  ready({ tables: [{ name: 'sensor.csv', ...inspectLocalTable(readings, quality) }] })
  const { container } = show('Analyze D:\\sensor.csv', false)
  expect(await screen.findByText(/4 rows · 3 columns/)).toBeVisible()
  expect(screen.getByText('01')).toBeVisible()
  expect(screen.getByText('Good')).toBeVisible()
  expect(screen.getByText(/1 excluded/)).toBeVisible()
  expect(screen.getByText(/accepted rows only/i)).toBeVisible()
  expect(screen.getByText(/2 present, 1 missing/)).toHaveTextContent('Mean 4, range 0 to 8')
  expect(container).not.toHaveTextContent('9876')
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('shows the UTC labels, original data rows and signed difference without implying continuous coverage', async () => {
  const { container } = showChange('2024-01-01T01:00+01:00', '2024-01-01T03:00Z')
  expect(await screen.findByText(/end − start/i)).toHaveTextContent('−8')
  expect(screen.getByText(/180 min/)).toBeVisible()
  expect(screen.getByText(/00:00:00 UTC/)).toHaveAttribute('datetime', '2024-01-01T00:00:00.000Z')
  expect(screen.getByText(/03:00:00 UTC/)).toBeVisible()
  expect(container).toHaveTextContent(/Data row 1.*8/)
  expect(container).toHaveTextContent(/Data row 4.*0/)
  expect(screen.getByText(/between endpoints/i)).toHaveTextContent(/1 missing.*1 excluded/)
  expect(screen.getByText(/timestamp labels only/i)).toHaveTextContent(/continuity.*accumulation.*trend/i)
  expect(container).not.toHaveTextContent(/9876|same-row comparisons/i)
})

it('shows point operands, original row and direction convention without unrelated table statistics', async () => {
  const data = 'time,x,y,other\n2024-01-01T00:00Z,0,1,9876\n2024-01-01T01:00Z,1,0,9876'
  const ask = 'Direction of travel for eastward x and northward y at 2024-01-01T09:00+08:00'
  ready({ tables: [{ name: 'components.csv', ...inspectLocalTable(data, ask) }] })
  const { container } = show('D:\\private\\components.csv\n' + ask, false)
  expect(await screen.findByText(/01:00:00 UTC/)).toBeVisible()
  expect(screen.getByText(/Data row 2/i)).toBeVisible()
  expect(container).toHaveTextContent(/direction of travel.*90°/i)
  expect(container).toHaveTextContent(/x = 1.*y = 0/i)
  expect(container).toHaveTextContent(/clockwise from north/i)
  expect(container).not.toHaveTextContent(/9876|Mean |RMSE|same-row comparisons|private/i)
})

it.each([
  ['x divided by y at 2024-01-01T00:00Z', /divisor is zero/i],
  ['x minus y at 2024-01-01T02:00Z', /no matching row/i],
  ['x minus y at 2024-01-01T00:00', /one timestamp with a UTC offset/i],
] as const)('shows an actionable point failure without substitute values for %s', async (ask, message) => {
  const data = 'time,x,y\n2024-01-01T00:00Z,9876,0'
  ready({ tables: [{ name: 'point.csv', ...inspectLocalTable(data, ask) }] })
  const { container } = show('D:\\private\\point.csv\n' + ask)
  expect(await screen.findByText(message)).toBeVisible()
  expect(container).not.toHaveTextContent(/9876|Mean |RMSE|same-row comparisons|private/i)
})

it('distinguishes missing and rejected endpoints and never substitutes a table statistic', async () => {
  const { container } = showChange('2024-01-01T01:00Z', '2024-01-01T02:00Z')
  expect(await screen.findByText(/missing value/i)).toBeVisible()
  expect(screen.getByText(/excluded by quality/i)).toBeVisible()
  expect(screen.getByText(/difference unavailable/i)).toBeVisible()
  expect(container).not.toHaveTextContent(/9876|end − start|Mean 4|present,/i)
})

it('identifies an absent requested UTC label without inventing its row or a replacement value', async () => {
  const { container } = showChange('2024-01-01T00:00Z', '2024-01-01T06:30+02:00')
  expect(await screen.findByText(/no matching row/i)).toBeVisible()
  expect(screen.getByText(/04:30:00 UTC/)).toBeVisible()
  expect(container).not.toHaveTextContent(/Data row [2-9]|end − start|Mean 4|present,/i)
})

it('renders a decimal change without a long binary rounding tail and keeps both original values', async () => {
  const data = 'time,obs\n2024-02-01T00:00Z,1.1\n2024-02-01T00:01Z,1.4'
  const question = 'change in obs from 2024-02-01T00:00Z to 2024-02-01T00:01Z'
  ready({ tables: [{ name: 'short.csv', ...inspectLocalTable(data, question) }] })
  const { container } = show('Analyze D:\\short.csv', false)
  expect(await screen.findByText(/end − start/i)).toHaveTextContent('= 0.3')
  expect(container).toHaveTextContent(/Data row 1.*1\.1.*Data row 2.*1\.4/)
})

it('keeps fractional elapsed minutes and zero differences from exactly matched labels', async () => {
  const data = 'time,speed\n2024-02-01T00:00Z,7\n2024-02-01T00:01:30Z,7'
  const question = 'change in speed from 2024-02-01T00:00Z to 2024-02-01T00:01:30Z'
  ready({ tables: [{ name: 'short.csv', ...inspectLocalTable(data, question) }] })
  show('Analyze D:\\short.csv', false)
  expect(await screen.findByText(/end − start/i)).toHaveTextContent('= 0')
  expect(screen.getByText(/1\.5 min/)).toBeVisible()
  expect(screen.queryByText(/excluded/i)).toBeNull()
})

it.each([
  ['quality', /check the quality column/i],
  ['timeChange', /check the time and value columns/i],
] as const)('shows actionable %s errors with column names but no unfiltered statistics', async (issue, hint) => {
  ready({ tables: [{ name: 'sensor.csv', ...inspectTable(readings), issue }] })
  const { container } = show('Analyze D:\\sensor.csv', false)
  expect(await screen.findByText(hint)).toBeVisible()
  expect(screen.getByText('speed')).toBeVisible()
  expect(container).not.toHaveTextContent(/9876|present,|Mean |RMSE|end − start/i)
})

it('keeps ordinary chat offline until the user approves a local watch', async () => {
  ready({ loaded: { titles: [], readable: 0, repositories: ['pydata/xarray'], incomplete: true } })
  show('https://github.com/pydata/xarray', false)
  expect(screen.getByText('Track pydata/xarray locally without going online?')).toBeVisible()
  expect(execute).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
  await waitFor(() => expect(execute).toHaveBeenCalledOnce())
  expect(execute.mock.calls[0]![0]).toMatchObject({ sync: false, innovate: false, confirmFollow: false })
})

it('automatically follows an explicitly supplied repository in research mode and reports partial coverage', async () => {
  ready({ loaded: { titles: [], readable: 0, repositories: ['pydata/xarray'], inserted: 3, incomplete: true } })
  show('https://github.com/pydata/xarray')
  expect(screen.queryByRole('button', { name: 'Follow' })).toBeNull()

  expect(await screen.findByText(/pydata\/xarray · 3 new events/)).toBeVisible()
  expect(execute).toHaveBeenCalledTimes(1)
  expect(execute.mock.calls[0]![0]).toMatchObject({ repositories: ['pydata/xarray'], confirmFollow: false, sync: true })
  expect(screen.getByText(/Repository coverage is partial/)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Follow' })).toBeNull()
})

it('distinguishes raw rows from equally weighted calendar means and shows rank disagreements', async () => {
  const { inspectLocalTable } = await import('./localTable')
  const csv = ['month,x,y', ...Array.from({ length: 24 }, (_, i) =>
    [String(2019 + Math.floor(i / 12)) + '-' + String(1 + i % 12).padStart(2, '0'),
      i < 12 ? 1 : 2, i < 12 ? 2 : 1].join(','))].join('\n')
  const valid = inspectLocalTable(csv, '比较两列逐月和年均')
  const missing = inspectLocalTable(csv.slice(0, csv.lastIndexOf('\n')), 'Compare annual means')
  ready({ tables: [{ name: 'continuous.csv', ...valid }, { name: 'gap.csv', ...missing }] })
  show('Compare annual means\nD:\\continuous.csv\nD:\\gap.csv', false)
  expect(await screen.findByText(/Annual means/)).toHaveTextContent('2019')
  expect(screen.getByText(/2019.*2020/)).toBeVisible()
  expect(screen.getByText(/equal weight per month/i)).toBeVisible()
  expect(screen.getByText(/1 reversed out of 1 ·/i)).toBeVisible()
  expect(screen.getAllByText('RMSE')).toHaveLength(2)
  expect(screen.getByText(/complete calendar/i)).toBeVisible()
  expect(screen.queryByText(/1\.47826/)).toBeNull()
})

it('compares local excerpts by section with original page locations and explicit gaps', async () => {
  ready({ loaded, paperReading: { incomplete: true, papers: [
    { title: 'First edition', items: [
      { text: 'Daily rainfall totals', section: 'methods', page: 3, paragraph: 2, ocr: false },
      { text: '<img src="not-an-image">', section: 'results', page: 8, paragraph: 5, ocr: true },
    ] },
    { title: 'Second edition', items: [
      { text: 'Hourly station records', section: 'methods', page: 5, paragraph: 4, ocr: false },
    ] },
    { title: 'No usable text', items: [] },
  ] } })
  const { container } = show('Compare these papers\n' + paper, false)
  expect(await screen.findByText('Daily rainfall totals')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Selected passages' })).toBeVisible()
  expect(screen.getByText('Hourly station records')).toBeVisible()
  expect(screen.getByText(/Page 3 · ¶ 2/)).toBeVisible()
  expect(screen.getByText(/OCR · check original/)).toBeVisible()
  expect(screen.getByText(/Some passages/)).toBeVisible()
  expect(screen.getByText('No usable text')).toBeVisible()
  expect(container.querySelector('img')).toBeNull()
  expect(container).not.toHaveTextContent('Private studies')
  expect(screen.queryByText(/Saved to the local library/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(container).toBeEmptyDOMElement()
})

it('shows verified local repository activity with its UTC date and avoids claiming code analysis', async () => {
  ready({ loaded: { titles: [], readable: 0, repositories: ['org/repo'], incomplete: true },
    repositoryReading: [{ name: 'org/repo', incomplete: true, items: [
      { text: 'Correct the time axis', date: '2023-09-14', url: 'https://github.com/org/repo/issues/7' },
    ] }],
  })
  show('Summarize updates to https://github.com/org/repo', false)
  fireEvent.click(await screen.findByRole('button', { name: 'Follow' }))
  expect(await screen.findByText('Correct the time axis')).toBeVisible()
  expect(screen.getByText(/2023-09-14 UTC/)).toBeVisible()
  expect(screen.getByText(/2023-09-14 UTC/)).toHaveAttribute('datetime', '2023-09-14')
  expect(screen.getByText(/Repository coverage is partial/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Open on GitHub' })).toBeVisible()
})

it('expands the selected papers and closes a local import without exposing its paths', async () => {
  ready({ loaded })
  const { container } = show(paper + '\nD:\\Private studies\\terrain.pdf', false)
  expect(await screen.findByText(/Saved to the local library/)).toBeVisible()
  expect(screen.getByText('Rainfall')).not.toBeVisible()
  fireEvent.click(screen.getByText('Library · Selected 2 · Readable 1'))
  expect(screen.getByText('Rainfall')).toBeVisible()
  expect(screen.getByText('Orography')).toBeVisible()
  expect(container).not.toHaveTextContent('Private studies')
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(container).toBeEmptyDOMElement()
  expect(release).toHaveBeenCalledTimes(1)
})

it('offers the tree alongside a local inventory only while innovation is enabled', () => {
  const worker = { client: {}, selection: { treeVersion: 1 }, restricted: true, close: release } as unknown as ResearchSession
  const progress: Progress = { stage: 'ready', runs: [], folder: {
    entries: [{ kind: 'table', name: 'gauge.csv', fields: ['time', 'rain'] }], more: false,
  } }
  const active = { sessionId: 'chat', enabled: true, worker, progress }
  useResearchChannel.setState({ active })
  render(<ResearchResponse sessionId="chat" />)
  expect(screen.getByRole('button', { name: 'Research tree' })).toBeVisible()
  expect(screen.getByText('gauge.csv')).toBeVisible()
  act(() => useResearchChannel.setState({ active: { ...active, enabled: false } }))
  expect(screen.queryByRole('button', { name: 'Research tree' })).toBeNull()
  expect(screen.getByText('gauge.csv')).toBeVisible()
  expect(execute).not.toHaveBeenCalled()
})

it('stops an active read and ignores its late progress without turning off research', async () => {
  let finish!: () => void
  execute.mockImplementationOnce((_request, _locale, _target, update) => new Promise<void>(resolve => {
    update({ stage: 'reading', runs: [] })
    finish = () => {
      update({ stage: 'ready', loaded, runs: [] })
      resolve()
    }
  }))
  show(paper)
  await screen.findByText(/Reading the selected files/)
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  expect(release).toHaveBeenCalledTimes(1)
  await act(async () => finish())
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText(/Library · Selected/)).toBeNull()
  expect(useResearchChannel.getState().active).toEqual({ sessionId: 'chat', enabled: true })
})

it('keeps the source count on failure without claiming a successful import', async () => {
  execute.mockImplementationOnce(async (_request, _locale, _target, update) => {
    update({ stage: 'reading', runs: [], loaded: { ...loaded, readable: 0 } })
    throw new Error('research.assistant.noText')
  })
  show(paper)
  expect(await screen.findByRole('alert')).toHaveTextContent('No verifiable text is available.')
  expect(screen.getByText('Library · Selected 2 · Readable 0')).toBeVisible()
  expect(screen.queryByText(/Saved to the local library/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
})

it('shows the hypothesis and critique inline and reveals the full record on demand', async () => {
  ready({ model: 'Study model', runs: [{ view }] })
  const { rerender } = show('What changed?\n' + paper)
  expect(await screen.findByRole('heading', { name: 'Falsifiable statement' })).toBeVisible()
  expect(screen.getByText('Study model')).toBeVisible()
  expect(screen.getAllByText('Delay decreases')[0]).toBeVisible()
  expect(screen.getAllByText(/Measure spikes/)[0]).toBeVisible()
  const exportRecord = screen.getByText('Export cited record')
  expect(exportRecord).not.toBeVisible()
  fireEvent.click(screen.getByText('Research record · Excerpts 2 · Hypotheses 1 · Model calls 2'))
  expect(exportRecord).toBeVisible()
  expect(screen.queryByRole('button', { name: 'New study' })).toBeNull()
  rerender(<ResearchResponse sessionId="another-chat" />)
  expect(screen.queryByText('Study model')).toBeNull()
})

const offline = {
  ...view, budget: { ...view.budget, calls: 0, tokens: 0 },
  usage: { ...view.usage, modelCalls: 0, modelTokens: 0, inputTokens: 0, outputTokens: 0, contextTokens: 0 },
  report: { ...report, candidates: [] },
}

it.each([false, true])('shows local table results before cited paper passages without inferring independence (innovation %s)', async enabled => {
  const text = 'The measured speed fell by eight units.'
  const table = inspectLocalTable(readings, quality + '; change in speed from 2024-01-01T00:00Z to 2024-01-01T03:00Z')
  ready({
    loaded: { ...loaded, titles: ['Sensor measurements'] },
    tables: [{ name: 'sensor.csv', ...table }],
    paperReading: { incomplete: false, papers: [{ title: 'Sensor measurements',
      items: [{ text, section: 'results', page: 7, paragraph: 3, ocr: false }] }] },
    runs: enabled ? [{ view: { ...offline, reasons: ['no-model'] } }] : [],
  })
  const { container } = show(paper, enabled)
  expect(await screen.findByRole('heading', { name: 'Table results and paper excerpts' })).toBeVisible()
  const calculation = screen.getByText(/end − start/i)
  expect(calculation).toHaveTextContent('−8')
  const passage = screen.getByText(text)
  expect(passage).toBeVisible()
  expect(passage.closest('figure')).toHaveTextContent('Page 7 · ¶ 3')
  expect(calculation.compareDocumentPosition(passage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.getByText(/agreement alone cannot establish independent verification/i)).toBeVisible()
  expect(container).not.toHaveTextContent(/Private studies|Saved to the local library/)
  expect(screen.queryByRole('textbox')).toBeNull()
  if (enabled) expect(screen.getByText(/Excerpts 2 · Hypotheses 0 · Model calls 0/)).toBeVisible()
  else expect(screen.getAllByRole('button')).toHaveLength(1)
})

it('uses the current question for local passage matching across a paper and a table', async () => {
  const reading = { incomplete: false, papers: [{ title: 'Sensor measurements',
    items: [{ text: 'The anemometer moved twice.', section: 'methods', page: 9, paragraph: 2, ocr: false }] }] }
  ready({ loaded, paperReading: reading, tables: [{ name: 'sensor.csv', ...inspectLocalTable(readings, '') }] })
  const { container } = show([paper, 'D:\\Private studies\\sensor.csv',
    'Do the papers explain these observations near the "anemometer"?'].join('\n'))
  expect(await screen.findByText('Excerpts matching your terms')).toBeVisible()
  expect(container.querySelector('figure')).toHaveTextContent('Page 9 · ¶ 2')
  expect(container.querySelector('figure')).toHaveTextContent('The anemometer moved twice.')
  expect(container).toHaveTextContent(/processed locally without a model/i)
  expect(container).not.toHaveTextContent('Private studies')
})

it('distinguishes an evidence-only report from generated hypotheses', async () => {
  ready({ runs: [{ view: { ...offline, reasons: ['no-model'] } }] })
  show(paper)
  expect(await screen.findByText(/Excerpts 2 · Hypotheses 0 · Model calls 0/)).toBeVisible()
  expect(screen.getAllByText(/No model was used/)[0]).toBeVisible()
  expect(screen.queryByRole('heading', { name: 'Falsifiable statement' })).toBeNull()
})

it('displays both local calculations with their own file names and outcomes', async () => {
  function trial(label: string, totalMm: number): BoundRun {
    return { label, view: {
      ...offline, runId: label, workflowRunId: label,
      report: { ...offline.report, evidence: report.evidence.slice(0, 1), localTrial: {
        spec: { version: 1, method: 'rain-24h', endTime: '2021-07-21T00:00:00Z', threshold: 30 },
        sourceDigest: 'a2'.repeat(32), status: totalMm >= 30 ? 'met' : 'not-met',
        validRows: 24, expectedRows: 24, outsideRows: 0, issues: [], rain: { totalMm },
      } },
    } }
  }
  ready({ runs: [trial('north.csv', 36), trial('south.csv', 18)] })
  show('Local trial threshold 30 mm\nD:\\data\\north.csv\nD:\\data\\south.csv', false)
  const north = await screen.findByRole('heading', { name: 'north.csv' })
  const south = screen.getByRole('heading', { name: 'south.csv' })
  expect(north.parentElement).toHaveTextContent('Threshold met')
  expect(north.parentElement).toHaveTextContent('36 mm')
  expect(south.parentElement).toHaveTextContent('Below threshold')
  expect(south.parentElement).toHaveTextContent('18 mm')
  expect(screen.getAllByRole('button', { name: 'Export result' })).toHaveLength(2)
})
