import { expect, test } from 'bun:test'
import { hasResearchLiteral, researchConceptAliases, researchConcepts, researchSubjects, researchTopics, withoutMeasurementSlash, withoutResearchSourceScope } from './researchTopics.js'

test('keeps specific target phenomena separate from methods and generic forecast words', () => {
  expect(researchSubjects('用卫星资料核对强降水和气温的天气预报')).toEqual(['extreme precipitation', 'temperature'])
  expect(researchSubjects('ERA5 wind speed and sea ice')).toEqual(['sea ice', 'wind speed'])
  expect(researchSubjects('forecast verification at weather stations')).toEqual([])
  expect(researchSubjects('极端降水和一般降雨')).toEqual(['extreme precipitation', 'precipitation'])
  expect(researchSubjects('核验雷达反射率')).toEqual(['radar reflectivity'])
})

test('local concept matching expands only known subjects and keeps the original label first', () => {
  expect(researchConcepts('卫星降水')).toEqual(['precipitation', 'satellite'])
  expect(researchConceptAliases('precipitation').slice(0, 3)).toEqual(['precipitation', '降水', 'rainfall'])
  expect(researchConceptAliases('private-station-712')).toEqual([])
  expect(researchConcepts('SST estimates')).toEqual(['sea surface temperature'])
})

test('private-network and local execution instructions withhold both public search terms', () => {
  for (const question of [
    'Exclusively local. Compare precipitation forecasts.', 'Run exclusively on-device. Assess rainfall.',
    'Intranet only. Assess precipitation.', '仅限内网，比较降水预报。', '只允许在内网分析气温。',
    '严禁上传资料，核对气温。', '站点资料不出本机，核对气温。', '不要用外部模型，评估气温。',
    'No cloud calls. Assess rainfall.', 'Keep data local. Compare rainfall.', '请勿将数据传出，评估气温。',
    '不得离开内网。研究气温。', '请勿访问公网，核对风速。', '保持离线，研究降水。',
    '请离线完成降水分析。', '嚴格限於本機，檢查降水。', '僅限內網，查找降水論文。',
  ]) expect(researchTopics(question), question).toEqual({ status: 'restricted' })
  for (const question of [
    'Precipitation is not exclusively local to this basin.', '内网站点的降水预报有什么特点？',
    'No cloud cover. Assess rainfall.', '不局限于内网的气温预报研究。', '如何开展气温预报的离线评估？',
  ]) expect(researchTopics(question).status, question).toBe('ready')
})

test('standard weather terms compose across systems, circulation, ocean coupling, storms and diagnostics', () => {
  for (const [question, a, b] of [
    ['梅雨期的长短与副热带高压位置有何关系？', 'meiyu', 'subtropical high'],
    ['冷锋过境前的温带气旋如何演变？', 'cold front', 'extratropical cyclone'],
    ['罗斯贝波破碎是否有利于阻塞高压维持？', 'rossby wave', 'atmospheric blocking'],
    ['急流异常与北大西洋涛动的联系稳定吗？', 'jet stream', 'north atlantic oscillation'],
    ['MJO 在海气相互作用中如何传播？', 'madden julian oscillation', 'air sea interaction'],
    ['太平洋年代际振荡与海温异常的时间尺度', 'pacific decadal oscillation', 'sea surface temperature'],
    ['冷池会改变飑线的传播速度吗？', 'cold pool', 'squall line'],
    ['中尺度对流系统的组织与风切变有什么关系？', 'mesoscale convective system', 'wind shear'],
    ['怎样比较超级单体环境中的 CAPE？', 'supercell', 'convective available potential energy'],
    ['比较位涡异常与位势高度的变化', 'potential vorticity', 'geopotential height'],
    ['垂直速度与水汽通量辐合是否同步？', 'vertical velocity', 'moisture convergence'],
    ['雨强与雷达反射率的关系如何检验？', 'rainfall intensity', 'radar reflectivity'],
  ] as const) {
    const topic = researchTopics(question)
    expect(topic.status, question).toBe('ready')
    if (topic.status !== 'ready') throw Error(question)
    expect(researchConcepts(topic.paper!), question).toEqual(expect.arrayContaining([a, b]))
    expect(researchConcepts(topic.repository!), question).toEqual(expect.arrayContaining([a, b]))
    expect(topic.paper!.length, question).toBeLessThanOrEqual(128)
  }
})

test('a compound blocks only its own constituents, including when a simpler term comes later', () => {
  for (const [compound, independent, first, second] of [
    ['海表温度', '气温', 'sea surface temperature', 'temperature'],
    ['水汽输送', '水汽', 'moisture transport', 'water vapor'],
    ['低空急流', '高空急流', 'low level jet', 'jet stream'],
    ['位势涡度', '涡度', 'potential vorticity', 'vorticity'],
    ['中尺度对流系统', '对流', 'mesoscale convective system', 'convection'],
  ] as const) {
    expect(researchConcepts(compound + '与' + compound)).toEqual([first])
    expect(researchConcepts(compound + '与' + independent)).toEqual(expect.arrayContaining([first, second]))
    expect(researchConcepts(compound + '与' + independent)).toEqual(researchConcepts(independent + '与' + compound))
  }
  expect(researchConcepts('Madden–Julian Oscillation')).toEqual(['madden julian oscillation'])
  expect(researchConcepts('Mei-yu front and WPSH')).toEqual(['meiyu', 'subtropical high'])
  expect(researchConcepts('雷达反射率')).toEqual(['radar reflectivity'])
})

test('ambiguous short names and generic questions cannot trigger public searches alone', () => {
  for (const question of [
    'What goes into a version number?', 'a cape in winter', 'CAPE TOWN', 'Check the PHP PDO connection',
    'Read the MCS file', 'Help me with feedback', '机器学习方法有哪些？', '怎样评估不确定性？',
    '研究 QX_PRIVATE 于 2011 年的局地差异', '如何衡量 500 hPa 异常？', '按站号 WX_MJO_X 检查结果',
  ]) expect(researchTopics(question).status, question).toBe('unscoped')
  expect(researchTopics('How does GOES observe squall lines?')).toMatchObject({ status: 'ready', paper: 'squall line goes' })
  expect(researchTopics('What goes into a radar calibration?')).toMatchObject({ status: 'ready', paper: 'radar' })
  expect(researchTopics('MCS initiation and CAPE')).toMatchObject({
    status: 'ready', repository: 'MCS CAPE', paper: 'mesoscale convective system convective available potential energy',
  })
  expect(researchTopics('How does the MJO affect air–sea coupling?')).toMatchObject({ repository: 'air sea interaction MJO' })
  expect(researchTopics('研究中尺度对流系统')).toMatchObject({ repository: 'mesoscale convective system' })
})

test('new concepts never broaden a grant or forward a location, case identifier or measurement', () => {
  const scoped = researchTopics('仅找论文，WX_Z99 在 31.2°N 120.3°E 的 500 hPa 位势高度和副高的关系？')
  expect(scoped).toMatchObject({ status: 'ready', repository: undefined })
  expect(JSON.stringify(scoped)).not.toMatch(/WX|Z99|\d|°|hPa|副高|关系/i)
  for (const question of ['本机离线研究海气相互作用，不联网', 'C:\\field\\MJO 研究副高变化',
    '冷池与飑线，联系 weather@example.org', 'MCS 与风切变，API_KEY=example']) {
    expect(researchTopics(question).status, question).toBe('restricted')
  }
})

test('extracts transferable public concepts without sending a station, site, calendar, number or free-form question', () => {
  const climate = researchTopics('在内部站点 EAST932 于1992年更换设备后，干旱与土壤湿度的关系还稳定吗？')
  expect(climate).toMatchObject({ status: 'ready', paper: 'soil moisture drought' })
  expect(JSON.stringify(climate)).not.toMatch(/EAST|932|1992|内部|设备/u)
  const topic = researchTopics('What limits gridded radar precipitation nowcasting accuracy for QX_Private?')
  expect(topic.status).toBe('ready')
  if (topic.status !== 'ready') throw new Error('topic')
  expect(topic.paper).toMatch(/precipitation/)
  expect(topic.paper).toMatch(/nowcasting/)
  expect(topic.repository).toMatch(/nowcasting/)
  expect(topic.repository).not.toMatch(/accuracy|private|QX/i)
  expect(researchTopics('区域霾和水平能见度之间是否有偏差？').status).toBe('ready')
  expect(researchTopics('在沿海城市中海陆风会增强热岛效应吗？').status).toBe('ready')
})

test('an explicit measured rate leaves the public topic intact, without exporting its value', () => {
  expect(researchTopics('如何检验短时强降水预报的漏报率？')).toMatchObject({ status: 'ready', paper: 'extreme precipitation' })
  const topic = researchTopics('如何检验短时强降水预报对雨强超过阈值事件的漏报率？')
  expect(topic).toMatchObject({ status: 'ready', paper: 'extreme precipitation rainfall intensity' })
  for (const rate of ['20 mm/h', '20mm/h', '20 毫米/小时', '２５．５毫米／小时', '2.4 mm/hr']) {
    expect(researchTopics('如何检验短时强降水预报对雨强超过' + rate + '事件的漏报率？'), rate).toEqual(topic)
  }
  expect(researchTopics('风速超过 5 m/s、降水超过 20 mm/h 时的变化？')).toEqual(researchTopics('风速与降水的变化？'))
  expect(researchTopics('Only papers on wind speed above 5 m/s.')).toMatchObject({
    status: 'ready', paper: 'wind speed', repository: undefined,
  })
})

test('a measured rate never overrides restrictions or turns a possible path into public search terms', () => {
  for (const input of [
    'Do not send this externally. Check wind speed', 'No model calls, check 20 mm/h rainfall',
    '请不要外发，核对降水记录', '禁止外发风速观测', '别上传，核对降水量',
    '仅本机研究 20 mm/h 降水', '风速 5 m/s，不联网', '风速 5 m/s，资料在 /mnt/reports',
    '降水强度 20 mm/h，见 https://example.org/rain', '降水 ./20mm/h', '风速 C:\\data\\5 m/s',
    '降水 \\\\server\\share\\20mm/h', '降水 20mm/h.pdf', '降水 archive-20mm/h',
    '降水“20 毫米/小时”', '降水 "run 20 mm/h data"', '风速 5 m/s，另看 abc/def',
    '降水 mm/h', '降水 20 mm/hz', '降水 20 kg/(m²·s)', '降水 20mm/h/subfolder',
    '降水 ./资料20毫米/小时', '降水 20 毫米/小时，API_KEY=example', '降水目录：20毫米/小时',
    '降水 C:20mm/h', '降水 20mm/h 这个文件夹', 'wind path: 5 m/s', '资料在 20毫米/小时，请分析降水',
  ]) expect(researchTopics(input).status, input).toBe('restricted')
})

test('the path detector projection preserves offsets and leaves ambiguous measurement paths untouched', () => {
  const question = '🌧️ 降水超过20毫米/小时，风速超过5 m/s 时？'
  const projection = withoutMeasurementSlash(question)
  expect(projection).toBe('🌧️ 降水超过20毫米 小时，风速超过5 m s 时？')
  expect(projection.length).toBe(question.length)
  expect(withoutMeasurementSlash('20 mm/h 的降水是否随台风路径变化？')).toBe('20 mm h 的降水是否随台风路径变化？')
  for (const input of ['降水 20 mm/h，见 ./case', '风速 5 m/s，见 C:\\data', '降水 https://example.org/20mm/h',
    '降水“20 毫米/小时”', '文件 "name 5 m/s data"', '降水 20mm/h.log', '研究 abc/def', '降水 20 kg/(m²·s)']) {
    expect(withoutMeasurementSlash(input), input).toBe(input)
  }
})

test('limits discovery to the requested sources and uses narrower questions for follow-up', () => {
  expect(researchTopics('只找论文，积雪融化的影响有几种解释？')).toMatchObject({ status: 'ready', repository: undefined })
  expect(researchTopics('仅找开源仓库，研究高温和人群暴露')).toMatchObject({ status: 'ready', paper: undefined })
  expect(researchTopics('请用中文总结研究局限，别查新资料').status).toBe('restricted')
  expect(researchTopics('请排版这段文字').status).toBe('unscoped')
  expect(researchTopics('Use only the provided files to study radiation bias').status).toBe('restricted')
  expect(researchTopics('评估强对流预报，公开检索词：mesoscale convective system').status).toBe('ready')
})

test('source selection is not a literal term or an unintended negation in the local catalog', () => {
  expect(hasResearchLiteral('查找“台风”')).toBe(true)
  expect(hasResearchLiteral("don't use GitHub")).toBe(false)
  expect(withoutResearchSourceScope('Use only papers on wind, do not use GitHub')).not.toMatch(/papers|github|not/i)
  expect(withoutResearchSourceScope('不查 GitHub，检索“no papers”与“强降雨”')).toContain('“no papers”与“强降雨”')
  expect(researchTopics('不查 GitHub，检索“no papers”与“强降雨”')).toMatchObject({ status: 'ready', repository: undefined })
})

test('respects source choices even without the word only and never reopens a forbidden channel', () => {
  for (const text of ['只用论文，分析季风', '仅检索公开文献，季风', '研究季风，不查 GitHub', 'Study the monsoon, skip code search']) {
    expect(researchTopics(text), text).toMatchObject({ status: 'ready', paper: 'monsoon', repository: undefined })
  }
  for (const text of ['研究土壤湿度，仅搜索 GitHub 仓库', '研究土壤湿度，不找文献', 'Study soil moisture, no papers']) {
    expect(researchTopics(text), text).toMatchObject({ status: 'ready', repository: 'soil moisture', paper: undefined })
  }
  for (const text of ['研究海温，仅用本机', '仅限本地研究干旱', '研究降水，不找文献，不查 GitHub',
    'Do not use the internet to study storms', 'Use only local observations to study fog', '降水分析，数据不要出域']) {
    expect(researchTopics(text).status, text).toBe('restricted')
  }
})

test('composes research variables and methods without narrowing a second pass to an unrelated generality', () => {
  expect(researchTopics('干旱条件下森林蒸散如何影响增温反馈？')).toMatchObject({
    status: 'ready', paper: expect.stringContaining('warming'), followUp: expect.stringContaining('drought'),
  })
  expect(researchTopics('研究低空急流和早霜的关系，如何估计不确定性？')).toMatchObject({
    status: 'ready', paper: expect.stringContaining('frost'), followUp: expect.stringContaining('uncertainty'),
  })
  const disambiguated = researchTopics('研究云反馈与降水的关系')
  expect(disambiguated).toMatchObject({ status: 'ready', paper: 'cloud feedback precipitation' })
})

test('never searches online from a private source, code block, self-quoted guidance or explicit restriction', () => {
  for (const input of [
    '只查这个目录，分析卫星数据', '仅本机分析雷达', '降水再分析，不联网',
    '不要对外发送任何内容，评估地表气温', '无需外部检索，用已有数据复核风速',
    'How do we assess rainfall with no internet?', 'Use only these files to study drought',
    'Local only. Analyze precipitation.', 'Do not search the web for radar data',
    'C:\\Case\\wind.csv 研究低空风速', 'Visit https://example.org to check precipitation',
    '请研究温度\n[PRIVATE]\nstation identifier', 'Study humidity using /mnt/inputs',
    'Rainfall, user@example.net', 'API_KEY=abcdef temperature',
    '<research-brainstorm-request>wind speed</research-brainstorm-request>',
  ]) expect(researchTopics(input).status, input).toBe('restricted')
})
