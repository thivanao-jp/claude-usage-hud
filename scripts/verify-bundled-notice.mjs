// Confirms the repo-root NOTICE (third-party copyright, including stablyai/orca)
// is actually inside packed macOS and Windows outputs. electron-builder copies
// extraResources before afterPack, then zips the .app and embeds win-unpacked
// in the NSIS installer as an uncompressed 7z. Checking only package.json is
// not enough: v1.3.0 published archives that did not contain this file.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)

export const NOTICE_MARKER = 'stablyai/orca'
const SEVEN_ZIP_SIGNATURE = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])

export function isMacAppResourceNotice(entry) {
  const name = entry.replace(/\\/g, '/')
  return /^[^/]+\.app\/Contents\/Resources\/NOTICE$/.test(name)
}

export function isWinResourceNotice(entry) {
  const name = entry.replace(/\\/g, '/')
  return /(?:^|\/)resources\/NOTICE$/.test(name)
}

export function noticeBytesMatch(actual, expected) {
  return Buffer.isBuffer(actual)
    && Buffer.isBuffer(expected)
    && actual.equals(expected)
    && actual.includes(Buffer.from(NOTICE_MARKER))
}

export function locatePackedNotice(appOutDir, platform, productFilename) {
  const candidates = platform === 'darwin'
    ? [
      join(appOutDir, `${productFilename}.app`, 'Contents', 'Resources', 'NOTICE'),
      join(appOutDir, 'Electron.app', 'Contents', 'Resources', 'NOTICE'),
    ]
    : [join(appOutDir, 'resources', 'NOTICE')]
  return candidates.find(candidate => existsSync(candidate)) ?? null
}

function sevenZipPath() {
  const { path7za } = require('7zip-bin')
  return path7za
}

function run7za(args) {
  const result = spawnSync(sevenZipPath(), args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })
  return {
    status: result.status,
    error: result.error,
    stdout: result.stdout ?? Buffer.alloc(0),
    stderr: result.stderr ?? Buffer.alloc(0),
  }
}

export function listArchiveEntries(archivePath) {
  const result = run7za(['l', '-slt', archivePath])
  if (result.error) throw result.error
  const text = result.stdout.toString('utf8')
  const paths = []
  let seenArchive = false
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('Path = ')) continue
    const value = line.slice('Path = '.length)
    if (!seenArchive) {
      seenArchive = true
      continue
    }
    if (value) paths.push(value)
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`7za could not list ${archivePath} (exit ${result.status}): ${result.stderr.toString('utf8') || text}`)
  }
  return paths
}

function extractArchiveEntry(archivePath, entry) {
  const dest = mkdtempSync(join(tmpdir(), 'hud-notice-'))
  try {
    const normalized = entry.replace(/\\/g, '/')
    const result = run7za(['x', '-y', `-o${dest}`, archivePath, normalized])
    if (result.error) throw result.error
    const extracted = join(dest, ...normalized.split('/'))
    if (!existsSync(extracted)) {
      throw new Error(`7za did not extract ${normalized} from ${archivePath} (exit ${result.status}): ${result.stderr.toString('utf8')}`)
    }
    return readFileSync(extracted)
  } finally {
    rmSync(dest, { recursive: true, force: true })
  }
}

export function readArchiveNotice(archivePath, acceptEntry) {
  const entries = listArchiveEntries(archivePath)
  const entry = entries.find(acceptEntry)
  if (!entry) return null
  return { entry, bytes: extractArchiveEntry(archivePath, entry) }
}

export function find7zOffsets(buf) {
  const offsets = []
  let from = 0
  while (from < buf.length) {
    const index = buf.indexOf(SEVEN_ZIP_SIGNATURE, from)
    if (index < 0) break
    offsets.push(index)
    from = index + SEVEN_ZIP_SIGNATURE.length
  }
  return offsets
}

export function readNoticeFromInstaller(installerPath, expected) {
  const exe = readFileSync(installerPath)
  const offsets = find7zOffsets(exe)
  const scratch = mkdtempSync(join(tmpdir(), 'hud-notice-exe-'))
  let fallback = null
  try {
    for (const offset of offsets) {
      const archivePath = join(scratch, `payload-${offset}.7z`)
      writeFileSync(archivePath, exe.subarray(offset))
      try {
        const found = readArchiveNotice(archivePath, isWinResourceNotice)
        if (!found) continue
        if (!expected || noticeBytesMatch(found.bytes, expected)) return found
        fallback = found
      } catch {
        // A signature in the middle of another payload is not a 7z archive.
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  return fallback
}

let expectedNoticeCache = null

function repositoryNoticePath() {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'NOTICE')
}

export function readExpectedNotice(noticePath = repositoryNoticePath()) {
  if (expectedNoticeCache && expectedNoticeCache.path === noticePath) return expectedNoticeCache.bytes
  const bytes = readFileSync(noticePath)
  if (!noticeBytesMatch(bytes, bytes)) {
    throw new Error(`${noticePath} is missing the ${NOTICE_MARKER} copyright notice`)
  }
  expectedNoticeCache = { path: noticePath, bytes }
  return bytes
}

function assertBytes(actual, expected, label) {
  if (actual == null) {
    throw new Error(`${label} does not contain NOTICE (${NOTICE_MARKER})`)
  }
  if (!noticeBytesMatch(actual, expected)) {
    throw new Error(`${label} NOTICE does not match the repository NOTICE file`)
  }
}

export function assertPackedAppNotice({ appOutDir, platform, productFilename, expected }) {
  const path = locatePackedNotice(appOutDir, platform, productFilename)
  if (!path) {
    const where = platform === 'darwin'
      ? `${productFilename}.app/Contents/Resources/NOTICE (or Electron.app before rename)`
      : 'resources/NOTICE'
    throw new Error(`Packed ${platform} app at ${appOutDir} is missing ${where}. extraResources must copy the repository NOTICE file.`)
  }
  assertBytes(readFileSync(path), expected, path)
}

export function assertArtifactNotice(artifactPaths, expected) {
  const checked = []
  for (const artifact of artifactPaths) {
    if (artifact.endsWith('.zip')) {
      const found = readArchiveNotice(artifact, isMacAppResourceNotice)
      assertBytes(found?.bytes, expected, artifact)
      checked.push(artifact)
    } else if (artifact.endsWith('.exe')) {
      const found = readNoticeFromInstaller(artifact, expected)
      assertBytes(found?.bytes, expected, artifact)
      checked.push(artifact)
    }
  }
  return checked
}

function listDir(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
}

export function findTopLevelApps(distDir) {
  const apps = []
  for (const entry of listDir(distDir)) {
    const full = join(distDir, entry)
    let info
    try { info = statSync(full) } catch { continue }
    if (!info.isDirectory()) continue
    if (entry.endsWith('.app')) {
      apps.push(full)
      continue
    }
    for (const child of listDir(full)) {
      if (child.endsWith('.app')) apps.push(join(full, child))
    }
  }
  return apps
}

function directChildren(distDir, suffix) {
  return listDir(distDir)
    .filter(name => name.endsWith(suffix))
    .map(name => join(distDir, name))
    .filter(full => {
      try { return statSync(full).isFile() } catch { return false }
    })
}

export function assertPlatformDistributables(distDir, platform, expected) {
  if (platform === 'darwin') {
    const apps = findTopLevelApps(distDir)
    const zips = directChildren(distDir, '.zip')
    if (apps.length === 0 || zips.length === 0) {
      throw new Error(`macOS NOTICE check expected unpacked .app bundles and zip archives in ${distDir} (apps=${apps.length}, zips=${zips.length})`)
    }
    for (const app of apps) {
      assertPackedAppNotice({
        appOutDir: dirname(app),
        platform: 'darwin',
        productFilename: app.split(/[\\/]/).pop().replace(/\.app$/, ''),
        expected,
      })
    }
    for (const zip of zips) {
      const found = readArchiveNotice(zip, isMacAppResourceNotice)
      assertBytes(found?.bytes, expected, zip)
    }
    return
  }
  if (platform === 'win32') {
    assertPackedAppNotice({
      appOutDir: join(distDir, 'win-unpacked'),
      platform: 'win32',
      productFilename: '',
      expected,
    })
    const exes = directChildren(distDir, '.exe')
    if (exes.length === 0) {
      throw new Error(`Windows NOTICE check expected a Setup executable in ${distDir}`)
    }
    for (const exe of exes) {
      const found = readNoticeFromInstaller(exe, expected)
      assertBytes(found?.bytes, expected, exe)
    }
    return
  }
  if (platform === 'linux') {
    assertPackedAppNotice({
      appOutDir: join(distDir, 'linux-unpacked'),
      platform: 'linux',
      productFilename: '',
      expected,
    })
    return
  }
  throw new Error(`unsupported platform ${platform}`)
}

function parseArgs(argv) {
  const args = { dist: 'dist', platform: process.platform, notice: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--dist') args.dist = argv[++i]
    else if (arg === '--platform') args.platform = argv[++i]
    else if (arg === '--notice') args.notice = argv[++i]
    else throw new Error(`unknown argument ${arg}`)
  }
  if (!args.dist || !args.platform) throw new Error('--dist and --platform require values')
  return args
}

function isDirectRun() {
  const entry = process.argv[1]
  if (!entry) return false
  return import.meta.url === pathToFileURL(entry).href
}

if (isDirectRun()) {
  try {
    const args = parseArgs(process.argv.slice(2))
    const expected = args.notice ? readFileSync(args.notice) : readExpectedNotice()
    if (args.notice && !noticeBytesMatch(expected, expected)) {
      throw new Error(`${args.notice} is missing the ${NOTICE_MARKER} copyright notice`)
    }
    assertPlatformDistributables(args.dist, args.platform, expected)
    console.log(`NOTICE is present in the ${args.platform} distributables under ${args.dist}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
