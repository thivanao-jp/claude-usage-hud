const path = require('path')

// afterPack runs after extraResources are copied and before zip / NSIS / publish.
// afterAllArtifactBuild then checks the archives that were actually produced.
// Returning no extra artifact paths: a returned string would be published.
module.exports = async function verifyNotice(context) {
  const { assertPackedAppNotice, assertArtifactNotice, readExpectedNotice } = await import('../scripts/verify-bundled-notice.mjs')
  const expected = readExpectedNotice(path.join(__dirname, '..', 'NOTICE'))

  if (context && context.appOutDir && context.electronPlatformName) {
    const productFilename = context.packager?.appInfo?.productFilename || 'Claude Usage HUD'
    assertPackedAppNotice({
      appOutDir: context.appOutDir,
      platform: context.electronPlatformName,
      productFilename,
      expected,
    })
    return
  }

  if (context && Array.isArray(context.artifactPaths)) {
    assertArtifactNotice(context.artifactPaths, expected)
  }
}
