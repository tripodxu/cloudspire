import { registerBundledSkill } from '../bundledSkills.js'
import { extremeWeatherDiagnosis } from './extremeWeatherInfo.js'

// Keep discovery cheap. Bun embeds the full kit, but only parses the
// instructions and loads its reference strings on first invocation.
function weatherKit() {
  return require('./extremeWeatherFiles.js') as typeof import('./extremeWeatherFiles.js')
}

export function registerExtremeWeatherDiagnosisSkill(): void {
  registerBundledSkill({
    ...extremeWeatherDiagnosis,
    files: () => weatherKit().files,
    async getPromptForCommand(args) {
      const parts = [
        '按当前问题与授权范围选取所需阶段。仅从用户问题、源文件元数据和本次获准记录提取研究参数。' +
        '无法确定的参数标为未知，保留冲突和出处。无权限、未挂载或未检索到的资料标为无法核验。' +
        '只在指定工作区写成果，保留技能原件。脚本和参考资料相对于技能目录。若目录不可用，说明限制。' +
        '没有实际运行记录不得声称已执行、通过自检、复算或编译。',
        weatherKit().content,
      ]
      if (args.trim()) parts.push('## 用户请求\n\n' + args)
      return [{ type: 'text', text: parts.join('\n\n') }]
    },
  })
}
