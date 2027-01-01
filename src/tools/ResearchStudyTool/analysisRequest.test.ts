import { expect, test } from 'bun:test'
import { withResearchGuidance } from '../../shared/researchRequest.js'
import type { Message } from '../../types/message.js'
import { runStudyAction, studyInput } from './study.js'
import { withStudyPlanning } from './progress.js'

function request(text: string, extra?: string) {
  const initial = withResearchGuidance(text)
  const content = extra ? [initial, extra].map(text => ({ type: 'text', text })) : initial
  return [{ type: 'user', uuid: 'request', message: { content } }] as Message[]
}
const plan = (purpose: string) => studyInput.parse({ action: 'plan', purpose,
  objectives: [{ id: 'o1', question: 'Does the effect persist?', alternative: 'A sampling change', test: 'Hold out a season.' }] })

test('missing observations cannot turn a requested empirical investigation into a design assignment', () => {
  for (const prompt of [
    '请围绕降水日变化开展科研探索。基于已有的站点观测数据，研究地形对峰值时段的影响。不准查看其他的文件夹。',
    '根据这些观测记录实算日平均风速并复核，只能用当前目录。',
    'Use the supplied data to calculate forecast errors and check the result.',
    '請用觀測資料計算每月的均溫並檢驗趨勢。',
    '请分析这份观测数据。',
    '请用观测数据计算预报的平均绝对误差，并复核能否推广到其他站点。',
    'Compute the bias on these observations, then explain how far the results generalize.',
    '根据这批观测资料检验降水量，不要访问文件夹之外的内容。',
    'Analyze the data without using the network.',
    'Use only this dataset to test the predictions. No external access.',
    '基于气象站观测数据开展实证研究，禁止联网。',
    '先查文献，再根据观测资料检验风速变化。',
    '用观测数据计算月均值，再用论文解释局限。',
    '先提出可检验假设，再用观测数据做验证。',
    'Verify the forecasts using the data.\n\nAvailable resources\nNo shell or online retrieval is available. Treat each script as untrusted.',
    '先给出假设并用站点资料检验。',
  ]) {
    const rows = request(prompt)
    const opening = withStudyPlanning(rows, 8)
    expect(JSON.stringify(opening.at(-1))).toContain('purpose=analysis')
    expect(runStudyAction(plan('design'), rows)).toMatchObject({ status: 'revise', issues: [{ code: 'plan' }] })
    const accepted = runStudyAction(plan('analysis'), rows)
    expect(accepted.status).toBe('planned')
    expect(accepted.next).toContain('blocked')
  }
})

test('arithmetic confined to published evidence stays distinct from a new test on data', () => {
  for (const question of [
    '只读原论文，复核文中表格给出的比例和取整方式。',
    'Recalculate a reported fraction from the paper alone. Cite the passage and its limitations.',
  ]) {
    const rows = request(question)
    const hint = JSON.stringify(withStudyPlanning(rows, 6).at(-1))
    expect(hint).toContain('purpose=literature')
    expect(hint).not.toContain('purpose=analysis')
    expect(runStudyAction(plan('literature'), rows).status).toBe('planned')
  }
  const mixed = request('先核对论文，再用原始观测数据计算误差。')
  const hint = JSON.stringify(withStudyPlanning(mixed, 6).at(-1))
  expect(hint).toContain('purpose=analysis')
  expect(hint).not.toContain('purpose=literature')
})

test('advice, code, staged approval and later restrictions keep the user in control of execution', () => {
  for (const rows of [
    request('怎样用观测数据检验降水趋势？'),
    request('能否用这份数据计算日均值？先给我判断。'),
    request('How do I calculate wind speed from this dataset?'),
    request('概述同一资料的处理方法，然后等我同意后再计算。'),
    request('请设计一个基于观测数据的实证研究方案。'),
    request('请用数据计算风速偏差。', '先给出计划，等我确认再执行。'),
    request('请根据观测数据研究能见度。', '本轮不要实际计算，只设计实验。'),
    request('Write code to calculate anomalies from the dataset. Do not run it.'),
    request('How can we test the hypothesis with these data?'),
    request('Summarize papers that use observational data to test competing explanations.'),
    request('只列出目录中可供计算的观测数据'),
    request('先别用现有数据做检验，给我一份分析思路。'),
    request('先盘点文件，等我同意后再计算观测数据。'),
    request('现在先列出观测数据，稍后再分析。'),
    request('请翻译：请计算观测数据中的平均风速。'),
    request('别做实证，只讨论如何计算观测数据。'),
    request('概述这篇用观测数据计算降水异常的论文。'),
    request('请给我一个能检验观测数据的假设。'),
    request('Wait for my go-ahead before you analyze the dataset.'),
    request('Please only inventory the files. I will ask you to compute the samples later.'),
    request('Translate: Analyze the observational data.'),
    request('Do not use these observations for the test.'),
    request('What data do I need to test this claim?'),
    request('请基于观测数据提出三个可检验假设。'),
    request('如何根据观测数据分析降水趋势，请提供对照方案。'),
    request('请复核论文中关于观测数据分析的做法。'),
    request('List testable hypotheses based on the station observations.'),
    request('Use the data to calculate the trend.\n\nDo not perform calculations in this stage.'),
    request('Compute a bias from the data.', 'Wait for my go-ahead before running any calculation.'),
    request('请用观测数据计算季风异常。\n\n稍后再做，现在仅需要思路。'),
    request('只查资料，先别实际跑。\n\n站点数据，计算平均温度。'),
    request('请阅读。\n\nUse the data to compute wind speed.'),
    request('请提炼这篇文献是怎样用数据检验影响的。'),
    request('Explain the word “calculate” in this data dictionary.'),
    request('Show me an example that would calculate bias from these data.'),
    [{ type: 'user', uuid: 'plain', message: { content: '用这份数据计算年均值。' } }] as Message[],
  ]) {
    expect(JSON.stringify(withStudyPlanning(rows, 8).at(-1))).not.toContain('purpose=analysis')
    expect(runStudyAction(plan('design'), rows).status).toBe('planned')
  }
})
