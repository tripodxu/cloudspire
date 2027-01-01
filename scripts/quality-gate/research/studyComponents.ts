import { createHash } from 'node:crypto'
import { compareWork, reviewOrder } from '../../../src/server/services/research/brainstorm/analysis'
import { runInput } from '../../../src/server/services/research/brainstorm/contracts'
import { applyResponse, limitReview, packet } from '../../../src/server/services/research/brainstorm/inference'
import { createEvidenceRef } from '../../../src/services/research/evidence'
import { scoreTable } from '../../../src/tools/ResearchStudyTool/columns'
import { joinForecastTables } from '../../../src/tools/ResearchStudyTool/forecastTables'
import { inspectCalculation, tableSupport } from '../../../src/tools/ResearchStudyTool/inspection'
import { forecastTableTiming } from '../../../src/tools/ResearchStudyTool/measurementKeys'
import type { MeasurementSpec } from '../../../src/tools/ResearchStudyTool/measurements'
import { checkRawScores, reviewBaseline } from '../../../src/tools/ResearchStudyTool/pairReview'
import type { StudySource } from '../../../src/tools/ResearchStudyTool/sources'

type Fixture = {
  tables: [string, string, string]
  comparison: MeasurementSpec
  question: string
  excerpts: string[]
  proposals: string
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const bytes = (obj: object) => Buffer.byteLength(JSON.stringify(obj))

// Replay frozen proposals through the normal citation checks and display ranking.
// The local challenge packet is measured only, never dispatched.
function prepareReview({ question, excerpts, proposals }: Fixture) {
  const materials = excerpts.map((text, i) => ({ title: 'row.' + (i + 1), text, upstream: 'sample' }))
  const input = runInput.parse({ requestId: 'offline', question, materials, language: 'en',
    chosen: { online: false }, strategy: 'batch', budget: { calls: 0, tokens: 0, concurrency: 1, seconds: 10 } })
  const evidence = materials.map(({ title, text, upstream }) => ({
    title, quote: text, upstream, ref: createEvidenceRef({ kind: 'artifact', scopeId: input.requestId,
      sourceId: title, revision: sha256(text), unitId: 'text', text }, 0, text.length),
  }))
  const report = compareWork(input, [], evidence, [])
  const conflicts = report.conflicts.flatMap(c => c.links)
  const proposal = packet('propose', input, evidence, [], conflicts)
  if (!applyResponse(proposals, proposal, report, input)) throw Error('Invalid frozen proposals')
  const challenge = packet('challenge', input, evidence, report.candidates, conflicts)
  const display = report.candidates.map(row => row.id)
  if (display.length !== 2) throw Error('Expected both frozen proposals')
  return function oneSlot(reorder: boolean) {
    const order = reorder ? reviewOrder(report.candidates, conflicts) : display
    const { request, reviewIds } = limitReview(challenge, order.slice(0, 1))
    const { evidence, candidates } = JSON.parse(request.content) as {
      evidence: { id: string, text: string }[]
      candidates: { id: string, citedAs: { contradicts?: string[] } }[]
    }
    if (reviewIds.size !== 1 || candidates.length !== 1) throw Error('Expected one review slot')
    return { id: candidates[0]!.id, counter: candidates[0]!.citedAs.contradicts ?? [],
      evidence, contentBytes: Buffer.byteLength(request.content) }
  }
}

// A component experiment, not a replay of a historical build. IDs identify
// in-memory fixtures only. No file reads, model requests or persistent receipts.
export function studyComponents(fixture: Fixture) {
  const { comparison, tables } = fixture
  const receipts = tables.map((text, index) => ({
    text, sourceHash: sha256(text).slice(0, 12), id: sha256(index + ':' + text).slice(0, 24),
  }))
  const name = comparison.left.variable
  const { joined, text, columns } = joinForecastTables(receipts[0]!, receipts[1]!, receipts[2]!,
    { reference: name, estimate: name, baseline: name, keys: ['station_id'] }, comparison)
  const timing = forecastTableTiming(text, columns, comparison)
  if (!timing || 'issue' in timing || timing.timing !== 'source-cutoff') throw Error('Forecast cutoff unavailable')
  const stats = scoreTable(text, columns)
  const base = reviewBaseline(text, columns, stats)
  if (!base?.verified) throw Error('Raw scores could not be checked')
  const digest = sha256(JSON.stringify([tables, comparison]))
  const row: StudySource = { id: digest.slice(0, 24), digest, sourceHash: joined.reference.sourceHash,
    requestDigest: digest, started: 0, index: 1, tool: 'ResearchStudy', kind: 'calculation', state: 'ok',
    objective: 'forecast', text: JSON.stringify({ ...stats, baselineReview: { ...base, independent: false } }) }
  const context = { original: joined.reference.source, method: 'analyze' as const, joined,
    support: tableSupport(undefined, comparison, timing.decisionLeadHours) }
  const oneSlot = prepareReview(fixture)
  function stage(detail: 'full' | 'summary', reorder: boolean) {
    const page = inspectCalculation(row, context, false, undefined, detail)
    return { page, pageBytes: bytes(page), review: oneSlot(reorder) }
  }
  function experiment() {
    // Extract the exact counts for the audit separately from the actual advice
    // in analyze.next. Both use the same rows and neither adds an observation.
    const check = checkRawScores(text, columns, stats)
    const branch = reviewBaseline(text, columns, stats, true)
    if (!check.raw?.verified || !check.note || !branch?.verified || !branch.absolute) throw Error('MAE check unavailable')
    return { ...stage('summary', true), absolute: branch.absolute, opposite: check.opposite,
      note: check.note, noteBytes: Buffer.byteLength(check.note) }
  }
  return {
    inputHash: sha256(JSON.stringify(fixture)), sourceHashes: tables.map(sha256),
    full: stage('full', false), summary: stage('summary', false), reordered: stage('summary', true),
    experiment: experiment(),
  }
}
