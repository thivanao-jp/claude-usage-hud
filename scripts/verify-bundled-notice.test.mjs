import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, describe, expect, it } from 'vitest'
import {
  assertArtifactNotice,
  assertPackedAppNotice,
  assertPlatformDistributables,
  find7zOffsets,
  isMacAppResourceNotice,
  isWinResourceNotice,
  noticeBytesMatch,
  readExpectedNotice,
} from './verify-bundled-notice.mjs'

const require = createRequire(import.meta.url)
const { path7za } = require('7zip-bin')
const expected = readExpectedNotice()
const scratch = mkdtempSync(join(tmpdir(), 'hud-notice-test-'))

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
})

function archive(type, archivePath, cwd) {
  const result = spawnSync(path7za, ['a', '-t' + type, archivePath, '.'], { cwd, encoding: 'utf8' })
  expect(result.status, result.stderr || result.stdout).toBe(0)
}

describe('NOTICE archive paths', () => {
  it('accepts only the outer macOS app resource and the Windows resources file', () => {
    expect(isMacAppResourceNotice('Claude Usage HUD.app/Contents/Resources/NOTICE')).toBe(true)
    expect(isMacAppResourceNotice('Claude Usage HUD.app/Contents/Frameworks/Helper.app/Contents/Resources/NOTICE')).toBe(false)
    expect(isWinResourceNotice('resources/NOTICE')).toBe(true)
    expect(isWinResourceNotice('resources\\NOTICE')).toBe(true)
    expect(isWinResourceNotice('resources/NOTICE.txt')).toBe(false)
    expect(noticeBytesMatch(expected, expected)).toBe(true)
    expect(noticeBytesMatch(Buffer.from('nope'), expected)).toBe(false)
  })

  it('package.json copies NOTICE and the pack hooks call the checker', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(pkg.build.extraResources).toContainEqual({ from: 'NOTICE', to: 'NOTICE' })
    expect(pkg.build.afterPack).toBe('build/verify-notice.js')
    expect(pkg.build.afterAllArtifactBuild).toBe('build/verify-notice.js')
    const workflow = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')
    expect(workflow).toContain('node scripts/verify-bundled-notice.mjs --dist dist --platform darwin')
    expect(workflow).toContain('node scripts/verify-bundled-notice.mjs --dist dist --platform win32')
  })
})

describe('packed app and distributable checks', () => {
  it('accepts NOTICE in a macOS app, a Windows resources directory, a zip, and an embedded installer 7z', async () => {
    const dist = join(scratch, 'dist')
    const app = join(dist, 'mac-arm64', 'Claude Usage HUD.app', 'Contents', 'Resources')
    mkdirSync(app, { recursive: true })
    writeFileSync(join(app, 'NOTICE'), expected)

    const win = join(dist, 'win-unpacked', 'resources')
    mkdirSync(win, { recursive: true })
    writeFileSync(join(win, 'NOTICE'), expected)

    assertPackedAppNotice({
      appOutDir: join(dist, 'mac-arm64'),
      platform: 'darwin',
      productFilename: 'Claude Usage HUD',
      expected,
    })
    // afterPack runs before electron-builder renames Electron.app to the product name.
    const preRename = join(scratch, 'prenamed', 'Electron.app', 'Contents', 'Resources')
    mkdirSync(preRename, { recursive: true })
    writeFileSync(join(preRename, 'NOTICE'), expected)
    assertPackedAppNotice({
      appOutDir: join(scratch, 'prenamed'),
      platform: 'darwin',
      productFilename: 'Claude Usage HUD',
      expected,
    })
    assertPackedAppNotice({
      appOutDir: join(dist, 'win-unpacked'),
      platform: 'win32',
      productFilename: 'Claude Usage HUD',
      expected,
    })

    const zipRoot = join(scratch, 'zip-root', 'Claude Usage HUD.app', 'Contents', 'Resources')
    mkdirSync(zipRoot, { recursive: true })
    writeFileSync(join(zipRoot, 'NOTICE'), expected)
    const zipPath = join(dist, 'Claude Usage HUD-1.3.0-arm64-mac.zip')
    archive('zip', zipPath, join(scratch, 'zip-root'))

    const payloadRoot = join(scratch, 'payload', 'resources')
    mkdirSync(payloadRoot, { recursive: true })
    writeFileSync(join(payloadRoot, 'NOTICE'), expected)
    const payload = join(scratch, 'app.7z')
    archive('7z', payload, join(scratch, 'payload'))
    const exePath = join(dist, 'Claude Usage HUD Setup 1.3.0.exe')
    const payloadBytes = readFileSync(payload)
    writeFileSync(exePath, Buffer.concat([Buffer.from('MZ-fake-nsis-stub'), payloadBytes, Buffer.from('trailer')]))
    expect(find7zOffsets(readFileSync(exePath))).toEqual([Buffer.from('MZ-fake-nsis-stub').length])

    assertArtifactNotice([zipPath, exePath, join(dist, 'latest-mac.yml')], expected)
    assertPlatformDistributables(dist, 'darwin', expected)
    assertPlatformDistributables(dist, 'win32', expected)

    const hook = require('../build/verify-notice.js')
    await hook({
      appOutDir: join(dist, 'win-unpacked'),
      electronPlatformName: 'win32',
      packager: { appInfo: { productFilename: 'Claude Usage HUD' } },
    })
    await hook({ artifactPaths: [zipPath, exePath] })
  })

  it('fails when the packed file or the archive entry is missing or different', () => {
    const empty = join(scratch, 'empty-app')
    mkdirSync(empty, { recursive: true })
    expect(() => assertPackedAppNotice({
      appOutDir: empty,
      platform: 'linux',
      productFilename: 'Claude Usage HUD',
      expected,
    })).toThrow(/resources\/NOTICE/)

    const wrong = join(scratch, 'wrong', 'resources')
    mkdirSync(wrong, { recursive: true })
    writeFileSync(join(wrong, 'NOTICE'), Buffer.from('not the notice\n'))
    expect(() => assertPackedAppNotice({
      appOutDir: join(scratch, 'wrong'),
      platform: 'win32',
      productFilename: 'Claude Usage HUD',
      expected,
    })).toThrow(/does not match/)

    expect(() => assertPlatformDistributables(join(scratch, 'missing'), 'darwin', expected)).toThrow(/expected unpacked/)
    expect(() => assertArtifactNotice([join(scratch, 'nope.exe')], expected)).toThrow(/nope.exe/)
  })
})
