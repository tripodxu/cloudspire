// Keep discovery small. The server can list this skill without loading the
// workflow, helper scripts or any local user settings.
export const extremeWeatherDiagnosis = {
  name: 'extreme-weather-diagnosis',
  description: '对台风、极端降水和其他天气过程做可复现诊断、来源核验、观测检查与报告审计。支持同一时刻的 NetCDF 格点评分、预报可比性检查和站点作业复验，不自动训练或运行预报模型。',
  argumentHint: '[研究问题或资料位置]',
} as const
