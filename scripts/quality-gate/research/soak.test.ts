import { expect, test } from 'bun:test'
import { assessSoak, residentBytes } from './soak.js'

const mib = 1024 * 1024
const workload = () => {
  const rows = Array.from({ length: 130 }, (_, i) => ({
    index: i + 1, server: '48:123', elapsedMs: (i + 1) * 60_000,
    privateBytes: 110 * mib, rss: 220 * mib, fd: 22, children: 0,
    workMs: 5900, requests: 43, tools: 38,
  }))
  return { initial: { ...rows[0]! }, rounds: rows.slice(0, 120), idle: rows.slice(120) }
}

test('Linux private resident samples exclude shared pages and reject missing counters', () => {
  const rollup = 'Rss: 999 kB\nPrivate_Clean:  30 kB\nPrivate_Dirty: 150 kB\nShared_Dirty: 50 kB\n'
  expect(residentBytes(rollup)).toEqual({ rss: 999 * 1024, privateBytes: 180 * 1024 })
  expect(() => residentBytes(rollup.replace('Private_Dirty', 'Shared_Clean'))).toThrow('Private_Dirty')
})

test('the soak cannot pass on partial data, a changed server, shortened intervals or empty activity', () => {
  const { initial, rounds, idle } = workload()
  expect(assessSoak(initial, rounds, idle).passed).toBeTrue()
  expect(() => assessSoak(initial, rounds.slice(1), idle)).toThrow()
  expect(() => assessSoak(initial, rounds, idle.slice(1))).toThrow()
  for (const fault of [{ index: 100 }, { elapsedMs: 2 }, { fd: NaN }, { server: '48:567' }, { tools: 0 },
    { requests: 1.5 }, { server: undefined }]) {
    const { rounds, idle } = workload()
    Object.assign(rounds[100]!, fault)
    expect(() => assessSoak(initial, rounds, idle)).toThrow()
  }
  idle.at(-1)!.elapsedMs = Infinity
  expect(() => assessSoak(initial, rounds, idle)).toThrow()
})

test('a leftover child at the end or since startup cannot hide in steady medians', () => {
  const { initial, rounds, idle } = workload()
  idle.at(-1)!.children = 1
  expect(assessSoak(initial, rounds, idle).checks.children).toBeFalse()
  for (const row of [...rounds, ...idle]) row.children = 1
  expect(assessSoak(initial, rounds, idle).checks.children).toBeFalse()
  idle.at(-1)!.elapsedMs += 5000
  expect(assessSoak(initial, rounds, idle).checks.cadence).toBeFalse()
})

test('compare steady windows and retain a separate idle check and missed deadline', () => {
  const { initial, rounds, idle } = workload()
  for (const row of rounds.slice(0, 20)) row.privateBytes = 200 * mib // startup is outside both windows
  for (const row of rounds.slice(100)) row.privateBytes += 32 * mib
  const stable = assessSoak(initial, rounds, idle)
  expect(stable.passed).toBeTrue()
  expect(stable.early.privateBytes).toBe(110 * mib)
  for (const row of rounds.slice(100)) row.privateBytes += 1
  for (const row of idle) {
    row.fd += 12
    row.children = 1
  }
  rounds[23]!.workMs = 60_001
  expect(assessSoak(initial, rounds, idle).checks).toEqual({
    privateMemory: false, descriptors: false, children: false, cadence: false,
  })
})
