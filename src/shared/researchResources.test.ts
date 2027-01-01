import { expect, test } from 'bun:test'
import { computeReceiptSchema, emptyResources, resourceActionSchema, resourceLedger, resourceStateSchema } from './researchResources.js'

const site = 'lab-1'
const resources = { cpu: 12, gpu: 3, seconds: 2400, storageBytes: 5_000_000_000_000 }
const request = { type: 'request', mode: 'external', site, goal: 'Regional comparison', resources }

test('the default project has no grants and resource requests carry quantities only', () => {
  const project = resourceStateSchema.parse(emptyResources())
  expect(resourceLedger(project, site, 1).available.cpu).toBe(0)
  expect(resourceActionSchema.safeParse(request).success).toBe(true)
  for (const patch of [{ site: '/tmp/job' }, { grant: resources }, { command: 'run' }, { goal: ' ' }]) {
    expect(resourceActionSchema.safeParse({ ...request, ...patch }).success).toBe(false)
  }
  for (const patch of [{ gpu: -1 }, { cpu: 0 }, { seconds: 1.5 }, { storageBytes: 2 ** 53 }]) {
    expect(resourceActionSchema.safeParse({ ...request, resources: { ...resources, ...patch } }).success).toBe(false)
  }
})

test('CPU and GPU slots return only after a recorded terminal state, usage survives renewal', () => {
  const pool = { site, goal: 'Test', mode: 'external', status: 'approved', resources, grant: resources,
    requestedAt: 1, nodeId: 'root', expiresAt: 10_000_000, reference: 'request 4' }
  const plan = { version: 1, site, treeId: 't', nodeId: 'a', ticketId: 'r1',
    method: 'regional-errors', resources: { cpu: 4, gpu: 1, seconds: 400, storageBytes: 800_000_000_000 } }
  const project = resourceStateSchema.parse({ ...emptyResources(), pools: [pool],
    assets: [{ site, nodeId: 'a', locator: 'ocean', revision: 'v2', kind: 'data', bytes: 1_000_000_000_000 }],
    tickets: [
      { plan, status: 'unknown', jobId: '10', createdAt: 1, updatedAt: 2 },
      { plan: { ...plan, ticketId: 'r2' }, status: 'failed', jobId: '11', createdAt: 1, updatedAt: 2,
        usage: { actualSeconds: 60, exitCode: 2, reference: 'accounting' } },
    ],
  })
  const usage = resourceLedger(project, site, 3)
  expect(usage.available).toEqual({ cpu: 8, gpu: 2, seconds: 1940, storageBytes: 3_200_000_000_000 })
  expect(usage.reserved).toEqual(plan.resources)
  expect(usage.used.seconds).toBe(60)
  expect(resourceLedger(project, site, pool.expiresAt - 15_000).available.seconds).toBe(15)
  expect(resourceLedger(project, site, pool.expiresAt).available.cpu).toBe(0)
  expect(resourceLedger(project, site, pool.expiresAt - 15_000).startWindow).toBe(15)
  // Reducing a grant below earlier reservations blocks every new dispatch.
  project.pools[0]!.grant!.gpu = 0
  expect(resourceLedger(project, site, 3).available.cpu).toBe(0)
  expect(resourceLedger(project, site, 3).startWindow).toBe(0)
})

test('receipt shape is bounded and the outcome must belong to its method', () => {
  const plan = { version: 1, site, treeId: 't', nodeId: 'a', ticketId: 'r1', method: 'classification', resources }
  const valid = (result: unknown) => resourceActionSchema.safeParse({
    type: 'receipt', ticketId: 'r1',
    receipt: { plan, result, summary: 'Review', sourceDigest: '1'.repeat(64), outputDigest: '2'.repeat(64),
      environment: { system: 'linux', python: '3.11', jobId: '11', engine: 'cloudspire-compute-v1' } },
  }).success
  const leak = { status: 'leakage', train: 3, test: 2, leakedSamples: 0, leakedBlocks: 2 }
  expect(valid(leak)).toBe(true)
  expect(valid({ ...leak, candidateAccuracy: '1' })).toBe(false)
  expect(valid({ status: 'bounded', checked: 1, lower: 1, upper: 1 })).toBe(false)
  const group = { region: 'bay', label: 'land', count: 1, baselineCorrect: 1, candidateCorrect: 0,
    baselineErrors: 0, candidateErrors: 1 }
  const result = { status: 'complete', train: 1, test: 1, baselineAccuracy: '1', candidateAccuracy: '0', groups: [group] }
  expect(valid(result)).toBe(true)
  expect(valid({ ...result, candidateAccuracy: '1' })).toBe(false)
  expect(valid({ ...result, test: 2, groups: [group, group] })).toBe(false)
  expect(valid({ ...leak, leakedBlocks: 3 })).toBe(false)
  const third = { ...result, test: 3, groups: [{ ...group, count: 3, baselineErrors: 2, candidateErrors: 3 }] }
  expect(valid({ ...third, baselineAccuracy: '0.333333333333' })).toBe(true)
  expect(valid({ ...third, baselineAccuracy: '0.333333333334' })).toBe(false)
  expect(valid({ ...third, baselineAccuracy: 'invalid' })).toBe(false)
  expect(valid({ ...result, groups: [{ ...group, candidateErrors: 0 }] })).toBe(false)
  for (const groups of [Array(1025).fill(group), [[[[[[[[[1]]]]]]]]], [{ ...group, label: '\uD800' }], []]) {
    expect(valid({ ...result, groups, test: groups.length })).toBe(false)
  }
  for (const train of [2 ** 53, null, 1.5]) {
    expect(valid({ ...result, train })).toBe(false)
  }
})

test('a grid import binds the common mask, weighted rank, operating clocks and coverage', () => {
  const overall = { count: 4, missing: 0, baselineMae: '2', candidateMae: '1.5', baselineRmse: '2',
    candidateRmse: '2.12132034356', maeReduction: '0.5' }
  const byArea = { ...overall, candidateMae: '2.7', candidateRmse: '2.846049894152', maeReduction: '-0.7' }
  const validTime = '2025-06-10T12:00:00Z'
  const decision = { cutoff: '2025-06-10T03:00:00Z', candidateAvailable: '2025-06-10T03:00:00Z',
    baselineAvailable: '2025-06-10T02:00:00Z' }
  const grid = { standardName: 'air_temperature', validTime, forecastReferenceTime: '2025-06-10T00:00:00Z',
    weighting: 'cell_area', coverage: '1', matchedWeight: '20000000', totalWeight: '20000000',
    orderChanged: true, xarray: '2025.6.1', byArea, decision }
  const groups = [{ ...overall, region: grid.standardName, station: 'grid', season: validTime }]
  const accepted = (change: object = {}) => computeReceiptSchema.safeParse({
    plan: { version: 1, site, treeId: 't', nodeId: 'a', ticketId: 'r1', method: 'regional-errors', resources },
    summary: 'Review', sourceDigest: '1'.repeat(64), outputDigest: '2'.repeat(64),
    result: { status: 'complete', overall, groups, unit: 'K', grid: { ...grid, ...change } },
    environment: { system: 'linux', python: '3.11', jobId: '11', engine: 'cloudspire-compute-v1' },
  }).success
  expect(accepted()).toBe(true)
  for (const change of [{ byArea: { ...byArea, count: 3 } }, { byArea: { ...byArea, candidateRmse: '2' } },
    { byArea: { ...byArea, maeReduction: '0.5' } }, { matchedWeight: '19999999' }, { coverage: '0.9' },
    { orderChanged: false }, { validTime: '2025-06-11T00:00:00Z' }, { weighting: 'weatherbenchX' },
    { decision: { ...decision, baselineAvailable: '2025-06-10T03:00:01Z' } }, { forecastReferenceTime: undefined }]) {
    expect(accepted(change)).toBe(false)
  }
  expect(accepted({ weighting: 'weatherbenchX', weightingSource: 'a'.repeat(64) })).toBe(true)
})

test('reconciles weighted errors and rounded values independently of the reported totals', () => {
  const valid = (method: string, result: unknown) => computeReceiptSchema.safeParse({
    plan: { version: 1, site, treeId: 't', nodeId: 'a', ticketId: 'r1', method, resources },
    result, summary: 'Review', sourceDigest: '1'.repeat(64), outputDigest: '2'.repeat(64),
    environment: { system: 'linux', python: '3.11', jobId: '11', engine: 'cloudspire-compute-v1' },
  }).success
  const overall = { count: 3, missing: 0, baselineMae: '1.666666666667', candidateMae: '1',
    baselineRmse: '1.732050807569', candidateRmse: '1', maeReduction: '0.666666666667' }
  const group = { region: 'north', station: 'A', season: 'winter', count: 1, missing: 0,
    baselineMae: '1', baselineRmse: '1', candidateMae: '1', candidateRmse: '1', maeReduction: '0' }
  const groups = [group, { ...group, station: 'B', count: 2, baselineMae: '2', baselineRmse: '2', maeReduction: '1' }]
  const report = { status: 'complete', unit: 'degC', overall, groups }
  expect(valid('regional-errors', report)).toBe(true)
  for (const delta of [{ baselineRmse: '1.8' }, { baselineMae: '1.5', maeReduction: '0.5' },
    { candidateRmse: '0.9' }, { maeReduction: '0' }, { baselineMae: 'bad' }, { count: 2.5 }]) {
    expect(valid('regional-errors', { ...report, overall: { ...overall, ...delta } })).toBe(false)
  }
  expect(valid('regional-errors', { ...report, groups: [group, { ...groups[1], station: 'A' }] })).toBe(false)
  const solution = { status: 'complete', sense: 'max', baselineObjective: 3, objective: 2, solution: [1], variables: ['x'] }
  expect(valid('integer-program', solution)).toBe(false)
  expect(valid('integer-program', { ...solution, sense: 'min' })).toBe(true)
})

test('a consistent group and total must still admit the reported MAE and RMSE at worker precision', () => {
  function accepts(count: number, mae: string, rmse: string) {
    const overall = { count, missing: 0, baselineMae: mae, baselineRmse: rmse,
      candidateMae: '0', candidateRmse: '0', maeReduction: mae }
    return computeReceiptSchema.safeParse({
      plan: { version: 1, site, treeId: 't', nodeId: 'a', ticketId: 'r1', method: 'regional-errors', resources },
      result: { status: 'complete', unit: 'degC', overall,
        groups: [{ region: 'bay', station: 'A', season: 'summer', ...overall }] },
      summary: 'Review', sourceDigest: '1'.repeat(64), outputDigest: '2'.repeat(64),
      environment: { system: 'linux', python: '3.11', jobId: '11', engine: 'cloudspire-compute-v1' },
    }).success
  }

  expect(accepts(2, '0', '0')).toBe(true)
  expect(accepts(2, '0', '5')).toBe(false)
  expect(accepts(2, '1', '2')).toBe(false)
  // A single error of 1 among two pairs attains the upper bound before rounding.
  expect(accepts(2, '0.5', '0.707106781187')).toBe(true)
  expect(accepts(2, '0.5', '0.707106781188')).toBe(false)
  expect(accepts(3, '0.000000333333', '0.00000057735')).toBe(true)
  // One 0.000001 error among two million pairs rounds MAE to zero (ties to even).
  expect(accepts(2_000_000, '0', '0.000000000707')).toBe(true)
  expect(accepts(1_999_999, '0', '0.000000000707')).toBe(false)
  expect(accepts(2_000_000, '0', '0.000000000706')).toBe(false)
  expect(accepts(2_000_000, '0', '0.000000000708')).toBe(false)
  // At twice that size, one and two single-step errors are possible, but no fractional squared step.
  expect(accepts(4_000_000, '0', '0.0000000005')).toBe(true)
  expect(accepts(4_000_000, '0', '0.0000000006')).toBe(false)
  expect(accepts(4_000_000, '0', '0.000000000707')).toBe(true)
  // One maximal signed difference among four pairs. A floating-point comparison loses the last digit.
  expect(accepts(4, '499999999999.9999995', '999999999999.999999')).toBe(true)
  expect(accepts(4, '499999999999.9999995', '999999999999.999999000001')).toBe(false)
})
