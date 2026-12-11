import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { promisify } from 'util'

// Non-interactive credential presence adapted from stablyai/orca (MIT). See NOTICE.
// Attribute reads and CredRead do not raise a keychain or browser prompt. A locked
// or unreadable store is fail-closed so `agy` is not started.

const execFileAsync = promisify(execFile)
const TOKEN_RELATIVE = ['.gemini', 'antigravity-cli', 'antigravity-oauth-token'] as const
const MAC_NOT_FOUND = 44

export type AgyCredentialPresence = 'present' | 'absent' | 'locked'
export type KeychainProbe = 'present' | 'absent' | 'locked' | 'unchecked'

export function agyTokenPath(home = homedir()): string {
  return join(home, ...TOKEN_RELATIVE)
}

export function interpretMacKeychain(result: { code: number | null; timedOut: boolean; stdout: string }): KeychainProbe {
  if (result.timedOut || result.code == null) return 'locked'
  if (result.code === MAC_NOT_FOUND) return 'absent'
  if (result.code === 0 && result.stdout.trim()) return 'present'
  return 'locked'
}

/**
 * macOS: a locked keychain wins even when the token file exists, because agy
 * consults Keychain service=gemini account=antigravity first and would prompt.
 * Windows: Credential Manager (`gemini/antigravity`) or the token file.
 * Other platforms: the token file only (secret-tool can prompt).
 */
export function combineAgyCredentialPresence(platform: NodeJS.Platform, keychain: KeychainProbe, tokenFile: boolean): AgyCredentialPresence {
  if (platform === 'darwin') {
    if (keychain === 'locked') return 'locked'
    if (keychain === 'present') return 'present'
    if (keychain === 'unchecked') return tokenFile ? 'present' : 'locked'
    return tokenFile ? 'present' : 'absent'
  }
  if (platform === 'win32') {
    if (keychain === 'present' || tokenFile) return 'present'
    if (keychain === 'absent') return 'absent'
    return 'locked'
  }
  return tokenFile ? 'present' : 'absent'
}

export async function detectAgyCredentials(options: {
  platform?: NodeJS.Platform
  homeDir?: string
  tokenFileExists?: (path: string) => boolean
  probeKeychain?: () => Promise<KeychainProbe>
} = {}): Promise<AgyCredentialPresence> {
  const platform = options.platform ?? process.platform
  const tokenPath = agyTokenPath(options.homeDir)
  const tokenFile = (options.tokenFileExists ?? existsSync)(tokenPath)
  const probe = options.probeKeychain ?? (() => defaultKeychainProbe(platform))
  const keychain = platform === 'darwin' || platform === 'win32' ? await probe() : 'unchecked'
  return combineAgyCredentialPresence(platform, keychain, tokenFile)
}

async function defaultKeychainProbe(platform: NodeJS.Platform): Promise<KeychainProbe> {
  if (platform === 'darwin') return macKeychainPresence()
  if (platform === 'win32') return windowsCredentialPresence()
  return 'unchecked'
}

async function macKeychainPresence(): Promise<KeychainProbe> {
  const found = await run(['/usr/bin/security', 'find-generic-password', '-s', 'gemini', '-a', 'antigravity'], 3000)
  const presence = interpretMacKeychain(found)
  if (presence !== 'present') return presence
  const keychain = /^keychain:\s+"([^"]+)"/m.exec(found.stdout)?.[1]
  const unlocked = await macKeychainUnlocked(keychain)
  return unlocked ? 'present' : 'locked'
}

const KEYCHAIN_LOCK_JXA = [
  'ObjC.import("Security");',
  'function run(argv) {',
  '  var status = Ref();',
  '  var err;',
  '  if (argv.length > 0 && argv[0]) {',
  '    var ref = Ref();',
  '    err = $.SecKeychainOpen(argv[0], ref);',
  '    if (err !== 0) return "error";',
  '    err = $.SecKeychainGetStatus(ref[0], status);',
  '  } else {',
  '    err = $.SecKeychainGetStatus(null, status);',
  '  }',
  '  if (err !== 0) return "error";',
  '  return (status[0] & 1) ? "unlocked" : "locked";',
  '}',
].join('\n')

async function macKeychainUnlocked(keychainPath?: string): Promise<boolean> {
  const safePath = keychainPath && !/[\r\n"]/.test(keychainPath) ? keychainPath : undefined
  const args = ['-l', 'JavaScript', '-e', KEYCHAIN_LOCK_JXA, ...(safePath ? ['--', safePath] : [])]
  const result = await run(['/usr/bin/osascript', ...args], 3000)
  return !result.timedOut && result.code === 0 && result.stdout.trim() === 'unlocked'
}

const WINDOWS_CRED_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class AgyCredCheck {
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredRead(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr credential);
}
"@
$ptr = [IntPtr]::Zero
if ([AgyCredCheck]::CredRead('gemini/antigravity', 1, 0, [ref]$ptr)) {
  if ($ptr -ne [IntPtr]::Zero) { [AgyCredCheck]::CredFree($ptr) }
  Write-Output 'present'
  exit 0
}
Write-Output 'absent'
exit 0
`

async function windowsCredentialPresence(): Promise<KeychainProbe> {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const result = await run([powershell, '-NoProfile', '-NonInteractive', '-Command', WINDOWS_CRED_SCRIPT], 8000)
  if (result.timedOut || result.code == null || result.code !== 0) return 'unchecked'
  if (result.stdout.includes('present')) return 'present'
  if (result.stdout.includes('absent')) return 'absent'
  return 'unchecked'
}

async function run(command: string[], timeout: number): Promise<{ code: number | null; timedOut: boolean; stdout: string }> {
  const [file, ...args] = command
  if (!file) return { code: null, timedOut: false, stdout: '' }
  try {
    const { stdout } = await execFileAsync(file, args, { timeout, windowsHide: true, maxBuffer: 64 * 1024 })
    return { code: 0, timedOut: false, stdout: String(stdout) }
  } catch (err) {
    const error = err as NodeJS.ErrnoException & { stdout?: string; code?: number | string; killed?: boolean }
    const timedOut = error.killed === true || error.code === 'ETIMEDOUT'
    const code = typeof error.code === 'number' ? error.code : null
    return { code, timedOut, stdout: String(error.stdout ?? '') }
  }
}
