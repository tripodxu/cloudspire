import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { compareWork } from '../../src/server/services/research/brainstorm/analysis.js'
import { createArtifacts, researchQueries } from '../../src/server/services/research/brainstorm/artifacts.js'
import { runInput } from '../../src/server/services/research/brainstorm/contracts.js'
import { evaluateLocalTrial } from '../../src/server/services/research/brainstorm/localTrial.js'
import { amendments, assignmentKeys } from '../../src/services/research/context/amendments.js'
import { resolveResearchSelection } from '../../src/shared/research.js'
import { localTrialResultSchema, localTrialSchema } from '../../src/shared/researchLocalTrial.js'

// The optional path supplies data only. Always use the current checkout's product code.
const [bundle, ...extra] = process.argv.slice(2)
assert(!extra.length, 'Usage: bun --no-env-file --no-install examples/research-demo/check.ts [bundle-directory]')
const root = bundle ? resolve(bundle) : import.meta.dir
const read = (file: string) => readFileSync(join(root, file), 'utf8')

async function checkEvidence() {
  const sources = ['release', 'review'].map(name => read(`github/${name}.txt`).trim())
  const input = runInput.parse({
    requestId: 'demo', language: 'zh', question: read('data/question.txt').trim(),
    materials: ['发布说明', '复核意见'].map((name, i) => ({
      title: `Nimbus-12 v1.1.0 ${name}（合成）`, text: sources[i],
    })),
    chosen: { online: false }, budget: { calls: 0, tokens: 0, concurrency: 1, seconds: 30 }, strategy: 'batch',
  })
  const selection = resolveResearchSelection({ version: 1, brainstorm: true })
  const local = createArtifacts('demo', input.materials, selection, new AbortController().signal)
  const queries = researchQueries(input.question)
  const { hits, coverage } = await local.search(queries)
  const report = compareWork(input, queries, hits, [coverage])
  assert.equal(report.evidence.length, 2)
  assert.equal(report.conflicts.length, 1)
  assert.equal(report.gaps.length, 1)
  assert.equal(report.candidates.length, 0)
  const links = report.conflicts[0]!.links
  for (const [i, relation] of ['supports', 'contradicts'].entries()) {
    const link = links.find(row => row.relation === relation)
    assert(link, relation)
    const original = await local.original(link.ref)
    assert.equal(original, sources[i], relation)
    const evidence = report.evidence.find(item => item.ref.digest === link.ref.digest)
    assert.equal(evidence?.quote, original!.slice(link.ref.start, link.ref.end), relation)
  }
  console.log('PASS  两条引文回查、一个分歧、一个缺口，模型预算为零')
}

function checkConversation() {
  const blocks = read('agent/conversation.md').matchAll(/^```text\r?\n([\s\S]*?)\r?\n```$/gm)
  const [draft, correction, withdrawal, question] = Array.from(blocks, m => m[1]!)
  assert(draft && correction && withdrawal && question, 'Missing conversation turns')
  const keys = ['n12_last_k', 'n12_alt_gate_k']
  assert.deepEqual([...assignmentKeys(draft)], keys)
  const changes = amendments([draft, correction, withdrawal], false)
  for (const [i, key] of keys.entries()) {
    const change = changes.get(key)
    assert(change && change.block === i + 1 && change.withdrawn === (i === 1), key)
    assert(question.toLowerCase().includes(key), key)
  }
  assert.equal(correction.trim(), '更正 N12_LAST_K=285.75')
  assert.equal(amendments([question], true).size, 0, 'The final question must not amend the data')
  console.log('PASS  四轮对话中的初值、更正、撤回和回读问题')
}

function checkTrials() {
  // Preserve the original CSV bytes, including the last newline used for the digest.
  const plan = (name: string) => localTrialSchema.parse(JSON.parse(read(`data/${name}.json`)))
  const temperature = evaluateLocalTrial(plan('temperature'), read('data/temperature.csv'))
  const rain = evaluateLocalTrial(plan('rain'), read('data/rain.csv'))
  assert.equal(temperature.status, 'not-met')
  assert.deepEqual(temperature.paired, {
    leadHours: 12, baselineMae: 2, candidateMae: 1.4375, reduction: 0.5625, baselineRmse: 2, candidateRmse: 1.625,
  })
  assert.equal(rain.status, 'met')
  assert.equal(rain.rain?.totalMm, 30)
  console.log('PASS  温度 MAE 改善 0.5625 K，24 小时降水合计 30 mm')
  if (!bundle) return

  const draft = read('data/temperature-draft.csv')
  assert.equal(draft.trimEnd(), read('data/temperature.csv').trimEnd().replace(/,285\.75$/, ',284'))
  const initial = evaluateLocalTrial(temperature.spec, draft)
  assert.equal(initial.status, 'met')
  assert.equal(initial.paired?.reduction, 1)
  const missing = read('data/rain-missing.csv')
  assert.equal(missing.trimEnd(), read('data/rain.csv').replace(/^2024-07-01T12:00Z,.*\r?\n/m, '').trimEnd())
  for (const [file, spec, issue] of [
    ['data/rain-missing.csv', rain.spec, 'coverage'],
    ['checks/mixed-lead.csv', temperature.spec, 'lead'],
    ['checks/mixed-unit.csv', temperature.spec, 'unit'],
    ['checks/duplicate-time.csv', rain.spec, 'duplicate'],
  ] as const) {
    const result = evaluateLocalTrial(spec, read(file))
    assert.equal(result.status, 'insufficient', file)
    assert.equal(result.issues[0]?.code, issue, file)
  }
  for (const [name, result] of Object.entries({ temperature, rain })) {
    const record = read(`reference/${name}.md`).match(/^```json\r?\n([\s\S]*?)\r?\n```$/m)
    assert(record, name)
    assert.deepEqual(localTrialResultSchema.parse(JSON.parse(record[1]!)), result, name)
  }
  console.log('PASS  初稿、四个异常样本、两份独立复算记录与样本指纹')
}

await checkEvidence()
checkConversation()
checkTrials()
