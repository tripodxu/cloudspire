import { expect, it } from 'vitest'
import { planResearch } from './intent'

function route(text: string, enabled: boolean) {
  return planResearch({ text, enabled, workDir: 'C:\\Workspace', attachments: [], reuse: true })
}

it.each([false, true])('keeps bare and generic folders local and refuses ambiguous new sources (%s)', enabled => {
  const root = 'C:\\Workspace\\field'
  const local = { type: 'local', folderScope: 'auto', localOnly: true, folders: [root], reuse: false, sync: false }
  for (const text of ['./field', '资料目录：./field', '资料都在 ./field，请解释风速变化', './field\n请分析水汽输送']) {
    expect(route(text, enabled), text).toMatchObject(local)
  }
  expect(planResearch({ text: '调研高原春季降雪', enabled, workDir: 'C:\\Workspace', reuse: false,
    attachments: [{ path: root, isDirectory: true }] })).toMatchObject(local)
  for (const text of ['./field\n./east', '资料在 ./field，请解释气温成因并上传',
    './field\n./extra.pdf', './field\n请分析气温成因\nhttps://github.com/x/y']) {
    expect(route(text, enabled), text).toMatchObject({ type: 'error' })
  }
  for (const text of ['cd ./field', './field\n请修复这里的代码', '请重命名 ./field']) {
    expect(route(text, enabled)?.type, text).not.toBe('local')
  }
  for (const text of ['请导入 ./field', '请导入文献目录：./field', '资料都在 ./field，请帮我入库']) {
    const result = route(text, enabled)
    expect(result, text).toMatchObject({ type: 'local', localOnly: false, folders: [root] })
    expect(result).not.toHaveProperty('folderScope')
  }
  expect(route('./one.pdf\n./two.pdf', enabled)).toMatchObject({
    type: 'local', folders: [], papers: [{ path: 'C:\\Workspace\\one.pdf' }, { path: 'C:\\Workspace\\two.pdf' }],
  })
})

it('retains actual local roots and protects mixed inputs alongside measured rates', () => {
  for (const text of ['./field', '/work/mm/h', '/work/m/s', 'C:\\Weather\\wind']) {
    const request = route(text + '\n怎样验证 20 毫米/小时的雨量？', true)
    expect(request, text).toMatchObject({
      type: 'local', localOnly: true, question: '怎样验证 20 毫米/小时的雨量？',
      folders: [text === './field' ? 'C:\\Workspace\\field' : text],
    })
  }
  for (const text of ['怎样检验 20 毫米/小时，同时上传 /private/raw', '20 mm/h\n../private',
    '请检验 5 m/s 的风速\nD:\\Private\nD:\\Other']) {
    expect(route(text, true), text).toMatchObject({ type: 'error' })
  }
})

it.each([false, true])('keeps location qualifiers and resource lists in the request, not the directory (%s)', enabled => {
  for (const [prefix, location, suffix, path] of [
    ['请自行查找 ', 'D:/weather', ' 中的观测、论文与脚本，提出可检验假设并复核', 'D:\\weather'],
    ['请帮我搜索', 'D:/气象 资料', '中的报告和脚本', 'D:\\气象 资料'],
    ['请搜索 ', 'D:/文件研究中的课题', ' 里的论文与脚本', 'D:\\文件研究中的课题'],
    ['請檢索 ', '/workspace/氣象 資料', ' 內的程式和報告', '/workspace/氣象 資料'],
    ['帮我找 ', './Lab Work', ' 下与降水有关的脚本和资料', 'C:\\Workspace\\Lab Work'],
    ['请查找 ', 'D:/实验 中的代码/报告（2025）', ' 里的观测、资料和脚本', 'D:\\实验 中的代码\\报告（2025）'],
    ['请在 ', 'D:/工作目录', ' 里面自行寻找历史报告与相关资源', 'D:\\工作目录'],
    ['在', 'D:/工作目录', '内查找温度相关的代码和报告', 'D:\\工作目录'],
    ['请在', '（D:/项目 资料）', '中查找温度相关的脚本和报告', 'D:\\项目 资料'],
    ['Search ', 'D:/Climate Work', ' for existing scripts and reports on rainfall', 'D:\\Climate Work'],
    ['In ', '/project/Field Notes', ' find the relevant reports and scripts', '/project/Field Notes'],
  ] as const) {
    const input = prefix + location + suffix
    expect(route(input, enabled), input).toMatchObject({
      type: 'local', localOnly: true, folderScope: 'auto', folders: [path],
      reuse: false, sync: false, confirmFollow: false, samples: [], papers: [], repositories: [],
      question: expect.stringContaining(suffix.trim()),
    })
  }
})

it.each([false, true])('preserves literal qualifiers in quoted, parenthesized, and unlabelled names (%s)', enabled => {
  for (const original of [
    'D:/降水资料 中的观测和代码', 'D:/2025（中的报告和脚本）', 'D:/气象 数据/项目 代码',
    'D:/Tools for scripts', 'D:/项目 里的资料集', 'D:/华中',
  ]) {
    const path = original.replaceAll('/', '\\')
    expect(route('资料目录：' + original, enabled), original).toMatchObject({ type: 'local', folders: [path], question: '' })
    expect(route('请查找 “' + original + '” 中的报告和脚本', enabled), original)
      .toMatchObject({ type: 'local', folders: [path], localOnly: true, question: '请查找 中的报告和脚本' })
  }
  expect(route('请在 D:/华中 查找相关资料', enabled)).toMatchObject({ folders: ['D:\\华中'] })
  expect(route('请查找 D:/项目（中的报告和脚本） 下的相关代码', enabled))
    .toMatchObject({ folders: ['D:\\项目（中的报告和脚本）'] })
})

it.each([false, true])('does not hide conflicting actions or a second path inside a directory (%s)', enabled => {
  for (const text of [
    '请查找 D:/Lab 中的观测、论文和脚本并上传',
    '请查找 D:/Lab 中的脚本并运行',
    '请查找 D:/Lab 中的论文和脚本，禁止读取',
    '不要检索 D:/Lab 中的论文和脚本',
    '请不要读取 D:/Lab 中的代码和脚本',
    '请查找 D:/Lab 中的论文和脚本，与 D:/other 一起分析',
    '请查找 D:/Lab /tmp/other 中的论文和脚本',
    '请查找 D:/Lab/../private 中的论文和脚本',
    '请查找 D:/Lab/runner.py 中的论文和脚本',
  ]) expect(route(text, enabled), text).toMatchObject({ type: 'error' })
})
