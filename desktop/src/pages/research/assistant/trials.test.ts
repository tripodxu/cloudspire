import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { localTrialFor, runInput } from '../../../../../src/server/services/research/brainstorm/contracts'
import { evaluateLocalTrial } from '../../../../../src/server/services/research/brainstorm/localTrial'
import { AssistantTrialError, prepareAssistantTrials, summarizeTables } from './trials'

const original = window.desktopHost
const first = 'D:\\气象 样本\\A.csv'
const second = 'D:\\气象 样本\\B.tsv'
const instant = (hour: number) => new Date(Date.UTC(2021, 6, 19, 13 + hour)).toISOString().slice(0, 16) + 'Z'
const rain = (count = 24) => ['end_time,amount_mm', ...Array.from({ length: count }, (_, i) => instant(i) + ',1')].join('\r\n')
const data = (text: string, name = 'A.csv') => ({ name, data: Buffer.from(text).toString('base64') })
const read = vi.fn<typeof browserHost.files.readResearchFile>()
const prepare = (question: string, paths = [first], signal = new AbortController().signal) =>
  prepareAssistantTrials(paths, question, 'zh', signal)
const needs = { key: 'research.assistant.trialNeeds' }

beforeEach(() => {
  window.desktopHost = {
    ...browserHost, kind: 'electron', isDesktop: true,
    files: { ...browserHost.files, readResearchFile: read },
  }
  read.mockReset().mockResolvedValue(data(rain()))
})
afterEach(() => {
  window.desktopHost = original
  vi.restoreAllMocks()
})

describe('offline research trials from a single submission', () => {
  it('retains explicit flag codes only in the unchanged local selection, including a short recheck', async () => {
    const raw = 'time,obs,sim,flag\n2022-02-01T08:00Z,2,1,g\n2022-02-01T08:30Z,5,15,G'
    read.mockResolvedValue(data(raw))
    const memory = new Map()
    const ask = async (text: string) => (await summarizeTables([first], text, new AbortController().signal, memory))[0]!
    expect((await ask('只保留 flag 为 G')).qualityRejected).toBe(1)
    expect((await ask('比较 obs 和 sim')).pair?.statistics.paired?.mae).toBe(10)
    expect((await ask('复核结果')).pair?.statistics.valid).toBe(1)
    expect((await ask('只保留质控合格记录')).issue).toBe('quality')
    expect((await ask('比较 obs 和 sim')).issue).toBe('quality')
    expect((await ask('清除质量筛选，比较 obs 和 sim')).pair?.statistics.valid).toBe(2)
    expect((await ask('obs 从 2022-02-01T08:00Z 到 2022-02-01T08:30Z 的变化')).change).toBeDefined()
    expect((await ask('复核结果')).change?.result.change).toMatchObject({ status: 'computed', delta: 3 })
    expect(JSON.stringify([...memory.values()])).not.toContain('5,15,G')
    read.mockResolvedValue(data(raw.replace('15', '14')))
    await expect(ask('复核结果')).rejects.toMatchObject({ key: 'research.brainstorm.changed' })
  })

  it('keeps the requested row set when more than one time comparison needs clarification', async () => {
    read.mockResolvedValue(data('time,obs,sim,flag\n2022-02-01T08:00Z,2,1,g\n2022-02-01T08:30Z,5,15,G'))
    const memory = new Map()
    const ask = async (text: string) => (await summarizeTables([first], text, new AbortController().signal, memory))[0]!
    const range = '从 2022-02-01T08:00Z 到 2022-02-01T08:30Z 的变化'
    expect((await ask('只保留质控合格记录')).issue).toBe('quality')
    expect((await ask('obs ' + range + '，sim ' + range)).issue).toBe('quality')
    expect((await ask('obs ' + range + '，sim ' + range + '，只保留 flag 为 G')).issue).toBe('timeChange')
    expect((await ask('obs ' + range)).change?.result.change.from.status).toBe('qualityRejected')
  })

  it('prepares independent, valid zero-budget runs and preserves BOM, line endings and row order', async () => {
    const raw = '\uFEFF' + rain() + '\r\n'
    const tsv = rain().replaceAll(',', '\t').replaceAll('\t1', '\t2')
    read.mockResolvedValueOnce(data(raw)).mockResolvedValueOnce(data(tsv, 'B.tsv'))
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network'))
    const runs = await prepare('请在本机按 30 mm 比较', [first, second])
    expect(network).not.toHaveBeenCalled()
    expect(read.mock.calls).toEqual([[first], [second]])
    expect(runs).toHaveLength(2)
    expect(runs[0]!.requestId).not.toBe(runs[1]!.requestId)
    for (const [i, run] of runs.entries()) {
      expect(runInput.parse(run)).toEqual(run)
      expect(run.model).toBeUndefined()
      expect(run.chosen).toEqual({ online: false })
      expect(run.budget).toMatchObject({ calls: 0, tokens: 0 })
      expect(run.language).toBe('zh')
      expect(run.materials).toHaveLength(1)
      expect(run.materials[0]!.text).toBe(i === 0 ? raw : tsv)
      expect(JSON.stringify(run)).not.toContain('气象 样本')
      const spec = localTrialFor(run)!
      expect(spec).toEqual({ method: 'rain-24h', threshold: 30, version: 1, endTime: instant(23) })
      expect(evaluateLocalTrial(spec, run.materials[0]!.text).status).toBe(i === 0 ? 'not-met' : 'met')
    }
  })

  it('uses one explicit window even if samples are incomplete, preserving the evaluator diagnosis', async () => {
    const incomplete = rain(22) + '\r\n' + instant(21) + ',9\r\n' + instant(23) + ',NA'
    read.mockResolvedValueOnce(data(incomplete))
    const [run] = await prepare('本机复算：24 小时累计降水量 ≥ 17.25 mm；截至 2021-07-20T20:00+08:00')
    const spec = localTrialFor(run!)!
    expect(spec).toMatchObject({ threshold: 17.25, endTime: '2021-07-20T20:00+08:00' })
    const result = evaluateLocalTrial(spec, run!.materials[0]!.text)
    expect(result.status).toBe('insufficient')
    expect(result.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['missing', 'duplicate', 'coverage']))
  })

  it('infers an unambiguous window from hour stamps, not the last row or amount values', async () => {
    const [header, ...rows] = rain().split('\r\n')
    read.mockResolvedValueOnce(data([header, ...rows.reverse()].join('\n')))
    const [run] = await prepare('按 25 毫米为界')
    expect(localTrialFor(run!)).toMatchObject({ endTime: instant(23), threshold: 25 })
    for (const input of [rain(23), rain(25), rain().replace(instant(2), instant(8))]) {
      read.mockResolvedValueOnce(data(input))
      await expect(prepare('是否达到 25 mm？')).rejects.toMatchObject(needs)
    }
  })

  it('never silently compares different inferred days or picks between two thresholds', async () => {
    read.mockResolvedValueOnce(data(rain())).mockResolvedValueOnce(data(rain().replaceAll('2021-', '2022-'), 'B.tsv'))
    await expect(prepare('达到 30 mm 吗', [first, second])).rejects.toMatchObject(needs)
    for (const text of [
      '24 小时累计降水量', '论文报告 30 mm', '阈值 -3 mm', '阈值 0 mm', '阈值 0.0005 mm',
      '按 25 mm/h 比较', '按 30 mm 和 60 mm 比较', '未指定截止时间，按 30 mm 比较',
      '阈值 3 mm，截至 2021-02-29T12:00Z', '阈值 3 mm，截至 2021-07-20T12:30Z',
      '阈值 3 mm，截至 2021-07-20T12:00', '从 2021-07-20T12:00Z 开始，阈值 3 mm',
      '12 小时累计降水量 ≥ 3 mm', '6-hour rainfall >= 3 mm',
    ]) await expect(prepare(text)).rejects.toMatchObject(needs)
  })

  it('does not execute a threshold test whose sample depends on unsupported numeric exclusions', async () => {
    for (const question of [
      '缺测码为 1，按 20 mm 比较', '排除 1，24 小时累计降水量 ≥ 20 mm',
      'Missing code is 1. Use threshold 20 mm', '本机复算，按 20 mm 比较，1 表示缺测',
    ]) await expect(prepare(question)).rejects.toBeInstanceOf(AssistantTrialError)
    expect(read).not.toHaveBeenCalled()
    await expect(prepare('检查缺测，按 20 mm 比较')).resolves.toHaveLength(1)
  })

  it('accepts explicit paired MAE declarations and leaves units and cadence to the evaluator', async () => {
    const table = 'issue_time,valid_time,unit,obs,baseline,candidate\n' +
      '2024-07-01T06:00Z,2024-07-01T18:00Z,K,280,283,281\n2024-07-01T12:00Z,2024-07-02T00:00Z,K,283,285,284'
    read.mockResolvedValue(data(table))
    for (const question of [
      '本机复算：MAE 降低量 ≥ 1 K；2 对，每 6 小时；截至 2024-07-02T08:00+08:00',
      'Local trial: MAE reduction >= 1 K; 2 pairs every 6 h; end 2024-07-02T08:00+08:00',
      '本機重算：MAE 降低量 ≥ 1 K；2 對，每 6 小時；截至 2024-07-02T08:00+08:00',
      'ローカル再計算：MAE 改善幅 ≥ 1 K；2 組、6 時間間隔；終了 2024-07-02T08:00+08:00',
      '로컬 재계산: MAE 감소량 ≥ 1 K; 2쌍, 6시간 간격; 종료 2024-07-02T08:00+08:00',
    ]) {
      const [run] = await prepare(question)
      const spec = localTrialFor(run!)!
      expect(spec).toMatchObject({ method: 'paired-mae', count: 2, stepHours: 6, unit: 'K', threshold: 1 })
      expect(evaluateLocalTrial(spec, run!.materials[0]!.text).status).toBe('met')
    }
    await expect(prepare('MAE 降低量 ≥ 1 K')).rejects.toMatchObject(needs)
    await expect(prepare('阈值 1 mm')).rejects.toMatchObject(needs)
  })

  it('rejects non-samples, overlong files, invalid UTF-8 and host errors without exposing the path', async () => {
    await expect(prepare('按 10 mm 比较', [first, first, first, first, first])).rejects.toBeInstanceOf(AssistantTrialError)
    await expect(prepare('按 10 mm 比较', ['D:\\not-a-sample.pdf'])).rejects.toBeInstanceOf(AssistantTrialError)
    expect(read).not.toHaveBeenCalled()
    for (const file of [
      null, { name: 'bad.csv', data: '/w==' }, { name: 'bad.csv', data: '*not base64*' },
      data('unknown,columns\n1,2'), data(rain().padEnd(4097)), data(rain() + '\0'),
    ]) {
      read.mockResolvedValueOnce(file)
      await expect(prepare('按 10 mm 比较')).rejects.toBeInstanceOf(AssistantTrialError)
    }
    read.mockRejectedValueOnce(new Error(first))
    await expect(prepare('按 10 mm 比较')).rejects.toMatchObject({ message: expect.not.stringContaining(first) })
  })

  it('uses the local file byte limit for an inventory and the smaller evidence limit when creating trials', async () => {
    const signal = new AbortController().signal
    const rows = 'a,b\n' + '12,34\n'.repeat(1_000)
    read.mockResolvedValueOnce(data(rows))
    const [table] = await summarizeTables([first], 'Compare a and b', signal)
    expect(table).toMatchObject({ rows: 1_000, pair: { statistics: { valid: 1_000 } } })
    read.mockResolvedValueOnce(data(rain().padEnd(4_097)))
    await expect(prepare('按 25 mm 比较')).rejects.toMatchObject({ key: 'research.brainstorm.trialInput.fileLimit' })
    read.mockResolvedValueOnce(data(rows.repeat(3)))
    await expect(summarizeTables([first], '', signal)).rejects.toBeInstanceOf(AssistantTrialError)
  })

  it('reads sequentially and stops before the next path when cancelled', async () => {
    const controller = new AbortController()
    read.mockImplementationOnce(async () => {
      controller.abort()
      return data(rain())
    })
    await expect(prepare('按 30 mm 比较', [first, second], controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(read).toHaveBeenCalledTimes(1)
    await expect(prepare('按 30 mm 比较', [first], controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(read).toHaveBeenCalledTimes(1)
  })
})
