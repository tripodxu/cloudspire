import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evaluateSoak, parseStressArgs } from './desktop-stress'

function rounds(latePrivate: number, growing = false) {
  return Array.from({ length: 120 }, (_, index) => {
    const cycle = index + 1
    return {
      cycle,
      privateBytes: cycle <= 40 ? 100 * 1024 * 1024 : cycle >= 101 ? latePrivate : 100 * 1024 * 1024,
      processCount: growing && cycle >= 101 ? cycle - 100 : 2,
      handles: 100,
      listeners: 50,
    }
  })
}

test('S6 使用早晚各 20 轮的私有工作集中位数和 32MiB/10% 较大预算', () => {
  const passing = evaluateSoak(rounds(110 * 1024 * 1024))
  expect(passing.memoryWithinGate).toBe(true)
  expect(passing.allowedDeltaPrivateBytes).toBe(32 * 1024 * 1024)
  expect(evaluateSoak(rounds(141 * 1024 * 1024)).memoryWithinGate).toBe(false)
  expect(evaluateSoak(rounds(110 * 1024 * 1024, true)).sustainedProcessGrowth).toBe(true)
})

test('S6 缺样时不能以空阶段通过', () => {
  expect(evaluateSoak(rounds(100 * 1024 * 1024).filter(round => round.cycle !== 101)).memoryWithinGate).toBe(false)
})

test('压力场景只有显式 smoke 才能缩短正式时长', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'cloudspire-stress-args-')), 'out')
  const smoke = parseStressArgs(['--scenario', 'S5', '--out', out, '--smoke'])
  expect(smoke.streamSeconds).toBe(3)
  expect(() => parseStressArgs(['--scenario', 'S5', '--out', out, '--stream-seconds', '59'])).toThrow('Formal runs require')
  const formal = parseStressArgs(['--scenario', 'S6', '--out', out])
  expect(formal.soakCycles).toBe(120)
  expect(formal.cycleSeconds).toBe(60)
  expect(formal.idleMinutes).toBe(10)
})