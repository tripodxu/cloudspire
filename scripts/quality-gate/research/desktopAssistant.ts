import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import type { ResearchDatasetMetadata } from '../../../desktop/src/lib/desktopHost/researchDataset'
import { createSyntheticPdf } from '../../../src/server/services/research/library/pdfFixture'
import { reportFolder, reportPrivate } from './desktopTableReport'

export const assistantFileName = 'outside project study.pdf'
export const assistantQuestion = 'Can this rainfall event reach 35 mm in 24 hours?'
export const draftExcerpt = 'A rainfall event may extend across the full day. Check every hourly interval before adding amounts.'
export const ordinaryPrompt = 'Reply to this ordinary message.'
export const grid = {
  name: 'isolated-grid.nc', variable: 'reading_g17',
  start: '2003-01-01T00:00:00.000Z', end: '2003-01-01T12:00:00.000Z',
}
export const columns = { name: 'isolated-names.csv', fields: ['site_h29', 'reading_h29'] }
export const headerQuestion = 'Which measurement units were declared for ' + columns.fields[1] + '?'
// Separate identifiers from the single-file turns so stale results can't
// satisfy the directory checks. Neither inventory source has data rows.
export const dataFolder = {
  name: 'isolated-folder-q84', table: 'stations-q84.tsv', fields: ['site_q84', 'observed_q84'],
  dataset: 'analysis-q84.nc', variable: 'estimated_q84',
}
export const folderQuestion = 'Which units were declared for ' + dataFolder.fields[1] + ' and ' + dataFolder.variable + '?'
export function folderPrompt(home: string, name = dataFolder.name) {
  return 'Data folder: "' + join(home, name) + '"'
}

// A separate, unambiguous header. The two differences are +2 and −1.
// Their positive mean changes sign when the first pair is removed.
const pairHeader = 'time\tforecast\tobs'
const pairTable = 'measurements-j63.tsv'
const pairRows = Buffer.from([
  pairHeader, '2018-01-01T00:00Z\t24.125\t22.125', '2018-01-01T01:00Z\t6.625\t7.625',
].join('\n'))
const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
function proposalPdf(name: string, title: string, excerpt: string) {
  const bytes = createSyntheticPdf([['Results', excerpt]], { title, author: 'Synthetic' })
  return { name, title, excerpt, data: Buffer.from(bytes).toString('base64'), digest: digest(bytes) }
}
export const proposalFolder = {
  name: 'isolated-pairs-j63', table: pairTable, header: pairHeader,
  question: 'Using the papers and tables, propose a testable hypothesis.',
  point: 'What is obs minus forecast at 2018-01-01T01:00Z?',
  headerDigest: digest(JSON.stringify([pairTable, ...pairHeader.split('\t')])),
  data: pairRows.toString('base64'), tableDigest: digest(pairRows),
  papers: [
    proposalPdf('comparison-j63.pdf', 'Station comparison J63', 'The mean bias of forecast against obs was positive.'),
    proposalPdf('control-j63.pdf', 'Radar comparison J63', 'The mean bias of forecast against radar was negative.'),
  ] as const,
}

// Distinct literal flags, a nearby accepted reading and an unobserved label.
// Only the first turn supplies the path. The last turn changes just the rule.
const signalField = 'signal_v71'
const signalDay = '2016-05-09T00:'
const change = 'change in ' + signalField + ' from ' + signalDay + '00Z to ' + signalDay
export const signalTable = {
  name: 'isolated-signal.csv',
  field: signalField,
  missingTime: signalDay + '20:00.000Z',
  data: Buffer.from([
    'time,' + signalField + ',QC',
    signalDay + '00Z,14,01',
    signalDay + '12Z,7314.625,invalid',
    signalDay + '19Z,8,01',
    signalDay + '30Z,5,1',
  ].join('\n')).toString('base64'),
  restricted: 'keep only QC = 01; ' + change + '30Z',
  absent: change + '20Z',
  expanded: 'keep only QC = 01 or 1; ' + change + '30Z',
  earlier: change + '19Z',
}

// Both local questions use the same two selected sources. The first term
// occurs in the fixture PDF, while the second must not inherit a highlight.
const excerptPrompt = 'Do the papers explain these observations using '
export const paperTerms = {
  match: 'hourly interval',
  absent: 'sensor drift',
}
export const paperTermsQuestion = 'keep only QC = 01 or 1; ' + excerptPrompt + '"' + paperTerms.match + '"?'
export const paperTermsFollowUp = excerptPrompt + '"' + paperTerms.absent + '"?'

export function paperTableQuestion(pdf: string, table: string, question = signalTable.expanded) {
  return [question, '"' + pdf + '"', '"' + table + '"'].join('\n')
}

export type AssistantFile = { path: string; data: string }
const literal = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c')

// No filesystem bridge: a single literal path returns a copy of the synthetic
// bytes already in the isolated page. Siblings and traversal never resolve.
export function assistantReader(file: AssistantFile) {
  assert.equal(basename(file.path), assistantFileName)
  return 'async path => path === ' + literal(file.path) + ' ? ' + literal({ name: assistantFileName, data: file.data }) + ' : null'
}

// Only the signal, paired and report tables have rows. Record operations,
// never paths. Separate the paired table from the PDF reads it precedes.
export function assistantFiles(file: AssistantFile) {
  const folder = dirname(file.path)
  const directory = join(folder, dataFolder.name)
  const table = join(directory, dataFolder.table)
  const dataset = join(directory, dataFolder.dataset)
  const paired = join(folder, proposalFolder.name)
  const sample = join(paired, proposalFolder.table)
  const papers = proposalFolder.papers.map(({ name }) => join(paired, name))
  const comparison = join(folder, reportFolder.name)
  const forecasts = join(comparison, reportFolder.table)
  const units = 'hours since 2003-01-01'
  const metadata = (variable: string): ResearchDatasetMetadata => ({
    format: 'CDF-2', status: 'ok', dimensions: [{ name: 'time', size: 3, unlimited: false }],
    variables: [
      { name: 'time', type: 'double', dimensions: ['time'], units },
      { name: variable, type: 'float', dimensions: ['time'], units: 'K' },
    ],
    time: { source: 'coordinate', variable: 'time', units, start: grid.start, end: grid.end },
  })
  return `(() => {
    const calls = []
    const read = ${assistantReader(file)}
    return {
      smokeReads: () => calls.slice(),
      listResearchData: async path => {
        calls.push('directory')
        if (path === ${literal(paired)}) return ${literal([sample])}
        if (path === ${literal(comparison)}) return ${literal([forecasts])}
        return path === ${literal(directory)} ? ${literal([table, dataset])} : null
      },
      listResearchPapers: async path => {
        calls.push('papers')
        return path === ${literal(paired)} ? ${literal(papers)} : null
      },
      readResearchFile: async path => {
        if (path === ${literal(sample)}) {
          calls.push('table')
          return ${literal({ name: proposalFolder.table, data: proposalFolder.data })}
        }
        const index = ${literal(papers)}.indexOf(path)
        if (index >= 0) {
          calls.push('pdf')
          return ${literal(proposalFolder.papers.map(({ name, data }) => ({ name, data })))}[index]
        }
        calls.push('file')
        if (path === ${literal(forecasts)}) return ${literal({ name: reportFolder.table, data: reportFolder.data })}
        if (path === ${literal(join(folder, signalTable.name))}) {
          return ${literal({ name: signalTable.name, data: signalTable.data })}
        }
        return read(path)
      },
      readResearchTableHeader: async path => {
        calls.push('header')
        if (path === ${literal(sample)}) return ${literal(proposalFolder.header)}
        if (path === ${literal(forecasts)}) return ${literal(reportFolder.header)}
        if (path === ${literal(table)}) return ${literal(dataFolder.fields.join('\t'))}
        return path === ${literal(join(folder, columns.name))} ? ${literal(columns.fields.join(','))} : null
      },
      inspectResearchDataset: async path => {
        calls.push('dataset')
        if (path === ${literal(dataset)}) return ${literal(metadata(dataFolder.variable))}
        if (path !== ${literal(join(folder, grid.name))}) throw Error('Unknown fixture')
        return ${literal(metadata(grid.variable))}
      },
    }
  })()`
}

export function verifyNoInventory(raw: string) {
  const markers = [grid.name, grid.variable, columns.name, ...columns.fields,
    dataFolder.name, dataFolder.table, dataFolder.dataset, dataFolder.variable, ...dataFolder.fields,
    proposalFolder.name, proposalFolder.table, proposalFolder.question, proposalFolder.data, '24.125',
    proposalFolder.point, '7.625', '6.625',
    proposalFolder.tableDigest, proposalFolder.headerDigest, ...proposalFolder.papers.flatMap(paper => Object.values(paper)),
    ...reportPrivate, reportFolder.table, reportFolder.digest,
    signalTable.name, signalTable.data, signalField, signalDay, '7314.625', excerptPrompt, paperTerms.absent]
  assert.ok(markers.every(value => !raw.includes(value)), 'Local inventory left the research panel')
}

// Require a positive control. An empty response cannot demonstrate that
// the isolated composer's history was checked in the right session.
export function verifyAssistantPrompts(entries: readonly { display: string }[]) {
  assert.ok(Array.isArray(entries) && entries.length > 0 && entries.every(item => item.display === ordinaryPrompt),
    'Expected only the ordinary chat prompt in this fixture session')
  verifyNoInventory(JSON.stringify(entries))
}

// Check the ordinary SDK's received prompts, independent of what the chat
// bubbles render. A leaked research turn, attachment or prompt prefix fails.
export function verifyAssistantHistory(raw: string) {
  const records = raw.split('\n').filter(Boolean).map(line => JSON.parse(line))
  verifyNoInventory(raw)
  assert.ok([assistantFileName, assistantQuestion, draftExcerpt, paperTerms.match].every(marker => !raw.includes(marker)),
    'Research material leaked to the ordinary transcript')
  assert.deepEqual(records.filter(row => row.type === 'user').map(row => row.message.content), [ordinaryPrompt])
  assert.ok(records.some(row => row.type === 'assistant' &&
    row.message.content?.some((block: { text?: string }) => block.text === 'Echo: ' + ordinaryPrompt)))
}
