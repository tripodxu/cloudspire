'use strict'

// Solid NSIS archives skip electron-builder's differential packaging step.
// Generate its normal blockmap and updateInfo before latest.yml is written,
// including for a second --prepackaged pass over the same installer path.
module.exports = async function artifactBuildCompleted(event) {
  const { file, target, packager, safeArtifactName } = event
  if (target?.name !== 'nsis' || !/\.exe$/i.test(file) || event.updateInfo != null) return
  const { createBlockmap } = require('app-builder-lib/out/targets/differentialUpdateInfoBuilder')
  event.updateInfo = await createBlockmap(file, target, packager, safeArtifactName)
}
