import { parseFrontmatter } from '../../utils/frontmatterParser.js'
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
import comparison from './extreme-weather-diagnosis/references/07_grid_verification.md' with { type: 'text' }
import compute from '../../../scripts/research/research_compute.py' with { type: 'text' }
import grid from '../../../scripts/research/research_grid.py' with { type: 'text' }
import slurm from '../../../scripts/research/research_slurm.py' with { type: 'text' }

export const content = parseFrontmatter(instructions).content.trim()
export const files = {
  'SKILL.md': instructions,
  'README.md': guide,
  'references/01_research_protocol.md': protocol,
  'references/02_experiment_tasks.md': experiments,
  'references/03_diagnostics_cookbook.md': diagnostics,
  'references/04_data_traps.md': traps,
  'references/05_report_blueprint.md': blueprint,
  'references/06_writing_and_evidence.md': writing,
  'references/07_grid_verification.md': comparison,
  'scripts/research_compute.py': compute,
  'scripts/research_grid.py': grid,
  'scripts/research_slurm.py': slurm,
  'scripts/wx_common.py': common,
  'scripts/selfcheck_wx_common.py': selfcheck,
  'scripts/data_quicklook.py': quicklook,
  'scripts/audit_notes.py': audit,
  'scripts/check_report.py': report,
}
