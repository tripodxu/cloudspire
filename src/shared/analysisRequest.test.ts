import { expect, test } from 'bun:test'
import { requestsAnalysis } from './analysisRequest.js'
import { withResearchGuidance } from './researchRequest.js'

test('a later instruction to defer execution wins over a concrete request for data analysis', () => {
  for (const text of [
    '请用数据计算降水差值。先别实际跑。',
    '先说观测记录的核算方法。',
    '只要结果解释，不需要估算这批数据。',
    '这份数据可以核算收益吗？先不要执行。',
    '计算这组样本的趋势。\n\n这一步只做资料盘点，不动手。',
    '请用观测数据计算逐时均值。\n\n本轮只做盘点。',
    '请对观测记录做检验。只读不算。',
    'Compute a bias from the samples.\n\nPlease do not use any tools yet.',
    'Analyze this dataset.\n\nI only want a plan for now.',
    'Recalculate the trend on observations.\n\nPlease hold off on the actual analysis.',
  ]) expect(requestsAnalysis(withResearchGuidance(text)), text).toBe(false)
})

test('ordering the work or limiting what to compute does not turn an empirical request into a design', () => {
  for (const text of [
    '先盘点目录，再用手头的观测数据计算月平均温度。',
    '根据这些样本，核算误差范围。说明依据。',
    '请用观测记录估算平均通量。',
    '用资料測算逐月差值，解釋原因。',
    '用观测数据估算通量，并解释方法。',
    '请算一下表中记录的最大偏差。',
    '用这些站点记录分析风速变化，只能读取本目录。',
    '请先列出文件，然后基于这些样本检验气压变化。',
    'Just calculate the bias from the observations.',
    'Only analyze the supplied dataset. Do not access the network.',
  ]) expect(requestsAnalysis(withResearchGuidance(text)), text).toBe(true)
})
