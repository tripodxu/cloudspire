import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { DesktopHost } from '../../../desktop/src/lib/desktopHost/types.js'
import { SESSION_TITLE_PROMPT } from '../../../src/utils/sessionTitleText.js'
import { parse } from './desktop.js'
import { memoryLabel, type MemorySelection } from './desktopMemory.js'
import { shell } from './desktopShell.js'
import {
  assistantFileName, assistantFiles, assistantQuestion, assistantReader, columns, grid, ordinaryPrompt, paperTableQuestion, signalTable,
  dataFolder, folderPrompt, folderQuestion, proposalFolder,
  headerQuestion, paperTerms, paperTermsFollowUp, paperTermsQuestion, verifyAssistantHistory, verifyAssistantPrompts,
} from './desktopAssistant.js'
import { captureReport, reportFolder } from './desktopTableReport.js'
import { draftExcerpt, draftProvider, draftQuestion } from './desktopDraft.js'
import { correction, directions, findings, treeProvider, treeQuestion } from './desktopTree.js'
import { capturePlan } from './desktopCompute.js'
import {
  capturePairedExport, captureTrialExport, injectPairedFile, pairedDigest, pairedFileName, pairedMarkdown, pairedSample,
  rainDigest, rainMarkdown, rainSample,
} from './desktopTrial.js'
import { evaluateLocalTrial } from '../../../src/server/services/research/brainstorm/localTrial.js'
import { formatRecord } from '../../../desktop/src/pages/research/brainstorm/record.js'
import { report, view } from '../../../desktop/src/pages/research/brainstorm/report.fixture.js'
import { en } from '../../../desktop/src/i18n/locales/en.js'
import { zh } from '../../../desktop/src/i18n/locales/zh.js'

test('the short question run is opt-in and cannot be combined with other desktop scenarios', () => {
  for (const mode of ['assistant-question', 'assistant-blocked', 'assistant-calculation', 'assistant-selection']) {
    expect(parse(['--' + mode])).toBe(mode)
    expect(() => parse(['--' + mode, '--assistant'])).toThrow()
    expect(() => parse(['--full', '--only', mode])).toThrow()
  }
  expect(() => parse(['--assistant-question', '--assistant-blocked'])).toThrow()
  expect(() => parse(['--assistant-blocked', '--assistant-calculation'])).toThrow()
  expect(() => parse(['--assistant-calculation', '--assistant-selection'])).toThrow()
})

test('session memory smoke requires its own flag and never joins a model or folder scenario', () => {
  expect(parse(['--assistant-memory'])).toBe('assistant-memory')
  for (const flag of ['--assistant', '--assistant-question', '--assistant-folder', '--full']) {
    expect(() => parse(['--assistant-memory', flag])).toThrow()
    expect(() => parse([flag, '--assistant-memory'])).toThrow()
  }
  expect(() => parse(['--full', '--only', 'assistant-memory'])).toThrow()
})

test('session memory smoke distinguishes a saved pending choice from a disabled or degraded session', () => {
  const off: MemorySelection = {
    sessionId: 'local', revision: 'r1', available: ['memory'], pending: false, authorized: false, authorizedUntil: null,
    selection: { memory: 'standard', insights: false, papers: false, github: false, brainstorm: false },
    moduleRevisions: { memory: 'off', insights: 'off', papers: 'off', github: 'off', brainstorm: 'off' },
  }
  const saved: MemorySelection = {
    ...off, revision: 'r2', pending: true, selection: { ...off.selection, memory: 'billion-context' },
    moduleRevisions: { ...off.moduleRevisions, memory: 'm2' },
  }
  expect(memoryLabel('standard', off)).toBe('research.context.default')
  expect(memoryLabel('billion-context', saved, off)).toBe('research.context.pending')
  const active = { ...saved, pending: false }
  expect(memoryLabel('billion-context', active, saved)).toBe('research.context.consent')
  const resumed = { ...saved, revision: 'r3', moduleRevisions: { ...saved.moduleRevisions, memory: 'm3' } }
  expect(memoryLabel('billion-context', resumed, active)).toBe('research.context.pending')
  expect(memoryLabel('standard', { ...off, revision: 'r4' }, resumed)).toBe('research.context.default')
  for (const invalid of [
    off, { ...saved, authorized: true }, { ...saved, authorizedUntil: 123 }, { ...saved, sessionId: 'other' },
    { ...saved, available: [] }, { ...saved, moduleRevisions: { ...saved.moduleRevisions, memory: 'm3' } },
    { ...resumed, pending: false },
    { ...saved, selection: { ...saved.selection, insights: true } },
    { ...saved, moduleRevisions: { ...saved.moduleRevisions, github: 'changed' } },
  ]) expect(() => memoryLabel('billion-context', invalid, saved)).toThrow()
  expect(() => memoryLabel('billion-context', { ...saved, revision: off.revision }, off)).toThrow()
  expect(() => memoryLabel('standard', { ...off, pending: true })).toThrow()
  expect(() => memoryLabel('standard', { ...off, available: [] })).toThrow()
})

test('the draft provider admits one public proposal and review but never a local sample or a third call', async () => {
  const fixture = draftProvider()
  const request = (review?: Record<string, unknown>, text = draftExcerpt) => new Request('http://127.0.0.1:1/v1/messages', {
    method: 'POST',
    body: JSON.stringify({
      stream: false, system: review ? 'Review' : 'T1=rain-24h',
      messages: [{ role: 'user', content: JSON.stringify({
        question: draftQuestion, evidence: [{ id: 'E1', kind: 'artifact', text, origins: 1 }],
        ...(review && { candidates: [review] }),
      }) }],
    }),
  })
  const first = await fixture.respond(request())
  expect(first.status).toBe(200)
  const body = await first.json() as { content: { text: string }[] }
  const { trialId, citations, ...design } = JSON.parse(body.content[0]!.text).candidates[0]
  expect(trialId).toBe('T1')
  const review = { ...design, id: 'hypothesis.1', citedAs: { background: [citations[0].id] } }
  expect(() => fixture.verifiedStages()).toThrow()
  expect((await fixture.respond(request(review))).status).toBe(200)
  expect(fixture.verifiedStages()).toEqual(['propose', 'challenge'])
  expect((await fixture.respond(request())).status).toBe(400)
  expect(() => fixture.verifiedStages()).toThrow()
  for (const bad of [{ ...review, assumption: undefined }, { ...review, citedAs: { supports: ['E1'] } }]) {
    const wrong = draftProvider()
    await wrong.respond(request())
    expect((await wrong.respond(request(bad))).status).toBe(400)
  }
  const rejected = await draftProvider().respond(request(undefined, rainSample))
  expect(rejected.status).toBe(400)
  expect(await rejected.text()).not.toContain('amount_mm')
})

test('the assistant bridge can only return its exact disposable PDF and never reads the filesystem', async () => {
  const path = '/sandbox/' + assistantFileName
  const reader = assistantReader({ path, data: 'Zml4dHVyZQ==' })
  const read = new Function('return ' + reader)()
  expect(await read(path)).toEqual({ name: assistantFileName, data: 'Zml4dHVyZQ==' })
  for (const other of [assistantFileName, '/sandbox/project/../' + assistantFileName, path + '.pdf', '/elsewhere/report.pdf']) {
    expect(await read(other)).toBeNull()
  }
  expect(() => assistantReader({ path: '/sandbox/other.pdf', data: 'Zml4dHVyZQ==' })).toThrow()
  const html = '<script type="module" src="/src/main.tsx"></script>'
  expect(shell(html, 'chat', 'http://127.0.0.1:1', 'fixture')).not.toContain('readResearchFile:')
  expect(shell(html, 'chat', 'http://127.0.0.1:1', 'fixture', undefined, { path, data: 'Zml4dHVyZQ==' })).toContain(reader)
})

test('the assistant inventory bridge isolates the grid, header and full-file readers', async () => {
  const file = { path: join('/sandbox', assistantFileName), data: 'Zml4dHVyZQ==' }
  const script = assistantFiles(file)
  const html = '<script type="module" src="/src/main.tsx"></script>'
  expect(shell(html, 'chat', 'http://127.0.0.1:1', 'fixture')).not.toContain('inspectResearchDataset:')
  expect(shell(html, 'chat', 'http://127.0.0.1:1', 'fixture', undefined, file)).toContain(script)
  const files: DesktopHost['files'] & { smokeReads(): string[] } = new Function('return ' + script)()
  const dataset = join('/sandbox', grid.name)
  const table = join('/sandbox', columns.name)
  expect(await files.inspectResearchDataset(dataset)).toMatchObject({
    format: 'CDF-2', time: { source: 'coordinate' },
    variables: expect.arrayContaining([expect.objectContaining({ name: grid.variable, units: 'K' })]),
  })
  expect(await files.readResearchTableHeader(table)).toBe(columns.fields.join(','))
  expect(files.smokeReads()).toEqual(['dataset', 'header'])
  for (const path of [dataset, table]) expect(await files.readResearchFile(path)).toBeNull()
  expect(files.smokeReads()).toContain('file')
  expect(await files.readResearchFile(file.path)).toEqual({ name: assistantFileName, data: file.data })
  expect(await files.readResearchTableHeader(dataset)).toBeNull()
  expect(await files.readResearchTableHeader(table + '.csv')).toBeNull()
  await expect(files.inspectResearchDataset(table)).rejects.toThrow()
  await expect(files.inspectResearchDataset(join('/elsewhere', grid.name))).rejects.toThrow()
})

test('the directory prompt selects only the disposable TSV header and grid, then asks about their fields locally', async () => {
  const { planResearch, requestsFolderRows } = await import('../../../desktop/src/pages/research/assistant/intent.js')
  const home = process.platform === 'win32' ? 'D:\\test folder' : '/test folder'
  const folder = join(home, dataFolder.name)
  const options = { enabled: false, reuse: false, workDir: join(home, 'project'), attachments: [] }
  expect(planResearch({ ...options, text: folderPrompt(home) })).toMatchObject({
    type: 'local', localOnly: true, folders: [folder], folderScope: 'data', papers: [], samples: [], question: '',
  })
  const script = assistantFiles({ path: join(home, assistantFileName), data: 'Zml4dHVyZQ==' })
  const files: DesktopHost['files'] & { smokeReads(): string[] } = new Function('return ' + script)()
  const paths = await files.listResearchData(folder)
  const table = join(folder, dataFolder.table)
  const dataset = join(folder, dataFolder.dataset)
  expect(paths).toEqual([table, dataset])
  const header = await files.readResearchTableHeader(table)
  const metadata = await files.inspectResearchDataset(dataset)
  expect(header).toBe(dataFolder.fields.join('\t'))
  expect(metadata.variables).toContainEqual(expect.objectContaining({ name: dataFolder.variable, units: 'K' }))
  expect(files.smokeReads()).toEqual(['directory', 'header', 'dataset'])
  const pendingInventory = [...header!.split('\t'), ...metadata.variables.map(v => v.name)]
  expect(requestsFolderRows(folderQuestion)).toBe(false)
  expect(planResearch({ ...options, text: folderQuestion, pendingInventory })).toMatchObject({
    type: 'local', localOnly: true, inventoryFollowUp: true, folders: [], samples: [], question: folderQuestion,
  })
  for (const path of [home, folder + '-copy', join(folder, 'child')]) expect(await files.listResearchData(path)).toBeNull()
  for (const path of [table, dataset]) expect(await files.readResearchFile(path)).toBeNull()
  expect(await files.readResearchTableHeader(join(home, dataFolder.table))).toBeNull()
  await expect(files.inspectResearchDataset(join(home, dataFolder.dataset))).rejects.toThrow()
})

test('the header follow-up focuses the second column without a new source or a full read', async () => {
  const { planResearch } = await import('../../../desktop/src/pages/research/assistant/intent.js')
  const { inventoryGroups } = await import('../../../desktop/src/pages/research/assistant/inventoryScope.js')
  const options = { enabled: false, reuse: false, workDir: '/sandbox', attachments: [], text: headerQuestion }
  expect(planResearch(options)).toBeUndefined()
  const request = planResearch({ ...options, pendingInventory: columns.fields })
  expect(request).toMatchObject({
    type: 'local', localOnly: true, inventoryFollowUp: true, question: headerQuestion, samples: [], reuse: false,
  })
  expect(request).not.toHaveProperty('tableHeader')
  const { shown, rest } = inventoryGroups(columns.fields, 16, columns.fields, headerQuestion)
  expect(shown).toEqual([columns.fields[1]!])
  expect(rest).toEqual([columns.fields[0]!])
})

test('the mixed folder keeps papers and rows closed until the displayed command tests the selected pair', async () => {
  const { openTableStudy, planResearch, requestsFolderRows } = await import('../../../desktop/src/pages/research/assistant/intent.js')
  const { headerPair, inspectLocalTable } = await import('../../../desktop/src/pages/research/assistant/localTable.js')
  const { comparisonPassages } = await import('../../../desktop/src/pages/research/assistant/passageMatch.js')
  const { parsePaperPdf } = await import('../../../src/server/services/research/library/pdf.js')
  const home = process.platform === 'win32' ? 'D:\\test folder' : '/test folder'
  const folder = join(home, proposalFolder.name)
  const path = join(folder, proposalFolder.table)
  const options = { enabled: false, reuse: false, workDir: join(home, 'project'), attachments: [] }
  expect(planResearch({ ...options, text: folderPrompt(home, proposalFolder.name) })).toMatchObject({
    type: 'local', localOnly: true, folders: [folder], folderScope: 'data', samples: [],
  })
  expect(planResearch({ ...options, text: folder })).toMatchObject({
    type: 'local', folders: [folder], folderScope: 'auto', samples: [], papers: [], question: '',
  })
  const script = assistantFiles({ path: join(home, assistantFileName), data: 'Zml4dHVyZQ==' })
  const files: DesktopHost['files'] & { smokeReads(): string[] } = new Function('return ' + script)()
  expect(await files.listResearchData(folder)).toEqual([path])
  const papers = await files.listResearchPapers(folder)
  expect(papers).toHaveLength(2)
  expect(papers).toEqual(proposalFolder.papers.map(paper => join(folder, paper.name)))
  const header = await files.readResearchTableHeader(path)
  const pendingInventory = header!.split('\t')
  expect(headerPair(pendingInventory)).toEqual({ estimate: 'forecast', reference: 'obs' })
  expect(proposalFolder.headerDigest).toBe(createHash('sha256').update(JSON.stringify([proposalFolder.table, ...pendingInventory])).digest('hex'))
  expect(requestsFolderRows(proposalFolder.question)).toBe(false)
  expect(openTableStudy(proposalFolder.question)).toBe('propose')
  expect(planResearch({ ...options, text: proposalFolder.question, pendingFolder: true, pendingInventory })).toMatchObject({
    type: 'local', localOnly: true, inventoryFollowUp: true, samples: [], folders: [],
  })
  expect(files.smokeReads()).toEqual(['directory', 'papers', 'header'])
  const text = en['research.assistant.proposalCommand']
  expect(requestsFolderRows(text)).toBe(true)
  expect(openTableStudy(text)).toBe('verify')
  const run = planResearch({ ...options, text, attachments: [{ path }] })
  expect(run).toMatchObject({ type: 'local', localOnly: true, samples: [path], question: text })
  const file = await files.readResearchFile(path)
  expect(files.smokeReads()).toEqual(['directory', 'papers', 'header', 'table'])
  const bytes = atob(file!.data)
  expect(proposalFolder.tableDigest).toBe(createHash('sha256').update(bytes).digest('hex'))
  expect(bytes.split('\n')[0]).toBe(header)
  expect(inspectLocalTable(bytes, text).pair).toMatchObject({
    automatic: true, estimate: 'forecast', reference: 'obs',
    statistics: { valid: 2, paired: { biasCompareMinusColumn: 0.5, mae: 1.5 } },
    review: { verified: true, signRobustness: 'sensitive', excludedRows: 0 },
  })
  const originals = []
  const versions = []
  for (const [i, selected] of papers!.entries()) {
    const pdf = await files.readResearchFile(selected)
    const payload = Buffer.from(pdf!.data, 'base64')
    const paper = proposalFolder.papers[i]!
    expect(pdf?.name).toBe(paper.name)
    const parsed = await parsePaperPdf(payload, {}, new AbortController().signal)
    expect(parsed).toMatchObject({ title: paper.title, quality: 'text' })
    expect(parsed.units[1]).toMatchObject({ page: 1, paragraph: 2, section: 'results', text: paper.excerpt })
    originals.push({ title: parsed.title!, items: parsed.units.map(unit => ({ ...unit, ocr: unit.method === 'ocr' })) })
    versions.push(createHash('sha256').update(payload).digest('hex'))
    expect(versions[i]).toBe(paper.digest)
  }
  expect(files.smokeReads()).toEqual(['directory', 'papers', 'header', 'table', 'pdf', 'pdf'])
  const context = comparisonPassages({ incomplete: false, papers: originals }, versions, headerPair(pendingInventory)!)
  expect(context.papers.map(paper => paper.items.map(item => item.text))).toEqual([[proposalFolder.papers[0].excerpt], []])
  const point = proposalFolder.point
  expect(planResearch({ ...options, text: point, pendingTable: [path], pendingColumns: [pendingInventory] })).toMatchObject({
    type: 'local', localOnly: true, tableFollowUp: true, samples: [path], question: point,
  })
  expect(inspectLocalTable(bytes, point).point?.result).toMatchObject({
    status: 'computed', utc: '2018-01-01T01:00:00.000Z', row: 2, left: 7.625, right: 6.625, value: 1,
  })
  expect(await files.readResearchFile(join(home, proposalFolder.table))).toBeNull()
  expect(await files.listResearchPapers(folder + '-copy')).toBeNull()
  expect(await files.readResearchFile(join(home, proposalFolder.papers[0].name))).toBeNull()
})

test('the assistant reports the requested MAE when MSE ranks the same common rows in reverse', async () => {
  const { planResearch, requestsFolderRows, tableReportRequest } = await import('../../../desktop/src/pages/research/assistant/intent.js')
  const { inspectLocalTable } = await import('../../../desktop/src/pages/research/assistant/localTable.js')
  const { tableReportContent } = await import('../../../desktop/src/pages/research/assistant/tableReportContent.js')
  const { translate } = await import('../../../desktop/src/i18n/catalog.js')
  const home = process.platform === 'win32' ? 'D:\\test folder' : '/test folder'
  const folder = join(home, reportFolder.name)
  const path = join(folder, reportFolder.table)
  const text = folderPrompt(home, reportFolder.name) + '\n' + reportFolder.question
  const request = planResearch({ text, enabled: false, reuse: false, workDir: join(home, 'project'), attachments: [] })
  expect(request).toMatchObject({ type: 'local', localOnly: true, folders: [folder], folderScope: 'data',
    question: reportFolder.question, samples: [] })
  expect(requestsFolderRows(reportFolder.question)).toBeTrue()
  const script = assistantFiles({ path: join(home, assistantFileName), data: 'Zml4dHVyZQ==' })
  const files: DesktopHost['files'] & { smokeReads(): string[] } = new Function('return ' + script)()
  expect(await files.listResearchData(folder)).toEqual([path])
  const sample = await files.readResearchFile(path)
  expect(files.smokeReads()).toEqual(['directory', 'file'])
  expect(await files.readResearchFile(join(home, reportFolder.table))).toBeNull()
  const bytes = Buffer.from(sample!.data, 'base64')
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(reportFolder.digest)
  const analysis = tableReportRequest(reportFolder.question)!.analysis
  const result = inspectLocalTable(bytes.toString('utf8'), analysis)
  expect(result.triple).toMatchObject({
    metrics: ['MAE'],
    statistics: { valid: 2, rows: 5, missing: 2, qualityRejected: 1,
      baseline: { mae: 3.5 }, paired: { mae: 3 } },
    review: {
      verified: true, skillSign: 'negative', leaveOneOut: { firstChangedRow: 4, positive: 1, negative: 1 },
      absolute: { direction: 'positive', leaveOneOut: { firstChangedRow: 3, positive: 1, negative: 1 } },
    },
  })
  expect(result.triple!.statistics.mseSkill).toBeCloseTo(-0.04, 12)
  const report = tableReportContent({ name: sample!.name, ...result }, reportFolder.digest,
    (key, params) => translate('en', key, params))
  const name = 'research-' + reportFolder.digest.slice(0, 12) + '.md'
  const capture = new Function('document', 'location', 'URL', 'button', 'return ' + captureReport('button'))
  const origin = 'http://127.0.0.1:1'
  async function check(markdown: string, download = name, type = 'text/markdown;charset=utf-8') {
    let listener: ((event: unknown) => void) | undefined
    let cancelled = false
    const create = (_blob: Blob) => 'blob:' + origin + '/report'
    const api = { createObjectURL: create }
    const doc = {
      addEventListener(_: string, fn: typeof listener) { listener = fn },
      removeEventListener(_: string, fn: typeof listener) { if (fn === listener) listener = undefined },
    }
    try {
      return await capture(doc, { origin }, api, { async click() {
        // The production button rechecks the bytes before creating the Blob.
        await Promise.resolve()
        const href = api.createObjectURL(new Blob([markdown], { type }))
        listener!({ target: { closest: () => ({ download, href }) }, preventDefault() { cancelled = true } })
      } })
    } finally {
      expect(cancelled).toBeTrue()
      expect(listener).toBeUndefined()
      expect(api.createObjectURL).toBe(create)
    }
  }
  const markdown = report!.markdown
  expect(report!.question).toContain('MAE')
  expect(markdown).not.toContain(en['research.assistant.tripleSkill'])
  expect(await check(markdown)).toBeTrue()
  for (const altered of [markdown.replace('MAE 3 ·', 'MAE 2 ·'), markdown.replace(reportFolder.digest, 'old'),
    markdown + en['research.assistant.tripleNegative'], markdown + en['research.assistant.tripleSkill'] + ' −0.04',
    markdown + path, markdown + 'private-r18-c,1003.15625']) {
    await expect(check(altered)).rejects.toThrow('Report content mismatch')
  }
  await expect(check(markdown, 'old.md')).rejects.toThrow('Unexpected report download')
  await expect(check(markdown, name, 'text/plain')).rejects.toThrow('Unexpected report download')
})

test('assistant table dialogue distinguishes a rejected code, absent label and exact change in one local selection', async () => {
  const { planResearch } = await import('../../../desktop/src/pages/research/assistant/intent.js')
  const { inspectLocalTable } = await import('../../../desktop/src/pages/research/assistant/localTable.js')
  const folder = process.platform === 'win32' ? 'D:\\test folder' : '/test folder'
  const path = join(folder, signalTable.name)
  const script = assistantFiles({ path: join(folder, assistantFileName), data: 'Zml4dHVyZQ==' })
  const files: DesktopHost['files'] = new Function('return ' + script)()
  expect(await files.readResearchFile(path + '.csv')).toBeNull()
  expect(await files.readResearchTableHeader(path)).toBeNull()
  const file = await files.readResearchFile(path)
  expect(file?.name).toBe(signalTable.name)
  const csv = atob(file!.data)
  const turn = (text: string, previous?: ReturnType<typeof inspectLocalTable>) => {
    const request = planResearch({ text, workDir: folder, attachments: [], enabled: false, reuse: false,
      pendingTable: previous ? [path] : undefined })
    expect(request).toMatchObject({ type: 'local', localOnly: true, innovate: false, samples: [path] })
    if (request?.type !== 'local') throw Error('Expected a local selection')
    expect(!!request.tableFollowUp).toBe(!!previous)
    return inspectLocalTable(csv, request.question, undefined, previous?.quality)
  }
  const initial = turn(signalTable.restricted + ' "' + path + '"')
  expect(initial).toMatchObject({ quality: { allow: ['01'] }, qualityRejected: 2,
    change: { result: { change: { status: 'unavailable', to: { status: 'qualityRejected', row: 4 } } } } })
  const missing = turn(signalTable.absent, initial)
  expect(missing.change?.result.change).toMatchObject({ status: 'unavailable', to: { status: 'absent' } })
  const updated = turn(signalTable.expanded, missing)
  expect(updated).toMatchObject({ quality: { allow: ['01', '1'] }, qualityRejected: 1,
    change: { result: { change: { status: 'computed', delta: -9, elapsedMinutes: 30 } } } })
})

test.each(['D:\\test folder\\', '/test folder/'])('local joint question in %s retains the filter on a new endpoint without resending paths', async folder => {
  const { planResearch } = await import('../../../desktop/src/pages/research/assistant/intent.js')
  const { inspectLocalTable } = await import('../../../desktop/src/pages/research/assistant/localTable.js')
  const pdf = folder + assistantFileName
  const path = folder + signalTable.name
  const options = { enabled: false, attachments: [], workDir: folder + 'project' }
  const first = planResearch({ ...options, text: paperTableQuestion(pdf, path), reuse: false })
  const local = { type: 'local', localOnly: true, innovate: false, sync: false, samples: [path] }
  expect(first).toMatchObject({ ...local, papers: [{ path: pdf }] })
  if (first?.type !== 'local') throw Error('Expected a local paper and table')
  const csv = atob(signalTable.data)
  const table = inspectLocalTable(csv, first.question)
  expect(table.change?.result.change).toMatchObject({ status: 'computed', delta: -9, elapsedMinutes: 30 })
  const follow = planResearch({
    ...options, text: signalTable.earlier, reuse: true, loaded: { readable: 1, repositories: [] },
    pendingTable: first.samples, pendingColumns: [table.columns.map(column => column.name)],
  })
  expect(follow).toMatchObject({ ...local, papers: [], tableFollowUp: true })
  if (follow?.type !== 'local') throw Error('Expected a local follow-up')
  expect(inspectLocalTable(csv, follow.question, undefined, table.quality)).toMatchObject({
    quality: { allow: ['01', '1'] }, qualityRejected: 1,
    change: { result: { change: { status: 'computed', delta: -6, elapsedMinutes: 19 } } },
  })
})

test.each(['D:\\test folder\\', '/test folder/'])('local question in %s matches an excerpt then clears the match on a table follow-up', async folder => {
  const { planResearch } = await import('../../../desktop/src/pages/research/assistant/intent.js')
  const { inspectLocalTable } = await import('../../../desktop/src/pages/research/assistant/localTable.js')
  const { passageMatcher } = await import('../../../desktop/src/pages/research/assistant/passageMatch.js')
  const pdf = folder + assistantFileName
  const path = folder + signalTable.name
  const options = { enabled: false, attachments: [], workDir: folder + 'project' }
  const first = planResearch({ ...options, text: paperTableQuestion(pdf, path, paperTermsQuestion), reuse: false })
  const local = { type: 'local', localOnly: true, innovate: false, sync: false, samples: [path] }
  expect(first).toMatchObject({ ...local, papers: [{ path: pdf }], question: paperTermsQuestion })
  if (first?.type !== 'local') throw Error('Expected a local paper and table')
  const csv = atob(signalTable.data)
  const table = inspectLocalTable(csv, first.question)
  const expected = { quality: { allow: ['01', '1'] }, qualityRejected: 1 }
  expect(table).toMatchObject(expected)
  expect(table.issue).toBeUndefined()
  const hit = passageMatcher(first.question)?.(draftExcerpt)
  expect(hit && draftExcerpt.slice(...hit.range)).toBe(paperTerms.match)

  const follow = planResearch({
    ...options, text: paperTermsFollowUp, reuse: true, loaded: { readable: 1, repositories: [] },
    pendingTable: first.samples, pendingColumns: [table.columns.map(column => column.name)],
  })
  expect(follow).toMatchObject({ ...local, papers: [], tableFollowUp: true, question: paperTermsFollowUp })
  if (follow?.type !== 'local') throw Error('Expected a local follow-up')
  const next = inspectLocalTable(csv, follow.question, undefined, table.quality)
  expect(next).toMatchObject(expected)
  expect(next.issue).toBeUndefined()
  const match = passageMatcher(follow.question)
  expect(match).toBeDefined()
  expect(match!(draftExcerpt)).toBeUndefined()
})

test('the ordinary input must reach prompt history without any inventory turns', () => {
  const ordinary = { display: ordinaryPrompt }
  expect(() => verifyAssistantPrompts([ordinary])).not.toThrow()
  expect(() => verifyAssistantPrompts([])).toThrow()
  expect(() => verifyAssistantPrompts([ordinary, { display: headerQuestion }])).toThrow()
  const leaked = { ...ordinary, attachment: { path: join('/sandbox', dataFolder.name) } }
  expect(() => verifyAssistantPrompts([leaked])).toThrow()
  expect(() => verifyAssistantPrompts([{ ...ordinary, attachment: { path: join('/sandbox', reportFolder.name) } }])).toThrow()
  expect(() => verifyAssistantPrompts([{ ...ordinary, attachment: { data: proposalFolder.papers[0].data } }])).toThrow()
})

test('ordinary transcript checks reject inventory markers and original excerpts even outside user chat bubbles', () => {
  const rows = [
    { type: 'user', message: { content: ordinaryPrompt } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Echo: ' + ordinaryPrompt }] } },
  ]
  for (const leak of [grid.name, columns.name, grid.variable, ...columns.fields, headerQuestion,
    folderPrompt('/sandbox'), dataFolder.table, dataFolder.dataset, dataFolder.variable, ...dataFolder.fields,
    proposalFolder.name, proposalFolder.table, proposalFolder.question, proposalFolder.data, '24.125',
    proposalFolder.point, '7.625', '6.625',
    proposalFolder.tableDigest, proposalFolder.headerDigest, ...proposalFolder.papers.flatMap(paper => Object.values(paper)),
    reportFolder.name, reportFolder.table, reportFolder.question, reportFolder.data, 'private-r18-c', '1003.15625',
    signalTable.name, signalTable.absent, signalTable.data, '7314.625', draftExcerpt, assistantQuestion,
    paperTerms.match, paperTerms.absent, paperTermsQuestion, paperTermsFollowUp]) {
    const raw = [...rows, { type: 'attachment', text: leak }].map(row => JSON.stringify(row)).join('\n')
    expect(() => verifyAssistantHistory(raw)).toThrow()
  }
})

test('assistant mode admits a verified paper excerpt only and protects the next ordinary turn', async () => {
  const request = (kind = 'paper', question = assistantQuestion, candidate?: object, system = 'No tools') => new Request('http://127.0.0.1:1/v1/messages', {
    method: 'POST',
    body: JSON.stringify({
      stream: false, system,
      messages: [{ role: 'user', content: JSON.stringify({
        question, evidence: [{ id: 'E1', kind, text: draftExcerpt, origins: 1 }],
        ...(candidate && { candidates: [candidate] }),
      }) }],
    }),
  })
  const provider = draftProvider('paper')
  const first = await provider.respond(request())
  expect(first.status).toBe(200)
  const body = await first.json() as { content: { text: string }[] }
  const { citations, ...proposal } = JSON.parse(body.content[0]!.text).candidates[0]
  expect(proposal.trialId).toBeUndefined()
  const review = { ...proposal, id: 'hypothesis.1', citedAs: { background: [citations[0].id] } }
  expect((await provider.respond(request('paper', assistantQuestion, review))).status).toBe(200)
  const title = (conversation: string) => new Request('http://127.0.0.1:1/v1/messages', {
    method: 'POST', body: JSON.stringify({ system: SESSION_TITLE_PROMPT,
      messages: [{ role: 'user', content: '<conversation>\n' + conversation + '\n</conversation>' }] }),
  })
  expect((await provider.respond(title(ordinaryPrompt + ' Echo: ' + ordinaryPrompt))).status).toBe(200)
  expect(provider.verifiedStages()).toEqual(['propose', 'challenge', 'ordinary-title'])
  expect((await provider.respond(request())).status).toBe(400)
  expect(() => provider.verifiedStages()).toThrow()
  const compromised = draftProvider('paper')
  await compromised.respond(request())
  await compromised.respond(request('paper', assistantQuestion, review))
  expect((await compromised.respond(title(assistantFileName + ' ' + ordinaryPrompt))).status).toBe(400)
  expect(() => compromised.verifiedStages()).toThrow()
  expect((await draftProvider('paper').respond(request('artifact'))).status).toBe(400)
  expect((await draftProvider('paper').respond(request('paper', assistantQuestion + ' ' + assistantFileName))).status).toBe(400)
  for (const marker of [grid.variable, columns.fields[0]!, headerQuestion, signalTable.name, signalTable.restricted, signalTable.data,
    folderPrompt('/sandbox'), dataFolder.table, dataFolder.dataset, dataFolder.variable, ...dataFolder.fields,
    proposalFolder.name, proposalFolder.table, proposalFolder.question, proposalFolder.data, '24.125',
    proposalFolder.point, '7.625', '6.625',
    proposalFolder.tableDigest, proposalFolder.headerDigest, ...proposalFolder.papers.flatMap(paper => Object.values(paper)),
    reportFolder.name, reportFolder.table, reportFolder.question, reportFolder.data, 'private-r18-e', '1088.15625',
    '7314.625', paperTermsQuestion, paperTermsFollowUp, paperTerms.absent]) {
    const leak = request('paper', assistantQuestion, undefined, 'No tools ' + marker)
    expect((await draftProvider('paper').respond(leak)).status).toBe(400)
  }
  const user = (content: string) => JSON.stringify({ type: 'user', message: { content } }) + '\n'
  const reply = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Echo: ' + ordinaryPrompt }] } })
  expect(() => verifyAssistantHistory(user(ordinaryPrompt) + reply)).not.toThrow()
  for (const invalid of [user(assistantFileName), user(assistantQuestion), user('Research mode: ' + ordinaryPrompt)]) {
    expect(() => verifyAssistantHistory(invalid + user(ordinaryPrompt) + reply)).toThrow()
  }
  expect(() => verifyAssistantHistory(user(ordinaryPrompt))).toThrow()
})

test('the paired case seeds a disposable Chinese dark profile before the first desktop import', () => {
  const html = '<script type="module" src="/src/main.tsx"></script>'
  const page = shell(html, 'fixture', 'http://127.0.0.1:1', 'fixture-only', { locale: 'zh', theme: 'dark' })
  const plain = shell(html, 'fixture', 'http://127.0.0.1:1', 'fixture-only')
  for (const preference of ['"cloudspire-locale","zh"', '"cloudspire-theme","dark"']) {
    expect(plain).not.toContain(preference)
    expect(page.indexOf(preference)).toBeGreaterThan(page.indexOf("if (!sessionStorage.getItem('research-smoke-seeded'))"))
    expect(page.indexOf(preference)).toBeLessThan(page.indexOf("sessionStorage.setItem('research-smoke-seeded'"))
  }
})

test('the tree fixture binds parallel reviews to each finding and isolates the corrected branch', async () => {
  const provider = treeProvider()
  const request = (role: string, branch?: 0 | 1, fields = {}) => new Request('http://127.0.0.1:1/v1/messages', {
    method: 'POST',
    body: JSON.stringify({ model: 'mock-opus', stream: false, messages: [{
      role: 'user', content: JSON.stringify({
        role, direction: branch === undefined ? undefined : directions[branch], question: treeQuestion, evidence: [], ...fields,
      }),
    }] }),
  })
  const send = async (query: Request) => {
    const response = await provider.respond(query)
    expect(response.status).toBe(200)
    const result = await response.json() as { content: { text: string }[] }
    return JSON.parse(result.content[0]!.text)
  }
  expect(await send(request('decompose'))).toEqual({ directions })
  const [second, first] = await Promise.all([send(request('investigate', 1)), send(request('investigate', 0))])
  expect([first, second]).toEqual(findings.slice(0, 2))
  const failed = await send(request('review', 0, { target: 'd1.h1', finding: first }))
  expect(failed.correction).toBe(correction)
  expect((await send(request('review', 1, { target: 'd2.h1', finding: second }))).correction).toBeUndefined()
  const revised = await send(request('correct', 0, { previous: first, correction }))
  expect(revised).toEqual(findings[2])
  expect((await send(request('recheck', 0, { target: 'd1.h2', finding: revised }))).verdict).toBe('unverified')
  expect(provider.verifiedStages()).toEqual([
    'decompose', 'investigate.d2', 'investigate.d1', 'review.d1', 'review.d2', 'correct.d1', 'recheck.d1',
  ])
  expect((await provider.respond(request('decompose'))).status).toBe(400)
  expect(() => provider.verifiedStages()).toThrow()
  expect((await treeProvider().respond(request('decompose', undefined, { evidence: ['not authorized'] }))).status).toBe(400)
  expect((await treeProvider(() => false).respond(request('decompose'))).status).toBe(400)
  const crossed = treeProvider()
  await crossed.respond(request('decompose'))
  await Promise.all([crossed.respond(request('investigate', 0)), crossed.respond(request('investigate', 1))])
  expect((await crossed.respond(request('review', 1, { target: 'd1.h1', finding: first }))).status).toBe(400)
})

test('the isolated local trial is opt-in and never implied by broader desktop modes', () => {
  expect(parse([])).toBe('help')
  expect(parse(['--preview'])).toBe('preview')
  expect(parse(['--full'])).toBe('both')
  for (const name of ['sources', 'permission', 'appearance'] as const) expect(parse(['--full', '--only', name])).toBe(name)
  for (const args of [['--trial', '--full'], ['--preview', '--trial'], ['--only', 'trial'], ['--full', '--only', 'trial']]) {
    expect(() => parse(args)).toThrow()
  }
  expect(parse(['--trial'])).toBe('trial')
  for (const args of [['--trial-paired', '--trial'], ['--full', '--only', 'trial-paired'], ['--full', '--trial-paired']]) {
    expect(() => parse(args)).toThrow()
  }
  expect(parse(['--trial-paired'])).toBe('trial-paired')
  expect(parse(['--trial-draft'])).toBe('trial-draft')
  expect(parse(['--assistant'])).toBe('assistant')
  expect(parse(['--assistant-compute'])).toBe('assistant-compute')
  expect(() => parse(['--full', '--only', 'assistant-compute'])).toThrow()
  expect(() => parse(['--assistant', '--assistant-compute'])).toThrow()
  expect(parse(['--tree'])).toBe('tree')
  for (const args of [['--tree', '--assistant'], ['--full', '--only', 'tree'], ['--tree', '--full']]) {
    expect(() => parse(args)).toThrow()
  }
  for (const args of [['--assistant', '--trial'], ['--full', '--only', 'assistant'], ['--assistant', '--full']]) {
    expect(() => parse(args)).toThrow()
  }
  for (const args of [['--trial-draft', '--trial'], ['--full', '--only', 'trial-draft'], ['--trial-draft', '--full']]) {
    expect(() => parse(args)).toThrow()
  }
})

test('compute smoke captures only the new local plan Blob and always restores the page', async () => {
  const origin = 'http://127.0.0.1:1'
  const href = 'blob:' + origin + '/plan'
  const capture = new Function('document', 'location', 'URL', 'button', 'return ' + capturePlan('button'))
  const body = '{"version":1}\n'
  async function run(download: string, url: string, type: string) {
    let listener: ((event: unknown) => void) | undefined
    let cancelled = false
    const create = (_blob: Blob) => href
    const api = { createObjectURL: create }
    const doc = {
      addEventListener(name: string, fn: typeof listener, before: boolean) {
        if (name === 'click' && before) listener = fn
      },
      removeEventListener(name: string, fn: typeof listener, before: boolean) {
        if (name === 'click' && before && fn === listener) listener = undefined
      },
    }
    try {
      return await capture(doc, { origin }, api, { click() {
        api.createObjectURL(new Blob([body], { type }))
        listener!({ target: { closest: () => ({ download, href: url }) }, preventDefault() { cancelled = true } })
      } })
    } finally {
      expect(cancelled).toBeTrue()
      expect(api.createObjectURL).toBe(create)
      expect(listener).toBeUndefined()
    }
  }
  const json = 'application/json;charset=utf-8'
  expect(await run('PLAN.json', href, json)).toEqual({ text: body })
  for (const [name, url, type] of [
    ['wrong.json', href, json], ['PLAN.json', origin, json], ['PLAN.json', href + '-other', json],
    ['PLAN.json', href, 'text/plain'],
  ] as const) {
    await expect(run(name, url, type)).rejects.toThrow('unexpected experiment export')
  }
})

test('paired import sends the raw UTF-8 file and yields a distinct below-threshold record', async () => {
  const changes: Event[] = []
  const input = { files: [] as File[], dispatchEvent: (event: Event) => changes.push(event) }
  class Transfer {
    files: File[] = []
    items = { add: (file: File) => this.files.push(file) }
  }
  const selector = 'input[type="file"]'
  const inject = new Function('document', 'DataTransfer', injectPairedFile(selector))
  inject({ querySelector: (s: string) => s === selector && input }, Transfer)
  expect(changes).toHaveLength(1)
  expect(changes[0]!.type).toBe('change')
  expect(changes[0]!.bubbles).toBeTrue()
  const file = input.files[0]!
  expect(file.name).toBe(pairedFileName)
  const text = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(await file.arrayBuffer())
  expect(text).toBe(pairedSample)
  expect(text.startsWith('\uFEFFissue_time\t')).toBeTrue()
  expect(text.split('\r\n')).toHaveLength(6)
  const localTrial = evaluateLocalTrial({
    version: 1, method: 'paired-mae', endTime: '2024-07-02T00:00Z', threshold: 1, count: 4, stepHours: 6, unit: 'K',
  }, text)
  expect(localTrial.sourceDigest).toBe(pairedDigest)
  expect(evaluateLocalTrial(localTrial.spec, text.replaceAll('\r\n', '\n')).sourceDigest).not.toBe(pairedDigest)
  expect(localTrial.status).toBe('not-met')
  expect(localTrial.paired).toEqual({
    baselineMae: 2, candidateMae: 1.4375, reduction: 0.5625, leadHours: 12, baselineRmse: 2, candidateRmse: 1.625,
  })
  const actual = formatRecord({
    ...view, report: { ...report, evidence: [report.evidence[0]!], localTrial },
  }, key => zh[key])
  expect(actual).toBe(pairedMarkdown)
  expect(actual).not.toContain(pairedFileName)
  expect(actual).not.toContain('issue_time')
})

test('trial smoke cancels downloads and accepts only the isolated sample record', async () => {
  const actual = formatRecord({
    ...view,
    report: {
      ...report, evidence: [report.evidence[0]!],
      localTrial: {
        spec: { version: 1, method: 'rain-24h', endTime: '2024-07-02T00:00Z', threshold: 30 },
        status: 'met', validRows: 24, expectedRows: 24, outsideRows: 0,
        issues: [], rain: { totalMm: 30 }, sourceDigest: rainDigest,
      },
    },
  }, key => en[key])
  expect(actual).toBe(rainMarkdown)
  const origin = 'http://127.0.0.1:1'
  const planFor = (record: string) =>
    JSON.stringify(JSON.parse(record.split('```json\n')[1]!.split('\n```')[0]!).spec, null, 2) + '\n'
  async function intercept(text: string, download: string, href = 'blob:' + origin + '/fixture',
    probe = captureTrialExport, plan = planFor(probe === capturePairedExport ? pairedMarkdown : rainMarkdown)) {
    const arm = new Function('document', 'location', 'URL', 'fetch', probe)
    const dataset = { trialExport: '' }
    let listener: (event: unknown) => Promise<void>
    let cancelled = false
    let reads = 0
    const url = { createObjectURL: (_blob: unknown) => 'blob:' + origin + '/fixture' }
    let registered = 0
    const install = () => arm({
      documentElement: { dataset },
      addEventListener(type: string, handler: typeof listener, capture: boolean) {
        if (type === 'click' && capture) {
          registered++
          listener = handler
        }
      },
    }, { origin }, url, () => { throw Error('The export check cannot fetch a URL') })
    install()
    // A transport EOF can lose the acknowledgement after successful setup.
    install()
    expect(registered).toBe(1)
    const planBlob = new Blob([plan], { type: 'application/json;charset=utf-8' })
    const planUrl = url.createObjectURL(planBlob)
    await listener!({
      target: { closest: () => ({ download: 'local-trial-plan.json', href: planUrl }) },
      preventDefault: () => { cancelled = true },
    })
    expect(cancelled).toBeTrue()
    if (dataset.trialExport !== 'plan-verified') return [dataset.trialExport, reads]
    cancelled = false
    const blob = new Blob([text])
    url.createObjectURL({ arrayBuffer() { reads++; return blob.arrayBuffer() } })
    const pending = listener!({
      target: { closest: () => ({ download, href }) },
      preventDefault: () => { cancelled = true },
    })
    expect(cancelled).toBeTrue()
    await pending
    return [dataset.trialExport, reads]
  }
  expect(await intercept(actual, 'local-trial.md')).toEqual(['verified', 1])
  for (const plan of [planFor(pairedMarkdown), planFor(actual) + 'private', '\uFEFF' + planFor(actual), actual]) {
    expect(await intercept(actual, 'local-trial.md', undefined, captureTrialExport, plan)).toEqual(['rejected', 0])
  }
  expect(await intercept(actual + 'private', 'local-trial.md')).toEqual(['rejected', 1])
  expect(await intercept(actual, 'other.md')).toEqual(['rejected', 0])
  expect(await intercept(actual, 'local-trial.md', origin + '/raw')).toEqual(['rejected', 0])
  expect(await intercept(actual, 'local-trial.md', 'blob:' + origin + '/other')).toEqual(['rejected', 0])
  expect(await intercept(pairedMarkdown, 'local-trial.md', undefined, capturePairedExport)).toEqual(['verified', 1])
  expect(await intercept('\uFEFF' + pairedMarkdown, 'local-trial.md', undefined, capturePairedExport)).toEqual(['rejected', 1])
  expect(await intercept(actual, 'local-trial.md', undefined, capturePairedExport)).toEqual(['rejected', 1])
})
