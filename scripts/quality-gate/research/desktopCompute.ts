import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { computePlanSchema, computeReceiptSchema } from '../../../src/shared/researchResources'
import { runLoggedCommand } from '../desktop-smoke/execute'

// Capture the actual button's temporary Blob in the isolated renderer. Never
// follow the href or resolve an OS download directory for this smoke test.
export const capturePlan = (button: string) => `(async () => {
  const trigger = (${button})
  const create = URL.createObjectURL
  let pending, plan
  const intercept = event => {
    const link = event.target?.closest?.('a[download]')
    if (!link) return
    event.preventDefault()
    if (link.download === 'PLAN.json' && link.href.startsWith('blob:' + location.origin + '/') &&
        link.href === pending?.href && pending.blob.type === 'application/json;charset=utf-8') plan = pending.blob
  }
  document.addEventListener('click', intercept, true)
  try {
    URL.createObjectURL = blob => {
      const href = create.call(URL, blob)
      pending = { href, blob }
      return href
    }
    trigger.click()
  } finally {
    URL.createObjectURL = create
    document.removeEventListener('click', intercept, true)
  }
  if (!plan || plan.size > 8192) throw Error('Missing or unexpected experiment export')
  return { text: await plan.text() }
})()`

export async function computeExample(raw: string, project: string, out: string, example: 'ocean' | 'leakage') {
  const python = Bun.which(process.platform === 'win32' ? 'python' : 'python3')
  assert.ok(python, 'The optional --assistant-compute path requires Python 3.9+ with SQLite')
  const scripts = join(import.meta.dir, '../../research')
  const input = example === 'ocean' ? join(scripts, 'examples/ocean.csv') : join(project, 'overlap.csv')
  if (example === 'leakage') {
    const rows = readFileSync(join(scripts, 'examples/land.csv'), 'utf8')
    writeFileSync(input, rows.replace('S2,004', 'S1,004'), { flag: 'wx', mode: 0o600 })
  }
  const planFile = join(project, example + '-plan.json')
  const file = join(project, example + '-receipt.json')
  const { text } = JSON.parse(raw)
  assert.equal(typeof text, 'string')
  const plan = computePlanSchema.parse(JSON.parse(text))
  assert.equal(plan.method, example === 'ocean' ? 'regional-errors' : 'classification')
  assert.equal(plan.site, 'local')
  assert.deepEqual(plan.resources, { cpu: 1, gpu: 0, seconds: 60, storageBytes: 1048576 })
  writeFileSync(planFile, text, { flag: 'wx', mode: 0o600 })
  const execute = (action: 'run' | 'verify') => runLoggedCommand([
    python, '-I', '-B', join(scripts, 'research_compute.py'), action, planFile, input, file, '--job-id', 'local',
  ], { cwd: project, logPath: join(out, example + '-compute.log'), timeoutMs: 16_000 })
  const start = performance.now()
  const job = await execute('run')
  const elapsed = Math.ceil((performance.now() - start) / 1000)
  assert.equal(job.stdout.trim(), '1 calculated')
  assert.equal((await execute('verify')).stdout.trim(), '1 verified')
  const receipt = computeReceiptSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
  assert.deepEqual(receipt.plan, plan)
  assert.equal(receipt.sourceDigest, createHash('sha256').update(readFileSync(input)).digest('hex'))
  const { result } = receipt
  if (example === 'ocean') {
    assert.ok('overall' in result)
    assert.deepEqual([result.overall.count, result.overall.baselineMae, result.overall.candidateMae], [4, '2.25', '1.5'])
    assert.deepEqual(result.groups.filter(group => group.maeReduction?.startsWith('-')).map(
      group => [group.region, group.station, group.season, group.baselineMae, group.candidateMae],
    ), [['bay', 'A', 'summer', '1', '3']])
  } else {
    assert.deepEqual(result, { status: 'leakage', train: 2, test: 4, leakedSamples: 0, leakedBlocks: 1 })
  }
  writeFileSync(join(out, example + '-check.json'), JSON.stringify({ receipt, elapsed, exit: job.exitCode, verified: true }, null, 2) + '\n')
  return { file, elapsed, exit: job.exitCode, digest: receipt.outputDigest }
}
