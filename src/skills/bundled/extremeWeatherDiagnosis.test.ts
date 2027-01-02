import { expect, test } from 'bun:test'
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { parseFrontmatter } from '../../utils/frontmatterParser.js'
import { clearBundledSkills } from '../bundledSkills.js'
import { getInitializedBundledSkills } from './index.js'
import { extremeWeatherDiagnosis } from './extremeWeatherInfo.js'

// Historical controls belong in tests, never in discovery, model prompts or the exported kit.
const oldCase = /Doksuri|杜苏芮|Khanun|卡努|23[·.]7|2305|2023|华北|京津冀|太行山|T_LANDFALL\s*=|\/data\/ERA5|slice\(43,\s*33\)/i

function checkNeutral(text: string, path: string) {
  expect(text.match(oldCase)?.[0], path).toBeUndefined()
}

test('the weather skill ships its complete kit and extracts it once, on first use', async () => {
  clearBundledSkills()
  const name = 'extreme-weather-diagnosis'
  const matches = getInitializedBundledSkills().filter(cmd => cmd.name === name)
  expect(matches).toHaveLength(1)
  const [skill] = matches
  if (skill?.type !== 'prompt' || !skill.skillRoot) throw Error('Expected a bundled skill with files')
  const root = skill.skillRoot
  expect(skill).toMatchObject({ source: 'bundled', userInvocable: true, disableModelInvocation: false })
  expect(existsSync(root)).toBe(false)
  try {
    checkNeutral(JSON.stringify(extremeWeatherDiagnosis), 'auto-discovery')
    const requests = [
      '分析 2011 年南半球热浪，核对气温和日界。',
      '复核 2019 年北半球气旋轨迹，时间以授权记录为准。',
      '只给了观测目录，时段缺失，先盘点资料。',
      '按我的记录复核 2023 年的站点数据。',
      '',
    ]
    const prompts = await Promise.all(requests.map(q => skill.getPromptForCommand(q, {} as never)))
    for (const [i, blocks] of prompts.entries()) {
      const first = blocks[0]
      if (first?.type !== 'text') throw Error('Missing skill instructions')
      const heading = 'Base directory for this skill: ' + root
      expect(first.text).toStartWith(heading)
      expect(first.text).toContain('scripts/selfcheck_wx_common.py')
      expect(first.text).toContain('references/07_grid_verification.md')
      const instructions = first.text.slice(heading.length).split('## 用户请求')[0]!
      checkNeutral(instructions, 'prompt')
      expect(instructions).toContain('未知')
      const query = requests[i]!
      if (query) expect(first.text).toEndWith('## 用户请求\n\n' + query)
      else expect(first.text).not.toContain('## 用户请求')
      for (const other of requests) {
        if (other && other !== query) expect(first.text).not.toContain(other)
      }
    }
    const source = join(import.meta.dir, name)
    const { frontmatter } = parseFrontmatter(readFileSync(join(root, 'SKILL.md'), 'utf8'))
    expect(frontmatter.description).toBe(skill.description)
    // This line is included in every ordinary tool-enabled CLI request.
    expect(Buffer.byteLength(skill.description)).toBeLessThanOrEqual(192)
    for (const topic of ['台风', '极端降水', '预报可比性', '同时刻', 'NetCDF', '站点作业', '不自动训练或运行预报模型']) {
      expect(skill.description).toContain(topic)
    }
    const files = readdirSync(source, { recursive: true, withFileTypes: true })
      .filter(item => item.isFile() && /\.(md|py)$/.test(item.name))
    expect(files.filter(file => file.name.endsWith('.py'))).toHaveLength(5)
    expect(files.filter(file => file.name.endsWith('.md'))).toHaveLength(9)
    for (const script of ['research_compute.py', 'research_grid.py', 'research_slurm.py']) {
      const extracted = readFileSync(join(root, 'scripts', script), 'utf8')
      expect(extracted).toBe(readFileSync(join(import.meta.dir, '../../../scripts/research', script), 'utf8'))
      checkNeutral(extracted, script)
    }
    for (const file of files) {
      const full = join(file.parentPath, file.name)
      const dest = join(root, full.slice(source.length + 1))
      const extracted = readFileSync(dest, 'utf8')
      expect(extracted).toBe(readFileSync(full, 'utf8'))
      checkNeutral(extracted, file.name)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
    clearBundledSkills()
  }
})
