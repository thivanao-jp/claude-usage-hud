import { execFile } from 'child_process'
import { statSync } from 'fs'
import { win32 } from 'path'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

export class CliNotFoundError extends Error {
  constructor(name: string) {
    super(`${name} was not found on PATH`)
    this.name = 'CliNotFoundError'
  }
}

export interface CliLaunch {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  windowsVerbatimArguments?: boolean
}

/**
 * Resolve a CLI the same way Codex is launched from a packaged Electron app.
 * macOS/Linux get the usual Homebrew and user bin directories, because a
 * packaged app does not inherit a login-shell PATH. Windows searches PATH for
 * an exe/cmd/bat and runs cmd shims without a shell-expanded command string.
 */
export function cliLaunch(options: {
  name: string
  args: readonly string[]
  overrideEnv?: string
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  isFile?: (path: string) => boolean
  extraPath?: readonly string[]
  extraEnv?: NodeJS.ProcessEnv
  shimEnvKey?: string
}): CliLaunch {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const isFile = options.isFile ?? (path => {
    try { return statSync(path).isFile() } catch { return false }
  })
  const override = options.overrideEnv ? env[options.overrideEnv]?.trim() : ''
  const name = override || options.name
  const args = [...options.args]
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path')
  const pathValue = pathKey ? env[pathKey] ?? '' : ''
  const extraEnv = options.extraEnv ?? {}

  if (platform !== 'win32') {
    const prefix = [...(options.extraPath ?? []), '/opt/homebrew/bin', '/usr/local/bin', pathValue].filter(Boolean)
    return {
      command: name,
      args,
      env: { ...env, ...extraEnv, PATH: prefix.join(':') },
    }
  }

  const childEnv: NodeJS.ProcessEnv = { ...env, ...extraEnv }
  for (const key of Object.keys(childEnv)) if (key.toLowerCase() === 'path') delete childEnv[key]
  childEnv.PATH = pathValue
  const names = win32.extname(name) ? [name] : [`${name}.exe`, `${name}.cmd`, `${name}.bat`]
  const hasDirectory = /[\\/]/.test(name)
  const pathDirs = pathValue.split(';')
    .map(dir => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(dir => win32.isAbsolute(dir))
  const extraDirs = (options.extraPath ?? []).filter(dir => win32.isAbsolute(dir))
  const candidates = hasDirectory ? names : [...extraDirs, ...pathDirs].flatMap(dir => names.map(file => win32.join(dir, file)))
  const executable = candidates.find(isFile)
  if (!executable) throw new CliNotFoundError(options.name)
  if (/\.(cmd|bat)$/i.test(executable)) {
    if (/["\r\n]/.test(executable)) throw new Error(`Invalid ${options.name} executable path`)
    if (args.some(arg => /["\r\n]/.test(arg))) throw new Error(`Invalid ${options.name} argument`)
    const shimKey = options.shimEnvKey ?? `CLAUDE_USAGE_HUD_${options.name.toUpperCase()}_CMD`
    for (const key of Object.keys(childEnv)) if (key.toUpperCase() === shimKey) delete childEnv[key]
    childEnv[shimKey] = executable
    const tail = args.map(quoteCmdArg).join(' ')
    const commandText = tail ? `""%${shimKey}%" ${tail}"` : `""%${shimKey}%""`
    return {
      command: env.ComSpec || env.COMSPEC || 'cmd.exe',
      args: ['/d', '/v:off', '/s', '/c', commandText],
      env: childEnv,
      windowsVerbatimArguments: true,
    }
  }
  return { command: executable, args, env: childEnv }
}

function quoteCmdArg(arg: string): string {
  return /[\s&|<>^%!]/.test(arg) ? `"${arg}"` : arg
}

export async function runCli(launch: CliLaunch, timeout: number): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(launch.command, launch.args, {
      timeout,
      env: launch.env,
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
      windowsHide: true,
      maxBuffer: 512 * 1024,
    })
    return { code: 0, stdout: String(stdout), stderr: String(stderr ?? '') }
  } catch (err) {
    const error = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string; code?: number | string; killed?: boolean }
    if (error.code === 'ENOENT') throw new CliNotFoundError(launch.command)
    const code = typeof error.code === 'number' ? error.code : (error.killed ? -1 : 1)
    return { code, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') }
  }
}
