import { describe, expect, it } from 'vitest'
import { requestsQuality, requestsTimeChange } from './tableScope'
import { folderReadingScope, hasResearchSource, isFolderStudy, planResearch, requestsFolderRows, requestsSourceReading, requestsTrial, sourceReadingScope, type ComposerSource } from './intent'

const cwd = 'C:\\项目\\工作区'
function route(text: string, enabled = true, attachments: ComposerSource[] = [], reuse = false) {
  return planResearch({ text, enabled, workDir: cwd, attachments, reuse })
}

describe('one composer for research', () => {
  const browse = (text: string, current = false) => planResearch({
    text, enabled: true, catalog: true, reuse: false, attachments: [], workDir: 'D:/workspace',
    ...(current && { pendingFolder: true, pendingResources: true, pendingInventory: [] }),
  })

  it('keeps only a live directory pill with an ordinary overview in chat when innovation is off', () => {
    const path = 'D:\\work\\model services'
    const mention = { label: 'model services/', path, isDirectory: true, tokenOrdinal: 0 }
    const choose = (input: string, enabled = false, mentions = [mention], attachments: ComposerSource[] = []) =>
      planResearch({ text: input.replace('@model services/', '@"' + path + '"'), enabled, attachments,
        workDir: cwd, reuse: false, draft: { input, mentions } })
    for (const input of ['介绍一下 @model services/ 的结构。', '@model services/ 请概述这个文件夹',
      'Explain this directory @model services/', 'Describe @model services/']) {
      expect(choose(input), input).toBeUndefined()
      expect(choose(input, true), input).toMatchObject({ type: 'local', localOnly: true, folders: [path] })
      expect(choose(input, false, []), input).toMatchObject({ type: 'local', localOnly: true })
      expect(choose(input, false, [mention, mention]), input).toMatchObject({ type: 'local', localOnly: true })
      expect(choose(input, false, [{ ...mention, isDirectory: false }]), input).toMatchObject({ type: 'local', localOnly: true })
      expect(choose(input, false, [{ ...mention, path: '/different' }]), input).toMatchObject({ type: 'local', localOnly: true })
      expect(choose(input, false, [{ ...mention, tokenOrdinal: 1 }]), input).toMatchObject({ type: 'local', localOnly: true })
    }
    for (const input of ['@model services/', '只在本地介绍 @model services/', '介绍 @model services/ 里的降水资料',
      '请查找 @model services/ 中相关的论文和脚本', '解释 @model services/ 中降水异常的原因', '盘点 @model services/ 的字段']) {
      expect(choose(input), input).toMatchObject({ type: 'local', localOnly: true, folders: [path] })
    }
    expect(choose('Describe @model services/', false, [mention], [{ path: '/field/obs.csv' }])).toMatchObject({ type: 'error' })
    expect(choose('Describe @model services/ and /other')).toMatchObject({ type: 'error' })
  })

  it.each([
    ['资料都在 ./field，请解释降水异常。', '请解释降水异常'],
    ['资料在 ./field，请分析降水异常的原因', '请分析降水异常的原因'],
    ['./field\n解释降水异常的原因', '解释降水异常的原因'],
    ['./field，调研地表辐射收支', '调研地表辐射收支'],
    ['./field，判断寒潮路径的成因', '判断寒潮路径的成因'],
    ['./field, please explain unusual rainfall', 'please explain unusual rainfall'],
    ['./field\nInvestigate the drivers of high winds.', 'Investigate the drivers of high winds.'],
  ])('uses a named folder for a topical inquiry without requiring a question mark: %s', (text, question) => {
    expect(browse(text)).toMatchObject({
      type: 'local', folderScope: 'auto', folders: ['D:\\workspace\\field'], localOnly: true, innovate: true,
      question, papers: [], repositories: [], samples: [], sync: false, reuse: false,
    })
    expect(folderReadingScope(question, true)).toEqual({ papers: true, code: false, notes: false, implicit: true })
    expect(folderReadingScope(question, false)).toBeUndefined()
  })

  it('does not merge two dropped roots into an unrestricted library import', () => {
    const folders = ['D:\\observations', 'D:\\unrelated'].map(path => ({ path, isDirectory: true }))
    for (const text of ['', '帮我找与降水相关的资料', 'Explain the rainfall anomaly']) {
      expect(planResearch({ text, enabled: true, reuse: false, attachments: folders, workDir: 'D:/workspace' }))
        .toMatchObject({ type: 'error' })
    }
  })

  it('does not turn an empty goal, inventory, denial or command into an implicit reading', () => {
    for (const question of ['', '请分析', '解释一下', '请调研', 'Please analyze.', '请分析已有文件的名称',
      '只查找干旱的成因', '只列出解释冰雹的论文', '不要分析降水原因', '运行脚本分析降水', '请修改分析函数']) {
      expect(folderReadingScope(question, true), question).toBeUndefined()
    }
  })

  it.each(['阅读刚才找到的资料', '读刚才这些', '请读它们', '读这些', 'Read those.', 'Please read them'])(
    'binds an explicit reading of the current selection only to a live folder: %s', question => {
      expect(browse(question, true)).toMatchObject({
        type: 'local', resourceFollowUp: true, localOnly: true, question, reuse: false, sync: false,
        papers: [], repositories: [], samples: [], folders: [],
      })
      expect(folderReadingScope(question)).toEqual({ papers: true, code: true, notes: true, implicit: false })
      expect(browse(question)).toEqual({ type: 'agent' })
      expect(route(question, false)).toBeUndefined()
    })

  it('does not infer a folder selection from unrelated objects, deferred commands or stale context', () => {
    for (const question of ['读这些数字', '读它们的值', 'Read those comments', 'How do I read those?', '它们是什么？']) {
      expect(browse(question, true), question).not.toHaveProperty('resourceFollowUp')
    }
    for (const current of [{ pendingFolder: true }, { pendingResources: true }]) {
      expect(planResearch({ text: '读它们', enabled: true, workDir: cwd, attachments: [], reuse: false, ...current }))
        .not.toHaveProperty('resourceFollowUp')
    }
  })

  it.each([
    '怎样检验雷达对 20 毫米/小时以上降水的漏报？',
    '调研达到 15 毫米/小时的雨强',
    '怎样检验超过 5 米/秒的风速？',
    'How can I evaluate sensors at 20 mm/h?',
    'How do I test wind speed above 4 m/s?',
  ])('does not read a measurement as a filesystem path: %s', question => {
    expect(hasResearchSource(question)).toBe(false)
    expect(browse(question)).toEqual({ type: 'agent' })
    const mixed = './field\n' + question
    expect(hasResearchSource(mixed)).toBe(true)
    expect(browse(mixed)).toMatchObject({
      type: 'local', localOnly: true, folders: ['D:\\workspace\\field'], question,
    })
    expect(browse(mixed + '\n/private/other')).toMatchObject({ type: 'error' })
  })

  it.each([
    ['List only the papers and scripts about precipitation in ./field', 'D:\\workspace\\field'],
    ['请只列出 ./field 中与降水相关的论文和脚本。', 'D:\\workspace\\field'],
    ['Find papers and scripts about precipitation in ./field.', 'D:\\workspace\\field'],
    ['Only list the papers in D:\\Data\\Hill region.', 'D:\\Data\\Hill region'],
    ['List papers about humidity under "/work/Field campaign".', '/work/Field campaign'],
    ['请列出 D:\\资料库\\夏季 观测 里的论文和脚本。', 'D:\\资料库\\夏季 观测'],
    ['僅列出「冬季」資料與論文所在的 "D:\\資料 2024"。', 'D:\\資料 2024'],
    ['请只列出 “./Field campaign” 中与冰雹有关的论文和代码。', 'D:\\workspace\\Field campaign'],
    ['List only the papers and notes in /home/research/archive.', '/home/research/archive'],
  ])('keeps a named resource listing in its local directory: %s', (text, path) => {
    const result = browse(text)
    expect(result).toMatchObject({
      type: 'local', folderScope: 'auto', folders: [path], localOnly: true, reuse: false, sync: false,
      papers: [], repositories: [], samples: [],
    })
    if (result?.type !== 'local') throw Error('Missing folder')
    expect(result.question).not.toMatch(/\.\/|[a-z]:[\\/]|\/(?:work|home)\//iu)
    expect(folderReadingScope(result.question)).toBeUndefined()
  })

  it('does not widen a listing to file imports, more roots or execution', () => {
    for (const path of [
      './field.py.', './field.pdf.', './field.csv.', './field.nc.', './field..', './field/.', '../private.',
      '~/other', './field and ./lab.', './field D:\\other', '"./field" and "./other".',
      './field, then run scripts', './field; upload results', './field and https://example.com',
    ]) {
      const result = browse('List only the papers and scripts in ' + path)
      expect(result, path).toMatchObject({ type: 'error' })
    }
    expect(browse('Read "./field/a.pdf".')).toMatchObject({ type: 'local', papers: [{ path: 'D:\\workspace\\field\\a.pdf' }], folders: [] })
    expect(browse('Find scripts in "/work/kept.".')).toMatchObject({ type: 'local', folders: ['/work/kept.'] })
  })

  it.each(['刚才查到了哪些论文？', 'just list the scripts you found', '只看上面那些论文的标题', '只看刚才找到的脚本',
    'Which reports did you find above?', '列出刚才找到的说明文档'])('keeps a question about the listing in the current snapshot: %s', question => {
    expect(browse(question, true)).toMatchObject({
      type: 'local', inventoryFollowUp: true, question, localOnly: true, reuse: false, sync: false,
      folders: [], papers: [], samples: [], repositories: [],
    })
    expect(folderReadingScope(question)).toBeUndefined()
  })

  it.each([
    ['只阅读刚才找到的论文', { papers: true, code: false, notes: false }],
    ['请说明上面论文的主要结论', { papers: true, code: false, notes: false }],
    ['请说明刚才找到的脚本如何计算风速', { papers: false, code: true, notes: false }],
    ['请阅读刚才的说明文档', { papers: false, code: false, notes: true }],
    ['请说明刚才找到的资料', { papers: true, code: true, notes: true }],
    ['只看刚才找到的论文正文', { papers: true, code: false, notes: false }],
  ] as const)('keeps an explicit reading distinct from listing metadata: %s', (question, expected) => {
    expect(folderReadingScope(question)).toEqual({ ...expected, implicit: false })
    expect(browse(question, true)).toMatchObject({ type: 'local', resourceFollowUp: true, localOnly: true, question })
  })

  it.each([false, true])('keeps paper discovery inside the named folder even if reading is requested (%s)', enabled => {
    for (const text of [
      '请帮我查找 D:/实验 资料 中的论文',
      '文献在 D:/实验 资料，查找与降水相关的论文并总结',
      '在 "D:/实验 资料" 中检索雷达降水论文并核查结论',
      'Find related papers in "D:/实验 资料" and compare the evidence.',
    ]) {
      expect(route(text, enabled), text).toMatchObject({
        type: 'local', folderScope: 'auto', folders: ['D:\\实验 资料'], papers: [], localOnly: true, innovate: enabled,
      })
    }
  })

  it('keeps a reading follow-up on the selected folder without capturing a new unrelated question', () => {
    const next = (text: string) => planResearch({ text, enabled: true, workDir: cwd, attachments: [], reuse: false,
      pendingFolder: true, pendingResources: true, pendingInventory: [] })
    for (const question of [
      '请读刚刚找到的论文并给出反证', '读取刚才的脚本，判断它如何计算降水', '结合上面的文献和报告分析限制',
      'Read the papers you found and compare the results.', '用刚刚找到的材料检验假设',
    ]) {
      expect(next(question), question).toMatchObject({
        type: 'local', resourceFollowUp: true, localOnly: true, question, reuse: false, papers: [], folders: [], samples: [],
      })
    }
    for (const question of [
      '把刚刚找到的论文上传到外部', '不要读刚才的论文', '运行刚才找到的脚本', '只读上面的论文但不要入库',
    ]) expect(next(question), question).toMatchObject({ type: 'error' })
    expect(next('海陆风是如何形成的？')).toEqual({ type: 'agent' })
    expect(next('查找关于干旱的公开论文')).toEqual({ type: 'agent' })
  })

  it.each([false, true])('separates a discovery instruction from a supplied directory without splitting ordinary spaces (%s)', enabled => {
    const root = 'D:\\Lab Work\\My research files (2024)'
    const prefix = '在我指定的文件夹 '
    for (const [input, path] of [
      [root, root], ['D:\\科研\\材料', 'D:\\科研\\材料'], ['D:\\项目（A 组）', 'D:\\项目（A 组）'],
      ['(' + root + ')', root], ['（' + root + '）', root],
      ['D:\\Lab ( 自行找资料 )', 'D:\\Lab ( 自行找资料 )'],
      ['D:\\Lab 查找资料\\child', 'D:\\Lab 查找资料\\child'],
      ['"D:\\My research files，2024"', 'D:\\My research files，2024'],
      ['./My research files', cwd + '\\My research files'],
    ] as const) {
      for (const task of ['自行找与降水有关的资源', '帮我找论文和代码，并复核降水', '请查找与温度有关的资料']) {
        const text = prefix + input + ' ' + task
        expect(route(text, enabled, [], true), text).toMatchObject({
          type: 'local', folders: [path], question: prefix + task, localOnly: true, folderScope: 'auto',
          reuse: false, sync: false, confirmFollow: false, papers: [], repositories: [], samples: [],
        })
      }
    }
    for (const location of [root + '，', '（' + root + '），', '（' + root + '）', '(' + root + ')中', root + ' 中']) {
      expect(route(prefix + location + '帮我找论文和代码，并复核降水', enabled), location)
        .toMatchObject({ type: 'local', folders: [root], localOnly: true, folderScope: 'auto' })
    }
    expect(route('资料目录：' + root, enabled)).toMatchObject({ type: 'local', folders: [root], question: '' })
    expect(route('资料目录："D:\\实验 自行找资料"', enabled))
      .toMatchObject({ type: 'local', folders: ['D:\\实验 自行找资料'], question: '' })
    for (const task of ['自行找资源', '帮我找论文和代码，并复核降水']) {
      expect(route('论文目录：' + root + ' ' + task, enabled)).toMatchObject({
        type: 'local', folders: [root], localOnly: true, folderScope: 'auto', question: task,
      })
    }
  })

  it.each([false, true])('does not reinterpret an unsafe or ambiguous folder as a narrower path or an agent prompt (%s)', enabled => {
    for (const path of ['../outside', '..\\outside', '~/private', 'D:\\Lab\\..\\other', 'D:\\Lab D:\\other',
      'D:\\Lab /tmp/other', 'D:\\Lab，D:\\other', 'D:\\Lab\nD:\\other', 'D:\\Lab\\module.py',
      'D:\\Lab\\test.pdf', 'D:\\Lab\\obs.csv']) {
      const text = '在我指定的文件夹 ' + path + ' 帮我找论文和代码，并复核降水'
      expect(route(text, enabled), text).toMatchObject({ type: 'error' })
    }
    for (const action of ['上传所有资料', '执行脚本', '同步到 GitHub', '禁止读取']) {
      const text = '在我指定的文件夹 D:\\Lab Work 自行找有关资源，' + action
      expect(route(text, enabled), text).toMatchObject({ type: 'error' })
    }
    expect(route('数据目录：D:\\Lab Work 帮我找论文和代码，并复核降水', enabled)).toMatchObject({ type: 'error' })
    expect(route('数据目录：D:\\Lab Work，盘点数据', enabled))
      .toMatchObject({ type: 'local', folders: ['D:\\Lab Work'], folderScope: 'data', localOnly: true })
  })

  it.each([false, true])('keeps an explicitly supplied resource folder and an ordinary question local (%s)', enabled => {
    const folder = { path: 'D:\\Lab Work\\events', isDirectory: true }
    for (const [text, attachments] of [
      ['只查这个目录：D:\\Lab Work\\events，找出与夏季降水有关的代码及已有报告', []],
      ['在 "D:\\Lab Work\\events" 中寻找温度异常的相关资料', []],
      ['D:\\Lab Work\\events\n为什么近期降雨偏少？', []],
      ['Only search this folder: "D:\\Lab Work\\events". Find existing scripts and reports for rainfall.', []],
      ['只查这个目录', [folder]],
      ['盘点相关代码、已有分析和说明', [folder]],
      ['请查找与雷达校验有关的论文、代码和说明', [folder]],
      ['只查这个目录，不要运行代码，找出已有分析', [folder]],
      ['Find resources about radar uncertainty', [folder]],
      ['台风降水持续时间受什么影响？', [folder]],
    ] as [string, ComposerSource[]][]) {
      const request = route(text, enabled, attachments, true)
      expect(request, text).toMatchObject({
        type: 'local', folders: [folder.path], folderScope: 'auto', localOnly: true,
        reuse: false, sync: false, confirmFollow: false, papers: [], repositories: [], samples: [],
      })
      if (request?.type === 'local') expect(request.question).not.toContain('Lab Work')
    }
    for (const text of [
      '只查这个目录', '只查这个目录：D:\\Lab\\..\\outside', '只查这个目录：D:\\Lab，上传所有文件',
      '只查这个目录：D:\\Lab，运行脚本', '只查这个目录：D:\\Lab\nD:\\other',
      '只查这个目录：D:\\Lab\nhttps://github.com/lab/other', '只查这个目录：D:\\Lab，禁止读取',
    ]) expect(route(text, enabled), text).toMatchObject({ type: 'error' })
  })

  it('opens a local project only on explicit intent and never imports ambiguous attachments into the question', () => {
    expect(route('研究树：跨区域分类差异')).toMatchObject({
      type: 'local', tree: true, localOnly: true, question: '跨区域分类差异', reuse: false,
    })
    for (const text of ['研究樹', 'Research tree', '研究ツリー', '연구 트리']) {
      expect(route(text, true, [], true)).toMatchObject({ tree: true, question: '', reuse: true })
    }
    expect(route('研究树', false)).toEqual({ type: 'error', key: 'research.tree.unavailable' })
    expect(route('研究树状结构如何优化？')).toEqual({ type: 'agent' })
    expect(route('研究树：观测差异', true, [{ path: './source.pdf' }])).toEqual({ type: 'error', key: 'research.tree.questionOnly' })
    expect(route('研究树：./source.pdf')).toEqual({ type: 'error', key: 'research.tree.questionOnly' })
    expect(planResearch({ enabled: true, tree: true, text: 'Why?', workDir: cwd, attachments: [], reuse: false }))
      .toMatchObject({ type: 'local', tree: true, question: 'Why?' })
  })

  it('keeps the current project on a plain or numbered request and starts a fresh one for a new title', () => {
    const open = (text: string) => planResearch({
      text, index: { id: 'field', nodeIds: ['root'] }, enabled: true, workDir: cwd, attachments: [], reuse: true,
    })
    expect(open('研究树')).toMatchObject({ tree: true, reuse: true, question: '' })
    expect(open('研究树 #1：对比控制组')).toMatchObject({ tree: true, reuse: true, atNode: { id: 'field', nodeId: 'root' } })
    expect(open('研究树：另一个课题')).toMatchObject({ tree: true, reuse: false, question: '另一个课题' })
  })

  it('binds a numbered follow-up only to the project returned to this chat, never to a newly opened tree', () => {
    const index = { id: 'coastal', nodeIds: ['root', 'station', 'season'] }
    const follow = (text: string, tree = false) => planResearch({
      text, tree, index, enabled: true, workDir: cwd, attachments: [], reuse: false,
    })
    for (const prefix of ['研究树 #2：', '研究樹＃2：', 'Research tree #2: ', '研究ツリー #2：', '연구 트리 #2:']) {
      expect(follow(prefix + 'Compare seasonal bias')).toMatchObject({
        type: 'local', tree: true, atNode: { id: 'coastal', nodeId: 'station' },
        localOnly: true, question: 'Compare seasonal bias', sync: false,
      })
    }
    expect(follow('#3', true)).toMatchObject({ atNode: { nodeId: 'season' }, question: '' })
    expect(follow('研究树 #2')).toMatchObject({ atNode: { nodeId: 'station' }, question: '' })
    expect(follow('#2: Compare stations')).toMatchObject({
      type: 'local', tree: true, atNode: { id: 'coastal', nodeId: 'station' }, question: 'Compare stations',
    })
    expect(follow('＃2')).toMatchObject({ atNode: { nodeId: 'station' } })
    for (const text of ['#2: fix the bug', 'Review pull request #2', '修复 GitHub issue #2', '#2: 修复仓库里的 bug']) {
      expect(follow(text), text).toEqual({ type: 'agent' })
    }
    expect(follow('研究树 #1：./data.csv')).toMatchObject({ type: 'error' })
    for (const input of ['研究树 #0', '研究树 #4', '研究树 #2x', '研究树 #2.5', '研究树 #']) {
      expect(follow(input)).toEqual({ type: 'error', key: 'research.tree.noNode' })
    }
    expect(route('研究树 #2：不能发往其他会话')).toEqual({ type: 'error', key: 'research.tree.noNode' })
    for (const enabled of [false, true]) {
      for (const text of ['研究树 #2：只在研究模式生效', '#2', '＃2：比较测站', '#2: Compare stations']) {
        expect(route(text, enabled), text).toMatchObject({ type: 'error' })
      }
    }
  })

  it('keeps material-bound follow-ups in their original local workflow when the tree button is armed', () => {
    const current = { enabled: true, tree: true, workDir: cwd, attachments: [], reuse: false }
    expect(planResearch({ ...current, pendingInventory: ['station'], text: 'station 的单位是什么？' }))
      .toMatchObject({ type: 'local', inventoryFollowUp: true, localOnly: true })
    expect(planResearch({ ...current, pendingTable: ['D:\\obs.csv'], text: '统计气温均值' }))
      .toMatchObject({ type: 'local', tableFollowUp: true, localOnly: true })
    expect(planResearch({ ...current, pendingTrial: { samples: ['D:\\obs.csv'], question: '24 小时累计降雨' }, text: '20 mm' }))
      .toMatchObject({ type: 'local', samples: ['D:\\obs.csv'], localOnly: true })
    for (const text of ['对比刚才两篇论文的方法', 'What changed in this repository?']) {
      const route = planResearch({ ...current, reuse: true, text, loaded: { readable: 2, repositories: ['owner/repo'] } })
      expect(route, text).toMatchObject({ type: 'local', reuse: true, sync: false })
      expect(route).not.toHaveProperty('tree')
    }
    expect(planResearch({ ...current, pendingTable: ['D:\\obs.csv'], text: '研究树：比较气温均值' }))
      .toMatchObject({ type: 'local', tree: true, localOnly: true, samples: [] })
  })

  it('treats a literal path alone as a library import, even with the switch off', () => {
    const path = 'E:\\资料\\郑州 7.20\\文章.pdf'
    expect(route('"' + path + '"', false)).toMatchObject({
      type: 'local', innovate: false, papers: [{ path }], question: '',
    })
    expect(route(path)).toMatchObject({ type: 'local', innovate: true, question: '' })
  })
  it('strips paths from the research question, preserves the actual scientific question and deduplicates files', () => {
    const path = 'D:\\data sets\\HESS 1.pdf'
    expect(route('对比 “' + path + '” 和 @"E:\\论文\\雷达.pdf" ，讨论降水尺度', true, [{ path }])).toMatchObject({
      type: 'local', papers: [{ path }, { path: 'E:\\论文\\雷达.pdf' }],
      question: expect.stringContaining('讨论降水尺度'),
    })
    expect(JSON.stringify(route(path))).not.toContain('https://')
    expect(route('比较这两篇论文\n' + path + '\n/Users/doc/Li et al.pdf')).toMatchObject({
      type: 'local', papers: [{ path }, { path: '/Users/doc/Li et al.pdf' }], question: '比较这两篇论文',
    })
  })
  it('handles dropped PDFs, relative files and deliberately named paper folders', () => {
    expect(route('', false, [{ path: 'D:\\paper.pdf' }])).toMatchObject({ type: 'local', innovate: false })
    expect(route('文献目录：D:\\文献 资料\\七月', false)).toMatchObject({ type: 'local', folders: ['D:\\文献 资料\\七月'] })
    expect(route('./evidence/Xiao.pdf')).toMatchObject({ type: 'local', papers: [{ path: cwd + '\\evidence\\Xiao.pdf' }] })
    expect(route('D:\\读物\\July 20')).toMatchObject({ type: 'local', folders: ['D:\\读物\\July 20'] })
  })
  it('keeps one explicit data directory local and removes only its location from the question', () => {
    for (const enabled of [false, true]) {
      for (const [text, path, question] of [
        ['数据目录：D:\\obs', 'D:\\obs', ''],
        ['D:\\obs，统计均值', 'D:\\obs', '统计均值'],
        ['D:\\obs，分别计算 x 和 y 的均值', 'D:\\obs', '分别计算 x 和 y 的均值'],
        ['D:\\obs\n盘点数据', 'D:\\obs', '盘点数据'],
        ['/work/set A, calculate the mean of x', '/work/set A', 'calculate the mean of x'],
        ['我的观测数据在 /work/obs，盘点字段', '/work/obs', '盘点字段'],
        ['Data folder: "D:\\set A, 2020"\nList the column names', 'D:\\set A, 2020', 'List the column names'],
        ['My measurements are in /work/run A, calculate the mean of x', '/work/run A', 'calculate the mean of x'],
        ['数据文件夹：./values\n只保留 QC 为 01', cwd + '\\values', '只保留 QC 为 01'],
      ]) {
        expect(route(text!, enabled, [], true), text).toMatchObject({
          type: 'local', innovate: enabled, folders: [path], folderScope: 'data', question,
          localOnly: true, sync: false, reuse: false, papers: [], repositories: [], samples: [],
        })
      }
      const folder = { path: '/work/set A', isDirectory: true }
      for (const question of ['盘点数据', '列出文件', '看看表格有哪些字段', '只看列名，不要计算', '分析表格', '比较 x 和 y 的均值', 'QC="01"', 'Inspect metadata']) {
        expect(route(question, enabled, [folder]), question).toMatchObject({
          type: 'local', folderScope: 'data', folders: [folder.path], question, localOnly: true,
        })
      }
      const auto = { type: 'local', folders: [folder.path], folderScope: 'auto', localOnly: true, question: '' }
      expect(route('@"' + folder.path + '"', enabled)).toMatchObject(auto)
      expect(route(folder.path, enabled)).toMatchObject(auto)
      expect(route('', enabled, [folder])).toMatchObject(auto)
      for (const paper of [route('论文都在 ' + folder.path, enabled), route('请比较论文中的数据', enabled, [folder])]) {
        expect(paper).toMatchObject({ type: 'local', folders: [folder.path], localOnly: false })
        expect(paper).not.toHaveProperty('folderScope')
      }
    }
  })
  it.each([false, true])('keeps a research goal with its one local directory, independently of innovation (%s)', enabled => {
    const folder = { path: '/work/field notes', isDirectory: true }
    const expected = {
      type: 'local', innovate: enabled, folders: [folder.path], folderScope: 'auto', localOnly: true,
      reuse: false, sync: false, confirmFollow: false, samples: [], papers: [], repositories: [],
    }
    for (const question of ['给这个资料目录做研究', '提出可检验的假设', '提出并检验假设',
      '先提出假设，然后执行、复核并交付报告', 'Propose and test a hypothesis', '研究这些资料的可靠性']) {
      expect(route(question, enabled, [folder], true), question).toMatchObject({ ...expected, question })
      expect(route(folder.path + '\n' + question, enabled, [], true), question).toMatchObject({ ...expected, question })
      expect(route('数据目录：' + folder.path + '\n' + question, enabled), question)
        .toMatchObject({ ...expected, folderScope: 'data', question })
    }
    expect(route('资料目录："/work/field notes"，提出并检验假设', enabled))
      .toMatchObject({ ...expected, question: '提出并检验假设' })
    for (const question of ['先提假设再检验', '先提出一个可检验的假设', '结合论文和表格，先提出假设再检验',
      'Using the papers and tables, propose a testable hypothesis', '结合表格和论文提出可检验的假设']) {
      expect(route(question, enabled, [folder], true), question).toMatchObject({ ...expected, question })
      expect(route(folder.path + '\n' + question, enabled, [], true), question).toMatchObject({ ...expected, question })
    }
    expect(route('资料目录：/work/field notes', enabled)).toMatchObject({ ...expected, question: '' })
    expect(route('请研究 "/work/field notes"', enabled)).toMatchObject({ ...expected, question: '请研究' })
    expect(route('基于 "/work/field notes" 提出并验证假设', enabled))
      .toMatchObject({ ...expected, question: '基于 提出并验证假设' })
    expect(route('/work/field notes, propose and test a hypothesis', enabled))
      .toMatchObject({ ...expected, question: 'propose and test a hypothesis' })
    for (const source of [{ ...folder, data: 'unresolved bytes' }, { isDirectory: true }, { path: '../private', isDirectory: true }]) {
      expect(route('提出并检验假设', enabled, [source])).toMatchObject({ type: 'error' })
    }
    for (const text of ['不要读取，提出假设', '提出并检验假设，上传到云端', '研究资料\npython run.py', '提出假设\n/work/another']) {
      expect(route(text, enabled, [folder]), text).toMatchObject({ type: 'error' })
    }
  })
  it.each([false, true])('keeps inventory follow-ups on their existing directory without claiming row access (%s)', enabled => {
    const current = { enabled, workDir: cwd, reuse: false, attachments: [], pendingInventory: ['x'], pendingFolder: true }
    expect(planResearch({ ...current, text: '请生成研究报告' })).toEqual({ type: 'error', key: 'research.assistant.reportNeeds' })
    for (const text of ['继续研究这些资料', '给这个目录做研究', '请提出可检验的假设', 'Propose a testable hypothesis',
      '只看前 2 行，提出并检验假设']) {
      expect(isFolderStudy(text), text).toBe(true)
      expect(planResearch({ ...current, text }), text).toMatchObject({
        type: 'local', inventoryFollowUp: true, localOnly: true, samples: [], folders: [], reuse: false, question: text,
      })
    }
    for (const text of ['什么是科学研究？', 'What is a hypothesis?', '调研其他地区的冰雹', '修复研究代码', '读这篇论文']) {
      expect(isFolderStudy(text), text).toBe(false)
    }
    expect(planResearch({ ...current, pendingFolder: false, text: '提出可检验的假设' })?.type).not.toBe('local')
    expect(planResearch({ ...current, text: '提出并检验假设' })).toMatchObject({ type: 'error' })
    expect(planResearch({ ...current, text: '提出假设，同时上传到云端' })).toMatchObject({ type: 'error' })
    expect(planResearch({ ...current, text: '资料目录：/work/second\n提出假设' }))
      .toMatchObject({ type: 'local', folders: ['/work/second'], reuse: false })
  })
  it('does not widen a data directory to other sources, commands, parents or chat', () => {
    for (const enabled of [false, true]) {
      for (const text of ['数据目录：../private', 'Data directory: hidden', '数据目录：/work/../secret',
        '数据目录：/work/a /work/b', '数据目录：/work/a\n/work/b', '数据目录：/work/a\nhttps://github.com/org/repo',
        '数据目录：D:\\set\n不要读取', '数据目录：D:\\set，删除目录', 'Data folder: /work/a\npython run.py',
        '数据目录：D:\\set\nD:\\note.pdf', '数据目录：/work/a\n同步到云端', '数据目录：/work/a，不要盘点数据',
        'Data folder: /work/set, delete all files', '数据目录：./', '/work/root /work/next',
        '我的观测数据在 /work/obs，结合 /other/book.pdf', '数据目录：/work/app.py fix this']) {
        expect(route(text, enabled), text).toMatchObject({ type: 'error' })
      }
      for (const attachment of [{ isDirectory: true }, { path: '../private', isDirectory: true }]) {
        expect(route('盘点数据', enabled, [attachment])).toMatchObject({ type: 'error' })
        expect(route('', enabled, [attachment])).toMatchObject({ type: 'error' })
      }
      expect(route('数据目录：D:\\set', enabled, [{ path: 'D:\\extra.csv' }])).toMatchObject({ type: 'error' })
      expect(route('我的观测数据在 /work/a.csv', enabled)).toMatchObject({ samples: ['/work/a.csv'] })
    }
    expect(route('cd /work/obs', false)).toBeUndefined()
    expect(hasResearchSource('Data directory: hidden')).toBe(true)
  })
  it('only requests directory rows for affirmative computations, never for headers or conflicting constraints', () => {
    for (const text of ['提出并检验假设', '给这个资料目录提出并检验假设', '先盘点资料，再提出假设并验证', '针对这些数据提出并复核假设',
      '先提假设再检验', '结合论文和表格，先提出假设再检验', 'Using the papers and tables, propose and test a hypothesis',
      '先提出假设，然后执行、复核并交付报告', '請提出並檢驗假設', 'Propose and test a hypothesis',
      'Formulate a hypothesis, then verify it', 'Propose and test a hypothesis using this folder',
      'Compare errors of candidate and baseline against obs and write a Markdown report',
      '不出域，提出并检验假设', 'QC="01"，提出并检验假设']) {
      expect(requestsFolderRows(text), text).toBe(true)
    }
    for (const text of ['给这个目录做研究', '请提出可检验的假设', '检验气温和湿度之间的关系', '只看前 2 行，提出并检验假设',
      '先提出一个可检验的假设', '结合论文和表格，提出可检验的假设', 'Using the papers and tables, propose a testable hypothesis',
      '先只看表头，再检验假设', '提出假设，不要检验', '不读取文件，请验证假设', '请检验假设并执行脚本',
      'Propose a testable hypothesis', 'How to test a hypothesis?', 'Propose a hypothesis without testing it',
      'Propose a testable hypothesis and write a Markdown report', '生成报告', '先只看表头，再交付报告',
      'Write a script to compare MAE and write a report', 'Upload the data and write a report']) {
      expect(requestsFolderRows(text), text).toBe(false)
    }
    for (const text of ['统计缺测', '分别计算 x 和 y 的均值', '只保留 QC 为 01', 'QC="01"', '复算', 'Compare x and y by RMSE',
      '求 obs 的最大值', 'What is the minimum of daily_t?', '统计最低值与最高值',
      'change in x from 2020-01-01T00:00Z to 2020-01-02T00:00Z']) {
      expect(requestsFolderRows(text), text).toBe(true)
    }
    for (const text of ['', '盘点数据', '分析表格', '列出文件', '只看表头', '只看列名，不要计算', '只看列名并计算均值',
      'List headers and compute the mean', 'What does x mean?', '不要统计缺测', '不读取表格，QC=01',
      '只看元数据，计算均值', '统计有多少文件', '统计有多少列', '2020-01-01 到 2020-02-01', '只看时间坐标，QC=01',
      '请别计算 x 和 y 的均值', '別計算平均值',
      'git status\ncompute the mean', '写脚本计算均值', '如何计算均值？', '解释相关系数的含义',
      '什么是平均气温？', '写一段介绍平均气温的文字', 'How do I calculate the mean?', 'Explain the meaning of bias', 'What is bias?']) {
      expect(requestsFolderRows(text), text).toBe(false)
    }
  })
  it('understands a paper location without inventing a research question or widening the folder', () => {
    const path = 'E:\\资料\\郑州 7.20\\Paper one.pdf'
    const folder = 'E:\\资料\\郑州 7.20'
    for (const text of [path, '@' + path, '论文位置是：' + path, '论文位置:' + path, '我的论文在 “' + path + '”。']) {
      expect(route(text, false)).toMatchObject({ type: 'local', question: '', papers: [{ path }] })
    }
    for (const text of [folder, '@"' + folder + '"', '文献目录是 ' + folder]) {
      expect(route(text, false)).toMatchObject({ type: 'local', folders: [folder], question: '' })
    }
    expect(route('论文在' + folder + '，分析降水')).toMatchObject({ folders: [folder], question: '分析降水' })
    expect(route('论文在' + path + '，分析降水')).toMatchObject({ papers: [{ path }], question: '分析降水' })
    expect(route('@"D:\\papers，2024" 分析降水')).toMatchObject({ folders: ['D:\\papers，2024'], question: '分析降水' })
    expect(route('docs/paper.pdf', false)).toMatchObject({ papers: [{ path: cwd + '\\docs\\paper.pdf' }] })
    expect(route('导入 paper.pdf', false)).toMatchObject({ papers: [{ path: cwd + '\\paper.pdf' }] })
    expect(route('请导入这篇论文：docs/paper.pdf', false)).toMatchObject({ papers: [{ path: cwd + '\\docs\\paper.pdf' }] })
    expect(route('帮我导入这篇论文', false, [{ path }])).toMatchObject({ papers: [{ path }] })
  })
  it('treats conversational descriptions of a paper location as a source, not a question', () => {
    const folder = 'D:\\观测资料\\长江流域'
    const path = folder + '\\Paper A.pdf'
    for (const enabled of [false, true]) {
      for (const prefix of ['我的文献都在 ', '这几篇论文放在了 ', '文献就在这个文件夹：', '論文都放在這個資料夾：',
        'My papers are in ', 'The PDFs are located in this folder: ']) {
        expect(route(prefix + folder, enabled)).toMatchObject({
          type: 'local', innovate: enabled, folders: [folder], question: '',
        })
      }
      expect(route('我的论文都在 ' + path + ' 和 E:\\资料\\B.pdf', enabled)).toMatchObject({
        type: 'local', question: '', papers: [{ path }, { path: 'E:\\资料\\B.pdf' }],
      })
      expect(route(path + '，帮我入库', enabled)).toMatchObject({ type: 'local', question: '', papers: [{ path }] })
    }
    expect(route('我的文献都放在了 ' + folder + '，比较两种估计方法')).toMatchObject({
      folders: [folder], question: '比较两种估计方法',
    })
    expect(route('这些论文放在 ' + folder + ' 是否合适？', false)).toBeUndefined()
    expect(route('把下载的文献放在 ' + folder, false)).toBeUndefined()
    expect(route('我想了解放在 ' + folder + ' 的资料', false)).toBeUndefined()
    expect(route('我的文献都在 ' + folder + '，不要读取', true)).toMatchObject({ type: 'error' })
  })
  it('keeps normal writing and coding requests out of the library with the switch off', () => {
    const path = 'D:\\论文\\a.pdf'
    for (const text of ['翻译这篇论文', '检查论文的引文', '帮我修改摘要', '修复读取论文的逻辑', 'Translate the paper']) {
      expect(route(text, false, [{ path }])).toBeUndefined()
      expect(route(text + ' ' + path, false)).toBeUndefined()
    }
    for (const text of ['检查 paper.pdf', '修改论文.pdf', 'fix paper.pdf', '检查导入论文的函数 ' + path,
      'git status', 'npm run check', 'cd D:\\data', 'git add docs/new.pdf', '请修复 ' + path + ' 导入失败的问题']) {
      expect(route(text, false)).toBeUndefined()
    }
  })
  it('prepares an explicitly requested local PDF without starting innovation', () => {
    const path = 'D:\\docs\\a.pdf'
    for (const text of ['请总结 ' + path + ' 的方法', '阅读 “' + path + '”', 'Please summarize ' + path]) {
      expect(route(text, false, [], true)).toMatchObject({
        type: 'local', innovate: false, reuse: false, papers: [{ path }], sync: false,
      })
    }
    expect(route('请阅读 docs/a.pdf', false)).toMatchObject({ papers: [{ path: cwd + '\\docs\\a.pdf' }] })
    expect(route('读书笔记.pdf', false)).toMatchObject({ papers: [{ path: cwd + '\\读书笔记.pdf' }] })
    expect(route('只讨论方法，不要编造结论 ' + path)).toMatchObject({ papers: [{ path }] })
    expect(route('概括本文的方法', false, [{ path }])).toMatchObject({ innovate: false, papers: [{ path }] })
    expect(route('不要上传，请总结 ' + path, false)).toMatchObject({ type: 'local', localOnly: true })
    expect(route('请阅读 ../private.pdf', false)).toMatchObject({ type: 'error' })
    for (const text of ['只聊天，分析', '请修改并总结', '请编写脚本阅读', 'Explain how to read', '不要阅读']) {
      expect(route(text + ' ' + path, false)).toBeUndefined()
    }
    expect(route('只聊天，不上传，分析 ' + path, false)).toMatchObject({ type: 'error' })
  })
  it('uses a stated paper directory as the subject of a reading question without inventing PDF access for identifiers', () => {
    const folder = 'D:\\lab\\papers'
    for (const [text, question] of [
      ['论文都在 ' + folder + '，请比较方法', '请比较方法'],
      ['My papers are in ' + folder + ', please compare the methods', 'please compare the methods'],
      ['Paper folder: "' + folder + '"\nWhat are the findings?', 'What are the findings?'],
      ['文献在 ' + folder + '，结论有哪些差异？', '结论有哪些差异？'],
    ]) {
      expect(route(text!, false), text).toMatchObject({
        type: 'local', innovate: false, folders: [folder], papers: [], question, reuse: false,
      })
    }
    expect(route('方法有何不同？', false, [{ path: folder, isDirectory: true }])).toMatchObject({
      type: 'local', folders: [folder], question: '方法有何不同？',
    })
    expect(route('My papers are in "D:\\lab\\notes, 2020"', false)).toMatchObject({ folders: ['D:\\lab\\notes, 2020'] })
    expect(route('What are the findings?', false)).toBeUndefined()
    expect(route('What are the findings?\ndoi:10.1234/example', false)).toBeUndefined()
    expect(route('请重命名 ' + folder, false)).toBeUndefined()
  })

  it('distinguishes source questions from adding a source, syncing it or doing other work', () => {
    for (const text of ['总结这篇论文', '比较两篇的方法', '请对比已读文献的结论', 'Compare the selected papers',
      '这篇论文主要讲了什么？', 'What does this paper say?']) {
      expect(sourceReadingScope(text), text).toBe('papers')
    }
    for (const text of ['这个仓库最近有什么更新？', '概括刚才 GitHub 仓库的发布记录', 'What changed in this repository?']) {
      expect(sourceReadingScope(text), text).toBe('github')
    }
    for (const text of ['请总结', '对比', '请分析这批资料', '比较论文与仓库的异同', '汇总最近更新']) {
      expect(sourceReadingScope(text), text).toBe('both')
    }
    for (const text of ['', '请导入这篇论文', '跟踪并同步仓库', '只聊天，分析这篇论文', '不要阅读这篇论文',
      '修改这篇论文的摘要', '对比 React 和 Vue', 'Write code to analyze the selected papers',
      'Explain how to read these papers', '教我如何分析这个仓库']) {
      expect(requestsSourceReading(text), text).toBe(false)
    }
  })
  it('reuses only explicitly referenced sources in a live local selection with innovation off', () => {
    const prompts = ['对比刚才两篇论文的方法', '这两篇论文的结论有何不同？', '请总结已读资料',
      '这个仓库最近有什么更新？', 'Compare these papers', 'What changed in this repository?']
    for (const text of prompts) {
      expect(route(text, false, [], true), text).toMatchObject({
        type: 'local', reuse: true, innovate: false, question: text, sync: false, confirmFollow: false,
        papers: [], repositories: [],
      })
      expect(route(text, false), text).toBeUndefined()
    }
    expect(route('不要联网，对比这两篇论文', false, [], true)).toMatchObject({ localOnly: true, reuse: true })
    for (const text of ['比较一下', '对比 React 和 Vue', '这两个项目有什么区别？', '总结工作进展',
      '请修改这篇论文', '只聊天，分析这篇论文', 'git status', '分析这个仓库并编写脚本',
      '怎么更新这个仓库？', 'How do I update this repo?', '请分析这个仓库的构建报错']) {
      expect(route(text, false, [], true), text).toBeUndefined()
    }
    for (const location of ['https://example.org/another', 'www.example.org/another', 'doi:incomplete']) {
      expect(route('对比刚才两篇论文与 ' + location, false, [], true)).toMatchObject({ type: 'error' })
    }
    for (const text of ['对比两篇论文\nD:\\a.pdf\nD:\\b.pdf', '请对比 D:\\a.pdf 和 D:\\b.pdf 的方法']) {
      expect(route(text, false, [], true)).toMatchObject({
        reuse: false, innovate: false, papers: [{ path: 'D:\\a.pdf' }, { path: 'D:\\b.pdf' }],
      })
    }
    expect(route('分析这个仓库 https://github.com/owner/repo', false, [], true)).toMatchObject({
      reuse: false, repositories: ['owner/repo'], sync: false, confirmFollow: true,
    })
  })
  it.each([
    '仅查论文，降水临近预报有多大不确定性，不要使用代码',
    '请查 GitHub 中的高温预报项目，不要使用论文',
    '仅查文献，评估积雪融化的影响，请不要使用代码。',
    'Only use papers on tropical cyclones. Do not use code.',
    "Only search GitHub for radar rainfall. Don't use papers.",
  ])('keeps a fresh single-source question in the research agent despite a source exclusion: %s', text => {
    expect(route(text)).toEqual({ type: 'agent' })
    expect(route(text, false)).toBeUndefined()
    expect(route(text, true, [], true)).toBeUndefined()
  })

  it('does not turn a broader refusal, private material or an existing selection into public discovery', () => {
    const question = '只查论文，研究降水偏差，不要使用代码'
    for (const text of [
      question + '中的私有数据', question + '，不要分析', question + '，不要执行任何脚本',
      question + '，不要使用论文', question + '，保密', question + '，只聊天', question + '，只看之前的资料',
      question + '，不要联网', question + '，仅在本地处理', question + '，arXiv:2106.04554',
      question + '\n/clear', question + '\nD:\\private\\observations.csv', question + '\nhttps://github.com/owner/repo',
      'Only search GitHub for radar rainfall. Do not use papers from my project.',
      'Use only papers about wind. Do not use code. Never run a script.',
      'Only search GitHub for rainfall. Do not use papers. No network.',
      'Use only papers about wind. Do not use code. Do not search.',
    ]) expect(route(text)?.type, text).not.toBe('agent')
    expect(route(question, true, [{ path: 'D:\\private', isDirectory: true }])).toMatchObject({
      type: 'local', localOnly: true, sync: false,
    })
    for (const attachment of [{ path: 'D:\\lab.pdf' }, { name: 'file.pdf', data: 'bytes' }]) {
      expect(route(question, true, [attachment])).toMatchObject({ type: 'error' })
    }
    const base = { text: question, enabled: true, reuse: false, workDir: cwd, attachments: [] }
    expect(planResearch({ ...base, pendingFolder: true, pendingInventory: ['obs'] })?.type).not.toBe('agent')
    expect(planResearch({ ...base, loaded: { readable: 1, repositories: [] } })?.type).not.toBe('agent')
  })

  it('requires a new independent public inquiry before leaving a repository selection', () => {
    const current = { enabled: true, reuse: true, publicRepositoriesOnly: true, workDir: cwd, attachments: [],
      loaded: { readable: 0, repositories: ['org/project'] } }
    const text = '另起一个课题，只查公开文献，评估降水偏差'
    for (const query of [text, '换个话题，检索公开仓库，研究气候变化，仅查GitHub',
      'New topic. Search public papers only on tropical cyclone rainfall.', text + '，不要使用代码']) {
      expect(planResearch({ ...current, text: query }), query).toEqual({ type: 'agent' })
    }
    for (const query of ['只查公开文献，评估降水偏差', '另起一个课题，评估降水偏差', '另起一个课题，只查论文，评估降水偏差',
      '不要换个话题，只查公开文献，研究气候敏感度', text + '，只用已有资料', text + '，同时使用昨天的私有数据',
      text + '，不要联网', text + '，结合刚才的材料', text + '，继续上次的研究', text + '，别搜外网',
      text + '，只聊天', text + '，引用本地资料', text + '\n/clear', text + '\nD:\\data\\model.csv',
      text + '\nhttps://github.com/org/test', text + '，doi:10.1234/example',
      'New topic. Search public papers only on tropical cyclones. Use our internal data.',
      'New topic. Search public papers only on tropical cyclones. Keep the previous scope.']) {
      expect(planResearch({ ...current, text: query })?.type, query).not.toBe('agent')
    }
    for (const changes of [
      { publicRepositoriesOnly: false }, { publicRepositoriesOnly: undefined }, { enabled: false },
      { loaded: { readable: 1, repositories: ['org/project'] } }, { loaded: undefined },
      { pendingInventory: [] }, { pendingFolder: true }, { pendingTable: ['daily.csv'] },
      { attachments: [{ path: 'D:\\private.pdf' }] }, { attachments: [{ name: 'private.csv', data: 'columns' }] },
    ]) expect(planResearch({ ...current, text, ...changes })?.type, JSON.stringify(changes)).not.toBe('agent')
  })

  it('keeps compound privacy instructions local, including requests on dropped files and follow-ups', () => {
    const path = 'D:\\研究\\新论文.pdf'
    for (const text of ['仅本机处理，不上传，也不要联网', '仅在本地处理，不调用模型', '不要把附件发给模型',
      '不要将论文发送给大模型', '本地处理，不联网', 'Do not upload or share. Do not send the attachment to the model.']) {
      expect(route(text, true, [{ path }])).toMatchObject({ type: 'local', localOnly: true, papers: [{ path }] })
      expect(route(text, true, [], true)).toMatchObject({ type: 'local', localOnly: true, reuse: true })
    }
    expect(route('仅在本地处理，不上传', false, [{ path }])).toMatchObject({ type: 'local', localOnly: true })
    expect(route('不要联网，也不要上传，帮我复算', false, [{ path: 'D:\\obs.csv' }])).toMatchObject({
      type: 'local', localOnly: true, innovate: false, samples: ['D:\\obs.csv'],
    })
    expect(route('跟踪并同步 https://github.com/pydata/xarray，不联网', false)).toMatchObject({
      type: 'local', localOnly: true, sync: false,
    })
  })
  it('blocks ambiguous private submissions instead of falling through to the ordinary model', () => {
    const file = { path: 'C:\\private\\one.pdf' }
    for (const text of ['不要导入', '~~~\nexample\n~~~', '/clear']) {
      expect(route(text, true, [file])).toMatchObject({ type: 'error' })
      expect(route('不要上传\n' + text, false, [file])).toMatchObject({ type: 'error' })
    }
    expect(route('不要上传，翻译这篇论文', false, [file])).toMatchObject({ type: 'error' })
    expect(route('不要把附件发给模型', false, [{ name: 'paper.pdf', data: 'base64' }])).toMatchObject({ type: 'error' })
    expect(route('仅本机处理，不上传\n未公开的观测数据', false)).toMatchObject({ type: 'error' })
    expect(route('只在本地处理 D:\\private\\one.nc', false)).toMatchObject({ type: 'local', localOnly: true, dataset: 'D:\\private\\one.nc' })
    expect(route('x'.repeat(200_001), true, [file])).toMatchObject({ type: 'error' })
    expect(route('x'.repeat(200_001), false)).toBeUndefined()
  })
  it('does not claim that a DOI or arXiv record includes a PDF', () => {
    expect(route('https://doi.org/10.5194/hess-27-4563-2023\narXiv:2106.04554')).toMatchObject({
      type: 'local', papers: [{ identifier: '10.5194/hess-27-4563-2023' }, { identifier: 'arXiv:2106.04554' }],
    })
    expect(route('https://arxiv.org/pdf/2106.04554.pdf')).toMatchObject({
      type: 'local', papers: [{ identifier: 'arXiv:2106.04554' }], folders: [],
    })
    expect(route('https://example.org/paper.pdf', false)).toBeUndefined()
    expect(route('https://example.org/paper.pdf')).toEqual({ type: 'agent' })
  })
  it('prefills only explicit public repositories and separates consent to sync', () => {
    expect(route('跟踪 https://github.com/pydata/xarray.git', false)).toMatchObject({
      type: 'local', repositories: ['pydata/xarray'], sync: false, confirmFollow: false,
    })
    expect(route('跟踪并同步 GitHub pydata/xarray', false)).toMatchObject({
      type: 'local', repositories: ['pydata/xarray'], sync: true, confirmFollow: false, question: '',
    })
    expect(route('Follow and sync GitHub pydata/xarray\nWhich changes affect calendars?')).toMatchObject({
      question: 'Which changes affect calendars?', repositories: ['pydata/xarray'], sync: true, confirmFollow: false,
    })
    expect(route('https://github.com/pydata/xarray')).toMatchObject({
      type: 'local', repositories: ['pydata/xarray'], sync: true, confirmFollow: false,
    })
    expect(route('https://github.com.evil.test/pydata/xarray', false)).toBeUndefined()
    expect(route('不要订阅 https://github.com/pydata/xarray', false)).toBeUndefined()
    expect(route('请修改 https://github.com/pydata/xarray 的 README', false)).toBeUndefined()
    expect(route('https://github.com/watch/latest', false)).toMatchObject({
      type: 'local', confirmFollow: true, sync: false,
    })
  })
  it('never infers a subscription from an ordinary path or date after a tracking verb', () => {
    for (const text of ['跟踪 src/main.ts 的调用链', '追踪 2024/08 的强降水', 'track a/b over time']) {
      expect(route(text, false)).toBeUndefined()
      expect(route(text)).toEqual({ type: 'agent' })
    }
    expect(route('跟踪 GitHub pydata/xarray 并对比 2024/08')).toMatchObject({ repositories: ['pydata/xarray'] })
  })
  it('keeps date ranges and source paths next to a GitHub label out of automatic follows', () => {
    for (const text of ['统计 GitHub 2024/08 的更新趋势', 'Review GitHub 08/2025 for changes',
      '请分析 GitHub src/main.ts 的变化', 'Review GitHub docs/guide.md', 'GitHub scripts/prepare.py',
      'GitHub analysis/bias.py', 'GitHub wind/main.ts', 'GitHub rainfall/notebook.ipynb', 'GitHub field/README.md']) {
      expect(route(text), text).toEqual({ type: 'agent' })
      expect(route(text, false), text).toBeUndefined()
    }
    for (const name of ['records/obs.nc', 'field/gauge.grib2', 'wind/hourly.csv']) {
      expect(route('GitHub ' + name)).not.toMatchObject({ sync: true })
    }
    for (const name of ['2024/08', 'src/main.ts', 'scripts/prepare.py', 'user/project.js', 'records/obs.nc', 'vercel/next.js']) {
      expect(route('https://github.com/' + name)).toMatchObject({ repositories: [name], sync: true })
    }
    for (const name of ['lab/weather.v2', 'lab/site.github.io', 'offline/tools', 'team/offline', 'team/offline-mode', 'team/cache-only']) {
      expect(route('GitHub ' + name)).toMatchObject({ repositories: [name], sync: true })
    }
  })

  it('keeps offline and cache-only requests from creating or refreshing GitHub watches', () => {
    const url = 'https://github.com/lab/climate'
    for (const text of ['离线查看 ' + url + ' 最近的变化', '請離線檢視 ' + url, '只读缓存 ' + url,
      '仅使用本地缓存查看 ' + url, '只查已缓存的提交 ' + url, '只用已有缓存 ' + url,
      '仅从缓存读取 ' + url, '离线模式下查看 ' + url, '查看 ' + url + '，不要访问网络',
      '仅查看缓存 ' + url, '只使用离线缓存 ' + url, '别上网，查看 ' + url,
      'Use cached data only ' + url, 'Only use the local cache for ' + url, 'Use only cached commits for ' + url,
      'Read ' + url + ' offline', 'Offline: ' + url, 'No network access. ' + url,
      'Offline mode: ' + url, 'Cached only: ' + url, 'Look up ' + url + ' in the cache only',
      'Do not connect to GitHub. ' + url, 'Cache only: GitHub lab/climate']) {
      expect(route(text), text).toMatchObject({
        type: 'local', repositories: ['lab/climate'], localOnly: true, cacheOnly: true, sync: false, confirmFollow: false,
      })
    }
    expect(route('https://github.com/offline/registry')).toMatchObject({ repositories: ['offline/registry'], sync: true })
    expect(route('Review https://github.com/team/offline papers')).toMatchObject({ repositories: ['team/offline'], sync: true })
    for (const name of ['offline', 'offline-tools', 'cached-data', 'cache-only', 'local-only']) {
      expect(route('https://github.com/team/' + name)).toMatchObject({ repositories: ['team/' + name], sync: true })
    }
  })

  it('requires confirmation without inferring public sync from a repository question', () => {
    const url = 'https://github.com/org/project.git/'
    for (const question of ['请分析 ' + url, 'Review ' + url, '请总结 ' + url + ' 的方法']) {
      expect(route(question, false, [], true)).toMatchObject({
        type: 'local', innovate: false, repositories: ['org/project'], reuse: false,
        sync: false, confirmFollow: true,
      })
    }
    expect(route('分析 ' + url + '，不联网', false)).toMatchObject({ localOnly: true, sync: false })
    for (const ask of ['分析 ' + url + ' 最近哪些更新值得关注？', 'Review ' + url + ' for changes to watch']) {
      expect(route(ask, false)).toMatchObject({ type: 'local', confirmFollow: true, sync: false })
      expect(route(ask, true)).toMatchObject({ type: 'local', confirmFollow: false, sync: true })
    }
    expect(route('https://github.com/org/project.', false)).toMatchObject({ repositories: ['org/project'] })
    for (const message of ['请修复并分析', '只聊天，分析', '请分析并重构', 'Write code to analyze']) {
      expect(route(message + ' ' + url, false, [], true)).toBeUndefined()
    }
    expect(route('请分析 ' + url + ' 的构建报错', false, [], true)).toBeUndefined()
  })
  it('automates only named repositories in research mode and respects explicit local limits', () => {
    const url = 'https://github.com/org/project'
    for (const question of ['有哪些更新？', '最近改了什么？', 'What changed recently?', "What's new?", 'Which updates affect imports?']) {
      for (const enabled of [false, true]) {
        expect(route(url + ' ' + question, enabled, [], true), question).toMatchObject({
          type: 'local', innovate: enabled, repositories: ['org/project'], question, localOnly: !enabled,
          sync: enabled, confirmFollow: !enabled, reuse: false,
        })
      }
      expect(route(question, false)).toBeUndefined()
      expect(route('仅本机 ' + url + ' ' + question)).toMatchObject({ localOnly: true, sync: false, confirmFollow: false })
    }
    for (const other of ['How do I update this?', '怎么更新？', 'Compare React and Vue', 'What changed in the build error?', '请不要订阅']) {
      expect(route(url + ' ' + other, false), other).toBeUndefined()
    }
    expect(route('https://github.com/org/project/issues/1 What changed?', false)).not.toMatchObject({ type: 'local' })
  })

  it('never treats a new unresolved link as a follow-up on earlier documents', () => {
    for (const url of ['https://github.com/org/repo/issues/123', 'https://github.com/org/repo/tree/main',
      'github.com/org/repo/issues/123', 'ftp://other.example/new',
      'https://github.com.evil.test/org/repo', 'https://other.example/a.pdf',
      'https://other.example/?u=https://github.com/org/repo', 'https://other.example/a',
      'https://github.com/org/repo?token=value', 'https://github.com/org/repo\nhttps://other.example/a']) {
      expect(route('分析 ' + url, true, [], true)).toMatchObject({ type: 'error' })
    }
    expect(route('分析 https://github.com/org/repo', true, [], true)).toMatchObject({
      type: 'local', reuse: false, repositories: ['org/repo'], confirmFollow: false,
    })
    expect(route('只聊天，分析 https://github.com/org/repo', true, [], true)).toBeUndefined()
    expect(route('修复 https://github.com/org/repo/issues/123', false)).toBeUndefined()
    expect(route('分析 https://other.example/a 和 D:\\private\\raw.nc')).toMatchObject({ type: 'error' })
  })
  it('keeps scientific constraints in the question while respecting negative actions', () => {
    const path = 'D:\\私有\\rain.pdf'
    const question = '请找出文献缺陷，不要编造结论'
    expect(route(path + '\n' + question)).toMatchObject({ type: 'local', question, papers: [{ path }] })
    expect(route('请不要重复前面的方法，给出其他假设', true, [], true)).toMatchObject({ type: 'local', reuse: true })
    expect(route('Do not assume independence.', true, [], true)).toMatchObject({ type: 'local', reuse: true })
    expect(route('不要再读取这份文件 ' + path)).toMatchObject({ type: 'error' })
    expect(route('Do not import this paper', true, [{ path }])).toMatchObject({ type: 'error' })
    expect(route('不要把论文发给其他人\n' + path)).toMatchObject({ type: 'error' })
  })
  it('keeps offline literature searches inside the active paper grant, including follow-ups and prompt optimization', () => {
    for (const enabled of [false, true]) {
      for (const text of [
        '只用本地已授权资料，查找与垂直风切变有关的论文',
        '只查本地文献库中有关水汽通量的研究',
        '离线检索已选论文中的“水汽收支”',
        '检索离线文献中的强降水反例',
        '僅用本機已授權資料，追溯論文中的降水假說',
        '请在本地检索论文中的水汽收支',
        '在本机搜索“storm surge”相关论文',
        '只查本地文献库中的“海温”',
        'Search my local PDFs for “storm surge”',
        'Search offline for papers about vertical shear',
        'Only search the local library for papers on extremes',
      ]) {
        expect(hasResearchSource(text), text).toBe(true)
        expect(route(text, enabled), text).toMatchObject({ type: 'error' })
        expect(route(text, enabled, [], true), text).toMatchObject({
          type: 'local', innovate: enabled, localOnly: true, reuse: true, sync: false,
        })
        expect(route(text, enabled, [{ path: 'D:\\team\\study.pdf' }]), text).toMatchObject({
          type: 'local', innovate: enabled, localOnly: true, reuse: false, sync: false,
          papers: [{ path: 'D:\\team\\study.pdf' }],
        })
        expect(planResearch({ text, enabled, workDir: cwd, reuse: true, attachments: [],
          loaded: { readable: 0, repositories: ['team/project'] } }), text).toMatchObject({ type: 'error' })
      }
    }
    const ordinary = 'Find opening hours of the local library'
    expect(hasResearchSource(ordinary, true)).toBe(false)
    expect(route(ordinary, false, [], true)).toBeUndefined()
    expect(route('查找水汽收支相关论文', true)).toEqual({ type: 'agent' })
    expect(route('查找水汽收支相关论文', false)).toBeUndefined()
    expect(route('检索“rain shadow”', false, [{ path: 'D:\\team\\study.pdf' }])).toMatchObject({
      type: 'local', implicitReading: 'papers', sync: false,
    })
  })

  it.each([true, false])('does not replace the selection or invert boolean filters on a local lookup (%s)', enabled => {
    for (const text of [
      '只查本地文献库，检索 DOI:10.1234/abc',
      'Search offline for DOI:10.1234/abc in my selected papers',
      '本地检索论文中的 https://arxiv.org/abs/2001.12345',
      '离线检索已选论文中的“wind” AND “rain” NOT “snow”',
      'Search my local PDFs for "dry" OR "moderate"',
      'Search my local PDFs for "wind" but not "rain"',
    ]) {
      expect(route(text, enabled, [], true), text).toEqual({ type: 'error', key: 'research.assistant.lookupFormat' })
    }
    expect(route('离线检索已选论文中的“wind AND rain”', enabled, [], true)).toMatchObject({
      type: 'local', reuse: true, papers: [], localOnly: true,
    })
    expect(route('DOI:10.1234/abc', enabled)).toMatchObject({ type: 'local', papers: [{ identifier: '10.1234/abc' }] })
  })

  it('keeps informal offline instructions and incompletely formatted excerpts out of ordinary chat', () => {
    const path = 'D:\\私有\\rain.pdf'
    for (const enabled of [false, true]) {
      for (const command of ['请在本地处理', '请帮我在本机处理', '请只在本地处理']) {
        expect(route(command + ' ' + path, enabled)).toMatchObject({ type: 'local', localOnly: true })
      }
      expect(route('请本机试算 D:\\data\\rain.csv，250 mm', enabled)).toMatchObject({
        samples: ['D:\\data\\rain.csv'], localOnly: true,
      })
    }
    expect(route('[摘要]\n原文\n[问题]\n形成假设')).toMatchObject({
      type: 'local', question: '形成假设', materials: [{ title: '摘要', text: '原文' }],
    })
    expect(route('[摘要]\n原文\n[其他]\n未完成的请求')).toMatchObject({ type: 'error' })
  })
  it('keeps an absolute source file followed by a task out of the paper-folder route', () => {
    for (const text of [
      '/tmp/cart.js fix this file', '/tmp/cart.js fix the total', '/Users/alice/spec.md implement in parallel',
      '/Users/alice/spec.md review', '/tmp/analysis.py investigate', 'C:\\my source\\cart.ts review',
      '/tmp/plan.md review',
    ]) expect(route(text, false), text).toBeUndefined()
    for (const path of ['/Users/Shared.org projects/Papers', '/tmp/July 2022']) {
      expect(route(path, false)).toMatchObject({ type: 'local', folders: [path] })
    }
    const folder = '/tmp/Shared.org papers'
    for (const text of ['"' + folder + '"', '文献目录：' + folder]) {
      expect(route(text, false)).toMatchObject({ type: 'local', folders: [folder] })
    }
  })

  it('keeps unrelated coding, slash commands and quoted examples on their existing route', () => {
    expect(route('请检查 docs/manual.pdf 的链接', false)).toBeUndefined()
    expect(route('修复解析 C:\\temp\\weather.pdf 的逻辑', false)).toBeUndefined()
    expect(route('/clear')).toBeUndefined()
    expect(route('/clear', true, [], true)).toBeUndefined()
    expect(route('git status', false)).toBeUndefined()
    expect(route('不要导入 D:\\data\\no.pdf', false)).toBeUndefined()
    expect(route('~~~\nD:\\data\\no.pdf\n~~~', false)).toBeUndefined()
  })

  it('does not infer a study from a directory name in an ordinary quoted output path', () => {
    for (const path of ['/tmp/app-research-ui/session/build.txt', '/work/study/cache/output.log', 'D:\\研究\\build\\index.ts']) {
      const text = 'Build options ' + JSON.stringify({ output: { path }, log: path })
      expect(route(text, false), path).toBeUndefined()
      expect(hasResearchSource(text)).toBe(true)
      expect(route(text, true)).toMatchObject({ type: 'error' })
      expect(route('Verify this hypothesis ' + text, false)).toMatchObject({ type: 'error' })
      expect(route('仅本机处理 ' + text, false)).toMatchObject({ type: 'error' })
      expect(route(text, false, [{ name: 'private.pdf', data: 'bytes' }])).toMatchObject({ type: 'error' })
    }
  })

  it('keeps research sources and ambiguous paths in structured text out of ordinary chat', () => {
    expect(route(JSON.stringify({ path: '/tmp/study/private.csv' }), false)).toMatchObject({
      type: 'local', localOnly: true, samples: ['/tmp/study/private.csv'],
    })
    for (const path of ['/tmp/research/paper.pdf', '/tmp/research/raw.nc', '/tmp/study/observations', '/tmp/study/../log.txt']) {
      expect(route(JSON.stringify({ path }), false), path).toMatchObject({ type: 'error' })
    }
    const options = JSON.stringify({ path: '/tmp/research/build.log', task: 'study the observations' })
    expect(route(options, false)).toMatchObject({ type: 'error' })
    expect(route('Output "/tmp/research/build.log" and /tmp/private', false)).toMatchObject({ type: 'error' })
    expect(route('Verify"/tmp/research/build.log"', false)).toMatchObject({ type: 'error' })
  })
  it('never forwards a local table when analysis or reading has been declined', () => {
    for (const enabled of [false, true]) {
      for (const question of ['禁止读取', '不要分析', '别分析', 'Do not analyse this file',
        '只看列名，但禁止读取', '禁止打开，只看表头', '禁止读取后发给模型，只看列名', 'Do not read this file. Column names only.']) {
        expect(route(question + '\nD:\\team\\internal.csv', enabled), question).toMatchObject({ type: 'error' })
        expect(route(question, enabled, [{ path: 'D:\\team\\internal.tsv' }])).toMatchObject({ type: 'error' })
        expect(route(question, enabled, [{ name: 'internal.csv', data: 'fixture' }])).toMatchObject({ type: 'error' })
      }
    }
  })

  it('honours an explicit header-only request for one local table without activating full-table analysis', () => {
    for (const enabled of [false, true]) {
      const path = 'D:\\team\\internal file.tsv'
      for (const question of ['只看列名，不要计算', '不要联网，只看列名', '仅查看表头', '请只列出字段名',
        'Show only the column names, do not calculate', 'Just show the headers', 'Column names only']) {
        const result = { type: 'local', localOnly: true, tableHeader: path, samples: [], reuse: false, sync: false }
        expect(route(question + '\n' + path, enabled), question).toMatchObject(result)
        expect(route(question, enabled, [{ path }]), question).toMatchObject(result)
      }
      expect(route('请只看 “' + path + '” 的列名，不要计算', enabled)).toMatchObject({
        type: 'local', tableHeader: path, question: expect.not.stringContaining('team'),
      })
      expect(route('只看表头 ./data/obs.csv', enabled)).toMatchObject({ tableHeader: cwd + '\\data\\obs.csv' })
      expect(route('盘点字段、均值和缺测', enabled, [{ path }])).toMatchObject({ samples: [path] })
      expect(route('只统计缺测，同时列出列名', enabled, [{ path }])).toMatchObject({ samples: [path] })
      expect(route('统计列名', enabled, [{ path }])).not.toHaveProperty('tableHeader')
      expect(route('只看列名，不要计算', enabled, [{ name: 'internal.csv', data: 'fixture' }])).toMatchObject({ type: 'error' })
      for (const files of [[{ path }, { path: '/tmp/a.tsv' }], [{ path, isDirectory: true }], [{ path, data: 'fixture' }]]) {
        expect(route('只看列名', enabled, files)).toMatchObject({ type: 'error' })
      }
      for (const question of ['只看列名，不要计算', '只看列名\n/tmp/a.tsv\n/tmp/b.csv', '只看列名\n/tmp/a.tsv\n/tmp/paper.pdf',
        '只看列名\n/tmp/a.tsv\nhttps://github.com/org/name', '只看列名\n../secret.csv', '只看列名，比较两列\n/tmp/a.tsv']) {
        expect(route(question, enabled), question).toMatchObject({ type: 'error' })
      }
      expect(planResearch({ text: '只看列名', workDir: cwd, enabled, attachments: [], reuse: false, pendingTable: [path] }))
        .toMatchObject({ type: 'error' })
      expect(planResearch({ text: '只看列名，比较两列', workDir: cwd, enabled, attachments: [], reuse: false, pendingTable: [path] }))
        .toMatchObject({ type: 'error' })
    }
  })

  it('sends exactly one explicit dataset to local inventory only, regardless of the innovation switch', () => {
    for (const enabled of [false, true]) {
      for (const [message, dataset] of [
        ['请盘点 D:\\team\\archive.nc 的变量和时间范围', 'D:\\team\\archive.nc'],
        ['列出 /tmp/local/fields.h5 的维度', '/tmp/local/fields.h5'],
        ['summarize ./local/source.HDF5', cwd + '\\local\\source.HDF5'],
        ['查看 local.grib2 的变量', cwd + '\\local.grib2'],
        ['Inspect data/archive.grb', cwd + '\\data\\archive.grb'],
        ['请检查 “D:\\气象 资料\\data.hdf” 的字段', 'D:\\气象 资料\\data.hdf'],
        ['Inspect ./local/input.nc.', cwd + '\\local\\input.nc'],
        ['盘点 D:\\team\\www.archive.grib 的变量', 'D:\\team\\www.archive.grib'],
        ['D:\\lab\\obs.nc4', 'D:\\lab\\obs.nc4'],
        ['fields.nc', cwd + '\\fields.nc'],
      ] as const) {
        expect(hasResearchSource(message), message).toBe(true)
        const result = route(message, enabled)
        expect(result, message).toMatchObject({
          type: 'local', localOnly: true, innovate: enabled, dataset, sync: false, reuse: false, samples: [], papers: [],
        })
        if (result?.type === 'local') expect(result.question).not.toContain(dataset.split(/[\\/]/).at(-1))
      }
      expect(route('盘点字段', enabled, [{ path: '/tmp/team/raw.nc' }])).toMatchObject({
        type: 'local', dataset: '/tmp/team/raw.nc', localOnly: true,
      })
    }
  })

  it('does not read declined, ambiguous or byte-only datasets, open links or mix source selections', () => {
    for (const enabled of [false, true]) {
      for (const message of [
        '不要读取 internal.nc4', '请勿打开 D:\\team\\data.nc', 'Do not open ./local/source.nc',
        '请盘点 ../hidden.nc 的变量', '请列出 x.nc 和 y.nc 的变量', '查看 D:\\obs.csv 与 D:\\obs.nc',
        '请盘点 D:\\s.nc 和 https://github.com/org/repo', 'file:///data/x.nc', '请查看 \\\\remote\\share\\test.nc',
        '读取 "D:\\private\\broken.nc', '查看 "D:\\data.nc" 中的变量及 D:\\private\\raw 的信息',
        '分析 D:\\s.nc 和 10.1234/example', '请盘点 ~/s.nc 的维度',
      ]) {
        expect(route(message, enabled), message).toMatchObject({ type: 'error' })
      }
      expect(route('有哪些变量？', enabled, [{ name: 'input.grib', data: 'fixture' }])).toMatchObject({ type: 'error' })
      expect(route('查看变量', enabled, [{ path: '/tmp/a.nc' }, { path: '/tmp/b.pdf' }])).toMatchObject({ type: 'error' })
      expect(route('查看变量', enabled, [{ path: '/tmp/a.nc', isDirectory: true }])).toMatchObject({ type: 'error' })
      expect(route('盘点字段', enabled, [{ path: '/tmp/a.nc', data: 'fixture' }])).toMatchObject({ type: 'error' })
    }
  })

  it('keeps programming work, public dataset links and unrelated attachments on the ordinary route', () => {
    for (const message of [
      'git add output.csv', 'git commit -m "remove output.csv"', '写一个脚本分析 D:\\team\\archive.nc 里的变量',
      '修复读取 archive.h5 变量的代码', 'python stats.py /tmp/series.nc',
      '分析 https://example.org/path/archive.nc 的变量', 'Do not analyse https://example.org/data.csv',
    ]) expect(route(message, false), message).toBeUndefined()
    expect(route('只看列名，不要计算', false, [{ name: 'screen.png', data: 'fixture' }])).toBeUndefined()
    expect(route('盘点字段', false, [{ name: 'template.txt', data: 'fixture' }])).toBeUndefined()
  })

  it('keeps unresolvable or unsupported local data away from the model', () => {
    for (const text of ['导入 ..\\private.pdf', '请导入 \\\\storage\\private\\paper.pdf', '本机复算 ..\\obs.csv 按200 mm']) {
      expect(route(text, false)).toMatchObject({ type: 'error' })
    }
    expect(route('请导入这篇论文', false, [{ name: 'paper.pdf', data: 'base64' }])).toMatchObject({ type: 'error' })
    for (const text of ['../private.pdf', '\\\\server\\s\\paper.pdf', 'E:\\data\\rain.nc.invalid', 'C:\\temp\\bad.pdf.exe',
      'https://example.org/?read=/tmp/paper.pdf', 'https://example.org/?read=./private.pdf', 'file:///D:/private.pdf',
      'C:\\temp\\..\\private.pdf', 'x = "D:\\test.pdf"',
      'C:\\papers && echo x', '~~~\nC:\\data\\paper.pdf\n~~~', '请检查 docs/manual.pdf 的链接']) {
      expect(route(text)).toMatchObject({ type: 'error' })
    }
    expect(route('请阅读', true, [{ path: 'D:\\weather.csv' }, { path: 'D:\\paper.pdf' }])).toMatchObject({ type: 'error' })
    expect(route('', true, [{ name: 'paper.pdf', data: 'base64' }])).toMatchObject({ type: 'error' })
  })
  it('keeps a local reading and up to four tables in one offline request without reusing previous sources', () => {
    const pdf = 'D:\\study files\\article.pdf'
    const folder = 'D:\\study files\\papers'
    const samples = ['D:\\data\\daily.csv', 'D:\\data\\hourly.tsv', 'D:\\data\\part3.csv', 'D:\\data\\part4.tsv']
    const papers = [{ path: pdf }]
    for (const enabled of [false, true]) {
      const expected = {
        type: 'local', innovate: enabled, reuse: false, localOnly: true, sync: false, confirmFollow: false,
        papers, folders: [], samples: [samples[0]], repositories: [], materials: [], question: '',
      }
      expect(route(pdf + '\n' + samples[0], enabled, [], true)).toEqual(expected)
      expect(route('文献目录：' + folder + '\n' + samples[0], enabled)).toEqual({ ...expected, papers: [], folders: [folder] })
      expect(route('/data/raw.tsv\n/articles/source.pdf', enabled)).toEqual({
        ...expected, samples: ['/data/raw.tsv'], papers: [{ path: '/articles/source.pdf' }],
      })
      const attached = [{ path: samples[0], data: 'private-bytes' }, { path: pdf }, { path: folder, isDirectory: true }]
      for (const question of ['比较 obs 和 sim', 'Compare forecast against obs', 'QC="01"', '只保留 QC 为 01、G，比较 obs 和 sim',
        'obs 从 2021-02-01T00:00Z 到 2021-02-01T01:00Z 的变化', '结合论文复核表格数据']) {
        expect(route(question, enabled, attached), question).toEqual({ ...expected, folders: [folder], question })
        expect(route([pdf, ...samples, question].join('\n'), enabled), question).toEqual({ ...expected, samples, question })
      }
      expect(route('盘点字段\n' + samples[0], enabled, [{ path: pdf }])).toEqual({ ...expected, question: '盘点字段' })
      const fromPrevious = planResearch({
        text: pdf + '\n' + samples[0], enabled, workDir: cwd, attachments: [], pendingTable: ['D:\\prior.csv'], reuse: true,
      })
      expect(fromPrevious).toEqual(expected)
    }
  })

  it('accepts a research question explicitly about the supplied papers and observations without requiring a metric', () => {
    const folder = '/project/literature', table = '/project/observations.csv'
    for (const enabled of [false, true]) {
      for (const question of [
        '结合论文和观测，为什么夜间风速偏高？',
        '这些文献能否解释观测中的日变化？',
        'Can the papers explain the pattern in the measurements?',
        'Is the literature consistent with the observations?',
        'Why do the observations disagree with the published studies?',
      ]) {
        const text = ['文献目录：' + folder, table, question].join('\n')
        expect(route(text, enabled), question).toMatchObject({
          type: 'local', localOnly: true, reuse: false, folders: [folder], samples: [table], question, innovate: enabled,
        })
        const follow = planResearch({
          text: question, enabled, workDir: cwd, attachments: [], pendingTable: [table], reuse: true,
          loaded: { readable: 1, repositories: [] },
        })
        expect(follow, question).toMatchObject({
          type: 'local', tableFollowUp: true, localOnly: true, reuse: false, samples: [table], question,
        })
      }
    }
  })

  it('keeps observation-specific questions local even without an innovation or a paper selection', () => {
    const samples = ['/project/measurements.tsv']
    for (const enabled of [false, true]) {
      const follow = (text: string) => planResearch({
        text, enabled, workDir: cwd, attachments: [], pendingTable: samples, reuse: false,
      })
      for (const question of [
        '刚才观测里站号 X17 的 31.2 ℃ 为什么偏高？', '上述观测能否支持这个解释？',
        '這批觀測的異常集中在哪裡？', '这些测量值为何偏高？',
        'Why is station X17 unusual in the observations above?', 'Why do these measurements diverge at night?',
        '请检查刚才的观测是否异常', 'Can you check these measurements for anomalies?',
        '这些数据能否支持原来的假设？', 'Why are these data skewed?',
      ]) expect(follow(question), question).toMatchObject({
        type: 'local', localOnly: true, tableFollowUp: true, samples, question, papers: [], folders: [], sync: false,
      })
      for (const text of ['为什么夜间风速偏高？', '什么是观测数据？', '刚才提到的观测仪器怎么校准？',
        '这篇论文的研究数据是什么？', 'Explain what these studies say about measurement methods.',
        '这些观测仪器是如何校准的？', 'How do these measurement methods work?',
        '这些数据结构有哪些区别？', '上面的数据库要怎么连接？', 'How do these data structures work?']) {
        expect(follow(text), text).toEqual(enabled ? { type: 'agent' } : undefined)
      }
      for (const text of ['不要读取刚才的观测，为什么夜间偏高？', '这批观测为何偏高？\n../private.csv',
        '刚才观测为何偏高？\nD:\\private\\raw.dat', 'Why are these measurements high? https://example.org/a']) {
        expect(follow(text), text).toMatchObject({ type: 'error' })
      }
      const fresh = follow('刚才观测为何偏高？\n/tmp/replacement.csv')
      expect(fresh).toMatchObject({ type: 'local', samples: ['/tmp/replacement.csv'] })
      expect(fresh).not.toHaveProperty('tableFollowUp')
      expect(follow('/clear')).toBeUndefined()
      expect(follow('写一个脚本解释刚才观测中的异常')?.type).not.toBe('local')
    }
  })

  it('treats complete POSIX research file lines with spaces in the first directory as literal paths', () => {
    const question = 'keep only QC = 01 or 1; change in sensor from 2016-05-09T00:00Z to 2016-05-09T00:30Z'
    for (const enabled of [false, true]) {
      for (const [pdf, table] of [
        ['/test folder/outside project study.pdf', '/test folder/isolated-signal.csv'],
        ['/Research files/海温研究.PDF', '/Shared data/Station readings.tsv'],
        ['/Users/team/Annual study.pdf', '/Volumes/Research files/hourly.csv'],
      ] as const) {
        const expected = { type: 'local', localOnly: true, papers: [{ path: pdf }], samples: [table] }
        expect(route([question, pdf, table].join('\n'), enabled)).toMatchObject({ ...expected, question })
        expect(route([table, pdf].join('\r\n'), enabled)).toMatchObject({ ...expected, question: '' })
      }
    }
    expect(route('/test folder/annual report.pdf', false)).toMatchObject({ papers: [{ path: '/test folder/annual report.pdf' }] })
    expect(route('/field samples/one station.csv', false)).toMatchObject({ localOnly: true, samples: ['/field samples/one station.csv'] })
  })

  it('keeps standalone POSIX folders under a spaced mount on the local inventory route', () => {
    for (const text of ['/field stations/subset_2024', '/Shared data/降水/华东-01', '/North sea study/ERA5/']) {
      for (const enabled of [false, true]) {
        expect(route(text, enabled)).toMatchObject({
          type: 'local', folders: [text], folderScope: 'auto', papers: [], samples: [], question: '', sync: false,
        })
      }
    }
    for (const text of ['/review --source owner/repo', '/team /mnt/files', '/fix src/file.js',
      '/cmd src/dir review', '/cmd src/../private', '/cmd src/a;run', '/cmd src/a\nread']) {
      expect(route(text, false)?.type).not.toBe('local')
    }
  })

  it('keeps slash command arguments and mixed-source conflicts out of whole-line path handling', () => {
    for (const text of ['/test /tmp/file.pdf', '/test report.pdf', '/test ./paper/file.pdf',
      '/test --input folder/file.pdf', '/test folder/item.pdf explain this', '/test folder/plan.md review',
      '/test docs && cat /tmp/file.pdf', '/test folder/file.pdf /tmp/next.csv']) {
      expect(route(text, false)?.type, text).not.toBe('local')
    }
    const paths = '/test folder/paper.pdf\n/field files/table.csv'
    for (const enabled of [false, true]) {
      for (const question of ['/test /tmp/file.pdf', '/test --input path/file.pdf', '/test folder/file.pdf run it',
        '/test folder/../private.pdf', '禁止读取', '只看表头', 'https://example.org/paper']) {
        expect(route(question + '\n' + paths, enabled), question).toMatchObject({ type: 'error' })
      }
    }
  })

  it('never widens a mixed table request to remote, pasted, ambiguous or unapproved sources', () => {
    const pdf = '/papers/article.pdf', table = '/data/obs.csv'
    const files = [{ path: pdf }, { path: table }]
    for (const enabled of [false, true]) {
      for (const question of [
        '请阅读', '阅读这篇论文', 'Summarize the paper', '请分析论文', '只看列名', '只读表头，不要计算',
        '不要读论文，比较 obs 和 sim', '禁止分析',
        '按 250 mm 比较', '写一个脚本比较 obs 和 sim', '用 Python 脚本比较 obs 和 sim', 'python run.py', '只聊天',
        '比较 obs 和 sim\nhttps://github.com/org/repo', '比较 obs 和 sim\nhttps://example.org/data',
        '比较 obs 和 sim\n[摘录]\nprivate\n[问题]\n比较 obs 和 sim', '比较 obs 和 sim\narXiv:2301.12345',
        '比较 obs 和 sim\n10.1234/example', '比较 obs 和 sim\nGitHub org/repo', '比较 obs 和 sim\n../paper.pdf',
      ]) {
        expect(route(question, enabled, files), question).toMatchObject({ type: 'error' })
        expect(route([pdf, table, question].join('\n'), enabled), question).toMatchObject({ type: 'error' })
      }
      for (const extra of [[{ name: 'private.pdf', data: 'private' }, { path: table }],
        [{ path: pdf }, { name: 'table.csv', data: 'private' }], [{ path: pdf }, { path: 'relative.csv' }]]) {
        expect(route('比较 obs 和 sim', enabled, extra)).toMatchObject({ type: 'error' })
      }
      for (const attachment of [{ path: table, isDirectory: true }, { name: 'obs.csv', path: '/papers/other.pdf' }]) {
        expect(route('', enabled, [{ path: pdf }, attachment])).toMatchObject({ type: 'error' })
      }
      expect(route('python run.py\nhttps://example.org/items', enabled, [{ path: table }])).toMatchObject({ type: 'error' })
      expect(route('python run.py\n10.1234/example', enabled, [{ path: table }])).toMatchObject({ type: 'error' })
      expect(route(table + '\n/unspecified/folder', enabled)).toMatchObject({ type: 'error' })
      expect(route(pdf + '\n只看列名', enabled, [{ path: table }])).toMatchObject({ type: 'error' })
      expect(route('比较 obs 和 sim', enabled, [...files, ...[1, 2, 3, 4].map(i => ({ path: '/tmp/' + i + '.csv' }))]))
        .toMatchObject({ type: 'error', key: 'research.assistant.limit' })
    }
  })

  it('routes weather samples to a separate offline operation and accepts natural language as the next turn', () => {
    expect(route('按 250 mm 比较\nE:\\obs\\one.csv\nE:\\obs\\two.tsv')).toMatchObject({
      type: 'local', samples: ['E:\\obs\\one.csv', 'E:\\obs\\two.tsv'], question: '按 250 mm 比较',
    })
    expect(route('变化可能来自哪里？', true, [], true)).toMatchObject({ type: 'local', reuse: true })
    expect(route('调研东亚极端降水')).toEqual({ type: 'agent' })
  })
  it('keeps research goals with the selected table across the import and later turns', () => {
    const path = 'D:\\private\\field.tsv'
    const study = '先提出假设，然后执行、复核并交付报告'
    const file = { name: 'field.tsv', path, data: 'private-payload' }
    for (const enabled of [true, false]) {
      for (const text of [study, '找出可能的解释', 'Check the raw values', 'Propose a testable hypothesis and look for counterevidence']) {
        const expected = { type: 'local', samples: [path], question: text, localOnly: true, innovate: enabled }
        expect(route(text, enabled, [file]), text).toMatchObject(expected)
        expect(route(text + '\n' + path, enabled), text).toMatchObject(expected)
      }
      const follow = (text: string) => planResearch({
        text, workDir: cwd, enabled, reuse: false, attachments: [], pendingTable: [path],
      })
      for (const text of [study, '提出并检验假设', 'Propose and test a hypothesis', '基于刚才的数据提出假设并复核', '研究这份数据的稳定性',
        '复核上面的结果', 'Test the hypothesis using these observations', 'Review the results above']) {
        expect(follow(text), text).toMatchObject({ type: 'local', samples: [path], question: text, tableFollowUp: true, localOnly: true })
      }
      for (const text of ['什么是零假设？', '写一个复核代码的脚本', '解释这篇论文提出的假设', 'Review this repository',
        '对比这套理论和其他假设', 'What is a testable hypothesis?']) {
        expect(follow(text)?.type, text).not.toBe('local')
      }
      expect(route(study, enabled, [{ name: 'field.csv', data: 'private-payload' }])).toMatchObject({ type: 'error' })
      expect(route(study + '\n../field.tsv', enabled)).toMatchObject({ type: 'error' })
      expect(route(study + '\nD:\\obs\\fields.nc', enabled)).toMatchObject({ type: 'error' })
      expect(route(study, enabled, [{ path: 'D:\\docs\\study.pdf' }])).toMatchObject({
        type: 'local', innovate: enabled, papers: [{ path: 'D:\\docs\\study.pdf' }],
      })
    }
  })

  it('keeps table summaries and corrections on device independently of innovation mode', () => {
    const samples = ['D:\\climate\\data.csv']
    for (const enabled of [true, false]) {
      for (const q of ['', '帮我盘点字段和缺测', '计算风速均值和范围', 'Compare the columns and calculate RMSE']) {
        expect(route(samples[0] + '\n' + q, enabled)).toMatchObject({ type: 'local', samples, localOnly: true, innovate: enabled })
      }
      const follow = (text: string) => planResearch({
        text, workDir: cwd, enabled, reuse: false, attachments: [], pendingTable: samples,
      })
      expect(follow('以 obs 为参考，计算 sim 的 RMSE')).toMatchObject({ type: 'local', samples, localOnly: true })
      for (const q of ['比较年均', '对比月均', 'Compare annual averages', 'Compare monthly and yearly means']) {
        expect(follow(q)).toMatchObject({ type: 'local', samples, localOnly: true, tableFollowUp: true })
      }
      expect(follow('解释年均风速在气候学中的用途')).toEqual(enabled ? { type: 'agent' } : undefined)
      expect(follow('D:\\other.tsv\n盘点缺测')).toMatchObject({ samples: ['D:\\other.tsv'] })
      expect(follow('解释一下海陆风')).toEqual(enabled ? { type: 'agent' } : undefined)
    }
    expect(route('修改 D:\\climate\\data.csv 的列名', false)).toBeUndefined()
  })

  it('protects explicit non-disclosure even with the switch off and only a file attachment', () => {
    const path = 'D:\\private\\eval.csv'
    for (const text of ['请勿外发，帮我做一个数据概览', '请离线分析', '请分析', '不要外传，统计一下', 'Analyze offline', 'Do not share, count missing values']) {
      for (const enabled of [false, true]) {
        expect(route(text + ' ' + path, enabled)).toMatchObject({ type: 'local', localOnly: true, samples: [path] })
        expect(route(text, enabled, [{ path }])).toMatchObject({ type: 'local', localOnly: true, samples: [path] })
      }
    }
    expect(route('请勿外发，不要读取 ' + path, false)).toMatchObject({ type: 'error' })
    expect(route('请勿外发，检查表格', false, [{ name: 'private.csv', data: 'payload' }])).toMatchObject({ type: 'error' })
  })

  it('reuses a local table for named columns without hijacking unrelated coding or comparison requests', () => {
    const samples = ['D:\\table.tsv']
    const follow = (text: string) => planResearch({
      text, workDir: cwd, enabled: false, reuse: false, attachments: [], pendingTable: samples, pendingColumns: [['sim', 'obs']],
    })
    for (const text of ['obs sim', 'obs、sim', 'sim, obs', 'sim − obs', 'sim minus obs', 'sim 减 obs', '比较 obs 和 sim', '对比这两列', '请查看缺测数量']) {
      expect(follow(text)).toMatchObject({ type: 'local', samples, localOnly: true })
    }
    for (const text of ['请重构数据处理函数', '帮我编辑数据字典', '对比 React 和 Vue', '调试 compare()，不要读文件', '这篇论文的研究数据是什么']) {
      expect(follow(text)).toBeUndefined()
    }
  })

  it('detects explicit row flags and incomplete endpoint comparisons without inferring a filter from a field name', () => {
    for (const text of ['temp_QC=01', 'QC ≠ 01', 'QC=01 或 G', '仅接受质控通过记录', 'keep only QC = 01 or G', 'clear quality filter']) {
      expect(requestsQuality(text), text).toBe(true)
    }
    for (const text of ['比较 temp_QC 和 temp_raw', 'QC', '只保留 10 行', 'What is a quality flag?']) {
      expect(requestsQuality(text), text).toBe(false)
    }
    for (const text of ['起止时刻差值', '2023-05-01T00:00Z 到', 'change in x from 2023-05-01 to 2023-05-02']) {
      expect(requestsTimeChange(text), text).toBe(true)
    }
    expect(requestsTimeChange('截至 2023-05-01T00:00Z')).toBe(false)
  })

  it.each([false, true])('binds point arithmetic to one local source without reusing a trial or an ambiguous selection (%s)', enabled => {
    const path = 'D:\\private\\readings.tsv'
    const text = 'Calculate the magnitude of dx and dy at 2023-05-01T00:00Z'
    const current = { workDir: cwd, enabled, reuse: false, attachments: [], pendingTable: [path] }
    const expectTable = { type: 'local', samples: [path], localOnly: true, question: text, innovate: enabled }
    expect(route(path + '\n' + text, enabled)).toMatchObject(expectTable)
    expect(route(text, enabled, [{ path }])).toMatchObject(expectTable)
    expect(planResearch({ ...current, text })).toMatchObject({ ...expectTable, tableFollowUp: true })
    expect(route('数据目录：D:\\private\n' + text, enabled)).toMatchObject({
      type: 'local', question: text, folderScope: 'data', localOnly: true,
    })
    expect(requestsFolderRows(text)).toBe(true)
    expect(requestsFolderRows('只看表头，' + text)).toBe(false)
    const threshold = '按 50 mm 比较，截至 2021-07-20T12:00Z'
    expect(requestsFolderRows(threshold)).toBe(false)
    expect(requestsTrial(threshold)).toBe(true)
    expect(route(threshold, enabled, [{ path }])).toMatchObject({
      type: 'local', samples: [path], question: threshold,
    })
    const other = 'D:\\private\\second.csv'
    for (const candidate of [
      planResearch({ ...current, text, pendingTable: [path, other] }),
      planResearch({ ...current, text, pendingTable: undefined, pendingTrial: { samples: [path], question: '按 50 mm 比较' } }),
      route(text, enabled, [{ path }, { path: other }]),
      route(text, enabled, [{ path }, { path: 'D:\\other.pdf' }]),
      route(text, enabled, [{ name: 'source.csv', data: 'private' }]),
      planResearch({ ...current, text: '不要读取文件，' + text }),
    ]) expect(candidate).toMatchObject({ type: 'error' })
    expect(planResearch({ ...current, text: 'What is a ratio?' })?.type).not.toBe('local')
  })
  it('keeps explicit and incomplete quality or time selections tied to a local table', () => {
    const path = 'D:\\weather\\hourly.tsv'
    const attached = [{ path, name: 'hourly.tsv', data: 'private-payload' }]
    for (const enabled of [false, true]) {
      const follow = (text: string) => planResearch({
        text, workDir: cwd, enabled, reuse: false, attachments: [], pendingTable: [path],
      })
      for (const question of [
        '只保留 QC 为 01', 'QC=01', '只保留 flag 为 good，比较 obs 和 sim', '清除质量筛选',
        '只看质控合格记录', '质控码为', 'QC=', '比較 obs 和 sim，只納入品質合格的紀錄',
        'QC ≠ 01', 'temp_QC="01"', 'temp_QC=01 或 G', '只保留 QC 为 01、G',
        '比较 obs 和 sim\nQC="01"', 'keep only rows with Flag = Good', 'reset quality filter',
        '品質フラグが A のみ', '품질 플래그가 A인 행만',
        '比较 speed 从 2023-05-01T00:00Z 到 2023-05-02T00:00Z 的变化',
        '从 2023-05-01T00:00Z 到', 'change in speed from 2023-05-01 to 2023-05-02',
        '2023-05-01T00:00+08:00 → 2023-05-02T00:00+08:00',
      ]) {
        const expected = { type: 'local', localOnly: true, samples: [path], question, innovate: enabled }
        expect(follow(question), question).toMatchObject({ ...expected, tableFollowUp: true })
        expect(route(question, enabled, attached), question).toMatchObject(expected)
        expect(route(path + '\n' + question, enabled), question).toMatchObject(expected)
      }
      for (const text of ['不要读取，QC=01', 'QC=01，禁止分析', '只看列名，QC=01', 'QC=' + 'a'.repeat(1024)]) {
        expect(follow(text), text).toMatchObject({ type: 'error' })
      }
      expect(route('QC="01"', enabled, [{ name: 'hourly.csv', data: 'private-payload' }])).toMatchObject({ type: 'error' })
      expect(follow('QC=01\nD:\\new.csv')).toMatchObject({ samples: ['D:\\new.csv'], localOnly: true })
      for (const text of ['解释质量控制的原理', 'What does a quality flag mean?', '介绍气候变化', 'How did Git change in 2023?']) {
        expect(follow(text), text).toEqual(enabled ? { type: 'agent' } : undefined)
      }
    }
  })

  it('does not attach a previous threshold or table to a new condition or an independent command', () => {
    const samples = ['D:\\table.tsv']
    const follow = (text: string) => planResearch({
      text, workDir: cwd, enabled: false, reuse: false, attachments: [], pendingTrial: { samples, question: '按 20 mm 比较' },
    })
    const question = '从 2023-05-01T00:00Z 到 2023-05-02T00:00Z 的变化'
    expect(follow(question)).toMatchObject({ type: 'local', localOnly: true, samples, question })
    for (const text of ['git add flags.csv', 'git commit -m "QC=01"', 'python process.py --qc=01', '写一个脚本筛选 QC=01']) {
      expect(follow(text), text).toBeUndefined()
    }
    expect(route('QC="01"', false)).toBeUndefined()
  })

  it('accepts a missing threshold or end time without asking for the same files again', () => {
    const samples = ['D:\\obs.csv']
    const correct = (text: string, question = '本机复算') => planResearch({
      text, workDir: cwd, enabled: false, reuse: false, attachments: [], pendingTrial: { samples, question },
    })
    expect(correct('按 250 mm 比较')).toMatchObject({
      type: 'local', localOnly: true, innovate: false, samples, question: '按 250 mm 比较',
    })
    expect(correct('截至 2021-07-20T12:00Z', '按 250 mm 比较')).toMatchObject({
      samples, question: '按 250 mm 比较\n截至 2021-07-20T12:00Z',
    })
    expect(correct('本机复算 按 80 mm 比较\nD:\\new.csv')).toMatchObject({ samples: ['D:\\new.csv'] })
    expect(correct('D:\\paper.pdf')).toMatchObject({ papers: [{ path: 'D:\\paper.pdf' }], samples: [] })
    expect(correct('介绍一下云图')).toBeUndefined()
  })
  it('distinguishes the two explicit local trial protocols from descriptive comparisons', () => {
    for (const question of [
      '本机复算', '复算 obs sim', '本机复算，比较 obs 和 sim 的 MAE 是否低于 1mm',
      '只分析雨量低于 1 毫米的行', 'Compare RMSE to a threshold of 1 mm',
      'Compare sim against obs; MAE >= 1 mm', '对比这两列的偏差是否达到 1 mm',
    ]) {
      expect(requestsTrial(question), question).toBe(false)
      expect(route('D:\\data.csv\n' + question, false)).toMatchObject({ type: 'local', localOnly: true })
    }
    for (const question of [
      '按 250 mm 比较', '本机复算：24 小时累计降水量 ≥ 17.25 mm', '是否达到 25 毫米？',
      '30 mm 作为门槛', 'threshold 3 mm', '6-hour rainfall >= 3 mm',
      'MAE 降低量 ≥ 1 mm；2 对，每 6 小时；截至 2024-07-02T08:00+08:00',
      'Local trial: MAE reduction >= 1 K; 2 pairs every 6 h; end 2024-07-02T08:00+08:00',
    ]) expect(requestsTrial(question), question).toBe(true)
  })
  it('uses pasted excerpts verbatim without promoting a question to evidence', () => {
    expect(route('[Article 1]\nA finding.\n\n[Article 2]\nA contrary finding.\n\n[研究问题]\n差异在哪里？')).toMatchObject({
      type: 'local', materials: [{ title: 'Article 1', text: 'A finding.' }, { title: 'Article 2', text: 'A contrary finding.' }],
      question: '差异在哪里？',
    })
    const path = 'D:\\user\\paper.pdf'
    const evidence = '[Article 1]\nA finding.\n\n[研究问题]\n对比降水'
    expect(route(evidence + '\n' + path)).toMatchObject({
      type: 'local', papers: [{ path }], materials: [{ title: 'Article 1', text: 'A finding.' }], question: '对比降水',
    })
    expect(route(evidence, true, [{ path }])).toMatchObject({
      type: 'local', papers: [{ path }], materials: [{ title: 'Article 1', text: 'A finding.' }], question: '对比降水',
    })
    expect(route(path + '\n\n' + evidence)).toMatchObject({
      type: 'local', papers: [{ path }], materials: [{ title: 'Article 1', text: 'A finding.' }], question: '对比降水',
    })
    expect(route('[Article 1]\nRead ' + path + '\n\n[研究问题]\n对比降水')).toMatchObject({ type: 'error' })
    expect(route('[Article 1]\nA finding.\n\nRead ' + path + '\n\n[研究问题]\n对比降水')).toMatchObject({ type: 'error' })
    expect(route('[Article 1]\nFirst.\n\nSecond.\n\n[研究问题]\n对比降水')).toMatchObject({
      type: 'local', materials: [{ title: 'Article 1', text: 'First.\n\nSecond.' }],
    })
  })
})
