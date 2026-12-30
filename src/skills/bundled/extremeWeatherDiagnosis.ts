import { parseFrontmatter } from '../../utils/frontmatterParser.js'
import { registerBundledSkill } from '../bundledSkills.js'
import { extremeWeatherDiagnosis } from './extremeWeatherInfo.js'
import instructions from './extreme-weather-diagnosis/SKILL.md' with { type: 'text' }
import guide from './extreme-weather-diagnosis/README.md' with { type: 'text' }
import protocol from './extreme-weather-diagnosis/references/01_research_protocol.md' with { type: 'text' }
import experiments from './extreme-weather-diagnosis/references/02_experiment_tasks.md' with { type: 'text' }
import diagnostics from './extreme-weather-diagnosis/references/03_diagnostics_cookbook.md' with { type: 'text' }
import traps from './extreme-weather-diagnosis/references/04_data_traps.md' with { type: 'text' }
import blueprint from './extreme-weather-diagnosis/references/05_report_blueprint.md' with { type: 'text' }
import writing from './extreme-weather-diagnosis/references/06_writing_and_evidence.md' with { type: 'text' }
import common from './extreme-weather-diagnosis/scripts/wx_common.py' with { type: 'text' }
import selfcheck from './extreme-weather-diagnosis/scripts/selfcheck_wx_common.py' with { type: 'text' }
import quicklook from './extreme-weather-diagnosis/scripts/data_quicklook.py' with { type: 'text' }
import audit from './extreme-weather-diagnosis/scripts/audit_notes.py' with { type: 'text' }
import report from './extreme-weather-diagnosis/scripts/check_report.py' with { type: 'text' }

export function registerExtremeWeatherDiagnosisSkill(): void {
  const { content } = parseFrontmatter(instructions)
  registerBundledSkill({
    ...extremeWeatherDiagnosis,
    files: {
      'SKILL.md': instructions,
      'README.md': guide,
      'references/01_research_protocol.md': protocol,
      'references/02_experiment_tasks.md': experiments,
      'references/03_diagnostics_cookbook.md': diagnostics,
      'references/04_data_traps.md': traps,
      'references/05_report_blueprint.md': blueprint,
      'references/06_writing_and_evidence.md': writing,
      'scripts/wx_common.py': common,
      'scripts/selfcheck_wx_common.py': selfcheck,
      'scripts/data_quicklook.py': quicklook,
      'scripts/audit_notes.py': audit,
      'scripts/check_report.py': report,
    },
    async getPromptForCommand(args) {
      const parts = [
        '按用户问题与授权范围选取所需阶段。把示例、模板中的数值、时段、区域、路径与资料假设视为待替换的参数。' +
        '先核对实际可用的数据和定义。无权限、未挂载或未检索到的资料标为无法核验。' +
        '只在指定工作区写成果，保留技能原件。脚本和参考资料相对于技能目录。若目录不可用，说明限制。' +
        '没有实际运行记录不得声称已执行、通过自检、复算或编译。',
        content.trim(),
      ]
      if (args.trim()) parts.push('## 用户请求\n\n' + args)
      return [{ type: 'text', text: parts.join('\n\n') }]
    },
  })
}
