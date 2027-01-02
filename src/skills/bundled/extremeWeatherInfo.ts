// Keep discovery small. The server can list this skill without loading the
// workflow, helper scripts or any local user settings.
export const extremeWeatherDiagnosis = {
  name: 'extreme-weather-diagnosis',
  description: '台风、极端降水等天气诊断与复现。核查观测来源、报告与预报可比性，为同时刻 NetCDF 格点评分，复验站点作业。不自动训练或运行预报模型。',
  argumentHint: '[研究问题或资料位置]',
} as const
