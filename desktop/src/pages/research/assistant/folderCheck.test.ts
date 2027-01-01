import { describe, expect, it } from 'vitest'
import { planResearch, type ResearchRequest } from './intent'

function route(text: string, enabled = true, attached = false) {
  return planResearch({
    text, enabled, reuse: false, workDir: '/project',
    attachments: attached ? [{ isDirectory: true, path: '/project/wind' }] : [],
  })
}

describe('one local folder and one research question', () => {
  it.each([
    ['核对文献索引并比较两套预报，列出反例和局限。\n./wind', '/project/wind', true],
    ['比较候选与基线在共同站点上的预报误差，核对文献索引和原文，保留反例。仅本机。\n./wind', '/project/wind', true],
    ['Compare the two forecasts and list any limitations.\n./wind', '/project/wind', false],
    ['仅在 fields 目录核对索引文献，比较两份风速预报的共同站点技巧。不要联网或修改文件。', '/project/fields', true],
    ['核对文献索引，比较候选与基线的预报误差，并给出反例。\n./wind', '/project/wind', true],
    ['请在 "./June run" 比较新方案和基线在观测站的预报误差。', '/project/June run', false],
    ['Compare the two forecasts against observations and check the bibliography.\n./wind', '/project/wind', true],
    ['Compare the candidate forecast with the baseline on common stations.\n./wind', '/project/wind', false],
    ['数据目录：./wind\n比较两套降水预报的 RMSE', '/project/wind', false],
    ['比较两套风速预报在 2025-07-18T16:00Z 的误差。\n./wind', '/project/wind', false],
    ['比较两套风速预报在站号 008、015 的误差。\n./wind', '/project/wind', false],
    ['Compare both forecasts at station IDs 008 and 015.\n./wind', '/project/wind', false],
    ['核对三份原表，比较两套预报在站号 008 和站号 015 的误差。\n./wind', '/project/wind', false],
    ['Compare both forecasts on 2025-07-18.\n./wind', '/project/wind', false],
  ] as const)('can check %s', (text, folder, citations) => {
    expect(route(text)).toMatchObject({
      type: 'local', localOnly: true, innovate: true, folders: [folder], reuse: false, sync: false,
      folderCheck: { forecast: true, citations },
    })
  })
  it('selects a bibliography only when requested and accepts a dropped folder', () => {
    expect(route('请核对本目录的文献索引与原文是否一致。', true, true)).toMatchObject({
      type: 'local', localOnly: true, folderCheck: { forecast: false, citations: true },
    })
    expect(route('比较候选和基线的预报误差，给出反例', true, true)).toMatchObject({
      type: 'local', localOnly: true, folderCheck: { forecast: true, citations: false },
    })
  })

  it('never widens a restriction or ordinary request into a whole-directory calculation', () => {
    for (const task of [
      '只列出文件', '只看表头', '禁止读取原表', '仅设计方法', '只算前 3 行', '仅选 2024 年',
      '仅在站号 008、015', 'only at stations 008 and 015', '只读站号 008 和 015 的两行',
      '列出文件和局限', '列出反例对应的文件名', 'list the files', 'only list any limitations',
      '只看台北站', '只核对资料清单', '不执行', '不要读取论文', '查找文献索引即可', '不要读取观测',
      '再用 ./outside', '把数据发给模型', '使用另一份 secret.csv', '排除异常值', '不要比较',
      'Do not open files', 'Only propose a plan', 'no computation', 'for station A only',
      '取前十行', '不要进行计算', '选择站号 003 的样本', '限 2023 年', '仅取晴天',
      '在 2025-07-18T16:00Z 计算 a 与 b 的比值',
      '不计算任何分数', '先出计划再说', '只用 12 时次', 'instead just give me the method',
    ]) {
      const q = '比较两份预报和观测的误差，' + task + '。\n./wind'
      const result = route(q)
      expect(result, q).not.toMatchObject({ type: 'agent' })
      expect((result as ResearchRequest | undefined)?.folderCheck, q).toBeUndefined()
    }
    expect((route('比较两份预报和观测的误差。\n./wind', false) as ResearchRequest)?.folderCheck).toBeUndefined()
    expect((route('文献提到两份预报，请列目录。\n./wind') as ResearchRequest)?.folderCheck).toBeUndefined()
    expect(route('仅在 ../outside 目录核对索引文献，比较两份预报误差。')).toMatchObject({ type: 'error' })
  })
})
